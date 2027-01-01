// telecharger.js — l'extension va chercher sa prochaine version sur GitHub et
// remplace ses propres fichiers (2026-12-29).
//
// Chrome ne met pas à jour une extension « non empaquetée ». On le fait donc :
//   1. lire l'énoncé signé (dist/notevault.json) du dépôt public ;
//   2. plus récent ? télécharger le zip et vérifier sa signature (paquet.js) ;
//   3. écrire les fichiers dans le dossier que la personne a montré UNE fois
//      (installer.html), manifest.json en dernier ;
//   4. se recharger, seulement si rien n'est en cours.
// UN SEUL PAQUET pour tous. Il contient en plus `plus.chiffre` : ce que NoteVault
// Plus ajoute, inutilisable sans la clé que le serveur NoteVault remet à certains
// comptes. Clé reçue : on pose Plus. Refus net : on pose NoteVault, même par-dessus
// Plus. Pas de réponse (personne n'est connecté) : Plus attend, NoteVault avance.
// La clé ne se range nulle part.
//
// COUPÉE EN ROUTE (onglet ou Chrome fermé), l'installation ne doit pas briser celle qui
// tourne : les fichiers neufs d'abord, le service worker presque en dernier (`poser`).
// `enCours` reste alors posé, et la prochaine passe reprend ou le dit (2026-12-31).
//
// Tant que la signature n'est pas la nôtre, rien n'est écrit : le dépôt GitHub
// lui-même n'est pas cru.
//
// Chrome reprend l'accès au dossier quand installer.html se ferme. On ne peut alors
// que le redemander, par un clic : une notification ouvre installer.html. Mesuré : au
// premier redémarrage de Chrome où on le redemande, il offre « Autoriser à chaque
// visite » ; ce clic-là est le dernier (banc/essai_restic.py --partie maj).
import { comparerVersions, verifierEnonce, verifierPaquet } from './paquet.js';
import { discrete, enDev, etatMiseAJour, versionDisque } from './mise-a-jour.js';

export const SOURCE = 'https://raw.githubusercontent.com/alexhalme/notevault-extension/main/dist/';
export const SERVEUR = 'https://notevaultai.alexhal.me';
const NOTIF = 'nv-telechargement';
const CLE = 'telechargement';            // storage.local : { vu, version, depuis, avertie, posee, enCours, bloquee, confirmer }
const HEURE = 3_600_000;
const PERIODE = 6 * HEURE;
/** NoteVault toujours ouvert : au bout de ce temps, on le dit au lieu d'attendre. */
const PATIENCE = 48 * HEURE;
/** En mode DEV : on regarde à chaque réveil (dix minutes), et on le dit tout de suite. */
const PERIODE_DEV = HEURE / 12;

const echec = (code, detail = '') => Object.assign(new Error(detail || code), { code });
const NOMS = { base: 'NoteVault', plus: 'NoteVault Plus' };
const PLUS = 'plus.chiffre';
const monEdition = () => (chrome.runtime.getManifest().name === NOMS.plus ? 'plus' : 'base');

const lireEtat = async () => (await chrome.storage.local.get(CLE))[CLE] || {};
const poserEtat = async (x) => chrome.storage.local.set({ [CLE]: { ...(await lireEtat()), ...x } });

// ── le dossier de l'extension ────────────────────────────────────────────────
async function base(mode, geste) {
  const db = await new Promise((ok, ko) => {
    const r = indexedDB.open('nv-mise-a-jour', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('dossier');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  try {
    return await new Promise((ok, ko) => {
      const r = geste(db.transaction('dossier', mode).objectStore('dossier'));
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ko(r.error);
    });
  } finally { db.close(); }
}
export const lireDossier = () => base('readonly', (s) => s.get('ici'));
const retenirDossier = (h) => base('readwrite', (s) => s.put(h, 'ici'));

async function ecrire(dossier, chemin, octets) {
  const morceaux = chemin.split('/');
  const nom = morceaux.pop();
  let d = dossier;
  for (const m of morceaux) d = await d.getDirectoryHandle(m, { create: true });
  const w = await (await d.getFileHandle(nom, { create: true })).createWritable();
  try { await w.write(octets); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; }
}

async function lire(dossier, chemin) {
  try {
    const morceaux = chemin.split('/');
    const nom = morceaux.pop();
    let d = dossier;
    for (const m of morceaux) d = await d.getDirectoryHandle(m);
    return new Uint8Array(await (await (await d.getFileHandle(nom)).getFile()).arrayBuffer());
  } catch { return null; }
}

/**
 * Est-ce bien le dossier que Chrome fait tourner, et peut-on y écrire ? On y pose
 * un fichier et on le relit par l'adresse de l'extension. Lève `autre_dossier` ou
 * `lecture_seule`.
 */
export async function adopterDossier(dossier) {
  if (!(await lire(dossier, 'manifest.json'))) throw echec('autre_dossier');
  const nom = 'essai-dossier.txt';
  const mot = crypto.randomUUID();
  try { await ecrire(dossier, nom, new TextEncoder().encode(mot)); } catch { throw echec('lecture_seule'); }
  const vu = await fetch(chrome.runtime.getURL(nom), { cache: 'no-store' }).then((r) => r.text(), () => null);
  await dossier.removeEntry(nom).catch(() => {});
  if (vu !== mot) throw echec('autre_dossier');
  await retenirDossier(dossier);
}

// ── le paquet ────────────────────────────────────────────────────────────────
async function prendre(url) {
  const r = await fetch(url, { cache: 'no-store', credentials: 'omit' }).catch(() => null);
  if (!r?.ok) throw echec('injoignable');
  return r;
}

/** L'énoncé signé en ligne : `{version, texte, plus}` ; `plus` : la clé publique éphémère de `plus.chiffre`. Lève s'il n'est pas de nous. */
export async function versionEnLigne() {
  const texte = await (await prendre(`${SOURCE}notevault.json`)).text();
  const e = verifierEnonce(texte);
  if (!e.ok || e.edition !== 'base') throw echec('refuse', e.raison || 'edition');
  await poserEtat({ vu: Date.now(), annoncee: e.annoncee || null });
  return { version: e.version, texte, plus: e.plus || null };
}

const deB64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));

/** Ce que le serveur dit de Plus : `{droit: 'oui', cle}`, `{droit: 'non'}` ou `{droit: 'inconnu'}`. */
async function demanderCle({ version, plus }) {
  if (!plus) return { droit: 'inconnu' };
  try {
    const r = await fetch(`${SERVEUR}/api/ajouts/extension/cle`, {
      method: 'POST', credentials: 'include', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, ephemere: plus }),
    });
    const d = await r.json();
    if (r.ok && d.cle) return { droit: 'oui', cle: deB64(d.cle) };
    return { droit: r.status === 403 && d.detail?.code === 'hors_groupe' ? 'non' : 'inconnu' };
  } catch { return { droit: 'inconnu' }; }
}

/**
 * Qu'y a-t-il à installer ? `{version, edition, texte, cle}`, ou null.
 * @param {{changer?: boolean}} o `changer` : passer aussi de NoteVault à Plus (ou l'inverse) sans nouvelle version.
 */
export async function proposer({ changer = false } = {}) {
  const e = await versionEnLigne();
  const ecart = comparerVersions(e.version, chrome.runtime.getManifest().version);
  // Une installation coupée se refait en entier, même si la version paraît déjà la bonne.
  const { enCours } = await lireEtat();
  await montrerInterruption();
  // Jamais en arrière : une vieille version, même signée, ramènerait ses défauts.
  if (ecart < 0 || (ecart === 0 && !changer && !enCours)) return null;
  const { droit, cle } = await demanderCle(e);
  const moi = monEdition();
  if (droit === 'inconnu' && (ecart > 0 || enCours) && [moi, enCours].includes('plus')) throw echec('connexion', e.version);
  const edition = { oui: 'plus', non: 'base', inconnu: moi }[droit];
  return ecart === 0 && edition === moi && !enCours ? null : { version: e.version, texte: e.texte, edition, cle };
}

const CHEMIN = /^[\w.-]+(\/[\w.-]+)*$/;
const cheminSur = (c) => CHEMIN.test(c) && !c.split('/').some((m) => /^\.+$/.test(m));

/** Pose les fichiers de Plus par-dessus ceux de NoteVault (`chiffrerPlus`, paqueter-extension.mjs). */
export async function ouvrirPlus(fichiers, version, cle) {
  try {
    const k = await crypto.subtle.importKey('raw', cle, 'AES-GCM', false, ['decrypt']);
    // Nonce nul : cette clé ne chiffre que ce seul fichier.
    const serre = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12), additionalData: new TextEncoder().encode(version) }, k, fichiers.get(PLUS));
    const plus = JSON.parse(await new Response(new Blob([serre]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
    for (const [c, b64] of Object.entries(plus)) {
      if (!cheminSur(c)) throw new Error('chemin');
      fichiers.set(c, deB64(b64));
    }
  } catch (e) { throw echec('refuse', `plus : ${e?.name || e}`); }
}

/** Les fichiers d'un zip bâti par `git archive` : `Map<chemin, octets>`, sans le dossier de tête. */
export async function deballer(zip) {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let fin = zip.length - 22;
  while (fin >= 0 && v.getUint32(fin, true) !== 0x06054b50) fin -= 1;
  if (fin < 0) throw echec('refuse', 'zip');
  const out = new Map();
  let p = v.getUint32(fin + 16, true);
  for (let n = v.getUint16(fin + 10, true); n > 0; n -= 1) {
    if (v.getUint32(p, true) !== 0x02014b50) throw echec('refuse', 'zip');
    const [methode, serre, taille] = [v.getUint16(p + 10, true), v.getUint32(p + 20, true), v.getUint32(p + 24, true)];
    const [lNom, lPlus, lNote, tete] = [v.getUint16(p + 28, true), v.getUint16(p + 30, true), v.getUint16(p + 32, true), v.getUint32(p + 42, true)];
    const complet = new TextDecoder().decode(zip.subarray(p + 46, p + 46 + lNom));
    p += 46 + lNom + lPlus + lNote;
    if (complet.endsWith('/')) continue;
    const chemin = complet.split('/').slice(1).join('/');
    if (!cheminSur(chemin)) throw echec('refuse', 'chemin');
    const debut = tete + 30 + v.getUint16(tete + 26, true) + v.getUint16(tete + 28, true);
    const brut = zip.subarray(debut, debut + serre);
    if (methode !== 0 && methode !== 8) throw echec('refuse', 'zip');
    const octets = methode === 0 ? brut.slice()
      : new Uint8Array(await new Response(new Blob([brut]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
    if (octets.length !== taille) throw echec('refuse', 'zip');
    out.set(chemin, octets);
  }
  return out;
}

const memes = (a, b) => a && a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Un fichier ne s'est pas écrit : le dossier, ou ce fichier-là seulement (un antivirus,
 * vu le 2026-12-31) ? Pour un seul fichier, on remet l'ancien : l'extension en place s'en sert.
 */
async function pourquoi(dossier, chemin, ancien, e) {
  if (e?.name === 'NotAllowedError') return echec('permission');
  const nom = 'essai-dossier.txt';
  try { await ecrire(dossier, nom, new TextEncoder().encode('essai')); } catch { return echec('lecture_seule'); }
  await dossier.removeEntry(nom).catch(() => {});
  if (ancien) await ecrire(dossier, chemin, ancien).catch(() => {});
  return echec('bloque', `Windows ou l’antivirus de ce poste a refusé le fichier « ${chemin} ». L’ancienne version continue de marcher. Ne réessayez pas : avisez la personne qui gère NoteVault.`);
}

/** `f` sur chaque élément, huit à la fois : Chrome met environ une seconde par fichier écrit. */
async function parHuit(liste, f) {
  const reste = [...liste];
  await Promise.all(Array.from({ length: 8 }, async () => { while (reste.length) await f(reste.shift()); }));
}

/**
 * Écrit `fichiers` dans `dossier`. L'ordre compte si l'on est coupé : ce qui n'existe pas
 * encore, puis ce qui change, puis le service worker (tout ce qu'il importe est alors là),
 * et manifest.json en DERNIER : l'ancienne version reste annoncée et l'installation recommence.
 * @param {(faits: number, total: number) => void} [dire]
 */
export async function poser(dossier, fichiers, dire = () => {}) {
  if (!fichiers.has('manifest.json')) throw echec('refuse', 'manifest');
  const tours = [[], [], [], []];
  const anciens = new Map();
  await parHuit(fichiers.keys(), async (c) => {
    const ancien = await lire(dossier, c);
    if (memes(ancien, fichiers.get(c))) return;
    anciens.set(c, ancien);
    tours[c === 'manifest.json' ? 3 : c === 'service-worker.js' ? 2 : ancien ? 1 : 0].push(c);
  });
  const total = tours.flat().length;
  let faits = 0;
  dire(0, total);
  for (const tour of tours) {
    await parHuit(tour, async (c) => {
      try { await ecrire(dossier, c, fichiers.get(c)); } catch (e) { throw await pourquoi(dossier, c, anciens.get(c), e); }
      faits += 1;
      dire(faits, total);
    });
  }
  return total;
}

const VERROU = 'nv-pose';
const poseActive = async () => (await navigator.locks.query()).held.some((l) => l.name === VERROU);
/** Une installation a-t-elle été coupée ? Rend l'édition voulue, ou null. */
export const interrompue = async () => ((await lireEtat()).enCours && !(await poseActive()) ? (await lireEtat()).enCours : null);

/**
 * Télécharge, vérifie et écrit ce que `proposer` a trouvé. Rend `{version, edition}`, ou null (rien à faire).
 * `dire(etape, faits, total)` : `telecharger`, `verifier`, puis `ecrire`. Une seule à la fois, page et service worker compris.
 */
export const installer = (options) => navigator.locks.request(VERROU, async () => {
  const fin = occuper();
  let fait = null;
  try { fait = await installerSeule({ dire: avancer, ...options }); } finally { fin(); }
  // La page se ferme avec l'extension qui redémarre : la nouvelle version la rouvrira pour le dire.
  if (fait && el('faite')) { await poserEtat({ confirmer: fait.version }); montrerFaite(`${NOMS[fait.edition]} ${fait.version} est installé.`, 'L’extension redémarre…'); }
  return fait;
});

// ── ce que montre installer.html ─────────────────────────────────────────────
// Ici et non dans installer.js, qui ne change plus JAMAIS (README, « installer.js est figé »).
// Ailleurs (service worker, popup), ces éléments n'existent pas : rien ne se passe.
const el = (id) => globalThis.document?.getElementById(id) || null;
const retenir = (e) => { e.preventDefault(); };

function avancer(etape, faits, total) {
  if (!el('travail')) return;
  const pct = etape === 'ecrire' && total ? Math.floor((100 * faits) / total) : null;
  if (pct === null) el('barre').removeAttribute('value'); else { el('barre').max = total; el('barre').value = faits; }
  el('etape').textContent = { telecharger: 'Téléchargement…', verifier: 'Vérification de la signature…' }[etape] || `Installation : ${faits} fichiers sur ${total}`;
  document.title = `${pct === null ? '' : `${pct} % · `}Ne fermez pas cet onglet`;
}

/** La barre remplace le reste, et Chrome demande confirmation avant de fermer. Rend de quoi tout remettre. */
function occuper() {
  if (!el('travail')) return () => {};
  const titre = document.title;
  const montrer = (oui) => { el('travail').hidden = !oui; el('repos').hidden = oui; };
  montrer(true);
  avancer('telecharger');
  addEventListener('beforeunload', retenir);
  return () => { montrer(false); document.title = titre; removeEventListener('beforeunload', retenir); };
}

function montrerFaite(titre, suite) {
  if (!el('faite')) return;
  el('repos').hidden = true;
  el('faite').hidden = false;
  el('faite-titre').textContent = titre;
  el('faite-suite').textContent = suite;
  document.title = titre;
}
/** La nouvelle version vient de démarrer : dire une fois que l'installation demandée est faite. */
async function confirmer() {
  const { confirmer: version } = await lireEtat();
  if (!version) return;
  await poserEtat({ confirmer: null });
  if (version === chrome.runtime.getManifest().version) await chrome.tabs.create({ url: chrome.runtime.getURL('installer.html#faite') });
}
if (el('faite') && location.hash === '#faite') montrerFaite(`${NOMS[monEdition()]} ${chrome.runtime.getManifest().version} est installé.`, 'Rechargez NoteVault (F5). Vous pouvez fermer cet onglet.');

async function montrerInterruption() {
  if (el('interrompue')) el('interrompue').hidden = !(await interrompue());
}

async function installerSeule({ dire, ...options }) {
  const dossier = await lireDossier();
  if (!dossier) throw echec('sans_dossier');
  if (await dossier.queryPermission({ mode: 'readwrite' }) !== 'granted') throw echec('permission');
  const offre = await proposer(options);
  if (!offre) return null;
  const { version, texte, edition, cle } = offre;
  dire('telecharger');
  const zip = new Uint8Array(await (await prendre(`${SOURCE}notevault-${version}.zip`)).arrayBuffer());
  dire('verifier');
  const r = await verifierPaquet(zip, texte);
  if (!r.ok) throw echec('refuse', r.raison);
  const fichiers = await deballer(zip);
  if (edition === 'plus') await ouvrirPlus(fichiers, version, cle);
  const m = JSON.parse(new TextDecoder().decode(fichiers.get('manifest.json')));
  const moi = chrome.runtime.getManifest();
  if (m.version !== version || m.name !== NOMS[edition] || (moi.key && m.key !== moi.key)) throw echec('refuse', 'manifest');
  await poserEtat({ enCours: edition });
  try { await poser(dossier, fichiers, (faits, total) => dire('ecrire', faits, total)); } catch (e) {
    if (e.code === 'bloque') await poserEtat({ bloquee: version });
    throw e;
  }
  if (await versionDisque() !== version) throw echec('autre_dossier');
  await poserEtat({ posee: version, enCours: null, bloquee: null });
  return { version, edition };
}

// ── quand ────────────────────────────────────────────────────────────────────
/** Une sauvegarde tourne-t-elle dans le document hors écran ? */
export async function sauvegardeEnCours() {
  if (!(await chrome.offscreen.hasDocument())) return false;
  const r = await chrome.runtime.sendMessage({ pour: 'restic-hors-ecran', geste: 'occupe' }).catch(() => null);
  return r?.data !== false; // muet : dans le doute, oui
}

/**
 * Se recharger ne dérange-t-il personne ? Ni page où l'on travaille (NoteVault et
 * les autres sites de nos scripts), ni page à nous (la fenêtre des accès tient ceux
 * des sauvegardes), ni sauvegarde.
 */
async function libre() {
  if ((await chrome.tabs.query({ url: chrome.runtime.getManifest().content_scripts.flatMap((s) => s.matches) })).length) return false;
  // L'onglet « installé », laissé ouvert, ne retient rien : il n'a plus rien à faire.
  if ((await chrome.runtime.getContexts({ contextTypes: ['TAB', 'POPUP'] })).some((c) => !c.documentUrl?.endsWith('#faite'))) return false;
  return !(await sauvegardeEnCours());
}

export const ouvrirInstaller = () => chrome.tabs.create({ url: chrome.runtime.getURL('installer.html') });

/** La dernière version vue en ligne, si elle est plus récente que celle qui tourne ; sinon null. */
export async function versionVue() {
  const { version } = await lireEtat();
  return version && comparerVersions(version, chrome.runtime.getManifest().version) > 0 ? version : null;
}

async function avertir(version) {
  if (await discrete()) return;
  if ((await lireEtat()).avertie === version) return;
  await poserEtat({ avertie: version });
  await chrome.notifications.create(NOTIF, {
    type: 'basic', iconUrl: chrome.runtime.getURL('icone-128.png'), requireInteraction: true,
    title: `Extension NoteVault : version ${version} disponible`, message: 'Cliquez ici pour l’installer.',
  }).catch(() => { /* notifications désactivées : la fenêtre de l'extension le dit aussi */ });
}

/** Une installation coupée se dit toujours, une fois par démarrage de Chrome. */
async function avertirInterruption() {
  if ((await chrome.storage.session.get('interruption')).interruption) return;
  await chrome.storage.session.set({ interruption: true });
  await chrome.action.setBadgeBackgroundColor({ color: '#b3261e' });
  await chrome.action.setBadgeText({ text: '!' });
  await chrome.notifications.create(NOTIF, {
    type: 'basic', iconUrl: chrome.runtime.getURL('icone-128.png'), requireInteraction: true,
    title: 'Extension NoteVault : installation interrompue', message: 'Cliquez ici pour la reprendre.',
  }).catch(() => { /* notifications désactivées : la pastille et la fenêtre de l'extension le disent */ });
}

/** Reprend une installation coupée. */
async function reprendre() {
  const d = await lireDossier();
  if (!d || await d.queryPermission({ mode: 'readwrite' }) !== 'granted') { await avertirInterruption(); return 'interrompue'; }
  if (!(await libre())) { await avertirInterruption(); return 'attend'; }
  try { await installer({ changer: true }); } catch (x) {
    await avertirInterruption();
    if (x?.code !== 'connexion') throw x;
    return 'connexion';
  }
  if (await libre()) chrome.runtime.reload();
  return 'installee';
}

let enCours = null;
/** Une passe, à chaque réveil. `forcer` : ne pas attendre les six heures. */
export function passe({ forcer = false } = {}) {
  enCours ??= (async () => {
    if (await poseActive()) return 'attend';
    if (await interrompue()) {
      const { bloquee, vu } = await lireEtat();
      // Un antivirus a refusé cette version : ne pas y revenir seul, attendre la suivante.
      if (bloquee && ((!forcer && Date.now() - (vu || 0) < PERIODE) || (await versionEnLigne()).version === bloquee)) return 'bloquee';
      return reprendre();
    }
    const { chargee, disque, aRecharger } = await etatMiseAJour();
    const e = await lireEtat();
    const dev = await enDev();
    const patience = dev ? 0 : PATIENCE;
    // Déjà écrite par nous : il ne manque que le rechargement.
    if (aRecharger && e.posee === disque) {
      if (!(await libre())) return 'attend';
      chrome.runtime.reload();
      return 'recharge';
    }
    if (forcer || Date.now() - (e.vu || 0) > (dev ? PERIODE_DEV : PERIODE)) {
      const { version } = await versionEnLigne();
      if (version !== e.version) await poserEtat({ version, depuis: Date.now() });
    }
    const { version, depuis } = await lireEtat();
    if (!version || comparerVersions(version, chargee) <= 0 || aRecharger) return 'a_jour';
    const d = await lireDossier();
    if (!d || await d.queryPermission({ mode: 'readwrite' }) !== 'granted') { await avertir(version); return 'avertie'; }
    if (!(await libre())) {
      if (Date.now() - depuis >= patience) await avertir(version);
      return 'attend';
    }
    try { if (!(await installer())) return 'a_jour'; } catch (x) {
      if (x?.code !== 'connexion') throw x;
      if (Date.now() - depuis >= patience) await avertir(version);
      return 'connexion';
    }
    if (await libre()) chrome.runtime.reload();
    return 'installee';
  })().finally(() => { enCours = null; });
  return enCours;
}

/** Au chargement du service worker, au niveau racine. */
export function brancherTelechargement(alarme) {
  const tenter = () => passe().catch((e) => console.warn('[NoteVault] mise à jour :', e?.code || e?.message));
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === alarme) tenter(); });
  confirmer().catch(() => {});
  chrome.runtime.onStartup.addListener(tenter);
  // Première installation : montrer le dossier, une fois.
  chrome.runtime.onInstalled.addListener(async ({ reason }) => {
    if (reason === 'install' && !(await lireDossier().catch(() => null))) ouvrirInstaller().catch(() => {});
  });
  chrome.notifications.onClicked.addListener((id) => {
    if (id !== NOTIF) return;
    chrome.notifications.clear(id).catch(() => {});
    ouvrirInstaller().catch(() => {});
  });
}

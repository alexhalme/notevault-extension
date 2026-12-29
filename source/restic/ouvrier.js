// Un travail de sauvegarde, du début à la fin, puis l'ouvrier est détruit
// (hors-ecran.js) : la mémoire et les secrets partent avec lui.
//
// restic est le vrai, compilé en wasm (frontend/scripts/restic/construire.py).
// Son empreinte est inscrite dans le dépôt et revérifiée ici avant de tourner.
importScripts('disque.js', 'wasm_exec.js', 'idb.js', 'clair.js');

// Les codes de sortie de restic (documentés, stables depuis 0.17).
const DEPOT_ABSENT = 10;
const DEPOT_VERROUILLE = 11;
const MAUVAIS_MOT_DE_PASSE = 12;
const LECTURE_INCOMPLETE = 3;

// Le ménage : tout garder 90 jours, puis une copie par mois. Il devient dû quand
// une copie à effacer a 120 jours : donc environ une fois par mois, sans rien
// retenir nulle part, quel que soit le poste qui copie.
const JOUR = 86_400_000;
const GARDER = ['--group-by', 'host', '--keep-within', '90d', '--keep-monthly', 'unlimited'];
const MENAGE_DU = 120 * JOUR;

class Echec extends Error {
  constructor(code, detail = '') { super(detail || code); this.code = code; }
}

const etape = (nom, plus = {}) => postMessage({ genre: 'etape', nom, ...plus });

async function chargerMoteur() {
  const [rep, attendu] = await Promise.all([
    fetch('restic.wasm').catch(() => null), fetch('moteur.json').then((r) => r.json()),
  ]);
  if (!rep?.ok) throw new Echec('moteur_absent');
  const octets = await rep.arrayBuffer();
  const vu = [...new Uint8Array(await crypto.subtle.digest('SHA-256', octets))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (vu !== attendu.sha256) throw new Echec('moteur_modifie');
  return WebAssembly.compile(octets);
}

/** Une commande restic. Rend `{code, resume, erreurs}` ; `resume` : la ligne « summary » d'une copie. */
async function restic(module, env, args, surStatut = null) {
  const go = new Go();
  let code = 0;
  let resume = null;
  const lignes = [];
  go.argv = ['restic', '--no-cache', ...args];
  go.env = { TMPDIR: '/tmp', HOME: '/tmp', RESTIC_PROGRESS_FPS: '1', ...env };
  go.exit = (c) => {
    code = c;
    // Sinon un minuteur de Go se relance sans fin, faute de réponse.
    for (const m of go._scheduledTimeouts.values()) clearTimeout(m);
    go._scheduledTimeouts.clear();
  };
  disque.ecouter((l) => {
    if (l.startsWith('{')) {
      try {
        const m = JSON.parse(l);
        if (m.message_type === 'status') { surStatut?.(m); return; }
        if (m.message_type === 'summary') { resume = m; return; }
      } catch { /* pas du JSON : gardée comme texte */ }
    }
    lignes.push(l);
    if (lignes.length > 40) lignes.shift();
  });
  // Un fetch ou un minuteur peut aboutir APRÈS la fin de restic ; Go lèverait
  // alors une exception que personne n'attrape, et le travail tomberait.
  const reprendre = go._resume;
  go._resume = function () { if (!this.exited) reprendre.call(this); };
  const inst = await WebAssembly.instantiate(module, go.importObject);
  await go.run(inst);
  disque.finir();
  return { code, resume, texte: lignes.join('\n') };
}

/** Le dossier est-il encore là, et permis ? Rend son sous-dossier de dépôt pour une cible. */
async function dossierPret(cle, mode, codes) {
  const h = await dossiers.lire(cle);
  if (!h) throw new Echec(codes.jamais);
  if ((await h.queryPermission({ mode })) !== 'granted') throw new Echec(codes.permission);
  try {
    for await (const _ of h.keys()) break;
  } catch {
    throw new Echec(codes.absent);   // disque USB débranché, réseau coupé
  }
  return h;
}

/** Ce que dit restic d'un échec, en un code que la page sait expliquer. */
function qualifier(r, defaut) {
  if (r.code === MAUVAIS_MOT_DE_PASSE) return new Echec('mot_de_passe_refuse');
  if (r.code === DEPOT_VERROUILLE) return new Echec('depot_verrouille');
  const t = r.texte;
  if (/InvalidAccessKeyId|SignatureDoesNotMatch|AccessDenied|Access Denied|\b40[13]\b|not authorized/i.test(t)) return new Echec('acces_refuse');
  if (/NoSuchBucket|bucket does not exist/i.test(t)) return new Echec('compartiment_absent');
  if (/Failed to fetch|fetch\(\) failed|net\/http: fetch/i.test(t)) return new Echec('injoignable');
  if (/ENOSPC|no space left/i.test(t)) return new Echec('disque_plein');
  // Jamais le texte brut : il peut nommer des fichiers ou une adresse.
  return new Echec(defaut, `restic ${r.code}`);
}

/** Ce que la règle effacerait, sans rien toucher : `{retires, gardes: [{id, le}], du}`. */
async function vieillesCopies(module, env, hote) {
  const r = await restic(module, env, ['forget', '--dry-run', '--no-lock', '--json', '--host', hote, '--tag', 'notevault', ...GARDER]);
  if (r.code) throw qualifier(r, 'menage_echoue');
  const groupes = JSON.parse(r.texte.split('\n').find((l) => l.startsWith('[')) || '[]');
  const copies = (nom) => groupes.flatMap((g) => g[nom] || []).map((s) => ({ id: s.id, le: Date.parse(s.time) })).sort((a, b) => a.le - b.le);
  const retires = copies('remove');
  const gardes = copies('keep');
  // La règle compte à partir de la copie la plus RÉCENTE : une copie datée du
  // futur (horloge fausse, ou malveillance) ferait effacer les bonnes.
  const derniere = Math.max(0, ...[...retires, ...gardes].map((c) => c.le));
  if (!(derniere <= Date.now() + JOUR)) throw new Echec('copie_future');
  return { retires, gardes, du: retires.some((c) => derniere - c.le > MENAGE_DU) };
}

/** Efface ces copies, puis les données dont plus aucune n'a besoin, puis vérifie le dépôt. */
async function effacer(module, env, ids) {
  etape('menage');
  const f = await restic(module, env, ['forget', '--prune', ...ids]);
  if (f.code) throw qualifier(f, 'menage_echoue');
  const v = await restic(module, env, ['check']);
  if (v.code) throw v.code === DEPOT_VERROUILLE ? new Echec('depot_verrouille') : new Echec('controle_echoue');
  return { effaces: ids.length };
}

async function travailler(t) {
  const menage = ['voir-menage', 'menage'].includes(t.action);
  // Les dossiers d'abord : sans eux, aucun dépôt ne se crée pour rien.
  const chemin = `/${t.copie}`;
  let source = null;
  if (t.action === 'sauvegarder') {
    source = await dossierPret(dossiers.cleSource(t.base), 'read', { jamais: 'source_a_choisir', permission: 'source_permission', absent: 'source_absente' });
    if (t.contenu === 'chiffre') disque.monter(chemin, source);
  }
  const module = await chargerMoteur();
  const env = { ...t.env, RESTIC_PASSWORD: t.motDePasse };
  if (t.genre === 'dossier') {
    const h = await dossierPret(dossiers.cleCible(t.base, t.cible), 'readwrite', { jamais: 'cible_a_choisir', permission: 'cible_permission', absent: 'cible_absente' });
    disque.monter('/cible', await h.getDirectoryHandle(t.depot, { create: !t.dejaServi }).catch(() => { throw new Echec('depot_disparu'); }), true);
    env.RESTIC_REPOSITORY = '/cible';
  }

  etape('ouverture');
  let neuf = false;
  const o = await restic(module, env, ['cat', 'config', '--no-lock']);
  // Jamais servi, et déjà là sous un autre mot de passe : la copie de quelqu'un d'autre.
  if (o.code === MAUVAIS_MOT_DE_PASSE && !t.dejaServi && !menage) throw new Echec('depot_pris');
  if (o.code === DEPOT_ABSENT) {
    // Un dépôt qui a DÉJÀ servi et n'est plus là n'est pas « à créer » en
    // silence : disque remplacé, compartiment vidé. L'usager doit le savoir.
    if (t.dejaServi || menage) throw new Echec('depot_disparu');
    const i = await restic(module, env, ['init']);
    if (i.code) throw qualifier(i, 'creation_echouee');
    neuf = true;
  } else if (o.code) {
    throw qualifier(o, 'ouverture_echouee');
  }

  if (menage) {
    const v = await vieillesCopies(module, env, t.hote);
    if (t.action === 'voir-menage') return v;
    // Seulement ce que l'usager a vu ET que la règle effacerait encore.
    const permis = new Set(v.retires.map((c) => c.id));
    const ids = t.copies.filter((id) => permis.has(id));
    if (!ids.length) throw new Echec('menage_echoue');
    await restic(module, env, ['unlock']);
    return effacer(module, env, ids);
  }

  let secours = false;
  if (t.motDePasseSecours) {
    const s = await restic(module, { ...env, RESTIC_PASSWORD: t.motDePasseSecours }, ['cat', 'config', '--no-lock']);
    if (s.code === MAUVAIS_MOT_DE_PASSE) {
      disque.poserTexte('/tmp/secours', t.motDePasseSecours);
      const a = await restic(module, env, ['key', 'add', '--new-password-file', '/tmp/secours']);
      disque.poserTexte('/tmp/secours', '');
      secours = a.code === 0;
    } else {
      secours = s.code === 0;
    }
  }
  if (t.action === 'essayer') return { neuf, secours };

  let vue = null;
  if (t.contenu === 'clair') {
    etape('preparation', { part: 0 });
    const memo = `clair/${t.base}`;
    vue = await creerVueClaire({
      racine: source, base: t.base, cles: t.cles, surProgres: (part) => etape('preparation', { part }),
      memo: { lire: () => dossiers.lire(memo), ecrire: (x) => dossiers.ecrire(memo, x) },
    });
    t.cles = null;
    if (!vue.ouverts && vue.illisibles) throw new Echec('rien_lisible');
    disque.monterVue(chemin, vue.noeud);
  }

  // Un verrou laissé par une copie interrompue : restic ne retire que les vieux.
  await restic(module, env, ['unlock']);

  etape('copie', { part: 0 });
  const c = await restic(module, env, [
    '--json', 'backup', '--ignore-inode', '--ignore-ctime', '--host', t.hote, '--tag', 'notevault',
    '--exclude', '*.crswap', chemin,
  ], (m) => etape('copie', { part: Math.min(1, m.percent_done || 0), fichiers: m.total_files || 0 }));
  // Le disque arraché en route se dit avant tout autre diagnostic.
  if (c.code && t.genre === 'dossier') await dossierPret(dossiers.cleCible(t.base, t.cible), 'readwrite', { jamais: 'cible_a_choisir', permission: 'cible_permission', absent: 'cible_absente' });
  if (c.code === LECTURE_INCOMPLETE) throw new Echec('lecture_incomplete');
  if (c.code || !c.resume?.snapshot_id) throw qualifier(c, 'copie_echouee');

  // La copie est faite : un ménage raté se dit, sans la faire passer pour ratée.
  let fait = null;
  if (t.menage) {
    try {
      const v = await vieillesCopies(module, env, t.hote);
      if (v.du) fait = t.menage === 'auto' ? await effacer(module, env, v.retires.map((c) => c.id)) : { du: v.retires.length };
    } catch (e) {
      fait = { code: e instanceof Echec ? e.code : 'menage_echoue' };
    }
  }

  let controle = null;
  if (t.controler) {
    etape('controle');
    const v = await restic(module, env, ['check', '--read-data-subset', '5%']);
    if (v.code === DEPOT_VERROUILLE) controle = null;   // un autre poste copie : une autre fois
    else if (v.code) throw new Echec('controle_echoue');
    else controle = true;
  }
  return {
    neuf, secours, controle, menage: fait, illisibles: vue?.illisibles || 0, instantane: c.resume.snapshot_id.slice(0, 8),
    fichiers: c.resume.total_files_processed, octets: c.resume.total_bytes_processed, ajoutes: c.resume.data_added_packed ?? c.resume.data_added,
  };
}

onmessage = ({ data }) => {
  travailler(data).then(
    (resultat) => postMessage({ genre: 'fin', ok: true, resultat }),
    (e) => postMessage({ genre: 'fin', ok: false, code: e?.code && typeof e.code === 'string' ? e.code : 'interne', detail: e instanceof Echec ? e.message : String(e?.name || 'erreur') }),
  );
};

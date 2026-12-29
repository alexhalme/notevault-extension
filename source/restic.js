// Les sauvegardes restic d'une base LOCALE, sans programme à installer.
//
// La page décide (quoi, quand, vers où, avec quels secrets : le trousseau de
// l'usager les ouvre là-bas) ; ici, on valide la demande et on la passe au
// document hors écran (restic/hors-ecran.js), qui fait tourner restic.
//
// ⚠ SECRETS : ils ne font que passer, en mémoire. Jamais de chrome.storage,
// jamais de console.

export const CONTRAT_RESTIC = 'nv-restic-1';
export const TYPES_RESTIC = new Set(['restic-etat', 'restic-autoriser', 'restic-lancer', 'restic-suivre']);

const PAGE = 'restic/hors-ecran.html';
const BASE = /^[A-Za-z0-9_-]{1,80}\.local$/;
const ID = /^[a-z0-9-]{1,40}$/i;
const DEPOT = /^[A-Za-z0-9_-]{1,140}$/;
const CONTENUS = ['chiffre', 'clair'];
const CLE = /^[A-Za-z0-9+/]{43}=$/;
const COPIE = /^[0-9a-f]{64}$/;
const ACTIONS = ['sauvegarder', 'essayer', 'voir-menage', 'menage'];
// Ce que la page peut poser dans l'environnement de restic, et rien d'autre.
const ENV = new Set(['RESTIC_REPOSITORY', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_DEFAULT_REGION', 'RESTIC_REST_USERNAME', 'RESTIC_REST_PASSWORD']);

const refus = (code, message = code) => Object.assign(new Error(message), { code });
const exiger = (vrai, quoi) => { if (!vrai) throw refus('bad_request', `champ invalide : ${quoi}`); };

/** L'origine d'un dépôt `s3:https://…` ou `rest:https://…` ; null si l'adresse ne convient pas. */
export function origineDuDepot(depot) {
  const m = /^(?:s3|rest):(https?:\/\/.+)$/.exec(String(depot || ''));
  if (!m) return null;
  try {
    const u = new URL(m[1]);
    if (u.username || u.password) return null;
    // En clair, seulement vers ce poste : une clé d'accès ne traverse pas un réseau en http.
    if (u.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(u.hostname)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/** La demande de la page, recopiée champ par champ. Lève `bad_request` sinon. */
export function validerTravail(m) {
  exiger(ID.test(m.travail || ''), 'travail');
  exiger(BASE.test(m.base || ''), 'base');
  exiger(ID.test(m.cible || ''), 'cible');
  exiger(['s3', 'rest', 'dossier'].includes(m.genre), 'genre');
  exiger(ACTIONS.includes(m.action), 'action');
  exiger([undefined, null, 'auto', 'signaler'].includes(m.menage), 'menage');
  const copies = m.action === 'menage' ? m.copies : [];
  exiger(Array.isArray(copies) && copies.length <= 5000 && copies.every((c) => typeof c === 'string' && COPIE.test(c)) && (m.action !== 'menage' || copies.length > 0), 'copies');
  exiger(typeof m.motDePasse === 'string' && m.motDePasse.length >= 20, 'motDePasse');
  exiger(m.motDePasseSecours == null || (typeof m.motDePasseSecours === 'string' && m.motDePasseSecours.length >= 20), 'motDePasseSecours');
  const contenu = m.contenu ?? 'chiffre';
  exiger(CONTENUS.includes(contenu), 'contenu');
  // Le dossier que la copie rendra : hpb-clear-usb_sandisk.
  const copie = m.copie ?? m.base.split('.')[0];
  exiger(DEPOT.test(copie), 'copie');
  // Les clés de la base : seulement pour une copie en clair, et jamais retenues.
  const cles = contenu === 'clair' && m.action === 'sauvegarder' ? m.cles : [];
  exiger(Array.isArray(cles) && cles.length <= 200 && (m.action !== 'sauvegarder' || contenu !== 'clair' || cles.length > 0)
    && cles.every((c) => ['note', 'patient'].includes(c?.type) && Number.isInteger(c.id) && CLE.test(c.cle || '')), 'cles');
  const env = {};
  for (const [k, v] of Object.entries(m.env || {})) {
    exiger(ENV.has(k) && typeof v === 'string' && v.length <= 1000, 'env');
    env[k] = v;
  }
  if (m.genre === 'dossier') {
    exiger(DEPOT.test(m.depot || ''), 'depot');
    exiger(!Object.keys(env).length, 'env');
  } else {
    exiger(origineDuDepot(env.RESTIC_REPOSITORY) && env.RESTIC_REPOSITORY.startsWith(`${m.genre}:`), 'RESTIC_REPOSITORY');
  }
  return {
    travail: m.travail, base: m.base, cible: m.cible, genre: m.genre, action: m.action, env, contenu, copie,
    cles: cles.map(({ type, id, cle }) => ({ type, id, cle })),
    depot: m.genre === 'dossier' ? m.depot : null, hote: m.base,
    motDePasse: m.motDePasse, motDePasseSecours: m.motDePasseSecours || null,
    controler: m.controler === true, dejaServi: m.dejaServi === true, menage: m.menage || null, copies: [...copies],
  };
}

let creation = null;
async function horsEcran(geste, corps) {
  if (!(await chrome.offscreen.hasDocument())) {
    creation ??= chrome.offscreen.createDocument({
      url: PAGE, reasons: ['WORKERS'], justification: 'Faire tourner la sauvegarde restic sans figer le navigateur.',
    }).finally(() => { creation = null; });
    await creation;
  }
  const r = await chrome.runtime.sendMessage({ pour: 'restic-hors-ecran', geste, corps });
  if (!r?.ok) throw refus(r?.code || 'interne', r?.message);
  return r.data;
}

const siteAutorise = (origine) => chrome.permissions.contains({ origins: [`${origine}/*`] });

export async function traiterRestic(m) {
  if (m.type === 'restic-etat') {
    exiger(BASE.test(m.base || ''), 'base');
    const sites = {};
    for (const d of (Array.isArray(m.depots) ? m.depots : []).slice(0, 20)) {
      const o = origineDuDepot(d);
      if (o) sites[o] = await siteAutorise(o);
    }
    return { contrat: CONTRAT_RESTIC, contenus: CONTENUS, ...(await horsEcran('etat', { base: m.base })), sites };
  }
  if (m.type === 'restic-suivre') {
    exiger(ID.test(m.travail || ''), 'travail');
    // Sans document, rien ne tourne : ne pas en créer un pour le dire.
    return (await chrome.offscreen.hasDocument()) ? horsEcran('suivre', { travail: m.travail }) : { etat: 'inconnu' };
  }
  if (m.type === 'restic-autoriser') {
    // Donner un dossier ou un site exige un clic dans une page de l'EXTENSION.
    exiger(BASE.test(m.base || ''), 'base');
    const d = { base: m.base, quoi: 'source' };
    if (m.quoi === 'cible') { exiger(ID.test(m.cible || ''), 'cible'); Object.assign(d, { quoi: 'cible', cible: m.cible, nom: String(m.nom || '').slice(0, 60) }); }
    else if (m.quoi === 'site') { const o = origineDuDepot(m.depot); exiger(o, 'depot'); Object.assign(d, { quoi: 'site', site: o }); }
    else exiger(m.quoi === 'source', 'quoi');
    // Une seule fenêtre par base, qui reste ouverte (restic/autoriser.js) : la
    // fermer ou la remplacer ferait perdre les accès déjà donnés.
    const page = chrome.runtime.getURL('restic/autoriser.html');
    const deja = (await chrome.runtime.getContexts({ contextTypes: ['TAB'] }))
      .find((c) => c.documentUrl?.startsWith(`${page}?`) && new URL(c.documentUrl).searchParams.get('base') === m.base);
    if (deja) {
      await chrome.runtime.sendMessage({ pour: 'restic-fenetre', ...d }).catch(() => {});
      await chrome.windows.update(deja.windowId, { focused: true, state: 'normal' });
    } else {
      await chrome.windows.create({ url: `${page}?${new URLSearchParams({ ...d, langue: m.langue === 'en' ? 'en' : 'fr' })}`, type: 'popup', width: 620, height: 520 });
    }
    return { ouvert: true };
  }
  const travail = validerTravail(m);
  if (travail.genre !== 'dossier' && !(await siteAutorise(origineDuDepot(travail.env.RESTIC_REPOSITORY)))) throw refus('site_a_autoriser');
  return horsEcran('lancer', travail);
}

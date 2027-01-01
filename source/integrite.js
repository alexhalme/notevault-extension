// integrite.js — le témoin de la garde de page, côté service worker.
//
// La décision se prend dans integrite-content.js, avant le premier script de
// la page, et ne dépend de rien d'ici. Ce module ne fait que deux choses :
//   - le témoin : la pastille de l'icône et la ligne de la fenêtre disent si
//     la page de l'onglet est vérifiée, et quelle livraison elle porte. La
//     page ne peut pas l'afficher elle-même : un serveur compromis mentirait ;
//   - le recul : un manifeste plus ANCIEN que le dernier vu est refusé, même
//     bien signé. Un serveur ne peut donc pas resservir une vieille livraison.
export const TYPES_INTEGRITE = new Set(['integrite-etat', 'integrite-lire', 'integrite-oublier']);
export const HOTES_GARDES = ['https://notevaultai.alexhal.me'];

const CLE_MAX = 'integrite:seq-max';
// La page livrée en DEV a son propre compte : revenir à la production n'est pas un recul.
const CLE_MAX_DEV = 'integrite:seq-max-dev';
const cleOnglet = (id) => `integrite:onglet:${id}`;
// Le même verdict, avec le document qu'il juge : storage.session se vide quand l'extension se recharge.
const PREFIXE_DOC = 'integrite:document:';
const PAGE_BLOQUEE = 'integrite.html';

async function pastille(tabId, etat) {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: !etat.ok ? '#b3261e' : etat.canal === 'dev' ? '#b45309' : '#1e7b34' });
    await chrome.action.setBadgeText({ tabId, text: !etat.ok ? '!' : etat.canal === 'dev' ? 'DEV' : '✓' });
  } catch { /* onglet fermé */ }
}

/**
 * L'extension vient de se recharger : les pages restées ouvertes n'ont plus de script pour
 * redire leur verdict. Leur politique, elle, tient toujours : si le MÊME document est encore là
 * (documentId, donné par Chrome, jamais par la page), son verdict vaut encore.
 */
async function reprendre() {
  const tout = await chrome.storage.local.get(null);
  await Promise.all(Object.entries(tout).filter(([c]) => c.startsWith(PREFIXE_DOC)).map(async ([c, { documentId, etat }]) => {
    const tabId = Number(c.slice(PREFIXE_DOC.length));
    if ((await chrome.storage.session.get(cleOnglet(tabId)))[cleOnglet(tabId)]) return;
    try {
      await chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, func: () => true });
    } catch { await chrome.storage.local.remove(c); return; }
    // Un nouveau document a pu s'annoncer entre-temps : le sien l'emporte.
    if ((await chrome.storage.session.get(cleOnglet(tabId)))[cleOnglet(tabId)]) return;
    await chrome.storage.session.set({ [cleOnglet(tabId)]: etat });
    await pastille(tabId, etat);
  }));
}
let reprise = null;

/** Le verdict d'un onglet, remis par le script de contenu. */
export async function noterEtat(msg, expediteur) {
  const origine = new URL(expediteur.url || 'about:blank').origin;
  if (expediteur.id !== chrome.runtime.id || !expediteur.tab || expediteur.frameId !== 0 || !HOTES_GARDES.includes(origine)) {
    throw Object.assign(new Error('expéditeur non autorisé'), { code: 'refuse' });
  }
  const tabId = expediteur.tab.id;
  const etat = { ok: msg.ok === true, raison: msg.raison || null, commit: msg.commit || null,
                 seq: Number(msg.seq) || null, cree: msg.cree || null, canal: msg.canal === 'dev' ? 'dev' : null, origine, vu: Date.now() };
  const cleMax = etat.canal === 'dev' ? CLE_MAX_DEV : CLE_MAX;
  if (etat.ok) {
    const max = (await chrome.storage.local.get(cleMax))[cleMax] || 0;
    if (etat.seq < max) {
      Object.assign(etat, { ok: false, raison: 'recul' });
      await chrome.storage.session.set({ [cleOnglet(tabId)]: etat });
      await pastille(tabId, etat);
      // La page est signée, mais périmée : on la quitte.
      await chrome.tabs.update(tabId, { url: chrome.runtime.getURL(`${PAGE_BLOQUEE}?retour=${encodeURIComponent(expediteur.url)}`) });
      return etat;
    }
    if (etat.seq > max) await chrome.storage.local.set({ [cleMax]: etat.seq });
  }
  await chrome.storage.session.set({ [cleOnglet(tabId)]: etat });
  await chrome.storage.local.set({ [PREFIXE_DOC + tabId]: { documentId: expediteur.documentId, etat } });
  await pastille(tabId, etat);
  return etat;
}

/** L'état de l'onglet actif, pour la fenêtre de l'extension. */
export async function lireEtat() {
  await reprise;
  const [onglet] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const max = (await chrome.storage.local.get(CLE_MAX))[CLE_MAX] || null;
  if (!onglet) return { garde: false, max };
  let origine = null;
  try { origine = new URL(onglet.url || '').origin; } catch { /* page interne */ }
  const etat = (await chrome.storage.session.get(cleOnglet(onglet.id)))[cleOnglet(onglet.id)] || null;
  return { garde: HOTES_GARDES.includes(origine), etat: etat && etat.origine === origine ? etat : null, max };
}

/** Oublier la dernière livraison vue : le geste de qui a VOULU remettre une ancienne version. */
export async function oublier() {
  await chrome.storage.local.remove([CLE_MAX, CLE_MAX_DEV]);
  return { oublie: true };
}

export async function traiterIntegrite(msg, expediteur, { interne }) {
  if (msg.type === 'integrite-etat') return noterEtat(msg, expediteur);
  if (!interne) throw Object.assign(new Error('réservé à la fenêtre de l’extension'), { code: 'refuse' });
  if (msg.type === 'integrite-oublier') return oublier();
  return lireEtat();
}

export function brancherIntegrite() {
  reprise = reprendre().catch(() => {});
  chrome.tabs.onRemoved.addListener((tabId) => {
    chrome.storage.session.remove(cleOnglet(tabId)).catch(() => {});
    chrome.storage.local.remove(PREFIXE_DOC + tabId).catch(() => {});
  });
}

// mise-a-jour.js — les fichiers du dossier sont-ils plus récents que l'extension
// que Chrome fait tourner ?
//
// Le dossier peut être partagé par OneDrive, en lecture seule : une nouvelle
// version y arrive toute seule, mais Chrome garde l'ancienne jusqu'au clic ⟳
// (ou au redémarrage). On relit donc notre propre manifest.json, sur le disque.
// Aucun réseau ici. On avertit, on ne recharge pas soi-même : des fichiers venus
// d'ailleurs peuvent n'être qu'à moitié arrivés. Ceux que l'extension a téléchargés
// et vérifiés elle-même, c'est telecharger.js.
import { comparerVersions } from './paquet.js';

export const ALARME = 'nv-mise-a-jour';
const PERIODE_MIN = 10;
const NOTIF = 'nv-mise-a-jour';
const CLE = 'miseAJour';                 // storage.session : { version, avertie }

/** La version écrite dans le dossier, ou null (fichier absent, à moitié écrit). */
export async function versionDisque() {
  try {
    const r = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
    const v = (await r.json())?.version;
    return /^\d+(\.\d+)*$/.test(v || '') ? v : null;
  } catch { return null; }
}

/** `{chargee, disque, aRecharger}` ; un dossier plus ANCIEN ne se signale pas. */
export async function etatMiseAJour() {
  const chargee = chrome.runtime.getManifest().version;
  const disque = await versionDisque();
  return { chargee, disque, aRecharger: !!disque && comparerVersions(disque, chargee) > 0 };
}

export function ouvrirPageExtensions() {
  return chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
}

/** Le mode DEV est-il allumé (mode-dev.js) ? Toute version qui paraît se signale alors, et vite. */
export async function enDev() {
  const fin = (await chrome.storage.session.get('dev:fin'))['dev:fin'];
  return !!fin && Date.now() < fin;
}

/**
 * La version à venir est-elle DISCRÈTE ? L'énoncé signé (telecharger.js) dit la dernière
 * version annoncée : si l'on est à jour de celle-là, on n'avertit pas ; la fenêtre de
 * l'extension le montre à qui le demande. Inconnue : non. En mode DEV, aucune ne l'est.
 */
export async function discrete() {
  if (await enDev()) return false;
  const { annoncee } = (await chrome.storage.local.get('telechargement')).telechargement || {};
  return !!annoncee && comparerVersions(annoncee, chrome.runtime.getManifest().version) <= 0;
}

/**
 * Une passe. On n'avertit qu'à la DEUXIÈME vue de la même version : OneDrive
 * peut écrire manifest.json avant les autres fichiers.
 */
export async function verifierMiseAJour() {
  const e = await etatMiseAJour();
  if (!e.aRecharger || await discrete()) {
    await chrome.storage.session.remove(CLE);
    await chrome.action.setBadgeText({ text: '' });
    await chrome.notifications.clear(NOTIF).catch(() => {});
    return e;
  }
  const vu = (await chrome.storage.session.get(CLE))[CLE];
  if (vu?.version !== e.disque) {
    await chrome.storage.session.set({ [CLE]: { version: e.disque, avertie: false } });
    return e;
  }
  if (vu.avertie) return e;
  await chrome.storage.session.set({ [CLE]: { version: e.disque, avertie: true } });
  // Pastille générale : celle de la garde de page, propre à un onglet, l'emporte.
  await chrome.action.setBadgeBackgroundColor({ color: '#b7791f' });
  await chrome.action.setBadgeText({ text: '⟳' });
  await chrome.notifications.create(NOTIF, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('icone-128.png'),
    title: `Extension NoteVault : version ${e.disque} prête`,
    message: 'Cliquez ici, puis sur ⟳ à côté de NoteVault. Rechargez ensuite NoteVault (F5).',
    requireInteraction: true,
  }).catch(() => { /* notifications désactivées : la pastille et la fenêtre restent */ });
  return e;
}

/** Branche les écouteurs (au chargement du service worker, au niveau racine). */
export function brancherMiseAJour() {
  chrome.alarms.get(ALARME).then((a) => {
    if (!a) chrome.alarms.create(ALARME, { delayInMinutes: 1, periodInMinutes: PERIODE_MIN });
  });
  chrome.alarms.onAlarm.addListener((a) => { if (a.name === ALARME) verifierMiseAJour().catch(() => {}); });
  chrome.notifications.onClicked.addListener((id) => {
    if (id !== NOTIF) return;
    chrome.notifications.clear(id).catch(() => {});
    ouvrirPageExtensions().catch(() => {});
  });
}

// popup-commun.js — ce que la fenêtre montre dans les DEUX versions (NoteVault et
// NoteVault Plus) : la version, une mise à jour prête, la garde de la page.
import { etatMiseAJour, ouvrirPageExtensions } from './mise-a-jour.js';
import { interrompue, proposer } from './telecharger.js';

const $ = (id) => document.getElementById(id);

const RAISONS_INTEGRITE = {
  absent: 'le serveur ne fournit pas de manifeste signé',
  non_signe: 'le manifeste n’est pas signé',
  signature: 'la signature du manifeste est invalide',
  forme: 'le manifeste est illisible pour cette version de l’extension',
  recul: 'la page est plus ancienne que la dernière livraison vue',
  type: 'le document n’est pas une page',
  sw: 'un service worker de la page n’a pas pu être retiré',
};

async function afficherIntegrite() {
  const rep = await chrome.runtime.sendMessage({ type: 'integrite-lire' });
  if (!rep?.ok) throw new Error(rep?.message || 'réponse vide');
  const r = rep.data;
  $('bloc-integrite').hidden = !r.garde;
  if (!r.garde) return;
  const el = $('integrite-etat');
  const e = r.etat;
  if (!e) { el.textContent = 'Cette page s’est ouverte avant l’extension : rechargez-la (F5).'; return; }
  const livree = e.cree ? ` du ${String(e.cree).slice(0, 16).replace('T', ' ')} UTC` : '';
  el.textContent = e.ok
    ? `${e.canal === 'dev' ? 'DEV, vérifiée' : 'Vérifiée'} : seuls les scripts de la livraison ${(e.commit || '').slice(0, 7) || 'sans commit'}${livree} tournent.`
    : `Bloquée : ${RAISONS_INTEGRITE[e.raison] || 'vérification impossible'}.`;
  el.style.color = e.ok ? '' : 'var(--ko)';
}

async function afficherMiseAJour() {
  if (await interrompue()) $('maj-verdict').textContent = 'L’installation précédente a été interrompue. Cliquez « Chercher une mise à jour » pour la reprendre.';
  const e = await etatMiseAJour();
  $('bloc-maj').hidden = !e.aRecharger;
  if (e.aRecharger) $('maj-texte').textContent = `La version ${e.disque} est sur ce poste, mais Chrome utilise encore la ${e.chargee}.`;
}

$('version').textContent = `v${chrome.runtime.getManifest().version}`;
$('maj-ouvrir').addEventListener('click', () => ouvrirPageExtensions());

// « Chercher une mise à jour ». S'il y en a une, la page des mises à jour l'installe :
// cette fenêtre se ferme au premier clic ailleurs, et couperait l'écriture.
const REFUS_MAJ = {
  refuse: 'Refusé : la version en ligne n’est pas signée par NoteVault.',
  connexion: 'Une nouvelle version est prête. Ouvrez NoteVault, connectez-vous aux services en ligne, puis réessayez.',
  injoignable: 'GitHub ne répond pas. Réessayez plus tard.',
};
$('maj-chercher').addEventListener('click', async () => {
  $('maj-chercher').disabled = true;
  $('maj-verdict').textContent = 'Recherche…';
  try {
    if (await proposer({ changer: true })) { await chrome.tabs.create({ url: chrome.runtime.getURL('installer.html#installer') }); return; }
    $('maj-verdict').textContent = 'Vous avez la plus récente.';
  } catch (e) {
    $('maj-verdict').textContent = REFUS_MAJ[e?.code] || `La recherche a échoué : ${e?.message || e}`;
  } finally { $('maj-chercher').disabled = false; }
});

export async function afficherCommun() {
  await afficherMiseAJour();
  await afficherIntegrite();
}

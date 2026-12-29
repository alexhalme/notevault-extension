// NoteVault, la version de base : la garde de la page ; le tuyau d'impression
// (impression.js), une requête IPP vers UNE imprimante que la personne a
// autorisée dans Chrome ; et les sauvegardes restic de sa base (restic.js), vers
// les dossiers et les sites qu'elle a autorisés de même. Et ses propres mises à
// jour, prises sur GitHub et vérifiées (telecharger.js).
import { TYPES_IMPRESSION, traiterImpression } from './impression.js';
import { TYPES_INTEGRITE, traiterIntegrite, brancherIntegrite } from './integrite.js';
import { TYPES_RESTIC, traiterRestic, CONTRAT_RESTIC } from './restic.js';
import { ALARME, versionDisque, verifierMiseAJour, brancherMiseAJour } from './mise-a-jour.js';
import './signature.js';
import { brancherTelechargement, installer, passe } from './telecharger.js';

const refus = (e) => ({ ok: false, code: e?.code || 'internal', message: String(e?.message || e) });

// Notre script de contenu et notre fenêtre. Les messages du moteur restic (`pour`)
// vont à ses propres pages : ne pas y répondre.
chrome.runtime.onMessage.addListener((msg, expediteur, repondre) => {
  if (!TYPES_INTEGRITE.has(msg?.type)) return false;
  const interne = String(expediteur?.url || '').startsWith(chrome.runtime.getURL(''));
  traiterIntegrite(msg, expediteur, { interne }).then((data) => repondre({ ok: true, data }), (e) => repondre(refus(e)));
  return true;
});

// La page NoteVault : elle peut savoir qu'on est là, imprimer et sauvegarder.
chrome.runtime.onMessageExternal.addListener((msg, _expediteur, repondre) => {
  if (TYPES_IMPRESSION.has(msg?.type)) {
    traiterImpression(msg).then((data) => repondre({ ok: true, data }),
      (e) => repondre({ ...refus(e), ...(e?.origine && { origine: e.origine }) }));
    return true;
  }
  if (TYPES_RESTIC.has(msg?.type)) {
    traiterRestic(msg).then((data) => repondre({ ok: true, data }), (e) => repondre(refus(e)));
    return true;
  }
  if (msg?.type !== 'ping') {
    repondre({ ok: false, code: 'extension_absente', message: 'demande NoteVault Plus' });
    return false;
  }
  versionDisque().then((disque) => repondre({
    ok: true, edition: 'base', version: chrome.runtime.getManifest().version, disque, integrite: 'garde-page-1', impression: 'tuyau-ipp-1', restic: CONTRAT_RESTIC,
  }));
  return true;
});

brancherIntegrite();
brancherMiseAJour();
brancherTelechargement(ALARME);

// Pour les essais (Playwright `worker.evaluate`).
globalThis.nvMiseAJour = { verifierMiseAJour, installer, passe };

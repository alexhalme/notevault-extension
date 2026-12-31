// installer.js — la page des mises à jour : montrer le dossier de l'extension une
// fois, redonner l'accès quand Chrome le reprend, installer (telecharger.js).
import { adopterDossier, installer, lireDossier, proposer, sauvegardeEnCours } from './telecharger.js';

const $ = (id) => document.getElementById(id);
const chargee = chrome.runtime.getManifest().version;
$('installee').textContent = chargee;

const ERREURS = {
  autre_dossier: 'Ce n’est pas le dossier de cette extension. Choisissez celui que vous avez donné à Chrome avec « Charger l’extension non empaquetée ».',
  lecture_seule: 'Chrome ne peut pas écrire dans ce dossier. S’il est partagé en lecture seule, c’est la personne qui le partage qui fait les mises à jour.',
  permission: 'L’accès au dossier n’a pas été accordé.',
  connexion: 'Une nouvelle version est prête. Ouvrez NoteVault, connectez-vous aux services en ligne, puis réessayez.',
  injoignable: 'GitHub ne répond pas. Réessayez plus tard.',
  refuse: 'Refusé : ce paquet n’est pas signé par NoteVault. Rien n’a été installé.',
  sauvegarde: 'Une sauvegarde est en cours. Réessayez quand elle sera finie.',
};
function dire(texte, ok = null) {
  $('verdict').textContent = texte;
  $('verdict').className = ok === null ? '' : ok ? 'ok' : 'ko';
}
const direErreur = (e) => { if (e?.name !== 'AbortError') dire(ERREURS[e?.code] || `La mise à jour a échoué : ${e?.message || e}`, false); };

let geste = null;
function offrir(texte, bouton, f) {
  $('texte').textContent = texte;
  $('geste').hidden = !bouton;
  $('geste').textContent = bouton || '';
  geste = f;
}
$('geste').addEventListener('click', async () => {
  $('geste').disabled = true;
  dire('');
  try { await geste(); } catch (e) { direErreur(e); } finally { $('geste').disabled = false; }
});

async function choisir() {
  await adopterDossier(await globalThis.showDirectoryPicker({ id: 'nv-extension', mode: 'readwrite' }));
  dire('Dossier reconnu.', true);
  await afficher();
}

async function mettreAJour() {
  // Le clic d'abord : Chrome n'accepte la demande que tout de suite après.
  const d = await lireDossier();
  if (await d.requestPermission({ mode: 'readwrite' }) !== 'granted') throw Object.assign(new Error(), { code: 'permission' });
  if (await sauvegardeEnCours()) throw Object.assign(new Error(), { code: 'sauvegarde' });
  dire('Téléchargement et vérification…');
  const fait = await installer({ changer: true });
  if (!fait) { await afficher(); return; }
  dire(`${fait.edition === 'plus' ? 'NoteVault Plus' : 'NoteVault'} ${fait.version} installé. Rechargez NoteVault (F5).`, true);
  setTimeout(() => chrome.runtime.reload(), 2500);
}

/** Venu du bouton « Chercher une mise à jour » : installer sans autre clic, si l'accès au dossier tient. */
let demandee = location.hash === '#installer';

async function afficher() {
  if (!(await lireDossier())) {
    offrir('Montrez une seule fois le dossier de l’extension, celui que vous venez de charger dans Chrome. Elle y installera ensuite ses mises à jour, après avoir vérifié leur signature.', 'Choisir le dossier…', choisir);
    return;
  }
  offrir('Recherche…', null, null);
  let offre;
  try { offre = await proposer({ changer: true }); } catch (e) {
    offrir('Les mises à jour se font toutes seules quand NoteVault est fermé.', 'Réessayer', afficher);
    direErreur(e);
    return;
  }
  if (!offre) { offrir('C’est la plus récente. Les mises à jour se font toutes seules quand NoteVault est fermé. Si Chrome propose « Autoriser à chaque visite », choisissez-le : il ne redemandera plus.', null, null); return; }
  const quoi = `${offre.edition === 'plus' ? 'NoteVault Plus' : 'NoteVault'} ${offre.version}`;
  offrir(`${quoi} est disponible. Enregistrez votre travail : il faudra recharger NoteVault (F5) après l’installation.`, `Installer ${quoi}`, mettreAJour);
  if (demandee) {
    demandee = false;
    if (await (await lireDossier()).queryPermission({ mode: 'readwrite' }) === 'granted') $('geste').click();
  }
}
afficher().catch(direErreur);

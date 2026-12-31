// installer.js — la page des mises à jour : montrer le dossier de l'extension une
// fois, redonner l'accès quand Chrome le reprend, installer (telecharger.js).
import { adopterDossier, installer, interrompue, lireDossier, proposer, sauvegardeEnCours } from './telecharger.js';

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
const bloque = (fichier) => `Windows ou l’antivirus de ce poste a refusé le fichier « ${fichier} ». La mise à jour n’est pas installée, et l’ancienne version continue de marcher. Ne réessayez pas : avisez la personne qui gère NoteVault.`;
const direErreur = (e) => { if (e?.name !== 'AbortError') dire(e?.code === 'bloque' ? bloque(e.message) : ERREURS[e?.code] || `La mise à jour a échoué : ${e?.message || e}`, false); };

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

// ── pendant l'écriture : une barre, et Chrome demande confirmation avant de fermer ──
const TITRE = document.title;
const retenir = (e) => { e.preventDefault(); };
function avancer(etape, faits, total) {
  const pct = etape === 'ecrire' && total ? Math.floor((100 * faits) / total) : null;
  if (pct === null) $('barre').removeAttribute('value'); else { $('barre').max = total; $('barre').value = faits; }
  $('etape').textContent = { telecharger: 'Téléchargement…', verifier: 'Vérification de la signature…' }[etape] || `Installation : ${faits} fichiers sur ${total}`;
  document.title = `${pct === null ? '' : `${pct} % · `}Ne fermez pas cet onglet`;
}
function occuper(oui) {
  $('travail').hidden = !oui;
  $('geste').hidden = oui;
  $('texte').hidden = oui;
  if (oui) { avancer('telecharger'); addEventListener('beforeunload', retenir); return; }
  document.title = TITRE;
  removeEventListener('beforeunload', retenir);
}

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
  occuper(true);
  let fait;
  try { fait = await installer({ changer: true, dire: avancer }); } finally { occuper(false); }
  if (!fait) { await afficher(); return; }
  offrir('', null, null);
  document.title = 'Terminé';
  dire(`Terminé : ${fait.edition === 'plus' ? 'NoteVault Plus' : 'NoteVault'} ${fait.version} est installé. Cet onglet va se fermer. Rechargez ensuite NoteVault (F5).`, true);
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
  const coupee = await interrompue();
  let offre;
  try { offre = await proposer({ changer: true }); } catch (e) {
    offrir('Les mises à jour se font toutes seules quand NoteVault est fermé.', 'Réessayer', afficher);
    if (coupee && e?.code === 'connexion') dire('L’installation précédente a été interrompue avant la fin. Pour la reprendre, ouvrez NoteVault, connectez-vous aux services en ligne, puis cliquez « Réessayer ».', false);
    else direErreur(e);
    return;
  }
  if (!offre) { offrir('C’est la plus récente. Les mises à jour se font toutes seules quand NoteVault est fermé. Si Chrome propose « Autoriser à chaque visite », choisissez-le : il ne redemandera plus.', null, null); return; }
  if (coupee) dire('L’installation précédente a été interrompue avant la fin. Reprenez-la ici.', false);
  const quoi = `${offre.edition === 'plus' ? 'NoteVault Plus' : 'NoteVault'} ${offre.version}`;
  offrir(`${quoi} est disponible. Enregistrez votre travail : il faudra recharger NoteVault (F5) après l’installation.`, `${coupee ? 'Reprendre l’installation de' : 'Installer'} ${quoi}`, mettreAJour);
  if (demandee) {
    demandee = false;
    if (await (await lireDossier()).queryPermission({ mode: 'readwrite' }) === 'granted') $('geste').click();
  }
}
afficher().catch(direErreur);

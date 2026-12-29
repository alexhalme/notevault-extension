// integrite-page.js — la page où l'extension amène un onglet dont la page
// NoteVault est signée mais périmée (integrite.js, raison « recul »).
const retour = new URLSearchParams(location.search).get('retour') || '';
// On ne retourne que vers la page gardée : jamais une adresse arbitraire.
const sure = /^https:\/\/notevaultai\.alexhal\.me\//.test(retour) ? retour : 'https://notevaultai.alexhal.me/';

document.getElementById('recharger').addEventListener('click', () => { location.replace(sure); });
document.getElementById('oublier').addEventListener('click', async (e) => {
  e.preventDefault();
  const r = await chrome.runtime.sendMessage({ type: 'integrite-oublier' });
  document.getElementById('etat').textContent = r?.ok
    ? 'Oublié. « Réessayer » acceptera la version que sert le serveur.'
    : `Échec : ${r?.message || 'réponse vide'}`;
});

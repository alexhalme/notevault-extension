// verifier.js — la page « Vérifier une mise à jour » (paquet.js fait le travail).
// Un onglet, pas la fenêtre de l'extension : celle-ci se ferme dès que le
// sélecteur de fichiers prend le focus.
import { verifierPaquet, comparerVersions } from './paquet.js';

const RAISONS = {
  forme: 'Refusé : le fichier de signature est illisible.',
  signature: 'Refusé : la signature n’est pas la nôtre. N’installez pas ce zip.',
  contenu: 'Refusé : le zip ne correspond pas à sa signature. N’installez pas ce zip.',
};
const { version: installee, name: nomInstalle } = chrome.runtime.getManifest();
const NOMS = { base: 'NoteVault', plus: 'NoteVault Plus' };
const verdict = document.getElementById('verdict');
const suite = document.getElementById('suite');
document.getElementById('installee').textContent = installee;

function dire(texte, ok = null) {
  verdict.textContent = texte;
  verdict.className = ok === null ? '' : ok ? 'ok' : 'ko';
}

document.getElementById('fichiers').addEventListener('change', async (ev) => {
  suite.hidden = true;
  const choisis = [...ev.target.files];
  const zip = choisis.find((f) => /\.zip$/i.test(f.name));
  const sig = choisis.find((f) => /\.json$/i.test(f.name));
  if (choisis.length !== 2 || !zip || !sig) { dire('Il faut choisir les deux fichiers ensemble : le .zip et le .signature.json.', false); return; }
  dire('Vérification…');
  try {
    const r = await verifierPaquet(new Uint8Array(await zip.arrayBuffer()), await sig.text());
    if (!r.ok) { dire(RAISONS[r.raison], false); return; }
    if (NOMS[r.edition] !== nomInstalle) { dire(`Signature valide, mais c’est ${NOMS[r.edition] || 'une autre extension'}. La vôtre est ${nomInstalle}.`, false); return; }
    const sens = comparerVersions(r.version, installee);
    // Signée mais plus vieille : elle pourrait ramener un défaut déjà corrigé.
    if (sens < 0) { dire(`Signature valide, mais la version ${r.version} est plus ancienne que la vôtre. Ne l’installez pas.`, false); return; }
    if (sens === 0) { dire(`Signature valide. C’est la version ${r.version}, déjà installée.`, true); return; }
    dire(`Signature valide : version ${r.version}. Vous pouvez l’installer.`, true);
    suite.hidden = false;
  } catch (e) {
    dire(`La vérification a échoué : ${e?.message || e}`, false);
  }
});

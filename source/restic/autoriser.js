// La fenêtre où l'usager donne à l'extension les dossiers et les sites de ses
// sauvegardes. UNE seule par base, qui reste ouverte. Mesuré (2026-12-25) :
//   - Chrome reprend l'accès à un dossier dès que la fenêtre qui l'a reçu se
//     ferme, même si NoteVault est ouvert ; derrière une autre, elle le garde ;
//   - « Autoriser à chaque visite » n'est offert qu'au DEUXIÈME redémarrage de
//     Chrome où on le redemande, si la fenêtre était ouverte à la fermeture ;
//     ce seul clic vaut alors pour tous les dossiers, et pour de bon.
const q = new URLSearchParams(location.search);
const base = q.get('base') || '';
const attendu = base.replace('.', '-');
const en = q.get('langue') === 'en';

const T = en ? {
  titre: 'Backup access', texte: 'Chrome requires you to give each folder yourself. Your backups are encrypted by restic before they leave this computer.',
  source: 'Your database', sourceAide: `The folder of your database (it contains “ovai-base.json”). It is only read.`,
  cible: 'Backup folder', cibleAide: 'A disk, a USB drive or a network folder. Avoid OneDrive: a mistake there would affect both copies.',
  siteAide: 'The site that receives the encrypted backups.',
  choisir: 'Choose folder…', redonner: 'Give access again', changer: 'Change…', permettre: 'Allow', accorde: 'Access given', manque: 'To do', redemande: 'Chrome is asking again',
  garder: 'Keep this window open (you can minimise it): Chrome takes folder access back when it closes. When Chrome offers “Allow on every visit”, choose it; you will not need this window any more.',
  refus: 'Access was not granted.', nom: `This is not the right folder: choose the one of “${attendu}”, which contains “ovai-base.json”.`, dedans: 'This folder is inside the database itself. Choose one elsewhere.', erreur: 'This folder cannot be used.',
} : {
  titre: 'Accès pour les sauvegardes', texte: 'Chrome exige que vous donniez chaque dossier vous-même. Vos sauvegardes sont chiffrées par restic avant de quitter ce poste.',
  source: 'Votre base', sourceAide: `Le dossier de votre base (il contient « ovai-base.json »). Il est seulement lu.`,
  cible: 'Dossier de sauvegarde', cibleAide: 'Un disque, une clé USB ou un dossier réseau. Évitez OneDrive : une erreur y toucherait les deux copies.',
  siteAide: 'Le site qui reçoit les sauvegardes chiffrées.',
  choisir: 'Choisir le dossier…', redonner: 'Redonner l’accès', changer: 'Changer…', permettre: 'Permettre', accorde: 'Accès donné', manque: 'À faire', redemande: 'Chrome le redemande',
  garder: 'Gardez cette fenêtre ouverte (vous pouvez la réduire) : Chrome reprend l’accès aux dossiers quand elle se ferme. Quand Chrome offre « Autoriser à chaque visite », choisissez-le ; cette fenêtre ne servira plus.',
  refus: 'L’accès n’a pas été accordé.', nom: `Ce n’est pas le bon dossier : choisissez celui de « ${attendu} », qui contient « ovai-base.json ».`, dedans: 'Ce dossier est dans la base elle-même. Choisissez-en un ailleurs.', erreur: 'Ce dossier ne peut pas servir.',
};

const $ = (id) => document.getElementById(id);
const dire = (texte) => { $('etat').textContent = texte; };

// Les lignes : `source`, `cible:<id>`, `site:<origine>`.
const lignes = new Map([['source', { titre: T.source, aide: T.sourceAide, cle: dossiers.cleSource(base), mode: 'read' }]]);
function ajouter({ quoi, cible, nom, site }) {
  if (quoi === 'cible' && cible) lignes.set(`cible:${cible}`, { titre: nom || T.cible, aide: T.cibleAide, cle: dossiers.cleCible(base, cible), mode: 'readwrite' });
  if (quoi === 'site' && site) lignes.set(`site:${site}`, { titre: site, aide: T.siteAide, site });
}

/** Le bon dossier dit la bonne identité (ovai-base.json) ; son nom et sa place sont libres. */
async function bonneSource(h) {
  try {
    return JSON.parse(await (await (await h.getFileHandle('ovai-base.json')).getFile()).text()).base === base;
  } catch {
    return false;
  }
}

/** Range un dossier choisi. Rend l'explication d'un refus, ou null. */
async function retenir(l, h) {
  if (l.mode === 'read') {
    if (!(await bonneSource(h))) return T.nom;
  } else {
    const source = await dossiers.lire(dossiers.cleSource(base));
    if (source && (await source.resolve(h).catch(() => null)) !== null) return T.dedans;
  }
  await dossiers.ecrire(l.cle, h);
  return null;
}

async function etatDe(l) {
  if (l.site) return (await chrome.permissions.contains({ origins: [`${l.site}/*`] })) ? 'granted' : 'jamais';
  l.h = await dossiers.lire(l.cle).catch(() => null);
  return l.h ? l.h.queryPermission({ mode: l.mode }) : 'jamais';
}

async function agir(l, geste) {
  dire('');
  try {
    if (geste === 'site') { if (!(await chrome.permissions.request({ origins: [`${l.site}/*`] }))) dire(T.refus); }
    else if (geste === 'redonner') { if ((await l.h.requestPermission({ mode: l.mode })) !== 'granted') dire(T.refus); }
    else dire((await retenir(l, await showDirectoryPicker({ mode: l.mode, id: l.mode }))) || '');
  } catch (e) {
    if (e?.name !== 'AbortError') dire(T.erreur);
  }
  await montrer();
}

function bouton(texte, l, geste, second = false) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = texte;
  b.dataset.geste = geste;
  if (second) b.className = 'second';
  b.onclick = () => agir(l, geste);
  return b;
}

async function montrer() {
  const etats = await Promise.all([...lignes.values()].map(etatDe));
  $('lignes').replaceChildren(...[...lignes].map(([id, l], i) => {
    const li = document.createElement('li');
    li.dataset.id = id;
    li.dataset.etat = etats[i];
    const texte = document.createElement('div');
    for (const [balise, t] of [['strong', l.titre], ['span', l.aide], ['em', etats[i] === 'granted' ? `${T.accorde}${l.h ? ` : ${l.h.name}` : ''}` : etats[i] === 'jamais' ? T.manque : T.redemande]]) {
      const e = document.createElement(balise);
      e.textContent = t;
      texte.append(e);
    }
    li.append(texte);
    if (etats[i] !== 'granted') li.append(l.site ? bouton(T.permettre, l, 'site') : l.h ? bouton(T.redonner, l, 'redonner') : bouton(T.choisir, l, 'choisir'));
    if (l.h) li.append(bouton(T.changer, l, 'choisir', true));
    return li;
  }));
  $('garder').hidden = ![...lignes.values()].some((l, i) => !l.site && etats[i] === 'granted');
}

chrome.runtime.onMessage.addListener((m, expediteur) => {
  if (m?.pour !== 'restic-fenetre' || expediteur.id !== chrome.runtime.id || m.base !== base) return;
  ajouter(m);
  montrer();
});

(async () => {
  document.documentElement.lang = en ? 'en' : 'fr';
  document.title = `NoteVault — ${T.titre}`;
  $('titre').textContent = T.titre;
  $('texte').textContent = T.texte;
  $('garder').textContent = T.garder;
  const prefixe = dossiers.cleCible(base, '');
  for (const cle of await dossiers.cles()) if (String(cle).startsWith(prefixe)) ajouter({ quoi: 'cible', cible: cle.slice(prefixe.length) });
  ajouter(Object.fromEntries(q));
  await montrer();
  window.onfocus = montrer;
})();

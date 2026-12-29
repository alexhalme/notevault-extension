// Le document hors écran : il tient l'ouvrier pendant qu'il travaille. Une
// copie commencée se finit même si l'onglet NoteVault se ferme ou se
// verrouille ; ses secrets vivent dans l'ouvrier, détruit à la fin.
const travaux = new Map();   // id -> { etat, etape, part, resultat, code, base, cible }
const file = [];
let actif = null;            // { id, ouvrier }

function suivant() {
  if (actif || !file.length) return;
  const demande = file.shift();
  const t = travaux.get(demande.travail);
  const ouvrier = new Worker('ouvrier.js');
  actif = { id: demande.travail, ouvrier };
  const finir = (plus) => {
    Object.assign(t, { etat: 'fini', fini: Date.now() }, plus);
    ouvrier.terminate();
    actif = null;
    suivant();
  };
  t.etat = 'en_cours';
  ouvrier.onmessage = ({ data: m }) => {
    if (m.genre === 'etape') Object.assign(t, { etape: m.nom, part: m.part ?? null, fichiers: m.fichiers ?? t.fichiers });
    else if (m.genre === 'fin') finir(m.ok ? { ok: true, resultat: m.resultat } : { ok: false, code: m.code, detail: m.detail });
  };
  ouvrier.onerror = (e) => finir({ ok: false, code: 'interne', detail: String(e.message || '').slice(0, 200) });
  ouvrier.postMessage(demande);
}

async function permission(cle, mode) {
  const h = await dossiers.lire(cle);
  return h ? { nom: h.name, permission: await h.queryPermission({ mode }) } : null;
}

const GESTES = {
  async etat({ base }) {
    const cibles = {};
    const prefixe = dossiers.cleCible(base, '');
    for (const cle of await dossiers.cles()) {
      if (String(cle).startsWith(prefixe)) cibles[cle.slice(prefixe.length)] = await permission(cle, 'readwrite');
    }
    const moteur = await fetch('restic.wasm', { method: 'HEAD' }).then((r) => r.ok, () => false);
    return { moteur, source: await permission(dossiers.cleSource(base), 'read'), cibles };
  },
  lancer(demande) {
    // Le même travail redemandé (page rechargée) ne repart pas.
    if (!travaux.has(demande.travail)) {
      const enCours = [...travaux].find(([, t]) => t.etat !== 'fini' && t.base === demande.base && t.cible === demande.cible);
      // `action` : la page ne doit pas prendre la fin d'un ménage pour celle d'une copie.
      if (enCours) return { travail: enCours[0], deja: true, action: enCours[1].action };
      travaux.set(demande.travail, { etat: 'attente', action: demande.action, base: demande.base, cible: demande.cible });
      file.push(demande);
      suivant();
    }
    return { travail: demande.travail, action: demande.action };
  },
  /** Se recharger maintenant couperait-il un travail ? (telecharger.js) */
  occupe() { return Boolean(actif || file.length); },
  suivre({ travail }) {
    const t = travaux.get(travail);
    return t ? { ...t } : { etat: 'inconnu' };
  },
};

chrome.runtime.onMessage.addListener((m, expediteur, repondre) => {
  if (m?.pour !== 'restic-hors-ecran' || expediteur.id !== chrome.runtime.id) return undefined;
  Promise.resolve().then(() => GESTES[m.geste](m.corps)).then((data) => repondre({ ok: true, data }), (e) => repondre({ ok: false, code: 'interne', message: String(e?.name || e) }));
  return true;
});

// integrite-content.js — la garde de la page NoteVault.
//
// La page sans serveur garde ses clés chez l'usager, mais son JavaScript vient
// du serveur : un serveur compromis pourrait en servir un autre, qui lirait
// tout une fois la passkey posée. Ce script tourne à `document_start`, donc
// AVANT le premier script de la page, sur tout document de l'origine (cadres
// compris), et n'y laisse tourner que ce que porte un manifeste SIGNÉ par une
// clé qui ne vit pas sur le serveur (frontend/scripts/sceller-pages.mjs).
//
// Tout est synchrone, exprès : lecture du manifeste (XHR synchrone),
// vérification de la signature (signature.js), pose de la politique en balise
// <meta>. Le moindre `await` laisserait la page démarrer avant le verdict.
// Éprouvé dans extension/banc/essai_integrite_contenu.py : la balise posée ici
// tient aussi sur un document servi par le service worker de la page, ce qu'un
// en-tête modifié par declarativeNetRequest ne fait pas.
//
// Le service worker de la page (le hors-ligne, /api/ajouts/sw.js) vient du
// serveur lui aussi, et rien ne permet d'en vérifier le script : trafiqué, il
// verrait passer tout ce que la page échange (l'import Gerio, en clair). Sous la
// garde il n'y en a donc pas : on le désinscrit, et si ce document a été servi
// sous son contrôle on le ferme et on le recharge. La politique n'admet plus que
// des workers « blob: », ce qui refuse aussi toute nouvelle inscription.
//
// Sans manifeste valide : `script-src 'none'`. La page ne démarre pas, et le
// dit. Il n'y a pas de bouton « continuer quand même ».
(() => {
  const MANIFESTE = '/local/manifeste-page.json';
  const FERMEE = "script-src 'none'; worker-src 'none'; base-uri 'none'";
  // Les documents qui ne peuvent rien exécuter : on n'y touche pas.
  const INERTES = /^(text\/plain|application\/json|application\/pdf|text\/css|text\/javascript|application\/javascript|image\/(?!svg)[\w.+-]+|audio\/[\w.+-]+|video\/[\w.+-]+)$/;
  const RETOURS = new Set(['nv-ajouts', 'nv-session-renouvelee']);
  // Posée EN PLUS de celle du manifeste (deux politiques se cumulent) : ni
  // worker par adresse, ni service worker.
  const SANS_SW = 'worker-src blob:';
  const CLE_ESSAIS = 'nv-garde-sw';

  const origine = self.origin;
  if (!origine || origine === 'null') return;   // origine opaque : ni stockage ni clés à protéger
  const type = document.contentType || '';
  if (INERTES.test(type)) return;

  // Le mode DEV est-il allumé ? L'extension le dit par un en-tête qu'elle pose elle-même sur
  // la réponse, et qu'elle efface sinon (mode-dev.js) ; NoteVault seul n'a ni l'un ni l'autre.
  const modeDev = (x) => {
    try {
      const m = chrome.runtime.getManifest();
      return !!m.declarative_net_request && m.permissions.includes('declarativeNetRequestWithHostAccess') && x.getResponseHeader('X-NV-Mode') === 'dev';
    } catch { return false; }
  };

  /** Le manifeste, lu et vérifié. Rend `{ok, raison, politique, commit, seq, cree, canal}`. */
  function lire() {
    let brut;
    let dev = false;
    try {
      const x = new XMLHttpRequest();
      x.open('GET', origine + MANIFESTE, false);
      x.setRequestHeader('Cache-Control', 'no-cache');
      x.send();
      if (x.status !== 200) return { ok: false, raison: 'absent' };
      dev = modeDev(x);
      brut = JSON.parse(x.responseText);
    } catch { return { ok: false, raison: 'absent' }; }
    try {
      if (typeof brut.manifeste !== 'string' || typeof brut.signature !== 'string') return { ok: false, raison: 'non_signe' };
      const { verifier, CLE_DEV } = globalThis.nvSignature;
      const bon = verifier('page', brut.manifeste, brut.signature);
      const bonDev = !bon && dev && verifier('page-dev', brut.manifeste, brut.signature, [CLE_DEV]);
      if (!bon && !bonDev) return { ok: false, raison: 'signature' };
      const m = JSON.parse(brut.manifeste);
      if (m.v !== 1 || typeof m.politique !== 'string' || !m.politique.startsWith('script-src ') || !Number.isFinite(m.seq)) {
        return { ok: false, raison: 'forme' };
      }
      return { ok: true, raison: null, politique: m.politique, commit: m.commit || null, seq: m.seq, cree: m.cree || null, canal: bonDev ? 'dev' : null };
    } catch { return { ok: false, raison: 'signature' }; }
  }

  // ── le service worker de la page : aucun sous la garde ──
  let sw = null;
  try { sw = navigator.serviceWorker || null; } catch { /* contexte sans service worker */ }
  const desinscrire = () => (sw
    ? sw.getRegistrations().then((rs) => Promise.all(rs.map((r) => r.unregister()))).catch(() => {})
    : Promise.resolve());
  const essais = () => { try { return Number(sessionStorage.getItem(CLE_ESSAIS)) || 0; } catch { return 0; } };
  const controle = !!sw?.controller;
  const retrait = desinscrire();
  /** Ferme ce document et le recharge une fois le service worker retiré. */
  const relancer = () => {
    if (window.top !== window) return;
    try { sessionStorage.setItem(CLE_ESSAIS, String(essais() + 1)); } catch { /* sans stockage */ }
    try { window.stop(); } catch { /* déjà arrêté */ }
    desinscrire().then(() => location.reload());
  };
  // Deux rechargements n'ont pas suffi : on ferme, et on le dit.
  const tetu = controle && essais() >= 2;

  const verdict = controle ? { ok: false, raison: 'sw' } : lire();
  const politique = verdict.ok ? verdict.politique : FERMEE;

  // Un document qui n'est pas du HTML mais sait exécuter (SVG, XHTML, XML) : la
  // balise <meta> n'y vaut rien. On l'arrête net.
  const racine = document.documentElement;
  if (type !== 'text/html' || !racine) {
    try { window.stop(); } catch { /* déjà arrêté */ }
    if (racine) racine.remove();
    signaler({ ok: false, raison: 'type' });
    return;
  }
  const tete = document.head || racine.insertBefore(document.createElement('head'), racine.firstChild);
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = politique;
  tete.insertBefore(meta, tete.firstChild);
  const sans = document.createElement('meta');
  sans.httpEquiv = 'Content-Security-Policy';
  sans.content = SANS_SW;
  tete.insertBefore(sans, tete.firstChild);

  if (controle && !tetu && window.top === window) {
    // Servi sous un service worker non vérifié : rien n'a tourné (politique
    // fermée ci-dessus), on le retire et on recommence sans lui.
    try { sessionStorage.setItem(CLE_ESSAIS, String(essais() + 1)); } catch { /* sans stockage */ }
    retrait.then(() => location.reload());
    return;
  }
  if (!controle) {
    try { sessionStorage.removeItem(CLE_ESSAIS); } catch { /* sans stockage */ }
    // Un service worker qui s'emparerait de la page en cours de route.
    sw?.addEventListener('controllerchange', relancer);
  }

  function signaler(etat) {
    if (window.top !== window) return;   // le témoin parle de l'onglet, pas d'un cadre
    try {
      chrome.runtime.sendMessage({ type: 'integrite-etat', ok: etat.ok, raison: etat.raison || null,
        commit: etat.commit || null, seq: etat.seq || null, cree: etat.cree || null, canal: etat.canal || null });
    } catch { /* extension rechargée : ce script est orphelin */ }
  }
  // Chrome prépare parfois la page d'avance, pendant qu'on tape l'adresse : elle n'est l'onglet
  // qu'une fois affichée, et le service worker refuse un message venu avant.
  if (document.prerendering) document.addEventListener('prerenderingchange', () => signaler(verdict), { once: true });
  else signaler(verdict);

  const pret = (f) => (document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', f, { once: true }) : f());

  if (!verdict.ok) {
    const RAISONS = {
      absent: 'le serveur ne fournit pas de manifeste signé pour cette page.',
      non_signe: 'le manifeste de cette page n’est pas signé.',
      signature: 'la signature du manifeste est invalide : le serveur sert autre chose que ce qui a été livré.',
      forme: 'le manifeste est signé, mais illisible pour cette version de l’extension.',
      sw: 'un service worker de cette page est resté actif malgré deux tentatives de le retirer.',
    };
    pret(() => {
      if (window.top !== window) { document.body?.replaceChildren(); return; }
      const boite = document.createElement('div');
      boite.setAttribute('style', 'font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:15vh auto;padding:24px;border:2px solid #b3261e;border-radius:8px;color:#1b1b1b;background:#fff');
      const titre = document.createElement('h1');
      titre.setAttribute('style', 'font-size:20px;margin:0 0 12px;color:#b3261e');
      titre.textContent = 'Page NoteVault non vérifiée';
      const texte = document.createElement('p');
      texte.textContent = `L’extension NoteVault a bloqué cette page : ${RAISONS[verdict.raison] || 'vérification impossible.'} Aucun script n’a été lancé, vos clés n’ont pas été demandées.`;
      const suite = document.createElement('p');
      suite.textContent = 'Ne saisissez rien ici. Si une livraison vient d’avoir lieu, rechargez ; sinon, prévenez la personne qui administre le serveur.';
      boite.append(titre, texte, suite);
      (document.body || racine).replaceChildren(boite);
    });
    return;
  }

  // Les petites fenêtres de retour de l'annuaire (/api/ajouts/retour, le
  // renouvellement de session) préviennent la page qui les a ouvertes par un
  // script en ligne, que la politique refuse. On le fait à sa place : le
  // message ne porte qu'un type connu et un booléen.
  if (window.top === window && window.opener) {
    pret(() => {
      const el = document.querySelector('[data-nv-retour]');
      if (!el || !RETOURS.has(el.dataset.nvRetour)) return;
      try { window.opener.postMessage({ type: el.dataset.nvRetour, ok: el.dataset.nvOk === '1' }, origine); } catch { /* fermée */ }
      setTimeout(() => window.close(), 300);
    });
  }
})();

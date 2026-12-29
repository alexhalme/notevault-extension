// Impression : le TUYAU, et rien d'autre (« impression dépouillée », 2026-10-16).
//
// La logique est dans le frontend ; l'extension ne fait que relayer. Toute DÉCISION d'impression — quelle imprimante, quel format,
// quelles pages, recto-verso, PDF ou PWG, relecture de l'état, annulation —
// vit dans la page (`frontend/src/impression/impressionCoeur.js`). Ici, on
// POSTe des octets IPP déjà encodés vers une imprimante et on rend la réponse
// BRUTE. Le codec (`ipp.js`, `pwg.js`) et le rendu pdf.js (l'ancien document
// offscreen) ont déménagé dans le frontend.
//
// Pourquoi un tuyau quand même : la page NoteVaultAI ne peut pas joindre une
// imprimante du réseau local (Local Network Access : « Permission was denied
// for this request to access the `loopback`/`private` address space », et pas
// de CORS chez les imprimantes). Le service worker, avec la permission d'hôte,
// y échappe — c'est tout ce qu'on lui demande.
//
// CE QUE LE TUYAU VÉRIFIE QUAND MÊME (ce n'est pas de la logique d'impression,
// c'est ce qui l'empêche de devenir un relais HTTP générique vers le réseau
// local pour n'importe quelle page listée) :
//   - l'adresse : `http://` ou `ipp://` (-> http, port 631 par défaut), sans
//     identifiants, sans query ni fragment ; pas d'IPPS (TLS) ;
//   - le corps : une requête IPP 1.x/2.x dont l'opération est l'une des quatre
//     que le cœur emploie (Print-Job, Cancel-Job, Get-Job-Attributes,
//     Get-Printer-Attributes) ;
//   - la permission d'hôte : accordée dans la popup (geste de l'usager, seule
//     façon qu'admet Chrome) — absente, on le DIT (`permission_hote`) au lieu
//     de laisser le fetch échouer en « TypeError » muet.
//
// Codes d'erreur : `bad_request`,
// `operation_refusee`, `permission_hote`, `printer_unreachable`. Un statut
// HTTP ≠ 200 de l'imprimante est une DONNÉE (`statut`), pas une erreur du
// tuyau.
//
// ⚠ CONFIDENTIEL : le document ne fait que traverser (mémoire, le temps du message) ;
// jamais de chrome.storage, jamais de console.

export const TYPES_IMPRESSION = new Set(['ipp-poster', 'ipp-permission', 'ipp-autoriser']);

/** Les opérations IPP que le cœur emploie — et elles seules. */
export const OPERATIONS_PERMISES = new Map([
  [0x0002, 'Print-Job'], [0x0008, 'Cancel-Job'],
  [0x0009, 'Get-Job-Attributes'], [0x000b, 'Get-Printer-Attributes'],
]);

const DELAI_DEFAUT_MS = 30000;
const DELAI_MAX_MS = 120000;

const echec = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);

/**
 * L'adresse d'une imprimante -> `{ url, origine }` joignables par fetch. PURE.
 * `ipp://hôte[:port]/chemin` devient `http://hôte:port/chemin` (631 par défaut).
 */
export function cibleImprimante(adresse) {
  let s = String(adresse || '').trim();
  if (/^ipps:\/\//i.test(s) || /^https:\/\//i.test(s)) throw echec('bad_request', 'IPPS / https non pris en charge (IPP sans TLS seulement)');
  const ipp = /^ipp:\/\//i.test(s);
  if (ipp) s = 'http://' + s.slice(6);
  let u;
  try { u = new URL(s); } catch { throw echec('bad_request', `adresse invalide : ${adresse}`); }
  if (u.protocol !== 'http:') throw echec('bad_request', 'seul http:// (ou ipp://) est visé');
  if (u.username || u.password) throw echec('bad_request', 'adresse avec identifiants refusée');
  if (u.search || u.hash) throw echec('bad_request', 'adresse avec query ou fragment refusée');
  if (ipp && !u.port) u.port = '631';
  return { url: u.href, origine: u.origin };
}

/** Le corps est-il une requête IPP permise ? Rend le nom de l'opération. PURE. */
export function verifierRequeteIpp(u8) {
  if (!(u8 instanceof Uint8Array) || u8.length < 9) throw echec('operation_refusee', 'pas une requête IPP (trop courte)');
  if (u8[0] !== 1 && u8[0] !== 2) throw echec('operation_refusee', `version IPP ${u8[0]}.${u8[1]} refusée`);
  const op = (u8[2] << 8) | u8[3];
  const nom = OPERATIONS_PERMISES.get(op);
  if (!nom) throw echec('operation_refusee', `opération IPP 0x${op.toString(16).padStart(4, '0')} refusée par le tuyau`);
  // Le premier groupe d'une requête est TOUJOURS celui de l'opération (0x01).
  if (u8[8] !== 0x01) throw echec('operation_refusee', 'requête IPP mal formée (groupe d’opération attendu)');
  return nom;
}

export function deBase64(b64) {
  if (typeof b64 !== 'string') throw echec('bad_request', 'octets_b64 manquant (le canal externe ne porte que du JSON : envoyer du base64)');
  let s;
  try { s = atob(b64.replace(/^data:[^,]*,/, '')); } catch { throw echec('bad_request', 'octets_b64 : base64 invalide'); }
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}

export function versBase64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

/** La permission d'hôte (`host_permissions` ou accordée par la popup) couvre-t-elle cette origine ? */
async function permis(origine) {
  try {
    return await chrome.permissions.contains({ origins: [`${origine}/*`] });
  } catch {
    return false;
  }
}

async function poster(msg) {
  const { url, origine } = cibleImprimante(msg.imprimante);
  const corps = deBase64(msg.octets_b64);
  verifierRequeteIpp(corps);
  if (!(await permis(origine))) {
    throw echec('permission_hote',
      `l’extension n’a pas la permission de joindre ${origine} — l’autoriser avec « Tester », dans Réglages › Imprimantes`,
      { origine });
  }
  const delai = Math.min(DELAI_MAX_MS, Math.max(500, Number(msg.delai_ms) || DELAI_DEFAUT_MS));
  let rep;
  try {
    rep = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/ipp' },
      body: corps,
      signal: AbortSignal.timeout(delai),
      cache: 'no-store',
      credentials: 'omit',
    });
  } catch (e) {
    const temps = e?.name === 'TimeoutError' || e?.name === 'AbortError';
    throw echec('printer_unreachable',
      temps ? `imprimante injoignable (délai de ${Math.round(delai / 1000)} s dépassé)`
        : `imprimante injoignable (${e?.name || 'Error'})`);
  }
  const octets = new Uint8Array(await rep.arrayBuffer());
  return { statut: rep.status, content_type: rep.headers.get('content-type'), octets_b64: versBase64(octets) };
}

/** Un message du tuyau d'impression -> `data` (le service worker l'emballe dans `{ok:true, data}`). */
export async function traiterImpression(msg) {
  switch (msg?.type) {
    case 'ipp-poster':
      return poster(msg);
    case 'ipp-permission': {
      const { origine } = cibleImprimante(msg.imprimante);
      return { origine, accordee: await permis(origine) };
    }
    case 'ipp-autoriser': {
      // Le clic fait dans NoteVault vaut geste ICI (mesuré le 2026-12-25), à
      // condition d'appeler `request` sans `await` avant. Déjà accordée : vrai,
      // sans boîte. C'est Chrome qui demande, et la personne qui répond.
      const { origine } = cibleImprimante(msg.imprimante);
      return { origine, accordee: await chrome.permissions.request({ origins: [`${origine}/*`] }) };
    }
    default:
      throw echec('bad_request', `type inconnu : ${msg?.type}`);
  }
}

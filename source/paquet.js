// paquet.js — une nouvelle version de l'extension est-elle bien de nous ?
//
// L'extension se charge à la main, d'un zip paru sur GitHub. La copie DÉJÀ
// installée vérifie la suivante, avec les clés publiques qu'elle porte : les mêmes
// que la garde de page (signature.js, à charger avant ce module).
// Le zip est bâti par frontend/scripts/paqueter-extension.mjs.

/** -1, 0 ou 1 : « 0.10.0 » suit « 0.9.0 ». */
export function comparerVersions(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * L'énoncé signé, sans le zip : ce qui est en ligne est-il de nous, et quelle
 * version ? Rend `{ok, raison, version, commit, edition, sha256, plus, annoncee}` ; raison = forme | signature.
 */
export function verifierEnonce(texte, { cles } = {}) {
  let brut;
  try { brut = JSON.parse(texte); } catch { return { ok: false, raison: 'forme' }; }
  if (typeof brut?.enonce !== 'string' || typeof brut?.signature !== 'string') return { ok: false, raison: 'forme' };
  if (!globalThis.nvSignature.verifier('extension', brut.enonce, brut.signature, cles)) return { ok: false, raison: 'signature' };
  let e;
  try { e = JSON.parse(brut.enonce); } catch { return { ok: false, raison: 'forme' }; }
  if (e?.v !== 1 || e.genre !== 'nv-extension' || !/^\d+(\.\d+)*$/.test(e.version || '')) return { ok: false, raison: 'forme' };
  return { ok: true, raison: null, version: e.version, commit: e.commit || null, edition: e.edition || 'plus', sha256: e.sha256, ...(e.plus && { plus: e.plus }),
    ...(/^\d+(\.\d+)*$/.test(e.annoncee || '') && { annoncee: e.annoncee }) };
}

/**
 * `zip` : Uint8Array ; `texte` : le contenu du fichier de signature.
 * Rend `{ok, raison, version, commit, edition}` ; raison = forme | signature | contenu.
 * `edition` : 'base' (NoteVault) ou 'plus' (NoteVault Plus).
 */
export async function verifierPaquet(zip, texte, options) {
  const { sha256, ...e } = verifierEnonce(texte, options);
  if (!e.ok) return e;
  const empreinte = new Uint8Array(await crypto.subtle.digest('SHA-256', zip));
  const hexa = [...empreinte].map((o) => o.toString(16).padStart(2, '0')).join('');
  return hexa === sha256 ? e : { ok: false, raison: 'contenu' };
}

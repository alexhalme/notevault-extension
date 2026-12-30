// signature.js — est-ce bien signé par nous ? La page NoteVault (integrite-content.js)
// et l'extension elle-même (paquet.js) passent par ici.
//
// Deux clés de confiance, RSA 2048, nées chacune dans une YubiKey d'où elles ne
// sortent pas (2026-12-29) : la signature de l'une OU de l'autre suffit. Signer
// demande chaque fois un NIP et un toucher (frontend/scripts/signer_yubikey.py).
// En changer = nouvelle version de l'extension, signée par une clé d'avant.
//
// RSA PKCS#1 v1.5, SHA-256. Tout est SYNCHRONE, exprès : la garde doit rendre son
// verdict avant le premier script de la page, et crypto.subtle ne sait qu'attendre.
// Script ordinaire, pas un module : un script de contenu ne peut pas en importer.
(() => {
  const CLES = Object.freeze([
    // YubiKey 5C
    'oF2bJB5JWmuAusr/6j0xz+BYExxdA8VqsA2/6AAI/cIkgPEjGc9FD+tUTLTUCzdyoK6AJ41SfbihjZD9DjVom0FgDbZ67BfS3/anPQpirAuzfkNcdgeJFbX/sS6A2kpw5a/1CzJsZwWhgHSzILTkUJ/wbs0ywu0odnZIV51+icmeHLvN97IG4cuo0Z2QMt7ZljaNLQICOvPnlj3KClwgvSkeooIVHKU2QOU5mvD251hZVvGJoNBXqxwBkI2Kzgl0C7Bzh6JJgLdR9GiRu3QBOOQj7SlweJ0iUv9MXoZ87X7myw2FO0ddzU+QEBeIhoE8tVUzegpzXFe/smwhcVwetw==',
    // YubiKey 5 NFC
    '7iQ9txPTnN+mjn8F5cz9KBI6w26Rur15TQGthCeU55KzBvkyucyGcgUkPorsKU8OdNjgTTKu4FbdD10iNN0lhKaPyVt9t2VNX55kN+5nxCe4mJPIM7w/F2+v2qZnvi1T5YjfPRsCkBkVCwVNO64fJRzMx+/+4VzmKWhSiRy1R/xtASGbjmSL5JXWEeb8zM79XkAMHksEZ+qofIcpSEJYbt7rzemBBd7fdFK7IQOmWdr4INFSRp+6UsJFqS47y7zEYFMGUgGxBzIOOGGgvUqLo98I0OhZtxT6a9zQoKWKx6aODR7Xtm3YRVbToJyCNYSB/MIHX6fpXO30+tyEKf4N8w==',
  ]);

  // La clé DEV (2026-12-30) : elle ne vaut que pour la page livrée en DEV, et seulement quand
  // le mode DEV est allumé (mode-dev.js). Jamais pour un paquet de l'extension.
  // Posée par `node frontend/scripts/signature-yubikey.mjs --generer-dev`.
  const CLE_DEV = 'lpoZs6Fdouei8c4OuxzkkBXfreRmtXIHmAPDMLtIbojBFQ7DxBXEUKalHr2dmebb8np2Z4DfB2uHUAREeomdCm1MQReb44UwZO//G62s7G7Im7brZ9bMdH7akd9Na7IuYDy9sZ4rM3thm8vmcufqV6UTwM+8I8w/pO3NAnTXyHsJJdZ7GLlAhfKvD/wyQu3LcrW3wiKA4jn5Z9qm5wZhyejsL3Y1zYflFTaOUxC/6zG6ndcM3u4tz30AuinogA7enB30UFk4qzNGpJIe/xcyANLg4x+NCBDI3tFtscaSnMjSP9oJK5AZ3wM3y5XcnBI4v0UFbNyTLYyE+8EGsAakTw==';

  const K = new Uint32Array(64);
  const H0 = new Uint32Array(8);
  // Les constantes de SHA-256 : parties fractionnaires des racines des premiers nombres premiers.
  for (let n = 2, i = 0; i < 64; n += 1) {
    let premier = true;
    for (let d = 2; d * d <= n; d += 1) if (n % d === 0) { premier = false; break; }
    if (!premier) continue;
    if (i < 8) H0[i] = (Math.sqrt(n) % 1) * 2 ** 32;
    K[i] = (Math.cbrt(n) % 1) * 2 ** 32;
    i += 1;
  }
  const tourner = (x, n) => (x >>> n) | (x << (32 - n));

  function sha256(m) {
    const b = new Uint8Array(((m.length + 72) >> 6) << 6);
    b.set(m);
    b[m.length] = 0x80;
    const v = new DataView(b.buffer);
    v.setUint32(b.length - 8, Math.floor(m.length / 2 ** 29));
    v.setUint32(b.length - 4, m.length << 3);
    const h = Uint32Array.from(H0);
    const w = new Uint32Array(64);
    for (let p = 0; p < b.length; p += 64) {
      for (let i = 0; i < 16; i += 1) w[i] = v.getUint32(p + 4 * i);
      for (let i = 16; i < 64; i += 1) {
        const [x, y] = [w[i - 15], w[i - 2]];
        w[i] = w[i - 16] + w[i - 7] + (tourner(x, 7) ^ tourner(x, 18) ^ (x >>> 3)) + (tourner(y, 17) ^ tourner(y, 19) ^ (y >>> 10));
      }
      let [a, c1, c2, d, e, f, g, z] = h;
      for (let i = 0; i < 64; i += 1) {
        const t1 = (z + (tourner(e, 6) ^ tourner(e, 11) ^ tourner(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((tourner(a, 2) ^ tourner(a, 13) ^ tourner(a, 22)) + ((a & c1) ^ (a & c2) ^ (c1 & c2))) | 0;
        [z, g, f, e, d, c2, c1, a] = [g, f, e, (d + t1) | 0, c2, c1, a, (t1 + t2) | 0];
      }
      [a, c1, c2, d, e, f, g, z].forEach((x, i) => { h[i] += x; });
    }
    const out = new DataView(new ArrayBuffer(32));
    h.forEach((x, i) => out.setUint32(4 * i, x));
    return new Uint8Array(out.buffer);
  }

  const hexa = (o) => Array.from(o, (x) => x.toString(16).padStart(2, '0')).join('');
  const deB64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
  const entier = (o) => BigInt(`0x${hexa(o)}`);
  // DigestInfo de SHA-256 (RFC 8017, 9.2).
  const ENTETE = '3031300d060960864801650304020105000420';

  /** Ce qui se signe : le genre d'abord, pour qu'une signature de page ne vaille pas pour un paquet. */
  const aSigner = (genre, texte) => new TextEncoder().encode(`nv-signature/v1/${genre}\n${texte}`);

  /**
   * @param {'page'|'page-dev'|'extension'} genre
   * @param {string} texte le texte exact qui a été signé
   * @param {string} signature base64, 256 octets
   */
  function verifier(genre, texte, signature, cles = CLES) {
    try {
      const s = deB64(signature);
      if (s.length !== 256) return false;
      // On rebâtit le bloc entier et on compare : aucun bourrage à interpréter.
      const attendu = BigInt(`0x0001${'ff'.repeat(202)}00${ENTETE}${hexa(sha256(aSigner(genre, texte)))}`);
      const x = entier(s);
      return cles.some((cle) => {
        const n = entier(deB64(cle));
        if (x >= n) return false;
        let y = x;
        for (let i = 0; i < 16; i += 1) y = (y * y) % n; // exposant 65537 = 2^16 + 1
        return (y * x) % n === attendu;
      });
    } catch { return false; }
  }

  globalThis.nvSignature = Object.freeze({ verifier, CLES, CLE_DEV, aSigner, _sha256: sha256 });
})();

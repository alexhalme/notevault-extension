// La base EN CLAIR, le temps d'une copie : ce que restic lit quand l'usager a
// choisi « lisible sans NoteVault » (2026-12-28).
//
//   dossier de la base, chiffré → (mémoire de l'ouvrier : déchiffré) → restic → tiers
//
// Rien de clair ne touche un disque : la vue se calcule à la lecture, et le tiers
// ne reçoit que ce que restic a chiffré sous RESTIC_PASSWORD.
//
// CE QUI CHANGE, fichier par fichier (l'inverse : frontend/src/magasin/remiseEnPlace.js)
//   dat, wip, ent, idx   chaque ligne `{…, blob}` devient `{…, clair}` (index : `identite`)
//   pcs/xx/<nom>.json    les octets eux-mêmes, en `.pdf`, `.gz` ou `.bin` ; `pcs/xx/index.json`
//                        dit à quel patient est chacun
//   ovai-base.json       porte `clair` et un format hors d'atteinte : toute page, même
//                        ancienne, y lit sans jamais y écrire (magasin/formatBase.js)
// Tout le reste (membres/, prive/, verrou/, partage/…) passe tel quel : les clés
// des membres y sont enveloppées pour leurs passkeys, qui rouvriront la base remise
// en place. Une signature de changement est SOUS le chiffrement : elle survit.
//
// Ce qu'on ne peut pas ouvrir est copié encore chiffré, et compté.
(() => {
  const EMPREINTE = /sha256:([0-9a-f]{64})/g;
  const LIGNES = { dat: 'patient', patients: 'patient', wip: 'note', brouillons: 'note', ent: 'patient', idx: 'patient' };
  const FORMAT_CLAIR = 1_000_000;
  const TYPE = { c: 'note', nc: 'patient' };
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const depuisB64 = (t) => { const b = atob(t); const o = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; };
  const lu = (t) => { try { return JSON.parse(t); } catch { return null; } };
  const nomPour = async (uuid, hex) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${uuid}:${hex}`)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const importer = (octets) => crypto.subtle.importKey('raw', octets, { name: 'AES-GCM' }, false, ['decrypt']);
  async function dechiffrer(cle, blob) {
    const o = depuisB64(blob);
    return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: o.slice(0, 12), tagLength: 128 }, cle, o.slice(12)));
  }
  async function enParallele(liste, f, n = 8) {
    const file = [...liste];
    await Promise.all(Array.from({ length: n }, async () => { while (file.length) await f(file.shift()); }));
  }
  async function degonfler(o) {
    if (o[0] !== 0x1f || o[1] !== 0x8b) return o;
    return new Uint8Array(await new Response(new Blob([o]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
  }
  const suffixe = (o) => (o[0] === 0x25 && o[1] === 0x50 && o[2] === 0x44 && o[3] === 0x46 ? 'pdf' : o[0] === 0x1f && o[1] === 0x8b ? 'gz' : 'bin');

  const LISEZ_MOI = `Copie EN CLAIR d'une base NoteVault. Toutes les notes s'y lisent sans mot de passe : gardez ce dossier sur un disque chiffré, jamais dans OneDrive.

Lire sans NoteVault : dat/ (un dossier par patient), pcs/ (PDF et pièces), idx/patients/ (qui est qui).
Remettre en service : ouvrez ce dossier dans NoteVault avec votre passkey ou vos 24 mots, puis acceptez de le rechiffrer.

---
CLEARTEXT copy of a NoteVault database. Every note can be read without a password: keep this folder on an encrypted disk, never in OneDrive.

To read without NoteVault: dat/ (one folder per patient), pcs/ (PDFs and attachments), idx/patients/ (who is who).
To put it back in service: open this folder in NoteVault with your passkey or your 24 words, then agree to re-encrypt it.
`;

  /**
   * @param {object} o
   * @param {FileSystemDirectoryHandle} o.racine
   * @param {string} o.base  `hpb.local`
   * @param {Array<{type: string, id: number, cle: string}>} o.cles  les clés de la base (base64)
   * @param {{lire: Function, ecrire: Function}} o.memo  tailles déjà calculées : ni clé, ni contenu
   * @returns {Promise<{noeud: Function, ouverts: number, illisibles: number}>}
   */
  globalThis.creerVueClaire = async ({ racine, base, cles, memo, surProgres = () => {} }) => {
    const deBase = new Map();
    for (const c of cles) { const o = depuisB64(c.cle); deBase.set(`${c.type}|${c.id}`, await importer(o)); o.fill(0); }
    const ouvrirBase = async (type, id, blob) => {
      const k = deBase.get(`${type}|${id}`);
      if (!k) throw new Error('clé absente');
      return dec.decode(await dechiffrer(k, blob));
    };

    // ── les clés de chaque patient (idx/patients, lignes `cles`) ─────────────
    const dePatient = new Map(); // uuid|famille|génération → [{env, cle}]
    async function ouvrirPatient(uuid, famille, g, blob) {
      for (const x of dePatient.get(`${uuid}|${famille}|${g ?? ''}`) || []) {
        try {
          x.cle ??= (async () => importer(await dechiffrer(deBase.get(`${TYPE[famille]}|${x.env.content_key_id}`), x.env.blob)))();
          return dec.decode(await dechiffrer(await x.cle, blob));
        } catch { /* une autre naissance du même patient, peut-être */ }
      }
      throw new Error('clé de patient absente');
    }

    /** Un enrobage → `{objet, texte}` en clair ; null s'il n'y a rien à ouvrir. */
    async function eclaircir(o, uuid, type) {
      if (typeof o?.blob === 'string' && (o.cle === 'c' || o.cle === 'nc')) {
        const { blob, ...reste } = o;
        const texte = await ouvrirPatient(uuid, o.cle, o.g, blob);
        return { objet: { ...reste, clair: JSON.parse(texte) }, texte };
      }
      if (typeof o?.blob === 'string' && o.content_key_id != null) {
        const { blob, ...reste } = o;
        const texte = await ouvrirBase(o.t === 'note' || o.t === 'patient' ? o.t : type, o.content_key_id, blob);
        return { objet: { ...reste, clair: JSON.parse(texte) }, texte };
      }
      if (o?.k === 'index' && typeof o.identite_blob === 'string') {
        const { identite_blob: blob, ...reste } = o;
        const texte = await ouvrirBase('patient', o.content_key_id, blob);
        return { objet: { ...reste, identite: JSON.parse(texte) }, texte };
      }
      return null;
    }

    const lireOctets = async (r) => new Uint8Array(await (await r.h.getFile()).slice(0, r.taille).arrayBuffer());
    /** Un fichier de lignes → `{octets, x, o, noms}` : x illisibles, o ouvertes, noms des pièces citées. */
    async function lignesClaires(chemin, r) {
      const s = chemin.split('/');
      const uuid = LIGNES[s[0]] && ['dat', 'patients'].includes(s[0]) ? String(s[2]).toLowerCase() : null;
      const cites = new Set();
      let x = 0;
      let o = 0;
      const out = [];
      for (const ligne of dec.decode(await lireOctets(r)).split('\n')) {
        try {
          const c = ligne.trim() ? await eclaircir(lu(ligne), uuid, LIGNES[s[0]]) : null;
          if (!c) { out.push(ligne); continue; }
          o++;
          out.push(JSON.stringify(c.objet));
          if (uuid) for (const m of c.texte.matchAll(EMPREINTE)) cites.add(m[1]);
        } catch { x++; out.push(ligne); }
      }
      const noms = [];
      for (const hex of cites) noms.push(await nomPour(uuid, hex));
      return { octets: enc.encode(out.join('\n')), x, o, noms };
    }

    const patientDe = new Map(); // nom de pièce → uuid
    /** Une pièce → ses octets ; `null` : son patient n'est pas (encore) connu. */
    async function pieceClaire(chemin, r) {
      const brut = await lireOctets(r);
      const nom = chemin.split('/').pop().replace(/\.json$/, '');
      const e = lu(dec.decode(brut));
      const uuid = e?.cle ? patientDe.get(nom) : null;
      if (e?.cle && !uuid) return null;
      const c = await eclaircir(e, uuid, 'patient').catch(() => null);
      if (c?.objet.clair?.v !== 1 || typeof c.objet.clair.b64 !== 'string') return { octets: brut, x: 1, o: 0 };
      const octets = depuisB64(c.objet.clair.b64);
      const noms = [];
      if (uuid && octets.length < 64e6) {
        // Une recette de PDF (magasin/recette.js) nomme d'autres pièces du même patient.
        const t = suffixe(octets) === 'pdf' ? '' : await degonfler(octets).then((d) => dec.decode(d), () => '');
        for (const hex of new Set([...t.matchAll(EMPREINTE)].map((m) => m[1]))) noms.push(await nomPour(uuid, hex));
      }
      return { octets, x: 0, o: 1, noms, s: suffixe(octets), d: { ...(uuid && { p: uuid, cle: e.cle }) } };
    }

    // ── l'inventaire ─────────────────────────────────────────────────────────
    const reels = new Map();
    async function parcourir(d, prefixe) {
      const sous = [];
      for await (const [nom, h] of d.entries()) {
        if (h.kind === 'directory') sous.push([h, `${prefixe}${nom}/`]);
        else if (!nom.endsWith('.crswap')) reels.set(prefixe + nom, { h });
      }
      await enParallele(sous, ([h, p]) => parcourir(h, p), 4);
    }
    await parcourir(racine, '');
    await enParallele(reels.values(), async (r) => { const f = await r.h.getFile(); r.taille = f.size; r.m = f.lastModified; }, 16);

    for (const [chemin, r] of reels) {
      if (!chemin.startsWith('idx/patients/')) continue;
      for (const ligne of dec.decode(await lireOctets(r)).split('\n')) {
        const l = lu(ligne);
        if (l?.k !== 'cles' || typeof l.uuid !== 'string') continue;
        for (const f of ['nc', 'c']) {
          if (typeof l[f]?.blob !== 'string') continue;
          const cle = `${l.uuid.toLowerCase()}|${f}|${l.g ?? ''}`;
          if (!dePatient.has(cle)) dePatient.set(cle, []);
          dePatient.get(cle).push({ env: l[f] });
        }
      }
    }

    // ── les tailles en clair : restic les veut avant de lire. Un fichier inchangé
    //    depuis la copie d'avant ne se redéchiffre pas ; un fichier illisible, si. ──
    const ancien = await Promise.resolve(memo.lire()).catch(() => null);
    const avant = ancien?.v === 1 ? ancien.fichiers : {};
    const apres = {};
    const aFaire = [];
    const pieces = [];
    for (const [chemin, r] of reels) {
      const genre = chemin.split('/')[0];
      const estPiece = genre === 'pcs' && chemin.endsWith('.json');
      if (!estPiece && !(LIGNES[genre] && chemin.includes('/'))) continue;
      r.piece = estPiece;
      const a = avant[chemin];
      if (a && a.t === r.taille && a.m === r.m && !a.x) apres[chemin] = a;
      else (estPiece ? pieces : aFaire).push(chemin);
    }
    const total = aFaire.length + pieces.length;
    let faits = 0;
    const retenir = (chemin, v) => {
      const r = reels.get(chemin);
      apres[chemin] = { t: r.taille, m: r.m, c: v.octets.length, x: v.x, o: v.o, ...(v.noms?.length && { n: v.noms }), ...(v.s && { s: v.s, d: v.d }) };
      if (++faits % 20 === 0) surProgres(faits / total, total);
    };
    const patientDuChemin = (c, a) => (a.d ? a.d.p : c.split('/')[2]?.toLowerCase());
    const citer = (c, a) => { for (const n of a.n || []) patientDe.set(n, patientDuChemin(c, a)); };
    await enParallele(aFaire, async (c) => retenir(c, await lignesClaires(c, reels.get(c))));
    for (const [c, a] of Object.entries(apres)) citer(c, a);
    // Une recette fait connaître d'autres pièces : on repasse tant qu'il en vient.
    let reste = pieces;
    for (let tour = 0; reste.length; tour++) {
      const essais = tour ? reste.filter((c) => patientDe.has(c.split('/').pop().slice(0, -5))) : reste;
      if (!essais.length) break;
      const attente = [];
      await enParallele(essais, async (c) => {
        const v = await pieceClaire(c, reels.get(c));
        if (!v) { attente.push(c); return; }
        retenir(c, v);
        citer(c, apres[c]);
      }, 4);
      const vus = new Set(essais);
      reste = [...reste.filter((c) => !vus.has(c)), ...attente];
    }
    for (const c of reste) apres[c] = { t: reels.get(c).taille, m: reels.get(c).m, c: reels.get(c).taille, x: 1, o: 0 };
    await Promise.resolve(memo.ecrire({ v: 1, fichiers: apres })).catch(() => {});

    // ── l'arbre que restic parcourt ──────────────────────────────────────────
    const arbre = { rep: true, m: 1.7e12, noms: new Map() };
    function poser(chemin, feuille) {
      const s = chemin.split('/');
      const nom = s.pop();
      let d = arbre;
      for (const x of s) {
        if (!d.noms.has(x)) d.noms.set(x, { rep: true, m: 1.7e12, noms: new Map() });
        d = d.noms.get(x);
      }
      d.noms.set(nom, feuille);
    }
    const texte = (t, m) => { const u = enc.encode(t); return { taille: u.length, m, lire: async () => u }; };
    const index = new Map();
    let ouverts = 0;
    let illisibles = 0;
    for (const [chemin, r] of reels) {
      const a = apres[chemin];
      if (!a || (a.x && r.piece)) {
        illisibles += a?.x || 0;
        poser(chemin, { taille: r.taille, m: r.m, lire: () => lireOctets(r) });
        continue;
      }
      ouverts += a.o;
      illisibles += a.x;
      if (!r.piece) { poser(chemin, { taille: a.c, m: r.m, lire: async () => (await lignesClaires(chemin, r)).octets }); continue; }
      const neuf = chemin.replace(/json$/, a.s);
      const dossier = chemin.slice(0, chemin.lastIndexOf('/'));
      const i = index.get(dossier) || { m: 0, x: {} };
      i.x[neuf.split('/').pop()] = a.d;
      i.m = Math.max(i.m, r.m);
      index.set(dossier, i);
      poser(neuf, { taille: a.c, m: r.m, lire: async () => {
        const v = await pieceClaire(chemin, r);
        if (!v || v.x) throw Object.assign(new Error('pièce'), { code: 'EIO' });
        return v.octets;
      } });
    }
    for (const [d, i] of index) poser(`${d}/index.json`, texte(JSON.stringify(Object.fromEntries(Object.entries(i.x).sort(([a], [b]) => (a < b ? -1 : 1)))), i.m));
    const marqueur = reels.get('ovai-base.json');
    const dit = marqueur && lu(dec.decode(await lireOctets(marqueur)));
    if (dit?.base !== base) throw Object.assign(new Error('marqueur'), { code: 'source_absente' });
    poser('ovai-base.json', texte(JSON.stringify({ ...dit, format: FORMAT_CLAIR, clair: { v: 1, format: dit.format ?? null } }) + '\n', marqueur.m));
    poser('LISEZ-MOI-CLAIR.txt', texte(LISEZ_MOI, 1.7e12));

    return {
      ouverts,
      illisibles,
      /** Le nœud au bout d'un chemin (`['dat', 'aa']`), ou null. */
      noeud: (noms) => noms.reduce((d, n) => d?.noms?.get(n) || null, arbre),
    };
  };
})();

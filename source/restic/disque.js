// Le « disque » que voit restic (Go compilé en wasm) : l'API `fs` de Node, et
// rien de plus que ce que Go en appelle.
//
//   /tmp    en mémoire, le temps d'un travail
//   /<base>-chiffre   le dossier de la base, LECTURE SEULE, lu à la demande
//   /<base>-clair     le même, déchiffré en mémoire à la lecture (clair.js)
//   /cible  le dossier de sauvegarde (disque local, USB, réseau)
//
// ÉCRIRE DANS /cible : restic écrit un fichier temporaire puis le renomme. Le
// navigateur n'a pas de renommage ici, mais son écriture est déjà atomique
// (createWritable n'apparaît qu'à close). Le temporaire vit donc en mémoire et
// part au disque d'un coup, au renommage : jamais un fichier à moitié écrit
// sous son nom définitif, même disque arraché.
(() => {
  const C = { O_RDONLY: 0, O_WRONLY: 1, O_RDWR: 2, O_CREAT: 64, O_EXCL: 128, O_TRUNC: 512, O_APPEND: 1024, O_DIRECTORY: 65536, O_SYNC: 0 };
  const err = (code) => Object.assign(new Error(code), { code });
  const parts = (p) => p.split('/').filter(Boolean);

  // ── la mémoire ───────────────────────────────────────────────────────────
  const dossier = () => ({ dir: new Map(), m: 1.7e12 });
  const fichier = () => ({ u8: new Uint8Array(0), n: 0, m: Date.now() });
  const racine = dossier();
  racine.dir.set('tmp', dossier());

  function trouver(p) {
    let n = racine;
    for (const s of parts(p)) {
      if (!n.dir) throw err('ENOTDIR');
      n = n.dir.get(s);
      if (!n) throw err('ENOENT');
    }
    return n;
  }
  function parent(p) { const s = parts(p); const nom = s.pop(); return [trouver(s.join('/')), nom]; }

  // ── les dossiers réels ───────────────────────────────────────────────────
  const montages = new Map();      // '/hpb-chiffre' -> { h, ecriture } ou { vue }
  const temporaires = new Map();   // chemin sous /cible -> fichier en mémoire
  const montageDe = (p) => { for (const [k, m] of montages) if (p === k || p.startsWith(`${k}/`)) return { ...m, reste: parts(p.slice(k.length)) }; return null; };

  // Les erreurs du navigateur, dans les mots de Go. Un disque retiré se lit
  // NotFoundError partout : l'ouvrier le vérifie avant et après (ouvrier.js).
  const CODES = { NotFoundError: 'ENOENT', NotAllowedError: 'EACCES', TypeMismatchError: 'ENOTDIR', QuotaExceededError: 'ENOSPC', InvalidModificationError: 'ENOTEMPTY' };
  const traduire = (e) => (e?.code && typeof e.code === 'string' ? e : err(CODES[e?.name] || 'EIO'));

  async function repertoire(m, noms, creer = false) {
    let h = m.h;
    for (const s of noms) h = await h.getDirectoryHandle(s, { create: creer });
    return h;
  }
  async function poignee(m) {
    if (!m.reste.length) return m.h;
    const d = await repertoire(m, m.reste.slice(0, -1));
    const nom = m.reste.at(-1);
    try {
      return await d.getFileHandle(nom);
    } catch (e) {
      if (e.name !== 'TypeMismatchError') throw e;
      return d.getDirectoryHandle(nom);
    }
  }

  const stat = ({ rep, taille = 0, m }) => ({
    dev: 1, ino: 0, mode: rep ? 0o40755 : 0o100644, nlink: 1, uid: 0, gid: 0, rdev: 0, size: taille,
    blksize: 4096, blocks: Math.ceil(taille / 512), atimeMs: m, mtimeMs: m, ctimeMs: m, isDirectory: () => rep,
  });
  const statMemoire = (n) => stat({ rep: !!n.dir, taille: n.n || 0, m: n.m });
  const statReel = async (h) => {
    if (h.kind === 'directory') return stat({ rep: true, m: 1.7e12 });
    const f = await h.getFile();
    return stat({ rep: false, taille: f.size, m: f.lastModified });
  };

  /** Un nœud d'une vue calculée (clair.js) : `{rep, m}` ou `{taille, m, lire}`. */
  const noeudVue = (m) => { const n = m.vue(m.reste); if (!n) throw err('ENOENT'); return n; };
  const statVue = (n) => stat({ rep: !!n.rep, taille: n.taille || 0, m: n.m });

  // ── les fichiers ouverts ─────────────────────────────────────────────────
  const fds = new Map();
  let prochain = 10;
  const poser = (x) => { const fd = prochain++; fds.set(fd, { pos: 0, ...x }); return fd; };
  const ouvert = (fd) => { const x = fds.get(fd); if (!x) throw err('EBADF'); return x; };

  const sortie = { ligne: () => {} };
  const restes = { 1: '', 2: '' };
  const lecteurs = { 1: new TextDecoder(), 2: new TextDecoder() };
  function parler(fd, u8) {
    const morceaux = (restes[fd] + lecteurs[fd].decode(u8, { stream: true })).split('\n');
    restes[fd] = morceaux.pop();
    for (const l of morceaux) if (l) sortie.ligne(l);
  }

  function ecrire(fd, buf, off, len, pos) {
    if (fd === 1 || fd === 2) { parler(fd, buf.slice(off, off + len)); return len; }
    const x = ouvert(fd);
    if (!x.n || x.n.dir) throw err('EBADF');
    const o = pos ?? (x.app ? x.n.n : x.pos);
    const fin = o + len;
    if (fin > x.n.u8.length) {
      const g = new Uint8Array(Math.max(fin, x.n.u8.length * 2, 65536));
      g.set(x.n.u8.subarray(0, x.n.n));
      x.n.u8 = g;
    }
    x.n.u8.set(buf.subarray(off, off + len), o);
    x.n.n = Math.max(x.n.n, fin);
    if (pos == null) x.pos = fin;
    return len;
  }

  const rien = () => {};
  const S = {
    async open(p, fl) {
      const m = montageDe(p);
      if (!m) {
        let n;
        try {
          n = trouver(p);
          if (fl & C.O_CREAT && fl & C.O_EXCL) throw err('EEXIST');
        } catch (e) {
          if (e.code !== 'ENOENT' || !(fl & C.O_CREAT)) throw e;
          const [d, nom] = parent(p);
          n = fichier();
          d.dir.set(nom, n);
        }
        if (fl & C.O_TRUNC && !n.dir) { n.u8 = new Uint8Array(0); n.n = 0; }
        return poser({ n, app: !!(fl & C.O_APPEND) });
      }
      if (m.vue) {
        if (fl & (C.O_WRONLY | C.O_RDWR | C.O_CREAT)) throw err('EROFS');
        const v = noeudVue(m);
        if (v.rep) return poser({ n: { dir: true, m: v.m } });
        const u8 = await v.lire();
        return poser({ n: { u8, n: u8.length, m: v.m } });
      }
      if (temporaires.has(p)) return poser({ n: temporaires.get(p) });
      if (fl & (C.O_WRONLY | C.O_RDWR | C.O_CREAT)) {
        if (!m.ecriture) throw err('EROFS');
        // Seulement un NOUVEAU fichier (le temporaire de restic) : rien, ici, ne
        // modifie un fichier déjà posé.
        await repertoire(m, m.reste.slice(0, -1));
        const existe = await poignee(m).then(() => true, (e) => { if (e.name === 'NotFoundError') return false; throw e; });
        if (existe) throw err(fl & C.O_EXCL ? 'EEXIST' : 'EROFS');
        const n = fichier();
        temporaires.set(p, n);
        return poser({ n });
      }
      const h = await poignee(m);
      return poser({ h, f: h.kind === 'file' ? await h.getFile() : null });
    },
    close(fd) { fds.delete(fd); },
    async read(fd, buf, off, len, pos) {
      if (fd === 0) return 0;
      const x = ouvert(fd);
      if (x.n?.dir || (x.h && !x.f)) throw err('EISDIR');
      const o = pos ?? x.pos;
      const u = x.n ? x.n.u8.subarray(o, Math.max(o, Math.min(o + len, x.n.n)))
        : new Uint8Array(await x.f.slice(o, o + len).arrayBuffer());
      buf.set(u, off);
      if (pos == null) x.pos = o + u.length;
      return u.length;
    },
    write: ecrire,
    fstat(fd) {
      if (fd < 3) return statMemoire(fichier());
      const x = ouvert(fd);
      return x.n ? statMemoire(x.n) : statReel(x.h);
    },
    async stat(p) {
      const m = montageDe(p);
      if (!m) return statMemoire(trouver(p));
      if (m.vue) return statVue(noeudVue(m));
      return temporaires.has(p) ? statMemoire(temporaires.get(p)) : statReel(await poignee(m));
    },
    async readdir(p) {
      const m = montageDe(p);
      if (!m) { const n = trouver(p); if (!n.dir) throw err('ENOTDIR'); return [...n.dir.keys()]; }
      if (m.vue) { const n = noeudVue(m); if (!n.rep) throw err('ENOTDIR'); return [...n.noms.keys()]; }
      const h = await poignee(m);
      if (h.kind !== 'directory') throw err('ENOTDIR');
      const noms = [];
      for await (const k of h.keys()) noms.push(k);
      return noms;
    },
    async mkdir(p) {
      const m = montageDe(p);
      if (!m) { const [d, nom] = parent(p); if (d.dir.has(nom)) throw err('EEXIST'); d.dir.set(nom, dossier()); return; }
      if (!m.ecriture) throw err('EROFS');
      const d = await repertoire(m, m.reste.slice(0, -1));
      await d.getDirectoryHandle(m.reste.at(-1), { create: true });
    },
    async unlink(p) {
      const m = montageDe(p);
      if (!m) { const [d, nom] = parent(p); if (!d.dir.delete(nom)) throw err('ENOENT'); return; }
      if (temporaires.delete(p)) return;
      if (!m.ecriture) throw err('EROFS');
      await (await repertoire(m, m.reste.slice(0, -1))).removeEntry(m.reste.at(-1));
    },
    async rename(a, b) {
      const m = montageDe(b);
      if (!m) {
        const n = trouver(a);
        const [d, x] = parent(a);
        const [e, y] = parent(b);
        d.dir.delete(x);
        e.dir.set(y, n);
        return;
      }
      const n = temporaires.get(a);
      if (!n || !m.ecriture) throw err('EXDEV');
      const d = await repertoire(m, m.reste.slice(0, -1));
      const w = await (await d.getFileHandle(m.reste.at(-1), { create: true })).createWritable();
      try {
        await w.write(n.u8.subarray(0, n.n));
        await w.close();
      } catch (e) {
        await Promise.resolve(w.abort?.()).catch(rien);
        throw e;
      }
      temporaires.delete(a);
    },
    ftruncate(fd, l) {
      const x = ouvert(fd);
      if (l > x.n.u8.length) { const g = new Uint8Array(l); g.set(x.n.u8.subarray(0, x.n.n)); x.n.u8 = g; }
      x.n.n = l;
    },
    fsync: rien, chmod: rien, fchmod: rien, chown: rien, fchown: rien, lchown: rien, utimes: rien,
    truncate() { throw err('ENOSYS'); }, readlink() { throw err('EINVAL'); }, link() { throw err('ENOSYS'); }, symlink() { throw err('ENOSYS'); },
  };
  S.lstat = S.stat;
  S.rmdir = S.unlink;

  const fs = { constants: C, writeSync: (fd, b) => ecrire(fd, b, 0, b.length, null) };
  for (const [k, f] of Object.entries(S)) {
    fs[k] = (...a) => {
      const cb = a.pop();
      let r;
      try { r = f(...a); } catch (e) { queueMicrotask(() => cb(traduire(e))); return; }
      if (r instanceof Promise) r.then((v) => cb(null, v), (e) => cb(traduire(e)));
      else queueMicrotask(() => cb(null, r));
    };
  }
  globalThis.fs = fs;
  globalThis.process = { getuid: () => 0, getgid: () => 0, geteuid: () => 0, getegid: () => 0, getgroups: () => [], pid: 1, ppid: 1, umask: () => 0, cwd: () => '/', chdir() {} };
  globalThis.path = { resolve: (...s) => '/' + s.reduce((a, x) => (x.startsWith('/') ? x : a + '/' + x), '').split('/').filter((x) => x && x !== '.').join('/') };
  globalThis.disque = {
    monter(chemin, h, ecriture = false) { montages.set(chemin, { h, ecriture }); },
    /** `vue(noms)` rend un nœud, ou null. Lecture seule. */
    monterVue(chemin, vue) { montages.set(chemin, { vue, ecriture: false }); },
    poserTexte(chemin, texte) { const [d, nom] = parent(chemin); const u8 = new TextEncoder().encode(texte); d.dir.set(nom, { u8, n: u8.length, m: Date.now() }); },
    /** Chaque ligne que restic écrit, à mesure. */
    ecouter(f) { sortie.ligne = f; },
    finir() { for (const fd of [1, 2]) { if (restes[fd]) sortie.ligne(restes[fd]); restes[fd] = ''; } fds.clear(); temporaires.clear(); },
  };
})();

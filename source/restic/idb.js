// Les dossiers que l'usager a donnés à l'EXTENSION (elle n'hérite pas de ceux
// de la page). IndexedDB est le seul endroit où un tel accès survit.
//   source/<base>       le dossier de la base (`alpha-local`)
//   cible/<base>/<id>   un dossier de sauvegarde
//   clair/<base>        les tailles en clair des fichiers déjà vus (clair.js) : aucun contenu
// Aucun secret ici : les mots de passe ne font que passer, en mémoire.
/* exported dossiers */
const dossiers = (() => {
  const ouvrir = () => new Promise((ok, ko) => {
    const r = indexedDB.open('nv-restic', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('dossiers');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ko(r.error);
  });
  const geste = async (mode, f) => {
    const db = await ouvrir();
    try {
      return await new Promise((ok, ko) => {
        const r = f(db.transaction('dossiers', mode).objectStore('dossiers'));
        r.onsuccess = () => ok(r.result);
        r.onerror = () => ko(r.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    cleSource: (base) => `source/${base}`,
    cleCible: (base, id) => `cible/${base}/${id}`,
    lire: (cle) => geste('readonly', (s) => s.get(cle)),
    ecrire: (cle, h) => geste('readwrite', (s) => s.put(h, cle)),
    cles: () => geste('readonly', (s) => s.getAllKeys()),
  };
})();

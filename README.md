# NoteVault (extension Chrome)

Vérifie que la page NoteVault est la vraie, avant que vous n'y ouvriez vos notes.

La page garde vos clés chez vous, mais son code vient d'un serveur. Si ce serveur
était compromis, il pourrait servir un code modifié. Cette extension lit la liste
signée des scripts de la page et ne laisse tourner que ceux-là. La clé qui signe
ne se trouve pas sur le serveur.

- **✓ vert** : la page est vérifiée. **! rouge** : elle est bloquée, n'y tapez rien.
- Impression : la page NoteVault lui remet un document à imprimer, et elle l'envoie
  (protocole IPP) à l'imprimante de votre réseau. Chrome vous demande votre accord
  une fois par imprimante.
- Sauvegardes : elle copie votre base avec [restic](https://restic.net), chiffrée sur
  votre poste, vers le disque ou le service que vous choisissez dans NoteVault. Chrome
  vous demande votre accord pour chaque dossier et chaque site.
- Mises à jour : quelques fois par jour, elle regarde dans ce dépôt GitHub s'il y a une
  version plus récente. Elle n'installe que ce qui porte notre signature.
- Le paquet contient aussi une partie chiffrée (`plus.chiffre`), réservée à certains
  comptes. Sans la clé que NoteVault leur remet, elle ne sert à rien.
- Elle ne garde rien de vos notes ni de vos impressions, n'envoie rien ailleurs et ne
  recueille aucune statistique.
- Permissions : le site NoteVault, `storage` (la dernière livraison vue), `alarms`
  et `notifications` (dire qu'une mise à jour est arrivée), `offscreen` (finir une
  sauvegarde même si l'onglet se ferme), et chaque imprimante, dossier ou site que
  vous acceptez.

## Installer

1. Prenez le zip dans le dossier [`dist`](dist) et décompressez-le dans un dossier de
   ce poste qui ne bougera plus.
2. `chrome://extensions` → « Mode développeur » → « Charger l'extension non empaquetée ».
3. L'identifiant affiché doit être `njhlkmppojlalpkpihdemfiinfjbafda`.

## Mettre à jour

À la première installation, une page vous demande de montrer ce dossier. Ensuite,
l'extension se met à jour toute seule quand NoteVault est fermé. Si Chrome a repris
l'accès au dossier, elle vous avertit et un clic suffit. Gardez le « Mode
développeur » ouvert : sans lui, Chrome désactive l'extension.

Tout de suite : l'icône NoteVault, puis « Chercher une mise à jour ».

À la main : téléchargez les deux fichiers et ouvrez « Vérifier un zip téléchargé à la
main » dans la page des mises à jour. Remplacez ensuite les fichiers et cliquez ⟳ dans `chrome://extensions`.

Compris : [restic](https://github.com/restic/restic), compilé en WebAssembly
(licence : `restic/LICENSE-restic`).

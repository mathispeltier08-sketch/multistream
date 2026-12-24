# Multistream

Application Node.js sur un serveur distant pour diffuser un flux OBS simultanément vers plusieurs serveurs RTMP/RTMPS avec FFmpeg, sans réencodage. L'interface s'utilise dans le navigateur du PC de stream, à travers un tunnel SSH.

## Installation

- Sur le serveur distant : Node.js 20 ou plus récent, et FFmpeg accessible dans le `PATH` (`ffmpeg -version`). FFmpeg doit inclure les protocoles RTMP et, pour RTMPS, TLS.
- Sur le PC de stream : OBS Studio, un client SSH et un navigateur.
- Un accès SSH au serveur et des comptes disposant de clés de diffusion.

Sur le serveur, récupérer ce dépôt et lancer `npm start` dans son dossier. Aucun paquet npm n'est nécessaire. Pour sélectionner un autre exécutable FFmpeg, définir la variable d'environnement `FFMPEG_PATH` avant le démarrage ; `PORT` permet de changer le port web et `RTMP_PORT` le port d'entrée OBS.

Sur le PC de stream, ouvrir un terminal et garder cette commande active (remplacer `utilisateur` et `serveur` par vos informations SSH) :

```text
ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 -L 127.0.0.1:1935:127.0.0.1:1935 utilisateur@serveur
```

Le serveur SSH doit autoriser le transfert TCP. Si un port est déjà utilisé sur le PC, adapter le port local (le premier numéro après `127.0.0.1:`) et utiliser ce même port dans le navigateur ou OBS. Si les ports du serveur sont modifiés avec `PORT` ou `RTMP_PORT`, adapter les derniers numéros de la commande SSH. Ouvrir ensuite <http://127.0.0.1:3000> sur le PC. Si la connexion SSH se ferme, le navigateur et OBS perdent l'accès au relais. Laisser également `npm start` actif sur le serveur.

## Diffuser

1. Ajouter chaque destination avec son URL serveur (par exemple `rtmps://serveur.example/live`) et sa clé de diffusion, puis cliquer sur **Démarrer**.
2. Dans OBS sur le PC de stream, choisir un service de diffusion personnalisé : serveur `rtmp://127.0.0.1:1935/live` (adapter au port local du tunnel si nécessaire), clé `stream`. Démarrer la diffusion dans OBS.
3. Le statut passe de « En attente d'OBS » à « Diffusion en cours » lorsque FFmpeg produit une progression. Arrêter depuis l'application avant de modifier les destinations ; relancer après une déconnexion OBS.

FFmpeg copie les pistes audio/vidéo sans conversion : le format, la résolution et le débit réglés dans OBS doivent convenir **à toutes** les plateformes. Le débit sortant total correspond approximativement au débit OBS multiplié par le nombre de destinations. Vérifier la compatibilité des plateformes, notamment H.264/AAC et RTMPS, avant un direct.

## Limites et sécurité

Sur le serveur, l'interface et l'entrée RTMP écoutent uniquement sur `127.0.0.1` ; sur le PC, les deux extrémités du tunnel écoutent également sur `127.0.0.1`. SSH chiffre et authentifie le transport entre les machines. L'interface et le flux OBS n'ont pas d'authentification propre : tout autre processus local sur l'une des deux machines peut y accéder. Ne pas exposer ces ports sur le réseau et ne pas utiliser ce logiciel sur une machine partagée non fiable. Protéger l'accès SSH et vérifier l'identité du serveur.

Les clés sont enregistrées **en clair sur le serveur** dans `data/destinations.json`, ignoré par Git. Sur Unix, le dossier et le fichier sont créés avec des permissions restrictives ; sur Windows ils héritent des permissions du dossier utilisateur : vérifier les ACL et chiffrer le disque si nécessaire. Les clés ne sont pas renvoyées à l'interface ni écrites dans les journaux de l'application, mais les URL complètes sont visibles dans les arguments du processus FFmpeg pour les utilisateurs ou outils système autorisés. Ne pas partager le fichier de configuration ou une capture des processus.

Le statut est global, pas une confirmation individuelle de réception par chaque plateforme. Si FFmpeg ou une sortie échoue, toute la session s'arrête et l'interface affiche une erreur générique sans clé ; corriger le problème puis redémarrer. Il n'y a pas de reconnexion automatique, de file d'attente, de transcodage ni de reprise après redémarrage. Vérifier le direct sur chaque plateforme.

## Tests

Exécuter `npm test`. Les tests de base simulent FFmpeg. Pour inclure un test local avec FFmpeg réel et deux récepteurs RTMP, définir `FFMPEG_TEST_PATH` comme chemin vers l'exécutable FFmpeg avant de lancer les tests. Un essai avec OBS, le tunnel SSH et les plateformes reste nécessaire avant un direct.

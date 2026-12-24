# Multistream

Deux applications Node.js : un **studio web sur le PC de stream** (destinations, titres et chat) et un **relais sur le serveur distant** (réception OBS et distribution RTMP avec FFmpeg). Le studio et le relais peuvent communiquer par une connexion TLS authentifiée sur un seul port TCP, adaptée à Pterodactyl.

## Préparation

- Sur les deux machines : Node.js 20 ou plus récent et une copie de ce dépôt, sur la même branche. Exécuter `npm install` dans chaque copie.
- Sur le serveur : FFmpeg accessible dans le `PATH` (`ffmpeg -version`), avec les protocoles RTMP et TLS/RTMPS.
- Sur le PC : OBS Studio et un navigateur. Sur Pterodactyl, un port TCP alloué au serveur.

## Installer sur Pterodactyl

1. Installer les fichiers du projet, en conservant `package.json`, `package-lock.json`, `server.js`, `identity.js` et les dépendances. Le panneau peut exécuter `npm install` au démarrage. Définir `server.js` comme fichier principal.
2. Créer sur le PC un mot de passe aléatoire avec `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` et le conserver en lieu sûr. Ne pas l'envoyer dans une conversation.
3. Dans les arguments supplémentaires du panneau, saisir `--port 33277 --password MOT_DE_PASSE`, en remplaçant le port par celui attribué et `MOT_DE_PASSE` par la valeur générée. Le mot de passe doit comporter 32 à 128 lettres, chiffres, `_` ou `-`.
4. Démarrer le serveur. Au premier lancement, il crée `data/relay-cert.pem` (certificat public) et `data/relay-key.pem` (clé privée). Depuis le gestionnaire de fichiers Pterodactyl ou SFTP, copier **le contenu de `relay-cert.pem` uniquement** sur le PC. Vérifier l'adresse du panneau et sa connexion HTTPS avant de récupérer le certificat.

Le relais écoute sur le port TCP attribué, sur toutes les interfaces du conteneur ; l'authentification est obligatoire et les échanges sont chiffrés. FFmpeg doit être installé sur le serveur et accessible via `PATH` ou la variable `FFMPEG_PATH`. Si le panneau ne lance pas `npm install`, installer les dépendances avec son mécanisme de déploiement. La disponibilité de FFmpeg et les ports dépendent de l'hébergeur.

Sur le **PC de stream**, dans la copie locale :

```text
npm install
```

Après l'installation, lance le fichier `.bat` ci-dessous : le PC se connecte au relais automatiquement et ouvre le studio. La page web ne demande pas l'adresse, le mot de passe ni le certificat. Elle sert à régler les destinations et les comptes, gérer les titres et lire le chat. Le certificat public vérifie l'identité du relais ; si celui-ci change, récupérer à nouveau le certificat par un canal fiable avant de le remplacer sur le PC.

Pour connecter automatiquement le studio par double-clic sous Windows, copier `relay-cert.pem` dans le dossier du projet et y créer `demarrer-prive.bat` :

```bat
@echo off
cd /d "%~dp0"
node local.js --address terre.hynoshield.com:33277 --password MOT_DE_PASSE --certificate "relay-cert.pem"
pause
```

Remplacer l'adresse et `MOT_DE_PASSE` par ceux du relais. Conserver ce fichier privé : le mot de passe y est écrit en clair et apparaît dans les arguments du processus. Ne pas le partager ni le committer. Le fichier `demarrer-prive.bat` est ignoré par Git, mais cela ne protège pas un fichier déjà suivi. Le studio ne se rabat pas sur une connexion non chiffrée si la connexion sécurisée échoue.

Laisser le studio et le serveur actifs pendant le direct. `PORT` change le port du studio local, `LOCAL_RTMP_PORT` le port OBS local et `RTMP_PORT` le port RTMP interne du relais.

Sans les arguments du `.bat`, `npm start` conserve le mode historique par tunnel SSH : le serveur écoute sur `127.0.0.1:3001` et le studio utilise `RELAY_TUNNEL_PORT` (3001 par défaut). Dans ce mode, ouvrir aussi `ssh -N -L 127.0.0.1:3001:127.0.0.1:3001 -L 127.0.0.1:1935:127.0.0.1:1935 utilisateur@serveur`.

## Diffusion

1. Dans le studio, ajouter chaque destination avec son URL serveur RTMP/RTMPS et sa clé, puis cliquer sur **Démarrer le relais**. TikTok peut être ajouté de cette manière si le compte fournit une URL et une clé RTMP ; ces informations peuvent changer selon le direct et l'éligibilité du compte.
2. Dans OBS, choisir un service personnalisé : serveur `rtmp://127.0.0.1:1935/live` (adapter à `LOCAL_RTMP_PORT` si nécessaire). Copier dans OBS la clé aléatoire affichée par le studio sous **Clé OBS générée sur ce PC**. Le PC en génère une à chaque démarrage du studio et la transmet au relais à la connexion, puis la resynchronise avant chaque diffusion ; elle n'est pas à saisir dans la page web ni à configurer sur le serveur.
3. Le statut passe de « En attente d'OBS » à « Diffusion en cours » lorsque FFmpeg produit une progression. Il est global : vérifier la réception sur chaque plateforme. Pour modifier les destinations, arrêter le relais ; après une déconnexion OBS, relancer la session.

FFmpeg copie les pistes sans conversion : le format, la résolution et le débit OBS doivent convenir **à toutes** les plateformes. Le débit sortant du serveur correspond approximativement au débit OBS multiplié par le nombre de destinations. Vérifier la compatibilité des plateformes, notamment H.264/AAC et RTMPS. Une erreur FFmpeg ou de sortie arrête toute la session ; il n'y a pas de reconnexion automatique, transcodage ou reprise après redémarrage.

## Titres et chat groupé

Le studio regroupe en lecture seule les messages Twitch et YouTube dans leur ordre d'arrivée. Il peut modifier le titre Twitch et celui du direct YouTube sélectionné, indépendamment de la configuration RTMP. Les autorisations sont conservées en mémoire sur le PC uniquement et doivent être renouvelées après expiration ou redémarrage du studio. Les messages sont limités aux 200 derniers en mémoire.

Pour Twitch, créer une application dans la [console développeur Twitch](https://dev.twitch.tv/console/apps) avec l'URL de redirection exacte `http://localhost:3000/`, puis saisir son **Client ID** dans le studio et autoriser `chat:read` et `channel:manage:broadcast`. Le chat suivi est celui du compte connecté. Il n'est pas nécessaire de saisir le secret de l'application.

Pour YouTube, activer YouTube Data API v3 dans un projet [Google Cloud](https://console.cloud.google.com/), configurer l'écran de consentement et créer un client OAuth **application Web** avec l'origine `http://localhost:3000` et l'URL de redirection exacte `http://localhost:3000/`. Saisir son **Client ID** et autoriser `youtube.force-ssl` ; cette autorisation permet de modifier les données YouTube, pas seulement le titre. Selon l'état de publication du projet, Google peut limiter la connexion aux utilisateurs de test et demander une vérification. Créer le direct dans YouTube, actualiser la liste et sélectionner le direct à utiliser ; l'API et son quota doivent permettre l'accès au chat. Le chat peut être indisponible avant le direct.

Si le port ou l'hôte du studio change, enregistrer l'origine et l'URL de redirection correspondantes chez chaque fournisseur. Les titres sont mis à jour séparément : le résultat indique tout échec partiel.

**TikTok :** la diffusion est possible via les identifiants RTMP fournis par TikTok à un compte éligible. La modification du titre et la récupération du chat TikTok ne sont pas prises en charge ; les gérer dans TikTok. Aucune connexion TikTok non officielle ni service tiers n'est utilisé.

## Sécurité

Le studio et l'entrée OBS du PC écoutent uniquement sur `127.0.0.1` et n'ont pas de mot de passe propre : un autre processus local peut y accéder. Ne pas les exposer et ne pas utiliser de machine partagée non fiable. Le relais public demande le mot de passe sur son unique port et le studio vérifie le certificat enregistré ; ne jamais désactiver cette vérification. La clé OBS aléatoire est gardée en mémoire sur le PC, transmise au relais par le canal sécurisé, puis remplacée au prochain démarrage du studio. Avec le mode historique, protéger l'accès SSH.

**Le mot de passe passé en argument peut apparaître dans les paramètres et journaux Pterodactyl et dans la liste des processus du serveur.** Limiter l'accès au panneau et au compte serveur, choisir un mot de passe unique et le remplacer s'il a été exposé. Ne jamais partager `data/relay-key.pem`, le mot de passe, les clés de diffusion ou des captures qui les montrent.

Les clés de diffusion sont stockées **en clair sur le serveur** dans `data/destinations.json`, ignoré par Git. Sur Unix, le dossier et le fichier sont créés avec des permissions restrictives ; sur Windows, vérifier les ACL héritées. Chiffrer le disque si nécessaire. Les clés ne sont pas renvoyées à l'interface ni écrites dans les journaux de l'application, mais les URL complètes sont visibles dans les arguments du processus FFmpeg par les utilisateurs ou outils système autorisés. Ne pas partager le fichier de configuration ou une capture des processus.

Les jetons Twitch/Google sont transmis par le navigateur au studio local après consentement, conservés en mémoire et jamais envoyés au relais. Ils donnent accès aux comptes selon les permissions accordées : ne pas exposer le studio ni partager sa session.

## Tests

Exécuter `npm test`. Les tests simulent les API des plateformes ; pour inclure un test local avec FFmpeg réel et deux récepteurs RTMP, définir `FFMPEG_TEST_PATH` comme chemin vers l'exécutable FFmpeg avant de lancer les tests. Un essai avec les comptes, OBS, Pterodactyl et les plateformes reste nécessaire avant un direct.

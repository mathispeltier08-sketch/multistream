# Multistream

Deux applications Node.js : un **studio web facultatif sur le PC** (destinations, titres et chat) et un **relais sur le serveur distant** (réception RTMP directe d'OBS et distribution RTMP avec FFmpeg). OBS envoie la vidéo directement au serveur ; le studio n'a pas besoin d'être lancé pendant le direct. L'API du relais utilise HTTPS et RTMP partage le même port TCP par démultiplexage de protocole.

## Préparation

- Sur les deux machines : Node.js 20 ou plus récent et une copie de ce dépôt, sur la même branche. Exécuter `npm install` dans chaque copie.
- Sur le serveur : FFmpeg accessible dans le `PATH` (`ffmpeg -version`), avec les protocoles RTMP et TLS/RTMPS.
- Sur le PC : OBS Studio et un navigateur. Sur Pterodactyl, un port TCP alloué au serveur.

## Installer sur Pterodactyl

1. Installer les fichiers du projet, en conservant `package.json`, `package-lock.json`, `server.js`, `identity.js` et les dépendances. Le panneau peut exécuter `npm install` au démarrage. Définir `server.js` comme fichier principal.
2. Créer sur le PC un mot de passe aléatoire avec `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` et le conserver en lieu sûr. Ne pas l'envoyer dans une conversation.
3. Dans les arguments supplémentaires du panneau, saisir `--port 33277 --password MOT_DE_PASSE`, en remplaçant le port par celui attribué et `MOT_DE_PASSE` par la valeur générée. Le mot de passe doit comporter 32 à 128 lettres, chiffres, `_` ou `-`.
4. Démarrer le serveur. Au premier lancement, il crée `data/relay-cert.pem` (certificat public) et `data/relay-key.pem` (clé privée). Depuis le gestionnaire de fichiers Pterodactyl ou SFTP, copier **le contenu de `relay-cert.pem` uniquement** sur le PC. Vérifier l'adresse du panneau et sa connexion HTTPS avant de récupérer le certificat.

Le relais écoute sur le port TCP attribué, sur toutes les interfaces du conteneur. L'API est authentifiée et chiffrée ; FFmpeg doit être installé sur le serveur et accessible via `PATH` ou la variable `FFMPEG_PATH`. Si le panneau ne lance pas `npm install`, installer les dépendances avec son mécanisme de déploiement. La disponibilité de FFmpeg et des connexions TCP dépend de l'hébergeur.

Sur le **PC de stream**, dans la copie locale :

```text
npm install
```

**Aucun programme ni fenêtre du PC n'est nécessaire pour diffuser.** Le Node.js du serveur garde la configuration, génère et conserve la clé OBS dans `data/stream-key.txt`, puis démarre FFmpeg automatiquement avec les destinations sauvegardées. La clé persistante apparaît aussi dans la console HynoShield au démarrage. Copie-la une fois dans OBS ; elle ne change pas lorsque Node.js redémarre.

Le studio web est facultatif et sert aux réglages, titres et chats. Pour le lancer sur le PC, copier `relay-cert.pem` dans le dossier du projet et créer `demarrer-prive.bat` :

```bat
@echo off
cd /d "%~dp0"
node local.js --address terre.hynoshield.com:33277 --password MOT_DE_PASSE --certificate "relay-cert.pem"
pause
```

Remplacer l'adresse et `MOT_DE_PASSE` par ceux du relais. Conserver ce fichier privé : le mot de passe y est écrit en clair et apparaît dans les arguments du processus. Ne pas le partager ni le committer. `demarrer-prive.bat` est ignoré par Git, mais cela ne protège pas un fichier déjà suivi. Le certificat public vérifie l'identité du relais ; s'il change, récupérer le certificat mis à jour par un canal fiable.

`PORT` change le port local du studio ; `RTMP_PORT` change le port RTMP interne au conteneur.

## Diffusion

1. Configure une fois les destinations dans le studio (URL RTMP/RTMPS et clé de chaque plateforme). Elles sont conservées sur le serveur dans `data/destinations.json`. TikTok peut être ajouté si le compte fournit une URL et une clé RTMP. Au prochain démarrage du Node.js, le relais se lance automatiquement si des destinations sont enregistrées. Si tu ajoutes des destinations pendant que le serveur tourne et qu'il est à l'arrêt, clique une fois sur **Démarrer le relais**.
2. Dans OBS, choisis un service personnalisé : serveur `rtmp://terre.hynoshield.com:33277/live`, clé égale au contenu de `data/stream-key.txt` (ou à la valeur affichée dans la console HynoShield). Enregistre ces paramètres dans OBS ; la clé ne change pas au redémarrage du Node.js.
3. OBS envoie directement au serveur ; aucun navigateur ou studio sur le PC n'est dans le chemin vidéo. Le relais utilise FFmpeg en copie de flux (`-c copy`) : aucune piste vidéo ou audio n'est décodée ni réencodée.

FFmpeg copie les pistes sans conversion : le format, la résolution et le débit OBS doivent convenir **à toutes** les plateformes. Le débit sortant du serveur correspond approximativement au débit OBS multiplié par le nombre de destinations. Vérifier la compatibilité des plateformes, notamment H.264/AAC et RTMPS.

Les sorties RTMP et RTMPS sont isolées : si une destination échoue, elle est désactivée pour la session et les autres continuent. Le studio signale la destination en erreur lorsque FFmpeg permet de l'identifier. Pour la réessayer, arrêter puis redémarrer le relais. Une sortie lente peut perdre des paquets afin de ne pas bloquer les autres. Si toutes les sorties échouent ou si FFmpeg lui-même s'arrête, le direct est interrompu. Une déconnexion normale d'OBS prépare une nouvelle entrée RTMP. FFmpeg doit inclure RTMPS et disposer des certificats système nécessaires ; cette prise en charge ne garantit pas que le serveur puisse joindre ou authentifier une plateforme.

## Titres et chat groupé

Le studio regroupe en lecture seule les messages Twitch et YouTube dans leur ordre d'arrivée. Il peut modifier le titre Twitch et celui du direct YouTube sélectionné, indépendamment de la configuration RTMP. Les autorisations sont conservées en mémoire sur le PC uniquement et doivent être renouvelées après expiration ou redémarrage du studio. Les messages sont limités aux 200 derniers en mémoire.

Pour Twitch, créer une application dans la [console développeur Twitch](https://dev.twitch.tv/console/apps) avec l'URL de redirection exacte `http://localhost:3000/`, puis saisir son **Client ID** dans le studio et autoriser `chat:read` et `channel:manage:broadcast`. Le chat suivi est celui du compte connecté. Il n'est pas nécessaire de saisir le secret de l'application.

Pour YouTube, activer YouTube Data API v3 dans un projet [Google Cloud](https://console.cloud.google.com/), configurer l'écran de consentement et créer un client OAuth **application Web** avec l'origine `http://localhost:3000` et l'URL de redirection exacte `http://localhost:3000/`. Saisir son **Client ID** et autoriser `youtube.force-ssl` ; cette autorisation permet de modifier les données YouTube, pas seulement le titre. Selon l'état de publication du projet, Google peut limiter la connexion aux utilisateurs de test et demander une vérification. Créer le direct dans YouTube, actualiser la liste et sélectionner le direct à utiliser ; l'API et son quota doivent permettre l'accès au chat. Le chat peut être indisponible avant le direct.

Si le port ou l'hôte du studio change, enregistrer l'origine et l'URL de redirection correspondantes chez chaque fournisseur. Les titres sont mis à jour séparément : le résultat indique tout échec partiel.

**TikTok :** la diffusion est possible via les identifiants RTMP fournis par TikTok à un compte éligible. La modification du titre et la récupération du chat TikTok ne sont pas prises en charge ; les gérer dans TikTok. Aucune connexion TikTok non officielle ni service tiers n'est utilisé.

## Sécurité

Le studio écoute uniquement sur `127.0.0.1` et n'a pas de mot de passe propre : ne pas l'exposer. L'API publique demande le mot de passe et le client vérifie le certificat TLS. **Le protocole RTMP direct utilisé par OBS n'est pas chiffré** : la vidéo et la clé OBS peuvent être observées sur le réseau. La clé persistante est stockée en clair dans `data/stream-key.txt` et affichée dans la console HynoShield ; protège l'accès aux fichiers et aux journaux. La copie de flux évite le réencodage, mais ne chiffre pas le transport.

**Le mot de passe passé en argument peut apparaître dans les paramètres et journaux Pterodactyl et dans la liste des processus du serveur.** Limiter l'accès au panneau et au compte serveur, choisir un mot de passe unique et le remplacer s'il a été exposé. Ne jamais partager `data/relay-key.pem`, le mot de passe, les clés de diffusion ou des captures qui les montrent.

Les clés de diffusion sont stockées **en clair sur le serveur** dans `data/destinations.json`, ignoré par Git. Sur Unix, le dossier et le fichier sont créés avec des permissions restrictives ; sur Windows, vérifier les ACL héritées. Chiffrer le disque si nécessaire. Les clés ne sont pas renvoyées à l'interface ni écrites dans les journaux de l'application, mais les URL complètes sont visibles dans les arguments du processus FFmpeg par les utilisateurs ou outils système autorisés. Ne pas partager le fichier de configuration ou une capture des processus.

Les jetons Twitch/Google sont transmis par le navigateur au studio local après consentement, conservés en mémoire et jamais envoyés au relais. Ils donnent accès aux comptes selon les permissions accordées : ne pas exposer le studio ni partager sa session.

## Tests

Exécuter `npm test`. Les tests simulent les API des plateformes ; pour inclure le test local avec FFmpeg réel, définir `FFMPEG_TEST_PATH` comme chemin vers l'exécutable FFmpeg avant de lancer les tests. Il vérifie RTMP, RTMPS et l'isolation d'une sortie en échec ; son certificat TLS local n'est pas vérifié. Un essai avec les comptes, OBS, Pterodactyl et les plateformes reste nécessaire avant un direct.

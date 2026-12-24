# Multistream

Deux applications Node.js : un **studio web sur le PC de stream** (destinations, titres et chat) et un **relais sur le serveur distant** (réception OBS et distribution RTMP avec FFmpeg). Le studio et OBS communiquent avec le relais par un tunnel SSH.

## Préparation

- Sur les deux machines : Node.js 20 ou plus récent et une copie de ce dépôt, sur la même branche. Aucun paquet npm n'est nécessaire.
- Sur le serveur : FFmpeg accessible dans le `PATH` (`ffmpeg -version`), avec les protocoles RTMP et TLS/RTMPS.
- Sur le PC : OBS Studio, un navigateur et un client SSH ; un accès SSH au serveur autorisant les transferts TCP.

Sur le **serveur distant**, dans le dossier du dépôt :

```text
npm run start:relay
```

Sur le **PC de stream**, ouvrir un terminal et garder ce tunnel actif, en remplaçant `utilisateur` et `serveur` :

```text
ssh -N -L 127.0.0.1:3001:127.0.0.1:3001 -L 127.0.0.1:1935:127.0.0.1:1935 utilisateur@serveur
```

Dans un autre terminal du PC, dans la copie locale du dépôt :

```text
npm start
```

Ouvrir <http://localhost:3000/> sur le PC. Si SSH se ferme, le studio et OBS perdent l'accès au relais. Laisser les trois commandes actives pendant le direct. `PORT` change le port du studio local, `RELAY_PORT` le port API du relais distant, `RELAY_TUNNEL_PORT` le port local du tunnel API et `RTMP_PORT` le port RTMP distant. Adapter aussi les ports dans la commande SSH ; OBS utilise le port **local** du tunnel RTMP. `FFMPEG_PATH` sélectionne l'exécutable FFmpeg sur le serveur.

## Diffusion

1. Dans le studio, ajouter chaque destination avec son URL serveur RTMP/RTMPS et sa clé, puis cliquer sur **Démarrer le relais**. TikTok peut être ajouté de cette manière si le compte fournit une URL et une clé RTMP ; ces informations peuvent changer selon le direct et l'éligibilité du compte.
2. Dans OBS, choisir un service personnalisé : serveur `rtmp://127.0.0.1:1935/live` (adapter au port local du tunnel), clé `stream`. Démarrer le direct dans OBS.
3. Le statut passe de « En attente d'OBS » à « Diffusion en cours » lorsque FFmpeg produit une progression. Il est global : vérifier la réception sur chaque plateforme. Pour modifier les destinations, arrêter le relais ; après une déconnexion OBS, relancer la session.

FFmpeg copie les pistes sans conversion : le format, la résolution et le débit OBS doivent convenir **à toutes** les plateformes. Le débit sortant du serveur correspond approximativement au débit OBS multiplié par le nombre de destinations. Vérifier la compatibilité des plateformes, notamment H.264/AAC et RTMPS. Une erreur FFmpeg ou de sortie arrête toute la session ; il n'y a pas de reconnexion automatique, transcodage ou reprise après redémarrage.

## Titres et chat groupé

Le studio regroupe en lecture seule les messages Twitch et YouTube dans leur ordre d'arrivée. Il peut modifier le titre Twitch et celui du direct YouTube sélectionné, indépendamment de la configuration RTMP. Les autorisations sont conservées en mémoire sur le PC uniquement et doivent être renouvelées après expiration ou redémarrage du studio. Les messages sont limités aux 200 derniers en mémoire.

Pour Twitch, créer une application dans la [console développeur Twitch](https://dev.twitch.tv/console/apps) avec l'URL de redirection exacte `http://localhost:3000/`, puis saisir son **Client ID** dans le studio et autoriser `chat:read` et `channel:manage:broadcast`. Le chat suivi est celui du compte connecté. Il n'est pas nécessaire de saisir le secret de l'application.

Pour YouTube, activer YouTube Data API v3 dans un projet [Google Cloud](https://console.cloud.google.com/), configurer l'écran de consentement et créer un client OAuth **application Web** avec l'origine `http://localhost:3000` et l'URL de redirection exacte `http://localhost:3000/`. Saisir son **Client ID** et autoriser `youtube.force-ssl` ; cette autorisation permet de modifier les données YouTube, pas seulement le titre. Selon l'état de publication du projet, Google peut limiter la connexion aux utilisateurs de test et demander une vérification. Créer le direct dans YouTube, actualiser la liste et sélectionner le direct à utiliser ; l'API et son quota doivent permettre l'accès au chat. Le chat peut être indisponible avant le direct.

Si le port ou l'hôte du studio change, enregistrer l'origine et l'URL de redirection correspondantes chez chaque fournisseur. Les titres sont mis à jour séparément : le résultat indique tout échec partiel.

**TikTok :** la diffusion est possible via les identifiants RTMP fournis par TikTok à un compte éligible. La modification du titre et la récupération du chat TikTok ne sont pas prises en charge ; les gérer dans TikTok. Aucune connexion TikTok non officielle ni service tiers n'est utilisé.

## Sécurité

Les services écoutent uniquement sur `127.0.0.1`, ainsi que les extrémités locales du tunnel SSH. SSH chiffre et authentifie le transport entre les machines. Ni le studio, ni l'API du relais, ni le flux OBS local n'ont de mot de passe propre : un autre processus local peut y accéder. Ne pas exposer ces ports et ne pas utiliser de machine partagée non fiable. Protéger l'accès SSH et vérifier l'identité du serveur.

Les clés de diffusion sont stockées **en clair sur le serveur** dans `data/destinations.json`, ignoré par Git. Sur Unix, le dossier et le fichier sont créés avec des permissions restrictives ; sur Windows, vérifier les ACL héritées. Chiffrer le disque si nécessaire. Les clés ne sont pas renvoyées à l'interface ni écrites dans les journaux de l'application, mais les URL complètes sont visibles dans les arguments du processus FFmpeg par les utilisateurs ou outils système autorisés. Ne pas partager le fichier de configuration ou une capture des processus.

Les jetons Twitch/Google sont transmis par le navigateur au studio local après consentement, conservés en mémoire et jamais envoyés au relais. Ils donnent accès aux comptes selon les permissions accordées : ne pas exposer le studio ni partager sa session.

## Tests

Exécuter `npm test`. Les tests simulent les API des plateformes ; pour inclure un test local avec FFmpeg réel et deux récepteurs RTMP, définir `FFMPEG_TEST_PATH` comme chemin vers l'exécutable FFmpeg avant de lancer les tests. Un essai avec les comptes, OBS, le tunnel SSH et les plateformes reste nécessaire avant un direct.

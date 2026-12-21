# Klixa Companion Desktop

## Parcours utilisateur

1. Installer `Klixa-Companion-Setup-<version>.exe`. Au premier lancement, seule la
   section « Connexion Klixa » est visible (aucune config exposee tant que le
   compagnon n'est lie a aucun tenant).
2. Cliquer « Lier ce compagnon » : un code a 6 chiffres s'affiche. Le saisir dans la
   console Klixa, Parametres puis Compagnon, pendant qu'il est valide (10 minutes).
   L'URL WebSocket et le token sont recuperes automatiquement, sans copier-coller
   (device-code flow, cf. `server/companion-pairing-service.js` cote Klixa ; instance
   ciblee = `https://klixa.live` par defaut, `DEFAULT_CLOUD_PAIR_URL` dans
   `desktop/main.js`). Aucun champ de l'IHM ne la change : seule la cle
   `CLOUD_PAIR_URL` du `config.json` du compagnon, editee a la main (self-host, tests),
   la surcharge ; `https://` est exige (`http://` seulement vers la boucle locale).
3. Une fois connecte, les sections d'integration (OBS, Streamer.bot, Philips Hue)
   apparaissent ; verifier les reglages puis enregistrer. La section « Machine a
   fumee » ne s'affiche que si la feature tenant correspondante est activee cote
   Klixa (Instance Admin, desactivee par defaut — materiel physique, opt-in
   explicite) : le serveur pousse les features au compagnon a chaque connexion, cf.
   `server/companion-hub.js`.
4. Fermer la fenetre : le compagnon continue dans la zone de notification.

Le menu de l'icone permet de rouvrir l'application, ouvrir les logs, consulter
« À propos » (version courante + bouton « Vérifier les mises à jour » qui court-circuite
le check périodique horaire, cf. section suivante) ou quitter. L'option de demarrage
Windows est configuree pour l'utilisateur courant, sans droits admin.

## Developpement et publication

Utiliser `npm run desktop` en developpement et `npm run dist:win` pour produire
l'installateur dans `release/`. Incrementer la version de `package.json` et signer
les artefacts avant publication. Les secrets de signature doivent rester dans le
coffre du pipeline, jamais dans ce depot.

Les mises a jour automatiques utilisent le provider `github` d'electron-builder
(`build.publish` dans `package.json`, deduit du depot `poncho-dlv/klixa-companion`) :
electron-builder ecrit `app-update.yml` dans les ressources au build, aucune URL a
gerer a la main. Le compagnon verifie une mise a jour au demarrage puis toutes les
`UPDATE_CHECK_INTERVAL_MS` (1 h, `desktop/main.js` ; apres un echec, reprises a 2 puis
10 min, `UPDATE_RETRY_DELAYS_MS`) — il tourne en tray potentiellement
plusieurs jours, un seul check au lancement ne suffit pas. Telechargement automatique
en arriere-plan ; une fois prete, un dialogue natif ET une banniere dans l'UI
("Redemarrer et installer") declenchent `autoUpdater.quitAndInstall()` — le dialogue
fonctionne meme fenetre fermee (l'app vit en tray). `KLIXA_UPDATE_URL` reste une
surcharge pour pointer vers un flux HTTP generique auto-heberge (tests uniquement).

Le menu tray « À propos » affiche la version courante et propose « Vérifier les mises
à jour » : declenche un check immediat (`autoUpdater.checkForUpdates()`) sans attendre
le prochain tick de `UPDATE_CHECK_INTERVAL_MS`, avec retour via dialogues natifs (a jour
/ telechargement en cours / erreur).

**La publication est directe, sans brouillon** (choix assume) : un tag publie la version
a tous les compagnons installes a leur prochain check (au plus 1 h). Il n'y a pas de
garde-fou de rollout : ne pousser un tag que pour une version prete a etre diffusee. Les
garde-fous sont donc AVANT la publication, dans `Publish release`
(`.github/workflows/release.yml`) :

1. `version` : le tag doit valoir `v` + la `version` de `package.json` (sinon `latest.yml`
   annonce une autre version que la release et les clients l'ignorent) ;
2. `checks` : les memes gates que sur main (`build.yml`, appele en reutilisable : gitleaks,
   lint, tests + couverture, knip, jscpd, `npm audit`), puis l'installeur Windows, construit
   avec un token en LECTURE seule et `persist-credentials: false` (le `GITHUB_TOKEN` ne
   reste pas sur le disque pendant `npm ci`) ;
3. `sign-update` : signe l'installeur avec la cle ed25519 (environnement GitHub `release`,
   seul job a voir le secret) et ecrit `klixaSignature` dans `latest.yml`, apres avoir
   verifie la signature avec la cle publique embarquee (voir plus bas) ;
4. `publish` : seul job avec `contents: write` ; il n'installe aucune dependance npm et ne
   fait que publier l'artefact signe en 3 (`gh release create`, ou upload + publication
   si la release existe deja, brouillon prepare a la main compris).

Les actions des workflows sont epinglees par SHA (tag en commentaire) ; Dependabot
(`.github/dependabot.yml`) propose leurs mises a jour.

Publier une nouvelle version : incrementer `version` dans `package.json`, committer, puis
pousser un tag `vX.Y.Z` correspondant. Si l'upload echoue, relancer `Publish release`
depuis l'onglet Actions avec le tag concerne (les gates sont rejouees).

**Signature des mises a jour (ed25519)** : le job `sign-update` de `release.yml` signe
l'installeur avec notre cle privee (secret `UPDATE_SIGNING_KEY` de l'environnement GitHub
`release`, reserve aux tags `v*`) et ecrit la signature dans `latest.yml` (champ
`klixaSignature`). Avant d'installer une mise a jour, l'app recalcule le SHA-512 de
l'installeur et verifie la signature avec la cle publique de `desktop/update-public-key.js`
(`desktop/update-signature.js`, branche via `verifyUpdateCodeSignature` ; le
`publisherName` de `build.publish` sert seulement a ce qu'electron-updater appelle ce hook).
Toute mise a jour non signee ou mal signee est refusee (log « Mise a jour refusee »). La
cle privee est aussi sauvegardee hors depot chez le mainteneur : la perdre bloquerait les
mises a jour automatiques de tous les compagnons installes. Ne jamais regenerer la paire
(`scripts/generate-update-keys.mjs` le refuse si une cle publique existe deja).

**Pas de signature Authenticode** (pas de certificat) : SmartScreen avertit a
l'installation. Si un certificat arrive et que la signature se fait APRES electron-builder,
regenerer `latest.yml` et le blockmap sur l'exe signe AVANT `sign-update`, mettre
`publisherName` au nom du certificat et appeler aussi le verificateur par defaut dans le hook.

**Fuses Electron** (`build.electronFuses` dans `package.json`, poses par electron-builder) :
`runAsNode`, `NODE_OPTIONS` et `--inspect` desactives (l'exe ne peut pas servir a executer
du Node arbitraire), app chargee uniquement depuis `app.asar`, integrite de l'asar
verifiee au lancement, cookies chiffres. Verifies sur un build Linux (fuses poses, app
qui demarre) ; **la verification d'integrite de l'asar n'a pas encore ete testee sous
Windows** : installer l'artefact `klixa-companion-windows-unsigned` de la CI et verifier
que l'app demarre avant de pousser le prochain tag.

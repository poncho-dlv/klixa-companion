# Klixa Companion

[![Licence Apache 2.0](https://img.shields.io/badge/licence-Apache--2.0-blue.svg)](LICENSE)

Klixa Companion est un logiciel open source distribué sous licence Apache-2.0.
Le service cloud Klixa auquel il peut se connecter est un produit distinct et
n'est pas inclus dans ce dépôt. La licence du compagnon n'accorde aucun droit
sur les marques, services cloud ou autres produits Klixa.

Agent local (hub) du projet [Klixa Live](https://klixa.live). Il fait le pont entre les
intégrations **locales** (lampes Zigbee via un bridge Hue, OBS, Streamer.bot, skins caméra,
appareils LAN génériques comme la machine à fumée…) et le serveur Klixa, **sans jamais ouvrir de
port accessible depuis Internet** : c'est le compagnon qui initie une connexion
WebSocket **sortante** vers le cloud, qui pousse ses commandes dans ce tuyau. Sur le
LAN du streamer, c'est l'inverse pour les appareils génériques (nano-ordinateur, microcontrôleur Wi-Fi...) : c'est
le script/firmware qui se connecte AU compagnon, pas le contraire — même logique
« le nœud le moins stable initie vers le nœud stable », un niveau plus bas.

```
[Klixa cloud]  ◄── WS sortante ───  [Klixa Compagnon]  ◄── WS sortante ───  [nano-ordinateur, microcontrôleur, script perso...]
                                           │
                                           └── [bridge Hue, OBS, Streamer.bot] (natif, sur le LAN)
```

## Composants

- **Compagnon** (`src/`) — Node.js. Liaison cloud sortante + serveur HTTP local
  de test + registre d'intégrations + hub d'appareils LAN génériques
  (`device-hub.js`, path `/devices/ws`). Se déploie en app Windows (Electron).
- **Application desktop** (`desktop/`) — enrobage Electron du compagnon, avec
  écran de configuration et pairing. Voir [desktop/README.md](desktop/README.md).
- **Appareils LAN** — scripts et SDK pour connecter du matériel (nano-ordinateur, microcontrôleur Wi-Fi, lampes…) au
  compagnon : dépôt séparé [klixa-lan-devices](https://github.com/poncho-dlv/klixa-lan-devices) (SDK Python de référence, machine à fumée
  commandée par un relais, lampes LED Bluetooth Mesh).
- **Protocole compagnon ↔ cloud** (`protocol/messages.md`) — contrat des messages
  entre le compagnon et le cloud.
- **Protocole compagnon ↔ appareils LAN** (`protocol/devices-messages.md`) — contrat
  générique pour tout script/firmware tiers (nano-ordinateur, microcontrôleur Wi-Fi...) qui se connecte au
  compagnon et s'annonce avec ses éléments pilotables.
- **Skins caméra** (`src/integrations/camskin*`) — page locale (suivi du visage et
  du corps ; les skins viennent du store de Klixa) servie sur
  `http://127.0.0.1:4777/`. L'image sort sur la webcam virtuelle « Klixa Camera »,
  installée par l'application, ou sur une Source navigateur OBS. Klixa
  choisit le skin via les commandes `camskin.*`.

## Développement

```bash
npm install
cp .env.example .env   # remplir les valeurs
npm start               # mode local seul si CLOUD_WS_URL est vide
npm test                # node --test
```

## Déploiement

### Application Windows (Electron)

Pensée pour les streamers : icône dans la zone de notification, écran de
configuration, pairing par code à 6 chiffres avec le cloud Klixa, secrets
chiffrés via Windows, démarrage automatique à l'ouverture de session.

```bash
npm install
npm run desktop         # lancer en développement
npm run dist:win         # générer l'installateur NSIS dans release/
```

L'installateur généré est `release/Klixa-Companion-Setup-<version>.exe`. Pour
une diffusion publique sans avertissement SmartScreen, signer l'exécutable et
l'installateur avec un certificat de signature de code avant publication. Voir
[desktop/README.md](desktop/README.md) pour le parcours complet et la publication.

### Privacy policy

This program will not transfer any information to other networked
systems unless specifically requested by the user or the person installing or
operating it. The companion only connects to the Klixa cloud once the user pairs it
with their account; see the [Klixa privacy policy](https://klixa.live/privacy).
Update checks contact GitHub Releases.

## Lampes Bluetooth Mesh : parties vers un appareil LAN

Le support des lampes LED Bluetooth Mesh (protocole propriétaire, reverse engineering) **n'est plus dans le compagnon
ni dans Klixa** : il vit dans le dépôt [klixa-lan-devices](https://github.com/poncho-dlv/klixa-lan-devices)
(`devices/mesh-light`), qui expose chaque lampe comme un appareil LAN de type `light` (voir
[protocol/devices-messages.md](protocol/devices-messages.md)).

Les lampes Bluetooth Mesh déjà utilisées avec une version ≤ 0.5.x sont à appairer à neuf avec ce script.

## Variables d'environnement

> Ce tableau concerne le mode local headless (`npm start`, `.env` manuel), utile
> en développement. L'app desktop (`desktop/`) peut obtenir
> `CLOUD_WS_URL`/`COMPANION_TOKEN` automatiquement via un pairing par code à 6
> chiffres — voir [desktop/README.md](desktop/README.md).

| Variable | Description |
| -------- | ----------- |
| `CLOUD_WS_URL` | URL WS du serveur Klixa (`wss://<host>/companion/ws`). Vide = mode local seul. |
| `COMPANION_TOKEN` | Token d'auth dédié, généré côté Klixa (Paramètres → Compagnon). Distinct du token overlay. Le serveur en déduit le tenant. |
| `PORT` | Port du serveur local (défaut 8786). Un port hors de 1 à 65535 retombe sur le défaut, comme `HUE_BRIDGE_PORT`, `SB_PORT` et `CAMSKIN_PORT`. |
| `COMPANION_HOST` | Adresse d'écoute (défaut `127.0.0.1`). Utiliser `0.0.0.0` pour un accès LAN. |
| `LOG_FORMAT` | Vide = logs en texte lisible (défaut) ; `json` = une ligne JSON par entrée (`ts`, `level`, `scope`, `msg`, `extra`), pour un collecteur de logs en mode headless. |
| `COMPANION_LOCAL_TOKEN` | Protège `POST /commands/*`. Obligatoire dès que l'écoute n'est pas limitée à loopback : sans lui, le compagnon refuse de démarrer. |
| `HUE_ENABLED` | Active l'intégration native du bridge Hue (défaut true). |
| `HUE_BRIDGE_IP` | IP du bridge Hue sur le LAN (ex. `192.168.1.40`) : le pont Zigbee qui pilote les lampes, Philips Hue ou d'autres marques (IKEA, Innr…) appairées à ce bridge. Les autres ponts ou coordinateurs Zigbee ne sont pas pris en charge. En usage desktop, se configure et s'appaire depuis l'app Klixa Companion — jamais fourni par le cloud. |
| `HUE_BRIDGE_PORT` | Port HTTPS du bridge Hue (défaut 443). |
| `HUE_APP_KEY` | Clé d'application du bridge Hue (`hue-application-key`), obtenue par appairage. Jamais fournie par le cloud. |
| `HUE_LIGHT_IDS` | Lampes Zigbee utilisées avec Klixa (JSON ou liste séparée par virgules), choisies dans l'assistant Philips Hue de l'app desktop (étape « Lampes »). Vide = jamais choisi : Klixa garde alors sa sélection précédente ; `[]` = choix explicite « aucune ». Klixa ne reçoit que ces lampes (commande `hue.lights`). |
| `HUE_MAX_LIGHTS` / `HUE_CONCURRENCY` | Limite de lampes par commande (50, entre 1 et 200) et de requêtes simultanées vers le bridge (5, entre 1 et 20). |
| `HUE_MAX_COMMANDS_PER_SECOND` | Écritures par seconde vers le bridge, toutes commandes confondues (10, conseil du fabricant). Un clignotement sur beaucoup de lampes ralentit son rythme en conséquence. |
| `OBS_ENABLED` | Active l'intégration OBS native (défaut true). |
| `OBS_WS_URL` | URL obs-websocket (défaut `ws://127.0.0.1:4455`). |
| `OBS_WS_PASSWORD` | Mot de passe obs-websocket (si activé dans OBS). |
| `SB_ENABLED` | Active le pont Streamer.bot (défaut true). |
| `SB_ALLOWED_ACTIONS` | Ids d'actions Streamer.bot que Klixa peut lancer (liste, une par ligne ou séparées par des virgules). Vide = toutes (comportement historique) : un modérateur autorisé à créer un raccourci de modération peut alors lancer n'importe quelle action du PC. |
| `SB_HOST` / `SB_PORT` / `SB_ENDPOINT` / `SB_PASSWORD` / `SB_SCHEME` | Connexion au WebSocket Streamer.bot sur le LAN (`SB_HOST` = IP du PC SB, pas 127.0.0.1 si le compagnon tourne sur une autre machine). |
| `CAMSKIN_ENABLED` | Active la page locale des skins caméra (défaut true). |
| `CAMSKIN_CAMERA` | Sortie sur la webcam virtuelle « Klixa Camera » plutôt que sur la Source navigateur (défaut true, Windows). |
| `CAMSKIN_PORT` | Port de cette page, écoute sur loopback uniquement (défaut 4777) : c'est le port de l'URL à coller dans OBS. |

Le bridge Hue utilise un certificat local auto-signé : la chaîne TLS n'est pas validée. La cible est donc limitée à une adresse IP privée littérale. Le pont Streamer.bot relaie aussi `Pulsoid.HeartRatePulse` vers Klixa. Pour le mode BPM local, l'intégration Pulsoid doit être active dans Streamer.bot et la source BPM doit être réglée sur `Streamer.bot local` côté Klixa.

## Ajouter une intégration

1. Créer `src/integrations/<nom>.js` exportant
   `{ id, commands: { '<nom>.<action>': async (payload) => result }, commandScopes?, healthcheck? }`.
2. L'enregistrer dans `src/integrations/index.js`.

Les commandes deviennent automatiquement disponibles via la liaison cloud
(`capabilities`) et le serveur local (`POST /commands/<nom>.<action>`). Déclarez
`commandScopes: { '<nom>.appairer': 'local' }` pour toute action physique ou
d'administration qui ne doit jamais être déclenchée par le cloud.

## Contribuer et sécurité

Consultez [CONTRIBUTING.md](CONTRIBUTING.md) avant de proposer une modification.
Les vulnérabilités doivent être signalées de manière privée selon
[SECURITY.md](SECURITY.md), jamais dans une issue publique.

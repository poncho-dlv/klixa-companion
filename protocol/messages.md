# Protocole — Compagnon et Cloud Klixa

Connexion **WebSocket sortante** initiée par le compagnon. Le cloud ne se
connecte jamais au compagnon. Tous les messages sont du JSON (un objet par trame).

## Authentification

À la connexion (sur le path `/companion/ws`), le compagnon présente un header HTTP
`Authorization: Bearer <COMPANION_TOKEN>` puis envoie un message `hello`. **Le serveur
résout le tenant à partir du token** (cache `token → tenantId`) ; le `tenantId` annoncé
dans le `hello` est purement informatif et n'est jamais une source de confiance. Token
invalide/manquant → handshake fermé avec le code `4401`.
Le serveur termine le handshake avant de fermer : le compagnon ne considère la liaison
acceptée qu'à la réception de `connected` (c'est là que son backoff repart de zéro). Sur
`4401` (ou `4403`), il ne réessaie plus que toutes les 5 minutes et signale à l'IHM que
le token est refusé (nouvel appairage nécessaire).

## Versions

Le handshake porte deux en-têtes : `x-klixa-companion-protocol` (version de protocole parlée,
`src/protocol-version.js`) et `x-klixa-companion-version` (version de l'app, informative,
affichée sur la carte « Compagnon » de la console avec un avertissement si une release plus
récente existe). Le serveur négocie **à l'upgrade** : en-tête absent = protocole 1 (compagnons
d'avant le versionnement) ; plus récent que le serveur = descend à la version du serveur ;
sous son minimum = fermeture **`4426`** avant tout message. Sur `4426`, le compagnon ne
réessaie plus que toutes les 30 minutes, signale `companionOutdated` à l'IHM et l'app desktop
lance aussitôt la recherche de mise à jour. `connected` renvoie la version négociée
(`protocolVersion`) et la fenêtre du serveur (`serverProtocol: { min, max }`) ; si le serveur
ne parle plus aucune version connue du compagnon, celui-ci ferme lui-même et signale
`serverOutdated`.

Règle : un changement **additif** (commande, champ optionnel) ne change pas la version, les
`capabilities` suffisent. Un changement **cassant** l'incrémente avec une fenêtre N / N-1 :
(1) le serveur parle N et N-1, (2) publication du compagnon N, (3) plus tard le minimum
serveur monte à N. Les messages de référence de chaque version sont dans
`protocol/fixtures/v<N>/`, **copiés** dans le dépôt Klixa (`tests/fixtures/companion-protocol/`)
et testés des deux côtés : toute modification se fait dans les deux dépôts.

## Compagnon → Cloud

### `hello` (à la connexion)
```json
{
  "type": "hello",
  "protocolVersion": 1,
  "appVersion": "0.9.13",
  "tenantId": "<tenant>",
  "token": "<COMPANION_TOKEN>",
  "capabilities": ["devices.list", "devices.trigger"]
}
```
`capabilities` = liste des commandes que le cloud peut demander (dérivée du registre
d'intégrations : seules les intégrations activées y figurent, et les commandes de portée
locale — gestion des tokens device — en sont exclues). Le cloud n'enverra que des
commandes connues. `tenantId` vaut `TENANT_ID` (souvent vide) et `token` reprend
`COMPANION_TOKEN` ; seul le header `Authorization` fait foi.

### `ack` (réponse à une commande)
```json
{ "type": "ack", "id": "<id-commande>", "ok": true, "result": { "durationMs": 300 } }
```
```json
{ "type": "ack", "id": "<id-commande>", "ok": false, "error": "...", "code": "UNKNOWN_COMMAND" }
```
`error` n'est renvoyé tel quel que s'il s'agit d'un message écrit pour l'utilisateur
(intégration non connectée, paramètre invalide, refus d'OBS, erreur annoncée par un
appareil...). Toute autre erreur (système, bibliothèque, bug) peut porter une IP du LAN
ou un chemin : l'`ack` porte alors un message générique et le code `INTERNAL_ERROR`, le
détail reste dans les logs du compagnon. Même règle pour `POST /commands/*` et `/health`
sur le serveur local.

Un `payload` qui n'est pas un objet JSON (absent = `{}`), ou un champ texte attendu qui
n'est pas du texte (un nombre est accepté et converti), est refusé avant la commande avec
le code `INVALID_PAYLOAD` ; ce code sert aussi aux autres paramètres invalides (lampes,
couleur).

### `event` (remontée d'un event local)
```json
{ "type": "event", "payload": { "event": { "source": "Obs", "type": "SceneChanged" }, "data": { "scene": { "sceneName": "Ingame" } } } }
```
Le compagnon REMONTE un event vers le cloud (ex. OBS scènes/stream). `payload` est un
event « brut » `{ event:{source,type}, data }` directement injecté dans `processRawEvent`
côté cloud, dans le contexte du tenant résolu depuis le token. Pas de file : un event
émis pendant une coupure n'est pas rejoué.

## Cloud → Compagnon

### `connected` (fin du handshake)
```json
{ "type": "connected", "connectedAt": 1765360000000, "features": { "devices": true, "camskin": false, "timers": true }, "protocolVersion": 1, "serverProtocol": { "min": 1, "max": 1 } }
```
Envoyé par le serveur juste après l'upgrade, une fois le token accepté. C'est ce message,
et non l'ouverture du WebSocket, qui fait passer la liaison à « connectée » côté
compagnon et remet son backoff de reconnexion à zéro. `features` = fonctionnalités du
plan autorisées pour l'espace (`id → booléen`, `{}` si absent ou invalide) : l'IHM desktop
verrouille les pages dont la feature n'est pas `true` (`devices` → Appareils LAN,
`camskin` → Skins caméra). `connectedAt` est informatif (non lu par le compagnon).

### `features` (mise à jour à chaud)
```json
{ "type": "features", "features": { "devices": false, "camskin": false, "timers": true } }
```
Le plan de l'espace a changé en cours de connexion (abonnement, essai, bascule depuis la
console d'instance) : le serveur repousse les features à jour, sans reconnexion. Même
traitement que `connected`.

### `command`
```json
{ "type": "command", "id": "<uuid>", "name": "devices.trigger", "payload": { "deviceId": "smoke-machine", "elementId": "relay", "action": "trigger", "payload": { "durationMs": 300 } } }
```
- `id` : identifiant opaque (chaîne non vide), renvoyé tel quel dans l'`ack`. Une
  commande dont l'`id` a déjà été reçu dans les 5 dernières minutes n'est **pas
  ré-exécutée** : le compagnon renvoie le même `ack` (rejeu après reconnexion sans double
  déclenchement). `id` absent ou vide → `ack` `ok:false`, code `INVALID_COMMAND_ID`.
- `name` : nom canonique `<integration>.<action>`. Inconnu (intégration désactivée ou
  absente) → code `UNKNOWN_COMMAND` ; commande de portée locale (`devices.listTokens`,
  `devices.generateToken`, `devices.revokeToken`) → code `COMMAND_NOT_ALLOWED`.
- `payload` : paramètres de la commande (`{}` par défaut).

Tout autre `type`, ou un message qui n'est pas un objet JSON, est ignoré.

Les commandes ne sont pas sérialisées : chacune est traitée dès réception, une commande
lente n'en bloque pas une autre. Le serveur abandonne une commande sans `ack` au bout de
8 s ; côté compagnon, une requête OBS est bornée à 5 s (cf. ci-dessous).

## Commandes disponibles

| Commande | Payload | Effet |
|----------|---------|-------|
| `devices.list` | `{}` | Catalogue des appareils LAN génériques connectés (nano-ordinateur, microcontrôleur Wi-Fi...) — cf. `devices-messages.md` |
| `devices.trigger` | `{ deviceId, elementId, action, payload?, data? }` | Relaie une commande à un appareil LAN connecté — cf. `devices-messages.md` |
| `devices.setLight` | `{ deviceId, elementId, state, holdMs? }` | État d'une lampe d'appareil LAN (élément `light`, protocole v2), avec maintien puis restauration si `holdMs > 0`. Renvoie `{ applied, restorable? }` — cf. `devices-messages.md` |
| `hue.color` | `{ lightIds[], color?, brightness?, kelvin?, on?, transitionMs?, durationMs?, mode?, holdMs? }` | État des lampes en direct sur le bridge Hue (LAN). `color` = `#RRGGBB` ; `on:false` = extinction ; sans couleur, `on:true`/`kelvin` règlent une lampe blanche ou à intensité seule. `mode:'simple'` = clignotement (`durationMs`, 100 ms à 60 s) puis restauration de l'état d'avant. `holdMs` (hors clignotement) = état maintenu ce temps puis restauré ; un état permanent annule le maintien en cours. Ids de lampe = UUID CLIP v2 (sinon refus), au plus `HUE_MAX_LIGHTS`. Renvoie `{ lights, color? \| on?, failed? }` (`failed` = ids des lampes en erreur, les autres sont appliquées). Credentials TOUJOURS lues en local (`.env`/config desktop) — aucune surcharge possible par le payload cloud. Les scènes Zigbee (`sceneId`) ne sont plus gérées. |
| `hue.discover` | `{}` | Liste TOUTES les lampes du bridge (credentials locales), chacune avec son `kind` (`color`/`tunable_white`/`dimmable`/`onoff`, déduit des capacités) et, pour un blanc réglable, `minKelvin`/`maxKelvin`. **Le résultat revient dans l'`ack`** (`{ lights[] }` — aucune IP). Sert à l'assistant Zigbee de l'IHM desktop (IPC `hue:discover`) ; Klixa lit désormais `hue.lights`. |
| `hue.lights` | `{}` | Uniquement les lampes **choisies dans l'assistant Philips Hue du compagnon** (`HUE_LIGHT_IDS`) : `{ selectionConfigured, lights[] }` (même forme de lampe que `hue.discover`). `selectionConfigured: false` = rien choisi encore, Klixa garde alors sa sélection précédente. Lève si le bridge est injoignable. |
| `hue.status` | `{}` | Statut d'appairage : `{ bridgeConfigured, paired, selectionConfigured }` (booléens, aucune IP/clé dans la réponse). |
| `hue.register` | `{ bridgeIp?, devicetype? }` | Crée une clé d'application (appuyer sur le bouton du bridge avant l'appel), persiste `bridgeIp`/`appKey` en config locale. **N'est plus déclenchée par le cloud** — Klixa ne connaît jamais l'IP du bridge, même transitoirement. L'appairage se fait exclusivement depuis l'UI desktop du compagnon (IPC → `registerHueBridge`, hors du protocole cloud) ; la commande reste dans le registre pour un déclenchement local via `local-server.js` (`POST /commands/hue.register`). |
| `obs.sync-overlay-token` | `{ overlayToken, overlayBase }` | Réécrit le token overlay (paramètre `wsToken`, ou `overlayToken`/`token` s'il est déjà présent) dans les sources navigateur OBS (toutes les entrées `browser_source`, y compris hors scène, ex. Aitum Vertical) dont l'URL est sur la **même origine** que `overlayBase` (schéma + hôte + port identiques) et, si `overlayBase` a un chemin, sous ce chemin (frontière de segment : `/overlays` ne couvre pas `/overlays-other`). Renvoie `{ updated, alreadyOk, sources }`. (OBS natif via obs-websocket — remplace ObsSyncOverlayToken.cs.) |
| `obs.get-scenes` | `{}` | Scènes du canevas programme, dans l'ordre de l'UI OBS (de haut en bas), et scène courante : `{ scenes: string[], currentScene }`. Page « Écran dynamique » de Klixa. |
| `obs.set-scene` | `{ sceneName }` | Bascule la scène programme (Régie). Le serveur a déjà validé la scène ; renvoie `{ sceneName }`. |
| `obs.get-sources` | `{}` | Noms des sources filtrables (entrées + scènes), triés : `{ sources: string[], items: [{ name, kind }] }` (`kind` = type d'entrée OBS ou `scene`). Picker de l'action « Filtre OBS » des automatisations, réglages de la Régie. |
| `obs.get-source-filters` | `{ sourceName }` | Filtres d'une source : `{ filters: [{ name, enabled, kind }] }`. |
| `obs.set-source-filter-enabled` | `{ sourceName, filterName, enabled? }` | Active (`enabled` absent ou `true`) ou désactive (`false`) un filtre ; renvoie `{ sourceName, filterName, enabled }`. |
| `obs.get-regie-state` | `{ overlayBase }` | Scène programme vue par la Régie : `{ currentScene, revision, items:[{ sourceName, parent, depth, enabled, visible, kind, filters:[{ name, enabled }] }], audio:[{ inputName, kind, global, muted, volumeDb }] }`. `items` dans l'ordre de l'interface d'OBS (dessus en premier), groupes dépliés sur un niveau (`parent` = groupe, `depth` 1), scènes imbriquées non dépliées ; `enabled` = état propre de l'élément, `visible` = tenant compte du groupe ; `kind` = `overlay` (source navigateur Klixa), `group`, `scene` ou type d'entrée OBS. `audio` = entrées globales (son du bureau, micros, `global: true`) puis, comme le mixeur d'OBS, entrées de la scène **actives à l'antenne** (`GetSourceActive` : une source masquée ou dans un groupe masqué n'y est pas) qui ont du son ; une source navigateur n'y est que si « Contrôler l'audio via OBS » est coché (`reroute_audio`), une capture de fenêtre ou de jeu que si « Capturer l'audio » l'est (`capture_audio`). « Masquer » dans le mixeur d'OBS n'est pas lisible par obs-websocket. Commandes Régie : OBS déconnecté → erreur de code `OBS_NOT_CONNECTED`. **L'URL des sources navigateur n'est jamais renvoyée.** |
| `obs.get-regie-status` | `{}` | Relevé léger : `{ currentScene, revision, health:{ active, durationMs, bitrateKbps, droppedFramesPct, congestion, cpuPct, fps } }`. `revision` change à chaque modification vue dans OBS (scène, élément, filtre, son, renommage, case « son géré par OBS » d'une source) et à la reconnexion : Klixa ne relit `obs.get-regie-state` que lorsqu'elle bouge. Débit calculé entre deux relevés (au moins 1 s d'écart). |
| `obs.set-scene-item-enabled` | `{ sceneName, sourceName, enabled }` | Affiche ou masque une source de la scène ou de l'un de ses groupes (tous les éléments qui la portent). Erreur si la source n'y est pas. Renvoie `{ sceneName, sourceName, enabled }`. |
| `obs.set-input-mute` | `{ inputName, muted }` | Coupe (`muted: true`) ou rétablit le son d'une entrée ; renvoie `{ inputName, muted }`. |
| `obs.set-input-volume` | `{ inputName, volumeDb }` | Volume d'une entrée en dB, borné à −100…+26 ; renvoie `{ inputName, volumeDb }`. |
| `obs.set-audio-meter` | `{ enabled }` | Demande (`enabled: true`) ou arrête la mesure du niveau des micros. Rien n'est mesuré sans cette demande, oubliée au redémarrage du compagnon : Klixa la renvoie à chaque connexion. La mesure ne tourne que pendant qu'OBS diffuse ; acceptée même si OBS est fermé. Renvoie `{ enabled }`. Aucun son n'est capté : le compagnon lit les niveaux qu'OBS calcule déjà (`InputVolumeMeters`, demandé à OBS seulement pendant la mesure). |
| `obs.get-scene-items` | `{ overlayBase }` | Éléments de la scène programme courante : `{ canvas:{width,height}, currentScene, items:[{ sourceName, sceneItemId, enabled, kind:'overlay'\|'browser'\|'other', overlay?, isGroup, sourceWidth, sourceHeight, transform:{ positionX, positionY, scaleX, scaleY, rotation, alignment, cropLeft/Right/Top/Bottom, width, height, boundsType } }] }`. Les **groupes et scènes imbriquées sont dépliés** (4 niveaux max, 200 éléments max) : chaque groupe/scène est suivi de ses enfants, dont la transformation est ramenée dans le repère du canevas (position et échelle composées ; rotation ou cadre englobant du parent hérités, pour que Klixa écarte un enfant qu'il ne saurait pas placer) et qui sont `enabled:false` si le parent est masqué. `kind:'overlay'` = source navigateur dont l'URL correspond à `overlayBase` (même règle que `obs.sync-overlay-token`), `overlay` = id déduit du premier segment de chemin (`alerts`…). **L'URL (donc le token overlay) n'est jamais renvoyée.** Sert au placement de la mascotte (Klixa `mascot-obs-layout`). |
| `obs.get-microphones` | `{}` | **Locale seulement** (refusée au cloud) : micros réglés dans OBS (8 au plus), pour le micro par défaut des sous-titres et la source dont la coupure les met en pause. `{ microphones: [{ inputName, deviceName, isDefault, muted }] }`. |
| `obs.send-caption` | `{ text }` | **Locale seulement** : sous-titre natif (CEA-608) incrusté par OBS dans le flux diffusé, celui du bouton « CC » des lecteurs Twitch et YouTube. `{ sent: true }` ; OBS refuse hors diffusion. |
| `streamerbot.action` | `{ actionId, args? }` | Exécute une action Streamer.bot par id (raccourcis modération, actions déclenchées par overlay). Les valeurs objet de `args` sont sérialisées en JSON. Renvoie `{ requestId }`, où `requestId` est **la réponse complète** de `@streamerbot/client` à `DoAction` (`{ event:{ source:'Request', type:'DoAction' }, id, status:'ok' }`), et non un simple identifiant. |
| `camskin.set-skin` | `{ skin, durationMs? }` | Applique un skin caméra (`skin` = id de `camskin.list-skins` ; `''`, `'none'` ou `null` = retirer). `durationMs` : 0/absent = permanent, sinon entier ≤ 3 600 000 (expiration → event `CamSkin.Expired`). Renvoie `{ skin, expiresAt }`. Erreurs `INVALID_SKIN` / `INVALID_DURATION`. |
| `camskin.status` | `{}` | `{ skin, expiresAt, overlays, trackers, port, url, trackerUrl, storeSkins? }` (URLs loopback de l'overlay OBS et de la page de suivi). `storeSkins` = `[{ id, version, state, usable }]` pour les skins du store (`state` : `ready`, `downloading` ou `failed` ; `usable` : une version, même ancienne, est affichable). |
| `camskin.list-skins` | `{}` | `{ skins: [{ id, label }] }` : livrés avec l'application, puis ceux du store déjà téléchargés. |
| `camskin.sync-skins` | `{ skins: [{ id, name, version, sha256, bytes, settings }] }` | Liste COMPLÈTE des skins du store installés dans l'espace (100 au plus) : un skin absent est effacé du PC, et retiré de la caméra s'il y est. Le compagnon télécharge `<origine de Klixa>/api/public/skins/<id>/<version>/model.glb`, n'accepte que la taille et l'empreinte annoncées, et répond tout de suite `{ skins }` (même forme que `storeSkins`). Un échec est retenté chaque minute. Présente seulement dans l'application de bureau. |
| `captions.status` | `{}` | État des sous-titres en direct : `{ phase, language, paused, nativeCaptions, error }` (`phase` = `idle`, `downloading`, `loading`, `listening`, `stopping` ou `error` ; `paused` = micro coupé dans OBS, rien n'est capté ; `nativeCaptions` = les sous-titres partent aussi à OBS, Klixa règle alors les lives YouTube programmés pour qu'ils les lisent). Présente seulement dans l'application de bureau. Aucune commande ne démarre l'écoute : ouvrir le micro se décide sur le PC du streamer. |

Commandes OBS : `OBS non connecté` tant que la liaison obs-websocket n'est pas établie.
Chaque requête vers OBS est bornée à 5 s et échoue aussitôt si OBS ferme la connexion
pendant la requête (« Connexion OBS perdue pendant … ») : une commande ne reste jamais en
suspens côté compagnon. Une commande qui en enchaîne plusieurs
(`obs.sync-overlay-token`) peut alors avoir réécrit une partie des sources ; la relancer
est sans effet sur celles déjà à jour.

> Remontent aussi via le message `event` : bridge Hue (`{ event:{ source:'Hue', type:'LightsChanged' }, data:{} }` — notification interne « la sélection de lampes a peut-être changé », émise ~1 s après le démarrage/la reconfiguration de l'intégration si une sélection est configurée ; Klixa relit alors `hue.lights`, rien de sensible n'y transite), OBS (`Obs.SceneChanged`/`StreamingStarted`/`StreamingStopped`/`SceneItemsChanged` — ce dernier sans contenu, anti-rafale 400 ms : Klixa relit `obs.get-scene-items`), niveau des micros (`Obs.AudioLevels`, `data: { levels: number[] }` : un nombre par seconde, de 0 = silence à 60 = 0 dB, le plus fort des micros ouverts — entrées `*_input_capture` non coupées ; un lot toutes les 10 s, le dernier à l'arrêt pouvant être plus court ; Klixa date le lot à sa réception, sa dernière seconde étant la plus récente), skins caméra (`CamSkin.Expired`, sans contenu, à l'expiration d'un skin temporaire) et Streamer.bot (`Pulsoid.HeartRatePulse` — forwardé brut pour le mode BPM local).

> Sous-titres en direct, via le message `event` : `Captions.Partial` et `Captions.Final`
> (`data: { segmentId, language, text }`) portent le texte reconnu au micro, et `Captions.State`
> (`data: { phase, language, paused, nativeCaptions, error }`) chaque changement d'état de l'écoute, dont la pause
> quand le streamer coupe son micro dans OBS (micro fermé, rien n'est capté). Un partiel remplace le
> précédent du même `segmentId`, le final le clôt ; jusqu'à trois partiels par seconde. **Seul le
> texte part : le son ne quitte jamais le PC.** Klixa relaie le texte vers l'overlay sans le
> garder, et seulement si le plan de l'espace inclut la fonctionnalité (`features.captions`, qui
> verrouille aussi la page « Sous-titres » du compagnon).
>
> **Si le streamer coche « Utiliser mes sous-titres pour mes clips »** (désactivé par défaut,
> annoncé par `clipsData` dans `Captions.State`), et seulement alors :
> - `Captions.Final` porte en plus `words` (`[[mot, débutMs, finMs], …]`, comptés depuis le début
>   de la phrase), `ageMs` (temps écoulé depuis le début de la phrase, indépendant de l'horloge du
>   PC) et `streamMs` (position du début de la phrase dans la diffusion d'OBS, donc dans la VOD ;
>   `null` hors diffusion) ;
> - `Captions.Levels` (`data: { levels }`) donne le niveau de la voix sur le micro des
>   sous-titres, un entier de 0 à 60 par seconde, par lots de dix (même échelle que
>   `Obs.AudioLevels`). Klixa garde alors texte et niveaux 60 jours avec le live.

## Heartbeat

Ping/pong WebSocket natif. À la coupure, le compagnon se reconnecte
(backoff exponentiel borné). Les commandes émises pendant une coupure ne sont
pas mises en file (déclenchement physique → on ne rejoue pas une fumée tardive).

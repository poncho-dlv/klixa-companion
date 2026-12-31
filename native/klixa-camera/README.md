# Klixa Camera

Périphérique vidéo virtuel « Klixa Camera » : un filtre DirectShow, vu par OBS (« Périphérique de
capture vidéo ») et les autres logiciels de capture comme une webcam. Le compagnon y pousse l'image
composée des skins caméra (caméra + silhouette effacée + skin). Voir `docs/camskin-3d.md`.

## Origine

Sources reprises de [softcam](https://github.com/tshino/softcam) (commit `3534925`), licence MIT :
`LICENSE-softcam`. Le dossier `src/baseclasses` vient des exemples DirectShow de Microsoft.

Modifications propres à Klixa :

- nom du périphérique « Klixa Camera », identifiant de classe et noms de la mémoire partagée
  distincts de ceux de softcam (les deux peuvent coexister sur une machine) ;
- sans émetteur, le périphérique s'ouvre quand même (image noire, 1920 x 1080) au lieu de se déclarer
  en erreur : OBS le garde dans sa liste ;
- `scSendFrameBGRX` : envoi d'une image sur 4 octets par pixel (B, G, R, inutilisé), lignes de haut
  en bas, réduite à 3 octets pendant la copie en mémoire partagée. C'est le format que le
  compositeur relit du GPU, ce qui évite une conversion en JavaScript.

## Fonctionnement

La même DLL sert des deux côtés :

- chargée par le compagnon (`desktop/camskin/camera-sink.cjs`), elle crée la mémoire partagée et y
  écrit chaque image ;
- chargée par le logiciel de capture, elle lit cette mémoire et livre l'image en BGR 24 bits, à la
  taille de l'image envoyée. Sans émetteur, le périphérique affiche une image d'attente.

Un seul émetteur à la fois sur la machine.

## Compiler

Visual Studio ou ses Build Tools, 2019 ou plus récents, avec le composant C++ :

```
powershell -ExecutionPolicy Bypass -File scripts/build-klixa-camera.ps1
```

Le script dépose `dist/klixa-camera.dll`, sans dépendance au composant Visual C++ de Microsoft. Le
dossier `dist` n'est pas versionné : la CI compile la DLL avant l'installeur, et electron-builder la
livre dans `resources/klixa-camera/`. L'enregistrement auprès de Windows est fait par l'application
(`desktop/camskin/camera-device.js`).

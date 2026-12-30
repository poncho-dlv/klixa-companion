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

Build Tools Visual Studio 2019 (ou plus récent avec le jeu d'outils v142), en 64 bits :

```
MSBuild.exe src\softcam\softcam_vs2019.vcxproj /p:Configuration=Release /p:Platform=x64
```

puis copier `src\softcam\x64\Release\softcam.dll` (ou le `softcam.dll` du dossier de sortie
indiqué par MSBuild) vers `dist\klixa-camera.dll`. Le dossier `dist` n'est pas versionné :
electron-builder y prend la DLL pour la livrer dans `resources/klixa-camera/`.

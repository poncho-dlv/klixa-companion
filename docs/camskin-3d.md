# Skins caméra 3D

Un skin 3D est un modèle **glTF binaire (`.glb`)** ancré sur le visage grâce à la matrice de
transformation faciale de MediaPipe, plus un petit **manifeste JSON**. Rendu par three.js
(`src/integrations/camskin/web/skin3d.js`), dans l'overlay OBS et dans l'aperçu du suivi.

## Ajouter un skin

1. Déposer `assets/camskin/skins/<id>/<modele>.glb` et `manifest.json`.
2. Déclarer le skin dans `web/skins.js` : `{ label, model: '/models/skins/<id>/manifest.json' }`.
3. Côté Klixa : ajouter l'id à `shared/js/cam-skins-catalog.js` et la clé `automations.camSkin_<id>`
   dans les deux fichiers i18n de l'admin.

## Skins du store

Les skins installés depuis le store de Klixa ne sont pas dans ce dépôt. Klixa envoie la liste de ceux de
l'espace (`camskin.sync-skins`, cf. `protocol/messages.md`) ; `skin-store.js` télécharge chaque modèle, vérifie
sa taille et son empreinte, et le garde dans `userData/camskin/store` : il reste utilisable hors ligne. Les pages
les reçoivent avec les skins livrés (champ `skins` du message `state`) et les lisent sous `/models/store/`.
Leur norme est dans le dépôt Klixa (`docs/skin-package-norme.md`).

## Essayer un fichier

Page « Skins caméra », bouton « Essayer un fichier » : un `.glb` seul (noms standards) ou un paquet `.klixa-skin.json`
du store (avec ses réglages) s'affiche dans l'aperçu (`skin-trial.js`). Il est lu en mémoire, servi sous `/models/trial/`
et relu à chaque nouvel export. Seule la fenêtre de suivi le reçoit (message `trial`) : ni l'overlay OBS ni Klixa ne le
connaissent, et il s'efface dès que l'image part vers « Klixa Camera » (`shownSkin`, `web/tracker.js`). L'essai ne
contrôle pas la norme (limites, licences) : c'est le rôle de `/skin-builder` sur le store.

## Repère du modèle

- Unités : **centimètres**. Origine : centre de la tête (repère « visage canonique » MediaPipe).
- `+Y` vers le haut, `+Z` vers l'avant du visage (à confirmer sur un vrai visage pour `X` : droite/gauche).
- Un visage fait environ 14 cm de large (X), 20 cm de haut (Y). Le front est vers `y ≈ +8`.
- Export Blender : glTF binaire, **+Y up** coché, appliquer les transformations (`Ctrl+A`).

## Manifeste

```json
{
  "model": "dragon.glb",
  "transform": { "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": 1 },
  "occluder": { "enabled": true, "position": [0, 0, -3], "radii": [7, 9.5, 8] },
  "jaw": { "node": "Jaw", "axis": [1, 0, 0], "maxAngleDeg": 22 },
  "morphGain": 1,
  "light": { "ambient": 0.1, "key": 1.7, "rim": 0.8, "env": 0.3 }
}
```

- `model` : chemin relatif, doit rester sous `/models/`.
- `occluder` : ellipsoïde invisible qui masque ce qui passe derrière la tête (oreilles, arrière
  des cornes). À ajuster pour que les accessoires collés au visage ne soient pas coupés.
- `jaw` (facultatif) : un nœud du modèle qui pivote selon `jawOpen`. Origine du nœud = charnière.
- `morphGain` : multiplicateur des morph targets.
- `light` (facultatif, valeurs ci-dessus par defaut) : `ambient` (lumiere uniforme), `key` (lumiere principale,
  de face en haut a droite), `rim` (lumiere de contour, de derriere : detache la silhouette), `env` (environnement :
  une piece neutre generee par three.js, qui donne les reflets des yeux, dents et cornes). Reglables dans le
  panneau de calibrage (« Lumiere : ... »). Le rendu passe par un tone mapping neutre (`NeutralToneMapping`).

## Animation

- **Morph targets** : tout morph target dont le nom est un blendshape MediaPipe (`jawOpen`,
  `eyeBlinkLeft`, `mouthSmileRight`, `cheekPuff`…, liste dans `web/skin-manifest.js`) est piloté
  automatiquement, sans configuration.
- **Os / nœud de mâchoire** : alternative simple si le modèle n'a pas de morph targets.

## Lissage de la tete

La pose de la tete est lissee avec une constante de temps qui depend de l'ecart entre la pose affichee et la
pose mesuree (`adaptivePoseTau` dans `web/skin-manifest.js`) : 0,09 s quand la tete est immobile (le bruit du
suivi ne fait plus trembler le skin), 0,018 s pendant un geste franc (pas de retard visible).

## Calibrage

Fenêtre de suivi (`tracker.html`), skin 3D actif : panneau « Calibrage 3D » (position, rotation,
échelle, cache de tête, bouton « Voir le cache de tête »). Les réglages sont mémorisés par
navigateur pour l'aperçu ; **« Copier le manifeste »** produit le JSON à coller dans
`manifest.json` pour que l'overlay OBS les utilise aussi.

## Sortie « caméra virtuelle » et effacement de la silhouette

Sortie par défaut (`CAMSKIN_CAMERA=false` revient à la Source navigateur, sans réglage dans l'interface).
La page « Skins caméra » du compagnon a l'aperçu en direct, le choix de la caméra et la photo du décor ;
`tracker.html` ouverte dans un navigateur garde les outils de mise au point. Au lieu d'envoyer des
nombres à l'overlay de la Source navigateur, la fenêtre de suivi compose elle-même l'image et la
pousse vers le périphérique « Klixa Camera » (`native/klixa-camera`), qu'OBS lit comme une webcam.

- **Une seule image** : la caméra est figée (`VideoFrame`) avant le suivi ; le suivi, la silhouette
  et la composition portent sur cette même image. Le skin ne peut plus être en retard sur la
  personne.
- **Effacement** (`silhouette.js`, `compositor.js`) : le modèle « selfie » de MediaPipe donne le
  masque de la personne, remplacée par le **décor vide**, une photo prise une fois depuis la page
  « Skins caméra » du compagnon (compte à rebours de 5 s pour sortir du champ). Elle est gardée dans
  `camskin/plate.jpg` du dossier de données et servie en `/plate.jpg` ; elle est ignorée si la caméra change de format d'image. Caméra et
  éclairage doivent rester fixes : sinon le décor ne colle plus et il faut le reprendre.
- **Cache de tête coupé** quand la personne est effacée (`setOutput({ occlusion: false })`) : il n'y
  a plus de tête réelle derrière laquelle cacher le modèle. Les modèles pensés comme un masque
  posé sur la personne peuvent alors montrer des vides (arrière de la tête, jointures du corps).
- **Définition** : celle de l'image de la caméra (1080p demandé, 720p si la caméra n'a pas mieux),
  largeur et hauteur multiples de 4. Le skin est rendu à cette définition même fenêtre cachée.
- **Pont** : `desktop/camskin/camera-preload.cjs` pose `window.klixaCamera` (`send`, `stop`) ; la
  fenêtre de suivi sort du bac à sable dans ce mode seulement, la page reste isolée. Quand un
  logiciel lit la caméra virtuelle, l'overlay ne reçoit plus les visages (le skin serait dessiné deux fois).
- **Diagnostic** : la ligne d'état de la fenêtre de suivi donne la durée du calcul de la silhouette
  et le nombre d'images envoyées par seconde.

- **Modes d'effacement** (`ERASE_MODES`) : `plate`, le décor figé, par défaut (la photo remplace toute
  l'image, jamais de morceau de la personne) ; `mask`, le décor en direct (seule la silhouette est
  remplacée) ; `off`.

### Bras, mains et torse

- **Attribution des mains** (`hand-assign.js`) : poignet du corps bien vu, puis veto anatomique (bras
  croisés), continuité, épaule la plus proche, côté annoncé. Une main ne sert qu'un bras.
- **Suivi qui décroche** (`hand-hold.js`) : la main garde sa position jusqu'à 2 s, puis le bras glisse
  vers le repos (`blendSkeleton`).
- **Main posée sur l'autre bras** (`limbClearance`) : une main que la caméra voit est ramenée devant le
  bras qu'elle recouvre, d'après `armRadius` du manifeste. Elle reste sur les mêmes pixels.
- **Points cachés** : le modèle du corps les invente ; sous 0,35 de visibilité ils ne comptent pas.
- **Tête hors champ** : le torse devient la racine (`shoulderDepth`) ; debout, sans épaules, il est
  retrouvé par différence avec le décor (`plate-silhouette.js`).
- **Main sur l'objectif** (`lens-cover.js`) : l'image entière diffère du décor, comme un buste debout. Le
  buste n'est déduit que si la tête est sortie par le haut de l'image ; sinon le modèle garde sa dernière
  place jusqu'au retour du visage, et la patte du même côté se colle à la caméra (`face.cover`,
  `coverLens` dans `avatar3d.js`). La main est reconnue à sa paume, qui grossit juste avant ; sans main
  approchée (lumière éteinte), aucun geste. Sans décor photographié, rien de tout cela n'agit.
- **Toute personne, tout modèle** : les distances de reconnaissance des mains sont rapportées à la
  largeur d'épaules (`bodyScale`) et ce qui est propre à un modèle reste dans son manifeste. Vérifier
  tout changement sur le dragon ET la grenouille.
- **Diagnostic** : case « Points » (tracés, vue de la caméra, « Enregistrer 10 s de suivi »).

**Épaules de l'avatar** (`clavicleLift`, `poseClavicles`) : passé 30° de levée du bras, la clavicule prend un tiers du
mouvement (rythme scapulo-huméral, arXiv 1612.07353), bornée à 28°. La cible de la main est calculée AVANT cette
levée : seuls l'épaule et le coude bougent, la main reste au même endroit. Écarté après mesure sur 38 captures CMU : une
règle apprise pour le coude caché (rien de mieux main visible devant la webcam) ; les captures CMU ne disent rien des
clavicules, leur squelette ne les mesure pas.

**Essai guidé sur webcam (2026-12-31, 9 gestes, deux modèles)**, défauts corrigés :

- **Mains sur la nuque** (`napeElbowUp`, `body-rig.js`) : la tête cache les poignets (visibilité 0) mais leur position est
  bonne ; gardés si le coude est monté et le poignet contre la tête. Avant, les bras s'ouvraient sur les côtés.
- **Bras croisés** (`crossedVisibility`) : poignets cachés par l'autre bras gardés si les DEUX ont passé le milieu du
  buste. Portée du veto de `hand-assign.js` portée à 1,3 (7 810 mains sûres relevées : 4 erreurs, contre 3 à 1,1).
- **Suivi bloqué** plus de 0,5 s (`stall`) : ce temps ne compte pas dans les délais de `lens-cover.js`.
- **De profil** : l'écart des épaules et des yeux fond à l'image, ce n'est pas un éloignement. La carrure est mesurée en
  3D (`shoulderDepth`, `shoulderSpan`), la distance garde sa dernière valeur fiable, et la taille d'une main est
  rapportée au plus grand écart des yeux des 3 dernières secondes. Avant : modèle rétréci, patte sur l'objectif à tort.
- **Debout, tête sortie** (`standing`, `lens-cover.js`) : épaules collées ou à plus de 10 % au-dessus de l'image =
  inventées ; la silhouette ou le dernier buste crédible les remplace. Avant, modèle minuscule ou disparu.
- **Sauts de main** (`paceWrist`, `paceTurn`, `avatar3d.js`) : une main qui apparaît ou disparaît du suivi fait le
  trajet, à 9 longueurs de bras par seconde au plus ; sous cette vitesse, aucun retard. À vérifier sur les os affichés,
  pas sur `armsOnImage` (qui donne la main visée).
- **Bras inventés** : debout, un bras au poignet non vu pend (`withoutGuessedArms`) ; un avant-bras deviné ne pointe
  jamais vers la caméra (`body-rig.js`). Avant, patte géante devant le ventre.
- **Ailes** (`wing-spring.js`) : ressort amorti qui suit la position du buste, jamais son accélération (bruit).

**Vidéos de 24 gestes, debout et assis (2026-12-31)** : rejouées sur les deux modèles, plus sept variantes simulées
(miroir, épaules larges ou étroites, bras longs ou courts, personne loin, suivi deux fois plus lent). Écart d'angle avec la
personne, médiane et 90e centile : bras 12,2 et 21,7° puis 9,4 et 18,2° ; avant-bras 8,8 et 20,4° puis 7,1 et 16,3°
(8,5 et 16,6° ; 6,4 et 15,0° après les règles « après le deuxième essai » ci-dessous).
Pas encore essayé avec une autre vraie personne.

- **Place de la main** (`wristTarget`, `avatar-rig.js`) : une main vue par la caméra vise sa propre place à l'image, sauf
  contre la tête (endroit équivalent de la tête du modèle). Rapportée aux épaules du modèle, plus basses, elle arrivait 8 à
  13 cm trop bas. Écart médian à l'écran, en largeurs d'épaules : 0,26 puis 0,05 (dragon) et 0,08 (grenouille). C'est CET
  écart qu'il faut suivre : l'angle des bras s'améliorait sans que la personne filmée ne voie de progrès. Il se paie de
  2° de plus sur l'angle des bras. Bras tendu ou main non vue : ancienne règle (`transpose`, `armLength`).
- **Oreilles** (`besideHead`) : la patte s'écarte des yeux si les doigts aussi restent sur le côté (pas pour boire).
- **Bras tendus** (`armStraightness`, `straighten`) : tendu chez la personne, tendu chez le modèle.
- **Mains jointes** (`joinHands`, `facingPalms`) : quand elles se touchent, leur écart compte plus que leur place sur le
  corps ; pour applaudir, les paumes se font face (vues par la tranche, elles étaient lues vers la caméra).
- **Bras mal vus** (`body-rig.js`) : un coude au-dessus de l'épaule est cru même à peine visible (`raisedElbowUp`) ;
  poignet hors de l'image, l'avant-bras garde la direction lue (`aimVisibility`) ; bras entièrement caché, il pend (`hidden`).
- **Buste** (`torsoTurn`) : la pente des épaules est ignorée de profil, le côté est conservé de dos. La carrure et la
  distance se corrigent vite dans le sens crédible, lentement dans l'autre (`SCALE_SHRINK`, `paceDepth`).
- **Haussement d'épaules** (`shoulder-shrug.js`) : le cou raccourcit ET les épaules montent, par rapport aux dernières secondes.
  L'un sans l'autre est une tête qui descend ou un corps qui se redresse ; une carrure qui change à l'image (la personne
  approche) fait reprendre les repères. Clavicule courte (grenouille) : l'épaule entière monte, tourner l'os ne se voit pas.
- **Fausses mains** (`isGhost`, `isDouble`, `hand-assign.js`) : inventées sur le col, la même vue deux fois, ou petit objet loin
  des deux poignets (vu en direct, tenu 6 s). Une main
  n'est maintenue que selon le temps où elle a été suivie, et pas si elle réapparaît ailleurs (`hand-hold.js`).
- **Épaules inventées visage visible** (`withSoundBody`, `lens-cover.js`) : le dernier corps crédible suit la tête, 1,5 s
  au plus ; les épaules sont crues de nouveau quand l'écart est presque complet (`settled`).

Après le deuxième essai en direct (gestes nommés par la personne filmée, corrigés au rejeu) :

- **Main sur l'oreille** (`onEar`) : le modèle des mains y lit une paume ouverte vers la caméra 97 % du temps. La patte est
  plaquée contre le côté de la tête, vue par la tranche.
- **Applaudir** (`facingPalms().contact`, `pressPalms`) : au claquement, les doigts se touchent mais les poignets sont encore lus
  à 0,9 longueur de main. Les paumes sont donc amenées au contact, à l'épaisseur des mains du modèle près (`palmDepth`).
- **Mains sur les hanches** (`akimbo`) : bras et avant-bras dans les directions de la personne, main sur le côté du buste. La
  rotation du coude n'est prise qu'à moitié par le bras (`UPPER_TWIST`), sinon l'épaule se refermait vers l'intérieur.
- **Bras croisés** (`crossedArms`, `crossArms`) : reconnus aux poignets qui se dépassent, ce qu'aucun autre geste filmé ne fait ;
  coudes avancés jusqu'au ventre, avant-bras superposés, main vue sur l'autre bras. L'écart à l'écran y augmente exprès.
- **Bouche** (`mouth-motion.js`) : en parole rapide la mâchoire restait ouverte aux trois quarts, bloquée au maximum 20 % du
  temps. Les variations rapides sont amplifiées autour de l'ouverture moyenne ; une bouche tenue ouverte ne change pas.
- **Mains devant les yeux** (`hidden-face.js`) : le modèle du visage en devine un, 1,25 à 1,6 fois trop gros, penché ou bouche
  ouverte, et tout le modèle grossissait. Repère : écart des yeux / écart des épaules, propre à la personne (5 % de variation
  sans main sur les 24 gestes). Tant qu'une main cache le visage et que ce rapport dépasse 1,25, ou que le visage est perdu,
  la tête garde sa dernière pose sûre et suit les épaules.
- **Main restée du geste précédent** (`leftover`, `lens-cover.js`) : après un objectif bouché, une main encore géante est un reste
  du suivi. Elle doit redescendre avant de pouvoir le reboucher (la patte réapparaissait quand on se tournait).
- **Mains sur les oreilles, suite** (`onEar`, `led`) : une fois posées, des doigts penchés vers la tête ne les en décollent plus,
  et de l'oreille à la nuque la patte passe par le côté de la tête, jamais devant les yeux.
- **Haussement, retard** : deux lissages s'ajoutaient. Hauteur des épaules et des oreilles à 6 Hz fixes (`brisk`,
  `createBodyFilter` : 0 à 10 ms au lieu de 30 à 50) et `SHRUG_TAU` 0,04 s au lieu de 0,12 s sur la clavicule.
- **Haussements enchaînés** (`QUICK_*`, `shoulder-shrug.js`) : à deux ou trois par seconde le modèle de pose n'en rend plus que
  0,02 largeur d'épaules. Leur variation brève est amplifiée, seulement si le cou raccourcit et que les épaules montent ensemble.
- **Yeux ou oreilles** (`onEyes`, `watchEars`) : une main nettement en dedans du bord de la tête annule la pose « oreille » de
  l'autre. La tolérance de passage vers la nuque ne vaut qu'après 0,5 s posé sur l'oreille.
- **Doigts écartés** (`fingerSplay`) : le suivi des doigts est juste, le modèle ne savait que les plier. Écartement pris depuis le
  majeur, ce qui annule l'axe de la main ; patte à trois doigts : le dernier suit l'annulaire et l'auriculaire.
- **Se tourner n'est pas se lever** (`leftByTop`, `lens-cover.js`) : un visage qui saute vers le haut n'est cru que si les
  épaules montent aussi ; le modèle partait au-dessus de l'image pendant 2 s. Vérifié par un test, pas encore en direct.

Écartés sur mesure : os de torsion d'avant-bras (moitié de la torsion par articulation, au plus 55° dans 90 % des
images, soit environ 11 % de finesse perdue), dos qui se penche (la tête, plus près, cache le buste). Le foulard n'a pas
d'os : inertie impossible sans refaire le modèle.

### Installation et OBS

- **Périphérique** : `desktop/camskin/camera-device.js` l'enregistre au démarrage pour l'utilisateur
  courant (HKCU, sans administrateur), à partir d'une copie de la DLL dans
  `%LOCALAPPDATA%\klixa-camera` (OBS tient la sienne ouverte, ce qui bloquerait les mises à jour).
  Décocher la sortie le retire ; `build/installer.nsh` fait de même à la désinstallation. Un OBS lancé
  en administrateur ne voit pas le périphérique.
- **Source affichée pendant le skin** : la fenêtre de suivi annonce au serveur local que des images
  avec le skin partent (`{ type: 'camera', active }`), et `obs.set-klixa-camera-visible` (portée locale,
  `src/integrations/obs-klixa-camera.js`) affiche ou masque les sources « Klixa Camera » de toutes les
  scènes et de tous les groupes. Avant d'afficher, elle réapplique leurs réglages : OBS n'ouvre un
  périphérique qu'une fois, au format du moment. À la fin du skin, les images continuent une seconde,
  le temps du masquage. Les canevas séparés (Aitum Vertical) ne sont pas parcourus.
- **DLL** : `scripts/build-klixa-camera.ps1`, lancé aussi par la CI avant l'installeur.

Essayé avec une vraie webcam (1080p) et lu par OBS, sur une seule personne.

## Budget de performance (Source navigateur OBS)

~10 à 30 k triangles, textures ≤ 1024 px, un seul matériau si possible. Le skin est rendu à la taille réellement
affichée de la page (source OBS en 1080p : rendu en 1080p, même si la caméra de suivi est en 720p), bornée à
3× l'image de la caméra et 3840 px de large.

## Générer un modèle avec Blender (sans modéliser à la main)

`scripts/blender/make_frog.py` et `make_dragon.py` construisent les skins par code, tête et corps
compris, et remplacent le `.glb` de l'application (`--sortie <dossier>` pour un essai) ; les outils communs de la tête
(primitives, yeux, clés de forme) sont dans `scripts/blender/camskin_lib.py`.

```
"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe" -b -P scripts/blender/make_dragon.py -- --render <dossier>
```

`--render` produit des aperçus PNG : modèle entier, puis cou de près, tête levée, baissée, tournée, penchée et gueule
ouverte. Conventions à respecter pour qu'un skin soit animé
sans code : nœud `Jaw` (mâchoire), nœuds `EyeLeft`/`EyeRight` (globes, +X = œil « Left »), shape
keys nommées comme les blendshapes MediaPipe (`eyeBlinkLeft/Right`, `cheekPuff`, `noseSneer*`,
`mouthUpperUp*`) et `nostrilBreath`. Pièges : Blender crée les shape keys à la valeur **1.0** (le
repos doit être à 0 : `add_shape_key` s'en charge), ne jamais éditer la clé `Basis`, et l'export
n'est pas identique au bit près d'une exécution à l'autre.

### Tête en maillage continu (dragon)

Le dragon n'est plus un assemblage de volumes : `camskin_lib.build_lofted_head` dessine la tête **coupe par
coupe**, de la nuque au bout du museau (table `RINGS` de `dragon_head.py` : largeur du crâne, hauteur, ligne de
bouche, hauteur de la mâchoire), relie les coupes en un seul maillage fermé puis le lisse par subdivision.

- **Gueule** : en avant de la commissure, la ligne de bouche est une fente dont les deux lèvres sont reliées à
  l'intérieur (palais, plancher, gorge). Dents et langue sont des pièces rigides attachées à un os.
- **Mâchoire sur os** : armature à deux os (`Head`, `Jaw`, `lib.make_rig`). Les poids sont posés à la
  construction : la peau des joues et des commissures s'étire à l'ouverture. Le moteur fait tourner le nœud
  `Jaw` comme avant (`jaw.axis` `[1, 0, 0]`, rotation positive = ouverture), sans changement de code.
- **Reliefs** : `lib.sculpt` déplace les sommets le long de leur normale (arcades, orbites, pommettes, arêtes).
- **Clés de forme** : `lib.add_weighted_key` reçoit les étiquettes du sommet (`jaw`, `inner`) pour distinguer
  lèvre supérieure, lèvre inférieure et intérieur de la gueule, qui se touchent bouche fermée. Les sommets non
  déplacés restent strictement au repos (export creux). Clés du dragon : `mouthSmile*`, `mouthFrown*`,
  `mouthStretch*`, `mouthUpperUp*`, `mouthLowerDown*`, `mouthPucker`, `mouthFunnel`, `mouthLeft/Right`,
  `jawLeft/Right/Forward`, `noseSneer*`, `browDown*`, `browInnerUp`, `browOuterUp*`, `eyeSquint*`,
  `cheekSquint*`, `cheekPuff`, `nostrilBreath` (les clignements restent sur les paupières).

Méthode précédente, par fusion de volumes :

Des volumes qui se croisent (crâne + museau, arcades, pommettes) laissent des arêtes vives à leur intersection : `camskin_lib.merge_blend` les fusionne en un seul maillage (union par remaillage voxel) puis les adoucit (lissage de Taubin) en gardant net le bord de la bouche, qui doit coller à la mâchoire. Les clés de forme sont ajoutées après la fusion. Attention : chaque shape key duplique les sommets, un voxel trop fin (0,3 cm) fait passer le `.glb` à plus de 5 Mo.

Les hauteurs du visage sont alignées sur le modèle canonique MediaPipe (pointe du nez y≈-3,4 cm,
bouche y≈-6,2 cm) et la tête est assez grande pour couvrir cheveux, casque et cou.

## Champs avancés du manifeste

- `jaw.gain` / `jaw.lipGain` / `jaw.curve` : ouverture de la mâchoire. Le plus grand de `jawOpen x gain`
  et de l'écart réel des lèvres `x lipGain` l'emporte ; `curve` < 1 amplifie les faibles ouvertures.
- `eyes` : `{ left, right, maxYawDeg, maxPitchDeg, gain }` — nœuds de globes pilotés par `eyeLook*`.
- `breath` : `{ morph, periodSec, amount }` — morph target animé par le temps (narines).
- `texture` : `{ materials[], scale, blotch, bump, scales, warts }` — peau procédurale (taches, grain, verrues, et
  écailles cellulaires avec `scales` > 0) injectée dans les matériaux nommés, sans UV ni image.
- `stabilize.noseHold` : MediaPipe calcule la pose avec des points du nez, un froncement fait glisser
  toute la tête ; la pose reste proche de la dernière pose saine pendant `noseSneer*`.
- `morphGains` : gain par blendshape (ex. `eyeBlinkLeft: 1.6`, car `eyeBlink` dépasse rarement 0,8).

Joues (`Joues`, dragon) : voile de chair skinne entre les deux machoires, du coin de la gueule vers l'avant
(`CHEEK_FRONT` dans `dragon_head.py`). Replie derriere les levres gueule fermee, il ferme les cotes du fond de
la gueule quand elle s'ouvre : sans lui, de trois-quarts, on voit le corps a travers les deux rangees de dents.
Le `Gosier` (meme script) est un voile noir tendu du palais au plancher : il cache le cou, qui traverse le plancher
de la gueule quand la machoire descend ou que la tete se leve.

## Avatar complet (dragon, grenouille)

Section `avatar` du manifeste : un humanoide entier, avec son squelette, qui **garde ses proportions** quelle que soit la
personne. Remplace `body` (ignore si les deux sont presents). C'est la forme a preferer pour tout nouveau modele.

- Le squelette est reconnu par ses noms d'os (Mixamo, Unreal, VRM, VRoid : `mapBones` dans `avatar-rig.js`) ; `avatar.bones`
  corrige les noms qui ne le sont pas. Os facultatifs : doigts, clavicules, `WingL` / `WingR` (battement `avatar.wings`).
- Un seul fichier : `model` contient le corps ET la tete avec ses expressions, sa machoire et ses yeux.
- `avatar.head` (facultatif) : mesures de la tete donnees a la main, quand celles que le moteur prend sur le maillage ne
  conviennent pas (cornes, long museau). `scale` = unites du modele par cm de tete, `at` = centre du visage depuis l'os de la
  tete, `snoutCm` = avancee du museau, `radiusCm` = demi-largeur de la tete, la ou se posent les mains, `heightCm` = sa
  demi-hauteur (defaut : `radiusCm`).
- Le visage au repos est appris pour chaque personne puis retire (`web/expression-rest.js`) : MediaPipe lit souvent des
  sourcils fronces a 30-55 % sur un visage neutre.
- `fit` : taille du modele par rapport a la personne ; `offset` : decalage (cm) ; `armRadius` : rayon du bras / carrure. `fistBend` : repli des doigts poing ferme (1 ; moins pour de gros doigts, sinon ils traversent la paume).

Gestes (`avatar3d.js`, calculs purs testes dans `avatar-rig.js`) : le milieu de la main vise l'endroit equivalent DU MODELE
(sa tete, son buste, ou la distance a son epaule), puis le bras suit par cinematique inverse. Une main avancee vers la
camera pour passer devant un museau ou un ventre est reduite d'autant, sinon elle devient geante a l'image. Tout reglage
se fait dans le manifeste ou de facon generale : controler un changement sur le dragon ET un mannequin humain.

Corps du dragon : `dragon_body.py`, un champ de distance (muscles en volumes fondus) converti en maillage par OpenVDB
(fourni avec Blender) ; les poids des os viennent des memes volumes. L'alpha des couleurs par sommet porte la part
d'ecailles de la peau procedurale (ventre et paumes plus lisses), ce n'est pas une transparence.

Corps de la grenouille : `frog_body.py`, sur les outils communs `avatar_lib.py` (a utiliser pour un nouveau corps) ; ses
vetements sont des coques decalees du meme champ de distance.

### Une seule peau, un seul fichier (`skin_lib.py`)

`make_<skin>.py` construit la tete (`<skin>_head.py`) puis le corps (`<skin>_body.py`) dans la meme scene, et `skin_lib` les
reunit avant l'export :

- **un squelette** : l'os `Jaw` passe sous l'os `Head` du corps, cornes, dents et yeux s'y accrochent ;
- **une peau** (`weld`) : la tete et le cou se croisent ; la peau enfermee dans l'autre piece est retiree, un raccord est
  tendu entre les deux bords, puis la forme, les couleurs, les poids des os et les expressions y sont fondus. L'interieur de la
  gueule (groupe `inner`) n'est pas touche ;
- la meme matiere `peau` sert a la tete et au corps : le motif procedural est continu.

Conditions : le cou du corps doit entrer dans la tete, et le croisement former UN tour complet (sinon l'erreur « raccord :
deux bords attendus » le dit). Nouveau skin : ecrire `<skin>_head.py` et `<skin>_body.py`, puis copier `make_frog.py`.

## Corps (torse, cou, bras)

Un skin peut avoir un corps : le moteur suit alors aussi le corps de la personne (MediaPipe
**Pose Landmarker**, `assets/camskin/pose_landmarker_heavy.task` (GPU ; repli CPU sur `pose_landmarker_full.task`), lance en plus du visage, une image
sur deux, seulement si le skin l'a demande : `body: true` dans `skins.js`, case « Corps » de la
fenetre de suivi). Les points utiles (nez, oreilles, epaules, coudes, poignets, mains, hanches ;
`BODY_LANDMARKS`) voyagent dans la trame `face.body`, valides cote serveur par `sanitizeBody`.

Deux formes de corps sont acceptees, dans un second `.glb` declare par la section `body` du manifeste :

- **Corps skinne** (plus aucun skin fourni depuis que le dragon est un avatar) : maillage continu attache a des os SANS parent, nommes
  `Torso`, `Neck`, `UpperArmL/R`, `ForearmL/R`, `HandL/R` et, facultatifs, `WingL/R` (`L` = gauche de la personne,
  +X du modele). Le moteur place chaque os exactement comme une piece rigide (origine sur l'articulation, +Y vers
  la suivante, echelle propre) : le repere de repos de l'os doit donc etre celui que le moteur calcule pour la
  pose de repos (bras le long du corps, cf. en-tete du script et `lib.make_flat_rig`). La peau se plie au coude
  et au poignet, il n'y a plus de noeuds `Shoulder` / `Elbow` / `Wrist`. Os d'appoint facultatifs `ShoulderL/R` et
  `ElbowL/R` : poses sur l'articulation, echelle uniforme, orientes a mi-chemin des deux segments qu'elle relie
  (torse et bras, bras et avant-bras) ; ils portent la peau de l'articulation, qui garde son volume quand le
  bras se plie. Doigts facultatifs : `Thumb{A,B}L/R` et `Finger{1,2,3}{A,B}L/R`, ENFANTS de la main (A = base,
  B = bout, `Finger1` cote pouce), +Y le long du doigt et +Z cote paume ; le moteur ne regle que leur rotation
  autour de X, d'apres le repli de chaque doigt de la main suivie (`fingerCurls` dans `body-rig.js` : pouce,
  index, majeur, moyenne annulaire/auriculaire). Sans main suivie, les doigts reviennent a une pose detendue.
  Le haut du cou s'arrete au bout de l'os `Neck` et `neckAnchor` est place a l'arriere du crane, derriere la
  charniere de la machoire : plus en avant, le cou ressort dans la gueule ouverte. Les deux mains sont modelees (pouce en
  +X pour la droite, -X pour la gauche), dans des maillages `HandMeshL` / `HandMeshR` que le moteur passe au
  premier plan devant la tete. Une partie non vue (mains seules, bras partiel) est repliee sur la derniere
  articulation visible (os a l'echelle 0).
- **Pieces rigides** (plus aucun skin livre) : un noeud glTF par piece, sans armature, decrit ci-dessous.

```json
"body": {
  "model": "mon-corps.glb",
  "thickness": 1.1, "depthGain": 0.6, "restShoulder": 40,
  "neckAnchor": [0, -13, -3], "neckBase": 0.12,
  "lengths": { "torso": 45, "neck": 14, "upperArm": 28, "forearm": 26, "hand": 10 }
}
```

Noeuds attendus (nommes) et repere de chacun, origine sur l'articulation de depart, `+Y` vers la
suivante (le moteur oriente, etire et place chaque piece, cf. `body-rig.js` et `skin3d.js`) :
`Torso` (mi-epaules -> mi-hanches, `+Z` = ventre), `Neck` (base du cou -> sous la tete, `+Z` = gorge),
`UpperArm`, `Forearm`, `Hand` (`+X` = exterieur du bras, duplique gauche/droite), `Shoulder`, `Elbow`,
`Wrist` (articulations, echelle uniforme, masquent les raccords). Memes noms de materiaux que la tete :
la peau procedurale du manifeste s'applique aussi au corps.

- `lengths` / `restShoulder` : dimensions du modele AU REPOS (cm) ; chaque piece est etiree selon
  l'ecart reel des points suivis, l'epaisseur suit la largeur d'epaules mesuree (x `thickness`).
- `depthGain` : part de la profondeur monde de la pose (m -> cm) ajoutee a la profondeur de la tete
  (0 = tout dans le plan de la tete ; negatif = sens inverse si le buste se tourne a l'envers).
  L'alignement dans l'image ne depend jamais de la profondeur, seulement l'echelle et l'orientation.
- `neckAnchor` : point du repere de la tete ou le cou vient se raccorder ; `neckBase` : hauteur de
  la base du cou au-dessus des epaules (fraction de leur largeur).
- `torsoRecess` (cm, defaut 0, corps skinne dont le maillage du torse s'appelle `TorsoMesh`) : le torse est
  dessine au meme endroit mais recule d'autant dans la profondeur de rendu. Un torse de skin est plus bombe
  qu'un vrai buste : tete baissee, la gueule ouverte s'y enfoncerait et le ventre apparaitrait dans la bouche.
  Trop fort : le torse passe derriere les ailes ou les epines du dos.
- `armThickness`, `torsoWidth`, `shoulderSpread` : proportions du buste et des bras par rapport a ce que
  mesure la pose (defauts neutres : 1, 1, 1,15). Les epaules suivies sont au centre des articulations,
  a l'interieur de la silhouette : `shoulderSpread` les ramene vers le bord du buste, `torsoWidth` elargit
  le torse sans changer sa profondeur.

### Patron de patte (`body.hand`, `body.armRadius`, `body.front`)

Tout ce qui relie les points suivis de la main au maillage `Hand` est dans le manifeste, pour qu'un nouveau
modele se regle sans toucher au code. Les defauts sont ceux de l'ancien dragon ; **a ajuster pour chaque nouvelle patte** :

| Champ | Defaut | Role | Quand l'ajuster |
|---|---|---|---|
| `hand.palmReach` | 1,35 | longueur de la patte = longueur mesuree poignet -> base du majeur x ce facteur | la patte est trop courte / depasse au-dela des doigts reels |
| `hand.knuckleReach` | 1,85 | idem quand seuls les points du corps sont connus (poignet -> articulations des doigts) | idem, sans suivi des mains |
| `hand.reach` | 1,45 | idem sans aucune mesure de la main (x longueur de repos `lengths.hand`) | rarement |
| `hand.min` / `hand.max` | 0,7 / 2,6 | bornes de la longueur, x `lengths.hand` | patte geante ou minuscule sur une mauvaise detection |
| `hand.palmCm` | 9,5 | longueur reelle d'une paume (cm) : place une main seule en profondeur | main seule trop pres / trop loin |
| `hand.bracelet` | 0,8 | taille du noeud `Wrist` par rapport au bras | le bracelet ecrase la main |
| `hand.palmSide` | 1 | `-1` si la paume du maillage est du cote -Z | le dos de la patte apparait a la place de la paume |
| `armRadius` | 6 | rayon d'un bras au repos (cm) : marge devant le torse | un bras passe dans le ventre, ou s'en ecarte trop |
| `front.onCm` / `front.offCm` | 10 / 16 | une patte reste devant la tete jusqu'a `onCm` derriere son plan, et y reste jusqu'a `offCm` ; au-dela la tete la cache | la tete du skin est volumineuse |

Convention du maillage `Hand` (a respecter pour que ces reglages restent valables) : origine au poignet, doigts
vers `+Y`, pouce vers `+X`, paume vers `+Z`, modele sur une **main droite** (la main gauche est retournee par
le moteur). Le bout des doigts doit tomber vers `lengths.hand` x ~1,45 ; la base du majeur vers `lengths.hand` x ~0,7.
Pour regler : activer « Points » dans la fenetre de suivi (squelette de la main en jaune, pouce en orange),
mettre une main devant la camera paume visible, puis ajuster `palmReach`, `bracelet` et `palmSide` jusqu'a
ce que la patte recouvre la main ; « Copier le manifeste » exporte les valeurs.

- Membres hors champ ou peu visibles : le bras pend le long du corps ; hanches non
  visibles : torse estime vers le bas. Epaules non visibles : pas de corps du tout.
- Le panneau de calibrage a les reglages « Corps » (epaisseur, profondeur,
  accroche du cou) ; « Copier le manifeste » les inclut.

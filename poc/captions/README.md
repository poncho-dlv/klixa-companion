# POC des sous-titres en direct (lot 0)

Banc d'essai de la reconnaissance et de la traduction locales. Paquet à part, non livré. Le plan complet est dans `docs/sous-titres-plan.md` du dépôt Klixa (branche `poc/sous-titres`).

La reconnaissance vit maintenant dans le compagnon lui-même (`src/captions/`), avec une page d'essai « Sous-titres ». Ce dossier garde le banc de mesure sur fichier et la traduction, qui n'est pas encore branchée dans le compagnon.

## Essayer au micro, en live

Dans le compagnon (`npm run desktop` à la racine, ou une version installée de cette branche), page « Sous-titres » :

1. Choisir le micro. « Automatique » prend le premier micro réglé dans OBS s'il est branché sur ce PC, sinon le micro par défaut du système.
2. Cliquer sur Démarrer. Au premier démarrage, le modèle est téléchargé (environ 670 Mo) dans le dossier de données du compagnon.
3. Parler normalement pendant le live, puis cliquer sur Arrêter.

Chaque séance écrit un journal dans le dossier ouvert par « Dossier des séances » : une ligne par phrase (retard, durée du calcul, et le texte si l'option est cochée), la charge du moteur toutes les dix secondes, et un résumé à l'arrêt. Regarder aussi les images par seconde du jeu et les images perdues d'OBS, avec et sans les sous-titres.

À juger à la relecture : les noms propres, les mots de jeu, les phrases coupées trop tôt ou trop tard.

## Banc sur fichier

```bash
npm install             # à la racine du dépôt, puis dans poc/captions
cd poc/captions
npm run models          # télécharge les modèles dans models/ (environ 3 Go avec les quatre briques)
npm run bench -- --all  # mesure sur les quatre voix d'essai livrées avec le modèle
```

Options du banc : `--lang fr --to en,es fichier.wav`, `--model parakeet|canary|whisper-small|whisper-turbo`, `--threads 2`, `--partial 400`, `--max 6`, `--repeat 6`, `--fast`, `--quiet`. Les tests tournent avec ceux du compagnon (`npm test` à la racine).

## Briques

| Rôle | Brique | Fichier |
| --- | --- | --- |
| Détection de voix | Silero VAD, par sherpa-onnx | `src/captions/recognizer-sherpa.js` |
| Reconnaissance | Parakeet TDT v3 int8, par sherpa-onnx, sur le processeur | `src/captions/recognizer-sherpa.js` |
| Découpage et partiels | maison, sans dépendance | `src/captions/speech-segmenter.js` |
| Traduction | Bergamot en WASM, modèles de Mozilla | `lib/translator-bergamot.js` |
| Assemblage et contrat | `Captions.Partial`, `Captions.Final` | `lib/pipeline.js`, `src/captions/contracts.js` |

Une brique se remplace en respectant son contrat (`src/captions/contracts.js`). Parakeet ne décode pas au fil de l'eau : le segment en cours est re-décodé en entier à chaque partiel.

## Résultats du 2026-12-29

Machine : Intel Core i7-14700KF, 28 cœurs logiques, au repos, sans jeu ni OBS.

### Ce qui marche

- Les quatre langues sont reconnues sur les voix d'essai, et les douze sens de traduction sortent, pivot par l'anglais compris.
- La chaîne complète tourne dans Electron 42 : capture en 16 kHz, moteur dans un processus à part (`utilityProcess`), addon natif de sherpa-onnx et moteur WASM chargés sans recompilation.
- Chargement des modèles : 1,5 à 2 s.

### Mesures

Voix française de 5 s, lue six fois, traduite vers trois langues.

| Cœurs donnés au modèle | Partiels | Retard médian | Retard, 9 fois sur 10 | Processeur |
| --- | --- | --- | --- | --- |
| 1 | toutes les 400 ms | 1,4 s | 2,8 s | 70 % d'un cœur |
| 2 | toutes les 400 ms | 1,3 s | 1,7 s | 290 % d'un cœur |
| 4 | toutes les 400 ms | 0,8 s | 1,1 s | 690 % d'un cœur |
| 2 | toutes les 200 ms | 1,1 s | 1,2 s | 335 % d'un cœur |
| 2 | aucun | 0,85 s | 0,9 s | 39 % d'un cœur |

Le retard est compté de la dernière syllabe au texte définitif. Il contient les 500 ms de silence que le détecteur attend pour fermer une phrase, mais pas la capture (100 ms de plus dans la fenêtre d'essai).

- Calcul du texte définitif : 0,07 à 0,12 s par seconde de parole.
- Traduction, modèles chargés : 80 à 100 ms par langue en médiane, 350 ms pour une langue qui passe par le pivot.

Mémoire du moteur :

| Langues traduites | Mémoire |
| --- | --- |
| aucune | 800 Mo |
| une | 1 160 Mo |
| deux | 1 420 Mo |
| trois | 1 700 Mo |

### Ce que ça apprend pour le lot 1

- **Les partiels coûtent l'essentiel de la charge.** Sans eux, 39 % d'un cœur ; avec, sept fois plus. Ils retardent aussi le texte définitif, qui attend la fin du partiel en cours. Le lot 1 doit revoir leur stratégie : les espacer, ne re-décoder que la fin du segment, ou les couper sur une machine faible.
- **Deux cœurs consomment bien plus que le double d'un seul** pour un retard médian proche. Le nombre de cœurs est le réglage que le test de vitesse du lot 1 doit choisir.
- **La mémoire est lourde** : 800 Mo pour la reconnaissance, puis 260 à 360 Mo par langue traduite.
- **Le moteur de traduction ne tient que quatre modèles** ; le cinquième échoue faute de mémoire dans le moteur WASM. Quatre modèles, c'est exactement une langue parlée et trois affichées : une cinquième langue dans Klixa demandera un second moteur ou de décharger des modèles.
- **Le paquet npm de Bergamot (0.4.9) ne démarre plus sous Node récent.** `lib/bergamot-worker.cjs` le contourne ; le lot 1 doit écrire sa propre enveloppe autour du binaire WASM.
- Une faute de reconnaissance sur la voix espagnole (« qué puedes hacer quién por tu país »), reprise telle quelle par les traductions.

### Essai sur un vrai live, Parakeet contre Canary

Dix premières minutes d'un live de Poncho en français (piste « VOD » de l'enregistrement OBS : voix et son du jeu mélangés, pas de micro seul), rejouées à vitesse réelle, 2 cœurs, partiels toutes les 400 ms, français vers français avec l'anglais en plus. Machine au repos.

```bash
npm run bench -- --model parakeet --lang fr --to fr,en extrait.wav
npm run bench -- --model canary --lang fr --to fr,en extrait.wav
```

| | Parakeet TDT v3 | Canary 180m flash |
| --- | --- | --- |
| Phrases | 135 | 136 |
| Retard médian | 0,7 s | 0,8 s |
| Retard, 9 fois sur 10 sous | 1,2 s | 1,4 s |
| Retard le plus long | 2,2 s | 3,2 s |
| Processeur | 181 % d'un cœur | 153 % d'un cœur |
| Phrases sorties en anglais | au moins 5 | 0 |
| Phrases réduites à une hésitation | 11 | 6 |

- **Parakeet transcrit mieux le français, mais bascule parfois en anglais** : il devine la langue lui-même et on ne peut pas la lui imposer. Exemple : « It will quickly, I think, be a hype pendant ».
- **Canary reste toujours en français, mais se trompe plus souvent sur les mots** : « PCGE » pour « PC de jeu », « crache » pour « crash », « Flamme » pour « flemme », et quelques phrases inventées sur du bruit (« Merci. », « C'est lui. »). Il garde aussi les « euh ».
- sherpa-onnx signale sur près d'un décodage Canary sur deux que le premier mot proposé était « fin de texte » et qu'il a pris le suivant : à surveiller.
- Aucune des deux briques ne suffit seule pour la cible numéro un, la langue parlée affichée telle quelle.

### Whisper sur le même extrait

`--model whisper-small` et `--model whisper-turbo` (large-v3-turbo), par sherpa-onnx, langue imposée.

| | Parakeet | Whisper small | Whisper turbo |
| --- | --- | --- | --- |
| Retard médian | 0,7 s | 2,4 s | 4,1 s |
| Retard, 9 fois sur 10 sous | 1,2 s | 5,6 s | 7,0 s |
| Calcul pour 1 s de parole | 0,10 s | 0,54 s | 0,86 s |
| Mémoire, une langue traduite | 1,4 Go | 1,3 Go | 2,1 Go |
| Phrases sorties en anglais | au moins 5 | 0 | 0 |
| Phrases qui s'arrêtent sans ponctuation | 9 sur 135 | 83 sur 136 | 76 sur 136 |

Les deux Whisper tournaient en même temps, ce qui a pu allonger un peu leurs retards.

- **Quand la phrase est entière, Whisper turbo est le plus juste des quatre** : il retire les hésitations, écrit « GTA 6 », « 17h32 », « Igor Pacheo ».
- **Mais plus d'une phrase sur deux est coupée en plein mot** (« On sauveg », « cette fois je sau »). Le silence de fin (`--tail`) n'y change rien. Cause probable, non vérifiée dans le code de sherpa-onnx : une limite du nombre de mots produits par seconde de son, trop basse pour du français parlé vite.
- **Trop lent sur le processeur** pour des sous-titres : trois à six fois le retard de Parakeet.
- Whisper par sherpa-onnx est donc écarté en l'état. Un essai sérieux de Whisper demanderait un autre runtime (whisper.cpp) et sans doute la carte graphique, que le jeu et OBS occupent déjà.

### Pourquoi Parakeet bascule en anglais, et le remède

Cause trouvée sur le même extrait : la durée du son donné d'un coup au modèle, pas ce qui est dit.

| Durée donnée au modèle | Sons contenant de l'anglais |
| --- | --- |
| 3 s | 0 % |
| 5 s | 2 % |
| 7 s | 8 % |
| 10 s | 18 % |
| 30 s | 35 % |

- Les phrases fautives sortent en bon français si on n'en donne que les premières secondes. Toutes faisaient plus de 6 s ; aucune des 127 phrases plus courtes n'a basculé.
- La version non compressée du modèle (2,5 Go) bascule autant : ce n'est pas la compression.
- Les sorties anglaises sont des traductions du français : un comportement appris, qu'aucun réglage de sherpa-onnx n'interdit.
- Sans effet : donner la phrase précédente en contexte. Instable : ajouter du silence avant et après (change le texte de la majorité des phrases, en vide quelques-unes).

Remède, dans `src/captions/speech-segmenter.js` : un plafond de 6 s par segment. Une prise de parole qui le dépasse est coupée sans attendre le silence, au dixième de seconde le plus calme. Plafonds essayés : 4 et 5 s abîment le texte, 6 s est le meilleur des trois (`--max` dans le banc).

Même extrait rejoué en entier avec le plafond :

| | Sans plafond | Plafond de 6 s |
| --- | --- | --- |
| Phrases | 135 | 146 |
| Phrases contenant de l'anglais | au moins 5 | 0 |
| Retard médian | 0,7 s | 0,6 s |
| Retard, 9 fois sur 10 sous | 1,2 s | 0,9 s |
| Retard le plus long | 2,2 s | 4,2 s |
| Processeur | 181 % d'un cœur | 165 % d'un cœur |

Le retard le plus long monte parce qu'il est compté depuis la fin de chaque morceau : le début d'une longue tirade attend que le plafond soit atteint. Sans plafond, ce même texte attendait la fin de la tirade entière.

Réserve : un seul extrait, voix et jeu mélangés. Le seuil pourrait bouger avec un micro seul. Canary reste une voie de secours possible, non nécessaire sur cet extrait.

### Hésitations et découpage haché (2026-12-30)

Sur le même extrait, 14 phrases sur 146 n'étaient qu'une hésitation ou un mot avalé (« Uh », « Euh », « U ») et 35 faisaient trois mots ou moins, souvent les morceaux d'une même phrase.

- **Hésitations seules** : un texte qui n'est qu'une hésitation n'est pas affiché (`src/captions/caption-text.js`). Celles au milieu d'une phrase sont gardées (décision de Poncho) : 14 phrases de l'extrait en contiennent encore une.
- **Coupe forcée par le plafond de 6 s** : le premier morceau ne prend plus le point ajouté par le modèle, le second ne prend pas de majuscule.
- **Silence qui ferme une phrase** : 0,6 s au lieu de 0,5 s (`--silence` dans le banc).

| Silence | Phrases | Trois mots ou moins | Bascules en anglais |
| --- | --- | --- | --- |
| 0,5 s | 139 | 30 | 0 |
| 0,6 s | 130 | 21 | 0 |
| 0,7 s | 126 | 20 | 1 |
| 0,8 s | 120 | 19 | 1 |
| 1,0 s | 120 | 18 | 1 |

Tableau relevé avec les hésitations retirées partout ; avec la règle retenue (seules), 0,6 s donne 130 phrases dont 20 de trois mots ou moins, et aucune bascule. À partir de 0,7 s les segments s'allongent assez pour qu'une phrase rebascule en anglais ; un plafond à 5,5 s ne l'évite pas. À 0,6 s et à vitesse réelle : retard médian du texte définitif 0,7 s (0,6 s avant), 1,4 s neuf fois sur dix (0,9 s avant), 173 % d'un cœur. Le texte partiel, lui, garde son rythme. Un seul extrait, en français.

### Ce qui n'est pas mesuré

- La charge et le retard pendant un jeu, avec OBS qui encode.
- La qualité sur une voix spontanée, avec du bruit, des noms propres et du vocabulaire de jeu : les voix d'essai sont des phrases lues, courtes et propres.
- Une machine moins puissante que celle-ci.
- Une session longue (fuite de mémoire, dérive du retard).

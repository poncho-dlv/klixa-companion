// Rendu 3D des skins (three.js, WebGL) : un modele glTF est ancre sur le visage grace a la
// matrice de transformation faciale de MediaPipe, et anime par les blendshapes (morph targets
// du modele portant le meme nom, ou os de machoire pilote par `jawOpen`).
//
// Repere : la matrice donne la pose du visage canonique (cm) dans l'espace d'une camera
// virtuelle de 63 degres de champ vertical, regardant vers -Z. On rend donc avec la meme
// camera : le skin s'aligne sur l'image quel que soit le vrai champ de la webcam.
import * as THREE from '/vendor-three/three.module.js';
import { GLTFLoader } from '/vendor-three-addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from '/vendor-three-addons/environments/RoomEnvironment.js';
import { solveBody, solveArms, paceDepth, shoulderDepth, blendSkeleton, segmentFrame, limbFrame, handFrame, torsoFrame, clearTorso, limbClearance } from './body-rig.js';
import { createAvatar } from './avatar3d.js';
import { createExpressionRest } from './expression-rest.js';
import { createMouthMotion } from './mouth-motion.js';
import { BLEND_NAMES, normalizeSkinManifest, resolveModelUrl, jawAngle, gazeAngles, breathValue, poseHoldWeight, smoothingFactor, adaptivePoseTau, isBlendName } from './skin-manifest.js';

const FOV = 63;
const BLEND_TAU = 0.03; // s : lissage des blendshapes
const FAST_TAU = 0.012; // s : machoire et clignements, tres brefs (quelques images de suivi)
const FAST_BLENDS = new Set(['jawOpen', 'eyeBlinkLeft', 'eyeBlinkRight']);
const FRONT_ORDER = 10; // ordre de rendu des pattes au premier plan
// Doigts d'un corps skinne : lissage du repli (s), pose detendue sans main suivie ([base, bend]) et angles (degres)
// des deux phalanges a repli complet. Phalange de base = flexion de la jointure + une part de l'enroulement.
const FINGER_TAU = 0.05;
const FINGER_RELAXED = [0.1, 0.22];
const FINGER_ANGLES = { knuckle: 65, curlBase: 35, curlTip: 85, thumbBase: 30, thumbTip: 55 };
const DIGIT_NAMES = ['Thumb', 'Finger1', 'Finger2', 'Finger3']; // meme ordre que fingerCurls : pouce, index, majeur, exterieur
const BODY_TAU = 0.015; // s : lissage residuel du squelette (le filtre One Euro et la prediction font l'essentiel ; plus haut = retard sur les gestes)
const RETRY_MS = 10000;
const MAX_LOADED = 3; // skins gardes en memoire
// Racine au torse (tete hors champ) : ecart des articulations d'epaule (cm) et hauteur de la tete
// au-dessus d'elles (cm) tant que rien n'a ete mesure ; lissage du repere retenu (s) et de la tete
// quand elle suit le torse (s).
const DEFAULT_SHOULDER_SPAN = 36;
const DEFAULT_HEAD_RISE = 24;
const ANCHOR_TAU = 1.5;
const TORSO_HEAD_TAU = 0.08;
// Main posee sur l'autre bras : distance gardee a son axe (en rayons de bras : le bras plus l'epaisseur de
// la main), et part de l'avant-bras prise en compte depuis le coude.
const HAND_CLEARANCE = 1.6;
const FOREARM_SHARE = 0.7;
// Taille du rendu par rapport a l'image de la camera : le skin est dessine a la taille reellement affichee
// (source OBS en 1080p / 1440p pour une camera de suivi en 720p), sinon il est etire et flou.
const MIN_RENDER_SCALE = 0.5;
const MAX_RENDER_SCALE = 3;
const MAX_RENDER_WIDTH = 3840;
// Pieces du corps attendues dans le modele (noeuds nommes) ; les membres sont dupliques gauche/droite.
const BODY_SINGLE = ['Torso', 'Neck'];
const BODY_PAIRED = ['Wing', 'UpperArm', 'Forearm', 'Hand', 'Shoulder', 'Elbow', 'Wrist'];
const DEG = Math.PI / 180;

const v = (a) => new THREE.Vector3(a[0], a[1], a[2]);

// Texture de peau procedurale : coordonnees d'objet (cm, repere du modele) -> aucun UV, aucune
// image. Taches sombres larges, grain fin et verrues (couleur + relief par derivees d'ecran).
const SKIN_NOISE = `
float skinHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float skinNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(skinHash(i), skinHash(i + vec3(1, 0, 0)), f.x), mix(skinHash(i + vec3(0, 1, 0)), skinHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(skinHash(i + vec3(0, 0, 1)), skinHash(i + vec3(1, 0, 1)), f.x), mix(skinHash(i + vec3(0, 1, 1)), skinHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// Bruit cellulaire 3D : (distance au centre le plus proche, au second, identifiant de la cellule).
vec3 skinCell(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); float d1 = 8.0; float d2 = 8.0; float id = 0.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 g = vec3(float(x), float(y), float(z));
    vec3 o = vec3(skinHash(i + g), skinHash(i + g + 7.1), skinHash(i + g + 13.3));
    vec3 r = g + o - f; float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; id = o.x; } else if (d < d2) { d2 = d; }
  }
  return vec3(sqrt(d1), sqrt(d2), id);
}`;

/**
 * Recule un maillage dans la profondeur de rendu de `uniform.value` cm, sans le deplacer a l'ecran : il est
 * dessine au meme endroit, mais cache par ce qui se trouve jusqu'a cette distance derriere sa surface. Sert au
 * torse, plus bombe qu'un vrai buste : tete baissee, la gueule ouverte s'y enfoncerait.
 */
function patchDepthPush(material, uniform) {
  const previous = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    previous?.(shader, renderer);
    shader.uniforms.uDepthPush = uniform;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uDepthPush;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 pushedClip = projectionMatrix * (mvPosition - vec4(0.0, 0.0, uDepthPush, 0.0));
        gl_Position.z = pushedClip.z / pushedClip.w * gl_Position.w;`);
  };
  material.customProgramCacheKey = () => 'depth-push';
}

function patchSkinMaterial(material, uniforms) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSkinPos;\nuniform vec3 uSkinOffset;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSkinPos = position + uSkinOffset;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vSkinPos;\nuniform float uSkinScale;\nuniform float uSkinBlotch;\nuniform float uSkinBump;\nuniform float uSkinScales;\nuniform float uSkinWarts;\n${SKIN_NOISE}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        // Relief plus fin qu'un pixel : il s'efface au profit d'une peau mate, sinon chaque reflet scintille.
        float sFade = 1.0 - smoothstep(0.12, 0.5, length(fwidth(vSkinPos)) * uSkinScale);
        float sBig = skinNoise(vSkinPos * 0.38 * uSkinScale + 3.1);
        float sMid = skinNoise(vSkinPos * 1.7 * uSkinScale);
        vec3 sQ = vSkinPos * 1.5 * uSkinScale + 11.0;
        vec3 sCell = floor(sQ);
        vec3 sCenter = vec3(skinHash(sCell), skinHash(sCell + 7.1), skinHash(sCell + 13.3)) * 0.6 + 0.2;
        float sWart = (1.0 - smoothstep(0.1, 0.26, length(fract(sQ) - sCenter))) * step(0.55, skinHash(sCell + 3.7)) * uSkinWarts;
        float sBlotch = smoothstep(0.42, 0.72, sBig) * uSkinBlotch;
        diffuseColor.rgb *= mix(1.0, 0.58, sBlotch);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.18, 1.12, 0.7), sWart * 0.55);
        diffuseColor.rgb *= 0.92 + 0.16 * sMid;
        float sScale = 1.0;
        // Alpha des couleurs par sommet (facultatif) : part d'ecailles, pour un ventre a plaques ou une paume lisses.
        float sAmount = uSkinScales;
        #ifdef USE_COLOR_ALPHA
        sAmount *= vColor.a;
        diffuseColor.a = 1.0;
        #endif
        if (uSkinScales > 0.001) {
          vec3 sCellInfo = skinCell(vSkinPos * 0.6 * uSkinScale);
          sScale = smoothstep(0.0, 0.24, sCellInfo.y - sCellInfo.x);
          diffuseColor.rgb *= mix(1.0, mix(0.45, 1.0, sScale) * (0.8 + 0.4 * sCellInfo.z), sAmount);
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor = mix(max(roughnessFactor, 0.9), roughnessFactor, sFade);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        float sH = skinNoise(vSkinPos * 4.2 * uSkinScale) * 0.16 + sMid * 0.1 + sWart + sAmount * sScale * 1.4;
        vec3 sSx = dFdx(-vViewPosition);
        vec3 sSy = dFdy(-vViewPosition);
        vec3 sR1 = cross(sSy, normal);
        vec3 sR2 = cross(normal, sSx);
        float sDet = dot(sSx, sR1);
        vec3 sGrad = sign(sDet) * (dFdx(sH) * sR1 + dFdy(sH) * sR2);
        normal = normalize(abs(sDet) * normal - uSkinBump * sFade * sGrad);`);
  };
  material.customProgramCacheKey = () => 'klixa-skin-texture';
  material.needsUpdate = true;
}

// Peau texturee d'un maillage du manifeste : un materiau par maillage, et le decalage
// d'origine (position dans la scene) garde la texture continue entre les pieces.
function applySkinTexture(entry, node, sceneInverse) {
  const texture = entry.manifest.texture;
  if (!texture || !node.isMesh || !texture.materials.includes(node.material?.name)) return;
  const offset = new THREE.Vector3().setFromMatrixPosition(sceneInverse.clone().multiply(node.matrixWorld));
  node.material = node.material.clone();
  patchSkinMaterial(node.material, { ...entry.textureUniforms, uSkinOffset: { value: offset } });
}

/**
 * @param {{ canvas?: HTMLCanvasElement }} [options]
 * @returns {{ canvas: HTMLCanvasElement, render: Function, clear: () => void, getManifest: Function,
 *   patchManifest: Function, setDebug: (on: boolean) => void }}
 */
export function createSkin3DRenderer({ canvas } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, premultipliedAlpha: true });
  renderer.setClearColor(0x000000, 0);
  renderer.setPixelRatio(1);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 10000);
  const ambient = new THREE.AmbientLight(0xffffff, 1);
  const key = new THREE.DirectionalLight(0xffffff, 1);
  key.position.set(0.4, 0.8, 1);
  // Lumiere de contour : vient de derriere, elle detache la silhouette du skin de l'image de la camera.
  const rim = new THREE.DirectionalLight(0xcfe0ff, 1);
  rim.position.set(-0.6, 0.5, -1);
  scene.add(ambient, key, rim);
  // Environnement (piece neutre generee, aucune image) : reflets sur les yeux, les dents et les cornes,
  // eclairage ambiant qui depend de l'orientation des faces. Sans lui les materiaux ont l'air en plastique mat.
  renderer.toneMapping = THREE.NeutralToneMapping;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  room.dispose();
  pmrem.dispose();

  // Tete : groupe pilote par la matrice de pose (lissee). Les skins y sont accroches.
  const head = new THREE.Group();
  head.matrixAutoUpdate = false;
  scene.add(head);

  // Occluder : ellipsoide invisible qui n'ecrit que dans le tampon de profondeur, pour cacher
  // ce qui passe derriere la tete (oreilles, arriere des cornes). Rendu avant les skins.
  const occluder = new THREE.Mesh(
    new THREE.SphereGeometry(1, 28, 20),
    new THREE.MeshBasicMaterial({ colorWrite: false })
  );
  occluder.renderOrder = -1;
  head.add(occluder);

  const loader = new GLTFLoader();
  const skins = new Map(); // id -> { status, manifest, root, morphs, jawNode, jawRest, failedAt }
  let active = null;
  let debug = false;
  // Mode de sortie (voir setOutput).
  let fullResolution = false;
  let occlusion = true;

  const pose = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(1, 1, 1) };
  const target = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(1, 1, 1) };
  const targetMatrix = new THREE.Matrix4();
  let hasPose = false;
  let lastTime = performance.now();
  const blendNow = {};
  const expressionRest = createExpressionRest();
  let lipNow = 0;
  const clean = { position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), scale: new THREE.Vector3(1, 1, 1), valid: false };

  function applyManifest(entry) {
    const m = entry.manifest;
    entry.root.position.copy(v(m.position));
    entry.root.rotation.set(m.rotation[0] * DEG, m.rotation[1] * DEG, m.rotation[2] * DEG);
    entry.root.scale.setScalar(m.scale);
  }

  function applyTexture(entry) {
    const t = entry.manifest.texture;
    entry.textureUniforms.uSkinScale.value = t?.scale ?? 1;
    entry.textureUniforms.uSkinBlotch.value = t?.blotch ?? 0;
    entry.textureUniforms.uSkinBump.value = t?.bump ?? 0;
    entry.textureUniforms.uSkinScales.value = t?.scales ?? 0;
    entry.textureUniforms.uSkinWarts.value = t?.warts ?? 1;
  }

  function applyOccluder(entry) {
    const o = entry.manifest.occluder;
    occluder.visible = o.enabled && occlusion && !entry.avatar;
    occluder.position.copy(v(o.position));
    occluder.scale.copy(v(o.radii));
    occluder.material.colorWrite = debug;
    occluder.material.wireframe = debug;
    occluder.material.needsUpdate = true;
  }

  // --- Corps : pieces rigides pilotees par le squelette (pose MediaPipe) -----------------------
  let skeleton = null;
  // Bras reellement poses sur le modele a la derniere image (apres sortie du volume du torse) : diagnostic.
  let shownArms = null;
  const basis = new THREE.Matrix4();
  const bx = new THREE.Vector3();
  const by = new THREE.Vector3();
  const bz = new THREE.Vector3();
  const neckPoint = new THREE.Vector3();
  const flapQuat = new THREE.Quaternion();
  const AXIS_Z = new THREE.Vector3(0, 0, 1);
  const AXIS_X = new THREE.Vector3(1, 0, 0);
  const jointQuat = new THREE.Quaternion();

  async function loadBody(entry, manifestUrl) {
    const spec = entry.manifest.body;
    const body = { status: 'loading', group: new THREE.Group(), parts: {} };
    entry.body = body;
    try {
      const gltf = await loader.loadAsync(resolveModelUrl(manifestUrl, spec.model));
      gltf.scene.updateMatrixWorld(true);
      const sceneInverse = gltf.scene.matrixWorld.clone().invert();
      const templates = {};
      const bones = {};
      gltf.scene.traverse((node) => {
        if (node.isBone) bones[node.name] = node;
        // Os deplaces loin de la pose de repos : le volume englobant d'origine ne vaut plus rien.
        if (node.isSkinnedMesh) node.frustumCulled = false;
        if (BODY_SINGLE.includes(node.name) || BODY_PAIRED.includes(node.name)) templates[node.name] = node;
        applySkinTexture(entry, node, sceneInverse);
      });
      // Corps skinne : un maillage continu attache a des os sans parent (`Torso`, `Neck`, `UpperArmL`...). Le
      // moteur place chaque os comme il placait une piece rigide ; la peau suit, sans noeuds d'articulation.
      body.skinned = Boolean(bones.Torso?.isBone);
      if (body.skinned) {
        const pair = (name) => [bones[`${name}L`] ?? null, bones[`${name}R`] ?? null];
        body.group.add(gltf.scene);
        body.parts = {
          Torso: bones.Torso, Neck: bones.Neck ?? null,
          // Ordre des ailes : cote gauche de l'image d'abord (droite de la personne), comme `updateBody`.
          Wing: [bones.WingR ?? null, bones.WingL ?? null],
          UpperArm: pair('UpperArm'), Forearm: pair('Forearm'), Hand: pair('Hand'),
          // Os d'appoint des articulations (facultatifs) : ils portent la peau de l'epaule et du coude.
          Shoulder: pair('Shoulder'), Elbow: pair('Elbow'), Wrist: [null, null]
        };
        // Phalanges (facultatives) : os enfants de la main, dont seule la rotation locale est reglee.
        body.fingers = ['L', 'R'].map((tag) => DIGIT_NAMES.map((name) => ['A', 'B'].map((part) => bones[`${name}${part}${tag}`])
          .map((bone) => (bone ? { bone, rest: bone.quaternion.clone() } : null))));
        body.fingerState = [0, 1].map(() => DIGIT_NAMES.map(() => [...FINGER_RELAXED]));
        for (const name of ['Torso', 'Neck', 'UpperArmL', 'UpperArmR', 'ForearmL', 'ForearmR', 'HandL', 'HandR']) {
          if (!bones[name]) console.warn(`Skin corps : os "${name}" introuvable`);
        }
        body.torsoBox = boneBox(gltf.scene, bones.Torso);
        // Torse en retrait dans la profondeur (`body.torsoRecess`) : la tete et les bras passent devant lui.
        body.depthPush = { value: 0 };
        gltf.scene.getObjectByName('TorsoMesh')?.traverse((mesh) => {
          if (!mesh.isMesh) return;
          if (!mesh.material.onBeforeCompile || mesh.material.onBeforeCompile === THREE.Material.prototype.onBeforeCompile) mesh.material = mesh.material.clone();
          patchDepthPush(mesh.material, body.depthPush);
        });
        body.frontNodes = ['HandMeshL', 'HandMeshR'].map((name) => [gltf.scene.getObjectByName(name)].filter(Boolean));
      } else {
        for (const name of [...BODY_SINGLE, ...BODY_PAIRED]) {
          if (!templates[name] && name !== 'Wing') console.warn(`Skin corps : noeud "${name}" introuvable`);
        }
        // Encombrement du torse dans son propre repere (cm, avant mise a l'echelle) : sert a sortir les bras de son volume.
        if (templates.Torso) {
          body.torsoBox = new THREE.Box3().setFromObject(templates.Torso).applyMatrix4(templates.Torso.matrixWorld.clone().invert());
        }
        const spawn = (name) => {
          const node = templates[name]?.clone(true);
          if (!node) return null;
          node.visible = false;
          body.group.add(node);
          return node;
        };
        for (const name of BODY_SINGLE) body.parts[name] = spawn(name);
        for (const name of BODY_PAIRED) body.parts[name] = [spawn(name), spawn(name)];
        body.frontNodes = [0, 1].map((i) => [body.parts.Hand[i], body.parts.Wrist[i]].filter(Boolean));
      }
      // Pattes suivies point par point : dessinees par-dessus le reste (une main que la camera voit n'est
      // cachee par rien, la patte ne doit donc jamais passer derriere la tete du skin, plus volumineuse
      // qu'une vraie tete). Cet objet invisible efface la profondeur juste avant elles ; elles gardent
      // ainsi leur propre relief entre elles.
      body.frontClear = new THREE.Mesh(new THREE.PlaneGeometry(0.001, 0.001), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false }));
      body.frontClear.frustumCulled = false;
      body.frontClear.renderOrder = FRONT_ORDER - 1;
      body.frontClear.onBeforeRender = (r) => r.clearDepth();
      body.frontClear.visible = false;
      body.group.add(body.frontClear);
      body.front = [false, false];
      body.group.visible = false;
      body.status = 'ready';
      if (active === entry) scene.add(body.group);
    } catch (error) {
      console.error('Corps du skin : chargement impossible', error);
      body.status = 'failed';
      body.failedAt = performance.now();
    }
  }

  /**
   * Encombrement, dans le repere de repos d'un os, des sommets qu'il porte presque seul (corps skinne) : meme
   * role que la boite du noeud `Torso` des corps en pieces rigides.
   */
  function boneBox(root, bone) {
    const box = new THREE.Box3();
    const point = new THREE.Vector3();
    root.traverse((mesh) => {
      const index = mesh.isSkinnedMesh ? mesh.skeleton.bones.indexOf(bone) : -1;
      if (index < 0) return;
      const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
      for (let v = 0; v < position.count; v++) {
        for (let k = 0; k < 4; k++) {
          if (skinIndex.getComponent(v, k) === index && skinWeight.getComponent(v, k) > 0.6) {
            box.expandByPoint(point.fromBufferAttribute(position, v).applyMatrix4(mesh.skeleton.boneInverses[index]));
          }
        }
      }
    });
    return box.isEmpty() ? null : box;
  }

  /**
   * Cache une piece du corps. Corps skinne : l'os est reduit a un point (`at`, une articulation encore visible),
   * la peau qu'il porte s'y replie au lieu de rester etiree vers son ancienne place.
   */
  function hidePart(body, node, at = null) {
    if (!node) return;
    if (!body.skinned) {
      node.visible = false;
      return;
    }
    node.scale.setScalar(0);
    if (at) node.position.fromArray(at);
  }

  /** Passe la main et le poignet d'un bras au premier plan (ou les remet dans la scene normale). */
  function setArmFront(body, i, front) {
    if (body.front[i] === front) return;
    body.front[i] = front;
    for (const node of body.frontNodes[i]) {
      node.traverse((o) => { if (o.isMesh) o.renderOrder = front ? FRONT_ORDER : 0; });
    }
    body.frontClear.visible = body.front.some(Boolean);
  }

  function hideBody(entry) {
    skeleton = null;
    shownArms = null;
    if (entry?.body?.group) entry.body.group.visible = false;
  }

  /** Oriente et dimensionne un noeud selon le repere d'un segment (+Y du modele vers l'extremite). */
  function placePart(node, frame, restLength, thick, width = thick) {
    if (!node) return;
    basis.makeBasis(bx.fromArray(frame.x), by.fromArray(frame.y), bz.fromArray(frame.z));
    node.quaternion.setFromRotationMatrix(basis);
    node.position.fromArray(frame.position);
    node.scale.set(width, Math.min(3, Math.max(0.3, frame.length / restLength)), thick);
    node.visible = true;
  }

  /**
   * Noeud ponctuel (articulation) : meme orientation que le segment, echelle uniforme. `before` (corps skinne) :
   * repere du segment precedent ; l'os est alors oriente a mi-chemin des deux, la peau de l'articulation tourne
   * de moitie au lieu de se pincer.
   */
  function placeJoint(node, frame, position, thick, before = null) {
    if (!node) return;
    basis.makeBasis(bx.fromArray(frame.x), by.fromArray(frame.y), bz.fromArray(frame.z));
    node.quaternion.setFromRotationMatrix(basis);
    if (before) {
      basis.makeBasis(bx.fromArray(before.x), by.fromArray(before.y), bz.fromArray(before.z));
      node.quaternion.slerp(jointQuat.setFromRotationMatrix(basis), 0.5);
    }
    node.position.fromArray(position);
    node.scale.setScalar(thick);
    node.visible = true;
  }

  /** Retournement de la main : les pieces rigides n'ont qu'une main droite (retournee pour la gauche), un corps skinne a ses deux mains. */
  function handMirror(body, hand) {
    return body.skinned ? 1 : (hand.mirror ?? 1);
  }

  /**
   * Replie les doigts d'une main skinnee selon la main suivie (`curls`, voir fingerCurls) ; sans main suivie,
   * ils reviennent a une pose detendue.
   */
  function poseFingers(body, i, curls, dt) {
    const digits = body.fingers?.[i];
    if (!digits) return;
    const k = smoothingFactor(dt, FINGER_TAU);
    digits.forEach(([first, second], d) => {
      const state = body.fingerState[i][d];
      const target = curls?.[d] ?? FINGER_RELAXED;
      state[0] += (target[0] - state[0]) * k;
      state[1] += (target[1] - state[1]) * k;
      const A = FINGER_ANGLES;
      const angles = d === 0 ? [state[1] * A.thumbBase, state[1] * A.thumbTip] : [state[0] * A.knuckle + state[1] * A.curlBase, state[1] * A.curlTip];
      if (first) first.bone.quaternion.copy(first.rest).multiply(jointQuat.setFromAxisAngle(AXIS_X, angles[0] * DEG));
      if (second) second.bone.quaternion.copy(second.rest).multiply(jointQuat.setFromAxisAngle(AXIS_X, angles[1] * DEG));
    });
  }

  /** Repere de repos d'un bras exprime dans celui du torse (bras le long du corps) : +Y vers le bas, +X exterieur. */
  function restArmFrame(torso, i) {
    const flip = i === 0 ? -1 : 1;
    return { x: torso.x.map((c) => c * flip), y: torso.y, z: torso.z.map((c) => c * flip) };
  }

  /** Reglages de la patte du manifeste, sous les noms attendus par body-rig.js. */
  function handOptions(spec) {
    const h = spec.hand;
    return { palmReach: h.palmReach, knuckleReach: h.knuckleReach, handReach: h.reach, handMin: h.min, handMax: h.max, palmCm: h.palmCm };
  }

  /**
   * Corps partiel (pas de torse exploitable) : par cote, la patte et ce qui est reellement vu du bras
   * (avant-bras si le coude est vu, haut du bras si l'epaule l'est aussi). Le reste du corps est cache.
   */
  function updatePartial(body, face, spec, dt) {
    skeleton = null;
    const rest = spec.lengths;
    const arms = solveArms(face.body ?? null, face.hands ?? null, { w: face.w, h: face.h }, {
      fov: FOV, depthGain: spec.depthGain, lengths: rest, ...handOptions(spec), ...(hasPose ? { defaultDepth: -pose.position.z } : {})
    });
    for (const part of Object.values(body.parts)) {
      for (const node of Array.isArray(part) ? part : [part]) hidePart(body, node);
    }
    // Epaisseur du bras : la derniere connue (corps complet), sinon celle du manifeste a l'echelle 1.
    const armThick = body.armThick ?? spec.thickness * spec.armThickness;
    arms.forEach((arm, i) => {
      if (!arm) return;
      const hand = arm.thumb ? handFrame(arm, spec.hand.palmSide) : limbFrame(arm.wrist, arm.tip, arm.outward);
      const handThick = Math.min(3, Math.max(armThick * 0.85, hand.length / rest.hand));
      placePart(body.parts.Hand[i], hand, rest.hand, handThick, handThick * handMirror(body, hand));
      placeJoint(body.parts.Wrist[i], hand, arm.wrist, armThick * spec.hand.bracelet);
      poseFingers(body, i, arm.curls, dt);
      // Ce qui n'est pas vu du bras se replie sur la derniere articulation visible.
      const stump = arm.elbow ?? arm.wrist;
      hidePart(body, body.parts.Forearm[i], arm.wrist);
      hidePart(body, body.parts.Elbow[i], arm.wrist);
      hidePart(body, body.parts.UpperArm[i], stump);
      hidePart(body, body.parts.Shoulder[i], stump);
      if (arm.elbow) {
        const fore = limbFrame(arm.elbow, arm.wrist, arm.outward);
        const upper = arm.shoulder ? limbFrame(arm.shoulder, arm.elbow, arm.outward) : null;
        placePart(body.parts.Forearm[i], fore, rest.forearm, armThick);
        placeJoint(body.parts.Elbow[i], fore, arm.elbow, armThick, body.skinned ? upper : null);
        if (upper) {
          placePart(body.parts.UpperArm[i], upper, rest.upperArm, armThick);
          placeJoint(body.parts.Shoulder[i], upper, arm.shoulder, armThick);
        }
      }
      setArmFront(body, i, false);
    });
    body.group.visible = arms.some(Boolean);
  }

  // --- Racine au torse --------------------------------------------------------------------------
  // Tant que la tete est suivie, on retient ou elle se trouve par rapport aux epaules et l'ecart reel
  // de celles-ci. Quand le visage sort du champ, ces deux mesures suffisent a garder le corps : le
  // torse se place seul, et la tete du skin le suit (elle sort de l'image avec la vraie tete).
  const anchor = { offset: new THREE.Vector3(0, DEFAULT_HEAD_RISE, 0), span: DEFAULT_SHOULDER_SPAN, known: false };
  const anchorNow = new THREE.Vector3();

  function rememberAnchor(sk, spec, dt) {
    anchorNow.copy(pose.position).sub(bx.fromArray(sk.shoulderMid));
    const span = sk.shoulderWidth / spec.shoulderSpread;
    if (!anchor.known) {
      anchor.offset.copy(anchorNow);
      anchor.span = span;
      anchor.known = true;
      return;
    }
    // Moyenne lente : une tete penchee ou une epaule avancee un instant ne deplace pas le repere.
    const k = smoothingFactor(dt, ANCHOR_TAU);
    anchor.offset.lerp(anchorNow, k);
    anchor.span += (span - anchor.span) * k;
  }

  function followTorso(sk, dt) {
    target.position.fromArray(sk.shoulderMid).add(anchor.offset);
    if (hasPose) {
      pose.position.lerp(target.position, smoothingFactor(dt, TORSO_HEAD_TAU));
    } else {
      // Skin pose sans que la tete ait jamais ete vue : tete droite, face a la camera.
      pose.position.copy(target.position);
      pose.quaternion.identity();
      pose.scale.set(1, 1, 1);
      hasPose = true;
    }
    // La pose n'est plus mesuree : au retour du visage, le repere « sain » repart de la mesure.
    clean.valid = false;
    head.matrix.compose(pose.position, pose.quaternion, pose.scale);
    head.matrixWorldNeedsUpdate = true;
    head.visible = true;
  }

  // Squelette de la personne pour cette image, lisse ; null si ses epaules ne sont pas vues.
  // Tete par rapport au milieu des epaules au dernier visage suivi : quand il se perd, elle suit le corps.
  const lastHead = new THREE.Vector3();
  let lastHeadKnown = false;
  const HEAD_FOLLOW_TAU = 0.12;

  function measureSkeleton(face, spec, dt) {
    const view = { w: face.w, h: face.h };
    const rooted = Boolean(face.handsOnly);
    const lastDepth = skeleton ? -skeleton.shoulderMid[2] : null;
    const depth = rooted ? (face.body ? paceDepth(shoulderDepth(face.body, view, anchor.span, FOV, lastDepth), lastDepth, dt) : null) : -pose.position.z;
    const raw = face.body && depth !== null
      ? solveBody(face.body, view, depth, {
        fov: FOV, depthGain: spec.depthGain, restShoulder: spec.restShoulder, shoulderSpread: spec.shoulderSpread, lengths: spec.lengths, ...handOptions(spec),
        eyeSpan: face.u > 0 && face.w > 0 ? face.u / face.w : 0, rootAtShoulders: rooted,
        shoulderBehind: face.lost && !rooted && lastHeadKnown ? lastHead.z : null
      }, face.hands ?? null)
      : null;
    if (!raw) return null;
    skeleton = blendSkeleton(skeleton, raw, smoothingFactor(dt, BODY_TAU), dt);
    if (rooted) followTorso(skeleton, dt);
    else if (face.lost && lastHeadKnown) {
      const k = smoothingFactor(dt, HEAD_FOLLOW_TAU);
      pose.position.x += (skeleton.shoulderMid[0] + lastHead.x - pose.position.x) * k;
      pose.position.y += (skeleton.shoulderMid[1] + lastHead.y - pose.position.y) * k;
      head.matrix.compose(pose.position, pose.quaternion, pose.scale);
      head.matrixWorldNeedsUpdate = true;
    } else {
      rememberAnchor(skeleton, spec, dt);
      if (!face.lost) {
        lastHead.copy(pose.position).sub(target.scale.fromArray(skeleton.shoulderMid));
        lastHeadKnown = true;
      }
    }
    return skeleton;
  }

  function updateAvatar(entry, face, dt) {
    const spec = entry.manifest.avatar.body;
    let sk = measureSkeleton(face, spec, dt);
    if (!sk && !face.handsOnly) {
      // Visage seul (epaules hors champ ou suivi du corps coupe) : buste sous la tete, bras au repos.
      const mid = pose.position.clone().sub(anchor.offset).toArray();
      const width = anchor.span * spec.shoulderSpread;
      const scale = width / spec.restShoulder;
      const down = (p, l) => [p[0], p[1] - l * scale, p[2]];
      sk = { scale, shoulderWidth: width, shoulderMid: mid, arms: [1, -1].map((side) => {
        const shoulder = [mid[0] + (side * width) / 2, mid[1], mid[2]];
        const elbow = down(shoulder, 28);
        const wrist = down(elbow, 26);
        return { outward: [side, 0, 0], shoulder, elbow, wrist, tip: down(wrist, 14), thumb: null, curls: null };
      }) };
    }
    entry.root.visible = Boolean(sk);
    shownArms = sk ? entry.avatar.update(sk, pose, dt, face.cover ?? null, Boolean(face.lost)) : null;
  }

  function updateBody(entry, face, dt) {
    const body = entry.body;
    const spec = entry.manifest.body;
    if (!body || body.status !== 'ready') {
      // Echec ponctuel du modele du corps (fichier verrouille, reexport) : retente apres le
      // meme delai que la tete, sinon la tete resterait sans corps pour toute la session.
      if (body?.status === 'failed' && spec && performance.now() - body.failedAt > RETRY_MS) loadBody(entry, entry.manifestUrl);
      hideBody(entry);
      return;
    }
    // Tete non suivie (sortie du champ) mais epaules vues : le torse devient la racine. Sa distance est
    // deduite de l'ecart des epaules a l'image, et la tete du skin est replacee au-dessus (voir
    // followTorso) : le corps tient en place au lieu de disparaitre avec le visage.
    if (!measureSkeleton(face, spec, dt)) {
      // Pas de corps exploitable (personne presque sortie du champ...) : on garde ce qui est reellement vu des bras.
      if (face.hands || face.body) updatePartial(body, face, spec, dt);
      else hideBody(entry);
      return;
    }
    const thick = skeleton.scale * spec.thickness;
    // Bras, mains et articulations : epaisseur propre (multiplie celle du corps).
    const armThick = thick * spec.armThickness;
    body.armThick = armThick;
    const rest = spec.lengths;
    const torso = torsoFrame(skeleton);
    // Torse : largeur propre (le buste reel deborde des articulations d'epaule), sans toucher a sa profondeur.
    placePart(body.parts.Torso, torso, rest.torso, thick, thick * spec.torsoWidth);
    if (body.depthPush) body.depthPush.value = spec.torsoRecess * thick;

    // Ailes (facultatives) : attachees au dos, dans le repere du torse, battement autour de son axe avant.
    // Une seule aile (modèle tiers ou en cours de création) : l'autre est simplement sautée.
    if (body.parts.Wing?.some(Boolean)) {
      const { restDeg, flapDeg, periodSec } = spec.wings;
      const wave = Math.sin((2 * Math.PI * performance.now()) / 1000 / periodSec);
      const scale = skeleton.scale;
      [1, -1].forEach((side, i) => {
        const node = body.parts.Wing[i];
        if (!node) return;
        basis.makeBasis(bx.fromArray(torso.x), by.fromArray(torso.y), bz.fromArray(torso.z));
        node.quaternion.setFromRotationMatrix(basis);
        node.quaternion.multiply(flapQuat.setFromAxisAngle(AXIS_Z, -(restDeg + wave * flapDeg) * DEG * side));
        node.position.fromArray(skeleton.shoulderMid.map((c, k) => c + (torso.x[k] * side * 9 + torso.y[k] * 3 - torso.z[k] * 11) * scale));
        node.scale.set((body.skinned ? 1 : side) * thick, thick, thick);
        node.visible = true;
      });
    }

    // Cou : de la base du cou (au-dessus des epaules) jusque sous la tete, qui suit la pose du visage.
    const up = [-torso.y[0], -torso.y[1], -torso.y[2]];
    const base = skeleton.shoulderMid.map((c, i) => c + up[i] * spec.neckBase * skeleton.shoulderWidth);
    neckPoint.fromArray(spec.neckAnchor).applyMatrix4(head.matrix);
    placePart(body.parts.Neck, segmentFrame(base, neckPoint.toArray(), torso.x.map((c) => -c)), rest.neck, thick);

    // Bras passes devant le buste : coude, poignet et main sont sortis du volume du torse (plus bombe qu'un vrai buste).
    let arms = skeleton.arms;
    if (body.torsoBox) {
      const stretch = Math.min(3, Math.max(0.3, torso.length / rest.torso));
      const box = body.torsoBox;
      const shape = {
        halfWidth: Math.max(-box.min.x, box.max.x) * thick * spec.torsoWidth,
        front: box.max.z * thick,
        top: box.min.y * stretch,
        bottom: box.max.y * stretch
      };
      const radius = spec.armRadius * armThick;
      // La main sort du torse d'un seul bloc : poignet et bout de la patte sont rapproches de la camera
      // du MEME facteur (le plus fort des deux). Chacun reste sur son pixel et la patte garde sa taille
      // a l'image. Avances separement, ils changeaient la longueur et l'inclinaison de la patte : mesure
      // sur une vraie webcam, une main devant le buste donnait une patte jusqu'a 3,5 fois trop longue.
      const pull = (from, to) => Math.hypot(...to) / Math.max(1e-6, Math.hypot(...from));
      arms = arms.map((arm) => {
        const closer = Math.min(pull(arm.wrist, clearTorso(arm.wrist, torso, shape, radius)), pull(arm.tip, clearTorso(arm.tip, torso, shape, radius)));
        return {
          ...arm,
          elbow: clearTorso(arm.elbow, torso, shape, radius),
          wrist: arm.wrist.map((c) => c * closer),
          tip: arm.tip.map((c) => c * closer)
        };
      });
    }

    // Puis chaque main que la camera voit est sortie de l'autre bras (bras croises). L'avant-bras s'arrete
    // avant son poignet : deux mains jointes ne se repoussent pas l'une l'autre.
    const reach = spec.armRadius * armThick * HAND_CLEARANCE;
    arms = arms.map((arm, i) => {
      if (!arm.thumb) return arm;
      const other = arms[1 - i];
      const hand = [0, 0.5, 1].map((t) => arm.wrist.map((c, k) => c + (arm.tip[k] - c) * t));
      const foreEnd = other.elbow.map((c, k) => c + (other.wrist[k] - c) * FOREARM_SHARE);
      const closer = Math.min(limbClearance(hand, other.shoulder, other.elbow, reach), limbClearance(hand, other.elbow, foreEnd, reach));
      return closer < 1 ? { ...arm, wrist: arm.wrist.map((c) => c * closer), tip: arm.tip.map((c) => c * closer) } : arm;
    });

    shownArms = arms;
    arms.forEach((arm, i) => {
      const upper = limbFrame(arm.shoulder, arm.elbow, arm.outward);
      const fore = limbFrame(arm.elbow, arm.wrist, arm.outward);
      // Main suivie point par point : rotation reelle (pouce) ; sinon dans la continuite du bras.
      const hand = arm.thumb ? handFrame(arm, spec.hand.palmSide) : limbFrame(arm.wrist, arm.tip, arm.outward);
      placePart(body.parts.UpperArm[i], upper, rest.upperArm, armThick);
      placePart(body.parts.Forearm[i], fore, rest.forearm, armThick);
      // Main : echelle uniforme calee sur la longueur mesuree (la patte grossit avec la main a l'ecran, en
      // longueur comme en largeur), jamais plus fine que le bras.
      const handThick = Math.min(3, Math.max(armThick * 0.85, hand.length / rest.hand));
      placePart(body.parts.Hand[i], hand, rest.hand, handThick, handThick * handMirror(body, hand));
      placeJoint(body.parts.Shoulder[i], upper, arm.shoulder, armThick, body.skinned ? restArmFrame(torso, i) : null);
      placeJoint(body.parts.Elbow[i], fore, arm.elbow, armThick, body.skinned ? upper : null);
      poseFingers(body, i, arm.curls, dt);
      // Bracelet du poignet : un peu plus fin que le bras (`hand.bracelet`), sinon il ecrase la main.
      placeJoint(body.parts.Wrist[i], hand, arm.wrist, armThick * spec.hand.bracelet);
      // Premier plan seulement si la main est devant le plan du visage (ou a peine derriere). Nettement
      // derriere (main passee derriere la tete), elle reste dans la scene : la tete du skin la cache.
      // Deux seuils (hysteresis) pour ne pas clignoter a la limite.
      const ahead = arm.thumb ? arm.handAhead : null;
      setArmFront(body, i, ahead !== null && ahead > (body.front[i] ? -spec.front.offCm : -spec.front.onCm));
    });
    body.group.visible = true;
  }

  async function load(id, manifestUrl) {
    const entry = { status: 'loading', manifestUrl };
    skins.set(id, entry);
    try {
      const response = await fetch(manifestUrl, { cache: 'no-cache' });
      if (!response.ok) throw new Error(`manifeste HTTP ${response.status}`);
      entry.manifest = normalizeSkinManifest(await response.json());
      const gltf = await loader.loadAsync(resolveModelUrl(manifestUrl, entry.manifest.model));
      entry.root = new THREE.Group();
      entry.root.add(gltf.scene);
      entry.morphs = [];
      entry.textureUniforms = { uSkinScale: { value: 1 }, uSkinBlotch: { value: 0 }, uSkinBump: { value: 0 }, uSkinScales: { value: 0 }, uSkinWarts: { value: 1 } };
      gltf.scene.updateMatrixWorld(true);
      const sceneInverse = gltf.scene.matrixWorld.clone().invert();
      entry.jawNode = null;
      entry.eyes = [];
      const eyeNodes = entry.manifest.eyes ? [['left', entry.manifest.eyes.left], ['right', entry.manifest.eyes.right]] : [];
      gltf.scene.traverse((node) => {
        if (node.name === entry.manifest.jaw?.node) entry.jawNode = node;
        for (const [side, name] of eyeNodes) {
          if (name && node.name === name) entry.eyes.push({ side, node, rest: node.quaternion.clone() });
        }
        applySkinTexture(entry, node, sceneInverse);
        const dict = node.morphTargetDictionary;
        if (!dict || !node.morphTargetInfluences) return;
        for (const [name, index] of Object.entries(dict)) {
          if (isBlendName(name) || name === entry.manifest.breath?.morph) entry.morphs.push({ mesh: node, name, index });
        }
      });
      for (const [side, name] of eyeNodes) {
        if (name && !entry.eyes.some((e) => e.side === side)) console.warn(`Skin ${id} : noeud d'oeil "${name}" introuvable`);
      }
      if (entry.manifest.jaw && !entry.jawNode) console.warn(`Skin ${id} : noeud de machoire "${entry.manifest.jaw.node}" introuvable`);
      entry.jawRest = entry.jawNode?.quaternion.clone() ?? null;
      if (entry.manifest.avatar) {
        entry.avatar = createAvatar(gltf.scene, entry.manifest.avatar);
        entry.root = entry.avatar.group;
      } else {
        applyManifest(entry);
      }
      applyTexture(entry);
      entry.status = 'ready';
      if (entry.manifest.body) loadBody(entry, manifestUrl);
    } catch (error) {
      console.error(`Skin 3D ${id} : chargement impossible`, error);
      entry.status = 'failed';
      entry.failedAt = performance.now();
    }
  }

  /** Retire un skin de la scene et rend sa memoire (un modele du store peut peser plusieurs centaines de Mo). */
  function forget(id) {
    const entry = skins.get(id);
    if (!entry) return;
    skins.delete(id);
    if (active === entry) active = null;
    for (const group of [entry.root, entry.body?.group]) {
      group?.removeFromParent();
      group?.traverse((node) => {
        node.geometry?.dispose();
        node.skeleton?.dispose();
        for (const material of [node.material ?? []].flat()) {
          for (const value of Object.values(material)) {
            if (!value?.isTexture) continue;
            value.dispose();
            value.source?.data?.close?.();
          }
          material.dispose();
        }
      });
    }
  }

  // Les skins charges restent en memoire (changement immediat), mais pas toute une collection.
  function releaseOldSkins() {
    const idle = [...skins].filter(([, entry]) => entry !== active && entry.status !== 'loading');
    for (const [id] of idle.slice(0, Math.max(0, skins.size - MAX_LOADED + 1))) forget(id);
  }

  /** Retourne l'entree prete du skin, lance son chargement au besoin (sinon null). */
  function ensure(id, manifestUrl) {
    const entry = skins.get(id);
    // Adresse changee : nouvelle version d'un skin du store.
    if (!entry || (entry.manifestUrl !== manifestUrl && entry.status !== 'loading')) {
      forget(id);
      releaseOldSkins();
      load(id, manifestUrl);
      return null;
    }
    if (entry.status === 'failed' && performance.now() - entry.failedAt > RETRY_MS) {
      load(id, manifestUrl);
      return null;
    }
    return entry.status === 'ready' ? entry : null;
  }

  function activate(entry) {
    if (active === entry) return;
    active?.root.removeFromParent();
    if (active?.body?.group) scene.remove(active.body.group);
    active = entry;
    (entry.avatar ? scene : head).add(entry.root);
    if (entry.body?.status === 'ready') scene.add(entry.body.group);
    applyOccluder(entry);
    applyLight(entry);
  }

  function applyLight(entry) {
    const light = entry.manifest.light;
    ambient.intensity = light.ambient;
    key.intensity = light.key;
    rim.intensity = light.rim;
    scene.environmentIntensity = light.env;
  }

  // Meme cadrage que l'image de la camera (w x h), mais a la definition reellement affichee.
  let renderWidth = 0;
  let renderHeight = 0;
  function resize(w, h) {
    const el = renderer.domElement;
    const fitted = el.clientWidth > 0 && el.clientHeight > 0 ? Math.min(el.clientWidth / w, el.clientHeight / h) * (window.devicePixelRatio || 1) : 1;
    const shown = fullResolution ? Math.max(1, fitted) : fitted;
    const scale = Math.min(MAX_RENDER_SCALE, MAX_RENDER_WIDTH / w, Math.max(MIN_RENDER_SCALE, shown));
    const rw = Math.round(w * scale);
    const rh = Math.round(h * scale);
    if (rw !== renderWidth || rh !== renderHeight) {
      renderWidth = rw;
      renderHeight = rh;
      renderer.setSize(rw, rh, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
  }

  function smoothPose(matrixArray, dt, hold) {
    targetMatrix.fromArray(matrixArray);
    targetMatrix.decompose(target.position, target.quaternion, target.scale);
    if (hold > 0.001 && clean.valid) {
      // Le nez bouge : la pose mesuree est faussee, on reste proche de la derniere pose saine.
      target.position.lerp(clean.position, hold);
      target.quaternion.slerp(clean.quaternion, hold);
      target.scale.lerp(clean.scale, hold);
    } else {
      clean.position.copy(target.position);
      clean.quaternion.copy(target.quaternion);
      clean.scale.copy(target.scale);
      clean.valid = true;
    }
    if (!hasPose) {
      pose.position.copy(target.position);
      pose.quaternion.copy(target.quaternion);
      pose.scale.copy(target.scale);
      hasPose = true;
    } else {
      // Lissage adaptatif : fort quand la tete ne bouge pas (bruit du suivi), leger pendant un geste.
      const k = smoothingFactor(dt, adaptivePoseTau(pose.position.distanceTo(target.position), pose.quaternion.angleTo(target.quaternion) / DEG));
      pose.position.lerp(target.position, k);
      pose.quaternion.slerp(target.quaternion, k);
      pose.scale.lerp(target.scale, k);
    }
    head.matrix.compose(pose.position, pose.quaternion, pose.scale);
    head.matrixWorldNeedsUpdate = true;
  }

  const axisQuat = new THREE.Quaternion();
  const mouthMotion = createMouthMotion();
  const gazeEuler = new THREE.Euler(0, 0, 0, 'YXZ');
  const gazeQuat = new THREE.Quaternion();
  function animate(entry, blend, k, kFast, lip, dt) {
    // Lissage de tous les blendshapes une seule fois par image (morph targets, machoire, regard).
    for (const name of BLEND_NAMES) {
      const factor = FAST_BLENDS.has(name) ? kFast : k;
      blendNow[name] = (blendNow[name] ?? 0) + ((blend[name] ?? 0) - (blendNow[name] ?? 0)) * factor;
    }
    lipNow += ((lip ?? 0) - lipNow) * kFast;
    const gains = entry.manifest.morphGains;
    const gain = entry.manifest.morphGain;
    const breathMorph = entry.manifest.breath?.morph;
    const breath = breathValue(performance.now() / 1000, entry.manifest.breath);
    for (const { mesh, name, index } of entry.morphs) {
      mesh.morphTargetInfluences[index] = name === breathMorph ? breath : Math.min(1, (blendNow[name] ?? 0) * gain * (gains[name] ?? 1));
    }
    const jaw = entry.manifest.jaw;
    if (jaw && entry.jawNode) {
      axisQuat.setFromAxisAngle(v(jaw.axis).normalize(), jawAngle(blendNow.jawOpen, jaw, lipNow, (open) => mouthMotion.step(open, dt)));
      entry.jawNode.quaternion.copy(entry.jawRest).multiply(axisQuat);
    }
    for (const eye of entry.eyes) {
      const { yaw, pitch } = gazeAngles(blendNow, eye.side, entry.manifest.eyes);
      gazeEuler.set(pitch, yaw, 0);
      eye.node.quaternion.copy(eye.rest).multiply(gazeQuat.setFromEuler(gazeEuler));
    }
  }

  return {
    canvas: renderer.domElement,
    /**
     * Dessine le skin pour ce visage. Retourne false tant que le modele n'est pas pret ou si la
     * trame n'a pas de pose (rien n'est alors dessine).
     */
    render(face, id, manifestUrl) {
      const entry = ensure(id, manifestUrl);
      // `face.lost` : visage hors champ mais corps suivi. On garde la derniere pose de tete.
      // `face.handsOnly` : ni visage ni corps, seulement des mains ; la tete du skin est cachee.
      const handsOnly = Boolean(face?.handsOnly);
      if (!entry || !face || (!handsOnly && !face.pose && !(face.lost && hasPose))) return false;
      activate(entry);
      const now = performance.now();
      const dt = Math.min(0.2, (now - lastTime) / 1000);
      lastTime = now;
      resize(face.w, face.h);
      head.visible = !handsOnly;
      if (!face.lost) smoothPose(face.pose, dt, poseHoldWeight(face.blend, entry.manifest.stabilize));
      if (entry.avatar) updateAvatar(entry, face, dt);
      else updateBody(entry, face, dt);
      animate(entry, face.blend && !face.lost ? expressionRest.update(face.blend, dt) : {}, smoothingFactor(dt, BLEND_TAU), smoothingFactor(dt, FAST_TAU), face.lip, dt);
      renderer.render(scene, camera);
      return true;
    },
    /** Efface l'image et oublie la pose (le prochain visage repart sans lissage). */
    clear() {
      hasPose = false;
      lastHeadKnown = false;
      clean.valid = false;
      hideBody(active);
      renderer.clear();
    },
    /** Avance de chaque main suivie sur le plan du visage, en cm (diagnostic) : [gauche, droite], null si non suivie ; `size` et `pose` = les deux indices. */
    handsAhead() {
      return skeleton ? skeleton.arms.map((arm) => (arm.thumb ? { ahead: arm.handAhead, size: arm.handAheadSize, pose: arm.handAheadPose } : null)) : [null, null];
    },
    /**
     * Bras poses sur le modele, projetes dans l'image (diagnostic) : par bras, les points epaule, coude,
     * poignet et bout de la patte en coordonnees d'image (0..1), et si la main est suivie point par
     * point. null sans corps complet. A comparer aux points du suivi : un ecart vient du calcul du
     * squelette, pas du suivi.
     */
    armsOnImage(aspect) {
      if (!shownArms) return null;
      const k = Math.tan((FOV * Math.PI) / 360);
      const project = ([x, y, z]) => [(x / (k * aspect * -z) + 1) / 2, (1 - y / (k * -z)) / 2];
      return shownArms.map((arm) => ({ points: [arm.shoulder, arm.elbow, arm.wrist, arm.tip].map(project), tracked: Boolean(arm.thumb) }));
    },
    /** Etat du chargement du skin : idle, loading, ready ou failed (diagnostic). `manifestUrl` : seulement pour cette version. */
    status(id, manifestUrl) {
      const entry = skins.get(id);
      return entry && (!manifestUrl || entry.manifestUrl === manifestUrl) ? entry.status : 'idle';
    },
    /** Vrai si le modele du skin est charge et pret a etre dessine. */
    isReady(id) {
      return skins.get(id)?.status === 'ready';
    },
    /** Manifeste courant d'un skin charge (pour l'outil de calibrage), ou null. */
    getManifest(id) {
      const entry = skins.get(id);
      return entry?.status === 'ready' ? structuredClone(entry.manifest) : null;
    },
    /** Applique a chaud des champs du manifeste (position, rotation, scale, occluder...). */
    patchManifest(id, patch) {
      const entry = skins.get(id);
      if (entry?.status !== 'ready') return;
      entry.manifest = normalizeSkinManifest({ ...entry.manifest, transform: { ...entry.manifest, ...patch.transform }, occluder: { ...entry.manifest.occluder, ...patch.occluder }, jaw: patch.jaw ?? entry.manifest.jaw ?? undefined, eyes: patch.eyes ?? entry.manifest.eyes ?? undefined, breath: patch.breath ?? entry.manifest.breath ?? undefined, texture: patch.texture ?? entry.manifest.texture ?? undefined, stabilize: patch.stabilize ?? entry.manifest.stabilize ?? undefined, body: patch.body ?? entry.manifest.body ?? undefined, morphGains: patch.morphGains ?? entry.manifest.morphGains, morphGain: patch.morphGain ?? entry.manifest.morphGain, light: { ...entry.manifest.light, ...patch.light } });
      applyManifest(entry);
      applyTexture(entry);
      if (active === entry) {
        applyOccluder(entry);
        applyLight(entry);
      }
    },
    /**
     * Mode de sortie. `fullResolution` : rendu au moins a la definition de la camera, meme dans une
     * petite fenetre (camera virtuelle). `occlusion: false` coupe le cache de tete : quand la personne
     * est effacee de l'image, il n'y a plus de tete reelle derriere laquelle cacher le modele.
     */
    setOutput({ fullResolution: full = false, occlusion: occlude = true } = {}) {
      fullResolution = full;
      if (occlusion === occlude) return;
      occlusion = occlude;
      if (active) applyOccluder(active);
    },
    /** Affiche l'occluder en fil de fer (calibrage). */
    setDebug(on) {
      debug = on;
      if (active) applyOccluder(active);
    }
  };
}

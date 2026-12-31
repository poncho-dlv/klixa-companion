// Fusionne la tete et le corps d'un skin camera en UN modele : la tete (expressions, machoire, yeux) est accrochee
// a l'os de la tete du corps. Aucun sommet n'est modifie, les donnees des deux fichiers sont reprises telles quelles.
//
//   node scripts/merge-skin.mjs <dragon|frog> [--entree <dossier>] [--sortie <fichier.glb>]
//
// Entree (defaut `out/camskin/<skin>`) : `<skin>.glb` et `<skin>-body.glb`, produits par `scripts/blender/make_*.py`.
// La place de la tete vient du manifeste (`avatar.head.at`, `avatar.head.scale`).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '..');
const HEAD_BONE = 'Head';
const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const pad4 = (n) => (n + 3) & ~3;

/** @param {Buffer} buffer @returns {{ json: object, bin: Buffer }} */
export function readGlb(buffer) {
  if (buffer.readUInt32LE(0) !== 0x46546c67) throw new Error('pas un fichier .glb');
  const size = buffer.readUInt32LE(12);
  const json = JSON.parse(buffer.subarray(20, 20 + size).toString('utf8'));
  const at = 20 + size;
  return { json, bin: buffer.subarray(at + 8, at + 8 + buffer.readUInt32LE(at)) };
}

/** @param {{ json: object, bin: Buffer }} model @returns {Buffer} */
export function writeGlb({ json, bin }) {
  const text = Buffer.from(JSON.stringify(json), 'utf8');
  const head = Buffer.alloc(pad4(text.length), 0x20);
  text.copy(head);
  const body = Buffer.alloc(pad4(bin.length));
  bin.copy(body);
  const file = Buffer.alloc(12 + 8 + head.length + 8 + body.length);
  file.writeUInt32LE(0x46546c67, 0);
  file.writeUInt32LE(2, 4);
  file.writeUInt32LE(file.length, 8);
  file.writeUInt32LE(head.length, 12);
  file.writeUInt32LE(JSON_CHUNK, 16);
  head.copy(file, 20);
  file.writeUInt32LE(body.length, 20 + head.length);
  file.writeUInt32LE(BIN_CHUNK, 24 + head.length);
  body.copy(file, 28 + head.length);
  return file;
}

const multiply = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
  aw * bx + ax * bw + ay * bz - az * by, aw * by - ax * bz + ay * bw + az * bx,
  aw * bz + ax * by - ay * bx + az * bw, aw * bw - ax * bx - ay * by - az * bz
];
const rotate = (q, v) => multiply(multiply(q, [...v, 0]), [-q[0], -q[1], -q[2], q[3]]).slice(0, 3);

// Rotation au repos d'un noeud dans la scene.
function worldRotation(json, index) {
  const parent = json.nodes.findIndex((node) => node.children?.includes(index));
  const node = json.nodes[index];
  if (node.matrix || (node.scale ?? [1, 1, 1]).some((s) => Math.abs(s - 1) > 1e-6)) throw new Error(`« ${node.name} » : transformation non geree`);
  const own = node.rotation ?? [0, 0, 0, 1];
  return parent < 0 ? own : multiply(worldRotation(json, parent), own);
}

/**
 * @param {{ json: object, bin: Buffer }} body corps, avec un os `Head`
 * @param {{ json: object, bin: Buffer }} head tete, dans le repere du visage (cm)
 * @param {{ at: number[], scale: number }} place centre du visage depuis l'os de la tete, taille
 * @returns {{ json: object, bin: Buffer }}
 */
export function mergeHead(body, head, { at, scale }) {
  const out = structuredClone(body.json);
  const add = structuredClone(head.json);
  for (const json of [out, add]) if (json.images || json.textures || json.animations || json.cameras) throw new Error('textures et animations non gerees');
  const count = (key) => out[key]?.length ?? 0;
  const from = Object.fromEntries(['bufferViews', 'accessors', 'materials', 'meshes', 'skins', 'nodes'].map((key) => [key, count(key)]));
  const start = pad4(body.bin.length);

  for (const view of add.bufferViews) view.byteOffset = (view.byteOffset ?? 0) + start;
  for (const accessor of add.accessors) {
    for (const part of [accessor, accessor.sparse?.indices, accessor.sparse?.values]) if (part?.bufferView !== undefined) part.bufferView += from.bufferViews;
  }
  const shiftAll = (map) => { for (const key of Object.keys(map)) map[key] += from.accessors; };
  for (const primitive of add.meshes.flatMap((mesh) => mesh.primitives)) {
    shiftAll(primitive.attributes);
    primitive.targets?.forEach(shiftAll);
    if (primitive.indices !== undefined) primitive.indices += from.accessors;
    if (primitive.material !== undefined) primitive.material += from.materials;
  }
  for (const skin of add.skins ?? []) {
    skin.joints = skin.joints.map((joint) => joint + from.nodes);
    if (skin.skeleton !== undefined) skin.skeleton += from.nodes;
    skin.inverseBindMatrices += from.accessors;
  }
  for (const node of add.nodes) {
    if (node.children) node.children = node.children.map((child) => child + from.nodes);
    if (node.mesh !== undefined) node.mesh += from.meshes;
    if (node.skin !== undefined) node.skin += from.skins;
    // Un seul os `Head` : celui du squelette, que le moteur cherche par son nom.
    if (node.name === HEAD_BONE) node.name = 'Skull';
  }
  for (const key of Object.keys(from)) if (add[key]) out[key] = [...(out[key] ?? []), ...add[key]];

  const bone = body.json.nodes.findIndex((node) => node.name === HEAD_BONE);
  if (bone < 0) throw new Error(`os « ${HEAD_BONE} » introuvable`);
  const [x, y, z, w] = worldRotation(body.json, bone);
  const back = [-x, -y, -z, w];
  // `textureOrigin` : la peau procedurale de la tete se calcule dans son propre repere (voir skin3d.js).
  out.nodes.push({
    name: 'Face', extras: { textureOrigin: true }, translation: rotate(back, at), rotation: back, scale: [scale, scale, scale],
    children: add.scenes[add.scene ?? 0].nodes.map((index) => index + from.nodes)
  });
  out.nodes[bone].children = [...(out.nodes[bone].children ?? []), out.nodes.length - 1];

  for (const key of ['extensionsUsed', 'extensionsRequired']) {
    const all = [...new Set([...(out[key] ?? []), ...(add[key] ?? [])])];
    if (all.length) out[key] = all;
  }
  const bin = Buffer.concat([body.bin, Buffer.alloc(start - body.bin.length), head.bin]);
  out.buffers = [{ byteLength: bin.length }];
  return { json: out, bin };
}

function main(args) {
  const skin = args[0];
  if (!/^[a-z]+$/.test(skin ?? '')) throw new Error('usage : node scripts/merge-skin.mjs <skin> [--entree <dossier>] [--sortie <fichier.glb>]');
  const option = (name, fallback) => (args.includes(name) ? path.resolve(args[args.indexOf(name) + 1]) : fallback);
  const dir = path.join(ROOT, 'assets', 'camskin', 'skins', skin);
  const source = option('--entree', path.join(ROOT, 'out', 'camskin', skin));
  const target = option('--sortie', path.join(dir, `${skin}.glb`));
  if (source === path.dirname(target)) throw new Error('l\'entree et la sortie doivent etre dans deux dossiers');
  const { avatar } = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const load = (name) => readGlb(fs.readFileSync(path.join(source, name)));
  const file = writeGlb(mergeHead(load(`${skin}-body.glb`), load(`${skin}.glb`), avatar.head));
  fs.writeFileSync(target, file);
  console.log(`${target} : ${(file.length / 1e6).toFixed(1)} Mo`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main(process.argv.slice(2));

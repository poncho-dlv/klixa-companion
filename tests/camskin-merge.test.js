import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeHead, readGlb, writeGlb } from '../scripts/merge-skin.mjs';

const piece = (nodes, scene, bytes) => ({
  json: {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: scene }], nodes,
    materials: [{ name: 'peau' }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, targets: [{ POSITION: 0 }], material: 0 }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 1, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteLength: bytes.length }],
    skins: [{ joints: [0], inverseBindMatrices: 0 }], buffers: [{ byteLength: bytes.length }]
  },
  bin: Buffer.from(bytes)
});

test('fusion d\'un skin : la tête suit l\'os du corps, ses données restent intactes', () => {
  const half = Math.SQRT1_2;
  const body = piece([{ name: 'Head', rotation: [half, 0, 0, half] }], [0], [1, 2, 3, 4, 5]);
  const head = piece([{ name: 'Head', children: [1] }, { name: 'Jaw', mesh: 0, skin: 0 }], [0], [9, 8, 7, 6]);
  const { json, bin } = readGlb(writeGlb(mergeHead(body, head, { at: [0, 12, 7], scale: 1.3 })));

  assert.deepEqual(json.nodes.map((node) => node.name), ['Head', 'Skull', 'Jaw', 'Face']);
  assert.deepEqual(json.nodes[0].children, [3]);
  const face = json.nodes[3];
  // L'os est tourne d'un quart de tour : la place est ramenee dans son repere, la tete reste droite.
  [0, 7, -12].forEach((c, i) => assert.ok(Math.abs(face.translation[i] - c) < 1e-9));
  assert.deepEqual(face.rotation.map((c) => +c.toFixed(6) + 0), [-half, 0, 0, half].map((c) => +c.toFixed(6)));
  assert.deepEqual(face.scale, [1.3, 1.3, 1.3]);
  assert.deepEqual([json.nodes[2].mesh, json.nodes[2].skin, json.skins[1].joints[0], json.skins[1].inverseBindMatrices], [1, 1, 1, 1]);
  assert.deepEqual(json.meshes[1].primitives[0], { attributes: { POSITION: 1 }, targets: [{ POSITION: 1 }], material: 1 });
  const view = json.bufferViews[json.accessors[1].bufferView];
  assert.deepEqual([...bin.subarray(view.byteOffset, view.byteOffset + view.byteLength)], [9, 8, 7, 6]);
  assert.throws(() => mergeHead(piece([{ name: 'Tronc' }], [0], [1]), head, { at: [0, 0, 0], scale: 1 }), /Head/);
});

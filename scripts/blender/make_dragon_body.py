"""Corps du dragon Klixa en avatar complet : un seul maillage continu, avec squelette humanoide et doigts, pour la tete
de make_dragon.py (posee dessus par le moteur, voir docs/camskin-3d.md « Avatar »).

Methode : champ de distance (muscles en volumes fondus) -> maillage OpenVDB -> lissage -> couleurs par sommet. Le poids
des os vient des memes volumes : chaque volume appartient a un os. Repere : cm, celui de la tete (origine au centre du
visage, +Y haut, +Z avant) ; pose de repos bras ecartes vers le bas, paumes vers l'arriere-bas, pouces devant.

    blender -b -P scripts/blender/make_dragon_body.py -- [--sortie <fichier.glb>] [--render <dossier>]

L'apercu pose dessus la tete `dragon.glb` rangee dans le dossier de sortie.
"""
import json
import math
import os
import struct
import sys

import bpy
import numpy as np
import openvdb
from mathutils import Matrix, Vector

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SKIN_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "assets", "camskin", "skins", "dragon")
OUT = os.path.abspath(ARGS[ARGS.index("--sortie") + 1] if "--sortie" in ARGS else os.path.join(SKIN_DIR, "dragon-body.glb"))
RENDER = os.path.abspath(ARGS[ARGS.index("--render") + 1]) if "--render" in ARGS else None
VOXEL = 0.5
A = np.array
rng = np.random.RandomState(7)


def norm(v):
    v = A(v, float)
    return v / np.linalg.norm(v)


def lerp(a, b, t):
    return A(a, float) + (A(b, float) - A(a, float)) * t


def smooth(lo, hi, v):
    t = np.clip((v - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


# --- Squelette (cote gauche de la personne, x > 0) ---------------------------------------------------------------
ARM_DIR = norm([0.74, -0.67, 0.0])
SHOULDER = A([23.5, -32.0, -11.0])
ELBOW = SHOULDER + ARM_DIR * 27
WRIST = ELBOW + norm([0.72, -0.67, 0.17]) * 25
HAND_DIR = norm([0.72, -0.68, 0.14])
THUMB_SIDE = norm(np.cross(np.cross(HAND_DIR, [0, 0, 1]), HAND_DIR))  # cote du pouce : vers l'avant
PALM_NORMAL = norm(np.cross(HAND_DIR, THUMB_SIDE))  # sort de la paume (vers le corps)
if PALM_NORMAL[0] > 0:
    PALM_NORMAL = -PALM_NORMAL
JOINTS = {
    "Hips": ([0, -84, -9], [0, -70, -9]), "Spine": ([0, -70, -9], [0, -57, -10]), "Spine1": ([0, -57, -10], [0, -44, -11]),
    "Spine2": ([0, -44, -11], [0, -27, -11]), "Neck": ([0, -27, -11], [0, -12, -7]), "Head": ([0, -12, -7], [0, 8, -4]),
}
PARENT = {"Hips": None, "Spine": "Hips", "Spine1": "Spine", "Spine2": "Spine1", "Neck": "Spine2", "Head": "Neck"}
SIDE_JOINTS = {"Shoulder": ([5, -29, -10], SHOULDER), "Arm": (SHOULDER, ELBOW), "ForeArm": (ELBOW, WRIST), "Hand": (WRIST, WRIST + HAND_DIR * 9)}
SIDE_PARENT = {"Shoulder": "Spine2", "Arm": "Shoulder", "ForeArm": "Arm", "Hand": "ForeArm"}

# Doigts : trois doigts et un pouce, griffus. (nom, base sur la paume, direction, longueurs, rayon)
KNUCKLE = WRIST + HAND_DIR * 9.2
FINGERS = [
    ("Index", KNUCKLE + THUMB_SIDE * 3.6, norm(HAND_DIR + THUMB_SIDE * 0.20 + PALM_NORMAL * 0.10), (4.6, 3.4, 2.4), 1.75),
    ("Middle", KNUCKLE + HAND_DIR * 0.7, norm(HAND_DIR + PALM_NORMAL * 0.10), (5.0, 3.7, 2.6), 1.85),
    ("Ring", KNUCKLE - THUMB_SIDE * 3.6, norm(HAND_DIR - THUMB_SIDE * 0.22 + PALM_NORMAL * 0.10), (4.4, 3.2, 2.3), 1.65),
    ("Thumb", WRIST + HAND_DIR * 3.0 + THUMB_SIDE * 3.8, norm(HAND_DIR * 0.62 + THUMB_SIDE * 0.78 + PALM_NORMAL * 0.18), (3.8, 3.2, 2.4), 1.85),
]
FINGER_POINTS = {}
for name, base, direction, lengths, _ in FINGERS:
    points = [base]
    for i, l in enumerate(lengths):
        bent = norm(direction + PALM_NORMAL * 0.13 * i)
        points.append(points[-1] + bent * l)
    FINGER_POINTS[name] = points
    for i in range(3):
        SIDE_JOINTS[f"Hand{name}{i + 1}"] = (points[i], points[i + 1])
        SIDE_PARENT[f"Hand{name}{i + 1}"] = "Hand" if i == 0 else f"Hand{name}{i}"

# --- Volumes : (os, distance(P), fondu) -------------------------------------------------------------------------
VOLUMES = []


def ellipsoid(bone, center, radii, axes=None, k=2.4):
    center, radii = A(center, float), A(radii, float)
    axes = np.eye(3) if axes is None else A(axes, float)

    def field(P):
        q = (P - center) @ axes.T
        n = np.linalg.norm(q / radii, axis=-1)
        g = np.linalg.norm(q / (radii * radii), axis=-1)
        return n * (n - 1) / np.maximum(g, 1e-6)
    VOLUMES.append((bone, field, k))


def limb(bone, a, b, ra, rb, k=2.4):
    a, b = A(a, float), A(b, float)
    ab = b - a

    def field(P):
        t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
        return np.linalg.norm(P - a - t[..., None] * ab, axis=-1) - (ra + (rb - ra) * t)
    VOLUMES.append((bone, field, k))


def along(direction, side=(0, 0, 1)):
    y = norm(direction)
    z = norm(A(side, float) - y * (A(side, float) @ y))
    return A([np.cross(y, z), y, z])


# Cou : prolonge la nuque et reste en retrait sous la machoire, qui en s'ouvrant ne doit pas le decouvrir.
limb("Head", [0, -8.0, -10.5], [0, -13, -11.0], 6.2, 7.2)
limb("Neck", [0, -13, -11.0], [0, -27, -10.5], 7.4, 10.6)
limb("Neck", [3.2, -18, -5.6], [5.0, -28, -2.6], 3.6, 3.8, 1.0)       # muscles de la gorge
limb("Neck", [6.0, -11, -12], [14, -24, -15], 5.0, 6.4)              # trapeze haut
limb("Shoulder", [11, -23.5, -14.5], [21, -27, -13], 5.8, 5.8)      # trapeze vers l'epaule
limb("Shoulder", [4, -28.5, -3], [21, -29.5, -6], 2.4, 2.8, 2.2)     # clavicule
# Buste en V
ellipsoid("Spine2", [0, -42, -11], [20.0, 17, 12.6], k=3)
ellipsoid("Spine2", [10.6, -36.5, -2.6], [13.2, 8.6, 5.6], along([0.42, 1, 0.12]), 1.3)   # pectoral
ellipsoid("Spine2", [15.2, -45, -14.5], [8.4, 15, 7.6], along([0.28, 1, 0]), 1.6)      # grand dorsal
ellipsoid("Spine2", [8, -35, -19.5], [7.5, 11, 4.6], along([0.15, 1, 0]), 2.2)         # omoplate
ellipsoid("Spine1", [0, -56, -10], [16.8, 12, 11.2], k=3)
for i, y in enumerate((-50, -54.5, -59)):                                              # denteles
    ellipsoid("Spine1", [15.9 - i * 0.5, y, -4.6], [3.0, 2.3, 5.4], along([0.55, 1, 0.3]), 1.0)
ellipsoid("Spine", [0, -67, -9.5], [15.8, 12, 10.6], k=3)
ellipsoid("Spine", [9.4, -67, -5.6], [4.8, 9, 5.8], k=1.2)                               # obliques
ellipsoid("Hips", [0, -83, -10], [15.6, 12, 11.2], k=3)
ellipsoid("Hips", [10, -90, -9], [8.0, 12, 10.2], k=3)
# Bras
side = [0, 0, 1]
ax = along(ARM_DIR, side)
ellipsoid("Arm", SHOULDER + A([0.6, 0.6, 0]), [10.6, 11.4, 10.2], ax, 1.2)                   # deltoide
limb("Arm", SHOULDER, ELBOW, 6.0, 4.7)
ellipsoid("Arm", lerp(SHOULDER, ELBOW, 0.56) + A([0, 0, 2.7]), [4.8, 8.4, 4.9], ax, 0.8)     # biceps
ellipsoid("Arm", lerp(SHOULDER, ELBOW, 0.48) + A([0.8, 0.4, -3.2]), [5.1, 9.4, 4.9], ax, 0.8)  # triceps
fore = along(WRIST - ELBOW, side)
limb("ForeArm", ELBOW, WRIST, 4.9, 3.5)
ellipsoid("ForeArm", lerp(ELBOW, WRIST, 0.27) + A([1.4, 1.2, 1.7]), [4.7, 9.0, 5.0], fore, 0.8)
ellipsoid("ForeArm", lerp(ELBOW, WRIST, 0.30) + A([-1.0, -0.8, -1.9]), [4.2, 8.6, 4.4], fore, 0.8)
# Main
hand_axes = A([PALM_NORMAL, HAND_DIR, THUMB_SIDE])
limb("Hand", WRIST - HAND_DIR, WRIST + HAND_DIR * 2, 3.4, 3.3, 1.8)
ellipsoid("Hand", WRIST + HAND_DIR * 5.6, [2.7, 6.0, 5.3], hand_axes, 1.6)
ellipsoid("Hand", WRIST + HAND_DIR * 3.6 + THUMB_SIDE * 2.9 + PALM_NORMAL * 1.0, [2.2, 3.6, 2.4], hand_axes, 1.2)
for name, base, _, _, radius in FINGERS:
    pts = FINGER_POINTS[name]
    for i in range(3):
        limb(f"Hand{name}{i + 1}", pts[i], pts[i + 1], radius * (1 - 0.08 * i), radius * (0.92 - 0.10 * i), 0.55)
    ellipsoid(f"Hand{name}1", pts[0], [radius * 1.22] * 3, k=1.0)
    ellipsoid(f"Hand{name}2", pts[1], [radius * 1.08] * 3, k=0.5)

SIDED = set(SIDE_JOINTS)


def belly_width(y):
    """Demi-largeur du plastron dore, de la gorge au ventre."""
    return np.interp(y, [-96, -80, -66, -54, -44, -36, -28, -18, -8], [8, 9.4, 9.2, 10.4, 11.6, 10.2, 7.0, 6.2, 6.6])


def plates(P):
    """Plaques du plastron : chaque plaque recouvre la suivante, comme un ventre de serpent."""
    x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
    size = np.interp(y, [-90, -40, -12], [6.0, 5.4, 3.6])
    phase = np.mod((y + 0.035 * x * x) / 1.0 / size, 1.0)
    mask = (1 - smooth(-1.6, 0.4, x - belly_width(y))) * smooth(-7, -3, z) * smooth(-97, -92, y)
    return mask * (1.5 * (1 - phase) ** 0.8 * smooth(0.0, 0.10, phase) - 0.15)


def evaluate(P, per_bone=False):
    """Champ de distance fondu ; `P` avec x >= 0 (le corps est symetrique)."""
    total = None
    bones = {}
    for bone, field, k in VOLUMES:
        d = field(P).astype("f4")
        total = d if total is None else -k * np.logaddexp(-total / k, -d / k) + k * 0.0
        if per_bone:
            bones[bone] = np.minimum(bones[bone], d) if bone in bones else d
    return (total - plates(P).astype("f4"), bones) if per_bone else total - plates(P).astype("f4")


# --- Maillage ----------------------------------------------------------------------------------------------------
xs = np.arange(0, 88, VOXEL)
ys = np.arange(-97, -2, VOXEL)
zs = np.arange(-31, 13, VOXEL)
D = np.empty((len(xs), len(ys), len(zs)), "f4")
gy, gz = np.meshgrid(ys, zs, indexing="ij")
for i in range(0, len(xs), 12):
    part = xs[i:i + 12]
    P = np.empty((len(part), *gy.shape, 3), "f4")
    P[..., 0], P[..., 1], P[..., 2] = part[:, None, None], gy, gz
    D[i:i + 12] = evaluate(P)
full = np.concatenate([D[:0:-1], D], 0)
grid = openvdb.FloatGrid(4.0)
grid.copyFromArray(np.clip(full, -4, 4))
points, triangles, quads = grid.convertToPolygons(isovalue=0.0)
points = A(points) * VOXEL + A([-xs[-1], ys[0], zs[0]])
print("MAILLAGE", len(points), len(quads), len(triangles))

bpy.ops.wm.read_factory_settings(use_empty=True)
to_blender = lambda p: np.stack([p[..., 0], -p[..., 2], p[..., 1]], -1)
to_gltf = lambda p: np.stack([p[..., 0], p[..., 2], -p[..., 1]], -1)
# Peau de cendre presque noire, rouge en accents, plastron gris brun.
RED, DARK, GOLD, NIGHT = A([0.21, 0.026, 0.014]), A([0.030, 0.023, 0.022]), A([0.17, 0.115, 0.075]), A([0.085, 0.055, 0.038])


def material(name, colour, rough, vertex=False):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*colour, 1)
    b.inputs["Roughness"].default_value = rough
    if vertex:
        n = m.node_tree.nodes.new("ShaderNodeVertexColor")
        n.layer_name = "Col"
        m.node_tree.links.new(n.outputs["Color"], b.inputs["Base Color"])
        if name == "peau":
            m.node_tree.links.new(n.outputs["Alpha"], b.inputs["Alpha"])
    return m


MAT = {"peau": material("peau", (1, 1, 1), 0.55, True), "corne": material("corne", NIGHT, 0.35), "membrane": material("membrane", (1, 1, 1), 0.6, True)}
MAT["membrane"].use_backface_culling = False


def make(name, verts, faces, mat, smooth_shade=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in to_blender(A(verts, float))], [], [tuple(int(i) for i in f) for f in faces])
    me.materials.append(MAT[mat])
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    me.polygons.foreach_set("use_smooth", [smooth_shade] * len(me.polygons))
    return ob


body = make("Corps", points, [f[::-1] for f in quads.tolist()] + [f[::-1] for f in triangles.tolist()], "peau")
bpy.context.view_layer.objects.active = body
for kind, setup in (("SMOOTH", {"factor": 0.5, "iterations": 3}), ("DECIMATE", {"ratio": min(1, 52000 / max(1, 2 * len(quads)))})):
    mod = body.modifiers.new("m", kind)
    for key, value in setup.items():
        setattr(mod, key, value)
    bpy.ops.object.modifier_apply(modifier=mod.name)

co = np.empty(len(body.data.vertices) * 3)
body.data.vertices.foreach_get("co", co)
V = to_gltf(co.reshape(-1, 3))
no = np.empty(len(V) * 3)
body.data.vertices.foreach_get("normal", no)
N = to_gltf(no.reshape(-1, 3))
if (N[np.argmax(V[:, 2])][2]) < 0:
    body.data.flip_normals()
    N = -N
half = V * A([1, 1, 1])
half[:, 0] = np.abs(half[:, 0])


def paint(ob, colours, scales=1.0):
    """Couleurs par sommet ; l'alpha porte la part d'ecailles de la texture du moteur."""
    layer = ob.data.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    layer.data.foreach_set("color", np.c_[np.clip(colours, 0, 1), np.ones(len(colours)) * scales].astype("f4").ravel())
    ob.data.color_attributes.active_color = layer


def noise(P, scale):
    out = np.zeros(len(P))
    for _ in range(5):
        d = norm(rng.normal(size=3)) * scale * rng.uniform(0.6, 1.5)
        out += np.sin(P @ d + rng.uniform(0, 6.3))
    return out / 5


# Peau : rouge sombre, dos et avant-bras presque noirs, plastron et paumes dores, creux des plaques plus fonces.
gold = (1 - smooth(-1.2, 1.4, half[:, 0] - belly_width(V[:, 1]))) * smooth(-7, -2.5, V[:, 2]) * smooth(0.0, 0.35, N[:, 2])
size = np.interp(V[:, 1], [-90, -40, -12], [6.0, 5.4, 3.6])
seam = np.mod((V[:, 1] + 0.035 * half[:, 0] ** 2) / size, 1.0)
to_hand = (half - WRIST) @ HAND_DIR
n_half = N.copy()
n_half[:, 0] *= np.sign(V[:, 0] + 1e-9)
arm_side = half[:, 0] > 24
palm = arm_side * smooth(1.0, 4.0, to_hand) * smooth(0.25, 0.7, n_half @ PALM_NORMAL)
back = smooth(0.1, 0.8, -N[:, 2]) * smooth(-10, -15, V[:, 2])
# Rouge par grandes plaques, surtout au cou et sur le haut du buste ; le reste est de cendre.
patches = smooth(-0.15, 0.55, noise(V * A([1, 0.8, 1]), 0.13) + 0.35 * noise(V, 0.5))
warm = np.clip(0.75 * smooth(-46, -14, V[:, 1]) + 0.22, 0, 1) * (0.35 + 0.65 * patches)
warm *= 1 - 0.8 * smooth(24, 40, half[:, 0])
dark = 1 - warm * (1 - 0.8 * back)
colour = RED * (1 - dark)[:, None] + DARK * dark[:, None]
gold_all = np.maximum(gold, palm * 0.75)
tint = GOLD * (0.40 + 0.60 * smooth(0.0, 0.16, seam) - 0.18 * smooth(0.6, 1.0, seam))[:, None]
colour = colour * (1 - gold_all)[:, None] + tint * gold_all[:, None]
colour *= (0.92 + 0.20 * noise(V, 0.35))[:, None]
# Creux assombris : un point ou le corps est encore proche a quelques centimetres de la peau est encaisse.
hollow = np.zeros(len(V))
for step in (1.5, 3.5):
    near = evaluate((half + n_half * step).astype("f4"))
    hollow += smooth(0.0, 0.55, 1 - near / step) / 2
colour *= (1 - 0.72 * hollow)[:, None]
paint(body, colour, 1 - 0.85 * np.maximum(gold, palm * 0.6))

# Poids : os des volumes les plus proches, melange sur quelques centimetres autour des articulations.
_, bones = evaluate(half.astype("f4"), True)
names = list(bones)
dist = np.stack([bones[n] for n in names], 1)
soft = A([0.45 if any(f in n for f in ("Index", "Middle", "Ring", "Thumb")) else 1.0 if n == "Hand" else 1.9 for n in names])
weight = np.exp(-(dist - dist.min(1, keepdims=True)) / soft)
order = np.argsort(-weight, 1)
for row, col in enumerate(order[:, 4:]):
    weight[row, col] = 0
weight[weight < 0.03] = 0
weight /= weight.sum(1, keepdims=True)

arm = bpy.data.objects.new("Rig", bpy.data.armatures.new("Rig"))
bpy.context.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")


def add_bone(name, a, b, parent):
    e = arm.data.edit_bones.new(name)
    e.head, e.tail = Vector(to_blender(A(a, float))), Vector(to_blender(A(b, float)))
    e.parent = arm.data.edit_bones[parent] if parent else None


for n, (a, b) in JOINTS.items():
    add_bone(n, a, b, PARENT[n])
WING_ROOT = A([7.5, -33, -21])
WING_WRIST = A([66, 19, -40])
for word, s in (("Left", 1), ("Right", -1)):
    flip = A([s, 1, 1])
    for n, (a, b) in SIDE_JOINTS.items():
        parent = SIDE_PARENT[n]
        add_bone(word + n, A(a) * flip, A(b) * flip, word + parent if parent in SIDED else parent)
    add_bone("Wing" + word[0], WING_ROOT * flip, WING_WRIST * flip, "Spine2")
bpy.ops.object.mode_set(mode="OBJECT")


def bind(ob, groups):
    for name, w in groups.items():
        g = ob.vertex_groups.new(name=name)
        for level in range(1, 65):
            idx = np.nonzero(np.round(w * 64).astype(int) == level)[0]
            if len(idx):
                g.add(idx.tolist(), level / 64, "REPLACE")
    ob.parent = arm
    ob.modifiers.new("Rig", "ARMATURE").object = arm


groups = {}
for j, n in enumerate(names):
    if n in SIDED:
        for word, mask in (("Left", V[:, 0] >= 0), ("Right", V[:, 0] < 0)):
            groups[word + n] = weight[:, j] * mask
    else:
        groups[n] = weight[:, j]
bind(body, groups)


# --- Piques et griffes --------------------------------------------------------------------------------------------
def horn(base, direction, length, radius, bend=(0, 0, 0), rings=7, around=9, flat=1.0):
    """Corne courbe et pointue ; s'enfonce un peu dans la peau. Rend (sommets, faces)."""
    direction, bend = norm(direction), A(bend, float)
    verts, faces = [], []
    side_axis = norm(np.cross(direction, [0.31, 0.2, 0.93]))
    for r in range(rings):
        t = r / rings
        c = A(base, float) + direction * (length * (t * 1.12 - 0.12)) + bend * length * t * t
        tangent = norm(direction + bend * 2 * t)
        u = norm(side_axis - tangent * (side_axis @ tangent))
        w = np.cross(tangent, u)
        rad = radius * (1 - t) ** 0.8
        verts += [c + (u * math.cos(a) * flat + w * math.sin(a)) * rad for a in np.linspace(0, 2 * math.pi, around, endpoint=False)]
    verts.append(A(base, float) + direction * length + bend * length)
    for r in range(rings - 1):
        for a in range(around):
            b = (a + 1) % around
            faces.append((r * around + a, r * around + b, (r + 1) * around + b, (r + 1) * around + a))
    faces += [((rings - 1) * around + a, (rings - 1) * around + (a + 1) % around, len(verts) - 1) for a in range(around)]
    return verts, faces


def surface(origin, direction):
    """Point de la peau rencontre depuis `origin` (dans le corps) vers `direction`."""
    direction = norm(direction)
    p = A(origin, float)
    for _ in range(60):
        q = p.copy()
        q[0] = abs(q[0])
        d = float(evaluate(q[None].astype("f4"))[0])
        if d > -0.05:
            break
        p = p + direction * max(0.08, -d * 0.7)
    return p


HV, HF, HG = [], [], {}


def add_horn(bone, *args, **kw):
    v, f = horn(*args, **kw)
    start = len(HV)
    HV.extend(v)
    HF.extend([tuple(i + start for i in face) for face in f])
    HG.setdefault(bone, []).extend(range(start, len(HV)))


# Echine : du bas de la nuque aux reins, grandes au garrot.
for i, y in enumerate(np.linspace(-15, -80, 13)):
    t = i / 12
    bone = "Neck" if y > -26 else "Spine2" if y > -47 else "Spine1" if y > -60 else "Spine"
    size_ = 5.5 + 7.5 * math.sin(math.pi * min(1, t * 1.25 + 0.08))
    add_horn(bone, surface([0, y, -10], [0, 0.12, -1]), [0, 0.35, -1], size_, 2.0, (0, -0.35, -0.05), flat=0.62)
for word, s in (("Left", 1), ("Right", -1)):
    f = A([s, 1, 1])
    m = lambda p: A(p, float) * f
    # Epaules : une couronne de trois piques ; rangee sur le bras ; coude ; avant-bras.
    for d, size_, r in (([0.62, 0.78, 0.06], 8.5, 1.7), ([0.85, 0.42, -0.35], 7.0, 1.5), ([0.45, 0.72, -0.60], 6.4, 1.4), ([0.80, 0.42, 0.42], 4.6, 1.15)):
        add_horn(word + "Arm", surface(m(SHOULDER), m(d)), m(d), size_, r, m([0.12, 0.30, -0.12]))
    for t, size_ in ((0.42, 4.0), (0.62, 3.6)):
        o = lerp(SHOULDER, ELBOW, t)
        add_horn(word + "Arm", surface(m(o), m([0.62, 0.66, -0.42])), m([0.62, 0.66, -0.42]), size_, 1.05, m([-0.15, 0.25, 0]))
    add_horn(word + "ForeArm", surface(m(ELBOW), m([0.25, 0.20, -1])), m([0.10, 0.42, -1]), 8.0, 1.75, m([-0.1, 0.35, 0]))
    for t, size_ in ((0.22, 5.0), (0.42, 4.4), (0.62, 3.6), (0.80, 2.8)):
        o = lerp(ELBOW, WRIST, t)
        d = [0.55, 0.62, -0.55]
        add_horn(word + "ForeArm", surface(m(o), m(d)), m(A(d) - (WRIST - ELBOW) / 25 * 0.5), size_, 1.05, m([-0.25, 0.22, 0]))
    # Griffes et petites piques sur les jointures.
    for name, _, _, _, radius in FINGERS:
        pts = FINGER_POINTS[name]
        d = norm(pts[3] - pts[2])
        add_horn(f"{word}Hand{name}3", m(pts[3] - d * 0.9), m(d), 5.0 if name != "Thumb" else 4.4, radius * 0.80, m(PALM_NORMAL * 0.34))
        if name != "Thumb":
            add_horn(f"{word}Hand{name}1", m(pts[0] - PALM_NORMAL * radius * 1.05), m(-PALM_NORMAL + HAND_DIR * -0.4), 1.9, 0.62, around=7, rings=5)
horns = make("Piques", HV, HF, "corne")
bind(horns, {n: np.isin(np.arange(len(HV)), idx).astype(float) for n, idx in HG.items()})

# --- Ailes ---------------------------------------------------------------------------------------------------------
TIPS = [A([205, 22, -62]), A([178, -62, -54]), A([124, -104, -45]), A([70, -112, -34])]
ROOT_LOW = A([9, -62, -19])


def curve(a, b, bulge, n):
    t = np.linspace(0, 1, n)[:, None]
    return lerp(a, b, 1)[None] * t + A(a)[None] * (1 - t) + A(bulge, float)[None] * (4 * t * (1 - t))


def swell(i, n, knots, amount):
    """Rayon noueux : renflement aux jointures."""
    return 1 + amount * sum(math.exp(-(((i / (n - 1)) - k) / 0.045) ** 2) for k in knots)


# Petites dechirures du bord de chaque voile : (position 0..1 entre deux doigts, demi-largeur, profondeur).
TEARS = [[(0.34, 0.03, 0.06), (0.70, 0.04, 0.10)], [(0.27, 0.035, 0.09), (0.62, 0.025, 0.05)],
         [(0.44, 0.03, 0.08), (0.80, 0.025, 0.05)], [(0.36, 0.03, 0.06)]]


def edge(u, tears):
    """Longueur du voile a la position `u` : arc tendu entre deux doigts, bord de cuir use."""
    e = 1 - 0.20 * math.sin(math.pi * u) ** 0.8
    e -= (0.010 * abs(math.sin(u * 23)) + 0.008 * abs(math.sin(u * 61 + 1))) * math.sin(math.pi * u)
    for at, half_width, depth in tears:
        e -= depth * max(0.0, 1 - abs(u - at) / half_width)
    return e


def tube(path, r0, r1, around=10, knots=(), amount=0.0):
    verts, faces = [], []
    n = len(path)
    for i, p in enumerate(path):
        tangent = norm(path[min(n - 1, i + 1)] - path[max(0, i - 1)])
        u = norm(np.cross(tangent, [0.1, 0.2, 1]))
        w = np.cross(tangent, u)
        r = (r0 + (r1 - r0) * i / (n - 1)) * swell(i, n, knots, amount)
        verts += [p + (u * math.cos(a) + w * math.sin(a)) * r for a in np.linspace(0, 2 * math.pi, around, endpoint=False)]
    for i in range(n - 1):
        faces += [(i * around + a, i * around + (a + 1) % around, (i + 1) * around + (a + 1) % around, (i + 1) * around + a) for a in range(around)]
    return verts, faces + [tuple(range(around))[::-1], tuple(range((n - 1) * around, n * around))]


ROWS, COLS = 26, 61
bone_v, bone_f, bone_b, skin_v, skin_f, skin_b, skin_c, claw_v, claw_f, claw_b = [], [], [], [], [], [], [], [], [], []


def push(store_v, store_f, store_b, v, f, bone):
    start = len(store_v)
    store_v.extend(v)
    store_f.extend([tuple(i + start for i in face) for face in f])
    store_b.extend([bone] * len(v))


for word, s in (("L", 1), ("R", -1)):
    f = A([s, 1, 1])
    bone = "Wing" + word
    forearm = curve(WING_ROOT + A([0, 0, 3]), WING_WRIST, [9, -13, -7], 14)
    rays = [curve(WING_WRIST, tip, b, ROWS) for tip, b in zip(TIPS, ([0, 9, -4], [7, 9, -6], [8, 5, -6], [5, 0, -5]))]
    low = curve(WING_WRIST, ROOT_LOW, [6, -8, -6], ROWS)
    v, fc = tube(forearm * f, 9.5, 5.6, 24, (0.22, 0.30, 0.38, 0.72, 1.0), 0.14)
    push(bone_v, bone_f, bone_b, v, fc, bone)
    for r in rays:
        v, fc = tube(r * f, 4.4, 0.9, 14, (0.0, 0.45, 0.75), 0.22)
        push(bone_v, bone_f, bone_b, v, fc, bone)
    for a, b, tears in zip(rays, rays[1:] + [low], TEARS):
        cells = []
        for i in range(ROWS):
            t = i / (ROWS - 1)
            for j in range(COLS):
                u = j / (COLS - 1)
                at = min(ROWS - 1.001, t * edge(u, tears) * (ROWS - 1))
                k = int(at)
                pa, pb = lerp(a[k], a[k + 1], at - k), lerp(b[k], b[k + 1], at - k)
                p = lerp(pa, pb, u) + A([0, 0, -1.0]) * (6.5 * math.sin(math.pi * u) * t + 0.45 * math.sin(u * 34 + 2 * math.sin(t * 6)) * math.sin(math.pi * u))
                cells.append(p * f)
                # Cuir a contre-jour : rouge brule au milieu du voile, sombre le long des os et sur le bord.
                near = abs(u - 0.5) * 2
                dark_ = min(1.0, 0.12 + 0.80 * near ** 3 + 0.45 * smooth(0.82, 1.0, t) + 0.75 * (1 - t) ** 2.5)
                skin_c.append(lerp([0.20, 0.022, 0.011], [0.022, 0.012, 0.011], dark_))
        push(skin_v, skin_f, skin_b, cells, [(i * COLS + j, i * COLS + j + 1, (i + 1) * COLS + j + 1, (i + 1) * COLS + j) for i in range(ROWS - 1) for j in range(COLS - 1)], bone)
    # Voile entre le bras de l'aile et le dos.
    cells = []
    for i in range(ROWS):
        t = i / (ROWS - 1)
        k = min(12.999, t * 13)
        pa, pb = lerp(forearm[int(k)], forearm[int(k) + 1], k - int(k)), low[::-1][i]
        for j in range(COLS):
            u = j / (COLS - 1)
            cells.append((lerp(pa, pb, u) + A([0, 0, -1.8]) * math.sin(math.pi * u) * math.sin(math.pi * t)) * f)
            skin_c.append(lerp([0.13, 0.017, 0.010], [0.022, 0.012, 0.011], 0.25 + 1.2 * abs(u - 0.5) ** 1.5))
    push(skin_v, skin_f, skin_b, cells, [(i * COLS + j, i * COLS + j + 1, (i + 1) * COLS + j + 1, (i + 1) * COLS + j) for i in range(ROWS - 1) for j in range(COLS - 1)], bone)
    spikes = []
    for ray in rays:
        spikes.append((ray[-1] - (ray[-1] - ray[-2]) * 0.6, ray[-1] - ray[-2], 6.0, 0.85, [0, -0.2, 0.1]))
    # Un seul grand crochet au poignet, et une crete de petites ecailles dressees sur le bras.
    spikes.append((WING_WRIST + A([0, 1.0, 1.0]), [-0.45, 1, 0.8], 19.0, 4.4, [0.6, -0.25, 0.25]))
    for t in np.linspace(0.30, 0.92, 9):
        spikes.append((forearm[round(t * 13)] + A([-4.0, 4.6, 0]) * (1.45 - 0.5 * t), [-0.65, 1, 0.1], 9.0 - 3.0 * t, 2.0, [0.25, 0.1, 0]))
    for base, direction, length, radius, bend in spikes:
        v, fc = horn(A(base) * f, A(direction, float) * f, length, radius, A(bend, float) * f)
        push(claw_v, claw_f, claw_b, v, fc, bone)


def by_bone(owners):
    owners = np.array(owners)
    return {n: (owners == n).astype(float) for n in np.unique(owners)}


wing_bones = make("AilesOs", bone_v, bone_f, "peau")
paint(wing_bones, np.stack([lerp(RED, DARK, 0.94)] * len(bone_v)) * (0.95 + 0.2 * noise(A(bone_v), 0.4))[:, None])
bind(wing_bones, by_bone(bone_b))
membrane = make("AilesVoile", skin_v, skin_f, "membrane")
cells = A(skin_v)
marbling = 1 + 0.30 * noise(cells, 0.10) + 0.22 * noise(cells, 0.9)
paint(membrane, A(skin_c) * np.clip(marbling, 0.25, 1.7)[:, None])
bind(membrane, by_bone(skin_b))
bind(make("AilesGriffes", claw_v, claw_f, "corne"), by_bone(claw_b))
for ob in (horns, wing_bones, bpy.data.objects["AilesGriffes"]):
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")

print("TRIANGLES", {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects if o.type == "MESH"})
bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_yup=True, export_animations=False, export_apply=False)

# L'alpha n'est pas une transparence ici (part d'ecailles) : la matiere reste opaque.
with open(OUT, "rb") as f:
    glb = f.read()
size_json = struct.unpack("<I", glb[12:16])[0]
gltf = json.loads(glb[20:20 + size_json])
for m in gltf["materials"]:
    m.pop("alphaMode", None)
head_json = json.dumps(gltf, separators=(",", ":")).encode()
head_json += b" " * (-len(head_json) % 4)
rest = glb[20 + size_json:]
with open(OUT, "wb") as f:
    f.write(struct.pack("<4sIIII", b"glTF", 2, 20 + len(head_json) + len(rest), len(head_json), 0x4E4F534A) + head_json + rest)

if RENDER:
    for link in list(MAT["peau"].node_tree.links):
        if link.to_socket.name == "Alpha":
            MAT["peau"].node_tree.links.remove(link)
    MAT["peau"].node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 1
    os.makedirs(RENDER, exist_ok=True)
    head = os.path.join(os.path.dirname(OUT), "dragon.glb")
    if os.path.exists(head):
        bpy.ops.import_scene.gltf(filepath=head)
        for o in list(bpy.data.objects):
            if o.name.startswith("Icosphere"):
                bpy.data.objects.remove(o)
    sc = bpy.context.scene
    sc.world = bpy.data.worlds.new("w")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes["Background"].inputs[0].default_value = (0.45, 0.47, 0.55, 1)
    for energy, rot in ((3.2, (0.9, 0.1, 0.5)), (1.6, (1.2, 0, -2.4))):
        l = bpy.data.objects.new("l", bpy.data.lights.new("l", "SUN"))
        l.data.energy, l.rotation_euler = energy, rot
        sc.collection.objects.link(l)
    cam = bpy.data.objects.new("c", bpy.data.cameras.new("c"))
    cam.data.type, cam.data.ortho_scale, cam.data.clip_end = "ORTHO", 330, 2000
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.render.resolution_x, sc.render.resolution_y = 900, 700
    for n, angle in (("face", 0), ("troisquarts", 38), ("profil", 90), ("dos", 180)):
        a = math.radians(angle)
        cam.location = (600 * math.sin(a), -600 * math.cos(a), -34)
        cam.rotation_euler = (math.pi / 2, 0, a)
        sc.render.filepath = os.path.join(RENDER, f"{n}.png")
        bpy.ops.render.render(write_still=True)

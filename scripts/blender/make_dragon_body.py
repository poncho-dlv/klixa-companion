"""Genere le corps du skin camera "dragon" (torse, cou, bras, mains, ailes) avec Blender, sans modelisation manuelle.

Corps SKINNE, coherent avec la tete (make_dragon.py) : chaque membre est un tube continu lisse par
subdivision (`camskin_lib.build_tube`), attache a des os "a plat" (sans parent). Le moteur 3D (skin3d.js +
body-rig.js) place chaque os entre deux points suivis : origine sur l'articulation de depart, +Y vers la
suivante, echelle propre. La peau se plie donc au coude et au poignet, et le cou se raccorde au torse, sans
boules pour masquer les raccords.

Repere du modele (cm) : celui de la camera au repos. +X = droite de l'image (gauche de la personne), +Y haut,
+Z vers la camera (ventre). Origine au milieu des epaules. Pose de repos : bras le long du corps.

Os (reperes de repos = ceux que le moteur calcule pour cette pose, cf. body-rig.js) :
- `Torso`  : mi-epaules -> mi-hanches ; +X gauche de l'image, +Z ventre.
- `Neck`   : base du cou -> sous la tete ; +Z gorge.
- `UpperArmL/R`, `ForearmL/R` : articulation -> suivante ; +X exterieur du bras.
- `HandL/R` : poignet -> doigts ; +Z paume, pouce en +X pour la main droite et en -X pour la gauche.
- `WingL/R` : attache de l'aile sur le dos, repere du torse.
`L` = gauche de la personne (+X du modele). Longueurs et largeur d'epaules de repos : celles du manifeste
(`body.lengths`, `body.restShoulder`).

Usage (Blender 4.x / 5.x) :
    blender -b -P scripts/blender/make_dragon_body.py -- [--render DOSSIER]
"""
import math
import os
import sys

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import camskin_lib as lib  # noqa: E402
from camskin_lib import Vector, add_tube, bezier, smoothstep  # noqa: E402

lib.init_scene({
    "peau": ((1.0, 1.0, 1.0), 0.55),  # couleur peinte par sommet
    "corne": ((0.03, 0.022, 0.02), 0.5),
    "membrane": ((0.07, 0.012, 0.01), 0.7),
})
lib.M["membrane"].use_backface_culling = False  # membrane visible des deux faces
RED = Vector((0.3, 0.045, 0.022))
DARK = Vector((0.035, 0.014, 0.012))
GOLD = Vector((0.62, 0.38, 0.14))

TORSO_LEN, NECK_LEN, UPPER_LEN, FORE_LEN, HAND_LEN = 45.0, 14.0, 28.0, 26.0, 10.0
SHOULDER_X = 23.0   # demi-largeur d'epaules de repos (40 cm) x ecartement du manifeste (1,15)
NECK_BASE = 4.8     # hauteur de la base du cou au-dessus des epaules (neckBase x largeur d'epaules)
UP, DOWN, RIGHT, FRONT = Vector((0, 1, 0)), Vector((0, -1, 0)), Vector((1, 0, 0)), Vector((0, 0, 1))
SIDES = (("L", 1), ("R", -1))

bones = [
    ("Torso", (0, 0, 0), DOWN, -RIGHT, TORSO_LEN),
    ("Neck", (0, NECK_BASE, 0), UP, RIGHT, NECK_LEN),
    # Ailes : repere du torse, attache sur le dos (meme decalage que le moteur : 9 de cote, 3 plus bas, 11 en arriere).
    ("WingL", (9, -3, -11), DOWN, -RIGHT, 20.0),
    ("WingR", (-9, -3, -11), DOWN, -RIGHT, 20.0),
]
for tag, s in SIDES:
    out = RIGHT * s
    bones += [
        (f"UpperArm{tag}", (SHOULDER_X * s, 0, 0), DOWN, out, UPPER_LEN),
        (f"Forearm{tag}", (SHOULDER_X * s, -UPPER_LEN, 0), DOWN, out, FORE_LEN),
        (f"Hand{tag}", (SHOULDER_X * s, -UPPER_LEN - FORE_LEN, 0), DOWN, out, HAND_LEN),
    ]
rig = lib.make_flat_rig("Rig", bones)


def gauss(d, sigma):
    return math.exp(-(d / sigma) ** 2)


def mottle(p):
    """Bruit stable par sommet (taches), entre 0 et 1 : meme recette que la tete."""
    return (math.sin(p.x * 1.7 + p.z * 2.3) * math.sin(p.y * 2.1 - p.z * 1.3) * math.sin(p.x * 0.9 + p.y * 1.5) + 1) / 2


def shade(c, p):
    c = c * (0.78 + 0.44 * mottle(p))
    return min(1.0, c.x), min(1.0, c.y), min(1.0, c.z)


# --- Torse et cou : un seul tube, de sous la tete jusqu'aux hanches ---------------------------------
# (y, demi-largeur, demi-profondeur, decalage vers l'avant, poids du cou)
TORSO_RINGS = [
    (23.0, 5.4, 5.8, -1.2, 1.0),
    (16.0, 5.8, 6.2, -0.8, 1.0),
    (10.0, 6.8, 7.0, -0.4, 0.85),
    (5.5, 9.0, 8.2, 0.0, 0.6),      # trapezes : le cou s'evase vers les epaules
    (2.0, 13.5, 9.6, 0.4, 0.3),
    (-2.0, 17.2, 11.0, 0.8, 0.08),
    (-8.0, 18.4, 12.4, 1.2, 0.0),   # poitrine
    (-16.0, 17.4, 12.0, 1.0, 0.0),
    (-25.0, 15.0, 10.6, 0.6, 0.0),  # taille
    (-34.0, 14.4, 10.8, 0.7, 0.0),  # ventre
    (-43.0, 13.8, 10.2, 0.4, 0.0),
    (-50.0, 12.2, 9.0, 0.0, 0.0),
]


def torso_at(y):
    """(demi-largeur, demi-profondeur, decalage) du tronc a la hauteur y."""
    rows = TORSO_RINGS
    if y >= rows[0][0]:
        return rows[0][1:4]
    for a, b in zip(rows, rows[1:]):
        if y >= b[0]:
            t = (a[0] - y) / (a[0] - b[0])
            return tuple(a[k] + (b[k] - a[k]) * t for k in (1, 2, 3))
    return rows[-1][1:4]


torso = lib.build_tube("Torse", [
    dict(c=(0, y, cz), x=RIGHT, z=FRONT, rx=rx, rz=rz, e=0.9, w={"Neck": wn, "Torso": 1 - wn})
    for y, rx, rz, cz, wn in TORSO_RINGS
], ["peau"], around=16, subdiv=2)


def belly(p, n):
    """Poids des plaques ventrales : bande centrale de la face avant, de la gorge au bas du ventre."""
    half = 0.55 * torso_at(p.y)[0]
    return smoothstep(0.25, 0.7, n.z) * smoothstep(half, half * 0.7, abs(p.x))


def torso_relief(p, n):
    d = 0.0
    # Plaques ventrales : bourrelets horizontaux empiles (ecailles larges du dessous), sillon entre deux plaques.
    d += 0.9 * belly(p, n) * (abs(math.sin(math.pi * (p.y + 1.0) / 5.6)) ** 0.6 - 0.35)
    for s in (1, -1):
        d += 0.8 * gauss((p - Vector((s * 8.5, -9.0, 11.5))).length, 6.0)         # pectoraux
        d += 1.0 * gauss(lib.dist_to_polyline(p, [Vector((s * 4, 3, 7)), Vector((s * 13.5, 0.5, 8))]), 2.4)  # clavicule
        d += 1.1 * gauss((p - Vector((s * 8.5, -8.0, -10.5))).length, 5.5)        # omoplate
        d += 0.8 * gauss(lib.dist_to_polyline(p, [Vector((s * 3, 20, 3.5)), Vector((s * 4.6, 6, 5))]), 1.6)    # tendons du cou
    d -= 0.9 * gauss(abs(p.x), 2.0) * smoothstep(0.2, 0.8, -n.z) * smoothstep(8.0, -2.0, p.y)   # gouttiere de la colonne
    return d


lib.sculpt(torso, torso_relief)


def torso_colour(p, n):
    c = RED.lerp(DARK, min(1.0, 0.85 * smoothstep(0.1, 0.8, -n.z) + 0.3 * smoothstep(-0.3, 0.6, n.y)))
    plate = belly(p, n)
    groove = 1 - abs(math.sin(math.pi * (p.y + 1.0) / 5.6)) ** 0.6
    c = c.lerp(GOLD * (1 - 0.55 * groove), 0.92 * plate)
    return shade(c, p)


lib.paint(torso, torso_colour, "peau")
skinned = [torso]
spikes = []


def spike(bone, base, tip, radius, bend=(0, 0, 0), steps=7, segments=8):
    base, tip = Vector(base), Vector(tip)
    mid = (base + tip) / 2 + Vector(bend)
    obj = add_tube("pic", bezier(base, mid, tip, steps), [radius * (1 - i / (steps - 1)) ** 0.9 + 0.03 for i in range(steps)], ["corne"], segments=segments)
    spikes.append(lib.rigid(obj, bone))


# Epines dorsales : de la nuque au bas du dos, couchees vers le bas comme la criniere de la tete.
for y, size in ((18.0, 0.8), (13.0, 0.9), (8.0, 1.0), (2.0, 1.25), (-5.0, 1.4), (-12.0, 1.35), (-19.0, 1.2), (-26.0, 1.05), (-33.0, 0.9), (-40.0, 0.75)):
    rx, rz, cz = torso_at(y)
    base = Vector((0, y, cz - rz + 0.8))
    spike("Neck" if y > 6 else "Torso", base, base + Vector((0, -5.5 * size, -5.0 * size)), 1.25 * size, bend=(0, 1.2 * size, -1.0 * size))
# Rangee d'epines plus petites de part et d'autre de la colonne, et pointes des epaules.
for s in (1, -1):
    for y, size in ((-1.0, 0.7), (-9.0, 0.8), (-17.0, 0.7), (-25.0, 0.6)):
        rx, rz, cz = torso_at(y)
        base = Vector((s * 5.5, y, cz - rz * 0.88))
        spike("Torso", base, base + Vector((s * 1.6 * size, -3.6 * size, -3.6 * size)), 0.9 * size)

# --- Bras : un tube de l'epaule au poignet, la peau se plie au coude --------------------------------
# (distance depuis l'epaule, rayon exterieur/interieur, rayon avant/arriere)
ARM_RINGS = [(-4.0, 5.2, 5.2), (0.0, 7.4, 7.3), (5.0, 7.5, 7.5), (12.0, 6.5, 6.9), (20.0, 5.7, 5.9), (25.0, 5.4, 5.5),
             (28.0, 5.5, 5.7), (31.0, 5.7, 5.7), (36.0, 5.9, 6.0), (44.0, 5.1, 5.2), (50.0, 4.5, 4.5), (53.0, 4.3, 4.2), (56.0, 4.1, 3.9)]


def arm_weights(d, tag):
    elbow = smoothstep(UPPER_LEN - 5.0, UPPER_LEN + 5.0, d)
    wrist = smoothstep(UPPER_LEN + FORE_LEN - 3.5, UPPER_LEN + FORE_LEN + 3.5, d)
    return {f"UpperArm{tag}": 1 - elbow, f"Forearm{tag}": elbow * (1 - wrist), f"Hand{tag}": elbow * wrist}


for tag, s in SIDES:
    out = RIGHT * s
    back = out.cross(DOWN)          # +Z du repere du bras
    shoulder = Vector((SHOULDER_X * s, 0, 0))
    arm = lib.build_tube(f"Bras{tag}", [
        dict(c=shoulder + DOWN * d, x=out, z=back, rx=rx, rz=rz, w=arm_weights(d, tag)) for d, rx, rz in ARM_RINGS
    ], ["peau"], around=12, subdiv=2)

    def arm_relief(p, n, shoulder=shoulder, out=out):
        d = -(p.y - shoulder.y)
        r = 0.0
        r += 1.2 * gauss((p - (shoulder + DOWN * 10 + FRONT * 5)).length, 6.0)          # biceps
        r += 1.0 * gauss((p - (shoulder + DOWN * 37 + out * 4)).length, 6.0)            # muscle de l'avant-bras
        r += 0.9 * gauss((p - (shoulder + DOWN * UPPER_LEN - FRONT * 5)).length, 3.0)   # pointe du coude
        r -= 0.5 * gauss(d - UPPER_LEN, 2.2) * smoothstep(0.0, 0.8, n.z)                # pli du coude
        return r

    lib.sculpt(arm, arm_relief)
    lib.paint(arm, lambda p, n, out=out: shade(RED.lerp(DARK, min(1.0, 0.75 * smoothstep(0.0, 0.8, n.dot(out)) + 0.5 * smoothstep(0.1, 0.8, -n.z))), p))
    skinned.append(arm)
    # Epines : pointe de l'epaule, coude, crete de l'avant-bras (cote exterieur).
    spike(f"UpperArm{tag}", shoulder + out * 5.5 + UP * 2, shoulder + out * 11.5 + UP * 6 - FRONT * 3, 1.4, bend=(0, 1.5, 0))
    spike(f"UpperArm{tag}", shoulder + out * 6.3 + DOWN * 3, shoulder + out * 11.5 + DOWN * 1 - FRONT * 4, 1.1)
    spike(f"UpperArm{tag}", shoulder + out * 5.5 + DOWN * 12, shoulder + out * 9.3 + DOWN * 15 - FRONT * 3, 0.9)
    spike(f"Forearm{tag}", shoulder + DOWN * (UPPER_LEN + 0.5) - FRONT * 4.5, shoulder + DOWN * (UPPER_LEN - 6.5) - FRONT * 10.5, 1.3, bend=(0, -1.5, 0))
    for k, d in enumerate((34.0, 39.5, 45.0, 50.0)):
        size = 1.0 - 0.15 * k
        base = shoulder + DOWN * d + out * (5.0 - 0.25 * k)
        spike(f"Forearm{tag}", base, base + out * 4.6 * size + UP * 2.4 * size, 0.95 * size)

    # --- Main griffue : modelee comme une main DROITE (pouce +X, doigts +Y, paume +Z), puis amenee dans le repere
    # de l'os ; la gauche est son miroir. Elle doit recouvrir une main suivie point par point : poignet a l'origine,
    # base des doigts vers y=7,4, bout des doigts vers y=14,5 (cf. docs/camskin-3d.md, patron de patte).
    H = f"Hand{tag}"
    F = f"Forearm{tag}"
    palm = lib.build_tube(f"Paume{tag}", [
        dict(c=(0, -2.5, 0), x=RIGHT, z=FRONT, rx=4.3, rz=4.0, w={F: 0.6, H: 0.4}),
        dict(c=(0, 0.0, 0), x=RIGHT, z=FRONT, rx=4.5, rz=3.5, w={F: 0.25, H: 0.75}),
        dict(c=(0, 2.6, 0), x=RIGHT, z=FRONT, rx=5.2, rz=3.0, e=0.9, w={H: 1.0}),
        dict(c=(0, 5.4, 0), x=RIGHT, z=FRONT, rx=5.7, rz=2.8, e=0.85, w={H: 1.0}),
        dict(c=(0, 7.6, 0), x=RIGHT, z=FRONT, rx=5.4, rz=2.4, e=0.85, w={H: 1.0}),
    ], ["peau"], around=12, subdiv=2, cap=0.5)
    parts = [palm]
    for x, tilt in ((-3.3, -0.07), (0.0, 0.0), (3.3, 0.07)):
        base = Vector((x, 6.6, 0))
        knuckle = Vector((x * 1.08 + tilt * 6, 11.0, 0.5))
        tip = Vector((x * 1.16 + tilt * 11, 14.4, 1.4))
        parts.append(lib.rigid(add_tube("doigt", bezier(base, knuckle, tip, 7), [2.05, 2.0, 1.95, 1.8, 1.6, 1.4, 1.15], ["peau"], segments=10), H))
        parts.append(lib.rigid(add_tube("griffe", bezier(tip - Vector((0, 0.6, 0)), tip + Vector((tilt * 2, 2.2, 1.9)), tip + Vector((tilt * 3, 3.6, 3.4)), 6),
                                        [1.0, 0.85, 0.65, 0.45, 0.25, 0.04], ["corne"], segments=8), H))
    thumb_tip = Vector((8.6, 8.4, 1.0))
    parts.append(lib.rigid(add_tube("pouce", bezier((3.6, 2.6, 0), (6.8, 4.8, 0.5), thumb_tip, 6), [2.2, 2.0, 1.8, 1.6, 1.4, 1.15], ["peau"], segments=10), H))
    parts.append(lib.rigid(add_tube("griffe", bezier(thumb_tip - Vector((0.4, 0.4, 0)), thumb_tip + Vector((1.6, 1.8, 1.4)), thumb_tip + Vector((2.2, 3.0, 2.8)), 6),
                                    [0.95, 0.8, 0.6, 0.42, 0.24, 0.04], ["corne"], segments=8), H))
    hand = lib.join_objects(parts, f"HandMesh{tag}")
    # Dos de la main sombre, paume plus claire.
    lib.paint(hand, lambda p, n: shade(RED.lerp(DARK, 0.7 * smoothstep(0.0, 0.8, -n.z)).lerp(GOLD, 0.35 * smoothstep(0.3, 0.9, n.z)), p))
    wrist = shoulder + DOWN * (UPPER_LEN + FORE_LEN)
    lib.place(hand, wrist, out, DOWN, back, mirror=(s > 0))
    skinned.append(hand)

    # --- Aile : bras d'aile, trois doigts, membrane ; modelee pour le cote droit (repere du torse : +X exterieur,
    # +Y vers le bas, -Z vers l'arriere), miroir pour le cote gauche. Rigide sur son os : le moteur la fait battre.
    W = f"Wing{tag}"
    elbow_w = Vector((34, -46, -6))
    tips = [Vector((70, -54, -10)), Vector((66, -28, -10)), Vector((50, -2, -8))]
    low = Vector((3, 16, -1))
    wing = [lib.rigid(add_tube("aile", bezier((0, 0, 0), (13, -25, -2), elbow_w, 10), [2.8, 2.6, 2.3, 2.0, 1.8, 1.7, 1.6, 1.5, 1.4, 1.3], ["peau"], segments=10), W)]
    for k, tip in enumerate(tips):
        wing.append(lib.rigid(add_tube("aile", bezier(elbow_w, (elbow_w + tip) / 2 + Vector((0, 0, -1.5)), tip, 8),
                                       [1.5 - 0.1 * k, 1.3, 1.1, 0.95, 0.8, 0.62, 0.46, 0.3], ["peau"], segments=8), W))
        wing.append(lib.rigid(add_tube("aile", [tip, tip + (tip - elbow_w).normalized() * 2.2, tip + (tip - elbow_w).normalized() * 4.4], [0.6, 0.4, 0.04], ["corne"], segments=8), W))
    wing.append(lib.rigid(add_tube("aile", [elbow_w, elbow_w + Vector((1.5, -4, 0)), elbow_w + Vector((3.5, -8, 0.5))], [1.1, 0.7, 0.04], ["corne"], segments=8), W))
    # Membrane : eventail depuis le coude de l'aile, bords festonnes entre les doigts.
    outline = [Vector((0, 0, 0)), elbow_w]
    edge = tips + [low]
    for a, b in zip(edge, edge[1:]):
        for t in (0.0, 0.25, 0.5, 0.75):
            sag = math.sin(math.pi * t) * 0.16
            point = a.lerp(b, t)
            outline.append(point + (elbow_w - point) * sag + Vector((0, 0, -0.6 * math.sin(math.pi * t))))
    outline.append(low)
    bm = bmesh.new()
    verts = [bm.verts.new(p) for p in outline]
    hub = bm.verts.new(elbow_w + Vector((0, 4, -1.5)))
    for a, b in zip(verts[1:], verts[2:] + [verts[0]]):
        bm.faces.new((hub, a, b))
    bm.faces.new((hub, verts[0], verts[1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    wing.append(lib.rigid(lib.make_object("membrane", bm, ["membrane"]), W))
    wing_obj = lib.join_objects(wing, f"Aile{tag}")
    lib.paint(wing_obj, lambda p, n: shade(RED.lerp(DARK, 0.6), p))
    lib.place(wing_obj, (9 * s, -3, -11), -RIGHT, DOWN, FRONT, mirror=(s > 0))
    skinned.append(wing_obj)

skinned.append(lib.join_objects(spikes, "Epines"))
for obj in skinned:
    lib.skin(obj, rig)

lib.export_glb(os.path.join(lib.ROOT, "assets", "camskin", "skins", "dragon"), "dragon-body.glb")

# --- Apercu : pose de repos (bras le long du corps), de face, de trois-quarts et de dos --------------
if lib.RENDER_DIR:
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x = 900
    scene.render.resolution_y = 900
    scene.world = bpy.data.worlds.new("w")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.33, 0.38, 0.45, 1)
    for name, loc, energy in (("key", (60, -120, 80), 60000), ("fill", (-110, -60, 20), 22000), ("back", (0, 130, 60), 30000)):
        light = bpy.data.objects.new(name, bpy.data.lights.new(name, "POINT"))
        light.data.energy = energy
        light.location = loc
        scene.collection.objects.link(light)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = 150
    scene.collection.objects.link(cam)
    scene.camera = cam
    os.makedirs(lib.RENDER_DIR, exist_ok=True)
    centre = Vector((0, 0, -18))
    for label, yaw in (("face", 0), ("trois-quarts", 35), ("dos", 180)):
        yr = math.radians(yaw)
        cam.location = centre + Vector((math.sin(yr), -math.cos(yr), 0.15)) * 300
        cam.rotation_euler = (centre - cam.location).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = os.path.join(lib.RENDER_DIR, f"dragon-body-{label}.png")
        bpy.ops.render.render(write_still=True)
        print("RENDER", scene.render.filepath)

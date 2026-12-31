"""Genere la tete du skin camera "grenouille" avec Blender, sans modelisation manuelle.

Meme methode que le dragon : un maillage continu dessine coupe par coupe (`camskin_lib.build_lofted_head`), machoire sur
un os, couleurs par sommet, cles de forme nommees comme les blendshapes MediaPipe.

Dessin : batracien dur a cuire. Tete large et plate, bouche immense aux coins tombants, gros yeux d'ambre a pupille
horizontale sous des paupieres lourdes et inclinees (elles suivent aussi les sourcils), peau verruqueuse vert sombre,
bande noire derriere l'oeil, gorge jaune pale qui se gonfle avec les joues.

    blender -b -P scripts/blender/make_frog.py -- [--render DOSSIER] [--hide PREFIXE] [--sortie DOSSIER]
"""
import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import kdtree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import camskin_lib as lib  # noqa: E402
from camskin_lib import Vector, add_ellipsoid, add_tube, smoothstep  # noqa: E402

random.seed(11)
lib.init_scene({
    "peau": ((1.0, 1.0, 1.0), 0.38),
    "bouche": ((1.0, 1.0, 1.0), 0.45),
    "langue": ((1.0, 1.0, 1.0), 0.35),
    "gorge": ((0.012, 0.003, 0.004), 0.8),
    "oeil": ((1.0, 1.0, 1.0), 0.12),
    "pupille": ((0.004, 0.004, 0.005), 0.08),
    "narine": ((0.012, 0.014, 0.008), 0.7),
})
MOSS, NIGHT, LIME = Vector((0.060, 0.130, 0.028)), Vector((0.010, 0.022, 0.012)), Vector((0.210, 0.290, 0.045))
THROAT, LIP = Vector((0.52, 0.44, 0.055)), Vector((0.46, 0.20, 0.035))
OCHRE = Vector((0.42, 0.135, 0.022))


def reads_colour(name):
    mat = lib.M[name]
    node = mat.node_tree.nodes.new("ShaderNodeVertexColor")
    node.layer_name = "Col"
    mat.node_tree.links.new(node.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])


for name in ("bouche", "langue", "oeil"):
    reads_colour(name)


def ring(z, wu, cyu, hu, ym, hd, tuck=0.03):
    return dict(z=z, wu=wu, cyu=cyu, hu=hu, ym=ym, hd=hd, tuck=tuck)


# Coupes, de la nuque au bout du museau. La ligne de bouche plonge vers les commissures : moue permanente.
RINGS = [
    ring(-12.5, 7.5, 1.5, 4.0, -4.0, 7.0, 0.22),
    ring(-10.0, 13.4, 0.8, 7.0, -6.4, 9.0, 0.12),
    ring(-6.5, 17.0, 0.6, 8.8, -8.2, 10.0, 0.06),
    ring(-2.5, 18.6, 0.4, 9.3, -9.2, 10.4, 0.03),
    ring(0.5, 18.2, 0.0, 9.0, -7.9, 11.6, 0.02),
    ring(3.5, 17.0, -0.4, 8.2, -6.6, 12.2, 0.02),
    ring(6.5, 15.0, -0.9, 7.1, -5.8, 11.4, 0.02),
    ring(9.0, 12.4, -1.5, 5.8, -5.4, 9.4),
    ring(11.2, 9.2, -2.1, 4.4, -5.2, 6.8),
    ring(12.9, 5.8, -3.0, 2.6, -5.1, 4.2),
    ring(13.9, 3.0, -3.4, 1.8, -5.1, 2.4),
]
COMMISSURE = 3
TIP_Z = 14.5
JAW_PIVOT = (0.0, -7.6, -8.0)
Z_C = RINGS[COMMISSURE]["z"]
EYE = {s: Vector((s * 11.2, 4.6, 4.2)) for s in (1, -1)}
NOSTRIL = {s: Vector((s * 2.5, 0.6, 11.9)) for s in (1, -1)}


def mouth_y(z):
    return lib.ring_at(RINGS, z)["ym"]


def lip_x(z):
    return lib.lip_width(lib.ring_at(RINGS, z))


def gauss(d, sigma):
    return math.exp(-(d / sigma) ** 2)


def mottle(p):
    return (math.sin(p.x * 1.7 + p.z * 2.3) * math.sin(p.y * 2.1 - p.z * 1.3) * math.sin(p.x * 0.9 + p.y * 1.5) + 1) / 2


WAVES = [(Vector((math.sin(k * 2.1), math.cos(k * 1.3), math.sin(k * 3.7 + 1))).normalized() * (0.45 + 0.16 * k), k * 1.9) for k in range(5)]


def patches(p):
    q = Vector((abs(p.x), p.y, p.z))
    return sum(math.sin(q.dot(w) + f) for w, f in WAVES) / 5


skull = lib.build_lofted_head("Crane", RINGS, COMMISSURE, ["peau", "bouche", "peau", "gorge"], back_pole=(0, 0.5, -14.0),
                              tip_z=TIP_Z, inset=0.35, palate=3.0, floor=2.6, tip_drop=0.15)
inner = lib.group_weights(skull, "inner")
jaw_w = lib.group_weights(skull, "Jaw")


def ridge(side):
    """Pli dorsal : de l'arcade a la nuque."""
    return [Vector((side * 12.0, 7.5, -2.0)), Vector((side * 14.0, 5.0, -5.5)), Vector((side * 12.5, 1.5, -9.5))]


def snout_edge(side):
    """Arete de l'oeil a la narine."""
    return [Vector((side * 5.6, 4.6, 6.5)), Vector((side * 4.0, 1.4, 10.0)), Vector((side * 2.6, -0.8, 12.4))]


def relief(p, n):
    d = 0.0
    for s in (1, -1):
        if p.x * s < -2:
            continue
        d += 2.2 * gauss((p - (EYE[s] + Vector((-s * 1.0, 1.5, -3.5)))).length, 5.5)       # socle de l'oeil
        d += 0.9 * gauss(lib.dist_to_polyline(p, ridge(s)), 1.5)
        d += 0.9 * gauss(lib.dist_to_polyline(p, snout_edge(s)), 1.3)
        d += 0.8 * gauss((p - NOSTRIL[s]).length, 1.5) - 0.9 * gauss((p - NOSTRIL[s]).length, 0.6)
        d += 1.3 * gauss((p - Vector((s * 16.2, -3.0, -5.5))).length, 3.0)          # tympan bombe
        d -= 0.9 * gauss((p - Vector((s * 16.2, -3.0, -5.5))).length, 1.5)
        # Bajoue : pli lourd qui pend au coin de la bouche.
        d += 1.2 * gauss((p - Vector((s * 17.6, -10.6, -1.8))).length, 2.8)
    # Rides du front, serrees entre les yeux.
    if p.y > 0:
        d += 0.32 * math.cos((p.z + 0.05 * p.x * p.x) * 2.6) * gauss(p.x, 4.6) * gauss(p.z - 4.5, 4.0)
    if p.z > Z_C + 0.5:  # levres epaisses
        d += 0.75 * gauss(abs(p.y - mouth_y(p.z)) - 0.8, 0.8) * smoothstep(Z_C + 0.5, Z_C + 4, p.z)
        d -= 0.35 * gauss(p.y - mouth_y(p.z) - 2.6, 0.7) * smoothstep(Z_C + 0.5, Z_C + 4, p.z)
    # Plis de la gorge.
    if p.y < mouth_y(p.z) - 3.5:
        d += 0.16 * math.sin((p.y - 0.02 * p.x * p.x) * 1.15) * smoothstep(mouth_y(p.z) - 3.5, mouth_y(p.z) - 5.5, p.y)
    return d


lib.sculpt(skull, relief, skip=inner)


def skin_colour(p, n):
    c = MOSS.lerp(LIME, smoothstep(-0.15, 0.55, patches(p)) * 0.75)
    c = c.lerp(NIGHT, 0.75 * smoothstep(0.10, 0.45, patches(p * 1.9 + Vector((3, 1, 2)))) * smoothstep(-5.0, 0.0, p.y))
    c = c.lerp(OCHRE * (0.7 + 0.5 * mottle(p)), 0.60 * smoothstep(0.5, 5.5, p.y) * smoothstep(-0.35, 0.25, patches(p * 1.3)))
    # Bande sombre : museau, oeil, tympan.
    for s in (1, -1):
        if p.x * s > 0:
            band = [Vector((s * 3.0, -0.6, 12.6)), Vector((s * 8.5, 1.5, 8.5)), Vector((s * 15.0, 0.0, 0.5)), Vector((s * 16.6, -4.0, -6.0))]
            c = c.lerp(NIGHT, 0.85 * gauss(lib.dist_to_polyline(p, band), 1.5))
            c = c.lerp(LIME * 1.15, 0.8 * gauss(lib.dist_to_polyline(p, ridge(s)), 0.9))
    y = mouth_y(p.z)
    under = smoothstep(y - 0.5, y - 2.6, p.y)
    c = c.lerp(THROAT * (0.92 + 0.16 * mottle(p * 0.6)), 0.95 * under)
    if p.z > Z_C - 1:
        c = c.lerp(LIP, 0.85 * gauss(p.y - y + 0.2, 1.0))
        c = c.lerp(NIGHT, 0.55 * gauss(p.y - y, 0.28))
    return tuple(c * (0.82 + 0.36 * mottle(p)))


def flesh(p, n=None):
    c = Vector((0.018, 0.004, 0.006)).lerp(Vector((0.42, 0.085, 0.085)), smoothstep(-1.5, 11.0, p.z) ** 1.2)
    return tuple(c * (0.75 + 0.4 * mottle(p)))


order = iter(range(len(skull.data.vertices)))
lib.paint(skull, lambda p, n: flesh(p) if inner[next(order)] > 0.5 else skin_colour(p, n), "peau")
rig = lib.make_rig(JAW_PIVOT)
lib.skin(skull, rig)

# --- Yeux : globe d'ambre, pupille horizontale, paupiere superieure lourde et inclinee, poche en dessous --------------
GLOBE, LID = 4.9, 5.5
OPEN, TILT, POUCH = 1.9, 0.20, -2.4  # hauteur du bord de la paupiere, inclinaison (plus basse cote nez), bord du bas


def eye(side):
    tag = "G" if side < 0 else "D"
    word = "Left" if side > 0 else "Right"
    centre = EYE[side]
    node = lib.add_empty(f"Eye{word}", tuple(centre))
    globe = add_ellipsoid(f"Globe{tag}", tuple(centre), (GLOBE,) * 3, ["oeil"], parent=node, origin=tuple(centre), segments=64, rings=40)
    axis = Vector((side * -0.03, 0.0, 1.0)).normalized()

    def iris(p, n):  # `p` est relatif au centre du globe
        d = p.normalized()
        off = math.acos(max(-1, min(1, d.dot(axis))))
        around = math.atan2(d.y, d.x - axis.x)
        fibre = 0.75 + 0.25 * math.sin(around * 23 + 3 * math.sin(off * 9))
        gold = Vector((0.95, 0.42, 0.03)).lerp(Vector((0.60, 0.10, 0.01)), smoothstep(0.25, 0.75, off)) * fibre
        c = gold.lerp(Vector((0.02, 0.012, 0.006)), smoothstep(0.78, 0.90, off))
        return tuple(c.lerp(Vector((0.13, 0.085, 0.03)), smoothstep(0.92, 1.05, off)))
    lib.paint(globe, iris)
    add_ellipsoid(f"Pupille{tag}", tuple(centre + axis * (GLOBE - 0.62)), (2.0, 1.05, 0.75), ["pupille"], parent=node, origin=tuple(centre))
    # Socle : raccorde l'oeil au crane.
    socket = add_ellipsoid(f"Socle{tag}", tuple(centre + Vector((-side * 0.2, -0.9, -1.5))), (5.9, 5.7, 5.7), ["peau"])
    lib.paint(socket, skin_colour)

    def lid(name, keep, keys):
        """Paupiere : sphere dont un cote est rabattu sur la ligne `keep(x, ...)` ; une cle = une autre ligne."""
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=40, v_segments=28, radius=1.0)
        line = keep
        full = [Vector((v.co.x, v.co.z, -v.co.y)) for v in bm.verts]
        thick = LID if keep is upper else LID - 0.12

        def shape(q, *args):
            p = q * thick
            y = line(p, *args)
            y = max(p.y, y) if keep is upper else min(p.y, y)
            # Bord epais : la paupiere garde son rayon jusqu'a la ligne, puis se replie vers le globe.
            return Vector((p.x, y, p.z)) if abs(y - p.y) < 1e-6 else Vector((p.x * 0.985, y, p.z * 0.985))
        for v, q in zip(bm.verts, full):
            v.co = centre + shape(q)
        obj = lib.make_object(f"{name}{tag}", bm, ["peau"], origin=tuple(centre))
        edge = lambda p: abs(p.y - keep(p))
        lib.paint(obj, lambda p, n: tuple(LIME.lerp(OCHRE, 0.55 + 0.45 * gauss(edge(p), 1.6)).lerp(NIGHT, 0.45 * gauss(edge(p), 0.16)) * (0.75 + 0.4 * mottle(p))))
        obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
        obj.shape_key_add(name="Basis")
        for key, args in keys.items():
            block = obj.shape_key_add(name=key)
            for i, q in enumerate(full):
                block.data[i].co = lib.to_blender(shape(q, *args))
            block.value = 0.0
        return obj

    # Bord des paupieres : en amande, les deux se rejoignent aux coins de l'oeil.
    corner = lambda p: smoothstep(0.62, 1.0, abs(p.x) / GLOBE)

    def upper(p, height=OPEN, tilt=TILT):
        y = height + tilt * p.x * side
        return y + (min(y, -0.6) - y) * corner(p)

    def lower(p, height=POUCH):
        return height + (-0.75 - height) * corner(p) if height < -0.75 else height
    lid("Paupiere", upper, {f"eyeBlink{word}": (POUCH - 0.25, 0.0), f"browDown{word}": (OPEN - 0.9, TILT + 0.16), f"eyeWide{word}": (OPEN + 1.0, TILT - 0.06),
                            "browInnerUp": (OPEN + 0.5, TILT - 0.22), f"browOuterUp{word}": (OPEN + 0.6, TILT + 0.08)})
    lid("Poche", lower, {f"eyeSquint{word}": (POUCH + 1.5,), f"cheekSquint{word}": (POUCH + 0.9,)})


for side in (1, -1):
    eye(side)

# --- Narines, verrues ------------------------------------------------------------------------------------------------
nostrils = []
NOSE = {}
for s in (1, -1):
    near = min(skull.data.vertices, key=lambda v, s=s: (lib.gltf_co(v.co) - NOSTRIL[s]).length)
    NOSE[s] = lib.gltf_co(near.co) + lib.gltf_co(near.normal) * 0.02
    nostrils.append((s, add_ellipsoid(f"Narine{'G' if s < 0 else 'D'}", tuple(NOSE[s]), (0.80, 0.42, 0.42), ["narine"], rot=(-20, s * 35, s * -25))))
bpy.context.view_layer.update()
warts = []
candidates = [v for v in skull.data.vertices if inner[v.index] < 0.01 and jaw_w[v.index] < 0.02]
placed = []
while len(placed) < 150:
    v = random.choice(candidates)
    p, n = lib.gltf_co(v.co), lib.gltf_co(v.normal)
    if p.y < mouth_y(p.z) + 2.2 or p.z > 11.5 or any((p - q).length < 1.15 for q in placed) or any((p - EYE[s]).length < 6.4 for s in (1, -1)):
        continue
    placed.append(p)
    r = random.uniform(0.32, 0.62) * (1.5 if random.random() < 0.16 else 1.0)
    warts.append(add_ellipsoid("verrue", tuple(p - n * r * 0.62), (r * 1.15, r * 1.15, r * 1.15), ["peau"], segments=10, rings=7))
warts = lib.join_objects(warts, "Verrues")
lib.paint(warts, lambda p, n: tuple(Vector(skin_colour(p, n)).lerp(LIME, 0.28)))

# --- Gueule : langue epaisse, gencives lisses, gosier -----------------------------------------------------------------
TONGUE_Y = -8.9
TONGUE = [(-4.0, 5.5), (-1.0, 7.4), (2.0, 7.8), (5.0, 7.0), (7.4, 5.6), (9.2, 4.0), (10.4, 2.3), (11.0, 0.8)]
tongue = add_tube("Langue", [Vector((0, TONGUE_Y, z)) for z, _ in TONGUE], [w for _, w in TONGUE], ["langue"], segments=30)
for v in tongue.data.vertices:
    g = lib.gltf_co(v.co)
    up = (g.y - TONGUE_Y) * 0.34
    if up > 0:
        up += -0.28 * math.exp(-(g.x / 0.7) ** 2) + 0.06 * math.sin(g.z * 2.7 + g.x * 2.1) * math.sin(g.x * 2.3 + 1)
    v.co = lib.blender_co(Vector((g.x, TONGUE_Y + 0.10 * (g.z + 2) + up, g.z)))
tongue.data.polygons.foreach_set("use_smooth", [True] * len(tongue.data.polygons))
lib.paint(tongue, lambda p, n: tuple(Vector((0.05, 0.010, 0.014)).lerp(Vector((0.50, 0.130, 0.140)), smoothstep(-2.0, 9.0, p.z)) * (0.75 + 0.35 * mottle(p * 1.4)) * (0.72 + 0.28 * smoothstep(0.0, 1.0, abs(p.x)))))
lib.skin(tongue, rig, "Jaw")


def skinned(obj, jaw):
    for group, values in (("Jaw", jaw), ("Head", [1 - w for w in jaw])):
        vg = obj.vertex_groups.new(name=group)
        for index, w in enumerate(values):
            if w > 0:
                vg.add([index], w, "REPLACE")
    obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
    lib.skin(obj, rig)


# Joues : chair tendue entre les machoires au coin de la bouche ; gosier : voile noir du palais au plancher (cf. dragon).
bm, jaw = bmesh.new(), []
for s in (1, -1):
    columns = []
    for i in range(7):
        z = Z_C + 7.5 * i / 6
        hinge = smoothstep(Z_C - 8.5, Z_C + 2.0, z)
        column = []
        for t in ((0.0, 1.0) if i == 6 else (0.0, 0.5, 1.0)):
            column.append(bm.verts.new(Vector((s * (lip_x(z) - 1.5), mouth_y(z) + 0.2 - 0.6 * t, z))))
            jaw.append(t * hinge)
        columns.append(column)
    for a, b in zip(columns, columns[1:]):
        if len(b) == 3:
            bm.faces.new((a[0], b[0], b[1], a[1]))
            bm.faces.new((a[1], b[1], b[2], a[2]))
        else:
            bm.faces.new((a[0], b[0], a[1]))
            bm.faces.new((a[1], b[1], a[2]))
cheeks = lib.make_object("Joues", bm, ["bouche"])
lib.paint(cheeks, flesh)
skinned(cheeks, jaw)
bm, jaw, grid = bmesh.new(), [], []
for f, z in [(-1, Z_C - 1.0), (-1, 1.0)] + [(i / 6 - 1, 3.0 - 3.0 * (1 - (i / 6 - 1) ** 2)) for i in range(13)] + [(1, 1.0), (1, Z_C - 1.0)]:
    hinge = smoothstep(Z_C - 8.5, Z_C + 2.0, z)
    bulge = math.sqrt(1 - 0.6 * f * f)
    column = []
    for t in (0.0, 0.25, 0.5, 0.75, 1.0):
        top, bottom = mouth_y(z) + 3.6 * bulge, mouth_y(z) - 3.0 * bulge
        column.append(bm.verts.new(Vector((f * (lip_x(z) - 2.1), top + (bottom - top) * t, z - 1.2 * math.sin(math.pi * t)))))
        jaw.append(t * hinge)
    grid.append(column)
for a, b in zip(grid, grid[1:]):
    for k in range(4):
        bm.faces.new((a[k], b[k], b[k + 1], a[k + 1]))
skinned(lib.make_object("Gosier", bm, ["gorge"]), jaw)

# --- Cles de forme ----------------------------------------------------------------------------------------------------
TAGS = {"jaw": jaw_w, "inner": inner}
CORNER = {s: Vector((s * lip_x(Z_C + 0.5), mouth_y(Z_C + 0.5), Z_C + 0.5)) for s in (1, -1)}


def key(name, move):
    lib.add_weighted_key(skull, name, lambda p, tag: p + move(p, tag), TAGS)


def front(p, lo, hi):
    return smoothstep(lo, hi, p.z)


def outer_lip(p, tag, upper, reach=3.4):
    # Le bord avant du palais suit la levre, sinon sa chair ressort au milieu.
    if (tag["inner"] > 0.5 and p.z < 11) or p.z < Z_C or (tag["jaw"] < 0.5) != upper:
        return 0.0
    return max(0.0, 1 - abs(p.y - mouth_y(p.z)) / reach) ** 2


for s, word in ((1, "Left"), (-1, "Right")):
    c = CORNER[s]
    one_side = lambda p, s=s: smoothstep(-3.0, 3.0, p.x * s)
    key(f"mouthSmile{word}", lambda p, tag, c=c, s=s: Vector((s * 1.0, 5.6, -1.2)) * gauss((p - c).length, 7.0))
    key(f"mouthFrown{word}", lambda p, tag, c=c, s=s: Vector((0, -2.8, 0.4)) * gauss((p - c).length, 5.5))
    key(f"mouthStretch{word}", lambda p, tag, c=c, s=s: Vector((s * 1.1, -0.5, -1.0)) * gauss((p - c).length, 5.0))
    key(f"mouthUpperUp{word}", lambda p, tag, f=one_side: Vector((0, 1.5, 0.1)) * outer_lip(p, tag, True) * f(p) * front(p, Z_C + 1, Z_C + 6))
    key(f"mouthLowerDown{word}", lambda p, tag, f=one_side: Vector((0, -1.3, 0.1)) * outer_lip(p, tag, False, 2.8) * f(p) * front(p, Z_C + 1, Z_C + 6))
    n = NOSTRIL[s]
    key(f"noseSneer{word}", lambda p, tag, n=n, s=s, f=one_side: Vector((s * 0.3, 0.9, -0.4)) * gauss((p - n).length, 2.8) + Vector((0, 0.8, 0)) * outer_lip(p, tag, True, 4.5) * f(p) * front(p, 6, 12))
    key(f"mouth{word}", lambda p, tag, s=s: Vector((s * 1.5, 0, 0)) * front(p, 3, 13) * (0.0 if tag["inner"] > 0.5 and p.z < 3 else 1.0))
    key(f"jaw{word}", lambda p, tag, s=s: Vector((s * 1.8, 0, 0)) * tag["jaw"] * front(p, Z_C - 2, 12))
    key(f"browDown{word}", lambda p, tag, s=s: Vector((-s * 0.3, -0.9, 0.3)) * gauss((p - (EYE[s] + Vector((-s * 3.5, 1.0, 1.0)))).length, 3.0))
key("jawForward", lambda p, tag: Vector((0, 0, 1.4)) * tag["jaw"] * front(p, Z_C - 2, 5))
# Joues gonflees : le sac de la gorge enfle, comme une grenouille qui chante.
key("cheekPuff", lambda p, tag: (Vector((p.x * 0.28, -3.6, 1.6)) * gauss((p - Vector((0, -15.0, 6.0))).length, 10.0) * smoothstep(-0.8, -4.0, p.y - mouth_y(p.z))
                                 + Vector((math.copysign(1.5, p.x), 0, 0)) * gauss((Vector((abs(p.x), p.y, p.z)) - Vector((16.5, -9.5, -1.0))).length, 4.5)) * (0.0 if tag["inner"] > 0.5 else 1.0))
# Moue : la bouche ne peut pas retrecir (elle fait toute la tete) ; le milieu des levres avance et s'epaissit, bouche fermee.
key("mouthPucker", lambda p, tag: Vector((-p.x * 0.30, (p.y - mouth_y(p.z)) * 0.9, 4.2)) * math.exp(-(p.x / 4.2) ** 2) * front(p, 7, 12)
    * max(outer_lip(p, tag, True, 5.0), outer_lip(p, tag, False, 5.0)))
key("mouthFunnel", lambda p, tag: Vector((-p.x * 0.12, (0.7 if tag["jaw"] < 0.5 else -0.7), 0.8)) * front(p, 4, 12) * max(outer_lip(p, tag, True), outer_lip(p, tag, False)))
# Respiration : la gorge bat doucement, les narines s'ouvrent.
key("nostrilBreath", lambda p, tag: Vector((0, -0.9, 0.5)) * gauss((p - Vector((0, -14.0, 9.0))).length, 7.0) * smoothstep(-0.8, -3.0, p.y - mouth_y(p.z))
    + Vector((0, 0.2, 0.1)) * max(gauss((p - NOSTRIL[s]).length, 1.6) for s in (1, -1)))
for s, nostril in nostrils:
    c = NOSE[s]
    lib.add_shape_key(nostril, "nostrilBreath", lambda p, c=c: c + (p - c) * 1.25 + Vector((0, 0.2, 0.1)))
    lib.add_shape_key(nostril, f"noseSneer{'Left' if s > 0 else 'Right'}", lambda p, c=c, s=s: c + (p - c) * 1.5 + Vector((s * 0.3, 0.9, -0.4)))

def follow(obj):
    """Une piece posee sur la peau se deplace avec elle : chaque ile de sommets prend le mouvement du point le plus proche."""
    tree = kdtree.KDTree(len(skull.data.vertices))
    for v in skull.data.vertices:
        if inner[v.index] < 0.5:
            tree.insert(v.co, v.index)
    tree.balance()
    mesh = bmesh.new()
    mesh.from_mesh(obj.data)
    mesh.verts.ensure_lookup_table()
    seen, islands = set(), []
    for v in mesh.verts:
        if v.index in seen:
            continue
        stack, island = [v], []
        seen.add(v.index)
        while stack:
            w = stack.pop()
            island.append(w.index)
            for e in w.link_edges:
                o = e.other_vert(w)
                if o.index not in seen:
                    seen.add(o.index)
                    stack.append(o)
        middle = sum((mesh.verts[i].co for i in island), Vector()) / len(island)
        islands.append((island, tree.find(obj.matrix_world @ middle)[1]))
    mesh.free()
    blocks = skull.data.shape_keys.key_blocks
    if not obj.data.shape_keys:
        obj.shape_key_add(name="Basis")
    base = obj.data.shape_keys.key_blocks["Basis"]
    for source in blocks[1:]:
        moves = [(island, source.data[near].co - blocks[0].data[near].co) for island, near in islands]
        if source.name in obj.data.shape_keys.key_blocks or max(m.length for _, m in moves) < 0.02:
            continue
        block = obj.shape_key_add(name=source.name)
        for island, move in moves:
            for i in island:
                block.data[i].co = base.data[i].co + move
        block.value = 0.0


for piece in [warts] + [n for _, n in nostrils]:
    follow(piece)

OUT_DIR = sys.argv[sys.argv.index("--sortie") + 1] if "--sortie" in sys.argv else os.path.join(lib.ROOT, "assets", "camskin", "skins", "frog")
lib.export_glb(OUT_DIR, "frog.glb")
lib.render_previews("frog", lambda deg: lib.set_jaw(rig, deg), jaw_deg=22, dist=95, views=(("face", 0, 0, 0), ("trois-quarts", 38, 8, 0), ("gueule", 12, -8, 24), ("profil", 88, 0, 0)))

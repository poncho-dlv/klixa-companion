"""Genere le skin camera "dragon" (masque de tete complet) avec Blender, sans modelisation manuelle.

Tete en UN maillage continu, dessine coupe par coupe puis lisse par subdivision (cf. camskin_lib,
`build_lofted_head`) : vraie gueule (levres, commissures qui s'etirent, palais, plancher, gorge, deux
rangees de dents, langue), machoire sur un os, reliefs modeles par deplacement, couleur peinte par sommet
et cles de forme nommees comme les blendshapes MediaPipe (bouche, babines, sourcils, joues, nez).

Dessin : grand dragon de fantasy, cendre presque noire et rouge. Tete haute en coin, museau profond au bout crochu, gueule aux
coins tombants, arcades massives, grandes cornes ivoire couchees vers l'arriere, criniere d'epines, barbe
de piques sous le menton, dents serrees autour du museau, gosier noir.

Usage (Blender 4.x / 5.x) :
    blender -b -P scripts/blender/make_dragon.py -- [--render DOSSIER] [--hide PREFIXE] [--sortie DOSSIER]

Reperes (cm, repere "visage canonique" MediaPipe) : bouche de la personne vers y=-6,2, bout du nez vers
y=-3,4 ; la tete couvre cheveux, casque et haut du cou.
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import camskin_lib as lib  # noqa: E402
from camskin_lib import Vector, add_ellipsoid, add_tube, bezier, smoothstep  # noqa: E402

lib.init_scene({
    "peau": ((1.0, 1.0, 1.0), 0.55),  # couleur peinte par sommet (voir `skin_colour`)
    "peau_sombre": ((0.03, 0.02, 0.018), 0.6),
    "bouche": ((1.0, 1.0, 1.0), 0.62),
    "gorge": ((0.006, 0.002, 0.002), 0.8),
    "langue": ((1.0, 1.0, 1.0), 0.55),
    "oeil": ((0.95, 0.3, 0.02), 0.2),
    "pupille": ((0.01, 0.01, 0.01), 0.1),
    "corne": ((0.085, 0.055, 0.038), 0.5),
    "corne_claire": ((1.0, 1.0, 1.0), 0.55),
    "dent": ((1.0, 1.0, 1.0), 0.3),
})
RED = Vector((0.3, 0.045, 0.022))
DARK = Vector((0.035, 0.014, 0.012))
GOLD = Vector((0.62, 0.38, 0.14))
# Robe : cendre presque noire, rouge en accents sur la face, dessous gris brun.
CINDER, BLOOD, ASH = Vector((0.030, 0.023, 0.022)), Vector((0.25, 0.030, 0.015)), Vector((0.17, 0.115, 0.075))
# Interieur de la gueule : chair sombre a l'avant, noire vers le gosier.
FLESH, ABYSS = Vector((0.20, 0.022, 0.024)), Vector((0.006, 0.002, 0.002))

# --- Coupes de la tete, de la nuque au bout du museau --------------------------------------
# z : profondeur ; wu : demi-largeur du crane ; cyu / hu : centre et hauteur de l'arc superieur (sommet a
# cyu + hu) ; ym : ligne de la bouche ; hd : hauteur de la machoire sous cette ligne ; tuck : retrecissement
# du crane jusqu'a la levre (0 = la levre est le point le plus large, comme sur le museau).
# La ligne de bouche dessine une moue : haute au bout du museau, elle tombe vers les commissures.


def muzzle(z, wu, top, ym, hd):
    return dict(z=z, wu=wu, cyu=ym, hu=top - ym, ym=ym, hd=hd, tuck=0.0)


RINGS = [
    dict(z=-12.5, wu=6.0, cyu=5.0, hu=5.0, ym=-1.0, hd=4.0, tuck=0.30),
    dict(z=-10.5, wu=10.8, cyu=4.5, hu=8.6, ym=-3.2, hd=5.5, tuck=0.22),
    dict(z=-7.5, wu=13.0, cyu=4.0, hu=10.8, ym=-5.4, hd=5.6, tuck=0.18),
    dict(z=-4.0, wu=13.4, cyu=4.0, hu=11.4, ym=-6.9, hd=5.2, tuck=0.18),
    dict(z=-1.0, wu=12.6, cyu=4.5, hu=10.8, ym=-7.6, hd=4.6, tuck=0.22),  # commissure : coin de gueule bas
    dict(z=2.0, wu=11.2, cyu=4.5, hu=9.8, ym=-7.3, hd=5.0, tuck=0.28),
    dict(z=5.0, wu=9.6, cyu=3.2, hu=8.8, ym=-6.9, hd=5.2, tuck=0.30),
    dict(z=7.5, wu=8.0, cyu=0.5, hu=7.0, ym=-6.6, hd=5.0, tuck=0.16),
    dict(z=10.0, wu=7.2, cyu=-2.5, hu=7.6, ym=-6.4, hd=4.7, tuck=0.06),
    # Museau : profond, en coin, qui s'abaisse vers un bout crochu.
    muzzle(13.0, 6.8, 4.2, -6.2, 4.4),
    muzzle(16.0, 6.5, 3.7, -6.1, 4.0),
    muzzle(19.0, 6.0, 3.3, -5.9, 3.6),
    muzzle(21.5, 5.3, 2.9, -5.7, 3.1),
    muzzle(23.3, 4.2, 1.9, -5.6, 2.5),
    muzzle(24.6, 2.4, -0.6, -5.6, 1.5),
]
COMMISSURE = 4
TIP_Z = 25.3
INSET = 1.0  # retrait de la machoire inferieure sous la levre superieure (les crocs du haut la chevauchent)
JAW_PIVOT = (0.0, -6.6, -7.5)
Z_C = RINGS[COMMISSURE]["z"]


def mouth_y(z):
    return lib.ring_at(RINGS, z)["ym"]


def top_y(z):
    return lib.ring_upper(lib.ring_at(RINGS, z), 0)[1]


def upper_point(z, t, side=1):
    """Point de la surface superieure a la profondeur z (t=0 sommet, t=1 levre)."""
    x, y = lib.ring_upper(lib.ring_at(RINGS, z), t)
    return Vector((side * x, y, z))


def lower_point(z, t, side=1):
    """Point de la surface de la machoire inferieure (t=0 levre, t=1 dessous du menton)."""
    x, y = lib.ring_lower(lib.ring_at(RINGS, z), t, INSET if z > Z_C + 4 else 0.0)
    return Vector((side * x, y, z))


def lip_x(z):
    return lib.lip_width(lib.ring_at(RINGS, z))


skull = lib.build_lofted_head("Crane", RINGS, COMMISSURE, ["peau", "bouche", "peau", "gorge"],
                              back_pole=(0, 4.5, -13.6), tip_z=TIP_Z, inset=INSET, tip_drop=0.8)
inner = lib.group_weights(skull, "inner")
jaw_w = lib.group_weights(skull, "Jaw")

# --- Reliefs : deplacement le long de la normale ---------------------------------------------
EYE_Z, EYE_T = 5.2, 0.52
EYE = {side: upper_point(EYE_Z, EYE_T, side) for side in (1, -1)}
BROW = {side: [upper_point(9.0, 0.3, side), upper_point(6.6, 0.32, side), upper_point(3.6, 0.38, side), upper_point(0.6, 0.5, side)] for side in (1, -1)}
CHEEK = {side: [upper_point(7.0, 0.72, side), upper_point(3.0, 0.8, side), upper_point(-2.0, 0.84, side), upper_point(-7.0, 0.8, side)] for side in (1, -1)}
NASAL = [Vector((0, top_y(z), z)) for z in (9.5, 13.0, 16.5, 20.0, 22.5)]
NOSTRIL = {side: upper_point(22.6, 0.36, side) for side in (1, -1)}
# Arete du museau : du coin interieur de l'arcade jusqu'a la narine (profil anguleux, reptilien).
MUZZLE_EDGE = {side: [upper_point(z, 0.36, side) for z in (9.5, 12.5, 15.5, 18.5, 21.0)] for side in (1, -1)}
# Bajoue : pli de peau sous le coin de la gueule.
JOWL = {side: [lower_point(8.0, 0.25, side), lower_point(3.0, 0.3, side), lower_point(-2.0, 0.35, side)] for side in (1, -1)}


def gauss(d, sigma):
    return math.exp(-(d / sigma) ** 2)


def along(points, f):
    """Point a la fraction f (0..1) d'une ligne brisee, a pas egaux par segment."""
    f = max(0.0, min(0.9999, f)) * (len(points) - 1)
    i = int(f)
    return points[i].lerp(points[i + 1], f - i)


def relief(p, n):
    d = 0.0
    for side in (1, -1):
        if p.x * side < -1:
            continue
        d += 2.6 * gauss(lib.dist_to_polyline(p, BROW[side]), 1.5)   # arcade sourciliere massive
        d -= 1.7 * gauss((p - EYE[side]).length, 2.3)                # orbite creusee
        d += 1.6 * gauss(lib.dist_to_polyline(p, CHEEK[side]), 1.3)  # arete de pommette
        d += 0.8 * gauss(lib.dist_to_polyline(p, MUZZLE_EDGE[side]), 0.9)  # arete du museau
        d += 0.9 * gauss((p - NOSTRIL[side]).length, 1.3)            # bosse de narine
        d += 0.9 * gauss(lib.dist_to_polyline(p, JOWL[side]), 1.6)   # bajoue
    d += 0.8 * gauss(lib.dist_to_polyline(p, NASAL), 1.0)            # arete nasale
    # Levres : bourrelet le long de la fente (au-dessus pour la levre superieure, en dessous pour l'autre).
    if p.z > Z_C + 1:
        d += 0.45 * gauss(abs(p.y - mouth_y(p.z)) - 0.5, 0.6) * smoothstep(Z_C + 1, Z_C + 5, p.z)
    return d


lib.sculpt(skull, relief, skip=inner)


def mottle(p):
    """Bruit stable par sommet (taches), entre 0 et 1."""
    return (math.sin(p.x * 1.7 + p.z * 2.3) * math.sin(p.y * 2.1 - p.z * 1.3) * math.sin(p.x * 0.9 + p.y * 1.5) + 1) / 2


def base_colour(p, n):
    """Valeurs de la peau avant la robe : rouge profond, dos et sommet du crane presque noirs, dessous de la machoire dore, yeux cernes de sombre."""
    c = RED.copy()
    # Sombre sur le haut du crane et le dessus du museau (lumiere rasante : le relief ressort).
    top = max(smoothstep(4.0, 12.0, p.y), 0.55 * smoothstep(0.45, 0.9, n.y))
    c = c.lerp(DARK, min(1.0, 0.8 * top + 0.35 * smoothstep(2.0, -12.0, p.z) * smoothstep(0.0, 8.0, p.y)))
    under = smoothstep(0.15, 0.75, -n.y) * smoothstep(mouth_y(p.z) - 0.8, mouth_y(p.z) - 3.0, p.y)
    c = c.lerp(GOLD, 0.9 * under)
    eye = max(gauss((p - EYE[s]).length, 3.0) for s in (1, -1))
    c = c.lerp(DARK, 0.7 * eye)
    if p.z > Z_C:  # levres plus sombres
        c = c.lerp(DARK, 0.45 * gauss(p.y - mouth_y(p.z), 0.7))
    c = c * (0.78 + 0.44 * mottle(p))
    return min(1.0, c.x), min(1.0, c.y), min(1.0, c.z)


WAVES = [(Vector((math.sin(k * 2.1), math.cos(k * 1.3), math.sin(k * 3.7 + 1))).normalized() * (1.1 + 0.3 * k), k * 1.9) for k in range(5)]


def robe(p, n):
    """`base_colour` ramenee a la robe : rouge sur le museau, les pommettes et les arcades, cendre vers la nuque."""
    c = Vector(base_colour(p, n))
    light = max(c)
    gold = smoothstep(0.32, 0.55, c.y / max(c.x, 1e-4))
    patches = sum(math.sin(p.dot(w) * 0.32 + f) for w, f in WAVES) / 5
    warm = (0.30 + 0.70 * smoothstep(-8, 14, p.z)) * (0.25 + 0.75 * smoothstep(-0.3, 0.45, patches)) * smoothstep(-14, -4, p.y)
    c = CINDER.lerp(BLOOD, warm * (0.35 + 0.65 * smoothstep(0.05, 0.28, light)))
    return tuple(c.lerp(ASH * (0.55 + 0.8 * min(light, 0.6)), gold))


def flesh(p, n=None):
    """Chair de la gueule : s'assombrit vers le gosier, marbree."""
    return tuple(ABYSS.lerp(FLESH, smoothstep(0.5, 17.0, p.z) ** 1.3) * (0.7 + 0.5 * mottle(p)))


order = iter(range(len(skull.data.vertices)))
lib.paint(skull, lambda p, n: flesh(p) if inner[next(order)] > 0.5 else robe(p, n), "peau")


def reads_colour(name):
    """Le materiau lit la couleur par sommet (comme "peau")."""
    mat = lib.M[name]
    node = mat.node_tree.nodes.new("ShaderNodeVertexColor")
    node.layer_name = "Col"
    mat.node_tree.links.new(node.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])


reads_colour("bouche")
reads_colour("langue")
reads_colour("dent")
reads_colour("corne_claire")

rig = lib.make_rig(JAW_PIVOT)
lib.skin(skull, rig)

# --- Narines, yeux -----------------------------------------------------------------------------
nostrils = []
for side in (1, -1):
    c = NOSTRIL[side] + Vector((side * 0.15, 0.1, 0.3))
    nostrils.append((side, add_ellipsoid(f"Narine{'G' if side < 0 else 'D'}", tuple(c), (0.6, 0.3, 0.5), ["peau_sombre"], rot=(-35, side * 40, side * -30))))
    e = EYE[side]
    lid = lib.build_eye(side, pos=(abs(e.x) - 1.0, e.y - 0.7, e.z - 0.8), globe_dz=0.0, globe_r=1.75, globe_mat="oeil",
                  pupil=((0.2, 0.9, 0.16), 1.66, "pupille"), lid_radius=2.12, lid_open_cut=0.75, gaze=(0.6, 0.1, 1.0))
    lib.paint(lid, lambda p, n: tuple(CINDER.lerp(BLOOD, 0.25)))

# --- Pieces rigides : cones courbes, fusionnes en quelques objets (peu de maillages a dessiner) ----
static, on_jaw, teeth_up, teeth_low = [], [], [], []


def spike(bucket, base, tip, radius, bend=(0, 0.5, 0), steps=7, mat="corne", segments=8):
    base, tip = Vector(base), Vector(tip)
    mid = (base + tip) / 2 + Vector(bend)
    bucket.append(add_tube("pic", bezier(base, mid, tip, steps), [radius * (1 - i / (steps - 1)) ** 0.9 + 0.03 for i in range(steps)], [mat], segments=segments))


def jaw_line(inset, rise, steps=60):
    """Bord de la gueule, d'un coin a l'autre en passant par le bout du museau (cote +X d'abord)."""
    half = []
    for i in range(steps + 1):
        z = 5.2 + (23.2 - 5.2) * i / steps
        half.append(Vector((lip_x(z) - inset, mouth_y(z) + rise, z)))
    corner = half[-1]
    for i in range(1, 13):  # arrondi du bout
        a = math.pi / 2 * i / 12
        half.append(Vector((corner.x * math.cos(a), corner.y - 0.35 * math.sin(a), corner.z + (TIP_Z - 0.55 - inset * 0.6 - corner.z) * math.sin(a))))
    return half + [Vector((-p.x, p.y, p.z)) for p in reversed(half[:-1])]


def fang_size(f, canines):
    """Longueur (cm) d'une dent a la fraction `f` du coin (0) au bout du museau (1) : petites au fond, crocs a l'avant."""
    size = 0.75 + 0.75 * smoothstep(0.0, 0.7, f)
    return size + max(extra * gauss(f - at, 0.028) for at, extra in canines)


# Dents : au ras de la levre, serrees, tout autour du museau ; coniques, couchees vers l'exterieur et crochues vers
# l'arriere. Deux paires de crocs par machoire, decalees pour s'emboiter gueule fermee.
def row_of_teeth(bucket, line, up, canines, pitch, phase):
    lengths = [0.0]
    for a, b in zip(line, line[1:]):
        lengths.append(lengths[-1] + (b - a).length)
    total = lengths[-1]
    count = round(total / 2 / pitch)
    for side in (1, -1):
        for k in range(count):
            f = (k + phase) / count
            if f > 1.0 or (side < 0 and f > 0.999):
                continue
            at = f * total / 2
            i = max(n for n, l in enumerate(lengths) if l <= at + 1e-6)
            i = min(i, len(line) - 2)
            p = line[i].lerp(line[i + 1], (at - lengths[i]) / max(1e-6, lengths[i + 1] - lengths[i]))
            tangent = (line[i + 1] - line[i]).normalized()
            out = Vector((tangent.z, 0, -tangent.x)).normalized()
            if out.dot(Vector((p.x, 0, p.z - 5.0))) < 0:
                out = -out
            flip = Vector((side, 1, 1))
            size = fang_size(f, canines) * (1.0 if k % 2 else 0.78) * (1 + 0.10 * math.sin(k * 2.7 + side))
            radius = 0.30 + 0.115 * size
            direction = (Vector((0, up, 0)) + out * 0.34).normalized()
            hook = Vector((0, 0, -0.30)) - out * 0.22
            base = p - Vector((0, up, 0)) * 0.35
            tip = base + direction * (size + 0.35) + hook * size
            place = lambda v: Vector((v.x * flip.x, v.y, v.z))
            spike(bucket, place(base), place(tip), radius, bend=place(direction * 0.10 * size + out * 0.16 * size), steps=7, mat="dent", segments=9)


UPPER_LINE, LOWER_LINE = jaw_line(0.35, 0.15), jaw_line(INSET + 0.25, -0.55)
row_of_teeth(teeth_up, UPPER_LINE, -1, ((0.80, 2.5), (0.52, 1.3)), 1.22, 0.5)
row_of_teeth(teeth_low, LOWER_LINE, 1, ((0.86, 2.1), (0.62, 1.0)), 1.18, 0.95)


def ivory(p, n):
    """Ivoire, brunie a la racine."""
    root = smoothstep(0.2, 1.5, abs(p.y - mouth_y(min(p.z, TIP_Z))))
    return tuple(Vector((0.26, 0.13, 0.055)).lerp(Vector((0.80, 0.66, 0.42)), root))


# Langue : epaisse et musclee, posee sur le plancher, sillon central, pointe etroite a peine fourchue.
TONGUE_Y = -7.7
TONGUE = [(-3.0, 2.6), (0.0, 3.1), (3.0, 3.2), (6.0, 2.95), (9.0, 2.5), (11.5, 2.0), (13.5, 1.45), (15.0, 0.95), (16.0, 0.55)]
tongue = add_tube("Langue", [Vector((0, TONGUE_Y, z)) for z, _ in TONGUE], [w for _, w in TONGUE], ["langue"], segments=28)
for v in tongue.data.vertices:
    g = lib.gltf_co(v.co)
    width = next((a[1] + (b[1] - a[1]) * (g.z - a[0]) / (b[0] - a[0]) for a, b in zip(TONGUE, TONGUE[1:]) if a[0] <= g.z <= b[0]), 0.5)
    up = (g.y - TONGUE_Y) * 0.46
    if up > 0:  # dos bombe, sillon au milieu, bourrelets sur les cotes
        up += 0.05 * width * math.exp(-((abs(g.x) - 0.45 * width) / (0.3 * width)) ** 2) - 0.10 * math.exp(-(g.x / 0.30) ** 2)
        up += 0.07 * math.sin(g.z * 3.1 + abs(g.x) * 1.7) * math.sin(g.x * 2.6 + 1)
    v.co = lib.blender_co(Vector((g.x, TONGUE_Y + 0.045 * (g.z + 2) + up, g.z)))
tongue.data.polygons.foreach_set("use_smooth", [True] * len(tongue.data.polygons))
tongue_parts = [tongue]
for side in (1, -1):
    spike(tongue_parts, (side * 0.22, TONGUE_Y + 0.8, 15.5), (side * 0.75, TONGUE_Y + 0.95, 18.0), 0.36, bend=(0, 0, 0), steps=5, mat="langue")

# Palais strie : bourrelets en travers, poses sur la voute reelle (rayon tire depuis la fente).
bpy.context.view_layer.update()
roof = BVHTree.FromObject(skull, bpy.context.evaluated_depsgraph_get())
ridges = []
for k in range(7):
    z = 7.0 + 2.1 * k + 0.35 * math.sin(k * 2.3)
    arc = []
    for i in range(9):
        x = (i / 4 - 1) * (lip_x(z) - 1.3)
        zz = z + 1.6 * (1 - abs(i / 4 - 1)) + 0.2 * math.sin(i * 2.1 + k)
        hit = roof.ray_cast(lib.blender_co(Vector((x, mouth_y(z) + 0.02, zz))), lib.blender_co(Vector((0, 1, 0))))[0]
        if hit is not None:
            arc.append(lib.gltf_co(hit) + Vector((0, 0.16, 0)))
    if len(arc) > 4:
        ridges.append(add_tube("strie", arc, [0.10] + [0.24 + 0.07 * math.sin(i * 1.9 + k) for i in range(len(arc) - 2)] + [0.10], ["bouche"], segments=8))

pale_horns = []


def great_horn(base, offsets, radius, side):
    """Corne claire : courbe de Bezier cubique (points relatifs a la base, x vers l'exterieur), anneaux en relief."""
    pts = [base] + [base + Vector((side * x, y, z)) for x, y, z in offsets]
    line, radii = [], []
    for i in range(41):
        t = i / 40
        line.append(pts[0] * (1 - t) ** 3 + pts[1] * 3 * t * (1 - t) ** 2 + pts[2] * 3 * t * t * (1 - t) + pts[3] * t ** 3)
        ring = 1 + 0.07 * abs(math.sin(t * 34)) * (1 - t) ** 0.5
        radii.append(radius * (1 - t) ** 0.75 * ring + 0.05)
    horn = add_tube("corne", line, radii, ["corne_claire"], segments=14)

    def bone(p, n):  # os clair, brun a la racine et un peu fonce a la pointe
        t = min(range(41), key=lambda i: (line[i] - p).length) / 40
        groove = 0.72 + 0.28 * abs(math.sin(t * 34))
        c = Vector((0.13, 0.075, 0.045)).lerp(Vector((0.56, 0.44, 0.29)), smoothstep(0.02, 0.30, t)).lerp(Vector((0.30, 0.21, 0.13)), smoothstep(0.75, 1.0, t))
        return tuple(c * groove * (0.85 + 0.3 * mottle(p * 1.5)))
    lib.paint(horn, bone)
    pale_horns.append(horn)


for side in (1, -1):
    # Grandes cornes claires, couchees vers l'arriere et ecartees (visibles de face), annelees.
    b = BROW[side]
    great_horn(b[2] + Vector((side * -0.2, 0.6, -1.0)), [(4.5, 5.0, -7.0), (11.5, 8.0, -15.0), (16.0, 14.5, -22.0)], 2.35, side)
    great_horn(upper_point(-6.0, 0.52, side) - Vector((side * 0.8, 0, 0)), [(5.0, 2.0, -6.0), (12.5, 4.5, -11.0), (17.5, 10.5, -14.0)], 1.75, side)
    spike(static, b[1] + Vector((0, 0.8, 0)), b[1] + Vector((side * 2.5, 6.0, -11.5)), 1.2, bend=(0, 2.4, 1.5), steps=12, segments=10)
    # Criniere : epines couchees le long du crane, de plus en plus longues vers la nuque.
    for z, t, length, radius in ((-1.5, 0.22, 11.0, 1.2), (-4.5, 0.4, 13.0, 1.35), (-5.5, 0.6, 12.0, 1.25), (-7.5, 0.2, 13.5, 1.3), (-8.0, 0.75, 9.5, 1.05), (-9.5, 0.45, 11.0, 1.1)):
        base = upper_point(z, t, side)
        out = (base - Vector((0, 3.0, z))).normalized()
        spike(static, base - out * 0.7, base + out * length * 0.3 + Vector((0, 0.1 * length, -length * 0.95)), radius, bend=out * (length * 0.16), steps=12, segments=10)
    # Corne de joue : part du coin de la machoire, s'ecarte puis revient en crochet vers l'avant.
    base = upper_point(-3.5, 0.9, side) - Vector((side * 0.8, 0, 0))
    great_horn(base, [(4.0, -0.5, -1.0), (8.0, -2.5, 0.5), (7.5, -6.0, 5.0)], 1.35, side)
    # Ecailles herissees : petites epines le long des arcades, des pommettes et des aretes du museau.
    for k in range(7):
        p = along(b, k / 6)
        spike(static, p + Vector((0, 1.0, 0)), p + Vector((side * 0.9, 3.4 + 0.8 * (k % 2), -3.0)), 0.65, steps=5)
    for k in range(6):
        p = along(CHEEK[side], k / 5)
        spike(static, p - Vector((side * 0.3, 0, 0)), p + Vector((side * 1.9, 0.5, -2.4 - 0.4 * (k % 2))), 0.7, steps=5)
    for p in MUZZLE_EDGE[side]:
        spike(static, p + Vector((0, 0.4, 0)), p + Vector((side * 0.5, 1.5, -1.4)), 0.36, steps=5)
    # Machoire : piques du flanc et barbe sous le menton (suivent la bouche).
    for k, z in enumerate((3.0, 5.5, 8.0, 10.5, 13.0)):
        base = lower_point(z, 0.5, side)
        size = 1.0 - 0.12 * k
        spike(on_jaw, base - Vector((side * 0.4, 0, 0)), base + Vector((side * 3.0 * size, -2.2 * size, -3.0 * size)), 0.8 * size)
    for z, s in ((21.0, 0.8), (17.5, 1.0), (14.0, 1.15), (10.5, 1.2), (7.0, 1.1), (3.5, 0.9)):
        base = lower_point(z, 0.8, side) + Vector((0, 0.4, 0))
        spike(on_jaw, base, base + Vector((side * 0.9 * s, -3.4 * s, -1.9 * s)), 0.7 * s, bend=(0, 0, 0.6))
# Crete mediane, petites epines de l'arete nasale et barbe centrale.
for z, s in ((9.0, 0.45), (6.5, 0.6), (4.0, 0.8), (1.5, 1.0), (-1.0, 1.15), (-3.5, 1.3), (-6.0, 1.3), (-8.5, 1.15), (-10.5, 0.95)):
    base = Vector((0, top_y(z) - 0.5, z))
    spike(static, base, base + Vector((0, 3.4 * s, -5.6 * s)), 1.05 * s, bend=(0, 1.4 * s, 0.8), steps=9)
for z in (13.0, 16.5, 20.0, 22.5):
    spike(static, Vector((0, top_y(z) - 0.2, z)), Vector((0, top_y(z) + 1.3, z - 1.4)), 0.36, steps=5)
for z, s in ((22.5, 0.9), (19.0, 1.2), (15.5, 1.35), (12.0, 1.3), (8.5, 1.1)):
    base = lower_point(z, 1.0) + Vector((0, 0.4, 0))
    spike(on_jaw, base, base + Vector((0, -3.8 * s, -2.0 * s)), 0.75 * s, bend=(0, 0, 0.7))

lib.join_objects(pale_horns, "Cornes")
lib.join_objects(static, "Epines")
lib.skin(lib.join_objects(on_jaw, "EpinesMachoire"), rig, "Jaw")
for bucket, name, owner in ((teeth_up, "DentsHaut", "Head"), (teeth_low, "DentsBas", "Jaw")):
    row = lib.join_objects(bucket, name)
    lib.paint(row, ivory)
    lib.skin(row, rig, owner)
# Gencives : un bourrelet continu par machoire, d'ou sortent toutes les dents.
gums = {}
for owner, line, up in (("Head", UPPER_LINE, 0.25), ("Jaw", LOWER_LINE, -0.25)):
    points = [p + Vector((0, up, 0)) for p in line[::3]]
    gums[owner] = [add_tube("gencive", points, [0.15] + [0.46 + 0.07 * math.sin(i * 1.9) for i in range(len(points) - 2)] + [0.15], ["bouche"], segments=10)]
tongue = lib.join_objects(tongue_parts, "Langue")
lib.paint(tongue, lambda p, n: tuple(Vector((0.015, 0.003, 0.004)).lerp(Vector((0.13, 0.020, 0.022)), smoothstep(-1.0, 13.0, p.z)) * (0.55 + 0.45 * smoothstep(0.0, 0.8, abs(p.x))) * (0.8 + 0.35 * mottle(p * 1.6))))
lib.skin(tongue, rig, "Jaw")
for owner, name in (("Head", "GencivesHaut"), ("Jaw", "GencivesBas")):
    gum = lib.join_objects(gums[owner] + (ridges if owner == "Head" else []), name)
    lib.paint(gum, lambda p, n: tuple(Vector(flesh(p)) * 0.95))
    lib.skin(gum, rig, owner)

# Joues : voile de chair tendu entre les deux machoires, du coin de la gueule vers l'avant. Gueule fermee, il est
# replie derriere les levres ; ouverte, il ferme le fond de la gueule sur les cotes (sinon, de trois-quarts, on voit
# le corps a travers les deux rangees de dents). Bord avant en V : le milieu du voile s'arrete avant les levres.
CHEEK_FRONT = Z_C + 11.0
CHEEK_STEPS = 6
cheek_bm = bmesh.new()
cheek_jaw = []
for side in (1, -1):
    columns = []
    for i in range(CHEEK_STEPS + 1):
        z = Z_C + (CHEEK_FRONT - Z_C) * i / CHEEK_STEPS
        upper = Vector((side * (lip_x(z) - 0.75), mouth_y(z) + 0.15, z))
        lower = Vector((side * (abs(lower_point(z, 0).x) - 0.45), mouth_y(z) - 0.35, z))
        hinge = lib.smoothstep(Z_C - 8.5, Z_C + 2.0, z)
        column = []
        for t in ((0.0, 1.0) if i == CHEEK_STEPS else (0.0, 0.5, 1.0)):
            column.append(cheek_bm.verts.new(upper.lerp(lower, t)))
            cheek_jaw.append(t * hinge)
        columns.append(column)
    for a, b in zip(columns, columns[1:]):
        if len(b) == 3:
            cheek_bm.faces.new((a[0], b[0], b[1], a[1]))
            cheek_bm.faces.new((a[1], b[1], b[2], a[2]))
        else:
            cheek_bm.faces.new((a[0], b[0], a[1]))
            cheek_bm.faces.new((a[1], b[1], a[2]))
cheeks = lib.make_object("Joues", cheek_bm, ["bouche"])
lib.paint(cheeks, flesh)
for group, values in (("Jaw", cheek_jaw), ("Head", [1 - w for w in cheek_jaw])):
    vg = cheeks.vertex_groups.new(name=group)
    for index, w in enumerate(values):
        if w > 0:
            vg.add([index], w, "REPLACE")
cheeks.data.polygons.foreach_set("use_smooth", [True] * len(cheeks.data.polygons))
lib.skin(cheeks, rig)

# Fond du gosier : voile noir tendu du palais au plancher, qui suit les deux machoires. Il cache le cou du corps,
# qui passe derriere lui quand la tete se leve ou que la gueule s'ouvre ; la langue en sort.
throat_bm = bmesh.new()
throat_jaw = []
grid = []
# (f, z) : le voile puis, aux deux bouts, un retour vers le coin de la gueule (sinon on voit au travers).
stations = [(-1, Z_C - 1.0), (-1, 2.5)] + [(i / 6 - 1, 6.5 - 2.5 * (1 - (i / 6 - 1) ** 2)) for i in range(13)] + [(1, 2.5), (1, Z_C - 1.0)]
for f, z in stations:
    x = f * (lip_x(z) + 0.1)
    hinge = smoothstep(Z_C - 8.5, Z_C + 2.0, z)
    column = []
    for t in (0.0, 0.25, 0.5, 0.75, 1.0):
        ceiling = mouth_y(z) + 3.2 * math.sqrt(max(0.0, 1 - 0.60 * f * f))
        floor = mouth_y(z) - 2.6 * math.sqrt(max(0.0, 1 - 0.60 * f * f))
        column.append(throat_bm.verts.new(Vector((x, ceiling + (floor - ceiling) * t, z - 1.2 * math.sin(math.pi * t)))))
        throat_jaw.append(t * hinge)
    grid.append(column)
for a, b in zip(grid, grid[1:]):
    for k in range(4):
        throat_bm.faces.new((a[k], b[k], b[k + 1], a[k + 1]))
throat = lib.make_object("Gosier", throat_bm, ["gorge"])
for group, values in (("Jaw", throat_jaw), ("Head", [1 - w for w in throat_jaw])):
    vg = throat.vertex_groups.new(name=group)
    for index, w in enumerate(values):
        if w > 0:
            vg.add([index], w, "REPLACE")
lib.skin(throat, rig)

# --- Cles de forme : memes noms que les blendshapes MediaPipe (+X = cote "Left") ------------
TAGS = {"jaw": jaw_w, "inner": inner}
CORNER = {side: Vector((side * lip_x(Z_C + 0.5), mouth_y(Z_C + 0.5), Z_C + 0.5)) for side in (1, -1)}


def key(name, move):
    """`move(p, tag)` rend le deplacement (Vector) du sommet ; nul = sommet laisse au repos."""
    lib.add_weighted_key(skull, name, lambda p, tag: p + move(p, tag), TAGS)


def side_of(p, side, soft=3.0):
    return smoothstep(-soft, soft, p.x * side)


def front(p, lo=Z_C + 2, hi=21.0):
    return smoothstep(lo, hi, p.z)


def outer_lip(p, tag, upper, reach=3.2):
    """Poids de la levre (superieure ou inferieure) cote peau : decroit en s'eloignant de la fente."""
    if tag["inner"] > 0.5 or p.z < Z_C:
        return 0.0
    is_upper = tag["jaw"] < 0.5
    if is_upper != upper:
        return 0.0
    return max(0.0, 1 - abs(p.y - mouth_y(p.z)) / reach) ** 2


for side, suffix in ((1, "Left"), (-1, "Right")):
    c = CORNER[side]
    # Commissures : sourire (remonte et recule), moue (descend), etirement.
    key(f"mouthSmile{suffix}", lambda p, tag, c=c, side=side: Vector((side * 0.5, 2.2, -1.6)) * gauss((p - c).length, 5.0))
    key(f"mouthFrown{suffix}", lambda p, tag, c=c, side=side: Vector((0, -1.5, 0.3)) * gauss((p - c).length, 4.5))
    key(f"mouthStretch{suffix}", lambda p, tag, c=c, side=side: Vector((side * 0.9, -0.5, -1.4)) * gauss((p - c).length, 4.5))
    # Babines : la levre superieure se retrousse (crocs et gencive visibles), l'inferieure s'abaisse.
    key(f"mouthUpperUp{suffix}", lambda p, tag, side=side: Vector((side * 0.35, 1.5, 0)) * outer_lip(p, tag, True) * side_of(p, side) * front(p, Z_C + 1, Z_C + 6))
    key(f"mouthLowerDown{suffix}", lambda p, tag, side=side: Vector((side * 0.2, -1.1, 0)) * outer_lip(p, tag, False, 2.4) * side_of(p, side) * front(p, Z_C + 1, Z_C + 6))
    # Nez : froncement (plis qui remontent sur le dessus du museau, narine dilatee).
    n = NOSTRIL[side]
    key(f"noseSneer{suffix}", lambda p, tag, n=n, side=side: (Vector((side * 0.3, 1.0, -0.6)) * gauss((p - n).length, 3.2)
        + Vector((0, 0.7, 0)) * outer_lip(p, tag, True, 4.5) * side_of(p, side) * front(p, 10, 19)))
    # Sourcils : arcade froncee (descend vers l'oeil), bout exterieur leve.
    key(f"browDown{suffix}", lambda p, tag, side=side: Vector((-side * 0.3, -1.5, 0.5)) * gauss(lib.dist_to_polyline(p, BROW[side]), 2.6))
    key(f"browOuterUp{suffix}", lambda p, tag, side=side: Vector((0, 1.5, 0)) * gauss((p - BROW[side][2]).length, 3.4))
    key(f"eyeSquint{suffix}", lambda p, tag, side=side: Vector((0, 1.1, 0.2)) * gauss((p - (EYE[side] + Vector((0, -2.6, 0.6)))).length, 2.4))
    key(f"cheekSquint{suffix}", lambda p, tag, side=side: Vector((side * 0.4, 0.9, 0)) * gauss(lib.dist_to_polyline(p, CHEEK[side][:2]), 2.6))
    key(f"mouth{suffix}", lambda p, tag, side=side: Vector((side * 1.3, 0, 0)) * front(p, 6, 23) * (0.0 if tag["inner"] > 0.5 and p.z < 4 else 1.0))
    key(f"jaw{suffix}", lambda p, tag, side=side: Vector((side * 1.6, 0, 0)) * tag["jaw"] * front(p, Z_C - 2, 21))

key("browInnerUp", lambda p, tag: Vector((0, 1.4, 0)) * max(gauss((p - BROW[s][0]).length, 3.0) for s in (1, -1)))
key("jawForward", lambda p, tag: Vector((0, 0, 1.3)) * tag["jaw"] * front(p, Z_C - 2, 6))
key("cheekPuff", lambda p, tag: Vector((math.copysign(1.7, p.x), 0, 0)) * max(gauss(lib.dist_to_polyline(p, CHEEK[s][1:]), 4.2) for s in (1, -1)) * (0.0 if tag["inner"] > 0.5 else 1.0))
# Bouche en avant : les levres se resserrent et avancent (moue, "o").
key("mouthPucker", lambda p, tag: Vector((-p.x * 0.16, 0, 0.9)) * front(p, 13, 24) * (0.0 if tag["inner"] > 0.5 else 1.0))
key("mouthFunnel", lambda p, tag: Vector((-p.x * 0.1, (0.6 if tag["jaw"] < 0.5 else -0.6), 0.7)) * front(p, 15, 24) * max(outer_lip(p, tag, True), outer_lip(p, tag, False)))
# Respiration (pilotee par le temps) : le bout du museau se gonfle doucement autour des narines.
key("nostrilBreath", lambda p, tag: Vector((0, 0.25, 0.1)) * max(gauss((p - NOSTRIL[s]).length, 3.0) for s in (1, -1)))
for side, nostril in nostrils:
    c = NOSTRIL[side] + Vector((side * 0.15, 0.1, 0.3))
    lib.add_shape_key(nostril, "nostrilBreath", lambda p, c=c: c + (p - c) * 1.3 + Vector((0, 0.25, 0.1)))
    lib.add_shape_key(nostril, f"noseSneer{'Left' if side > 0 else 'Right'}", lambda p, c=c, side=side: c + (p - c) * 1.5 + Vector((side * 0.3, 1.0, -0.6)))

# `--sortie <dossier>` : essai hors des skins de l'application.
OUT_DIR = sys.argv[sys.argv.index("--sortie") + 1] if "--sortie" in sys.argv else os.path.join(lib.ROOT, "assets", "camskin", "skins", "dragon")
lib.export_glb(OUT_DIR, "dragon.glb")
lib.render_previews("dragon", lambda deg: lib.set_jaw(rig, deg), jaw_deg=22, dist=120,
                    views=(("face", 0, 0, 10), ("trois-quarts", 35, 8, 0), ("bouche", 30, 4, 22), ("gueule", 12, -22, 26), ("profil", 85, 0, 12)))

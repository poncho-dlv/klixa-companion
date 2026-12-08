"""Genere le skin camera "dragon" (masque de tete complet) avec Blender, sans modelisation manuelle.

Tete en UN maillage continu, dessine coupe par coupe puis lisse par subdivision (cf. camskin_lib,
`build_lofted_head`) : vraie gueule (levres, commissures qui s'etirent, palais, plancher, gorge, deux
rangees de dents, langue), machoire sur un os, reliefs modeles par deplacement, couleur peinte par sommet
et cles de forme nommees comme les blendshapes MediaPipe (bouche, babines, sourcils, joues, nez).

Dessin : grand dragon rouge de fantasy. Tete haute en coin, museau profond au bout crochu, gueule aux
coins tombants, arcades massives surmontees de cornes couchees vers l'arriere, criniere d'epines, barbe de
piques sous le menton, dos sombre et dessous dore.

Usage (Blender 4.x / 5.x) :
    blender -b -P scripts/blender/make_dragon.py -- [--render DOSSIER] [--hide PREFIXE]

Reperes (cm, repere "visage canonique" MediaPipe) : bouche de la personne vers y=-6,2, bout du nez vers
y=-3,4 ; la tete couvre cheveux, casque et haut du cou.
"""
import math
import os
import sys

import bmesh
import bpy  # noqa: F401

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import camskin_lib as lib  # noqa: E402
from camskin_lib import Vector, add_ellipsoid, add_tube, bezier, smoothstep  # noqa: E402

lib.init_scene({
    "peau": ((1.0, 1.0, 1.0), 0.55),  # couleur peinte par sommet (voir `skin_colour`)
    "peau_sombre": ((0.05, 0.015, 0.012), 0.6),
    "bouche": ((0.36, 0.04, 0.06), 0.45),
    "gorge": ((0.05, 0.008, 0.012), 0.7),
    "langue": ((0.7, 0.16, 0.2), 0.35),
    "oeil": ((1.0, 0.5, 0.03), 0.2),
    "pupille": ((0.01, 0.01, 0.01), 0.1),
    "corne": ((0.03, 0.022, 0.02), 0.5),
    "dent": ((0.9, 0.84, 0.68), 0.3),
})
RED = Vector((0.3, 0.045, 0.022))
DARK = Vector((0.035, 0.014, 0.012))
GOLD = Vector((0.62, 0.38, 0.14))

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


def skin_colour(p, n):
    """Rouge profond, dos et sommet du crane presque noirs, dessous de la machoire dore, yeux cernes de sombre."""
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


lib.paint(skull, skin_colour, "peau")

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
    lib.paint(lid, lambda p, n: tuple(RED.lerp(DARK, 0.75)))

# --- Pieces rigides : cones courbes, fusionnes en quelques objets (peu de maillages a dessiner) ----
static, on_jaw, teeth_up, teeth_low = [], [], [], []


def spike(bucket, base, tip, radius, bend=(0, 0.5, 0), steps=7, mat="corne", segments=8):
    base, tip = Vector(base), Vector(tip)
    mid = (base + tip) / 2 + Vector(bend)
    bucket.append(add_tube("pic", bezier(base, mid, tip, steps), [radius * (1 - i / (steps - 1)) ** 0.9 + 0.03 for i in range(steps)], [mat], segments=segments))


def tooth(bucket, base, direction, length, radius):
    spike(bucket, base, base + direction * length, radius, bend=(0, 0, -0.14 * length), steps=5, mat="dent")


# Dents : irregulieres, de plus en plus longues vers l'avant, deux crocs pres du bout.
UPPER_TEETH = [(1.0 + 1.9 * k, (1.0 + 0.06 * (1.0 + 1.9 * k)) * (1.3 if k % 3 == 1 else 0.8 if k % 3 == 2 else 1.0)) for k in range(12)]
UPPER_TEETH[9] = (UPPER_TEETH[9][0], 3.6)
UPPER_TEETH[11] = (UPPER_TEETH[11][0], 3.0)
for side in (1, -1):
    for z, length in UPPER_TEETH:
        tooth(teeth_up, Vector((side * max(0.5, lip_x(z) - 0.55), mouth_y(z) + 0.35, z)), Vector((side * 0.06, -1, 0)), length, 0.42 + 0.03 * length)
    for z, length in UPPER_TEETH[1:-1]:
        z += 0.95
        tooth(teeth_low, Vector((side * max(0.4, lip_x(z) - INSET - 0.7), mouth_y(z) - 0.45, z)), Vector((-side * 0.05, 1, 0)), length * 0.7, 0.38)
for x in (-1.2, 0.0, 1.2):  # incisives
    tooth(teeth_up, Vector((x, mouth_y(TIP_Z) - 0.6, TIP_Z - 0.9 - 0.35 * abs(x))), Vector((0, -1, 0.05)), 1.2, 0.34)
for x in (-0.7, 0.7):
    tooth(teeth_low, Vector((x, mouth_y(TIP_Z) - 0.4, TIP_Z - 2.0)), Vector((0, 1, 0.05)), 1.0, 0.32)

# Langue : longue, posee sur le plancher, pointe fourchue.
TONGUE_Y = -7.6
tongue_pts = [Vector((0, TONGUE_Y - 0.6, -2.0)), Vector((0, TONGUE_Y - 0.2, 3.0)), Vector((0, TONGUE_Y + 0.3, 9.0)), Vector((0, TONGUE_Y + 0.6, 14.0)), Vector((0, TONGUE_Y + 0.8, 18.0))]
tongue = add_tube("Langue", tongue_pts, [2.2, 2.7, 2.4, 1.8, 0.9], ["langue"], segments=14)
for v in tongue.data.vertices:  # aplatie : large et mince
    g = lib.gltf_co(v.co)
    ref = TONGUE_Y + 0.07 * (g.z + 2)
    v.co = lib.blender_co(Vector((g.x, ref + (g.y - ref) * 0.38, g.z)))
tongue_parts = [tongue]
for side in (1, -1):
    spike(tongue_parts, (side * 0.35, TONGUE_Y + 0.8, 17.5), (side * 1.2, TONGUE_Y + 1.0, 21.2), 0.55, bend=(0, 0, 0), steps=5, mat="langue")

for side in (1, -1):
    # Cornes d'arcade : grandes cornes couchees vers l'arriere au-dessus de chaque oeil.
    b = BROW[side]
    spike(static, b[2] + Vector((0, 0.8, 0)), b[2] + Vector((side * 5.5, 7.0, -15.0)), 1.6, bend=(side * 1.0, 3.0, 2.0), steps=14, segments=12)
    spike(static, b[1] + Vector((0, 0.8, 0)), b[1] + Vector((side * 2.5, 6.0, -11.5)), 1.2, bend=(0, 2.4, 1.5), steps=12, segments=10)
    spike(static, b[3] + Vector((0, 0.4, 0)), b[3] + Vector((side * 6.5, 3.5, -12.0)), 1.3, bend=(side * 1.2, 1.6, 1.5), steps=12, segments=10)
    # Criniere : epines couchees le long du crane, de plus en plus longues vers la nuque.
    for z, t, length, radius in ((-1.5, 0.22, 11.0, 1.2), (-4.5, 0.4, 13.0, 1.35), (-5.5, 0.6, 12.0, 1.25), (-7.5, 0.2, 13.5, 1.3), (-8.0, 0.75, 9.5, 1.05), (-9.5, 0.45, 11.0, 1.1)):
        base = upper_point(z, t, side)
        out = (base - Vector((0, 3.0, z))).normalized()
        spike(static, base - out * 0.7, base + out * length * 0.3 + Vector((0, 0.1 * length, -length * 0.95)), radius, bend=out * (length * 0.16), steps=12, segments=10)
    # Corne de joue : part du coin de la machoire, s'ecarte puis revient en crochet vers l'avant.
    base = upper_point(-3.5, 0.9, side) - Vector((side * 0.8, 0, 0))
    spike(static, base, base + Vector((side * 6.0, -5.0, 4.5)), 1.35, bend=(side * 3.2, 0.8, -2.0), steps=12, segments=10)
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

lib.join_objects(static, "Epines")
lib.skin(lib.join_objects(on_jaw, "EpinesMachoire"), rig, "Jaw")
lib.skin(lib.join_objects(teeth_up, "DentsHaut"), rig, "Head")
lib.skin(lib.join_objects(teeth_low, "DentsBas"), rig, "Jaw")
lib.skin(lib.join_objects(tongue_parts, "Langue"), rig, "Jaw")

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
for group, values in (("Jaw", cheek_jaw), ("Head", [1 - w for w in cheek_jaw])):
    vg = cheeks.vertex_groups.new(name=group)
    for index, w in enumerate(values):
        if w > 0:
            vg.add([index], w, "REPLACE")
cheeks.data.polygons.foreach_set("use_smooth", [True] * len(cheeks.data.polygons))
lib.skin(cheeks, rig)

# Cou : cache la gorge et le haut du cou de la personne (fixe, ne suit pas la bouche).
neck = add_ellipsoid("Cou", (0, -11.8, -6.0), (8.8, 4.6, 6.4), ["peau"])
lib.paint(neck, lambda p, n: tuple(RED.lerp(GOLD, 0.9 * smoothstep(-0.2, 0.6, n.z) * smoothstep(0.3, -0.5, n.y)) * (0.78 + 0.44 * mottle(p))))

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

lib.export_glb(os.path.join(lib.ROOT, "assets", "camskin", "skins", "dragon"), "dragon.glb")
lib.render_previews("dragon", lambda deg: lib.set_jaw(rig, deg), jaw_deg=22, dist=120,
                    views=(("face", 0, 0, 10), ("trois-quarts", 35, 8, 0), ("bouche", 30, 4, 22), ("gueule", 12, -22, 26), ("profil", 85, 0, 12)))

"""Corps de la grenouille Klixa en avatar complet : crapaud trapu en gilet de cuir, pour la tete de make_frog.py.

Methode et reperes : voir avatar_lib.py. Le gilet, le jean, le foulard et les bracelets sont des coques decalees du meme
champ que le corps : ils suivent ses os et ne le traversent pas.

    blender -b -P scripts/blender/make_frog_body.py -- [--sortie <fichier.glb>] [--render <dossier>]

L'apercu pose dessus la tete `frog.glb` rangee dans le dossier de sortie.
"""
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import avatar_lib as av  # noqa: E402
from avatar_lib import A, along, capsule, ellipsoid, lerp, norm, noise, smooth  # noqa: E402

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(ARGS[ARGS.index("--sortie") + 1] if "--sortie" in ARGS else os.path.join(HERE, "..", "..", "assets", "camskin", "skins", "frog", "frog-body.glb"))
HEAD_SCALE = 1.3  # comme `avatar.head.scale` du manifeste : tete aussi large que les epaules
RENDER = os.path.abspath(ARGS[ARGS.index("--render") + 1]) if "--render" in ARGS else None

# --- Squelette (cote gauche de la personne, x > 0) -------------------------------------------------------------------
SHOULDER = A([17.5, -28.0, -9.0])
ELBOW = SHOULDER + norm([0.74, -0.67, 0]) * 27
WRIST = ELBOW + norm([0.72, -0.67, 0.17]) * 25
HAND = norm([0.72, -0.68, 0.14])
THUMB = norm(np.cross(np.cross(HAND, [0, 0, 1]), HAND))
PALM = norm(np.cross(HAND, THUMB))
PALM = -PALM if PALM[0] > 0 else PALM
CENTER = {
    "Hips": ([0, -66, -8], [0, -56, -8], None), "Spine": ([0, -56, -8], [0, -47, -8.5], "Hips"), "Spine1": ([0, -47, -8.5], [0, -38, -9], "Spine"),
    "Spine2": ([0, -38, -9], [0, -24, -9], "Spine1"), "Neck": ([0, -24, -9], [0, -13, -7], "Spine2"), "Head": ([0, -13, -7], [0, 7, -4], "Neck"),
}
SIDE = {"Shoulder": ([5, -27, -9], SHOULDER, "Spine2"), "Arm": (SHOULDER, ELBOW, "Shoulder"), "ForeArm": (ELBOW, WRIST, "Arm"), "Hand": (WRIST, WRIST + HAND * 9, "ForeArm")}
KNUCKLE = WRIST + HAND * 9.0
FINGERS = [  # gros doigts de batracien, bout en ventouse
    ("Index", KNUCKLE + THUMB * 3.8, norm(HAND + THUMB * 0.26 + PALM * 0.08), (4.7, 3.7, 2.8), 2.0),
    ("Middle", KNUCKLE + HAND * 0.8, norm(HAND + PALM * 0.08), (5.2, 4.0, 3.0), 2.1),
    ("Ring", KNUCKLE - THUMB * 3.8, norm(HAND - THUMB * 0.28 + PALM * 0.08), (4.5, 3.5, 2.7), 1.95),
    ("Thumb", WRIST + HAND * 3.1 + THUMB * 4.1, norm(HAND * 0.58 + THUMB * 0.80 + PALM * 0.16), (4.0, 3.3, 2.7), 2.15),
]
POINTS = {}
for name, base, direction, lengths, _ in FINGERS:
    pts = [base]
    for i, l in enumerate(lengths):
        pts.append(pts[-1] + norm(direction + PALM * 0.12 * i) * l)
        SIDE[f"Hand{name}{i + 1}"] = (pts[i], pts[i + 1], "Hand" if i == 0 else f"Hand{name}{i}")
    POINTS[name] = pts

# --- Volumes ---------------------------------------------------------------------------------------------------------
body = av.Body()
add = body.add
# Pas de cou : la gorge descend droit dans le col, presque aussi large que la tete.
add("Head", ellipsoid([0, -15, -13.5], [11, 8, 5.5]))
add("Neck", ellipsoid([0, -25.5, -6.0], [15.0, 9, 12.0]), 3)
add("Shoulder", capsule([9, -24, -10], [16.5, -26.5, -9.5], 7.0, 6.2), 3)
add("Spine2", ellipsoid([0, -34, -8.5], [16.5, 13, 12.5]), 3)
add("Spine1", ellipsoid([0, -44, -7.0], [16.5, 12, 13.0]), 3.5)
add("Spine", ellipsoid([0, -52, -6.0], [16.5, 11, 13.5]), 4)          # petit ventre
add("Hips", ellipsoid([0, -63, -8], [15.0, 9, 11.5]), 3)
add("Hips", capsule([8.0, -66, -8], [10.5, -98, -8], 8.0, 6.2), 2)      # cuisses
arm = along(ELBOW - SHOULDER)
add("Arm", ellipsoid(SHOULDER + A([0.6, 0, 0]), [6.8, 10.0, 7.0], arm), 1.6)
add("Arm", capsule(SHOULDER, ELBOW, 5.6, 5.0))
fore = along(WRIST - ELBOW)
add("ForeArm", capsule(ELBOW, WRIST, 5.3, 4.8))
add("ForeArm", ellipsoid(lerp(ELBOW, WRIST, 0.5), [6.2, 12.0, 6.7], fore), 1.6)
axes = A([PALM, HAND, THUMB])
add("Hand", capsule(WRIST - HAND, WRIST + HAND * 2.5, 4.3, 3.9), 2.2)
add("Hand", ellipsoid(WRIST + HAND * 5.6, [3.8, 6.6, 6.2], axes), 1.8)
add("Hand", ellipsoid(WRIST + HAND * 3.8 + THUMB * 3.1 + PALM * 1.0, [2.7, 3.8, 2.8], axes), 1.4)
for name, _, _, _, radius in FINGERS:
    pts = POINTS[name]
    for i in range(3):
        add(f"Hand{name}{i + 1}", capsule(pts[i], pts[i + 1], radius * (1 - 0.10 * i), radius * (0.88 - 0.10 * i)), 0.5)
    add(f"Hand{name}1", ellipsoid(pts[0], [radius * 1.2] * 3), 0.9)
    add(f"Hand{name}2", ellipsoid(pts[1], [radius * 1.05] * 3), 0.45)
    tip = norm(pts[3] - pts[2])
    add(f"Hand{name}3", ellipsoid(pts[3] - tip * 0.2 + PALM * 0.15, [1.75, 2.25, 2.5], A([norm(PALM - tip * (PALM @ tip)), tip, norm(np.cross(tip, PALM))])), 0.4)

TRUNK = ("Head", "Neck", "Shoulder", "Spine2", "Spine1", "Spine", "Hips")
trunk = lambda P: body.evaluate(P, TRUNK)
SOFT = lambda n: 0.45 if n[-1].isdigit() and n.startswith("Hand") else 1.0 if n == "Hand" else 2.2


def cut(*fields):
    """Intersection de champs, aretes a peine adoucies."""
    out = fields[0]
    for f in fields[1:]:
        out = 0.35 * np.logaddexp(out / 0.35, f / 0.35)
    return out


# --- Tenue -----------------------------------------------------------------------------------------------------------
def opening(P):
    """Demi-largeur de l'ouverture du gilet, du foulard a l'ourlet."""
    return np.interp(P[..., 1], [-60, -50, -42, -32, -24], [6.0, 5.5, 5.5, 8.0, 12.5])


def armhole(P):
    q = (av.mirrored(P) - (SHOULDER + A([1.5, -1.0, 0]))) @ arm.T
    return np.sqrt((q[..., 0] / 1.0) ** 2 + (q[..., 2] / 1.05) ** 2) - 8.4 + np.maximum(0, -q[..., 1] - 1.0) * 1.6


def vest(P):
    x, y, z = np.abs(P[..., 0]), P[..., 1], P[..., 2]
    d = body.evaluate(P, ("Shoulder", "Spine2", "Spine1", "Spine", "Hips", "Neck"))
    folds = 0.35 * np.sin(y * 0.55 + 0.25 * x + 1.2 * np.sin(z * 0.3)) * smooth(-32, -46, y)
    hem = np.maximum(-57 - y, y + 24.5)
    front = np.where(z > -6, opening(P) - x, -9)
    edge = np.maximum(hem, np.maximum(front, 27 - x * 0 - 60))
    rim = 0.45 * np.exp(-((edge + 0.9) / 0.8) ** 2)                       # ourlet epais
    shell = np.abs(d - 1.7 - folds) - 0.65 - rim
    return cut(shell, edge, -armhole(P))


def jeans(P):
    d = body.evaluate(P, ("Spine", "Hips", "Spine1"))
    belt = 0.6 * (1 - smooth(1.6, 2.0, np.abs(P[..., 1] + 60.5)))
    return cut(np.abs(d - 0.6 - belt / 2) - 0.6 - belt / 2, P[..., 1] + 58.1, -97 - P[..., 1])


def scarf(P):
    """Foulard roule autour du cou, pointe devant."""
    x, y, z = P[..., 0], P[..., 1], P[..., 2]
    height = -24.0 - 0.10 * (z + 10)
    d = trunk(P)
    angle = np.arctan2(x, z + 8.0)
    twist = 0.55 * np.sin(angle * 7 + (y - height) * 1.3) + 0.3 * np.sin(angle * 13 - (y - height) * 0.9)
    roll = np.sqrt((d - 1.2) ** 2 + ((y - height) / 1.5) ** 2) - 1.9 - twist * 0.45
    width = np.interp(y, [-43, -27], [0.6, 9.5])
    pleat = 0.45 * np.sin(x * 1.1 + 0.03 * y * x)
    bib = cut(np.abs(d - 1.9 - pleat) - 0.5, np.abs(x) - width, -44 - y, y + 24, -1 - z)
    return -0.8 * np.logaddexp(-roll / 0.8, -bib / 0.8)


def cuff(start, end, thick):
    a, b = lerp(ELBOW, WRIST, start), lerp(ELBOW, WRIST, end)
    u, length = norm(b - a), np.linalg.norm(b - a)

    def field(P):
        t = (av.mirrored(P) - a) @ u
        rim = 0.35 * (np.exp(-((t - 0.6) / 0.5) ** 2) + np.exp(-((t - length + 0.6) / 0.5) ** 2))
        return cut(np.abs(body.evaluate(P, ("ForeArm", "Hand")) - thick) - 0.5 - rim, -t, t - length)
    return field


def dome(center, normal, radius, height, around=10, notch=0.0):
    """Clou bombe pose sur `center` ; `notch` : angle ouvert (feuille de nenuphar)."""
    n = norm(normal)
    u = norm(np.cross(n, [0.2, 0.9, 0.31]))
    w = np.cross(n, u)
    verts, faces = [], []
    turn = np.linspace(notch / 2, 2 * math.pi - notch / 2, around, endpoint=notch > 0)
    for k, (r, h) in enumerate(((1.0, -0.4), (1.0, 0.25), (0.72, 0.75))):
        verts += [center + (u * math.cos(a) + w * math.sin(a)) * radius * r + n * height * h for a in turn]
    verts.append(center + n * height)
    for k in range(2):
        for a in range(around):
            b = (a + 1) % around
            faces.append((k * around + a, k * around + b, (k + 1) * around + b, (k + 1) * around + a))
    faces += [(2 * around + a, 2 * around + (a + 1) % around, len(verts) - 1) for a in range(around)]
    return verts, faces


av.reset_scene()
av.material("peau", 0.5)
av.material("cuir", 0.5)
av.material("tissu", 0.85)
av.material("metal", 0.32, (0.50, 0.36, 0.14), 0.6)

MOSS, NIGHT, LIME = A([0.060, 0.130, 0.028]), A([0.010, 0.022, 0.012]), A([0.210, 0.290, 0.045])
THROAT = A([0.52, 0.44, 0.055])
OCHRE = A([0.42, 0.135, 0.022])
LEATHER, WORN, RED, DENIM = A([0.050, 0.024, 0.013]), A([0.20, 0.105, 0.050]), A([0.36, 0.022, 0.016]), A([0.030, 0.048, 0.085])
mix = lambda a, b, t: a + (b - a) * np.asarray(t)[:, None]
meshes = []

ob = av.make("Corps", *av.polygonize(body.evaluate, (-84, -98, -32), (84, -3, 18), 0.5), "peau", 3, 46000)
V, N = av.geometry(ob)
H, NH = av.mirrored(V), N.copy()
NH[:, 0] *= np.sign(V[:, 0] + 1e-9)
c = mix(np.tile(MOSS, (len(V), 1)), LIME, 0.75 * smooth(-0.1, 0.5, noise(H, 0.22)))
c = mix(c, NIGHT, 0.75 * smooth(0.12, 0.42, noise(H, 0.38)))
c = mix(c, OCHRE, 0.55 * smooth(-0.1, 0.5, noise(H, 0.18)))
limb = smooth(18, 24, H[:, 0])
bars = smooth(0.35, 0.8, np.sin(((H - SHOULDER) @ norm(WRIST - SHOULDER)) * 0.62 + noise(H, 0.3)))
c = mix(c, NIGHT, 0.65 * limb * bars * smooth(-0.6, 0.2, NH @ -PALM))    # zebrures des bras
to_hand = (H - WRIST) @ HAND
pale = np.maximum((1 - limb) * smooth(-8, -1, V[:, 2]) * smooth(0.0, 0.5, N[:, 2]) * (1 - smooth(11, 17, H[:, 0])), limb * smooth(0.1, 0.7, NH @ PALM) * 0.85)
c = mix(c, THROAT * 0.85, pale)
c = mix(c, MOSS, 0.55 * pale * smooth(0.22, 0.4, noise(H, 0.7)))
for name in POINTS:                                                       # ventouses claires
    c = mix(c, THROAT, 0.8 * (1 - smooth(2.0, 3.2, np.linalg.norm(H - POINTS[name][3], axis=1))))
c = c * (0.93 + 0.18 * noise(V, 0.6))[:, None] * (1 - 0.7 * av.cavity(body.evaluate, V, N))[:, None]
av.paint(ob, c, 0.0)
meshes.append(ob)


def warts(count):
    """Verrues semees sur le dos des bras, les epaules et la nuque ; elles prennent la couleur et les os de la peau."""
    open_skin = np.nonzero((pale < 0.15) & (to_hand < 1) & (H[:, 1] > -75) & ((limb > 0.5) | (H[:, 1] > -33)))[0]
    verts, faces, colours = [], [], []
    for i in av.rng.choice(open_skin, count, replace=False):
        r = av.rng.uniform(0.35, 0.75)
        v, f = dome(V[i], N[i], r, r * 0.55, around=8)
        faces += [tuple(len(verts) + k for k in face) for face in f]
        verts += v
        colours += [c[i] * 0.8 + LIME * 0.16] * len(v)
    piece = av.make("Verrues", verts, faces, "peau")
    av.paint(piece, A(colours), 0.0)
    meshes.append(piece)


warts(420)


def cloth(name, field, lo, hi, mat, colours, voxel=0.45, triangles=16000, smoothing=2):
    piece = av.make(name, *av.polygonize(field, lo, hi, voxel), mat, smoothing, triangles)
    P, M = av.geometry(piece)
    shade = 1 - 0.6 * av.cavity(field, P, M, (1.0, 2.2))
    av.paint(piece, colours(P, M) * shade[:, None], 0.0)
    meshes.append(piece)


def leather(P, M):
    wear = smooth(0.05, 0.5, noise(P, 0.9) + 0.5 * noise(P, 0.25))
    return mix(np.tile(LEATHER, (len(P), 1)), WORN, 0.28 * wear)


def vest_colour(P, M):
    out = leather(P, M)
    x = np.abs(P[:, 0])
    border = np.minimum(np.abs(x - opening(P) - 2.2) + 9 * (P[:, 2] < -6), np.minimum(np.abs(P[:, 1] + 54.8), np.abs(armhole(P) - 1.8)))
    stitch = (1 - smooth(0.18, 0.42, border)) * (np.sin((P[:, 1] + P[:, 2]) * 3.2) > -0.3)
    return mix(out, A([0.42, 0.30, 0.13]), 0.8 * stitch)


cloth("Gilet", vest, (-30, -60, -28), (30, -18, 18), "cuir", vest_colour, triangles=26000)
cloth("Jean", jeans, (-26, -99, -28), (26, -56, 16), "tissu", lambda P, M: mix(DENIM * (0.9 + 0.3 * noise(P, 1.4))[:, None], LEATHER, smooth(-62.9, -62.5, P[:, 1])), triangles=8000)
cloth("Foulard", scarf, (-26, -46, -30), (26, -14, 18), "tissu", lambda P, M: mix(
    RED * (0.9 + 0.25 * noise(P, 0.6))[:, None], A([0.62, 0.50, 0.32]),
    smooth(0.72, 0.80, np.cos(P[:, 0] * 2.1) * np.cos(P[:, 1] * 2.1)) * (P[:, 1] < -27) * (P[:, 2] > 0)), triangles=14000)
for name, field in (("BraceletA", cuff(0.38, 0.86, 0.55)), ("BraceletB", cuff(0.22, 0.31, 0.5))):
    cloth(name, field, (-74, -76, -24), (74, -36, 14), "cuir", leather, triangles=7000, smoothing=1)

rig = av.armature(CENTER, SIDE)
for piece in meshes:
    P = av.geometry(piece)[0]
    if piece.name == "Foulard":      # il tient au buste, le menton passe devant
        av.bind(piece, rig, {"Spine2": 1 - 0.45 * smooth(-30, -16, P[:, 1]), "Neck": 0.45 * smooth(-30, -16, P[:, 1])})
        continue
    names, w = body.weights(P, SOFT)
    if piece.name in ("Gilet", "Jean"):  # le bras ne tire pas le cuir de l'emmanchure
        keep = A([n in TRUNK for n in names])
        w = w * keep
        w[w.sum(1) < 1e-6, names.index("Spine2")] = 1
        w /= w.sum(1, keepdims=True)
    av.bind(piece, rig, av.two_sided(names, w, P, SIDE))


# --- Metal : clous des bracelets, boutons, boucle, broche nenuphar ------------------------------------------------------
def on(field, origin, direction):
    """Point ou un rayon venu de l'exterieur touche le champ (origine loin, direction vers le corps)."""
    p, direction = A(origin, float), norm(direction)
    for _ in range(200):
        d = float(field(p[None].astype("f4"))[0])
        if d < 0.02:
            break
        p = p + direction * max(0.05, min(d * 0.6, 2))
    return p


MV, MF, MB = [], [], {}


def stud(bone, both, *shape, **options):
    for s in ((1, -1) if both else (1,)):
        verts, faces = dome(*shape, **options)
        start = len(MV)
        MV.extend(v * A([s, 1, 1]) for v in verts)
        MF.extend(tuple(start + i for i in f) for f in faces)
        name = bone if not both or bone in CENTER else ("Left" if s > 0 else "Right") + bone
        MB.setdefault(name, []).extend(range(start, len(MV)))


fu, center = norm(WRIST - ELBOW), lerp(ELBOW, WRIST, 0.62)
fx = norm(np.cross(fu, [0, 0, 1]))
fz = np.cross(fx, fu)
band = cuff(0.38, 0.86, 0.55)
for row in (-2.2, 2.2):
    for k in range(9):
        a = 2 * math.pi * (k + (0.5 if row > 0 else 0)) / 9
        out = fx * math.cos(a) + fz * math.sin(a)
        stud("ForeArm", True, on(band, center + fu * row + out * 14, -out), out, 0.95, 1.1)
for y in (-36, -44, -52):
    x = float(opening(A([[0, y, 0]]))[0]) + 2.4
    stud("Spine1" if y > -48 else "Spine", True, on(vest, [x, y, 40], [0, 0, -1]), [0.25, 0, 1], 0.95, 0.5, around=14)
stud("Spine2", False, on(vest, [12.5, -34, 40], [0, 0, -1]), [0.35, 0.1, 1], 2.5, 0.55, around=22, notch=0.7)
stud("Hips", False, on(jeans, [0, -60.5, 40], [0, 0, -1]), [0, 0, 1], 3.0, 0.7, around=22)
metal = av.make("Metal", MV, MF, "metal")
count = len(metal.data.vertices)
av.bind(metal, rig, {name: np.isin(np.arange(count), idx).astype(float) for name, idx in MB.items()})

av.export(OUT)
if RENDER:
    av.render(RENDER, os.path.join(os.path.dirname(OUT), "frog.glb"), 150, -30, HEAD_SCALE)

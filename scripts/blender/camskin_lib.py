"""Outils communs aux generateurs de skins camera (Blender, sans modelisation manuelle).

Utilise par make_frog.py et make_dragon.py. Repere de travail = repere "visage canonique"
MediaPipe en cm (+Y haut, +Z vers l'avant du visage) ; les coordonnees sont ecrites dans ce
repere puis converties pour Blender (Z haut). L'export glTF (+Y up) retombe sur le repere
d'origine.

Convention des noeuds et cles de forme exportes (lus par le moteur 3D, cf. docs/camskin-3d.md) :
- noeud `Jaw` (machoire), `EyeLeft` / `EyeRight` (globes oculaires, +X = oeil "Left") ;
- shape keys nommees comme les blendshapes MediaPipe (eyeBlink*, cheekPuff, noseSneer*,
  mouthUpperUp*) et `nostrilBreath` (respiration, pilotee par le temps).
"""
import math
import os
import sys

import bmesh
import bpy
from mathutils import Euler, Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
RENDER_DIR = ARGV[ARGV.index("--render") + 1] if "--render" in ARGV else None
HIDE = ARGV[ARGV.index("--hide") + 1] if "--hide" in ARGV else None  # debug : masque les objets au prefixe donne

M = {}  # materiaux de la scene courante, par nom


def to_blender(p):
    """glTF (x, y, z) -> Blender (x, -z, y) : rotation pure, aucun retournement de faces."""
    return Vector((p[0], -p[2], p[1]))


def gltf_co(co):
    return Vector((co.x, co.z, -co.y))


def blender_co(p):
    return Vector((p.x, -p.z, p.y))


def material(name, color, rough=0.5, spec=0.35):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Metallic"].default_value = 0.0
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = spec
    return mat


def init_scene(palette):
    """Scene vide + materiaux. `palette` : nom -> (couleur RGB, rugosite)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    M.clear()
    for name, (color, rough) in palette.items():
        M[name] = material(name, color, rough)


# --- Primitives --------------------------------------------------------------------------
def make_object(name, bm, mats, parent=None, origin=(0, 0, 0)):
    """Convertit un bmesh (coordonnees glTF) en objet Blender, recentre sur `origin`."""
    for v in bm.verts:
        v.co = to_blender((v.co.x - origin[0], v.co.y - origin[1], v.co.z - origin[2]))
    bm.normal_update()
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    mesh.polygons.foreach_set("use_smooth", [True] * len(mesh.polygons))
    for key in mats:
        mesh.materials.append(M[key])
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    if parent is not None:
        obj.parent = parent  # sommets deja relatifs au pivot du parent : location locale nulle
    else:
        obj.location = to_blender(origin)
    return obj


def ellipsoid_bm(center, radii, segments=40, rings=24, cut=None, mat_index=0, cap_mat=None,
                 smile=None, lower_mat=None, rot=None, squash=None):
    """Ellipsoide (repere glTF).

    - `cut=(axe, valeur, garder)` coupe par un plan et rebouche ('+' garde le dessus, '-' le dessous) ;
    - `rot=(rx, ry, rz)` en degres : rotation autour du centre, avant la coupe ;
    - `squash=(kx, ky, kz)` : exposants < 1 qui carrent l'ellipsoide (boite arrondie, formes plus anguleuses) ;
    - `lower_mat=(seuil, index)` : faces dont le centre est sous `seuil` (en Y) prennent ce materiau ;
    - `smile=(amplitude, largeur, etendue, y_bouche)` releve les commissures de la bouche. Meme
      deformation pour la tete, le museau et la machoire : la couture reste fermee.
    """
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segments, v_segments=rings, radius=1.0)
    rotation = Euler([math.radians(a) for a in rot], "XYZ").to_matrix() if rot else None
    for v in bm.verts:
        # create_uvsphere a +Z pour axe polaire : on le remappe pour que +Y soit le pole.
        unit = Vector((v.co.x, v.co.z, -v.co.y))
        if squash:
            unit = Vector([math.copysign(abs(u) ** k, u) for u, k in zip(unit, squash)])
        local = Vector((unit.x * radii[0], unit.y * radii[1], unit.z * radii[2]))
        if rotation is not None:
            local = rotation @ local
        v.co = Vector(center) + local
    for f in bm.faces:
        f.material_index = mat_index
    if cut:
        axis, value, keep = cut
        normal = Vector((1 if axis == "x" else 0, 1 if axis == "y" else 0, 1 if axis == "z" else 0))
        geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
        bmesh.ops.bisect_plane(
            bm, geom=geom, plane_co=normal * value, plane_no=normal,
            clear_inner=(keep == "+"), clear_outer=(keep == "-"),
        )
        # Les sommets restes sur le plan forment la boucle a reboucher.
        boundary = [e for e in bm.edges if e.is_boundary]
        if boundary:
            res = bmesh.ops.edgeloop_fill(bm, edges=boundary)
            for f in res["faces"]:
                f.material_index = cap_mat if cap_mat is not None else mat_index
    if lower_mat:
        threshold, index = lower_mat
        for f in bm.faces:
            if f.material_index == mat_index and f.calc_center_median().y < threshold:
                f.material_index = index
    if smile:
        amplitude, width, spread, mouth_y = smile
        for v in bm.verts:
            v.co.y += amplitude * (v.co.x / width) ** 2 * math.exp(-(((v.co.y - mouth_y) / spread) ** 2))
    return bm


def add_ellipsoid(name, center, radii, mats, parent=None, origin=None, **kw):
    bm = ellipsoid_bm(center, radii, **kw)
    return make_object(name, bm, mats, parent, origin if origin is not None else (0, 0, 0))


def bezier(p0, p1, p2, steps=14):
    """Points d'une courbe de Bezier quadratique (listes de Vector)."""
    p0, p1, p2 = Vector(p0), Vector(p1), Vector(p2)
    return [(1 - t) ** 2 * p0 + 2 * (1 - t) * t * p1 + t ** 2 * p2 for t in (i / (steps - 1) for i in range(steps))]


def tube_bm(points, radii, segments=14, mat_index=0):
    """Tube effile le long d'une polyligne (corne, pique, croc), ferme aux deux bouts."""
    bm = bmesh.new()
    rings = []
    previous_normal = None
    for i, (p, r) in enumerate(zip(points, radii)):
        tangent = ((points[i + 1] - p) if i < len(points) - 1 else (p - points[i - 1])).normalized()
        if previous_normal is None:
            ref = Vector((0, 0, 1)) if abs(tangent.z) < 0.9 else Vector((1, 0, 0))
            normal = tangent.cross(ref).normalized()
        else:  # transport parallele : evite que le tube se torde
            normal = (previous_normal - tangent * previous_normal.dot(tangent)).normalized()
        binormal = tangent.cross(normal)
        previous_normal = normal
        angles = [2 * math.pi * j / segments for j in range(segments)]
        rings.append([bm.verts.new(p + (normal * math.cos(a) + binormal * math.sin(a)) * r) for a in angles])
    for a, b in zip(rings, rings[1:]):
        for j in range(segments):
            k = (j + 1) % segments
            bm.faces.new((a[j], a[k], b[k], b[j]))
    bm.faces.new(rings[0])
    bm.faces.new(list(reversed(rings[-1])))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.material_index = mat_index
    return bm


def add_tube(name, points, radii, mats, parent=None, origin=None, **kw):
    bm = tube_bm(points, radii, **kw)
    return make_object(name, bm, mats, parent, origin if origin is not None else (0, 0, 0))


def add_empty(name, location):
    bpy.ops.object.empty_add(type="PLAIN_AXES", location=to_blender(location))
    obj = bpy.context.active_object
    obj.name = name
    return obj


def add_shape_key(obj, name, transform):
    """Cle de forme : `transform(p)` recoit un sommet (repere glTF local) et rend sa nouvelle position."""
    if obj.data.shape_keys is None:
        obj.shape_key_add(name="Basis")
    key = obj.shape_key_add(name=name)
    for i, v in enumerate(obj.data.vertices):
        key.data[i].co = blender_co(transform(gltf_co(v.co)))
    key.value = 0.0  # Blender cree les cles a 1.0 : le repos doit etre a 0
    return key


def merge_blend(objs, name, voxel=0.3, iterations=7, keep_y=None):
    """Fusionne des volumes en un seul (union par remaillage voxel) et adoucit les raccords.

    Les pieces qui se croisent (crane + museau, arcades, pommettes...) forment sinon des aretes
    vives a leur intersection. Apres l'union, un lissage de Taubin (sans retrecissement) arrondit
    ces raccords ; les sommets a la hauteur `keep_y` (bord de la bouche, qui doit rester net pour
    la couture avec la machoire) ne bougent pas.
    """
    obj = join_objects(objs, name)
    mod = obj.modifiers.new("union", "REMESH")
    mod.mode = "VOXEL"
    mod.voxel_size = voxel
    mod.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=mod.name)

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    fixed = {v.index for v in bm.verts if keep_y is not None and abs(v.co.z - keep_y) < 0.08}
    for _ in range(iterations):
        for lam in (0.5, -0.53):
            moved = {}
            for v in bm.verts:
                if v.index in fixed or not v.link_edges:
                    continue
                avg = sum((e.other_vert(v).co for e in v.link_edges), Vector()) / len(v.link_edges)
                moved[v.index] = v.co + lam * (avg - v.co)
            for i, co in moved.items():
                bm.verts[i].co = co
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
    obj.data.update()
    return obj


# --- Yeux --------------------------------------------------------------------------------
def build_eye(sx, pos, globe_dz, globe_r, globe_mat, pupil, lid_radius, lid_open_cut,
              bump=None, iris=None, gaze=(0.12, 0.1, 1.0)):
    """Oeil complet du cote `sx` (+1 = oeil "Left" de MediaPipe).

    Noeud `EyeLeft`/`EyeRight` (pivot au centre du globe : le suivi du regard le fait tourner),
    bosse de peau facultative, globe, iris facultatif, pupille, paupiere. La paupiere est une
    sphere ecrasee sous un seuil (etat ouvert = mesh de base) ; sa cle de clignement redonne la
    sphere complete. `pupil` / `iris` = (rayons, distance au centre, materiau).
    """
    tag = "G" if sx < 0 else "D"
    cx, cy, cz = sx * pos[0], pos[1], pos[2]
    if bump:
        radii, offset = bump
        add_ellipsoid(f"Bosse{tag}", (cx + offset[0], cy + offset[1], cz + offset[2]), radii, ["peau"])
    gc = (cx, cy, cz + globe_dz)
    eye = add_empty("EyeLeft" if sx > 0 else "EyeRight", gc)
    add_ellipsoid(f"Globe{tag}", gc, (globe_r,) * 3, [globe_mat], parent=eye, origin=gc)
    d = Vector((sx * gaze[0], gaze[1], gaze[2])).normalized()
    c = Vector(gc)
    if iris:
        radii, dist, mat = iris
        add_ellipsoid(f"Iris{tag}", tuple(c + d * dist), radii, [mat], parent=eye, origin=gc)
    radii, dist, mat = pupil
    add_ellipsoid(f"Pupille{tag}", tuple(c + d * dist), radii, [mat], parent=eye, origin=gc)

    full = []
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=32, v_segments=20, radius=1.0)
    for v in bm.verts:
        p = Vector((v.co.x * lid_radius, v.co.z * lid_radius, -v.co.y * lid_radius))
        full.append(p.y)
        v.co = Vector((gc[0] + p.x, gc[1] + max(p.y, lid_open_cut), gc[2] + p.z))
    for f in bm.faces:
        f.material_index = 0
    obj = make_object(f"Paupiere{tag}", bm, ["peau"], origin=gc)
    obj.shape_key_add(name="Basis")
    closed = obj.shape_key_add(name="eyeBlinkLeft" if sx > 0 else "eyeBlinkRight")
    for i, v in enumerate(obj.data.vertices):
        closed.data[i].co = Vector((v.co.x, v.co.y, full[i]))  # Blender local : z = hauteur glTF
    closed.value = 0.0  # repos = oeil ouvert
    return obj


# --- Museau : cles de nez ----------------------------------------------------------------
def add_nose_keys(muzzle, nostrils, nose_y, nostril_x, nostril_z, mouth_y):
    """Froncement de nez (noseSneer*), respiration (nostrilBreath) et levre superieure
    (mouthUpperUp*). `nostrils` : liste de (cote, objet narine). +X = cote "Left"."""
    def centre(sx):
        return Vector((sx * nostril_x, nose_y, nostril_z))

    for sx, nostril in nostrils:
        name = "noseSneerLeft" if sx > 0 else "noseSneerRight"
        c = centre(sx)
        add_shape_key(nostril, name, lambda p, c=c: c + (p - c) * 1.5 + Vector((0, 0.35, 0.1)))

        def lift(p, c=c):
            w = max(0.0, 1.0 - (p - c).length / 6.5) ** 2
            return p + Vector((0, 0.9 * w, 0.15 * w))
        add_shape_key(muzzle, name, lift)

    for sx, nostril in nostrils:
        c = centre(sx)
        add_shape_key(nostril, "nostrilBreath", lambda p, c=c: c + (p - c) * 1.3 + Vector((0, 0.12, 0.05)))

    def breath(p):
        w = max(max(0.0, 1.0 - (p - centre(sx)).length / 7.0) ** 2 for sx in (-1, 1))
        return p + Vector((0, 0.3 * w, 0.1 * w))
    add_shape_key(muzzle, "nostrilBreath", breath)

    for sx, name in ((1, "mouthUpperUpLeft"), (-1, "mouthUpperUpRight")):
        def upper(p, sx=sx):
            side = max(0.0, min(1.0, 0.5 + 0.5 * (p.x * sx) / 4.0))
            low = max(0.0, min(1.0, (mouth_y + 3.4 - p.y) / 3.4))
            front = max(0.0, min(1.0, (p.z - 3.0) / 6.0))
            k = side * low * front
            return p + Vector((0, 0.9 * k, 0.2 * k))
        add_shape_key(muzzle, name, upper)


def add_cheek_key(head, centre_y=-2.0, limit_y=6.0):
    """cheekPuff : les cotes de la tete gonflent."""
    def puff(p):
        side = abs(p.x)
        if side > 4.5 and p.y < limit_y:
            k = min(1.0, (side - 4.5) / 5.0) * max(0.0, 1.0 - abs(p.y - centre_y) / 8.0)
            return Vector((p.x * (1 + 0.14 * k), p.y, p.z))
        return p
    add_shape_key(head, "cheekPuff", puff)


# --- Tete en maillage continu (coupes + subdivision) ---------------------------------------
# La tete est decrite par des coupes transversales successives, de la nuque au bout du museau (comme les
# couples d'une coque). Chaque coupe a un arc superieur (crane, machoire superieure) et un arc inferieur
# (machoire inferieure), qui se rejoignent sur la ligne de la bouche. En avant de la commissure, cette
# ligne est une fente : les deux levres sont des sommets distincts, relies a l'interieur de la gueule
# (palais, plancher, gorge). Le tout forme UNE surface fermee, lissee par subdivision, puis skinnee sur
# deux os (`Head`, `Jaw`) : la peau des joues s'etire quand la machoire s'ouvre.
def smoothstep(lo, hi, v):
    if hi == lo:
        return 1.0 if v >= hi else 0.0
    t = max(0.0, min(1.0, (v - lo) / (hi - lo)))
    return t * t * (3 - 2 * t)


RING_KEYS = ("z", "wu", "cyu", "hu", "ym", "hd", "tuck")


def ring_at(rings, z):
    """Coupe interpolee a la profondeur z (lineaire entre les coupes de `rings`, triees par z)."""
    if z <= rings[0]["z"]:
        return dict(rings[0])
    for a, b in zip(rings, rings[1:]):
        if z <= b["z"]:
            t = (z - a["z"]) / (b["z"] - a["z"])
            return {k: a[k] + (b[k] - a[k]) * t for k in RING_KEYS}
    return dict(rings[-1])


def ring_upper(P, t, ex=0.85, ey=0.8):
    """Point (x >= 0, y) de l'arc superieur : t=0 sommet du crane, t=1 levre superieure.
    Superellipse de demi-largeur `wu` centree en `cyu` ; elle redescend sous son centre jusqu'a la ligne
    de bouche `ym`, ou la largeur vaut wu * (1 - tuck) (la machoire est plus etroite que le crane)."""
    tuck = max(0.0, min(0.9, P["tuck"]))
    if tuck < 1e-4 or P["cyu"] - P["ym"] < 1e-3:
        th_end = math.pi / 2
        cyu = P["ym"]
        hu = P["hu"] + (P["cyu"] - P["ym"])
        rb = 1.0
    else:
        th_end = math.pi - math.asin((1 - tuck) ** (1 / ex))
        cyu, hu = P["cyu"], P["hu"]
        rb = (cyu - P["ym"]) / ((-math.cos(th_end)) ** ey)
    th = th_end * t
    x = P["wu"] * max(0.0, math.sin(th)) ** ex
    c = math.cos(th)
    y = cyu + hu * c ** ey if c >= 0 else cyu - rb * (-c) ** ey
    return x, y


def lip_width(P):
    return P["wu"] * (1 - max(0.0, min(0.9, P["tuck"])))


def ring_lower(P, t, inset=0.0, el=0.9):
    """Point (x >= 0, y) de l'arc inferieur : t=0 levre inferieure, t=1 dessous du menton."""
    th = math.pi / 2 * (1 - t)
    x = (lip_width(P) - inset) * math.sin(th) ** el
    y = P["ym"] - (0.05 if inset else 0.0) - P["hd"] * math.cos(th) ** el
    return x, y


def build_lofted_head(name, rings, commissure, mats, back_pole, tip_z, upper_segments=7, lower_segments=5,
                      inset=1.0, palate=2.5, floor=2.2, throat=4.5, subdiv=2, tip_drop=0.0):
    """Construit la tete (maillage de controle puis subdivision). `rings` : coupes triees de la nuque au
    museau ; `commissure` : index de la coupe ou la bouche commence ; `tip_drop` : crochet du bout de la levre
    superieure (cm sous la ligne de bouche, bec de rapace). `mats` : [peau, bouche, ventre, gorge].
    Retourne (objet, poids) ; les groupes de sommets `Jaw`, `Head` et `inner` (interieur de la gueule) sont poses."""
    bm = bmesh.new()
    jaw_w = {}
    inner_w = {}
    U, L, ic, last = upper_segments, lower_segments, commissure, len(rings) - 1
    z_c = rings[ic]["z"]

    def vert(co, jaw, inner=0.0):
        v = bm.verts.new(co)
        jaw_w[v] = jaw
        inner_w[v] = inner
        return v

    def lower_weight(z):
        # Sous la ligne de bouche : la machoire prend la main progressivement en avant de la charniere.
        return smoothstep(z_c - 8.5, z_c + 2.0, z)

    up = {1: [], -1: []}
    lo = {1: [], -1: []}
    for i, P in enumerate(rings):
        z = P["z"]
        ins = 0.0 if i <= ic else inset * min(1.0, (i - ic) / 2)
        wl = lower_weight(z)
        # Pres de la commissure, la levre superieure suit un peu la machoire et inversement : la peau s'etire.
        near = max(0.0, 1 - abs(i - ic) / 2.5) if i >= ic else 0.0
        top = vert((0, ring_upper(P, 0)[1], z), 0.0)
        bottom = vert((0, ring_lower(P, 1, ins)[1], z), wl)
        for side in (1, -1):
            row = [top]
            for k in range(1, U + 1):
                x, y = ring_upper(P, k / U)
                lipness = (k / U) ** 3
                if i < ic:
                    w = wl * 0.5 * lipness
                elif i == ic:
                    w = 0.5 * lipness
                else:
                    w = 0.3 * near * lipness
                row.append(vert((side * x, y, z), w))
            up[side].append(row)
            low = [row[U]] if i <= ic else [vert((side * ring_lower(P, 0, ins)[0], ring_lower(P, 0, ins)[1], z), wl * (1 - 0.3 * near))]
            for k in range(1, L):
                x, y = ring_lower(P, k / L, ins)
                low.append(vert((side * x, y, z), wl))
            low.append(bottom)
            lo[side].append(low)

    def quad(a, b, c, d, mat):
        f = bm.faces.new((a, b, c, d))
        f.material_index = mat

    def tri(a, b, c, mat):
        if a is b or b is c or a is c:
            return
        f = bm.faces.new((a, b, c))
        f.material_index = mat

    for i in range(last):
        for side in (1, -1):
            for k in range(U):
                quad(up[side][i][k], up[side][i][k + 1], up[side][i + 1][k + 1], up[side][i + 1][k], 0)
            for k in range(L):
                a, b, c, d = lo[side][i][k], lo[side][i][k + 1], lo[side][i + 1][k + 1], lo[side][i + 1][k]
                mat = 2 if k >= L - 2 and i >= 2 else 0
                if a is d:  # commissure : le quad degenere en triangle
                    tri(a, b, c, mat)
                else:
                    quad(a, b, c, d, mat)

    def loop_fan(loop, centre, mat):
        for a, b in zip(loop, loop[1:]):
            tri(a, b, centre, mat)

    # Nuque : eventail ferme sur un pole.
    pole = vert(back_pole, 0.0)
    ring0 = up[1][0] + lo[1][0][1:] + list(reversed(lo[-1][0]))[1:] + list(reversed(up[-1][0]))[1:]
    loop_fan(ring0, pole, 0)
    # Bout du museau : un eventail par machoire, autour du milieu de chaque levre.
    Pl = rings[last]
    u_tip = vert((0, Pl["ym"] + 0.15 - tip_drop, tip_z), 0.0)
    l_tip = vert((0, Pl["ym"] - 0.1, tip_z - inset * 0.8), 1.0)
    loop_fan(list(reversed(up[-1][last])) + up[1][last][1:], u_tip, 0)
    loop_fan(lo[1][last] + list(reversed(lo[-1][last]))[1:], l_tip, 0)

    # Interieur de la gueule : palais (suit le crane) et plancher (suit la machoire), de levre a levre.
    K = 4
    in_up, in_lo = [], []
    for i in range(ic, last + 1):
        P = rings[i]
        z = P["z"]
        wm = lip_width(P)
        ins = 0.0 if i <= ic else inset * min(1.0, (i - ic) / 2)
        wl = lower_weight(z)
        arch = min(palate, P["hu"] * 0.3)
        depth = min(floor, P["hd"] * 0.5)
        xs = [1.0] + [1 - 2 * (k + 1) / (K + 1) for k in range(K)] + [-1.0]
        wg_u, wg_l = max(0.6, wm - 1.1), max(0.5, wm - ins - 0.9)
        row_u = [up[1][i][U]] + [vert((f * wg_u, P["ym"] + 0.1 + arch * (1 - f * f), z), 0.0, 1.0) for f in xs] + [up[-1][i][U]]
        row_l = [lo[1][i][0]] + [vert((f * wg_l, P["ym"] - 0.25 - depth * (1 - f * f), z), wl, 1.0) for f in xs] + [lo[-1][i][0]]
        in_up.append(row_u)
        in_lo.append(row_l)
    for rows in (in_up, in_lo):
        for a, b in zip(rows, rows[1:]):
            for k in range(len(a) - 1):
                if a[k] is a[k + 1]:
                    continue
                quad(a[k], a[k + 1], b[k + 1], b[k], 1)
    loop_fan(in_up[-1], u_tip, 1)
    loop_fan(in_lo[-1], l_tip, 1)
    # Gorge : poche sombre derriere la commissure, fermee au fond.
    def back(v, jaw):
        return vert((v.co.x * 0.55, rings[ic]["ym"] + (v.co.y - rings[ic]["ym"]) * 0.7, v.co.z - throat), jaw, 1.0)
    back_u = [back(v, 0.2) for v in in_up[0]]
    back_l = [back_u[0]] + [back(v, 0.6) for v in in_lo[0][1:-1]] + [back_u[-1]]
    for front, rear in ((in_up[0], back_u), (in_lo[0], back_l)):
        for k in range(len(front) - 1):
            quad(front[k], front[k + 1], rear[k + 1], rear[k], 3)
    cap = bm.faces.new(back_u + list(reversed(back_l[1:-1])))
    cap.material_index = 3

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    order = list(bm.verts)
    jaw_list = [jaw_w[v] for v in order]
    inner_list = [inner_w[v] for v in order]
    obj = make_object(name, bm, mats)
    for group, values in (("Jaw", jaw_list), ("Head", [1 - w for w in jaw_list]), ("inner", inner_list)):
        vg = obj.vertex_groups.new(name=group)
        for index, w in enumerate(values):
            if w > 0:
                vg.add([index], w, "REPLACE")
    return subdivide_smooth(obj, subdiv)


def subdivide_smooth(obj, subdiv):
    """Applique `subdiv` niveaux de subdivision (0 = aucun) puis un ombrage lisse ; rend `obj`."""
    if subdiv:
        bpy.context.view_layer.objects.active = obj
        mod = obj.modifiers.new("subdiv", "SUBSURF")
        mod.levels = subdiv
        bpy.ops.object.modifier_apply(modifier=mod.name)
    obj.data.polygons.foreach_set("use_smooth", [True] * len(obj.data.polygons))
    return obj


def join_objects(objs, name):
    """Fusionne des pieces rigides en un seul objet (un seul maillage a dessiner au lieu de dizaines)."""
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    obj.data.name = name
    return obj


def paint(obj, colour, material=None):
    """Couleur par sommet : `colour(p, n)` rend (r, g, b) lineaire (p, n en repere glTF). Le materiau `material`
    (nom) lit cette couleur comme couleur de base : elle est exportee dans le .glb (COLOR_0) et multipliee par le
    moteur avec la texture procedurale. Sans image ni UV."""
    layer = obj.data.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    for v in obj.data.vertices:
        r, g, b = colour(gltf_co(v.co), gltf_co(v.normal))
        layer.data[v.index].color = (r, g, b, 1.0)
    obj.data.color_attributes.active_color = layer
    obj.data.color_attributes.render_color_index = 0
    if material:
        mat = M[material]
        node = mat.node_tree.nodes.new("ShaderNodeVertexColor")
        node.layer_name = "Col"
        mat.node_tree.links.new(node.outputs["Color"], mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"])


def group_weights(obj, name):
    """Poids du groupe `name` pour chaque sommet (0 si le sommet n'y est pas)."""
    index = obj.vertex_groups[name].index
    out = [0.0] * len(obj.data.vertices)
    for v in obj.data.vertices:
        for g in v.groups:
            if g.group == index:
                out[v.index] = g.weight
    return out


def sculpt(obj, field, skip=None):
    """Deplace chaque sommet le long de sa normale de `field(p, n)` cm (p, n en repere glTF) : modele les
    reliefs (arcades, orbites, aretes) sans toucher a la topologie. `skip` : poids par sommet a exclure (> 0,5)."""
    moves = []
    for v in obj.data.vertices:
        if skip and skip[v.index] > 0.5:
            continue
        n = gltf_co(v.normal)
        d = field(gltf_co(v.co), n)
        if abs(d) > 1e-4:
            moves.append((v.index, v.co + blender_co(n * d)))
    for index, co in moves:
        obj.data.vertices[index].co = co
    obj.data.update()


def dist_to_polyline(p, pts):
    best = 1e9
    for a, b in zip(pts, pts[1:]):
        ab = b - a
        t = max(0.0, min(1.0, (p - a).dot(ab) / max(1e-9, ab.dot(ab))))
        best = min(best, (p - (a + ab * t)).length)
    return best


def add_weighted_key(obj, name, transform, tags):
    """Cle de forme dont `transform(p, tag)` recoit aussi les etiquettes du sommet (dict de poids : jaw, inner).
    Les sommets deplaces de moins d'un centieme de mm restent strictement au repos (export creux, fichier leger)."""
    if obj.data.shape_keys is None:
        obj.shape_key_add(name="Basis")
    key = obj.shape_key_add(name=name)
    for i, v in enumerate(obj.data.vertices):
        p = gltf_co(v.co)
        q = transform(p, {k: w[i] for k, w in tags.items()})
        if (q - p).length > 1e-3:
            key.data[i].co = blender_co(q)
    key.value = 0.0
    return key


# --- Armature : os `Head` (fixe) et `Jaw` (charniere de la machoire) -----------------------
def make_rig(jaw_pivot):
    """Armature a deux os. L'os `Jaw` part de la charniere vers l'avant, son axe X local = axe X du modele :
    une rotation positive autour de X l'ouvre (convention du manifeste : jaw.axis [1, 0, 0])."""
    arm = bpy.data.armatures.new("Rig")
    rig = bpy.data.objects.new("Rig", arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    head = arm.edit_bones.new("Head")
    head.head = (0, 0, 0)
    head.tail = (0, 0, 5)
    jaw = arm.edit_bones.new("Jaw")
    jaw.head = to_blender(jaw_pivot)
    jaw.tail = to_blender((jaw_pivot[0], jaw_pivot[1], jaw_pivot[2] + 6))
    jaw.parent = head
    jaw.align_roll((0, 0, -1))
    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


def skin(obj, rig, bone=None):
    """Attache `obj` a l'armature. `bone` : tout l'objet suit cet os (piece rigide : dent, pique, langue) ;
    sans `bone`, les groupes de sommets `Head` / `Jaw` deja poses sont utilises."""
    if bone:
        vg = obj.vertex_groups.new(name=bone)
        vg.add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    mod = obj.modifiers.new("rig", "ARMATURE")
    mod.object = rig
    obj.parent = rig
    return obj


def set_jaw(rig, degrees):
    bone = rig.pose.bones["Jaw"]
    bone.rotation_mode = "XYZ"
    bone.rotation_euler = (math.radians(degrees), 0, 0)


# --- Corps : membres en tubes continus, skinnes sur des os "a plat" ---------------------------
# Le moteur (skin3d.js) place chaque os du corps directement dans le repere de la camera : origine sur une
# articulation suivie, +Y vers la suivante, echelle propre. Les os n'ont donc PAS de parent, et leur repere
# de repos est exactement celui que le moteur calcule pour la pose de repos (cf. docs/camskin-3d.md, "Corps").
def make_flat_rig(name, bones):
    """Armature du corps. `bones` : (nom, origine, axe Y, axe X, longueur[, parent]), vecteurs en repere glTF.
    Sans parent, l'os est "a plat" (pose directement par le moteur) ; avec un parent (phalanges d'une main), il
    suit son parent et le moteur ne regle que sa rotation locale."""
    arm = bpy.data.armatures.new(name)
    rig = bpy.data.objects.new(name, arm)
    bpy.context.scene.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for bone_name, head, y_axis, x_axis, length, *parent in bones:
        head, y_axis, x_axis = Vector(head), Vector(y_axis).normalized(), Vector(x_axis).normalized()
        bone = arm.edit_bones.new(bone_name)
        bone.head = to_blender(head)
        bone.tail = to_blender(head + y_axis * length)
        bone.align_roll(to_blender(x_axis.cross(y_axis)))
        if parent:
            bone.parent = arm.edit_bones[parent[0]]
            bone.use_connect = False
    bpy.ops.object.mode_set(mode="OBJECT")
    for bone_name, _head, _y, x_axis, *_rest in bones:
        got = arm.bones[bone_name].matrix_local.to_3x3() @ Vector((1, 0, 0))  # repere de l'armature, meme pour un os enfant
        if got.dot(to_blender(Vector(x_axis).normalized())) < 0.99:
            raise RuntimeError(f"os {bone_name} : axe X de repos inattendu {tuple(got)}")
    return rig


def build_tube(name, rings, mats, around=12, subdiv=2, cap=0.6):
    """Tube continu a sections elliptiques, ferme aux deux bouts, lisse par subdivision.
    `rings` : dicts { c: centre, x / z: axes unitaires de la section, rx, rz, e: exposant (1 = ellipse, < 1 = plus
    carre), w: { os: poids } }. Les groupes de sommets des os sont poses (a attacher ensuite avec `skin`)."""
    bm = bmesh.new()
    weights = {}
    loops = []
    for ring in rings:
        c, ax, az, e = Vector(ring["c"]), Vector(ring["x"]), Vector(ring["z"]), ring.get("e", 1.0)
        loop = []
        for j in range(around):
            a = 2 * math.pi * j / around
            cs, sn = math.cos(a), math.sin(a)
            v = bm.verts.new(c + ax * (math.copysign(abs(cs) ** e, cs) * ring["rx"]) + az * (math.copysign(abs(sn) ** e, sn) * ring["rz"]))
            weights[v] = ring["w"]
            loop.append(v)
        loops.append(loop)
    for a, b in zip(loops, loops[1:]):
        for j in range(around):
            k = (j + 1) % around
            bm.faces.new((a[j], a[k], b[k], b[j]))
    for loop, ring, neighbour in ((loops[0], rings[0], rings[1]), (loops[-1], rings[-1], rings[-2])):
        axis = (Vector(ring["c"]) - Vector(neighbour["c"])).normalized()
        pole = bm.verts.new(Vector(ring["c"]) + axis * (min(ring["rx"], ring["rz"]) * cap))
        weights[pole] = ring["w"]
        for j in range(around):
            bm.faces.new((loop[j], loop[(j + 1) % around], pole))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    per_vertex = [weights[v] for v in bm.verts]
    obj = make_object(name, bm, mats)
    for index, w in enumerate(per_vertex):
        for bone, value in w.items():
            if value > 0:
                (obj.vertex_groups.get(bone) or obj.vertex_groups.new(name=bone)).add([index], value, "REPLACE")
    return subdivide_smooth(obj, subdiv)


def rigid(obj, bone):
    """Marque une piece rigide : tous ses sommets suivent `bone` (a fusionner puis attacher avec `skin`)."""
    obj.vertex_groups.new(name=bone).add(list(range(len(obj.data.vertices))), 1.0, "REPLACE")
    return obj


def weigh(obj, weights):
    """Poids de peau par sommet : `weights(p)` rend { os: poids } pour le point p (repere glTF de l'objet)."""
    for v in obj.data.vertices:
        for bone, value in weights(gltf_co(v.co)).items():
            if value > 1e-4:
                (obj.vertex_groups.get(bone) or obj.vertex_groups.new(name=bone)).add([v.index], value, "REPLACE")
    return obj


def place(obj, origin, x_axis, y_axis, z_axis, mirror=False):
    """Amene un objet modele dans un repere local (x, y, z) vers le repere du modele. `mirror` retourne d'abord
    l'axe X local (piece gauche tiree d'une piece droite) ; les faces sont alors remises a l'endroit."""
    origin, x_axis, y_axis, z_axis = Vector(origin), Vector(x_axis), Vector(y_axis), Vector(z_axis)
    for v in obj.data.vertices:
        g = gltf_co(v.co)
        v.co = blender_co(origin + x_axis * (-g.x if mirror else g.x) + y_axis * g.y + z_axis * g.z)
    if mirror:
        obj.data.flip_normals()
    obj.data.update()
    return obj


# --- Export et apercus -------------------------------------------------------------------
def export_glb(out_dir, filename):
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.object.select_all(action="SELECT")
    path = os.path.join(out_dir, filename)
    bpy.ops.export_scene.gltf(
        filepath=path, export_format="GLB", export_apply=False, export_morph=True,
        export_morph_normal=True, export_yup=True, use_selection=False,
    )
    print("EXPORT", path, os.path.getsize(path), "octets")


def setup_render(resolution, lights, lens=None, ortho_scale=None):
    """Prepare le rendu d'apercus (Eevee, fond gris-bleu) : `lights` = (nom, position, energie) de lampes
    ponctuelles ; camera perspective (`lens`) ou orthographique (`ortho_scale`). Rend (scene, camera)."""
    os.makedirs(RENDER_DIR, exist_ok=True)
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = resolution
    scene.render.film_transparent = False
    scene.world = bpy.data.worlds.new("w")
    scene.world.use_nodes = True
    scene.world.node_tree.nodes["Background"].inputs[0].default_value = (0.33, 0.38, 0.45, 1)
    for name, loc, energy in lights:
        light = bpy.data.objects.new(name, bpy.data.lights.new(name, "POINT"))
        light.data.energy = energy
        light.location = loc
        scene.collection.objects.link(light)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    if ortho_scale:
        cam.data.type = "ORTHO"
        cam.data.ortho_scale = ortho_scale
    elif lens:
        cam.data.lens = lens
    scene.collection.objects.link(cam)
    scene.camera = cam
    return scene, cam


def render_previews(prefix, jaw, jaw_deg=22, views=None, dist=62):
    """Rend des apercus PNG (Eevee) dans --render DOSSIER ; `--hide prefixe` masque des objets."""
    if not RENDER_DIR:
        return
    if HIDE:
        for o in bpy.data.objects:
            if o.name.startswith(HIDE):
                o.hide_render = True
    scene, cam = setup_render((640, 640), (("key", (14, -16, 18), 2500), ("fill", (-16, -8, 6), 900)), lens=70)
    target = Vector((0, 0, 4))
    for label, yaw, pitch, open_deg in views or (("face", 0, 0, 0), ("trois-quarts", 35, 8, 0), ("bouche", 0, 0, jaw_deg), ("profil", 85, 0, 0)):
        yr, pr = math.radians(yaw), math.radians(pitch)
        # Repere Blender : la face regarde -Y ; la camera est devant (-Y), tournee de `yaw` autour de Z.
        pos = target + Vector((math.sin(yr) * math.cos(pr), -math.cos(yr) * math.cos(pr), math.sin(pr))) * dist
        cam.location = pos
        cam.rotation_euler = (target - pos).to_track_quat("-Z", "Y").to_euler()
        if callable(jaw):  # tete skinnee : la machoire est un os (voir set_jaw)
            jaw(open_deg)
        else:
            jaw.rotation_euler = (math.radians(open_deg), 0, 0)
        scene.render.filepath = os.path.join(RENDER_DIR, f"{prefix}-{label}.png")
        bpy.ops.render.render(write_still=True)
        print("RENDER", scene.render.filepath)

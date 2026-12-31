"""Assemblage d'un skin camera en UN modele : la tete (dessinee avec camskin_lib) et le corps (avatar_lib) sont construits
dans la meme scene, puis reunis ici sur un seul squelette, avec une peau continue au cou.

    import mon_monstre_head as head      # construit la tete a l'import
    import mon_monstre_body as body      # construit le corps dans la meme scene
    skin_lib.assemble(...)               # un squelette, une peau
    skin_lib.finish("mon_monstre", rig)  # export et apercus

Repere : cm, +Y haut, +Z avant, origine au centre du visage (comme les deux bibliotheques).
"""
import heapq
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree

import avatar_lib as av
import camskin_lib as lib

GAP = 0.9        # cm retires de chaque cote de l'intersection, remplaces par la peau de raccord
SHAPE_REACH = 5.5   # cm : distance au raccord ou la forme n'est plus adoucie
WEIGHT_REACH = 7.0  # idem pour les poids des os
COLOUR_REACH = 3.5  # idem pour les couleurs
MOUTH_REACH = 3.5   # cm : autour de la bouche, la forme dessinee est gardee


def _coords(mesh):
    out = np.empty(len(mesh.vertices) * 3)
    mesh.vertices.foreach_get("co", out)
    return out.reshape(-1, 3)


def _parts(bm):
    """Morceaux separes du maillage, en listes de sommets."""
    seen, parts = set(), []
    for start in bm.verts:
        if start in seen:
            continue
        stack, part = [start], []
        seen.add(start)
        while stack:
            v = stack.pop()
            part.append(v)
            for e in v.link_edges:
                o = e.other_vert(v)
                if o not in seen:
                    seen.add(o)
                    stack.append(o)
        parts.append(part)
    return parts


def _keep_largest(bm):
    """Garde le plus gros morceau (le reste etait enferme dans l'autre piece)."""
    parts = _parts(bm)
    keep = max(parts, key=len)
    bmesh.ops.delete(bm, geom=[v for p in parts if p is not keep for v in p], context="VERTS")


def _open(ob, buried):
    """Retire les sommets `buried` et nettoie le bord, qui doit former une seule boucle."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.verts.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.verts[int(i)] for i in np.nonzero(buried)[0]], context="VERTS")
    _keep_largest(bm)
    for _ in range(50):  # dents du bord : faces accrochees par un seul cote, sommets partages par deux boucles
        ears = [f for f in bm.faces if sum(e.is_boundary for e in f.edges) >= 2]
        pinched = {v for v in bm.verts if sum(e.is_boundary for e in v.link_edges) > 2}
        faces = list({*ears, *(f for v in pinched for f in v.link_faces)})
        if not faces:
            break
        bmesh.ops.delete(bm, geom=faces, context="FACES")
        bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context="VERTS")
        _keep_largest(bm)
    bm.to_mesh(ob.data)
    bm.free()


def _loops(bm):
    left = {e for e in bm.edges if e.is_boundary}
    loops = []
    while left:
        edge = left.pop()
        first, v = edge.verts
        loop = [first]
        while v is not first:
            loop.append(v)
            edge = next(e for e in v.link_edges if e in left)
            left.discard(edge)
            v = edge.other_vert(v)
        loops.append(loop)
    return loops


def _bridge(bm, rows=3):
    """Tend la peau entre les deux bords. Rend les sommets du raccord."""
    loops = _loops(bm)
    if len(loops) != 2:
        raise RuntimeError(f"raccord : deux bords attendus, {len(loops)} trouves ({[len(l) for l in loops]})")
    points = [np.array([v.co for v in loop]) for loop in loops]
    centre = (points[0].mean(0) + points[1].mean(0)) / 2
    _, _, axes = np.linalg.svd(np.concatenate([p - p.mean(0) for p in points]), full_matrices=False)
    turned = []
    for loop, p in zip(loops, points):
        angle = np.unwrap(np.arctan2((p - centre) @ axes[1], (p - centre) @ axes[0]))
        if angle[-1] < angle[0]:
            loop, angle = loop[::-1], angle[::-1]
        angle = angle % (2 * math.pi)
        start = int(np.argmin(angle))
        turned.append((loop[start:] + loop[:start], np.maximum.accumulate(np.roll(angle, -start))))
    (a, ta), (b, tb) = turned
    ta, tb = np.append(ta, ta[0] + 2 * math.pi), np.append(tb, tb[0] + 2 * math.pi)
    i = j = 0
    while i < len(a) or j < len(b):
        u, v = a[i % len(a)], b[j % len(b)]
        if j == len(b) or (i < len(a) and ta[i + 1] <= tb[j + 1]):
            face = bm.faces.new((u, a[(i + 1) % len(a)], v))
            i += 1
        else:
            face = bm.faces.new((u, b[(j + 1) % len(b)], v))
            j += 1
        face.smooth = True
    side = {**dict.fromkeys(a, 0), **dict.fromkeys(b, 1)}
    across = [e for e in bm.edges if {side.get(v) for v in e.verts} == {0, 1}]
    made = bmesh.ops.subdivide_edges(bm, edges=across, cuts=rows, use_grid_fill=True)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return [g for g in {*a, *b, *made["geom_inner"]} if g.is_valid and isinstance(g, bmesh.types.BMVert)]


class _Patch:
    """Voisinage du raccord : adoucit n'importe quelle valeur par sommet, de moins en moins en s'eloignant."""

    def __init__(self, bm, seam, reach, frozen):
        distance = {v: 0.0 for v in seam}
        queue = [(0.0, v.index, v) for v in seam]
        heapq.heapify(queue)
        while queue:
            d, _, v = heapq.heappop(queue)
            if d > distance[v]:
                continue
            for e in v.link_edges:
                o, step = e.other_vert(v), d + e.calc_length()
                if step < reach and step < distance.get(o, 1e9) and not frozen(o):
                    distance[o] = step
                    heapq.heappush(queue, (step, o.index, o))
        self.verts = list(distance)
        self.distance = np.array([distance[v] for v in self.verts])
        rim = sorted({o for v in self.verts for e in v.link_edges for o in (e.other_vert(v),) if o not in distance}, key=lambda v: v.index)
        self.all = self.verts + rim
        index = {v: i for i, v in enumerate(self.all)}
        pairs = np.array([(index[v], index[e.other_vert(v)]) for v in self.verts for e in v.link_edges])
        self.rows, self.cols = pairs.T
        self.degree = np.bincount(self.rows, minlength=len(self.verts))[:, None]

    def smooth(self, values, reach, rounds, strength=0.6, keep=1.0):
        """`values` : une ligne par sommet de `self.all` (le pourtour ne bouge pas) ; `keep` : part adoucie, par sommet."""
        n = len(self.verts)
        share = (strength * keep * (1 - av.smooth(0.25 * reach, reach, self.distance)))[:, None]
        values = np.array(values, float)
        for _ in range(rounds):
            mean = np.zeros((n, values.shape[1]))
            np.add.at(mean, self.rows, values[self.cols])
            values[:n] += share * (mean / self.degree - values[:n])
        return values[:n]


def weld(skull, body, field, inner):
    """Peau continue entre la tete et le corps.

    skull, body : maillages fermes qui se croisent au cou ; field(P) : distance au corps (negative dedans), P en repere glTF ;
    inner : 1 pour les sommets de l'interieur de la gueule, laisses tels quels.
    Rend l'objet de la peau et le test « point dans la tete ou au ras du raccord ».
    """
    V = _coords(skull.data)
    inner = np.array(inner)
    outside = inner < 0.5
    # Enveloppe de la tete sans sa gueule : un cou qui debouche dans la bouche est bien dans la tete.
    shell = BVHTree.FromPolygons([tuple(v) for v in V], [tuple(p.vertices) for p in skull.data.polygons if outside[list(p.vertices)].any()])
    up = Vector((0, 0, 1))

    def in_head(p):
        near = shell.find_nearest(p, GAP)[0]
        if near is not None:
            return True
        hits, at = 0, p
        while (hit := shell.ray_cast(at, up))[0] is not None:
            hits, at = hits + 1, hit[0] + up * 1e-4
        return hits % 2 == 1
    B = _coords(body.data)
    top = V[:, 2].min() - GAP
    _open(body, np.array([p[2] > top and in_head(Vector(p)) for p in B]))
    _open(skull, outside & (field(av.to_gltf(V)) < GAP))

    for ob in bpy.context.selected_objects:
        ob.select_set(False)
    names, leftover = (body.name, body.data.name), body.data
    body.select_set(True)
    skull.select_set(True)
    bpy.context.view_layer.objects.active = skull
    bpy.ops.object.join()
    ob, mesh = skull, skull.data
    bpy.data.meshes.remove(leftover)
    ob.name, mesh.name = names

    bm = bmesh.new()
    bm.from_mesh(mesh)
    seam = _bridge(bm)
    bm.verts.index_update()
    deform, colour = bm.verts.layers.deform.active, bm.verts.layers.float_color["Col"]
    keys = [bm.verts.layers.shape[k] for k in bm.verts.layers.shape.keys()]
    tag = ob.vertex_groups["inner"].index
    patch = _Patch(bm, seam, max(SHAPE_REACH, WEIGHT_REACH, COLOUR_REACH), lambda v: v[deform].get(tag, 0) > 0.5)
    rest = np.array([v.co for v in patch.all])
    moves = np.concatenate([np.array([v[k] for v in patch.all]) - rest for k in keys[1:]], 1)
    groups = sorted({g for v in patch.all for g in v[deform].keys() if g != tag})
    weights = np.array([[v[deform].get(g, 0.0) for g in groups] for v in patch.all])
    colours = np.array([v[colour] for v in patch.all])

    lips = KDTree(int((~outside).sum()))
    for i, co in enumerate(V[~outside]):
        lips.insert(co, i)
    lips.balance()
    away = av.smooth(0.5, MOUTH_REACH, np.array([lips.find(v.co)[2] for v in patch.verts]))
    place = patch.smooth(rest, SHAPE_REACH, 90, keep=away)
    moves = patch.smooth(moves, WEIGHT_REACH, 40)
    weights = patch.smooth(weights, WEIGHT_REACH, 60)
    colours = patch.smooth(colours, COLOUR_REACH, 25)
    order = np.argsort(np.argsort(-weights, 1), 1)
    weights[(order >= 4) | (weights < 0.01)] = 0
    weights /= weights.sum(1, keepdims=True)
    for i, v in enumerate(patch.verts):
        v.co = place[i]
        v[keys[0]] = place[i]
        for k, key in enumerate(keys[1:]):
            move = moves[i, 3 * k:3 * k + 3]
            v[key] = place[i] + (move if np.abs(move).max() > 2e-3 else 0)
        v[colour] = colours[i]
        v[deform].clear()
        for g, w in zip(groups, weights[i]):
            if w > 0:
                v[deform][g] = w
    bm.normal_update()
    line = BVHTree.FromPolygons([tuple(v.co) for v in seam], [(i, i, i) for i in range(len(seam))])
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    print(f"RACCORD {len(seam)} sommets, {len(patch.verts)} adoucis")
    return ob, lambda p: line.find_nearest(p, 2.5)[0] is not None or in_head(p)


def drop_pieces(ob, doomed):
    """Retire d'un semis (verrues...) les pieces dont le centre verifie `doomed`."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    parts = [p for p in _parts(bm) if doomed(sum((v.co for v in p), Vector()) / len(p))]
    bmesh.ops.delete(bm, geom=[v for p in parts for v in p], context="VERTS")
    bm.to_mesh(ob.data)
    bm.free()


def tuck(veil, skin, margin=0.6):
    """Rentre un voile de la gueule (joue, gosier) sous la peau : gueule fermee, il ne depasse pas des levres."""
    surface = BVHTree.FromPolygons([tuple(v.co) for v in skin.data.vertices], [tuple(p.vertices) for p in skin.data.polygons])
    for v in veil.data.vertices:
        side = 1 if v.co.x > 0 else -1
        hits = [surface.ray_cast(Vector((side * 60, v.co.y, v.co.z + dz)), Vector((-side, 0, 0)))[0] for dz in (-1.5, -1, -0.5, 0.5, 1, 1.5)]
        limit = min(abs(h.x) for h in hits if h is not None) - margin
        if abs(v.co.x) > limit:
            v.co.x = side * limit
    veil.data.update()


def assemble(head_objects, skull, inner, head_rig, body, rig, field, scale=1.0, scattered=()):
    """Reunit la tete et le corps sur `rig` : os `Jaw` ajoute sous `Head`, pieces rigides accrochees a la tete, peau soudee,
    voiles de la gueule (`Joues`, `Gosier`) rentres dessous.

    head_objects : objets de la tete ; head_rig : son armature (`Head`, `Jaw`), retiree ; scale : taille de la tete, autour
    de l'origine ; scattered : pieces du corps semees sur la peau, retirees pres du raccord. Rend l'objet de la peau.
    """
    jaw = head_rig.data.bones["Jaw"]
    pivot, tail, axis_z = jaw.head_local * scale, jaw.tail_local * scale, jaw.matrix_local.to_3x3().col[2].copy()
    pieces = [o for o in head_objects if o.type in ("MESH", "EMPTY")]
    for ob in pieces:
        ob.location *= scale
        if ob.type == "MESH":
            ob.data.transform(Matrix.Scale(scale, 4), shape_keys=True)
            ob.data.update()

    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    bone = rig.data.edit_bones.new("Jaw")
    bone.head, bone.tail, bone.parent = pivot, tail, rig.data.edit_bones["Head"]
    bone.align_roll(axis_z)
    bpy.ops.object.mode_set(mode="OBJECT")
    bpy.context.view_layer.update()

    for ob in pieces:
        skinned = [m for m in ob.modifiers if m.type == "ARMATURE"]
        if skinned:
            skinned[0].object = rig
            ob.parent = rig
        elif ob.parent is None:
            place = ob.matrix_world.copy()
            ob.parent, ob.parent_type, ob.parent_bone = rig, "BONE", "Head"
            ob.matrix_world = place
    bpy.data.objects.remove(head_rig)
    skin, covered = weld(skull, body, field, inner)
    for name in ("Joues", "Gosier"):
        tuck(bpy.data.objects[name], skin)
    for ob in scattered:
        drop_pieces(ob, covered)
    return skin


def finish(name, rig, neck_y):
    """Exporte `<name>.glb` dans les skins de l'application (`--sortie DOSSIER` : ailleurs), puis les apercus (`--render DOSSIER`)."""
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    option = lambda key, default: os.path.abspath(args[args.index(key) + 1]) if key in args else default
    folder = option("--sortie", os.path.join(lib.ROOT, "assets", "camskin", "skins", name))
    os.makedirs(folder, exist_ok=True)
    av.export(os.path.join(folder, f"{name}.glb"))
    pictures = option("--render", None)
    if pictures:
        av.render(pictures, rig, neck_y)

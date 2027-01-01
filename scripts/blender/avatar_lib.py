"""Outils des corps d'avatar : un champ de distance (volumes fondus = muscles) devient un maillage continu, et les memes
volumes donnent le poids des os. Repere : cm, celui de la tete (+Y haut, +Z avant) ; cote gauche de la personne en x > 0,
l'autre cote en miroir.
"""
import json
import math
import os
import struct

import bpy
import numpy as np
import openvdb
from mathutils import Euler, Quaternion, Vector

A = np.array
rng = np.random.RandomState(7)
MAT = {}


def norm(v):
    v = A(v, float)
    return v / np.linalg.norm(v)


def lerp(a, b, t):
    return A(a, float) + (A(b, float) - A(a, float)) * t


def smooth(lo, hi, v):
    t = np.clip((v - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def noise(P, scale):
    """Bruit doux entre -1 et 1."""
    out = np.zeros(len(P))
    for _ in range(5):
        out += np.sin(P @ (norm(rng.normal(size=3)) * scale * rng.uniform(0.6, 1.5)) + rng.uniform(0, 6.3))
    return out / 5


def along(direction, side=(0, 0, 1)):
    """Axes (x, y, z) d'un volume dont y suit `direction`."""
    y = norm(direction)
    z = norm(A(side, float) - y * (A(side, float) @ y))
    return A([np.cross(y, z), y, z])


def ellipsoid(center, radii, axes=None):
    center, radii = A(center, float), A(radii, float)
    axes = np.eye(3) if axes is None else A(axes, float)

    def field(P):
        q = (P - center) @ axes.T
        n = np.linalg.norm(q / radii, axis=-1)
        return n * (n - 1) / np.maximum(np.linalg.norm(q / (radii * radii), axis=-1), 1e-6)
    return field


def capsule(a, b, ra, rb):
    a, b = A(a, float), A(b, float)
    ab = b - a

    def field(P):
        t = np.clip(((P - a) @ ab) / (ab @ ab), 0, 1)
        return np.linalg.norm(P - a - t[..., None] * ab, axis=-1) - (ra + (rb - ra) * t)
    return field


class Body:
    """Volumes ranges par os ; `add(os, champ, fondu)`."""

    def __init__(self):
        self.volumes = []

    def add(self, bone, field, k=2.4):
        self.volumes.append((bone, field, k))

    def evaluate(self, P, only=None):
        """Distance fondue aux points `P` (miroir en x)."""
        P = mirrored(P)
        total = None
        for bone, field, k in self.volumes:
            if only and bone not in only:
                continue
            d = field(P).astype("f4")
            total = d if total is None else -k * np.logaddexp(-total / k, -d / k)
        return total

    def weights(self, P, softness):
        """(noms, poids) : os des volumes les plus proches, melanges sur `softness(os)` cm, quatre au plus."""
        P = mirrored(P)
        bones = {}
        for bone, field, _ in self.volumes:
            d = field(P)
            bones[bone] = np.minimum(bones[bone], d) if bone in bones else d
        names = list(bones)
        dist = np.stack([bones[n] for n in names], 1)
        w = np.exp(-(dist - dist.min(1, keepdims=True)) / A([softness(n) for n in names]))
        rank = np.argsort(np.argsort(-w, 1), 1)
        w[(rank >= 4) | (w < 0.03)] = 0
        return names, w / w.sum(1, keepdims=True)


def mirrored(P):
    P = np.array(P, "f4")
    P[..., 0] = np.abs(P[..., 0])
    return P


def polygonize(field, lo, hi, voxel):
    """Maillage de la surface `field(P) = 0` dans la boite lo..hi. Rend (sommets, faces)."""
    axes = [np.arange(a, b + voxel, voxel) for a, b in zip(lo, hi)]
    D = np.empty([len(a) for a in axes], "f4")
    gy, gz = np.meshgrid(axes[1], axes[2], indexing="ij")
    for i in range(0, len(axes[0]), 16):
        part = axes[0][i:i + 16]
        P = np.empty((len(part), *gy.shape, 3), "f4")
        P[..., 0], P[..., 1], P[..., 2] = part[:, None, None], gy, gz
        D[i:i + 16] = field(P)
    grid = openvdb.FloatGrid(4.0)
    grid.copyFromArray(np.clip(D, -4, 4))
    points, triangles, quads = grid.convertToPolygons(isovalue=0.0)
    return A(points) * voxel + A(lo, float), [f[::-1] for f in quads.tolist()] + [f[::-1] for f in triangles.tolist()]


def material(name, rough, colour=None, metallic=0.0):
    """Matiere ; sans `colour`, elle lit la couleur par sommet, dont l'alpha porte la part d'ecailles. Une matiere
    deja creee par la tete (« peau ») est reprise."""
    if name in bpy.data.materials:
        MAT[name] = bpy.data.materials[name]
        return
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metallic
    if colour is not None:
        b.inputs["Base Color"].default_value = (*colour, 1)
    else:
        n = m.node_tree.nodes.new("ShaderNodeVertexColor")
        n.layer_name = "Col"
        m.node_tree.links.new(n.outputs["Color"], b.inputs["Base Color"])
        m.node_tree.links.new(n.outputs["Alpha"], b.inputs["Alpha"])
    MAT[name] = m


to_blender = lambda p: np.stack([p[..., 0], -p[..., 2], p[..., 1]], -1)
to_gltf = lambda p: np.stack([p[..., 0], p[..., 2], -p[..., 1]], -1)


def make(name, verts, faces, mat, smoothing=0, triangles=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in to_blender(A(verts, float))], [], [tuple(int(i) for i in f) for f in faces])
    me.materials.append(MAT[mat])
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active = ob
    count = sum(len(f) - 2 for f in faces)
    steps = []
    if smoothing:
        steps.append(("SMOOTH", {"factor": 0.5, "iterations": smoothing}))
    if triangles and triangles < count:
        steps.append(("DECIMATE", {"ratio": triangles / count}))
    for kind, setup in steps:
        mod = ob.modifiers.new("m", kind)
        for key, value in setup.items():
            setattr(mod, key, value)
        bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.normals_make_consistent(inside=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    ob.data.polygons.foreach_set("use_smooth", [True] * len(ob.data.polygons))
    return ob


def geometry(ob):
    """(sommets, normales) dans le repere du skin."""
    out = []
    for field in ("co", "normal"):
        data = np.empty(len(ob.data.vertices) * 3)
        ob.data.vertices.foreach_get(field, data)
        out.append(to_gltf(data.reshape(-1, 3)))
    return out


def paint(ob, colours, scales=1.0):
    layer = ob.data.color_attributes.new("Col", "FLOAT_COLOR", "POINT")
    layer.data.foreach_set("color", np.c_[np.clip(colours, 0, 1), np.ones(len(colours)) * scales].astype("f4").ravel())
    ob.data.color_attributes.active_color = layer


def cavity(field, V, N, steps=(1.5, 3.5)):
    """0 en surface ouverte, vers 1 dans un creux (ombre peinte)."""
    return sum(smooth(0.0, 0.55, 1 - field(V + N * s) / s) for s in steps) / len(steps)


def armature(center, side):
    """`center` / `side` : nom -> (debut, fin, parent). Les os `side` sont doubles en Left / Right."""
    rig = bpy.data.objects.new("Rig", bpy.data.armatures.new("Rig"))
    bpy.context.collection.objects.link(rig)
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")

    def add(name, a, b, parent):
        e = rig.data.edit_bones.new(name)
        e.head, e.tail = Vector(to_blender(A(a, float))), Vector(to_blender(A(b, float)))
        e.parent = rig.data.edit_bones[parent] if parent else None
    for name, (a, b, parent) in center.items():
        add(name, a, b, parent)
    for word, s in (("Left", 1), ("Right", -1)):
        for name, (a, b, parent) in side.items():
            add(word + name, A(a, float) * A([s, 1, 1]), A(b, float) * A([s, 1, 1]), word + parent if parent in side else parent)
    bpy.ops.object.mode_set(mode="OBJECT")
    return rig


def bind(ob, rig, groups):
    for name, w in groups.items():
        g = ob.vertex_groups.new(name=name)
        for level in range(1, 65):
            idx = np.nonzero(np.round(w * 64).astype(int) == level)[0]
            if len(idx):
                g.add(idx.tolist(), level / 64, "REPLACE")
    ob.parent = rig
    ob.modifiers.new("Rig", "ARMATURE").object = rig


def two_sided(names, w, V, side):
    """Poids des volumes -> groupes de l'armature (Left / Right selon le signe de x)."""
    groups = {}
    for j, n in enumerate(names):
        if n in side:
            groups["Left" + n] = w[:, j] * (V[:, 0] >= 0)
            groups["Right" + n] = w[:, j] * (V[:, 0] < 0)
        else:
            groups[n] = w[:, j]
    return groups


def export(path):
    print("TRIANGLES", {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects if o.type == "MESH"})
    # Une matiere qui lit les couleurs par sommet lit aussi leur alpha, sinon il n'est pas exporte.
    for m in bpy.data.materials:
        for n in [n for n in m.node_tree.nodes if n.bl_idname == "ShaderNodeVertexColor"]:
            m.node_tree.links.new(n.outputs["Alpha"], m.node_tree.nodes["Principled BSDF"].inputs["Alpha"])
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", export_yup=True, export_animations=False, export_apply=False, export_morph_normal=True)
    # L'alpha des couleurs n'est pas une transparence : les matieres restent opaques.
    with open(path, "rb") as f:
        glb = f.read()
    size = struct.unpack("<I", glb[12:16])[0]
    gltf = json.loads(glb[20:20 + size])
    for m in gltf["materials"]:
        m.pop("alphaMode", None)
    text = json.dumps(gltf, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    rest = glb[20 + size:]
    with open(path, "wb") as f:
        f.write(struct.pack("<4sIIII", b"glTF", 2, 20 + len(text) + len(rest), len(text), 0x4E4F534A) + text + rest)


def render(folder, rig, neck_y):
    """Apercus du modele entier, puis du cou (hauteur `neck_y`, cm) sous plusieurs poses de la tete et de la machoire."""
    os.makedirs(folder, exist_ok=True)
    for m in bpy.data.materials:
        for link in list(m.node_tree.links):
            if link.to_socket.name == "Alpha":
                m.node_tree.links.remove(link)
        m.node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 1
    sc = bpy.context.scene
    sc.world = bpy.data.worlds.new("w")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes["Background"].inputs[0].default_value = (0.45, 0.47, 0.55, 1)
    for energy, rot in ((3.2, (0.9, 0.1, 0.5)), (1.6, (1.2, 0, -2.4))):
        light = bpy.data.objects.new("l", bpy.data.lights.new("l", "SUN"))
        light.data.energy, light.rotation_euler = energy, rot
        sc.collection.objects.link(light)
    cam = bpy.data.objects.new("c", bpy.data.cameras.new("c"))
    cam.data.type, cam.data.clip_end = "ORTHO", 2000
    sc.collection.objects.link(cam)
    sc.camera = cam
    sc.render.resolution_x, sc.render.resolution_y = 700, 560
    rest = (0, 0, 0)
    shots = [(n, angle, 0, 168, -34, rest, 0) for n, angle in (("face", 0), ("troisquarts", 38), ("profil", 90), ("dos", 180))]
    # Tete : (baissee, tournee, penchee) en degres, puis ouverture de la machoire.
    shots += [(f"cou-{n}", angle, dive, 75, neck_y, pose, jaw) for n, angle, dive, pose, jaw in (
        ("face", 0, 0, rest, 0), ("dessous", 30, -25, rest, 0), ("profil", 90, 0, rest, 0), ("nuque", 150, 15, rest, 0),
        ("gueule", 40, -5, rest, 22), ("leve", 60, -10, (-25, 0, 0), 0), ("baisse", 125, 15, (25, 0, 0), 0), ("tourne", 0, 0, (0, 40, 0), 0), ("penche", 0, 0, (0, 0, 22), 10))]
    for name, angle, dive, width, centre, pose, jaw in shots:
        turn = Euler([math.radians(v) for v in (pose[0], pose[2], pose[1])], "XYZ").to_matrix()
        for bone, share in (("Neck", 0.4), ("Head", 0.6)):
            b = rig.pose.bones[bone]
            b.rotation_mode = "QUATERNION"
            basis = b.bone.matrix_local.to_3x3()
            b.rotation_quaternion = Quaternion().slerp((basis.inverted() @ turn @ basis).to_quaternion(), share)
        b = rig.pose.bones["Jaw"]
        b.rotation_mode, b.rotation_euler = "XYZ", (math.radians(jaw), 0, 0)
        a, d = math.radians(angle), math.radians(dive)
        cam.data.ortho_scale = width
        cam.location = (600 * math.sin(a) * math.cos(d), -600 * math.cos(a) * math.cos(d), centre + 600 * math.sin(d))
        cam.rotation_euler = (math.pi / 2 - d, 0, a)
        sc.render.filepath = os.path.join(folder, f"{name}.png")
        bpy.ops.render.render(write_still=True)

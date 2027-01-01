"""Genere le skin camera « dragon » avec Blender : tete, corps, squelette et peau continue, en un seul fichier.

    blender -b -P scripts/blender/make_dragon.py -- [--sortie DOSSIER] [--render DOSSIER]

Sans `--sortie`, remplace le modele source (skins/dragon/dragon.glb), a deposer ensuite sur le store de Klixa.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import numpy as np  # noqa: E402
import dragon_head as head  # noqa: E402

HEAD = list(bpy.data.objects)
import dragon_body as body  # noqa: E402
import skin_lib  # noqa: E402


def field(P):
    """Distance au corps ; `evaluate` ne connait que la moitie x >= 0."""
    return body.evaluate(np.stack([abs(P[:, 0]), P[:, 1], P[:, 2]], 1))


skin_lib.assemble(HEAD, head.skull, head.inner, head.rig, body.body, body.arm, field)
skin_lib.finish("dragon", body.arm, -10)

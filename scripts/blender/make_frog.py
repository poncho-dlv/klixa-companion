"""Genere le skin camera « grenouille » avec Blender : tete, corps, squelette et peau continue, en un seul fichier.

    blender -b -P scripts/blender/make_frog.py -- [--sortie DOSSIER] [--render DOSSIER]

Sans `--sortie`, remplace le modele source (skins/frog/frog.glb), a deposer ensuite sur le store de Klixa.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy  # noqa: E402
import frog_head as head  # noqa: E402

HEAD = list(bpy.data.objects)
import frog_body as body  # noqa: E402
import skin_lib  # noqa: E402

# Tete aussi large que les epaules : meme taille que `avatar.head.scale` du manifeste.
skin_lib.assemble(HEAD, head.skull, head.inner, head.rig, bpy.data.objects["Corps"], body.rig, body.body.evaluate, scale=1.3,
                  scattered=[bpy.data.objects["Verrues.001"]])
skin_lib.finish("frog", body.rig, -16)

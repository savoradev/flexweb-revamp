#!/usr/bin/env python3
"""Offline preparation of the 3 new garage cars (2026-12-27).

Reads the Sketchfab zips supplied by Hugo (never executes anything from
them; pure glTF/JSON + binary accessor parsing), bakes world transforms,
drops duplicate/badge/lettering geometry, splits merged wheel/light
meshes per corner/side, decimates the heaviest untextured meshes by
vertex clustering, neutralises branded textures (speaker logo, dash
photo atlas), resizes textures, and writes a compact scene.gltf +
scene.bin + textures/ + license.txt per car under public/models/.

Usage (sandboxed, see report):
  prepare_new_cars.py lux|muscle|hyper <zip> <outdir>
"""
import io
import json
import os
import re
import sys
import zipfile

import numpy as np
from PIL import Image, ImageDraw

DT = {5120: 'i1', 5121: 'u1', 5122: 'i2', 5123: 'u2', 5125: 'u4', 5126: 'f4'}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def mat_from_node(n):
    if 'matrix' in n:
        return np.array(n['matrix'], dtype=float).reshape(4, 4, order='F')
    t = n.get('translation', [0, 0, 0])
    x, y, z, w = n.get('rotation', [0, 0, 0, 1])
    s = n.get('scale', [1, 1, 1])
    R = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])
    m = np.eye(4)
    m[:3, :3] = R @ np.diag(s)
    m[:3, 3] = t
    return m


class Part:
    __slots__ = ('name', 'mat', 'pos', 'norm', 'uv', 'idx', 'group')

    def __init__(self, name, mat, pos, norm, uv, idx, group=None):
        self.name, self.mat = name, mat
        self.pos, self.norm, self.uv, self.idx = pos, norm, uv, idx
        self.group = group or name

    @property
    def tris(self):
        return len(self.idx)

    def bbox(self):
        return self.pos.min(0), self.pos.max(0)

    def clone(self, name=None, idx=None):
        if idx is None:
            return Part(name or self.name, self.mat, self.pos, self.norm, self.uv,
                        self.idx, self.group)
        used, inv = np.unique(idx.ravel(), return_inverse=True)
        return Part(name or self.name, self.mat, self.pos[used], self.norm[used],
                    None if self.uv is None else self.uv[used], inv.reshape(-1, 3),
                    self.group)


def load_parts(zpath):
    z = zipfile.ZipFile(zpath)
    names = z.namelist()
    gn = [n for n in names if n.endswith('.gltf')][0]
    g = json.loads(z.read(gn))
    base = os.path.dirname(gn)
    bufs = [z.read(os.path.join(base, b['uri']) if base else b['uri']) for b in g['buffers']]

    def acc(i):
        a = g['accessors'][i]
        bv = g['bufferViews'][a['bufferView']]
        dt = np.dtype(DT[a['componentType']])
        n = NC[a['type']]
        off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        stride = bv.get('byteStride')
        if stride and stride != dt.itemsize * n:
            raw = np.frombuffer(bufs[bv['buffer']], dtype=np.uint8)
            arr = np.lib.stride_tricks.as_strided(
                raw[off:], shape=(a['count'], n), strides=(stride, dt.itemsize))
            return np.array(arr, dtype=dt)
        return np.frombuffer(bufs[bv['buffer']], dtype=dt, count=a['count'] * n,
                             offset=off).reshape(a['count'], n).copy()

    nodes = g['nodes']
    parent = {}
    for i, n in enumerate(nodes):
        for c in n.get('children', []):
            parent[c] = i

    def world(i):
        m = mat_from_node(nodes[i])
        while i in parent:
            i = parent[i]
            m = mat_from_node(nodes[i]) @ m
        return m

    root_node = next((i for i, n in enumerate(nodes)
                      if n.get('name') == 'RootNode'), None)

    def group_of(i):
        # Ancestor that is a direct child of RootNode (the named part
        # group, e.g. w206_bumper_F); fall back to the node itself.
        cur = i
        while cur in parent and parent[cur] != root_node:
            cur = parent[cur]
        return nodes[cur].get('name', f'node{cur}')

    parts = []
    for i, n in enumerate(nodes):
        if 'mesh' not in n:
            continue
        W = world(i)
        nmat = np.linalg.inv(W[:3, :3]).T
        for prim in g['meshes'][n['mesh']]['primitives']:
            pos = acc(prim['attributes']['POSITION']).astype(np.float64)
            pos = (W[:3, :3] @ pos.T).T + W[:3, 3]
            if 'NORMAL' in prim['attributes']:
                norm = acc(prim['attributes']['NORMAL']).astype(np.float64)
                norm = (nmat @ norm.T).T
                ln = np.linalg.norm(norm, axis=1, keepdims=True)
                norm = norm / np.maximum(ln, 1e-9)
            else:
                norm = np.tile([0.0, 1.0, 0.0], (len(pos), 1))
            uv = acc(prim['attributes']['TEXCOORD_0']).astype(np.float64) \
                if 'TEXCOORD_0' in prim['attributes'] else None
            if 'indices' in prim:
                idx = acc(prim['indices']).ravel().astype(np.int64).reshape(-1, 3)
            else:
                idx = np.arange(len(pos), dtype=np.int64).reshape(-1, 3)
            mat = g['materials'][prim['material']].get('name', '') if 'material' in prim else ''
            parts.append(Part(n.get('name', f'node{i}'), mat, pos, norm, uv, idx, group_of(i)))
    return z, g, base, parts


# ---------------------------------------------------------------- splits
def split_by(part, mask_fn, suffixes):
    """Split triangles by centroid predicate into named sub-parts."""
    cent = part.pos[part.idx].mean(1)
    out = []
    for suf, fn in suffixes:
        sel = fn(cent)
        if sel.any():
            q = part.clone(f'{part.name}{suf}', part.idx[sel])
            q.group = f'{part.group}{suf}'
            out.append(q)
    return out


def split_quadrant(part, z_split=0.0):
    return split_by(part, None, [
        ('_FL', lambda c: (c[:, 0] >= 0) & (c[:, 2] >= z_split)),
        ('_FR', lambda c: (c[:, 0] < 0) & (c[:, 2] >= z_split)),
        ('_RL', lambda c: (c[:, 0] >= 0) & (c[:, 2] < z_split)),
        ('_RR', lambda c: (c[:, 0] < 0) & (c[:, 2] < z_split)),
    ])


def split_x(part):
    return split_by(part, None, [
        ('_L', lambda c: c[:, 0] >= 0),
        ('_R', lambda c: c[:, 0] < 0),
    ])


def split_z(part, z_split, front='_F', rear='_R'):
    return split_by(part, None, [
        (front, lambda c: c[:, 2] >= z_split),
        (rear, lambda c: c[:, 2] < z_split),
    ])


def drop_tris(part, keep_fn):
    cent = part.pos[part.idx].mean(1)
    sel = keep_fn(cent)
    return part.clone(part.name, part.idx[sel]) if sel.any() else None


def components(part):
    """Connected components (by shared vertices) as triangle index arrays."""
    par = np.arange(len(part.pos))

    def find(a):
        while par[a] != a:
            par[a] = par[par[a]]
            a = par[a]
        return a

    idx = part.idx
    for a, b, c in idx:
        ra, rb, rc = find(a), find(b), find(c)
        if ra != rb:
            par[ra] = rb
        rb = find(b)
        if rb != rc:
            par[rb] = rc
    roots = np.array([find(v) for v in range(len(part.pos))])
    tri_root = roots[idx[:, 0]]
    return [idx[tri_root == u] for u in np.unique(tri_root)]


def decimate(part, cell):
    """Vertex clustering: merge vertices sharing a grid cell (mean pos/
    normal/uv), drop degenerate + duplicate triangles. Only used on
    untextured or tile-textured heavy meshes."""
    if cell <= 0 or part.tris < 2000:
        return part
    keys = np.floor(part.pos / cell).astype(np.int64)
    _, inv = np.unique(keys, axis=0, return_inverse=True)
    n = inv.max() + 1
    counts = np.bincount(inv, minlength=n).astype(float)

    def avg(arr):
        out = np.zeros((n, arr.shape[1]))
        for k in range(arr.shape[1]):
            out[:, k] = np.bincount(inv, weights=arr[:, k], minlength=n) / counts
        return out

    pos = avg(part.pos)
    norm = avg(part.norm)
    norm /= np.maximum(np.linalg.norm(norm, axis=1, keepdims=True), 1e-9)
    uv = avg(part.uv) if part.uv is not None else None
    idx = inv[part.idx]
    keep = (idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])
    idx = idx[keep]
    idx = np.unique(np.sort(idx, axis=1), axis=0)
    return Part(part.name, part.mat, pos, norm, uv, idx, part.group)


def weld(part):
    """Weld exact-duplicate vertices (pos+normal+uv) to shrink the bin."""
    cols = [part.pos.astype(np.float32), part.norm.astype(np.float32)]
    if part.uv is not None:
        cols.append(part.uv.astype(np.float32))
    key = np.hstack(cols)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first)
    remap = np.empty(len(first), dtype=np.int64)
    remap[order] = np.arange(len(first))
    used = first[order]
    idx = remap[inv][part.idx]
    keep = (idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])
    return Part(part.name, part.mat, part.pos[used], part.norm[used],
                None if part.uv is None else part.uv[used], idx[keep], part.group)


def smooth_normals(part, threshold=0.82):
    """Muscle/Hyper sources are flat-shaded material-merged shells:
    every triangle carries its own face normal, which renders as
    speckled facets on paint. Average normals of vertices sharing a
    position, keeping the original normal at sharp creases (dot with
    the position average below 0.82, i.e. >~35 deg from the mean)."""
    if len(part.pos) == 0:
        return part
    _, inv = np.unique(part.pos.astype(np.float32), axis=0, return_inverse=True)
    sums = np.zeros((inv.max() + 1, 3))
    np.add.at(sums, inv, part.norm)
    lens = np.linalg.norm(sums, axis=1, keepdims=True)
    avg = (sums / np.maximum(lens, 1e-9))[inv]
    dot = np.einsum('ij,ij->i', part.norm, avg)
    norm = np.where((dot > threshold)[:, None], avg, part.norm)
    norm /= np.maximum(np.linalg.norm(norm, axis=1, keepdims=True), 1e-9)
    return Part(part.name, part.mat, part.pos, norm, part.uv, part.idx, part.group)


# ---------------------------------------------------------------- textures
def gen_speaker_texture(size=256):
    img = Image.new('RGB', (size, size), (168, 170, 174))
    d = ImageDraw.Draw(img)
    step = 10
    for y in range(0, size, step):
        for x in range(0, size, step):
            ox = step // 2 if (y // step) % 2 else 0
            d.ellipse([x + ox + 2, y + 2, x + ox + 7, y + 7], fill=(52, 54, 58))
    return img


def gen_carbon_texture(size=256):
    img = Image.new('RGB', (size, size), (16, 17, 19))
    d = ImageDraw.Draw(img)
    cell = 16
    for y in range(0, size, cell):
        for x in range(0, size, cell):
            horiz = ((x // cell) + (y // cell)) % 2 == 0
            for k in range(0, cell, 4):
                shade = 34 + (k * 3) % 22
                if horiz:
                    d.line([x, y + k, x + cell, y + k], fill=(shade, shade + 2, shade + 5), width=2)
                else:
                    d.line([x + k, y, x + k, y + cell], fill=(shade, shade + 2, shade + 5), width=2)
    return img


# ---------------------------------------------------------------- per-car
def prepare_lux(parts):
    """Mercedes W206 structure is already BeamNG-style named parts.
    Drop stacked variants, interior glass duplicates, model wipers
    (procedural tandem replaces them), gauges/needles/decals (live
    cluster replaces them) and every badge/lettering mesh."""
    drop_node = re.compile(
        r'^w206_(sideskirts_AMG|roof_sedan|wipers|headup|needle_|decals_|'
        r'sunroof_int|c220|logo_R|gauges$|gauges_screen|windshield_int|rearglass_sedan_int|'
        r'doorglass_(FL|FR|RL_sedan|RR_sedan)_int|headlightglass_[LR]\.001)')
    out, dropped = [], []
    for p in parts:
        node = p.group
        if drop_node.search(node):
            dropped.append((node, p.mat, p.tris)); continue
        # Non-.001 headlight set duplicates the .001 optics; keep only
        # its housing shell (w206_headlight material).
        if re.match(r'^w206_headlight_[LR]_', node) and p.mat != 'w206_headlight':
            dropped.append((node, p.mat, p.tris)); continue
        # Badge/lettering/burmester-logo meshes (texture dropped too).
        if re.search(r'badge|lettering', node) or re.search(r'badge|lettering', p.mat):
            dropped.append((node, p.mat, p.tris)); continue
        if node == 'w206_dash' and p.mat in ('w206_gauges', 'w206_key_4'):
            dropped.append((node, p.mat, p.tris)); continue
        # Steering-wheel hub emblem: the chrome sub-mesh is exactly the
        # star+ring (0.071x0.066 m at the hub); plain hub stays behind.
        if node == 'w206_steer' and p.mat == 'w206_chrome':
            dropped.append((node + ':hub-emblem', p.mat, p.tris)); continue
        # Front badge remnants in the bumper/grille assembly: the black
        # backing disc behind the removed star becomes grille mesh
        # (radiator material + planar UVs, no black hole), and the small
        # centre mounts / hood badge plinth are removed outright.
        if node == 'w206_bumper_F' and p.mat in ('w206_color1', 'w206_color2', 'w206_paint'):
            keep = []
            for comp in components(p):
                verts = p.pos[np.unique(comp.ravel())]
                mn, mx = verts.min(0), verts.max(0)
                ctr = (mn + mx) / 2
                size = mx - mn
                is_disc = (p.mat == 'w206_color1' and abs(ctr[0]) < 0.03
                           and 0.45 < ctr[1] < 0.65 and ctr[2] > 2.1
                           and 0.12 < size[0] < 0.24 and 0.12 < size[1] < 0.24)
                is_mount = (abs(ctr[0]) < 0.03 and ctr[1] > 0.64
                            and ctr[2] > 2.05 and size[0] < 0.08 and size[1] < 0.05)
                if is_disc:
                    disc = p.clone('w206_grille_center', comp)
                    disc.mat = 'w206_grille_center'
                    disc.group = 'w206_bumper_F'
                    disc.uv = np.column_stack([(disc.pos[:, 0] + 0.095) * 4.0,
                                               (disc.pos[:, 1] - 0.46) * 4.0])
                    out.append(disc)
                    dropped.append((node + ':badge-disc->grille', p.mat, len(comp)))
                elif is_mount:
                    dropped.append((node + ':badge-mount', p.mat, len(comp)))
                else:
                    keep.append(comp)
            if keep:
                p = p.clone(p.name, np.vstack(keep))
            else:
                dropped.append((node, p.mat, p.tris)); continue
        # Grille chrome mesh carries the central star emblem as its own
        # connected component(s) around x=0: remove centre components
        # whose bbox is emblem-sized, keep slats/frame (no hole: the
        # grille backing stays behind).
        if node == 'w206_bumper_F' and p.mat == 'w206_chrome':
            keep = []
            for comp in components(p):
                verts = p.pos[np.unique(comp.ravel())]
                mn, mx = verts.min(0), verts.max(0)
                ctr = (mn + mx) / 2
                size = mx - mn
                is_star = abs(ctr[0]) < 0.06 and size[0] < 0.24 and size[1] < 0.24 and ctr[2] > 2.05
                if is_star:
                    dropped.append((node + ':grille-star', p.mat, len(comp)))
                else:
                    keep.append(comp)
            if keep:
                p = p.clone(p.name, np.vstack(keep))
            else:
                dropped.append((node, p.mat, p.tris)); continue
        out.append(p)
    return out, dropped


MUSCLE_NAMES = {
    # node -> (new name, action) ; action: keep|splitx|splitq|drop|splitz
    'Object_4': ('mus_body', 'keep'),
    'Object_97': ('mus_body_side', 'keep'),
    'Object_101': ('mus_door', 'splitx'),
    'Object_67': ('mus_spoiler', 'keep'),
    'Object_35': ('mus_bumper_R', 'keep'),
    'Object_45': ('mus_bumper_F', 'keep'),
    'Object_59': ('mus_grille_F', 'keep'),
    'Object_79': ('mus_bumper_F_carbon', 'keep'),
    'Object_103': ('mus_hood', 'keep'),
    'Object_105': ('mus_trunk', 'keep'),
    'Object_5': ('mus_roof', 'keep'),
    'Object_33': ('mus_mirror', 'splitx'),
    'Object_47': ('mus_spoiler_wing', 'keep'),
    'Object_21': ('', 'drop'),    # duplicate glass/frame shell; z-fights sideglass in cockpit
    'Object_23': ('mus_sideglass', 'keep'),
    'Object_25': ('mus_rearglass', 'keep'),
    'Object_19': ('mus_windshield', 'keep'),
    'Object_7': ('mus_rearglass2', 'keep'),
    'Object_9': ('', 'drop'),    # duplicate rear glass shell
    'Object_85': ('', 'drop'),   # duplicate windshield shell
    'Object_29': ('mus_cowl', 'keep'),
    'Object_63': ('mus_dash_top', 'keep'),
    'Object_61': ('mus_grille_top', 'keep'),
    'Object_13': ('mus_headlightglass', 'splitx'),
    'Object_53': ('mus_headlight_optic', 'splitx'),
    'Object_11': ('mus_headlight_lens', 'splitx'),
    'Object_15': ('mus_headlight_lens2', 'splitx'),
    'Object_17': ('mus_headlight_lens3', 'splitx'),
    'Object_55': ('mus_headlight_lens4', 'splitx'),
    'Object_51': ('mus_signal_lens', 'splitx'),
    'Object_49': ('mus_signal_F', 'splitx'),
    'Object_41': ('mus_taillight_side', 'splitx'),
    'Object_43': ('mus_taillightglass', 'splitx'),
    'Object_37': ('mus_reflector', 'keep'),
    'Object_39': ('mus_taillightglass2', 'keep'),
    'Object_65': ('mus_rear_panel', 'keep'),
    'Object_73': ('mus_taillight_bar', 'keep'),
    'Object_75': ('mus_taillight_blade', 'keep'),
    'Object_69': ('mus_taillight_blade2', 'keep'),
    'Object_77': ('mus_taillight_blade3', 'keep'),
    'Object_81': ('mus_exhaust', 'keep'),
    'Object_27': ('mus_mirror_glass', 'splitx'),
    'Object_99': ('', 'drop'),   # lone 11k-tri fender emblem, one side only
    'Object_87': ('', 'drop'),    # faceted interior shell; procedural cockpit replaces it
    'Object_89': ('', 'drop'),    # faceted interior shell; procedural cockpit replaces it
    'Object_83': ('mus_underbody', 'keep'),
    'Object_91': ('', 'drop'),   # glass lug-nut cubes; loader adds hardware
    'Object_92': ('mus_tire', 'splitq'),
    'Object_95': ('mus_wheel', 'splitq'),
    'Object_93': ('mus_caliper', 'splitq'),
    'Object_94': ('mus_brakedisk', 'splitq'),
    'Object_107': ('mus_grille_mesh', 'keep'),
    'Object_31': ('mus_floor', 'keep'),
}


def prepare_muscle(parts):
    out, dropped = [], []
    for p in parts:
        name, action = MUSCLE_NAMES.get(p.name, (f'mus_misc_{p.name}', 'keep'))
        if action == 'drop':
            dropped.append((p.name, p.mat, p.tris)); continue
        p = Part(name, p.mat, p.pos, p.norm, p.uv, p.idx, name)
        if action == 'splitx':
            out += split_x(p)
        elif action == 'splitq':
            out += split_quadrant(p, z_split=0.2)
        else:
            out.append(p)
    # Decimate only the heaviest rotating hardware (raw units; final
    # scale ~0.392). Body/door shells stay at source resolution:
    # vertex-clustering them speckled the paint (2026-12-27 captures).
    dec = {'mus_tire': 0.02, 'mus_spoiler': 0.02, 'mus_floor': 0.02,
           'mus_taillight_blade': 0.02,
           'mus_rear_panel': 0.02, 'mus_bumper_R': 0.015,
           'mus_underbody': 0.02, 'mus_interior_shell': 0.02,
           'mus_interior_panels': 0.02}
    result = []
    for p in out:
        base = re.sub(r'_(FL|FR|RL|RR|L|R)$', '', p.name)
        cell = dec.get(base, 0)
        q = decimate(p, cell) if cell else p
        # Glass/frame shells: fully smooth, else the A-pillar renders
        # as alternating black/white facets in cockpit view.
        if base in ('mus_glass_frame', 'mus_sideglass', 'mus_rearglass2', 'mus_windshield'):
            q = smooth_normals(q, threshold=-1.0)
        else:
            q = smooth_normals(q)
        result.append(q)
    return result, dropped


HYPER_NAMES = {
    'Object_142': ('hyp_body_front', 'keep'),
    'Object_151': ('hyp_body_shell', 'keep'),
    'Object_70': ('hyp_body_side', 'keep'),
    'Object_67': ('hyp_body_fender', 'keep'),
    'Object_64': ('hyp_body_carbon', 'keep'),
    'Object_10': ('hyp_body_base', 'keep'),
    'Object_169': ('hyp_body_metal', 'keep'),
    'Object_166': ('hyp_interior_metal', 'keep'),
    'Object_85': ('hyp_light_optic', 'splitq'),
    'Object_46': ('hyp_light_low', 'splitq'),
    'Object_49': ('hyp_taillight', 'keep'),
    'Object_22': ('hyp_headlightglass', 'splitx'),
    'Object_25': ('hyp_grille_F', 'keep'),
    'Object_13': ('hyp_grille_mesh', 'keep'),
    'Object_16': ('hyp_cowl_grille', 'keep'),
    'Object_61': ('hyp_trim', 'keep'),
    'Object_31': ('', 'drop'),   # front emblem (branded texture)
    'Object_52': ('', 'drop'),   # emblem backing plate
    'Object_19': ('', 'drop'),   # rear plate blank
    'Object_55': ('hyp_spoiler', 'keep'),
    'Object_58': ('hyp_underbody', 'keep'),
    'Object_91': ('hyp_sideglass', 'keep'),
    'Object_97': ('hyp_windshield', 'keep'),
    'Object_106': ('hyp_sideglass2', 'keep'),
    'Object_40': ('', 'drop'),   # glass_inside1 duplicate, alpha 0
    'Object_103': ('', 'drop'),  # alpha_int duplicate, alpha 0
    'Object_163': ('', 'drop'),  # glass_inside duplicate
    'Object_88': ('hyp_interior', 'keep'),
    'Object_154': ('hyp_seats', 'keep'),
    'Object_157': ('hyp_seats2', 'keep'),
    'Object_133': ('hyp_dash', 'keep'),
    'Object_43': ('hyp_carpet', 'keep'),
    'Object_100': ('hyp_dash_top', 'keep'),
    'Object_34': ('hyp_column', 'keep'),
    'Object_190': ('hyp_steer', 'steer'),
    'Object_37': ('hyp_cluster_surround', 'keep'),
    'Object_193': ('', 'drop'),  # model tacho needles; live cluster instead
    'Object_196': ('', 'drop'),
    'Object_28': ('hyp_seatbelt', 'keep'),
    'Object_172': ('hyp_mirror', 'splitx'),
    'Object_145': ('', 'drop'),  # lone blue badge dot on dash
    'Object_73': ('hyp_sill', 'keep'),
    'Object_82': ('hyp_sill2', 'keep'),
    'Object_130': ('hyp_interior_rear', 'keep'),
    'Object_127': ('hyp_tire', 'splitq'),
    'Object_121': ('hyp_wheel_inner', 'splitq'),
    'Object_124': ('hyp_wheel_inner2', 'keep'),
    'Object_136': ('', 'drop'),  # blur_rim, alpha 0
    'Object_139': ('', 'drop'),  # blur_rim, alpha 0
    'Object_148': ('hyp_hub', 'splitq'),
    'Object_181': ('', 'drop'),  # rim screws; loader adds lug hardware
    'Object_175': ('', 'drop'),
    'Object_178': ('', 'drop'),
    'Object_184': ('', 'drop'),
    'Object_187': ('', 'drop'),
    'Object_94': ('hyp_caliper', 'splitq'),
    'Object_76': ('hyp_brakedisk_R', 'splitx'),
    'Object_79': ('hyp_brakedisk_F', 'splitx'),
    'Object_160': ('hyp_exhaust', 'keep'),
    'Object_109': ('hyp_wheel_RL', 'keep'),
    'Object_112': ('hyp_wheel_FL', 'keep'),
    'Object_115': ('hyp_wheel_FR', 'keep'),
    'Object_118': ('hyp_wheel_RR', 'keep'),
}


def prepare_hyper(parts):
    out, dropped = [], []
    for p in parts:
        name, action = HYPER_NAMES.get(p.name, (f'hyp_misc_{p.name}', 'keep'))
        if action == 'drop':
            dropped.append((p.name, p.mat, p.tris)); continue
        p = Part(name, p.mat, p.pos, p.norm, p.uv, p.idx, name)
        if name == 'hyp_interior_metal':
            # Dense EB lettering components: steering hub (x~0.433,
            # y~0.807, z~0.552) and rear panel (x~0, y~0.783,
            # z~-2.463). Plain hub/rear backing stays behind.
            keep = []
            for comp in components(p):
                verts = p.pos[np.unique(comp.ravel())]
                mn, mx = verts.min(0), verts.max(0)
                ctr = (mn + mx) / 2
                size = mx - mn
                is_eb = size[0] < 0.09 and size[1] < 0.05 and (
                    (0.38 < ctr[0] < 0.48 and 0.78 < ctr[1] < 0.84 and 0.53 < ctr[2] < 0.58)
                    or (abs(ctr[0]) < 0.05 and 0.75 < ctr[1] < 0.82 and ctr[2] < -2.4))
                if is_eb:
                    dropped.append((name + ':eb-lettering', p.mat, len(comp)))
                else:
                    keep.append(comp)
            if keep:
                p = p.clone(p.name, np.vstack(keep))
        if action == 'splitx':
            out += split_x(p)
        elif action == 'splitq':
            out += split_quadrant(p, z_split=0.0)
        elif action == 'splitz0':
            out += split_z(p, 0.0, '_F', '_R')
        elif name == 'hyp_windshield':
            # Window shell carries stray rear fragments; keep the
            # windshield proper (z > 0.3) for wiper bounds.
            q = drop_tris(p, lambda c: c[:, 2] > 0.3)
            if q:
                out.append(q)
        elif action == 'steer':
            # Steering wheel at x~+0.43; needle fragments trail to x~0.13.
            q = drop_tris(p, lambda c: c[:, 0] > 0.18)
            if q:
                out.append(q)
        else:
            out.append(p)
    dec = {'hyp_wheel': 0.006, 'hyp_wheel_inner': 0.008, 'hyp_tire': 0.007}
    result = []
    for p in out:
        base = re.sub(r'_(FL|FR|RL|RR|L|R|F)$', '', p.name)
        cell = dec.get(base, 0)
        result.append(smooth_normals(decimate(p, cell) if cell else p))
    return result, dropped


# ---------------------------------------------------------------- output
TEXTURE_PLAN = {
    # src image basename -> (out name, max dim, jpeg quality or None=png, generator)
    'lux': {
        'w206_badge1_d_baseColor.png': None,          # branded roundel
        'w206_gauges_baseColor.png': None,            # live cluster instead
        'w206_burmester_d_baseColor.png': ('speaker_grille.jpg', 256, 82, 'speaker'),
        'w206_metallic_int_baseColor.png': ('metallic_int.jpg', 512, 82, None),
        'w206_leather_paintable_perf_baseColor.png': ('leather_perf.jpg', 384, 82, None),
        'w206_symbols_baseColor.png': ('symbols.png', 256, None, None),
        'w206_speakers1_d_baseColor.png': ('speakers.png', 128, None, None),
        'w206_leather_black_baseColor.png': ('leather_black.jpg', 256, 82, None),
        'w206_airbag_baseColor.png': ('airbag.png', 64, None, None),
        'w206_59_baseColor.png': ('trim_blue.png', 32, None, None),
        'w206_color4_baseColor.png': ('color4.png', 8, None, None),
        'w206_key_4_baseColor.png': None,
    },
    'muscle': {
        'Carbone_baseColor.png': ('carbon.jpg', 512, 82, None),
    },
    'hyper': {
        'emblem_baseColor.png': None,                 # branded emblem atlas
        'material_35_baseColor.png': ('carbon_weave.jpg', 256, 82, 'carbon'),
        'Light_Material_baseColor.png': ('light_optic.jpg', 384, 82, None),
        'Grille1_Material_baseColor.png': ('grille_mesh.png', 64, None, None),
    },
}

MAT_RENAME = {
    'w206_burmester_d': 'speaker_grille',
    'Badge_Material': 'hyp_trim_mat',
    'emblem': 'emblem_dropped',
}


def write_car(kind, z, g, base, parts, outdir):
    os.makedirs(os.path.join(outdir, 'textures'), exist_ok=True)
    plan = TEXTURE_PLAN[kind]

    # Materials actually used, in first-use order.
    src_mats = {m.get('name', ''): m for m in g['materials']}
    used_mats = []
    for p in parts:
        if p.mat not in used_mats:
            used_mats.append(p.mat)

    # Images: map src image index -> output texture index (or None).
    img_out = {}
    images, textures = [], []
    for ii, im in enumerate(g.get('images', [])):
        uri = im.get('uri', '')
        bn = os.path.basename(uri)
        entry = plan.get(bn, 'keep')
        if entry is None:
            img_out[ii] = None
            continue
        if entry == 'keep':
            out_name, maxdim, quality, gen = bn, 512, 82, None
        else:
            out_name, maxdim, quality, gen = entry
        if gen == 'speaker':
            img = gen_speaker_texture()
        elif gen == 'carbon':
            img = gen_carbon_texture()
        else:
            data = z.read(os.path.join(base, uri) if base else uri)
            img = Image.open(io.BytesIO(data))
            if max(img.size) > maxdim:
                img.thumbnail((maxdim, maxdim), Image.LANCZOS)
        path = os.path.join(outdir, 'textures', out_name)
        if quality:
            img.convert('RGB').save(path, 'JPEG', quality=quality)
            mime = 'image/jpeg'
        else:
            img.save(path, 'PNG', optimize=True)
            mime = 'image/png'
        img_out[ii] = len(textures)
        images.append({'uri': f'textures/{out_name}', 'mimeType': mime,
                       'name': os.path.splitext(out_name)[0]})
        textures.append({'source': len(images) - 1,
                         'sampler': 0,
                         'name': os.path.splitext(out_name)[0]})
    # src texture index -> output texture index
    tex_out = {}
    for ti, t in enumerate(g.get('textures', [])):
        tex_out[ti] = img_out.get(t.get('source'))

    materials = []
    mat_index = {}
    for name in used_mats:
        src = src_mats.get(name, {})
        pbr_src = src.get('pbrMetallicRoughness', {})
        pbr = {}
        if 'baseColorFactor' in pbr_src:
            pbr['baseColorFactor'] = pbr_src['baseColorFactor']
        if 'baseColorTexture' in pbr_src:
            oi = tex_out.get(pbr_src['baseColorTexture'].get('index'))
            if oi is not None:
                pbr['baseColorTexture'] = {'index': oi}
            elif 'baseColorFactor' not in pbr:
                pbr['baseColorFactor'] = [0.5, 0.5, 0.5, 1.0]
        pbr['metallicFactor'] = pbr_src.get('metallicFactor', 0.0)
        pbr['roughnessFactor'] = pbr_src.get('roughnessFactor', 0.85)
        mat = {'name': MAT_RENAME.get(name, name), 'pbrMetallicRoughness': pbr,
               'doubleSided': True}
        if src.get('alphaMode') in ('BLEND', 'MASK'):
            mat['alphaMode'] = src['alphaMode']
        if 'emissiveFactor' in src:
            mat['emissiveFactor'] = src['emissiveFactor']
        mat_index[name] = len(materials)
        materials.append(mat)

    # Geometry bin: float32 pos, int8 normalized normal, float32 uv.
    bin_chunks = []
    buffer_views, accessors, meshes, nodes = [], [], [], []
    offset = 0

    def add_view(data, target):
        nonlocal offset
        pad = (-offset) % 4
        if pad:
            bin_chunks.append(b'\x00' * pad)
            offset += pad
        buffer_views.append({'buffer': 0, 'byteOffset': offset,
                             'byteLength': len(data), 'target': target})
        bin_chunks.append(data)
        offset += len(data)
        return len(buffer_views) - 1

    total_tris = 0
    group_children = {}
    for p in parts:
        p = weld(p)
        if p.tris == 0:
            continue
        total_tris += p.tris
        pos = p.pos.astype(np.float32)
        bv = add_view(pos.tobytes(), 34962)
        accessors.append({'bufferView': bv, 'componentType': 5126, 'count': len(pos),
                          'type': 'VEC3', 'min': pos.min(0).tolist(),
                          'max': pos.max(0).tolist()})
        pos_acc = len(accessors) - 1
        nrm = np.clip(np.round(p.norm * 127), -127, 127).astype(np.int8)
        bv = add_view(nrm.tobytes(), 34962)
        accessors.append({'bufferView': bv, 'componentType': 5120, 'count': len(nrm),
                          'type': 'VEC3', 'normalized': True})
        nrm_acc = len(accessors) - 1
        attrs = {'POSITION': pos_acc, 'NORMAL': nrm_acc}
        mat_src = src_mats.get(p.mat, {})
        has_tex = 'baseColorTexture' in mat_src.get('pbrMetallicRoughness', {}) and \
            tex_out.get(mat_src['pbrMetallicRoughness']['baseColorTexture'].get('index')) is not None
        if p.uv is not None and has_tex:
            uv = p.uv.astype(np.float32)
            bv = add_view(uv.tobytes(), 34962)
            accessors.append({'bufferView': bv, 'componentType': 5126,
                              'count': len(uv), 'type': 'VEC2'})
            attrs['TEXCOORD_0'] = len(accessors) - 1
        if len(pos) < 65536:
            idx = p.idx.astype(np.uint16)
            comp = 5123
        else:
            idx = p.idx.astype(np.uint32)
            comp = 5125
        bv = add_view(idx.tobytes(), 34963)
        accessors.append({'bufferView': bv, 'componentType': comp,
                          'count': idx.size, 'type': 'SCALAR'})
        meshes.append({'name': p.name, 'primitives': [
            {'attributes': attrs, 'indices': len(accessors) - 1,
             'material': mat_index[p.mat]}]})
        nodes.append({'name': p.name, 'mesh': len(meshes) - 1})
        group_children.setdefault(p.group, []).append(len(nodes) - 1)

    group_ids = []
    for gname, children in group_children.items():
        nodes.append({'name': gname, 'children': children})
        group_ids.append(len(nodes) - 1)
    root_idx = len(nodes)
    nodes.append({'name': 'RootNode', 'children': group_ids})
    bin_data = b''.join(bin_chunks)
    with open(os.path.join(outdir, 'scene.bin'), 'wb') as f:
        f.write(bin_data)
    extras = g.get('asset', {}).get('extras', {})
    gltf = {
        'asset': {'version': '2.0', 'generator': 'flexweb prepare_new_cars.py',
                  'extras': {k: extras[k] for k in ('author', 'license', 'source')
                             if k in extras}},
        'scene': 0,
        'scenes': [{'name': 'Scene', 'nodes': [root_idx]}],
        'nodes': nodes,
        'meshes': meshes,
        'materials': materials,
        'textures': textures,
        'images': images,
        'samplers': [{'magFilter': 9729, 'minFilter': 9987,
                      'wrapS': 10497, 'wrapT': 10497}],
        'accessors': accessors,
        'bufferViews': buffer_views,
        'buffers': [{'uri': 'scene.bin', 'byteLength': len(bin_data)}],
    }
    with open(os.path.join(outdir, 'scene.gltf'), 'w') as f:
        json.dump(gltf, f)
    # License / attribution from the source zip, verbatim.
    for n in z.namelist():
        if os.path.basename(n).lower() == 'license.txt':
            with open(os.path.join(outdir, 'license.txt'), 'wb') as f:
                f.write(z.read(n))
    tex_bytes = sum(os.path.getsize(os.path.join(outdir, 'textures', f))
                    for f in os.listdir(os.path.join(outdir, 'textures')))
    print(f'{kind}: parts={len(meshes)} tris={total_tris} bin={len(bin_data)} '
          f'gltf={os.path.getsize(os.path.join(outdir, "scene.gltf"))} textures={tex_bytes}')
    allpos = np.vstack([p.pos for p in parts])
    print(f'  bbox min={np.round(allpos.min(0),3)} max={np.round(allpos.max(0),3)} '
          f'size={np.round(allpos.max(0)-allpos.min(0),3)}')
    return total_tris


def main():
    kind, zpath, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
    z, g, base, parts = load_parts(zpath)
    print(f'{kind}: source parts={len(parts)} tris={sum(p.tris for p in parts)}')
    fn = {'lux': prepare_lux, 'muscle': prepare_muscle, 'hyper': prepare_hyper}[kind]
    parts, dropped = fn(parts)
    for name, mat, tris in dropped:
        print(f'  drop {name} [{mat}] {tris}t')
    print(f'  dropped tris={sum(t for _, _, t in dropped)}')
    write_car(kind, z, g, base, parts, outdir)


if __name__ == '__main__':
    main()

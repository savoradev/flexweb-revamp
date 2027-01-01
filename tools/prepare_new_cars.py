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


def load_parts(zpath, group_mode='root'):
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
        if group_mode == 'named':
            # Deepest named ancestor (W203: material mesh nodes named
            # '<mat>-material' sit under W203_door_FL / W203_hood /
            # calm groups, themselves nested under W203_body).
            cur = i
            while cur in parent:
                cur = parent[cur]
                nm = nodes[cur].get('name', '')
                if nm and not nm.endswith('-material') and \
                        nm not in ('Sketchfab_model', 'Collada visual scene group'):
                    return nm
            return nodes[i].get('name', f'node{i}')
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
            if prim.get('mode', 4) != 4:
                continue  # non-triangle primitive (W203: stray lines)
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


def _drop_components(part, pred, dropped, label):
    keep = []
    for comp in components(part):
        verts = part.pos[np.unique(comp.ravel())]
        mn, mx = verts.min(0), verts.max(0)
        if pred((mn + mx) / 2, mx - mn):
            dropped.append((label, part.mat, len(comp)))
        else:
            keep.append(comp)
    if not keep:
        return None
    return part.clone(part.name, np.vstack(keep))


def _w203_tire_part(name, half_w, cx, cz, R=0.3225, bead=0.214,
                    mat='w203_tire'):
    """Procedural complete tire (Hugo 2026-12-31: the source 'calm'
    template is only a rim with a thin rubber ring, sidewall 75 mm
    on a 19.4-inch rim). Lathe profile in wheel-local (x, r): bead
    seat r=0.214 (17-inch), bulged sidewalls with moulded ribs,
    rounded shoulders, flat tread r=0.3225 with 4 circumferential
    grooves. 225/45R17 front / 245/40R17 rear half-widths passed in.
    Baked in car space like the rim, mirrored by the sign of cx.
    R/bead/mat parameters reuse the same profile for the Mk2 GTI
    195/50R15 (R=0.288, bead=0.188); radii scale linearly between
    bead and tread so the W203 output is unchanged."""
    r_scale = (R - bead) / (0.3225 - 0.214)

    def rr(r):
        return bead + (r - 0.214) * r_scale
    # (x as fraction of half_w, radius), inner bead -> tread -> outer bead
    prof = [
        (-0.80, 0.214), (-0.88, 0.222), (-0.97, 0.242), (-1.00, 0.262),
        (-0.995, 0.278), (-0.97, 0.290), (-0.93, 0.300), (-0.86, 0.310),
        (-0.78, 0.317), (-0.68, 0.321), (-0.58, R),
        (-0.50, R), (-0.46, R - 0.0045), (-0.40, R - 0.0045), (-0.36, R),
        (-0.20, R), (-0.16, R - 0.0045), (-0.10, R - 0.0045), (-0.06, R),
        (0.06, R), (0.10, R - 0.0045), (0.16, R - 0.0045), (0.20, R),
        (0.36, R), (0.40, R - 0.0045), (0.46, R - 0.0045), (0.50, R),
        (0.58, R), (0.68, 0.321), (0.78, 0.317), (0.86, 0.310),
        (0.93, 0.300), (0.97, 0.290), (0.995, 0.278), (1.00, 0.262),
        (0.97, 0.242), (0.88, 0.222), (0.80, 0.214),
        # inner bead barrel closing the section behind the rim lip
        (0.80, 0.206), (-0.80, 0.206),
    ]
    prof = [(fx, rr(r)) for fx, r in prof]
    seg = 96
    pos, uv = [], []
    for i in range(seg + 1):
        a = 2 * np.pi * i / seg
        ca, sa = np.cos(a), np.sin(a)
        for j, (fx, r) in enumerate(prof):
            pos.append((fx * half_w, r * ca, r * sa))
            uv.append((i / seg * 24, j / (len(prof) - 1)))
    pos = np.array(pos)
    # profile tangent -> normal (rotate tangent -90 deg in (x, r) plane)
    prof_arr = np.array([(fx * half_w, r) for fx, r in prof])
    tang = np.gradient(prof_arr, axis=0)
    n2 = np.stack([tang[:, 1], -tang[:, 0]], axis=1)
    n2 /= np.maximum(np.linalg.norm(n2, axis=1, keepdims=True), 1e-9)
    norm = []
    for i in range(seg + 1):
        a = 2 * np.pi * i / seg
        ca, sa = np.cos(a), np.sin(a)
        for nx, nr in n2:
            norm.append((nx, nr * ca, nr * sa))
    norm = np.array(norm)
    idx = []
    P = len(prof)
    for i in range(seg):
        for j in range(P - 1):
            a0, b0 = i * P + j, (i + 1) * P + j
            idx.append((a0, b0, a0 + 1))
            idx.append((b0, b0 + 1, a0 + 1))
    idx = np.array(idx)
    if cx < 0:
        pos[:, 0] *= -1
        norm[:, 0] *= -1
        idx = idx[:, ::-1].copy()
    pos[:, 0] += cx
    pos[:, 1] += R
    pos[:, 2] += cz
    return Part(name, mat, pos, norm, np.array(uv), idx, name)


def prepare_w203(parts):
    """Apex Classic Sedan (W203, CC-BY-4.0): BeamNG 'midsize' named
    parts, flat placeholder materials (only specularGlossiness maps,
    no baseColor -> all textures dropped, loader re-materialises by
    material name). Measured source: length 4.674 m (z -2.406..2.268),
    width 1.84 excl. mirrors, height 1.432. Arch-lip circle fits
    (Hugo 2026-12-31, front wheels visibly rearward in the arch):
    front arch centre z=1.484, rear z=-1.314 (wheelbase 2.798,
    matching the real 2.715 m at the model's length scale); the
    earlier z=1.37/-1.347 hub guess put the front tire 11 cm too
    far back. No placed wheels: 'calm' is one
    wheel template at the origin (r=0.215) -> split tire/rim by
    radius, scale to r=0.3225, instance at the 4 corners (mirrored
    on the right). Headlight glass nodes carry a stray +0.479 m Y
    offset from the Collada conversion -> shifted back onto the
    lamps. Debadge: lettering groups, steering-hub chrome star,
    hood ornament + its base (hood Chrome centre components at
    z~2.08, y 0.77), fender badge lettering hiding in the fender
    Chrome part (3,394 of its 3,422 tris, |x|>0.88, y 0.58-0.61,
    z 0.9-1.16 -- the 'V6 KOMPRESSOR' script Hugo still saw),
    trunk star + chrome lettering, wheel centre caps."""
    out, dropped = [], []
    wheel_template = None
    for p in parts:
        group = p.group.lower()
        if group.startswith('w203_lettering'):
            dropped.append((group, p.mat, p.tris)); continue
        if group == 'w203_doorglass_rr':
            # Duplicate of the right half of w203_doorglass_rl (which
            # carries both rear side glasses); rl is split by side.
            dropped.append((group + ':duplicate', p.mat, p.tris)); continue
        if group == 'calm':
            wheel_template = p
            continue
        if group == 'w203_steer' and p.mat == 'Chrome':
            dropped.append((group + ':hub-star', p.mat, p.tris)); continue
        if group == 'w203_fender_r' and p.mat == 'Chrome':
            group = 'w203_side_trim'  # chrome side mouldings, both sides
        p = Part(f'{group}_{p.mat}', p.mat, p.pos, p.norm, p.uv, p.idx, group)
        if group == 'w203_side_trim':
            # Fender badge lettering (both sides) rides in this part;
            # only the low side moulding strip (y~0.54) is trim.
            q = drop_tris(p, lambda c: ~((np.abs(c[:, 0]) > 0.88) &
                                         (c[:, 1] > 0.56) & (c[:, 1] < 0.62) &
                                         (c[:, 2] > 0.85) & (c[:, 2] < 1.2)))
            dropped.append((group + ':fender-lettering', p.mat,
                            p.tris - (q.tris if q else 0)))
            if q is None:
                continue
            p = q
        if group in ('w203_headlightglass_l', 'w203_headlightglass_r'):
            p.pos = p.pos.copy()
            p.pos[:, 1] -= 0.4787
        if group == 'w203_hood' and p.mat == 'Chrome':
            p = _drop_components(
                p,
                lambda c, s: abs(c[0]) < 0.04 and c[2] > 1.9 and c[1] > 0.74 and s[0] < 0.1 and s[1] < 0.1,
                dropped, group + ':hood-star')
            if p is None:
                continue
            # Grille slats (z>1.95) stay chrome; the hood inner shell
            # behind them is not chrome.
            grille = drop_tris(p, lambda c: c[:, 2] > 1.95)
            inner = drop_tris(p, lambda c: c[:, 2] <= 1.95)
            if inner is not None:
                inner.mat = 'ChromeInner'
                inner.name = f'{group}_ChromeInner'
                out.append(inner)
            if grille is not None:
                out.append(grille)
            continue
        if group == 'w203_trunk' and p.mat == 'Chrome':
            p = _drop_components(
                p,
                lambda c, s: c[2] < -2.25 and c[1] > 0.85 and s[0] < 0.1 and (abs(c[0]) < 0.06 or abs(c[0]) > 0.25),
                dropped, group + ':trunk-star+lettering')
            if p is None:
                continue
            strip = drop_tris(p, lambda c: c[:, 2] < -2.2)
            inner = drop_tris(p, lambda c: c[:, 2] >= -2.2)
            if inner is not None:
                inner.mat = 'ChromeInner'
                inner.name = f'{group}_ChromeInner'
                out.append(inner)
            if strip is not None:
                out.append(strip)
            continue
        if group == 'w203_doorglass_rl':
            for q in split_x(p):
                side = 'l' if q.name.endswith('_L') else 'r'
                q.group = f'w203_doorglass_r{side}'
                q.name = f'{q.group}_{q.mat}'
                out.append(q)
            continue
        out.append(p)

    # Wheels: the 'calm' template is a rim with a thin rubber ring
    # (Hugo 2026-12-31: "n'a que des rims"). Keep only the rim
    # (centroid r<0.16), scale it to a real 17-inch lip (r=0.218,
    # was 19.4-inch at x1.50), and generate a complete tire around
    # it: 225/45R17 front, 245/40R17 rear, outer r=0.3225, centres
    # on the arch-lip circle fits (front z=1.484, rear z=-1.314;
    # Hugo 2026-12-31 front wheels sat 11 cm rearward in the arch),
    # outer sidewall ~25 mm inside the arch lip (front lip x=0.920,
    # rear x=0.897). Brake rotor/caliper/lug nuts are added by the
    # loader hardware completion.
    if wheel_template is not None:
        w = _drop_components(
            wheel_template,
            lambda c, s: np.hypot(c[1], c[2]) < 0.035 and c[0] > 0.05 and s[1] < 0.1 and s[2] < 0.1,
            dropped, 'calm:centre-cap')
        cent_r = np.hypot(w.pos[w.idx].mean(1)[:, 1], w.pos[w.idx].mean(1)[:, 2])
        rim = w.clone('w203_rim', w.idx[cent_r < 0.16])
        rim_r = np.hypot(rim.pos[:, 1], rim.pos[:, 2]).max()
        radial = 0.218 / rim_r
        corners = [('fl', 0.782, 1.484, 0.1125), ('fr', -0.782, 1.484, 0.1125),
                   ('rl', 0.750, -1.314, 0.1225), ('rr', -0.750, -1.314, 0.1225)]
        for suffix, cx, cz, half_w in corners:
            out.append(_w203_tire_part(f'w203_tire_{suffix}', half_w, cx, cz))
            q = rim.clone(f'w203_rim_{suffix}')
            q.mat = 'w203_rim'
            q.group = f'w203_rim_{suffix}'
            pos = q.pos.copy()
            norm = q.norm.copy()
            # 7.5J front / 8.5J rear barrel width from template extent
            width_scale = (0.19 if suffix[0] == 'f' else 0.215) / \
                max(1e-6, pos[:, 0].max() - pos[:, 0].min())
            pos[:, 0] *= width_scale
            pos[:, 1] *= radial
            pos[:, 2] *= radial
            norm[:, 1:] /= radial
            norm /= np.maximum(np.linalg.norm(norm, axis=1, keepdims=True), 1e-9)
            # Outer lip 10 mm inside the tire's outer sidewall face
            pos[:, 0] += (half_w - 0.010) - pos[:, 0].max()
            if cx < 0:
                pos[:, 0] *= -1
                norm[:, 0] *= -1
                q.idx = q.idx[:, ::-1].copy()
            pos[:, 0] += cx
            pos[:, 1] += 0.3225
            pos[:, 2] += cz
            q.pos, q.norm = pos, norm
            out.append(q)

    # No decimation: vertex-clustering the interior shells shattered
    # the cockpit into black facets (headless capture 2026-12-31);
    # 165k tris is in line with the other garage cars.
    return out, dropped



def _tube_between(a, b, r, seg=6):
    """Cylinder (pos, norm, idx) between 3D points a and b."""
    a, b = np.array(a, float), np.array(b, float)
    axis = b - a
    axis /= max(1e-9, np.linalg.norm(axis))
    ref = np.array([1.0, 0, 0]) if abs(axis[0]) < 0.9 else np.array([0, 1.0, 0])
    u = np.cross(axis, ref); u /= np.linalg.norm(u)
    v = np.cross(axis, u)
    pos, norm, idx = [], [], []
    for end, c in enumerate((a, b)):
        for i in range(seg):
            t = 2 * np.pi * i / seg
            d = np.cos(t) * u + np.sin(t) * v
            pos.append(c + r * d); norm.append(d)
    for i in range(seg):
        j = (i + 1) % seg
        idx.append((i, seg + i, j)); idx.append((j, seg + i, seg + j))
    return np.array(pos), np.array(norm), np.array(idx)


def _merge_geo(geos):
    pos, norm, idx, off = [], [], [], 0
    for p, n, i in geos:
        pos.append(p); norm.append(n); idx.append(i + off); off += len(p)
    return np.vstack(pos), np.vstack(norm), np.vstack(idx)


def _lathe_x(profile, seg=72):
    """Lathe (x, r) profile around the X axis -> (pos, norm, idx)."""
    pos, norm, idx = [], [], []
    prof = np.array(profile, float)
    tang = np.gradient(prof, axis=0)
    n2 = np.stack([tang[:, 1], -tang[:, 0]], axis=1)
    n2 /= np.maximum(np.linalg.norm(n2, axis=1, keepdims=True), 1e-9)
    for i in range(seg + 1):
        a = 2 * np.pi * i / seg
        ca, sa = np.cos(a), np.sin(a)
        for (x, r), (nx, nr) in zip(prof, n2):
            pos.append((x, r * ca, r * sa)); norm.append((nx, nr * ca, nr * sa))
    P = len(prof)
    for i in range(seg):
        for j in range(P - 1):
            a0, b0 = i * P + j, (i + 1) * P + j
            idx.append((a0, b0, a0 + 1)); idx.append((b0, b0 + 1, a0 + 1))
    return np.array(pos), np.array(norm), np.array(idx)


def _mk2_rim_part(name, cx, cz):
    """Period BBS-style mesh wheel, 15 inch (lip r=0.193), silver,
    plain centre cap (no logo). The source model ships no wheels at
    all. Cross-laced spokes: 20 outer points joined to two offset
    inner rings, giving the diamond mesh read. Baked in car space,
    mirrored by the sign of cx; outer lip 12 mm inside the tire's
    outer sidewall face (195/50R15 half-width 0.0975)."""
    geos = []
    # Barrel + polished lip (lathe, x from inner barrel to outer lip)
    geos.append(_lathe_x([
        (-0.075, 0.178), (-0.070, 0.186), (0.030, 0.186),
        (0.055, 0.188), (0.075, 0.193), (0.0855, 0.193),
        (0.0855, 0.186), (0.060, 0.182), (0.040, 0.178),
        (-0.060, 0.174), (-0.075, 0.170),
    ]))
    # Centre hub + plain cap
    geos.append(_lathe_x([
        (0.010, 0.030), (0.010, 0.058), (0.045, 0.058),
        (0.058, 0.048), (0.062, 0.034), (0.064, 0.0),
    ], seg=48))
    # Mesh spokes
    n_out = 20
    for i in range(n_out):
        a = 2 * np.pi * i / n_out
        outer = (0.052, 0.176 * np.cos(a), 0.176 * np.sin(a))
        for da in (0.5, -0.5):
            b = a + da * 2 * np.pi / n_out
            inner = (0.052, 0.058 * np.cos(b), 0.058 * np.sin(b))
            geos.append(_tube_between(inner, outer, 0.0072, seg=6))
        # Second lace layer, recessed, for mesh depth
        a2 = a + np.pi / n_out
        outer2 = (0.030, 0.176 * np.cos(a2), 0.176 * np.sin(a2))
        inner2 = (0.040, 0.058 * np.cos(a), 0.058 * np.sin(a))
        geos.append(_tube_between(inner2, outer2, 0.0062, seg=6))
    pos, norm, idx = _merge_geo(geos)
    if cx < 0:
        pos[:, 0] *= -1; norm[:, 0] *= -1; idx = idx[:, ::-1].copy()
    pos[:, 0] += cx; pos[:, 1] += 0.288; pos[:, 2] += cz
    return Part(name, 'mk2_rim', pos, norm, None, idx, name)


def _mk2_grille_stripe_part():
    """GTI red surround stripe: tube along a rounded rectangle on
    the fascia front face (x +-0.665, y 0.520..0.725, z 1.970),
    framing grille + the 4 round lamps like the real car."""
    hx, y0, y1, cr, z = 0.665, 0.520, 0.725, 0.035, 1.970
    path = []
    for cxr, cyr, a0 in ((hx - cr, y1 - cr, 0), (-hx + cr, y1 - cr, 90),
                         (-hx + cr, y0 + cr, 180), (hx - cr, y0 + cr, 270)):
        for k in range(7):
            a = np.radians(a0 + k * 15)
            path.append((cxr + cr * np.cos(a), cyr + cr * np.sin(a), z))
    geos = [_tube_between(path[i], path[(i + 1) % len(path)], 0.0075, seg=8)
            for i in range(len(path))]
    pos, norm, idx = _merge_geo(geos)
    return Part('mk2_grille_stripe', 'mk2_redstripe', pos, norm, None,
                idx, 'mk2_fascia')


def _mk2_plain_disc_part():
    """Plain black disc closing the grille centre where the source
    roundel was removed (no logo, no hole)."""
    pos, norm, idx = _lathe_x([(1.940, 0.0), (1.940, 0.060),
                               (1.952, 0.062), (1.956, 0.0)], seg=40)
    # lathe is around X; rotate to face +Z and place at grille centre
    pos = np.stack([pos[:, 1], pos[:, 2] + 0.627, pos[:, 0]], axis=1)
    norm = np.stack([norm[:, 1], norm[:, 2], norm[:, 0]], axis=1)
    return Part('mk2_grille_centre', 'mk2_black', pos, norm, None,
                idx, 'mk2_fascia')


def _mk2_needle_part(name, px, py, pz):
    """Regenerated cluster needle: the source needles are modelled
    along Z (depth) and cannot sweep the dial. Tapered needle in the
    dial plane pointing up at rest (loader rotates it around the
    dial normal, rest angle from originalNeedleAngleRad), with a
    short tail and hub cap. Dial centres measured on the source
    golf25_gauges faces: tacho x=0.248, speedo x=0.401, y=0.892."""
    L, tail, w, t = 0.040, 0.011, 0.0022, 0.0012
    # (x, y) outline, extruded in z
    outline = [(-w, -tail), (w, -tail), (w * 0.45, L * 0.75),
               (0.0, L), (-w * 0.45, L * 0.75)]
    pos, norm, idx = [], [], []
    for zz, nz in ((pz - t, -1.0), (pz + t, 1.0)):
        for x, y in outline:
            pos.append((px + x, py + y, zz)); norm.append((0, 0, nz))
    n = len(outline)
    for i in range(1, n - 1):
        idx.append((0, i + 1, i)); idx.append((n, n + i, n + i + 1))
    for i in range(n):
        j = (i + 1) % n
        idx.append((i, j, n + j)); idx.append((i, n + j, n + i))
    hub_pos, hub_norm, hub_idx = _lathe_x(
        [(pz - 0.003, 0.0), (pz - 0.003, 0.006), (pz + 0.002, 0.006),
         (pz + 0.002, 0.0)], seg=24)
    hub_pos = np.stack([hub_pos[:, 1] + px, hub_pos[:, 2] + py,
                        hub_pos[:, 0]], axis=1)
    hub_norm = np.stack([hub_norm[:, 1], hub_norm[:, 2], hub_norm[:, 0]],
                        axis=1)
    pos, norm, idx = _merge_geo([(np.array(pos), np.array(norm),
                                  np.array(idx)),
                                 (hub_pos, hub_norm, hub_idx)])
    return Part(name, 'mk2_needle', pos, norm, None, idx, name)


# Source group -> delivered group (GTI variant parts only; the zip
# stacks base/square/GTI fascias, 3 engines, turbo/VR6 extras and
# duplicate shells -- all non-GTI variants are dropped).
MK2_GROUPS = {
    'golf25_body': 'mk2_body', 'golf25_chassis': 'mk2_chassis',
    'golf25_hood': 'mk2_hood', 'golf25_tailgate': 'mk2_tailgate',
    'boot_ok.001': 'mk2_spoiler', 'golf25_tailgateglass': 'mk2_tailgateglass',
    'golf25_door_L': 'mk2_door_l', 'golf25_door_R': 'mk2_door_r',
    'golf25_door_RL': 'mk2_door_rl', 'golf25_door_RR': 'mk2_door_rr',
    'golf25_doorglass_L': 'mk2_doorglass_l',
    'golf25_doorglass_R': 'mk2_doorglass_r',
    'golf25_doorglass_RL': 'mk2_doorglass_rl',
    'golf25_doorglass_RR': 'mk2_doorglass_rr',
    'golf25_fender_L': 'mk2_fender_l', 'golf25_fender_R': 'mk2_fender_r',
    'golf25_mirror_L': 'mk2_mirror_l', 'golf25_mirror_R': 'mk2_mirror_r',
    'golf25_windshield': 'mk2_windshield', 'golf25_sunroof': 'mk2_sunroof',
    'golf25_roofcover': 'mk2_roof',
    'golf25_fascia_gti': 'mk2_fascia',
    'golf25_headlight_L_gti': 'mk2_headlight_l',
    'golf25_headlight_R_gti': 'mk2_headlight_r',
    'golf25_headlightglass_L_gti': 'mk2_headlightglass_l',
    'golf25_headlightglass_R_gti': 'mk2_headlightglass_r',
    'golf25_bumper_F_gti': 'mk2_bumper_f',
    'golf25_bumper_R_gti': 'mk2_bumper_r',
    'golf25_bumpersignal_L_gti': 'mk2_bumpersignal_l',
    'golf25_bumpersignal_R_gti': 'mk2_bumpersignal_r',
    'golf25_lip_F': 'mk2_lip_f', 'golf25_bodykit_gti': 'mk2_bodykit',
    'golf25_taillight_L': 'mk2_taillight_l',
    'golf25_taillight_R': 'mk2_taillight_r',
    'golf25_taillightframe_L': 'mk2_taillightframe_l',
    'golf25_taillightframe_R': 'mk2_taillightframe_r',
    'golf25_extra2': 'mk2_rear_panel',
    'golf25_dash': 'mk2_dash', 'golf25_seat_FL': 'mk2_seat_fl',
    'golf25_seat_FR': 'mk2_seat_fr', 'golf25_seats_R': 'mk2_seats_r',
    'golf25_steer': 'mk2_steer',
    'golf25_engine_dohc': 'mk2_engine', 'golf25_header': 'mk2_header',
    'golf25_transmission': 'mk2_transmission',
    'golf25_radiator': 'mk2_radiator', 'golf25_radhose': 'mk2_radhose',
    'golf25_engbaycrap': 'mk2_engbay', 'golf25_exhaust': 'mk2_exhaust',
    'golf25_exhausttip': 'mk2_exhausttip',
    'golf25_coilover_F': 'mk2_coilover_f',
    'golf25_coilover_R': 'mk2_coilover_r',
    'golf25_hub_FL': 'mk2_hub_fl', 'golf25_hub_FR': 'mk2_hub_fr',
    'golf25_hub_R': 'mk2_hub_r',
    'golf25_lowerarm_F': 'mk2_lowerarm_f',
    'golf25_lowerarm_R': 'mk2_lowerarm_r',
    'golf25_upperarm_F': 'mk2_upperarm_f',
    'golf25_upperarm_R': 'mk2_upperarm_r',
    'golf25_subframe_F': 'mk2_subframe_f',
    'golf25_subframe_R': 'mk2_subframe_r',
    'golf25_swaybar_F': 'mk2_swaybar_f', 'golf25_swaybar_R': 'mk2_swaybar_r',
    'golf25_halfshaft_L': 'mk2_halfshaft_l',
    'golf25_halfshaft_R': 'mk2_halfshaft_r',
    'golf25_steeringrack': 'mk2_steeringrack',
    'golf25_tierod': 'mk2_tierod', 'golf25_strut_bar': 'mk2_strut_bar',
}

MK2_MATS = {
    'golf25': 'mk2_paint', 'etk800': 'mk2_black', 'hatch': 'mk2_mech',
    'coupe_engine': 'mk2_engine_mat', 'midsize_interior': 'mk2_interior',
    'golf25_interior': 'mk2_interior', 'golf25_interior_lod0': 'mk2_interior',
    'golf25_gauges': 'mk2_dial', 'hatch_gauges': 'mk2_gauge_detail',
    'hatch_glass': 'mk2_glass', 'glass': 'mk2_glass',
    'mirror': 'mk2_mirror_mat', 'golf25_headlight': 'mk2_headlight_optic',
    'golf25_highbeam': 'mk2_headlight_optic',
    'golf25_foglight': 'mk2_fog', 'golf25_signal_L': 'mk2_signal',
    'golf25_signal_R': 'mk2_signal', 'golf25_signal_R.001': 'mk2_signal',
    'golf25_taillight': 'mk2_tail', 'golf25_brakelight': 'mk2_tail',
    'golf25_reverselight': 'mk2_reverse',
    'golf2_lightglass': 'mk2_lightglass', 'golf2_extras': 'mk2_black',
}


def prepare_mk2gti(parts):
    """Apex Classic Hatch (Golf Mk2 GTI 16V, CC-BY-4.0): BeamNG-style
    named parts, flat placeholder materials, no textures at all
    (loader re-materialises by the mk2_* names above). Measured
    source: nose +Z, length 3.961 m (bumper z -1.912..2.049), width
    1.686 over GTI arch extensions (mirrors 1.754), height 1.431.
    The 'grand white plane' is the distinct comet.dff ColMesh node
    (10 tris, bbox 1.65 x 1.32 x 5.75 m through the whole car) --
    dropped with every non-GTI variant. GTI extra parts are real:
    fascia_gti grille, headlight_*_gti with inner high-beam lamps
    (the 4 round lamps), bumper_*_gti, bodykit_gti arch extensions,
    lip_F, rear panel (extra2). No wheels in the source: generated
    195/50R15 tires + BBS mesh rims on arch-lip circle fits
    (front centre z=1.250, rear z=-1.220, lip radius 0.365 both,
    wheelbase 2.470 m; tire centre y = radius 0.288, outer sidewall
    ~15 mm inside the 0.834/0.842 arch lips). Debadge: GTI grille
    lettering prim, grille-centre roundel components, rear GT
    badge node, rear-panel badge components, steering hub logo
    prim; plain disc closes the grille centre."""
    out, dropped = [], []
    for p in parts:
        group = MK2_GROUPS.get(p.group)
        if group is None:
            dropped.append((p.group, p.mat, p.tris)); continue
        if p.mat in ('golf2_gti', 'golf25_vwlogo'):
            dropped.append((group + ':badge', p.mat, p.tris)); continue
        mat = MK2_MATS.get(p.mat, 'mk2_interior')
        if group == 'mk2_roof':
            mat = 'mk2_paint'  # roof in body colour, not black trim
        if group in ('mk2_headlight_l', 'mk2_headlight_r') and \
                p.mat == 'mirror':
            mat = 'mk2_reflector'
        q = Part(f'{group}_{mat}', mat, p.pos, p.norm, p.uv, p.idx, group)
        if group == 'mk2_fascia':
            # Grille-centre roundel + backing (components at |x|<0.07)
            q = _drop_components(
                q, lambda c, s: abs(c[0]) < 0.07 and s[0] < 0.16,
                dropped, group + ':grille-roundel')
            if q is None:
                continue
            # GTI lettering moulded into the fascia front face
            # (visible in capture, x 0.24..0.48, protruding z>1.942;
            # grille slats sit behind at z~1.93 and survive).
            q2 = drop_tris(q, lambda c: ~((np.abs(c[:, 0]) > 0.12) & (np.abs(c[:, 0]) < 0.48)
                           & (c[:, 1] > 0.54) & (c[:, 1] < 0.68)
                           & (c[:, 2] > 1.935)))
            dropped.append((group + ':gti-letters', p.mat,
                            q.tris - (q2.tris if q2 else 0)))
            q = q2
            if q is None:
                continue
        if group == 'mk2_rear_panel':
            # Keep only the main panel; small components are badges
            comps = components(q)
            main = max(comps, key=len)
            dropped.append((group + ':badge-comps', p.mat,
                            q.tris - len(main)))
            q = q.clone(q.name, main)
        if group == 'mk2_door_rr' and p.mat == 'golf25':
            # Stray triangles crossing the car to x=+0.515
            q2 = drop_tris(q, lambda c: c[:, 0] < -0.35)
            dropped.append((group + ':stray', p.mat,
                            q.tris - (q2.tris if q2 else 0)))
            if q2 is None:
                continue
            q = q2
        if group in ('mk2_fender_l', 'mk2_fender_r') and p.mat == 'etk800':
            sign = 1 if group.endswith('_l') else -1
            q2 = drop_tris(q, lambda c: c[:, 0] * sign > 0)
            dropped.append((group + ':stray', p.mat,
                            q.tris - (q2.tris if q2 else 0)))
            if q2 is None:
                continue
            q = q2
        if group == 'mk2_dash' and mat in ('mk2_black', 'mk2_gauge_detail'):
            # 19k tris of tiny switch/label geometry: cluster-decimate
            q = decimate(q, 0.0035)
        out.append(q)

    out.append(_mk2_grille_stripe_part())
    out.append(_mk2_plain_disc_part())
    out.append(_mk2_needle_part('mk2_needle_speedo', 0.401, 0.892, 0.662))
    out.append(_mk2_needle_part('mk2_needle_tacho', 0.248, 0.892, 0.662))
    # Wheels on the arch-lip circle fits (see docstring)
    for suffix, cx, cz in (('fl', 0.722, 1.250), ('fr', -0.722, 1.250),
                           ('rl', 0.728, -1.220), ('rr', -0.728, -1.220)):
        out.append(_w203_tire_part(f'mk2_tire_{suffix}', 0.0975, cx, cz,
                                   R=0.288, bead=0.188, mat='mk2_tire'))
        out.append(_mk2_rim_part(f'mk2_rim_{suffix}', cx, cz))
    return out, dropped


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
    # W203 ships only specularGlossiness maps (no baseColor at all);
    # every material is re-created by name in the loader.
    'w203': {
        'Light_specularGlossiness.png': None,
        'midsize_specularGlossiness.png': None,
        'midsize_interior_specularGlossiness.png': None,
        'midsize_lettering_specularGlossiness.png': None,
    },
    # Mk2 GTI ships no textures at all; materials re-created by name.
    'mk2gti': {},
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
        # KHR_materials_pbrSpecularGlossiness sources (W203): keep the
        # flat diffuse colour as baseColorFactor (textures dropped).
        sg = src.get('extensions', {}).get(
            'KHR_materials_pbrSpecularGlossiness', {})
        if 'baseColorFactor' not in pbr and 'diffuseFactor' in sg:
            pbr['baseColorFactor'] = sg['diffuseFactor']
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


def pack_parts(outdir, max_part_bytes=3_350_000):
    """Embed scene.bin + textures as data URIs into one glTF text and
    split it into scene.gltf.partN + scene.gltf.parts.json (the Apex
    shipping format: no single file over the GitHub push body limit;
    loadGltfCar reassembles the exact text). Removes the unpacked
    scene.gltf / scene.bin / textures/ afterwards."""
    import base64
    import hashlib
    import shutil
    with open(os.path.join(outdir, 'scene.gltf')) as f:
        gltf = json.load(f)
    with open(os.path.join(outdir, 'scene.bin'), 'rb') as f:
        bin_data = f.read()
    gltf['buffers'][0]['uri'] = ('data:application/octet-stream;base64,' +
                                 base64.b64encode(bin_data).decode())
    for im in gltf.get('images', []):
        path = os.path.join(outdir, im['uri'])
        with open(path, 'rb') as f:
            data = f.read()
        mime = im.get('mimeType', 'image/png')
        im['uri'] = f'data:{mime};base64,' + base64.b64encode(data).decode()
    text = json.dumps(gltf, separators=(',', ':'))
    n = max(1, -(-len(text) // max_part_bytes))
    size = -(-len(text) // n)
    names = []
    for i in range(n):
        name = f'scene.gltf.part{i}'
        with open(os.path.join(outdir, name), 'w') as f:
            f.write(text[i * size:(i + 1) * size])
        names.append(name)
    manifest = {'parts': names,
                'sha256': hashlib.sha256(text.encode()).hexdigest()}
    with open(os.path.join(outdir, 'scene.gltf.parts.json'), 'w') as f:
        json.dump(manifest, f)
    os.remove(os.path.join(outdir, 'scene.gltf'))
    os.remove(os.path.join(outdir, 'scene.bin'))
    shutil.rmtree(os.path.join(outdir, 'textures'), ignore_errors=True)
    print(f'  packed {len(text)} bytes into {n} part(s) of <={size}, '
          f'sha256={manifest["sha256"][:16]}...')


def main():
    kind, zpath, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
    z, g, base, parts = load_parts(
        zpath, 'named' if kind in ('w203', 'mk2gti') else 'root')
    print(f'{kind}: source parts={len(parts)} tris={sum(p.tris for p in parts)}')
    fn = {'lux': prepare_lux, 'muscle': prepare_muscle,
          'hyper': prepare_hyper, 'w203': prepare_w203,
          'mk2gti': prepare_mk2gti}[kind]
    parts, dropped = fn(parts)
    agg = {}
    for name, mat, tris in dropped:
        agg[(name, mat)] = agg.get((name, mat), 0) + tris
    for (name, mat), tris in sorted(agg.items()):
        print(f'  drop {name} [{mat}] {tris}t')
    print(f'  dropped tris={sum(t for _, _, t in dropped)}')
    write_car(kind, z, g, base, parts, outdir)
    if kind in ('w203', 'mk2gti'):
        pack_parts(outdir)


if __name__ == '__main__':
    main()

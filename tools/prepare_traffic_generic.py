#!/usr/bin/env python3
"""Offline preparation of the 2 generic traffic cars supplied by Hugo
(2026-12-31): generic_car_0_c5hg.glb (14 MB) + generic_sedan_car.glb
(6.9 MB). Pure glTF/JSON + binary accessor parsing; nothing from the
assets is executed.

For each model it bakes world transforms into a canonical traffic
frame (+X left, +Y up, +Z front, metres, ground y=0, length centred),
classifies every mesh into a renderer slot (paint / glass / trim /
metal / lens / opticL|R / signalL|R / taillightL|R / wheel corners),
splits the fused 4-wheel meshes per corner by quadrant, splits lamp
optics per side by centroid, decimates heavy geometry by vertex
clustering, neutralises the red paint atlas of generic_car_0 to light
grey (so the renderer can repaint it any colour by material tint)
and writes near/mid/far GLBs + a resized WebP atlas under
public/models/traffic_generic/ (no file > 3.4 MB).

Usage (sandboxed):
  prepare_traffic_generic.py <generic_car_0.glb> <generic_sedan.glb> <outdir>
"""
import io
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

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
    __slots__ = ('name', 'slot', 'pos', 'norm', 'uv', 'col', 'idx')

    def __init__(self, name, slot, pos, norm, uv, idx, col=None):
        self.name, self.slot = name, slot
        self.pos, self.norm, self.uv, self.idx, self.col = pos, norm, uv, idx, col

    @property
    def tris(self):
        return len(self.idx)

    def clone(self, name, slot, idx):
        return Part(name, slot, self.pos, self.norm, self.uv, idx, self.col)


def load_glb(path):
    d = open(path, 'rb').read()
    assert d[:4] == b'glTF', path
    clen, ctype = struct.unpack('<II', d[12:20])
    g = json.loads(d[20:20 + clen])
    off = 20 + clen
    blen, _ = struct.unpack('<II', d[off:off + 8])
    buf = d[off + 8:off + 8 + blen]
    return g, buf


def load_parts(path, canon):
    """canon: 4x4 mapping source world -> canonical traffic frame."""
    g, buf = load_glb(path)

    def acc(i):
        a = g['accessors'][i]
        bv = g['bufferViews'][a['bufferView']]
        dt = np.dtype(DT[a['componentType']])
        n = NC[a['type']]
        off = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
        stride = bv.get('byteStride')
        if stride and stride != dt.itemsize * n:
            raw = np.frombuffer(buf, dtype=np.uint8)
            arr = np.lib.stride_tricks.as_strided(
                raw[off:], shape=(a['count'], n), strides=(stride, dt.itemsize))
            return np.array(arr, dtype=dt)
        return np.frombuffer(buf, dtype=dt, count=a['count'] * n,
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
        return canon @ m

    parts = []
    for i, n in enumerate(nodes):
        if 'mesh' not in n:
            continue
        W = world(i)
        nmat = np.linalg.inv(W[:3, :3]).T
        for prim in g['meshes'][n['mesh']]['primitives']:
            pos = acc(prim['attributes']['POSITION']).astype(np.float64)
            pos = (W[:3, :3] @ pos.T).T + W[:3, 3]
            norm = acc(prim['attributes']['NORMAL']).astype(np.float64)
            norm = (nmat @ norm.T).T
            norm /= np.maximum(np.linalg.norm(norm, axis=1, keepdims=True), 1e-9)
            uv = acc(prim['attributes']['TEXCOORD_0']).astype(np.float64) \
                if 'TEXCOORD_0' in prim['attributes'] else None
            idx = acc(prim['indices']).ravel().astype(np.int64).reshape(-1, 3) \
                if 'indices' in prim else np.arange(len(pos)).reshape(-1, 3)
            mat = g['materials'][prim['material']].get('name', '') \
                if 'material' in prim else ''
            parts.append(Part(n.get('name', f'node{i}'), mat, pos, norm, uv, idx))
    return g, buf, parts


# ------------------------------------------------------------------ splits
def split_side(part, slot):
    cent = part.pos[part.idx].mean(1)
    out = []
    for suf, sel in (('L', cent[:, 0] >= 0), ('R', cent[:, 0] < 0)):
        if sel.any():
            out.append(part.clone(part.name, slot + suf, part.idx[sel]))
    return out


def split_wheels(part, slot, min_abs_x=0.0):
    # Fused wheel meshes also carry axles/inner hardware reaching the
    # car centreline; dropping |x| < min_abs_x keeps the tyre/rim/disc
    # only, so the corner bbox (pivot centre) is the real wheel centre.
    cent = part.pos[part.idx].mean(1)
    if min_abs_x:
        keep = np.abs(cent[:, 0]) >= min_abs_x
        part = part.clone(part.name, part.slot, part.idx[keep])
        cent = part.pos[part.idx].mean(1)
    out = []
    for suf, sel in (
        ('FL', (cent[:, 0] >= 0) & (cent[:, 2] >= 0)),
        ('FR', (cent[:, 0] < 0) & (cent[:, 2] >= 0)),
        ('RL', (cent[:, 0] >= 0) & (cent[:, 2] < 0)),
        ('RR', (cent[:, 0] < 0) & (cent[:, 2] < 0)),
    ):
        if sel.any():
            out.append(part.clone(part.name, f'wheel_{suf}', part.idx[sel]))
    return out


# -------------------------------------------------------------- decimation
def decimate(part, cell, min_tris=1200):
    """Vertex clustering (mean pos/normal/uv/colour per grid cell)."""
    if cell <= 0 or part.tris < min_tris:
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
    col = avg(part.col) if part.col is not None else None
    idx = inv[part.idx]
    keep = (idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])
    # Dedupe identical triangles WITHOUT sorting each row:
    # sorting vertex order destroys winding (speckled shading).
    idx = np.unique(idx[keep], axis=0)
    return Part(part.name, part.slot, pos, norm, uv, idx, col)


def weld(part):
    cols = [part.pos.astype(np.float32), part.norm.astype(np.float32)]
    if part.uv is not None:
        cols.append(part.uv.astype(np.float32))
    if part.col is not None:
        cols.append(part.col.astype(np.float32))
    key = np.hstack(cols)
    _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
    order = np.argsort(first)
    remap = np.empty(len(first), dtype=np.int64)
    remap[order] = np.arange(len(first))
    used = first[order]
    idx = remap[inv][part.idx]
    keep = (idx[:, 0] != idx[:, 1]) & (idx[:, 1] != idx[:, 2]) & (idx[:, 0] != idx[:, 2])
    return Part(part.name, part.slot, part.pos[used], part.norm[used],
                None if part.uv is None else part.uv[used], idx[keep],
                None if part.col is None else part.col[used])


def merge(parts, slot):
    pos, norm, uv, col, idx = [], [], [], [], []
    base = 0
    has_uv = any(p.uv is not None for p in parts)
    has_col = any(p.col is not None for p in parts)
    for p in parts:
        pos.append(p.pos)
        norm.append(p.norm)
        if has_uv:
            uv.append(p.uv if p.uv is not None else np.zeros((len(p.pos), 2)))
        if has_col:
            col.append(p.col if p.col is not None else np.ones((len(p.pos), 3)))
        idx.append(p.idx + base)
        base += len(p.pos)
    return Part(slot, slot, np.vstack(pos), np.vstack(norm),
                np.vstack(uv) if has_uv else None, np.vstack(idx),
                np.vstack(col) if has_col else None)


# ------------------------------------------------------------ classification
def classify_generic_car(parts):
    """generic_car_0: centimetres, front -X already canonicalised.
    One textured 'material' covers paint, trim and the fused wheels."""
    out = []
    for p in parts:
        name, mat = p.name, p.slot
        if name in ('Cylinder.002_Car_0', 'Cylinder.003_Car_0'):
            continue  # interior bits, invisible behind opaque glass
        if mat == 'Cristal' or name == 'Plane_Car_0':
            out.append(p.clone(name, 'glass', p.idx))
        elif mat == 'material' and name == 'Wheel.001_Car_0':
            out += split_wheels(p, 'wheel', min_abs_x=0.52)
        elif mat == 'material' and (
                name.startswith(('chassis_hi_001_Car', 'door_', 'Side Mirrors'))):
            out.append(p.clone(name, 'paint', p.idx))
        elif mat == 'material':
            out.append(p.clone(name, 'trim', p.idx))
        elif mat in ('LightsNormal', 'Lights'):
            out += split_side(p, 'optic')
        elif mat == 'Glass':
            out.append(p.clone(name, 'lens', p.idx))
        elif mat in ('LightsNormalRed', 'CircleLight'):
            out += split_side(p, 'taillight')
        elif mat in ('OrangeLight', 'OrangeLightCircled'):
            out += split_side(p, 'signal')
        elif mat == 'PlasticLight':
            out.append(p.clone(name, 'trim', p.idx))
        else:
            raise SystemExit(f'unclassified generic_car part {name} / {mat}')
    return out


def classify_sedan(parts):
    """generic_sedan_car: metres, front -Z already canonicalised.
    Untextured; wheels are fused tyre + metal meshes."""
    out = []
    for p in parts:
        name, mat = p.name, p.slot
        if name in ('Cylinder.002_BlackPlastic_0', 'Cylinder.003_BlackPlastic_0'):
            continue  # dash/steering interior behind opaque windows
        if mat == 'material':
            out.append(p.clone(name, 'paint', p.idx))
        elif mat in ('BlackPlastic', 'Bottom'):
            out.append(p.clone(name, 'trim', p.idx))
        elif mat == 'Wheel':
            q = split_wheels(p, 'wheel')
            for w in q:
                w.col = np.tile([0.015, 0.015, 0.018], (len(w.pos), 1))
            out += q
        elif mat == 'Metal' and name == 'Wheels_Metal_0':
            q = split_wheels(p, 'wheel', min_abs_x=0.55)
            for w in q:
                w.col = np.tile([0.55, 0.58, 0.62], (len(w.pos), 1))
            out += q
        elif mat == 'Metal' and name.startswith(('Plane.006_Metal', 'Cube.')):
            out += split_side(p, 'optic')  # headlight reflectors
        elif mat == 'Metal':
            out.append(p.clone(name, 'metal', p.idx))
        elif mat == 'Glass':
            out.append(p.clone(name, 'lens', p.idx))
        elif mat == 'RedLight':
            out += split_side(p, 'taillight')
        elif mat == 'Windows':
            out.append(p.clone(name, 'glass', p.idx))
        elif mat == 'OrangeLight':
            out += split_side(p, 'signal')
        else:
            raise SystemExit(f'unclassified sedan part {name} / {mat}')
    return out


# ------------------------------------------------------------------- tiers
# Vertex-clustering cell (m) per slot per tier; 0 = keep full geometry.
CELLS = {
    'near': {'paint': 0.0,  # atlas UV seams: clustering smears dark zones 'glass': 0.012, 'trim': 0.012, 'metal': 0.010,
             'lens': 0.012, 'optic': 0.010, 'signal': 0.0, 'taillight': 0.010,
             'wheel': 0.020},
    'mid': {'paint': 0.014, 'glass': 0.026, 'trim': 0.026, 'metal': 0.024,
            'lens': 0.030, 'optic': 0.024, 'signal': 0.014, 'taillight': 0.024,
            'wheel': 0.032},
    'far': {'paint': 0.045, 'glass': 0.055, 'trim': 0.055, 'metal': 0.050,
            'lens': 0.060, 'optic': 0.045, 'signal': 0.035, 'taillight': 0.045,
            'wheel': 0.055},
}


def cell_for(slot, tier):
    base = slot.rstrip('LR') if slot[-1:] in 'LR' and not slot.startswith('wheel') else slot
    if slot.startswith('wheel'):
        base = 'wheel'
    return CELLS[tier].get(base, 0.01)


def build_tier(parts, tier):
    """Merge by slot; wheels stay per-corner near/mid (pivots), merge
    into one baked 'wheel' slot at far range."""
    groups = {}
    for p in parts:
        slot = p.slot
        if tier == 'far' and slot.startswith('wheel_'):
            slot = 'wheel'
        groups.setdefault(slot, []).append(decimate(
            p, cell_for(p.slot, tier),
            min_tris={'near': 1200, 'mid': 500, 'far': 250}[tier]))
    merged = []
    for slot in sorted(groups):
        m = weld(merge(groups[slot], slot))
        if slot.startswith('wheel_'):
            # Geometry relative to the corner centre; node carries it.
            mn, mx = m.pos[m.idx].reshape(-1, 3).min(0), m.pos[m.idx].reshape(-1, 3).max(0)
            centre = (mn + mx) / 2
            m.pos = m.pos - centre
            m.name = slot
            merged.append((slot, m, centre))
        else:
            merged.append((slot, m, None))
    return merged


SLOT_MATERIALS = {
    'paint': ([1, 1, 1, 1], 0.0, 0.18),
    'glass': ([0.03, 0.045, 0.06, 1], 0.25, 0.08),
    'trim': ([0.05, 0.05, 0.055, 1], 0.1, 0.6),
    'metal': ([0.62, 0.66, 0.72, 1], 0.85, 0.25),
    'lens': ([0.75, 0.82, 0.9, 0.32], 0.1, 0.08),
    'wheel': ([1, 1, 1, 1], 0.35, 0.55),
    'opticL': ([0.95, 0.97, 1, 1], 0.1, 0.15),
    'opticR': ([0.95, 0.97, 1, 1], 0.1, 0.15),
    'signalL': ([0.35, 0.16, 0.01, 1], 0.1, 0.2),
    'signalR': ([0.35, 0.16, 0.01, 1], 0.1, 0.2),
    'taillightL': ([0.3, 0.01, 0.015, 1], 0.1, 0.18),
    'taillightR': ([0.3, 0.01, 0.015, 1], 0.1, 0.18),
}


def write_glb(path, merged, title):
    blob = bytearray()
    views, accessors, meshes, nodes, materials = [], [], [], [], []
    mat_index = {}

    def add_view(data, target):
        while len(blob) % 4:
            blob.append(0)
        off = len(blob)
        blob.extend(data)
        views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(data),
                      'target': target})
        return len(views) - 1

    def add_accessor(view, comp, typ, count, mn=None, mx=None):
        a = {'bufferView': view, 'componentType': comp, 'type': typ, 'count': count}
        if mn is not None:
            a['min'], a['max'] = mn, mx
        accessors.append(a)
        return len(accessors) - 1

    for slot, part, centre in merged:
        mat_slot = 'wheel' if slot.startswith('wheel') else slot
        if mat_slot not in mat_index:
            color, metal, rough = SLOT_MATERIALS[mat_slot]
            m = {'name': mat_slot, 'doubleSided': True,
                 'pbrMetallicRoughness': {'baseColorFactor': color,
                                          'metallicFactor': metal,
                                          'roughnessFactor': rough}}
            if mat_slot == 'lens':
                m['alphaMode'] = 'BLEND'
            mat_index[mat_slot] = len(materials)
            materials.append(m)
        pos = part.pos.astype(np.float32)
        attrs = {'POSITION': add_accessor(
            add_view(pos.tobytes(), 34962), 5126, 'VEC3', len(pos),
            pos.min(0).tolist(), pos.max(0).tolist())}
        attrs['NORMAL'] = add_accessor(
            add_view(part.norm.astype(np.float32).tobytes(), 34962),
            5126, 'VEC3', len(pos))
        if part.uv is not None:
            attrs['TEXCOORD_0'] = add_accessor(
                add_view(part.uv.astype(np.float32).tobytes(), 34962),
                5126, 'VEC2', len(pos))
        if part.col is not None:
            attrs['COLOR_0'] = add_accessor(
                add_view(part.col.astype(np.float32).tobytes(), 34962),
                5126, 'VEC3', len(pos))
        if len(pos) <= 65535:
            idx = part.idx.ravel().astype(np.uint16)
            comp = 5123
        else:
            idx = part.idx.ravel().astype(np.uint32)
            comp = 5125
        prim = {'attributes': attrs, 'material': mat_index[mat_slot],
                'indices': add_accessor(add_view(idx.tobytes(), 34963),
                                        comp, 'SCALAR', len(idx))}
        meshes.append({'name': slot, 'primitives': [prim]})
        node = {'name': slot, 'mesh': len(meshes) - 1}
        if centre is not None:
            node['translation'] = [float(c) for c in centre]
        nodes.append(node)

    gltf = {
        'asset': {'version': '2.0', 'generator': 'prepare_traffic_generic.py',
                  'extras': {'title': title,
                             'note': 'Generic traffic car; slots named by '
                                     'material, wheel_FL/FR/RL/RR nodes at '
                                     'corner centres (near/mid tiers).'}},
        'scene': 0,
        'scenes': [{'name': title, 'nodes': list(range(len(nodes)))}],
        'nodes': nodes, 'meshes': meshes, 'materials': materials,
        'accessors': accessors, 'bufferViews': views,
        'buffers': [{'byteLength': len(blob)}],
    }
    js = json.dumps(gltf, separators=(',', ':')).encode()
    js += b' ' * ((4 - len(js) % 4) % 4)
    blob += b'\x00' * ((4 - len(blob) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(blob)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total))
        f.write(struct.pack('<II', len(js), 0x4E4F534A))
        f.write(js)
        f.write(struct.pack('<II', len(blob), 0x004E4942))
        f.write(blob)


def neutralise_atlas(g, buf, out_path, size=1024, lift_shadows=False):
    """Red paint atlas -> light grey so material tint repaints it;
    dark trim/tyre areas of the atlas are preserved."""
    im = g['images'][0]
    bv = g['bufferViews'][im['bufferView']]
    raw = buf[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']]
    img = Image.open(io.BytesIO(raw)).convert('RGB')
    arr = np.asarray(img).astype(np.float32)
    r, gg, b = arr[..., 0], arr[..., 1], arr[..., 2]
    red = (r > 70) & (r > 1.55 * np.maximum(gg, b))
    grey = np.clip(r * 1.18, 0, 250)
    for ch in range(3):
        arr[..., ch] = np.where(red, grey, arr[..., ch])
    if lift_shadows:
        # Paint-only atlas: the source texture bakes near-black panels
        # into the bodywork; lifting shadows keeps the shading/AO but
        # stops a light repaint reading as black door stripes.
        arr = 255.0 * np.power(np.clip(arr, 0, 255) / 255.0, 0.55)
    img = Image.fromarray(arr.astype(np.uint8)).resize((size, size), Image.LANCZOS)
    img.save(out_path, 'WEBP', quality=84, method=6)
    return img.size


def process(name, path, canon, classify, outdir, atlas=False):
    g, buf, raw = load_parts(path, canon)
    src_tris = sum(p.tris for p in raw)
    parts = classify(raw)
    # Centre length/width on the paint+wheel footprint, ground at y=0.
    allpos = np.vstack([p.pos[p.idx].reshape(-1, 3) for p in parts])
    mn, mx = allpos.min(0), allpos.max(0)
    shift = np.array([-(mn[0] + mx[0]) / 2, -mn[1], -(mn[2] + mx[2]) / 2])
    for p in parts:
        p.pos = p.pos + shift
        # UVs only where the atlas is actually sampled (paint/trim/
        # wheel of generic_car); everywhere else they are dead weight.
        if not atlas or not (p.slot in ('paint', 'trim')
                             or p.slot.startswith('wheel')):
            p.uv = None
    print(f'== {name}: source {src_tris} tris, {len(raw)} meshes; '
          f'canonical size {(mx - mn).round(3)} m, shift {shift.round(3)}')
    for tier in ('near', 'mid', 'far'):
        merged = build_tier(parts, tier)
        out = os.path.join(outdir, f'{name}_{tier}.glb')
        write_glb(out, merged, f'{name} {tier}')
        tris = sum(p.tris for _, p, _ in merged)
        slots = ', '.join(f'{s}:{p.tris}' for s, p, _ in merged)
        print(f'   {tier}: {tris} tris, {len(merged)} draws(+shadow), '
              f'{os.path.getsize(out)} bytes [{slots}]')
        for slot, p, centre in merged:
            if centre is not None:
                print(f'      {slot} centre {centre.round(3)}')
    if atlas:
        out = os.path.join(outdir, f'{name}_atlas.webp')
        print(f'   atlas {neutralise_atlas(g, buf, out)} -> {os.path.getsize(out)} bytes')
        out = os.path.join(outdir, f'{name}_paint.webp')
        print(f'   paint atlas {neutralise_atlas(g, buf, out, lift_shadows=True)}'
              f' -> {os.path.getsize(out)} bytes')
    return g.get('asset', {}).get('extras', {})


def main():
    generic0, sedan, outdir = sys.argv[1], sys.argv[2], sys.argv[3]
    os.makedirs(outdir, exist_ok=True)
    # generic_car_0: centimetres, front -X, left +Z -> x'=z/100, z'=-x/100
    canon0 = np.array([[0, 0, 0.01, 0], [0, 0.01, 0, 0],
                       [-0.01, 0, 0, 0], [0, 0, 0, 1]], float)
    # sedan: metres, front -Z, left -X -> x'=-x, z'=-z
    canon1 = np.diag([-1.0, 1.0, -1.0, 1.0])
    extras = [
        process('generic_car', generic0, canon0, classify_generic_car,
                outdir, atlas=True),
        process('generic_sedan', sedan, canon1, classify_sedan, outdir),
    ]
    with open(os.path.join(outdir, 'license.txt'), 'w') as f:
        f.write('Generic traffic cars supplied by Hugo (2026-12-31), '
                'optimised by tools/prepare_traffic_generic.py.\n'
                'No licence file was supplied with the GLBs; the only '
                'provenance is the metadata embedded in each source '
                'file, reproduced below. Verify the rights for this '
                'use before any public release.\n\n')
        for e in extras:
            for k in ('title', 'author', 'license', 'source'):
                f.write(f'{k}: {e.get(k)}\n')
            f.write('\n')


if __name__ == '__main__':
    main()

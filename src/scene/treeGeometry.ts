import * as THREE from 'three';

/**
 * Procedural tree geometry (FlexWeb Revamp, DRFT photoreal pass).
 *
 * Replaces the old low-poly silhouettes — crossed alpha planes for Lago
 * broadleaf canopies, a single 7-segment cone for Lago pines and a double
 * cone for Highway pines — with instanced, multi-lobe organic volumes:
 *
 *  - Broadleaf (oak/beech): 7 displaced icosphere lobes merged into one
 *    asymmetric crown (main mass high, side lobes drooping, small
 *    satellites), smooth normals, baked vertex-colour gradient (dark
 *    interior/underneath, sunlit top) so the crown reads volumetric even
 *    before the foliage texture is applied.
 *  - Birch: narrower, taller crown with lower drooping side lobes.
 *  - Pine: 5 drooping, rim-displaced tiers over a tapered trunk, merged
 *    into a single geometry (vertex colours separate bark from needles),
 *    so a whole tree is ONE instanced draw call.
 *  - Trunks: tapered, slightly bent, root flare + 4 angled main branches
 *    reaching into the crown.
 *  - Ferns: 7 varied crossed planes (was 4 identical).
 *
 * Budget: `detail` 1 = full (real GPU), 0 = software-GL / low. Detail 0
 * keeps the same multi-lobe silhouette at ~1/4 the triangles. Everything
 * stays instanced; per-instance yaw/scale/tint variation is unchanged.
 */

export type TreeDetail = 0 | 1;

const triCount = (geo: THREE.BufferGeometry): number =>
  (geo.getIndex() ? geo.getIndex()!.count : geo.getAttribute('position').count) / 3;

export { triCount as treeTriangleCount };

/** Deterministic 3D value noise in [-1, 1] from direction + seed. */
function dirNoise(x: number, y: number, z: number, seed: number): number {
  const s = seed * 1.618;
  return (
    Math.sin(x * 3.1 + s) * 0.45 +
    Math.sin(y * 4.3 + z * 2.7 + s * 1.7) * 0.3 +
    Math.sin(z * 5.9 - x * 3.7 + s * 0.6) * 0.25
  );
}

/** Weld duplicated vertices (polyhedron/cone seams) so normals smooth. */
function weld(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  const index = geo.getIndex();
  const order: number[] = index
    ? Array.from(index.array as ArrayLike<number>)
    : Array.from({ length: pos.count }, (_, i) => i);
  const keyToNew = new Map<string, number>();
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (const vi of order) {
    const x = pos.getX(vi);
    const y = pos.getY(vi);
    const z = pos.getZ(vi);
    const key = `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
    let ni = keyToNew.get(key);
    if (ni === undefined) {
      ni = positions.length / 3;
      keyToNew.set(key, ni);
      positions.push(x, y, z);
      uvs.push(uv ? uv.getX(vi) : 0.5, uv ? uv.getY(vi) : 0.5);
    }
    indices.push(ni);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  out.setIndex(indices);
  return out;
}

interface Part {
  geo: THREE.BufferGeometry;
  matrix: THREE.Matrix4;
  /** Vertex-colour multiplier baked into the part (default white). */
  tint?: THREE.Color;
  /** Vertical gradient: colour at local bottom -> top of the whole tree. */
  gradient?: { bottom: THREE.Color; top: THREE.Color; yMin: number; yMax: number };
}

/** Merge transformed parts into one geometry with vertex colours. */
function mergeParts(parts: Part[]): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const v = new THREE.Vector3();
  const c = new THREE.Color();
  let vOff = 0;
  for (const part of parts) {
    const pos = part.geo.getAttribute('position');
    const uv = part.geo.getAttribute('uv');
    const idx = part.geo.getIndex();
    const order: number[] = idx
      ? Array.from(idx.array as ArrayLike<number>)
      : Array.from({ length: pos.count }, (_, i) => i);
    // Remap through a per-part weld so shared corners stay shared.
    const welded = weld(part.geo);
    const wPos = welded.getAttribute('position');
    const wUv = welded.getAttribute('uv');
    const wIdx = welded.getIndex()!;
    for (let i = 0; i < wPos.count; i++) {
      v.set(wPos.getX(i), wPos.getY(i), wPos.getZ(i)).applyMatrix4(part.matrix);
      positions.push(v.x, v.y, v.z);
      uvs.push(wUv.getX(i), wUv.getY(i));
      if (part.gradient) {
        const t = THREE.MathUtils.clamp(
          (v.y - part.gradient.yMin) / (part.gradient.yMax - part.gradient.yMin),
          0,
          1
        );
        c.copy(part.gradient.bottom).lerp(part.gradient.top, Math.pow(t, 0.8));
      } else {
        c.setRGB(1, 1, 1);
      }
      if (part.tint) c.multiply(part.tint);
      const jitter = 0.86 + 0.24 * (0.5 + 0.5 * dirNoise(v.x * 0.8, v.y * 0.8, v.z * 0.8, 5));
      c.multiplyScalar(jitter);
      colors.push(c.r, c.g, c.b);
    }
    for (let i = 0; i < wIdx.count; i++) indices.push(vOff + wIdx.getX(i));
    vOff += wPos.count;
    void order;
    welded.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const m4 = (
  x: number,
  y: number,
  z: number,
  sx = 1,
  sy = sx,
  sz = sx,
  rotY = 0,
  rotZ = 0,
  rotX = 0
): THREE.Matrix4 =>
  new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rotX, rotY, rotZ, 'YXZ')),
    new THREE.Vector3(sx, sy, sz)
  );

/**
 * One displaced foliage lobe: icosphere pushed in/out by directional
 * noise, flattened underside (crowns are not balls), smooth normals.
 */
function lobeGeometry(radius: number, detail: TreeDetail, seed: number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(radius, detail);
  const pos = geo.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    const len = v.length() || 1;
    const d = v.clone().divideScalar(len);
    const n = dirNoise(d.x, d.y, d.z, seed);
    // 0.23 (was 0.16): satellite lobes are detail-0 icospheres even
    // on GPU and read as smooth balls in playtest; stronger
    // displacement breaks the sphere silhouette at zero tri cost.
    let r = radius * (1 + n * 0.23);
    // Flatten the underside, keep a domed top.
    if (d.y < -0.25) r *= 1 - (-d.y - 0.25) * 0.35;
    v.copy(d).multiplyScalar(r);
    pos.setXYZ(i, v.x, v.y * 0.86, v.z);
  }
  return geo;
}

interface LobeSpec {
  x: number;
  y: number;
  z: number;
  r: number;
  /** 0 = main mass (full detail), 1 = satellite (one detail step down). */
  tier: 0 | 1;
  tint: number;
}

function canopyFromLobes(
  lobes: LobeSpec[],
  detail: TreeDetail,
  seed: number,
  gradient: { bottom: THREE.Color; top: THREE.Color }
): THREE.BufferGeometry {
  const yMin = Math.min(...lobes.map((l) => l.y - l.r));
  const yMax = Math.max(...lobes.map((l) => l.y + l.r));
  const parts: Part[] = lobes.map((l, i) => ({
    geo: lobeGeometry(
      l.r,
      detail === 1 && l.tier === 0 ? 1 : 0,
      seed + i * 7.3
    ),
    // Per-lobe anisotropic scale (deterministic): crowns are not
    // stacks of equal spheres.
    matrix: m4(
      l.x, l.y, l.z,
      0.92 + (((i + 3) * 37) % 10) * 0.025,
      0.86 + ((i * 53) % 10) * 0.022,
      0.94 + ((i * 29) % 10) * 0.024,
      i * 1.37
    ),
    tint: new THREE.Color(l.tint, l.tint, l.tint),
    gradient: { ...gradient, yMin, yMax },
  }));
  const geo = mergeParts(parts);
  parts.forEach((p) => p.geo.dispose());
  return geo;
}

/**
 * Oak / beech crown, centred on origin, ~13 m wide / ~9 m tall at scale 1.
 * Asymmetric: heavy lobe offset to +X, drooping skirt lobes, satellites.
 */
export function createOakCanopyGeometry(detail: TreeDetail): THREE.BufferGeometry {
  const R = 5.4;
  return canopyFromLobes(
    [
      { x: 0.4, y: 1.6, z: -0.3, r: R * 0.78, tier: 0, tint: 1.0 },
      { x: -3.1, y: 0.2, z: 1.2, r: R * 0.62, tier: 0, tint: 0.92 },
      { x: 3.4, y: -0.1, z: 1.6, r: R * 0.6, tier: 1, tint: 0.95 },
      { x: 0.9, y: 0.5, z: -3.3, r: R * 0.58, tier: 1, tint: 0.9 },
      { x: -1.8, y: -1.5, z: -1.4, r: R * 0.48, tier: 1, tint: 0.82 },
      { x: 2.6, y: -1.7, z: -0.6, r: R * 0.44, tier: 1, tint: 0.85 },
      { x: -0.6, y: 3.6, z: 0.8, r: R * 0.46, tier: 1, tint: 1.05 },
    ],
    detail,
    11,
    { bottom: new THREE.Color(0.78, 0.84, 0.76), top: new THREE.Color(1.15, 1.13, 1.0) }
  );
}

/**
 * Birch crown: narrower and taller than oak, drooping lower side lobes,
 * lighter vertex gradient (birch foliage reads paler / airier).
 */
export function createBirchCanopyGeometry(detail: TreeDetail): THREE.BufferGeometry {
  const R = 4.1;
  return canopyFromLobes(
    [
      { x: 0.2, y: 2.2, z: 0.1, r: R * 0.72, tier: 0, tint: 1.02 },
      { x: -2.0, y: 0.7, z: 0.9, r: R * 0.56, tier: 0, tint: 0.95 },
      { x: 2.1, y: 0.4, z: -0.7, r: R * 0.54, tier: 1, tint: 0.97 },
      { x: -1.4, y: -1.6, z: -1.1, r: R * 0.44, tier: 1, tint: 0.86 },
      { x: 1.5, y: -1.9, z: 1.2, r: R * 0.42, tier: 1, tint: 0.88 },
      { x: -0.3, y: 4.3, z: -0.4, r: R * 0.4, tier: 1, tint: 1.08 },
    ],
    detail,
    29,
    { bottom: new THREE.Color(0.84, 0.9, 0.82), top: new THREE.Color(1.18, 1.16, 1.02) }
  );
}

/**
 * One drooping conifer tier: open cone whose rim vertices sag and jitter
 * so the silhouette is a ragged skirt, not a party hat.
 */
function pineTierGeometry(
  radius: number,
  height: number,
  detail: TreeDetail,
  seed: number
): THREE.BufferGeometry {
  const radial = detail === 1 ? 11 : 8;
  const geo = new THREE.ConeGeometry(radius, height, radial, 2, true);
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ang = Math.atan2(z, x);
    const rim = THREE.MathUtils.clamp((height / 2 - y) / height, 0, 1); // 1 at rim
    const jitter = dirNoise(Math.cos(ang), rim, Math.sin(ang), seed);
    const radialScale = 1 + jitter * 0.13 * rim;
    pos.setXYZ(
      i,
      x * radialScale,
      y - rim * rim * height * 0.3 + jitter * 0.12 * rim,
      z * radialScale
    );
  }
  return geo;
}

/**
 * Whole pine (trunk + 5 tiers) in one geometry, base at y=0, ~13 m tall.
 * Vertex colours: bark brown trunk, needle gradient dark base -> lit tip.
 * Material must use vertexColors; instance tint multiplies on top.
 */
export function createPineTreeGeometry(detail: TreeDetail): THREE.BufferGeometry {
  const parts: Part[] = [];
  const trunk = new THREE.CylinderGeometry(0.16, 0.34, 4.6, detail === 1 ? 8 : 6, 1, true);
  parts.push({
    geo: trunk,
    matrix: m4(0, 2.0, 0),
    tint: new THREE.Color(0.09, 0.06, 0.04),
  });
  const tiers: Array<{ y: number; r: number; h: number }> = [
    { y: 4.6, r: 3.1, h: 3.4 },
    { y: 6.3, r: 2.65, h: 3.2 },
    { y: 7.9, r: 2.15, h: 3.0 },
    { y: 9.4, r: 1.6, h: 2.8 },
    { y: 10.8, r: 1.05, h: 2.6 },
  ];
  tiers.forEach((t, i) => {
    parts.push({
      geo: pineTierGeometry(t.r, t.h, detail, 47 + i * 5.1),
      matrix: m4((i % 2 ? -1 : 1) * 0.12, t.y, (i % 3 - 1) * 0.1, 1, 1, 1, i * 0.9),
      gradient: {
        // Linear-space values: vertex colours multiply raw, unlike hex
        // material colours which are sRGB-decoded first.
        bottom: new THREE.Color(0.03, 0.06, 0.04),
        top: new THREE.Color(0.07, 0.13, 0.08),
        yMin: 2.6,
        yMax: 12.4,
      },
    });
  });
  const geo = mergeParts(parts);
  parts.forEach((p) => p.geo.dispose());
  return geo;
}

/**
 * Tapered, slightly bent trunk with root flare and angled main branches.
 * Base skirt extends below y=0 (slope-proof, as before); branches reach
 * up into the crown. `height` = top of the leader.
 */
export function createTrunkGeometry(opts: {
  height: number;
  baseRadius: number;
  topRadius: number;
  branches: number;
  branchReach: number;
  detail: TreeDetail;
  seed: number;
}): THREE.BufferGeometry {
  const { height, baseRadius, topRadius, branches, branchReach, detail, seed } = opts;
  const radial = detail === 1 ? 8 : 7;
  const skirt = 2.4;
  const parts: Part[] = [];
  const trunk = new THREE.CylinderGeometry(topRadius, baseRadius, height + skirt, radial, 2, true);
  // Gentle bend + taper irregularity.
  const pos = trunk.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i) + (height + skirt) / 2; // 0 at skirt bottom
    const t = y / (height + skirt);
    const bend = Math.sin(t * 2.1 + seed) * 0.22 * t;
    pos.setX(i, pos.getX(i) + bend);
    pos.setZ(i, pos.getZ(i) + Math.cos(t * 1.7 + seed) * 0.14 * t);
  }
  parts.push({
    geo: trunk,
    matrix: m4(0, (height - skirt) / 2, 0),
    gradient: {
      bottom: new THREE.Color(0.62, 0.6, 0.58),
      top: new THREE.Color(1.05, 1.02, 0.98),
      yMin: -skirt,
      yMax: height,
    },
  });
  // Root flare.
  const flare = new THREE.ConeGeometry(baseRadius * 1.9, 1.1, radial, 1, true);
  parts.push({
    geo: flare,
    matrix: m4(0, 0.1, 0, 1, 1, 1, seed),
    tint: new THREE.Color(0.7, 0.68, 0.66),
  });
  // Main branches: tapered cylinders angled up/out into the crown.
  for (let b = 0; b < branches; b++) {
    const ang = (b / branches) * Math.PI * 2 + seed * 0.7 + b * 0.53;
    const startY = height * (0.55 + (b % 3) * 0.13);
    const len = branchReach * (0.8 + ((b * 37) % 10) / 25);
    const branch = new THREE.CylinderGeometry(0.045, baseRadius * 0.42, len, 4, 1, true);
    branch.translate(0, len / 2, 0);
    const tilt = 0.72 + ((b * 29) % 10) / 28; // rad from vertical
    const mat = new THREE.Matrix4()
      .makeRotationY(ang)
      .multiply(new THREE.Matrix4().makeRotationZ(tilt))
      .setPosition(Math.sin(seed + startY) * 0.1, startY, 0);
    parts.push({
      geo: branch,
      matrix: mat,
      tint: new THREE.Color(0.82, 0.8, 0.78),
    });
  }
  const geo = mergeParts(parts);
  parts.forEach((p) => p.geo.dispose());
  return geo;
}

/**
 * Fern / undergrowth clump: 7 crossed alpha planes at varied yaw, tilt
 * and scale (was 4 identical planes). Still alpha-tested foliage texture.
 */
export function createFernGeometry(radius: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  let vOff = 0;
  const planes = [
    { rotY: 0, tiltX: 0.1, sc: 1.0, yOff: 0 },
    { rotY: 0.9, tiltX: -0.16, sc: 0.92, yOff: 0.12 },
    { rotY: 1.8, tiltX: 0.14, sc: 0.96, yOff: -0.06 },
    { rotY: 2.7, tiltX: -0.08, sc: 0.88, yOff: 0.18 },
    { rotY: 0.45, tiltX: 0.55, sc: 0.8, yOff: 0.3 },
    { rotY: 2.2, tiltX: 0.62, sc: 0.76, yOff: 0.26 },
    { rotY: 1.3, tiltX: Math.PI * 0.44, sc: 0.84, yOff: 0.42 },
  ];
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  for (const p of planes) {
    m.makeRotationFromEuler(new THREE.Euler(p.tiltX, p.rotY, 0, 'YXZ'));
    const r = radius * p.sc;
    const corners: Array<[number, number]> = [
      [-r, -r * 0.7],
      [r, -r * 0.7],
      [r, r],
      [-r, r],
    ];
    const cornerUvs: Array<[number, number]> = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    for (let i = 0; i < 4; i++) {
      v.set(corners[i][0], corners[i][1], 0).applyMatrix4(m);
      positions.push(v.x, v.y + p.yOff, v.z);
      const nl = Math.hypot(v.x * 0.4, 1, v.z * 0.4) || 1;
      normals.push((v.x * 0.4) / nl, 1 / nl, (v.z * 0.4) / nl);
      uvs.push(cornerUvs[i][0], cornerUvs[i][1]);
      const shade = 0.55 + (cornerUvs[i][1] * 0.4);
      colors.push(shade, shade, shade);
    }
    indices.push(vOff, vOff + 1, vOff + 2, vOff, vOff + 2, vOff + 3);
    vOff += 4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  return geo;
}

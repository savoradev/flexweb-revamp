import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { PanelKind } from './loadGltfCar';

/**
 * Apex Muscle Demon detailed engine bay + interior (Hugo 2026-12-28:
 * "ajoute un moteur détailler 3D dans la demon car elle a pas de moteur
 * et fais un meilleur intérieur").
 *
 * The source model ships with no engine at all and no dash/seats/wheel
 * (only a dash-top shell), so both are built procedurally in car-local
 * metres (nose +Z, ground y=0, driver +X) from the measured shell:
 *  - hood z 0.85..2.20, centre underside y ~0.98 (rear) -> 0.87 (front):
 *    the supercharger top stays at y 0.935 max, radiator top y 0.82,
 *    so nothing pokes through the closed hood;
 *  - firewall z ~0.82, grille/radiator z ~1.95..2.05, front axle
 *    z 1.458, inner fenders x ~+/-0.72;
 *  - cockpit: steering (0.38, 0.86, 0.52), needle cluster and centre
 *    screen added by loadGltfCar stay exactly where they were
 *    (b12e7d7 decision: the Demon has no original speedometer).
 *
 * Everything is merged per material (one draw call per material per
 * assembly) and registered as deformable panels: engine parts use the
 * 'engine'/'radSupport' panels (engine-bay skinning, crush + repair
 * like the other cars' engines), interior parts use 'interior', door
 * cards ride the door pivots as 'doorL'/'doorR' so they open and
 * detach with the doors, and the hood liner is a 'hood' panel so it
 * lifts/detaches with the hood. No logo, no lettering anywhere.
 */

export interface MuscleDetailEntry {
  mesh: THREE.Mesh;
  panel: PanelKind;
  /** Where the caller parents the mesh (default deformable group). */
  parent?: 'deformable' | 'doorL' | 'doorR';
}

export interface MuscleDetailStats {
  engineMeshes: number;
  engineTris: number;
  interiorMeshes: number;
  interiorTris: number;
  totalMeshes: number;
  totalTris: number;
  /** Highest engine-bay point (must stay under the closed hood). */
  engineTopY: number;
}

export interface MuscleDetailResult {
  entries: MuscleDetailEntry[];
  steeringWheel: THREE.Group;
  stats: MuscleDetailStats;
}

// ---------------------------------------------------------------------------
// Procedural textures (leather grain, carbon weave, radiator fins, ...)
// ---------------------------------------------------------------------------

function canvasTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, s: number) => void,
  repeat = 1
): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  return tex;
}

function noiseDraw(base: string, fleck: string, count: number) {
  return (ctx: CanvasRenderingContext2D, s: number) => {
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = fleck;
    let seed = 1234567;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (let i = 0; i < count; i++) {
      ctx.globalAlpha = 0.12 + rnd() * 0.3;
      ctx.fillRect(rnd() * s, rnd() * s, 1 + rnd() * 2.2, 1 + rnd() * 1.4);
    }
    ctx.globalAlpha = 1;
  };
}

// ---------------------------------------------------------------------------
// Geometry builder: collects primitives per material, merges at the end
// ---------------------------------------------------------------------------

type V3 = [number, number, number];

class PartBuilder {
  private buckets = new Map<string, THREE.BufferGeometry[]>();

  constructor(private materials: Record<string, THREE.Material>) {}

  add(mat: string, geo: THREE.BufferGeometry, m?: THREE.Matrix4): void {
    if (m) geo.applyMatrix4(m);
    const flat = geo.index ? geo.toNonIndexed() : geo;
    if (flat !== geo) geo.dispose();
    const list = this.buckets.get(mat) ?? [];
    list.push(flat);
    this.buckets.set(mat, list);
  }

  private mat4(
    x: number, y: number, z: number,
    rx = 0, ry = 0, rz = 0,
    sx = 1, sy = 1, sz = 1
  ): THREE.Matrix4 {
    return new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
      new THREE.Vector3(sx, sy, sz)
    );
  }

  box(mat: string, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
    this.add(mat, new THREE.BoxGeometry(w, h, d), this.mat4(x, y, z, rx, ry, rz));
  }

  /** Scaled sphere: cushions, bolsters, knobs, reservoirs. */
  blob(mat: string, rx: number, ry: number, rz: number, x: number, y: number, z: number, erx = 0, ery = 0, erz = 0): void {
    this.add(mat, new THREE.SphereGeometry(1, 20, 14), this.mat4(x, y, z, erx, ery, erz, rx, ry, rz));
  }

  /** Capsule along Y by default (bolsters, grips, levers). */
  capsule(mat: string, r: number, len: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0): void {
    this.add(mat, new THREE.CapsuleGeometry(r, len, 4, 12), this.mat4(x, y, z, rx, ry, rz));
  }

  cyl(
    mat: string, rTop: number, rBot: number, len: number,
    x: number, y: number, z: number,
    axis: 'x' | 'y' | 'z' = 'y', seg = 18, open = false
  ): void {
    const rx = axis === 'z' ? Math.PI / 2 : 0;
    const rz = axis === 'x' ? Math.PI / 2 : 0;
    this.add(mat, new THREE.CylinderGeometry(rTop, rBot, len, seg, 1, open), this.mat4(x, y, z, rx, 0, rz));
  }

  torus(
    mat: string, r: number, tube: number,
    x: number, y: number, z: number,
    rx = 0, ry = 0, rz = 0, arc = Math.PI * 2, sx = 1, sy = 1
  ): void {
    this.add(mat, new THREE.TorusGeometry(r, tube, 10, 36, arc), this.mat4(x, y, z, rx, ry, rz, sx, sy, 1));
  }

  /** Tube along a smooth curve through points (hoses, headers, stitching). */
  tube(mat: string, pts: V3[], r: number, seg = 24, closed = false, radial = 8): void {
    const curve = new THREE.CatmullRomCurve3(
      pts.map((p) => new THREE.Vector3(p[0], p[1], p[2])),
      closed,
      'catmullrom',
      0.35
    );
    this.add(mat, new THREE.TubeGeometry(curve, seg, r, radial, closed));
  }

  /** Straight bar/cable between two points. */
  bar(mat: string, a: V3, b: V3, r: number, seg = 10): void {
    const va = new THREE.Vector3(...a);
    const vb = new THREE.Vector3(...b);
    const dir = vb.clone().sub(va);
    const len = dir.length();
    const mid = va.clone().add(vb).multiplyScalar(0.5);
    const quat = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      dir.normalize()
    );
    this.add(
      mat,
      new THREE.CylinderGeometry(r, r, len, seg),
      new THREE.Matrix4().compose(mid, quat, new THREE.Vector3(1, 1, 1))
    );
  }

  /**
   * Side profile (points are [z, y]) extruded across the width.
   * Sculpted dash/console/seat-back/engine shapes with a soft bevel.
   */
  profileSide(mat: string, pts: Array<[number, number]>, width: number, xCenter: number, bevel = 0.012): void {
    const shape = new THREE.Shape();
    pts.forEach(([z, y], i) => {
      if (i === 0) shape.moveTo(-z, y);
      else shape.lineTo(-z, y);
    });
    shape.closePath();
    const depth = Math.max(0.01, width - bevel * 2);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel * 0.9,
      bevelSegments: 2,
      steps: 1,
    });
    // rotateY(+90deg): extrusion +Z -> +X, shape X (= -carZ) -> carZ
    geo.rotateY(Math.PI / 2);
    geo.translate(xCenter - depth / 2, 0, 0);
    this.add(mat, geo);
  }

  /**
   * Top/plan profile (points are [x, z]) extruded vertically from y0.
   * Dash pad, seat cushion, console lid, headliner shapes.
   */
  profileTop(mat: string, pts: Array<[number, number]>, y0: number, height: number, bevel = 0.01): void {
    const shape = new THREE.Shape();
    pts.forEach(([x, z], i) => {
      if (i === 0) shape.moveTo(x, -z);
      else shape.lineTo(x, -z);
    });
    shape.closePath();
    const depth = Math.max(0.008, height - bevel * 2);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel * 0.9,
      bevelSegments: 2,
      steps: 1,
    });
    // rotateX(-90deg): extrusion +Z -> +Y, shape Y (= -carZ) -> carZ
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, y0 + bevel, 0);
    this.add(mat, geo);
  }

  /** Front profile (points are [x, y]) extruded along Z from z0. */
  profileFront(mat: string, pts: Array<[number, number]>, z0: number, depth: number, bevel = 0.008): void {
    const shape = new THREE.Shape();
    pts.forEach(([x, y], i) => {
      if (i === 0) shape.moveTo(x, y);
      else shape.lineTo(x, y);
    });
    shape.closePath();
    const d = Math.max(0.008, depth - bevel * 2);
    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: d,
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel * 0.9,
      bevelSegments: 2,
      steps: 1,
    });
    geo.translate(0, 0, z0 + bevel);
    this.add(mat, geo);
  }

  build(namePrefix: string, ownedGeometries: THREE.BufferGeometry[]): THREE.Mesh[] {
    const meshes: THREE.Mesh[] = [];
    for (const [mat, geos] of this.buckets) {
      const raw = geos.length === 1 ? geos[0] : mergeGeometries(geos);
      if (!raw) continue;
      if (geos.length > 1) geos.forEach((g) => g.dispose());
      // Re-index: merged primitives are non-indexed (3 verts/tri);
      // welding identical verts cuts GPU skinning vertex cost ~2x.
      const merged = mergeVertices(raw, 1e-4);
      raw.dispose();
      merged.computeBoundingSphere();
      ownedGeometries.push(merged);
      const mesh = new THREE.Mesh(merged, this.materials[mat]);
      mesh.name = `${namePrefix}_${mat}`;
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      meshes.push(mesh);
    }
    this.buckets.clear();
    return meshes;
  }
}

function triCount(meshes: THREE.Mesh[]): number {
  let tris = 0;
  for (const m of meshes) {
    const pos = m.geometry.getAttribute('position');
    tris += (m.geometry.index ? m.geometry.index.count : pos.count) / 3;
  }
  return Math.round(tris);
}

// ---------------------------------------------------------------------------
// Materials
// ---------------------------------------------------------------------------

function buildMaterials(
  ownedMaterials: THREE.Material[],
  ownedTextures: THREE.Texture[]
): Record<string, THREE.Material> {
  const leatherBump = canvasTexture(128, noiseDraw('#808080', '#a8a8a8', 2600), 5);
  const alcantaraBump = canvasTexture(128, noiseDraw('#7a7a7a', '#9a9a9a', 5200), 7);
  const carbonMap = canvasTexture(64, (ctx, s) => {
    const cell = s / 8;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const horiz = (x + y) % 2 === 0;
        const grad = horiz
          ? ctx.createLinearGradient(x * cell, y * cell, x * cell, (y + 1) * cell)
          : ctx.createLinearGradient(x * cell, y * cell, (x + 1) * cell, y * cell);
        grad.addColorStop(0, '#101216');
        grad.addColorStop(0.5, '#3d434e');
        grad.addColorStop(1, '#0b0d10');
        ctx.fillStyle = grad;
        ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
  }, 20);
  if (carbonMap) carbonMap.colorSpace = THREE.SRGBColorSpace;
  const finMap = canvasTexture(128, (ctx, s) => {
    ctx.fillStyle = '#2c3036';
    ctx.fillRect(0, 0, s, s);
    for (let x = 0; x < s; x += 4) {
      ctx.fillStyle = x % 8 === 0 ? '#565e68' : '#171a1e';
      ctx.fillRect(x, 0, 2, s);
    }
    for (let y = 0; y < s; y += 16) {
      ctx.fillStyle = '#454c55';
      ctx.fillRect(0, y, s, 3);
    }
  }, 3);
  if (finMap) finMap.colorSpace = THREE.SRGBColorSpace;
  const pleatMap = canvasTexture(128, (ctx, s) => {
    for (let x = 0; x < s; x += 8) {
      const grad = ctx.createLinearGradient(x, 0, x + 8, 0);
      grad.addColorStop(0, '#5e1a12');
      grad.addColorStop(0.5, '#c2482e');
      grad.addColorStop(1, '#4c130c');
      ctx.fillStyle = grad;
      ctx.fillRect(x, 0, 8, s);
    }
  }, 4);
  if (pleatMap) pleatMap.colorSpace = THREE.SRGBColorSpace;
  const speakerMap = canvasTexture(128, (ctx, s) => {
    ctx.fillStyle = '#17191d';
    ctx.fillRect(0, 0, s, s);
    ctx.fillStyle = '#050607';
    for (let y = 6; y < s; y += 11) {
      for (let x = 6 + ((y / 11) % 2) * 5; x < s; x += 11) {
        ctx.beginPath();
        ctx.arc(x, y, 3.1, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, 2);
  if (speakerMap) speakerMap.colorSpace = THREE.SRGBColorSpace;
  for (const t of [leatherBump, alcantaraBump, carbonMap, finMap, pleatMap, speakerMap]) {
    if (t) ownedTextures.push(t);
  }

  const std = (params: THREE.MeshStandardMaterialParameters) => {
    const m = new THREE.MeshStandardMaterial(params);
    ownedMaterials.push(m);
    return m;
  };
  const phys = (params: THREE.MeshPhysicalMaterialParameters) => {
    const m = new THREE.MeshPhysicalMaterial(params);
    ownedMaterials.push(m);
    return m;
  };

  return {
    // Engine bay
    bayDark: std({ color: '#343b44', roughness: 0.82, metalness: 0.25, envMapIntensity: 0.7 }),
    blockIron: std({ color: '#565f6a', roughness: 0.58, metalness: 0.72, envMapIntensity: 1.0 }),
    castAlu: std({ color: '#9aa3ad', roughness: 0.42, metalness: 0.88, envMapIntensity: 1.0 }),
    machinedAlu: std({ color: '#c9d1da', roughness: 0.24, metalness: 0.94, envMapIntensity: 1.2 }),
    blowerBlack: std({ color: '#424954', roughness: 0.38, metalness: 0.65, envMapIntensity: 1.1 }),
    coverOrange: phys({ color: '#c85518', roughness: 0.34, metalness: 0.25, clearcoat: 0.7, clearcoatRoughness: 0.25, envMapIntensity: 1.0 }),
    headerSteel: std({ color: '#6d6a72', roughness: 0.36, metalness: 0.92, envMapIntensity: 1.1 }),
    rubber: std({ color: '#101114', roughness: 0.94, metalness: 0.0, envMapIntensity: 0.3 }),
    hoseBlack: std({ color: '#17181c', roughness: 0.78, metalness: 0.05, envMapIntensity: 0.4 }),
    plasticBlack: std({ color: '#262a30', roughness: 0.66, metalness: 0.08, envMapIntensity: 0.55 }),
    radCore: std({ color: '#ffffff', map: finMap ?? undefined, roughness: 0.55, metalness: 0.7, envMapIntensity: 0.8 }),
    filterRed: std({ color: '#ffffff', map: pleatMap ?? undefined, roughness: 0.85, metalness: 0.0, envMapIntensity: 0.4 }),
    tankTranslucent: phys({ color: '#d8dde2', roughness: 0.32, metalness: 0.0, transparent: true, opacity: 0.72, envMapIntensity: 0.9 }),
    coolantOrange: std({ color: '#c85a10', roughness: 0.25, metalness: 0.0, emissive: '#5a2404', emissiveIntensity: 0.55 }),
    washerBlue: std({ color: '#1d5f9e', roughness: 0.25, metalness: 0.0, emissive: '#0a2c4e', emissiveIntensity: 0.6 }),
    accentRed: std({ color: '#b01e24', roughness: 0.42, metalness: 0.2, envMapIntensity: 0.8 }),
    capYellow: std({ color: '#e3b81c', roughness: 0.5, metalness: 0.05, envMapIntensity: 0.6 }),
    copper: std({ color: '#a96a3f', roughness: 0.34, metalness: 0.95, envMapIntensity: 1.1 }),
    heatShield: std({ color: '#b6bcc2', roughness: 0.5, metalness: 0.85, envMapIntensity: 0.9 }),
    // Interior
    leather: std({ color: '#2a2d32', roughness: 0.72, metalness: 0.02, bumpMap: leatherBump ?? undefined, bumpScale: 0.6, envMapIntensity: 0.55 }),
    leatherSeat: std({ color: '#26292f', roughness: 0.68, metalness: 0.02, bumpMap: leatherBump ?? undefined, bumpScale: 0.6, envMapIntensity: 0.6 }),
    alcantara: std({ color: '#34373e', roughness: 0.96, metalness: 0.0, bumpMap: alcantaraBump ?? undefined, bumpScale: 0.8, envMapIntensity: 0.35 }),
    carbon: phys({ color: '#ffffff', map: carbonMap ?? undefined, roughness: 0.32, metalness: 0.35, clearcoat: 0.9, clearcoatRoughness: 0.12, envMapIntensity: 1.15 }),
    trimAlu: std({ color: '#b9c1ca', roughness: 0.3, metalness: 0.92, envMapIntensity: 1.1 }),
    trimDark: std({ color: '#191b1f', roughness: 0.6, metalness: 0.15, envMapIntensity: 0.55 }),
    stitchRed: std({ color: '#c22730', roughness: 0.62, metalness: 0.0, envMapIntensity: 0.5 }),
    carpet: std({ color: '#141518', roughness: 0.98, metalness: 0.0, bumpMap: alcantaraBump ?? undefined, bumpScale: 1.2, envMapIntensity: 0.22 }),
    speaker: std({ color: '#ffffff', map: speakerMap ?? undefined, roughness: 0.8, metalness: 0.1, envMapIntensity: 0.4 }),
    mirrorGlass: std({ color: '#cfdde8', roughness: 0.06, metalness: 1.0, envMapIntensity: 1.6 }),
    beltWebbing: std({ color: '#26282d', roughness: 0.92, metalness: 0.0, envMapIntensity: 0.3 }),
    // Trunk-only, deliberately readable in the shadowed tub (Mac
    // playtest 2026-12-28: spare/jack were black-on-black on the flat
    // carpet floor and read as an empty flat bottom). Lighter albedo
    // plus a small emissive lift = the trunk lamp's bounce, kept well
    // under the 1.35 bloom threshold. Dedicated materials so the
    // cabin carpet/rubber stay as dark as before.
    trunkCarpet: std({ color: '#59616b', roughness: 0.96, metalness: 0.0, bumpMap: alcantaraBump ?? undefined, bumpScale: 1.0, envMapIntensity: 0.45, emissive: '#2e343c', emissiveIntensity: 0.55 }),
    // Iter5: the iter4 spare DID draw (the red jack bars from the same
    // builder were visible) but read as flat floor: dark tyre ring +
    // near-black spokes over a fully metallic rim disc that takes no
    // diffuse light in the shadowed tub. Tyre albedo/emissive up, and
    // a dedicated rim material with low metalness so hemisphere/trunk
    // light actually shades it, bright against the dark recess.
    // DoubleSide rules out any backface-culling surprise on the
    // merged torus/cylinder shells (few hundred tris, trunk only).
    spareTire: std({ color: '#4d545e', roughness: 0.9, metalness: 0.0, envMapIntensity: 0.55, emissive: '#2c3138', emissiveIntensity: 0.85, side: THREE.DoubleSide }),
    spareRim: std({ color: '#dde3ea', roughness: 0.38, metalness: 0.45, envMapIntensity: 0.9, emissive: '#454c55', emissiveIntensity: 0.55, side: THREE.DoubleSide }),
    trunkLamp: std({ color: '#fff2d8', roughness: 0.4, metalness: 0.0, emissive: '#ffdfae', emissiveIntensity: 0.9 }),
  };
}

// ---------------------------------------------------------------------------
// Engine bay: supercharged V8, radiator + fans, ancillaries
// ---------------------------------------------------------------------------

function buildEngineBay(
  mats: Record<string, THREE.Material>,
  ownedGeometries: THREE.BufferGeometry[]
): { entries: MuscleDetailEntry[]; topY: number } {
  const b = new PartBuilder(mats);
  const rad = new PartBuilder(mats);

  // --- Bay structure: floor, inner fenders, wheel tubs, firewall ---
  b.box('bayDark', 1.48, 0.04, 1.24, 0, 0.3, 1.44); // bay floor
  for (const s of [1, -1] as const) {
    // inner fender wall + top rail the hood closes onto
    b.box('bayDark', 0.05, 0.52, 1.18, s * 0.715, 0.58, 1.44);
    b.box('bayDark', 0.14, 0.035, 1.18, s * 0.68, 0.855, 1.44);
    // wheel tub over the front tyre (inner face x 0.673)
    const tub = new THREE.CylinderGeometry(0.44, 0.44, 0.15, 20, 1, true, 0, Math.PI);
    tub.rotateZ(Math.PI / 2); // axis -> X, half-shell crowns +Y
    b.add('bayDark', tub, new THREE.Matrix4().makeTranslation(s * 0.6, 0.38, 1.458));
    // strut tower + cap + bolts
    b.cyl('bayDark', 0.115, 0.135, 0.3, s * 0.56, 0.68, 1.458, 'y', 16);
    b.cyl('plasticBlack', 0.1, 0.1, 0.025, s * 0.56, 0.845, 1.458, 'y', 16);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.5;
      b.cyl('machinedAlu', 0.011, 0.011, 0.02, s * 0.56 + Math.cos(a) * 0.075, 0.862, 1.458 + Math.sin(a) * 0.075, 'y', 6);
    }
    // subframe rail + engine mount
    b.box('blockIron', 0.09, 0.1, 1.05, s * 0.34, 0.27, 1.42);
    b.box('castAlu', 0.16, 0.05, 0.14, s * 0.3, 0.36, 1.36);
    b.cyl('rubber', 0.045, 0.05, 0.07, s * 0.3, 0.415, 1.36, 'y', 12);
  }
  b.box('blockIron', 0.78, 0.09, 0.12, 0, 0.27, 1.78); // front crossmember
  // firewall + heat shield + cowl seal
  b.box('bayDark', 1.48, 0.66, 0.045, 0, 0.62, 0.825);
  b.box('heatShield', 0.72, 0.44, 0.015, 0, 0.58, 0.855);
  b.box('rubber', 1.44, 0.03, 0.06, 0, 0.94, 0.86);
  // hood hinges + gas strut stubs on the inner fenders
  for (const s of [1, -1] as const) {
    b.box('blockIron', 0.05, 0.1, 0.16, s * 0.62, 0.9, 0.92);
    b.bar('machinedAlu', [s * 0.66, 0.82, 1.06], [s * 0.64, 0.9, 0.94], 0.011);
  }

  // --- V8 block, oil pan, front dress ---
  b.profileSide('blockIron', [
    [1.08, 0.36], [1.66, 0.36], [1.7, 0.5], [1.68, 0.72], [1.1, 0.72], [1.06, 0.5],
  ], 0.5, 0, 0.02);
  b.profileSide('plasticBlack', [
    [1.14, 0.24], [1.58, 0.24], [1.64, 0.34], [1.62, 0.4], [1.12, 0.4], [1.1, 0.32],
  ], 0.42, 0, 0.015); // oil pan
  b.box('castAlu', 0.46, 0.4, 0.05, 0, 0.54, 1.7); // front cover
  b.cyl('blockIron', 0.105, 0.105, 0.045, 0, 0.42, 1.745, 'z', 24); // crank pulley
  b.cyl('machinedAlu', 0.035, 0.035, 0.06, 0, 0.42, 1.75, 'z', 12);
  // accessories: alternator (driver), A/C + steering pump (passenger)
  b.cyl('castAlu', 0.075, 0.075, 0.13, 0.3, 0.66, 1.66, 'z', 16);
  b.cyl('blockIron', 0.045, 0.045, 0.03, 0.3, 0.66, 1.735, 'z', 16);
  b.cyl('castAlu', 0.07, 0.07, 0.16, -0.31, 0.48, 1.64, 'z', 16);
  b.cyl('blockIron', 0.055, 0.055, 0.03, -0.31, 0.48, 1.735, 'z', 16);
  b.cyl('plasticBlack', 0.055, 0.06, 0.1, -0.3, 0.68, 1.66, 'z', 14);
  b.cyl('blockIron', 0.04, 0.04, 0.03, -0.3, 0.68, 1.73, 'z', 14);
  b.cyl('machinedAlu', 0.05, 0.05, 0.035, 0.12, 0.72, 1.735, 'z', 16); // idler
  // serpentine belt loop
  b.tube('rubber', [
    [0.3, 0.66, 1.745], [0.12, 0.72, 1.745], [-0.3, 0.68, 1.745],
    [-0.31, 0.48, 1.745], [-0.1, 0.36, 1.745], [0.1, 0.36, 1.745],
  ], 0.016, 48, true, 6);

  // --- Heads + orange valve covers + coil packs + fuel rails ---
  for (const s of [1, -1] as const) {
    b.box('castAlu', 0.2, 0.16, 0.6, s * 0.27, 0.68, 1.38, 0, 0, -s * 0.38);
    b.box('coverOrange', 0.17, 0.075, 0.58, s * 0.3, 0.775, 1.38, 0, 0, -s * 0.38);
    // cover ribs + bolts
    for (let i = 0; i < 5; i++) {
      const z = 1.16 + i * 0.11;
      b.box('coverOrange', 0.185, 0.02, 0.028, s * 0.315, 0.8, z, 0, 0, -s * 0.38);
    }
    for (let i = 0; i < 4; i++) {
      const z = 1.18 + i * 0.135;
      // coil pack on the cover + plug lead down to the head
      b.box('plasticBlack', 0.07, 0.045, 0.09, s * 0.335, 0.815, z, 0, 0, -s * 0.38);
      b.tube('accentRed', [
        [s * 0.36, 0.8, z], [s * 0.4, 0.72, z], [s * 0.385, 0.64, z],
      ], 0.008, 10, false, 6);
      // injector + fuel rail segment
      b.cyl('blockIron', 0.014, 0.014, 0.05, s * 0.21, 0.76, z, 'y', 8);
    }
    b.tube('machinedAlu', [[s * 0.21, 0.8, 1.12], [s * 0.21, 0.8, 1.64]], 0.016, 8);
    // exhaust headers: 4 primaries into a collector + downpipe
    for (let i = 0; i < 4; i++) {
      const z = 1.17 + i * 0.14;
      b.tube('headerSteel', [
        [s * 0.37, 0.63, z],
        [s * 0.46, 0.56, z + (1.38 - z) * 0.25],
        [s * 0.45, 0.42, z + (1.36 - z) * 0.6],
        [s * 0.41, 0.32, 1.36],
      ], 0.027, 20, false, 9);
    }
    b.cyl('headerSteel', 0.05, 0.042, 0.16, s * 0.41, 0.29, 1.3, 'z', 12);
    b.tube('headerSteel', [
      [s * 0.41, 0.28, 1.24], [s * 0.4, 0.24, 0.95], [s * 0.38, 0.22, 0.6],
    ], 0.04, 16, false, 10);
  }
  // oil filler cap + dipstick
  b.cyl('plasticBlack', 0.032, 0.032, 0.03, 0.3, 0.845, 1.6, 'y', 14);
  b.tube('machinedAlu', [[-0.36, 0.55, 1.62], [-0.38, 0.72, 1.64], [-0.37, 0.82, 1.63]], 0.008, 12, false, 6);
  b.torus('capYellow', 0.02, 0.007, -0.37, 0.845, 1.63, 0, 0, 0.3);

  // --- Supercharger + throttle + intake to conical filter ---
  b.profileSide('blowerBlack', [
    [1.1, 0.76], [1.62, 0.76], [1.66, 0.84], [1.6, 0.915], [1.14, 0.915], [1.08, 0.84],
  ], 0.34, 0, 0.02);
  b.box('castAlu', 0.3, 0.016, 0.46, 0, 0.922, 1.37); // machined lid plate
  for (let i = 0; i < 5; i++) {
    b.box('blowerBlack', 0.028, 0.014, 0.44, -0.12 + i * 0.06, 0.934, 1.37); // lid ribs, top 0.941
  }
  b.box('coverOrange', 0.05, 0.01, 0.4, 0, 0.943, 1.37); // accent stripe, top 0.948
  b.box('castAlu', 0.2, 0.05, 0.3, 0, 0.745, 1.38); // blower base / intercooler brick
  // snout + drive pulley + throttle body
  b.cyl('blowerBlack', 0.055, 0.085, 0.16, 0, 0.845, 1.68, 'z', 16);
  b.cyl('blockIron', 0.06, 0.06, 0.035, 0, 0.845, 1.775, 'z', 18);
  b.tube('rubber', [[0, 0.845, 1.78], [0.1, 0.76, 1.76], [0.12, 0.72, 1.75]], 0.014, 10, false, 6);
  b.cyl('machinedAlu', 0.062, 0.062, 0.07, 0.16, 0.845, 1.62, 'x', 18); // throttle body
  b.box('plasticBlack', 0.05, 0.07, 0.07, 0.16, 0.775, 1.62); // throttle motor
  // intake tube to the filter on the driver side
  b.tube('hoseBlack', [
    [0.2, 0.845, 1.62], [0.38, 0.83, 1.66], [0.5, 0.78, 1.74], [0.55, 0.74, 1.82],
  ], 0.052, 24, false, 12);
  // conical pleated filter + heat shield + clamp
  const filter = new THREE.CylinderGeometry(0.055, 0.085, 0.17, 20, 1, false);
  b.add('filterRed', filter, new THREE.Matrix4().compose(
    new THREE.Vector3(0.565, 0.725, 1.9),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2.35, 0, -0.25)),
    new THREE.Vector3(1, 1, 1)
  ));
  b.cyl('machinedAlu', 0.057, 0.057, 0.025, 0.55, 0.745, 1.835, 'z', 16);
  b.box('plasticBlack', 0.02, 0.3, 0.34, 0.47, 0.66, 1.9, 0, 0.15, 0); // heat shield

  // --- Radiator, fans, heat exchanger (radSupport panel) ---
  rad.box('radCore', 1.14, 0.46, 0.055, 0, 0.56, 1.985);
  for (const s of [1, -1] as const) {
    rad.box('plasticBlack', 0.07, 0.5, 0.08, s * 0.605, 0.56, 1.985); // end tanks
    rad.cyl('plasticBlack', 0.028, 0.028, 0.05, s * 0.5, 0.82, 1.985, 'y', 10); // mounts
  }
  rad.box('plasticBlack', 1.3, 0.045, 0.09, 0, 0.815, 1.985); // top support bar
  rad.box('castAlu', 1.14, 0.035, 0.07, 0, 0.8, 1.985); // alu top tank
  rad.box('plasticBlack', 1.3, 0.04, 0.09, 0, 0.315, 1.985);
  rad.cyl('plasticBlack', 0.032, 0.032, 0.035, -0.52, 0.845, 1.985, 'y', 12); // rad cap
  // fan shroud frame + twin fans behind the core
  rad.box('plasticBlack', 1.22, 0.05, 0.03, 0, 0.775, 1.93);
  rad.box('plasticBlack', 1.22, 0.05, 0.03, 0, 0.345, 1.93);
  rad.box('plasticBlack', 0.06, 0.48, 0.03, 0, 0.56, 1.93);
  for (const s of [1, -1] as const) {
    const cx = s * 0.31;
    rad.torus('castAlu', 0.195, 0.016, cx, 0.56, 1.925);
    rad.cyl('plasticBlack', 0.055, 0.055, 0.06, cx, 0.56, 1.92, 'z', 14);
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2;
      rad.box('plasticBlack', 0.075, 0.15, 0.012,
        cx + Math.cos(a) * 0.115, 0.56 + Math.sin(a) * 0.115, 1.925,
        0.5, 0, a + Math.PI / 2);
    }
  }
  // low heat exchanger + brackets
  rad.box('radCore', 0.92, 0.2, 0.045, 0, 0.3, 2.06);
  rad.box('blockIron', 1.0, 0.035, 0.06, 0, 0.415, 2.06);

  // --- Hoses ---
  b.tube('hoseBlack', [
    [-0.45, 0.78, 1.95], [-0.38, 0.8, 1.82], [-0.2, 0.78, 1.7], [-0.12, 0.76, 1.66],
  ], 0.033, 20, false, 10); // upper radiator hose
  b.tube('hoseBlack', [
    [0.48, 0.38, 1.95], [0.42, 0.4, 1.8], [0.28, 0.46, 1.7],
  ], 0.033, 16, false, 10); // lower radiator hose
  b.tube('hoseBlack', [
    [0.18, 0.72, 1.14], [0.24, 0.74, 0.98], [0.26, 0.76, 0.86],
  ], 0.018, 14, false, 8); // heater hose in
  b.tube('hoseBlack', [
    [0.1, 0.7, 1.12], [0.14, 0.72, 0.96], [0.16, 0.74, 0.86],
  ], 0.018, 14, false, 8); // heater hose out
  b.tube('hoseBlack', [
    [-0.3, 0.42, 2.04], [-0.34, 0.5, 1.9], [-0.3, 0.62, 1.72], [-0.18, 0.7, 1.6],
  ], 0.02, 18, false, 8); // intercooler circuit
  b.tube('hoseBlack', [
    [0.3, 0.42, 2.04], [0.36, 0.52, 1.88], [0.3, 0.66, 1.7],
  ], 0.02, 16, false, 8);
  // hose clamps
  for (const [x, y, z] of [[-0.45, 0.78, 1.93], [-0.13, 0.76, 1.67], [0.47, 0.38, 1.93]] as const) {
    b.torus('machinedAlu', 0.036, 0.006, x, y, z, 0.4, 0, 0);
  }

  // --- Reservoirs, battery, fuse box, brake booster ---
  // coolant expansion tank (passenger front corner)
  b.blob('tankTranslucent', 0.085, 0.075, 0.11, -0.57, 0.74, 1.82);
  b.blob('coolantOrange', 0.075, 0.045, 0.1, -0.57, 0.71, 1.82);
  b.cyl('plasticBlack', 0.03, 0.03, 0.03, -0.57, 0.825, 1.82, 'y', 12);
  b.tube('hoseBlack', [[-0.54, 0.68, 1.88], [-0.5, 0.66, 1.96]], 0.011, 8, false, 6);
  // washer bottle (driver front corner, behind the filter shield)
  b.blob('tankTranslucent', 0.07, 0.09, 0.09, 0.6, 0.56, 2.0);
  b.blob('washerBlue', 0.06, 0.06, 0.08, 0.6, 0.52, 2.0);
  b.cyl('plasticBlack', 0.026, 0.026, 0.028, 0.6, 0.665, 2.0, 'y', 12);
  // battery (passenger rear corner) + terminals + cables
  b.box('plasticBlack', 0.24, 0.19, 0.17, -0.56, 0.53, 1.02);
  b.box('plasticBlack', 0.25, 0.03, 0.18, -0.56, 0.64, 1.02);
  b.cyl('machinedAlu', 0.016, 0.016, 0.03, -0.64, 0.67, 0.97, 'y', 10);
  b.cyl('machinedAlu', 0.016, 0.016, 0.03, -0.48, 0.67, 0.97, 'y', 10);
  b.box('accentRed', 0.06, 0.035, 0.06, -0.48, 0.675, 0.97);
  b.tube('accentRed', [[-0.48, 0.66, 0.99], [-0.4, 0.6, 1.1], [-0.3, 0.52, 1.3]], 0.013, 14, false, 7);
  b.tube('hoseBlack', [[-0.64, 0.66, 0.99], [-0.66, 0.58, 0.9], [-0.6, 0.52, 0.86]], 0.013, 12, false, 7);
  // fuse/relay box (driver rear corner)
  b.box('plasticBlack', 0.2, 0.09, 0.26, 0.57, 0.68, 1.04);
  b.box('plasticBlack', 0.21, 0.025, 0.27, 0.57, 0.735, 1.04);
  // brake booster + master cylinder + fluid reservoir (driver firewall)
  b.cyl('plasticBlack', 0.105, 0.105, 0.09, 0.42, 0.76, 0.9, 'z', 20);
  b.cyl('castAlu', 0.032, 0.032, 0.14, 0.42, 0.78, 1.0, 'z', 12);
  b.blob('tankTranslucent', 0.045, 0.04, 0.07, 0.42, 0.845, 1.0);
  b.cyl('capYellow', 0.024, 0.024, 0.022, 0.42, 0.89, 1.0, 'y', 12);
  b.tube('copper', [[0.42, 0.76, 1.05], [0.5, 0.68, 1.12], [0.58, 0.6, 1.3]], 0.006, 12, false, 6);
  b.tube('copper', [[0.4, 0.74, 1.05], [0.34, 0.64, 1.2], [0.3, 0.55, 1.45]], 0.006, 12, false, 6);
  // ABS pump block (passenger firewall)
  b.box('castAlu', 0.13, 0.11, 0.1, -0.44, 0.66, 0.92);
  b.cyl('plasticBlack', 0.035, 0.035, 0.09, -0.44, 0.76, 0.92, 'y', 12);
  for (let i = 0; i < 4; i++) {
    b.tube('copper', [
      [-0.48 + i * 0.028, 0.7, 0.96], [-0.5 + i * 0.03, 0.6, 1.05], [-0.52 + i * 0.03, 0.5, 1.2],
    ], 0.005, 10, false, 5);
  }
  // wiring loom along the firewall + engine harness + ground strap
  b.tube('hoseBlack', [
    [-0.62, 0.88, 0.88], [-0.2, 0.9, 0.87], [0.25, 0.9, 0.87], [0.6, 0.86, 0.9],
  ], 0.02, 24, false, 8);
  b.tube('hoseBlack', [
    [0, 0.82, 1.08], [0.12, 0.84, 0.98], [0.3, 0.86, 0.9],
  ], 0.018, 12, false, 8);
  b.bar('copper', [-0.3, 0.5, 1.15], [-0.62, 0.62, 0.92], 0.008, 6);

  const engineMeshes = b.build('mus_engine', ownedGeometries);
  const radMeshes = rad.build('mus_radsupport', ownedGeometries);
  const entries: MuscleDetailEntry[] = [
    ...engineMeshes.map((mesh) => ({ mesh, panel: 'engine' as PanelKind })),
    ...radMeshes.map((mesh) => ({ mesh, panel: 'radSupport' as PanelKind })),
  ];
  let topY = 0;
  for (const e of entries) {
    e.mesh.geometry.computeBoundingBox();
    topY = Math.max(topY, e.mesh.geometry.boundingBox?.max.y ?? 0);
  }
  return { entries, topY };
}

// ---------------------------------------------------------------------------
// Interior: sculpted dash, console, bucket seats, door cards, headliner
// ---------------------------------------------------------------------------

function buildSeat(b: PartBuilder, sx: number): void {
  for (const s of [1, -1] as const) {
    b.box('trimAlu', 0.045, 0.035, 0.42, sx + s * 0.17, 0.27, -0.16); // rails
  }
  b.box('trimDark', 0.44, 0.07, 0.4, sx, 0.325, -0.16); // seat base
  // cushion + alcantara insert + bolsters
  b.profileTop('leatherSeat', [
    [sx - 0.24, 0.1], [sx + 0.24, 0.1], [sx + 0.27, -0.05], [sx + 0.26, -0.36],
    [sx + 0.18, -0.44], [sx - 0.18, -0.44], [sx - 0.26, -0.36], [sx - 0.27, -0.05],
  ], 0.36, 0.13, 0.03);
  b.profileTop('alcantara', [
    [sx - 0.15, 0.06], [sx + 0.15, 0.06], [sx + 0.16, -0.34], [sx - 0.16, -0.34],
  ], 0.485, 0.025, 0.01);
  for (const s of [1, -1] as const) {
    b.capsule('leatherSeat', 0.068, 0.32, sx + s * 0.235, 0.475, -0.15, Math.PI / 2, 0, 0);
    b.tube('stitchRed', [
      [sx + s * 0.175, 0.515, 0.05], [sx + s * 0.185, 0.52, -0.15], [sx + s * 0.175, 0.515, -0.35],
    ], 0.0035, 12, false, 5);
  }
  // backrest shell + insert + bolsters + headrest
  b.profileSide('leatherSeat', [
    [-0.32, 0.44], [-0.5, 0.92], [-0.56, 1.16], [-0.68, 1.18], [-0.66, 0.88], [-0.52, 0.42],
  ], 0.5, sx, 0.035);
  b.profileSide('alcantara', [
    [-0.36, 0.52], [-0.52, 0.94], [-0.57, 1.1], [-0.63, 1.1], [-0.58, 0.9], [-0.46, 0.5],
  ], 0.3, sx, 0.02);
  for (const s of [1, -1] as const) {
    b.capsule('leatherSeat', 0.062, 0.46, sx + s * 0.225, 0.82, -0.5, -0.24, 0, s * 0.06);
    b.tube('stitchRed', [
      [sx + s * 0.16, 0.56, -0.4], [sx + s * 0.16, 0.85, -0.53], [sx + s * 0.16, 1.08, -0.59],
    ], 0.0035, 12, false, 5);
    // harness slot
    b.box('trimDark', 0.075, 0.028, 0.03, sx + s * 0.09, 1.09, -0.575, -0.24, 0, 0);
  }
  // horizontal insert seams
  for (let i = 0; i < 3; i++) {
    const y = 0.66 + i * 0.16;
    const z = -0.435 - i * 0.055;
    b.tube('stitchRed', [[sx - 0.14, y, z], [sx, y + 0.008, z - 0.012], [sx + 0.14, y, z]], 0.003, 10, false, 5);
  }
  b.profileSide('carbon', [
    [-0.56, 0.52], [-0.68, 0.92], [-0.71, 1.12], [-0.76, 1.12], [-0.72, 0.88], [-0.62, 0.5],
  ], 0.42, sx, 0.02); // carbon seat-back shell
  b.blob('leatherSeat', 0.145, 0.085, 0.065, sx, 1.225, -0.63, -0.24, 0, 0); // headrest
  b.box('trimDark', 0.05, 0.025, 0.12, sx + (sx > 0 ? 0.28 : -0.28), 0.42, -0.3); // recline lever
  // seatbelt: shoulder strap to buckle with red release
  const outer = sx > 0 ? 1 : -1;
  b.bar('beltWebbing', [sx + outer * 0.3, 1.12, -0.58], [sx - outer * 0.24, 0.52, -0.28], 0.02, 8);
  b.box('trimDark', 0.045, 0.09, 0.03, sx - outer * 0.25, 0.5, -0.27, -0.3, 0, 0);
  b.box('accentRed', 0.03, 0.035, 0.012, sx - outer * 0.25, 0.53, -0.255, -0.3, 0, 0);
}

function buildInterior(
  mats: Record<string, THREE.Material>,
  ownedGeometries: THREE.BufferGeometry[],
  doorPivotL: THREE.Vector3,
  doorPivotR: THREE.Vector3
): { entries: MuscleDetailEntry[]; steeringWheel: THREE.Group; wheelMeshes: THREE.Mesh[] } {
  const b = new PartBuilder(mats);

  // --- Floor, carpet, mats, sills ---
  b.box('carpet', 1.56, 0.035, 2.15, 0, 0.235, -0.25);
  for (const s of [1, -1] as const) {
    b.profileTop('carpet', [
      [s * 0.14, 0.62], [s * 0.68, 0.62], [s * 0.7, 0.1], [s * 0.16, 0.08],
    ], 0.252, 0.014, 0.006);
    b.tube('stitchRed', [
      [s * 0.16, 0.27, 0.6], [s * 0.66, 0.27, 0.6], [s * 0.68, 0.27, 0.12],
    ], 0.004, 12, false, 5);
    b.box('trimAlu', 0.07, 0.014, 0.95, s * 0.76, 0.27, -0.02); // sill plate
  }

  // --- Sculpted dashboard ---
  b.profileSide('leather', [
    [1.04, 0.9], [0.73, 0.93], [0.66, 0.8], [0.68, 0.62], [0.8, 0.47], [1.04, 0.47],
  ], 1.52, 0, 0.03);
  b.profileTop('leather', [
    [-0.72, 0.94], [0.72, 0.94], [0.78, 0.8], [0.76, 0.68], [0.6, 0.64],
    [-0.6, 0.64], [-0.76, 0.68], [-0.78, 0.8],
  ], 0.9, 0.085, 0.025); // upper pad, top y ~0.99, rear edge z 0.64
  b.tube('stitchRed', [
    [-0.7, 0.975, 0.69], [-0.35, 0.99, 0.66], [0, 0.99, 0.65], [0.35, 0.99, 0.66], [0.7, 0.975, 0.69],
  ], 0.004, 24, false, 5);
  // passenger airbag seam on the pad
  b.tube('stitchRed', [
    [-0.58, 0.992, 0.88], [-0.58, 0.992, 0.72], [-0.2, 0.992, 0.72], [-0.2, 0.992, 0.88],
  ], 0.003, 16, false, 5);
  // carbon trim strip + alu pinstripe across the face
  b.box('carbon', 1.46, 0.055, 0.018, 0, 0.825, 0.652, 0.1, 0, 0);
  b.box('trimAlu', 1.46, 0.008, 0.02, 0, 0.79, 0.658, 0.1, 0, 0);
  // vents: frame + slats + adjuster
  for (const vx of [0.64, 0.2, -0.2, -0.64]) {
    b.box('trimDark', 0.17, 0.06, 0.025, vx, 0.895, 0.658, 0.1, 0, 0);
    b.box('trimAlu', 0.18, 0.008, 0.028, vx, 0.928, 0.656, 0.1, 0, 0);
    for (let i = 0; i < 3; i++) {
      b.box('trimDark', 0.15, 0.008, 0.012, vx, 0.88 + i * 0.016, 0.646, 0.45, 0, 0);
    }
    b.box('trimAlu', 0.018, 0.03, 0.014, vx, 0.895, 0.64, 0.1, 0, 0);
  }
  // glovebox (passenger) + knee bolsters
  b.box('leather', 0.52, 0.24, 0.03, -0.42, 0.62, 0.67, 0.12, 0, 0);
  b.box('trimAlu', 0.14, 0.018, 0.02, -0.42, 0.72, 0.652, 0.12, 0, 0);
  b.blob('leather', 0.26, 0.11, 0.07, 0.42, 0.58, 0.68, 0.15, 0, 0);
  // cluster binnacle: open brow + cheeks over the needle cluster
  b.box('alcantara', 0.4, 0.032, 0.2, 0.38, 1.06, 0.66, 0.16, 0, 0);
  b.box('alcantara', 0.032, 0.14, 0.2, 0.2, 0.98, 0.64, 0.1, 0, 0);
  b.box('alcantara', 0.032, 0.14, 0.2, 0.56, 0.98, 0.64, 0.1, 0, 0);
  // centre-screen mount stalk (screen + bezel themselves stay as built)
  b.box('trimDark', 0.09, 0.12, 0.05, 0, 0.92, 0.64, -0.14, 0, 0);

  // --- Centre stack ---
  b.profileFront('carbon', [
    [-0.16, 0.52], [0.16, 0.52], [0.145, 0.88], [-0.145, 0.88],
  ], 0.52, 0.1, 0.015);
  for (let i = 0; i < 5; i++) {
    b.box('trimDark', 0.045, 0.028, 0.016, -0.112 + i * 0.056, 0.815, 0.518);
  }
  b.box('accentRed', 0.04, 0.03, 0.018, 0, 0.855, 0.518); // hazard
  for (const kx of [-0.105, 0, 0.105]) {
    b.cyl('trimAlu', 0.03, 0.032, 0.03, kx, 0.72, 0.515, 'z', 18);
    b.cyl('trimDark', 0.02, 0.02, 0.034, kx, 0.72, 0.513, 'z', 14);
    b.box('stitchRed', 0.006, 0.016, 0.006, kx, 0.742, 0.498);
  }
  b.box('trimDark', 0.2, 0.05, 0.02, 0, 0.6, 0.52); // storage slot
  b.box('trimAlu', 0.05, 0.012, 0.012, -0.05, 0.6, 0.512);

  // --- Centre console + shifter + handbrake ---
  b.profileSide('leather', [
    [0.56, 0.6], [0.32, 0.615], [-0.08, 0.575], [-0.5, 0.585], [-0.72, 0.53],
    [-0.72, 0.34], [0.42, 0.34], [0.56, 0.46],
  ], 0.3, 0, 0.025);
  b.profileTop('carbon', [
    [-0.125, 0.48], [0.125, 0.48], [0.13, -0.12], [-0.13, -0.12],
  ], 0.6, 0.022, 0.008);
  for (const s of [1, -1] as const) {
    b.tube('stitchRed', [
      [s * 0.145, 0.56, 0.42], [s * 0.15, 0.545, 0.0], [s * 0.145, 0.555, -0.45],
    ], 0.0035, 16, false, 5);
  }
  // shifter: boot, lever, knob
  b.cyl('alcantara', 0.032, 0.062, 0.09, 0, 0.655, 0.2, 'y', 16);
  b.torus('stitchRed', 0.06, 0.005, 0, 0.618, 0.2, Math.PI / 2, 0, 0);
  b.bar('trimAlu', [0, 0.68, 0.2], [0, 0.78, 0.17], 0.011, 10);
  b.blob('leather', 0.032, 0.045, 0.04, 0, 0.805, 0.165, -0.25, 0, 0);
  b.cyl('trimAlu', 0.02, 0.02, 0.012, 0, 0.845, 0.155, 'y', 14);
  // handbrake lever (driver side of the console)
  b.bar('trimDark', [0.17, 0.56, -0.02], [0.175, 0.66, -0.2], 0.016, 10);
  b.capsule('leather', 0.021, 0.09, 0.176, 0.685, -0.235, Math.PI / 2.6, 0, 0);
  b.cyl('trimAlu', 0.012, 0.012, 0.02, 0.177, 0.715, -0.275, 'z', 10);
  // cupholders + armrest
  for (const cx of [0.072, -0.072]) {
    b.torus('trimDark', 0.042, 0.008, cx, 0.592, -0.3, Math.PI / 2, 0, 0);
    b.cyl('trimDark', 0.04, 0.034, 0.05, cx, 0.565, -0.3, 'y', 16, true);
  }
  b.blob('leather', 0.145, 0.05, 0.17, 0, 0.605, -0.58);
  b.tube('stitchRed', [
    [-0.13, 0.625, -0.45], [0, 0.64, -0.43], [0.13, 0.625, -0.45],
  ], 0.0035, 12, false, 5);

  // --- Seats + rear bench ---
  buildSeat(b, 0.38);
  buildSeat(b, -0.38);
  b.profileTop('leatherSeat', [
    [-0.62, -0.8], [0.62, -0.8], [0.66, -1.05], [0.55, -1.14], [-0.55, -1.14], [-0.66, -1.05],
  ], 0.38, 0.14, 0.03);
  b.profileSide('leatherSeat', [
    [-1.04, 0.48], [-1.2, 0.94], [-1.33, 0.97], [-1.3, 0.45],
  ], 1.3, 0, 0.035);
  for (const s of [1, -1] as const) {
    b.blob('leatherSeat', 0.13, 0.075, 0.06, s * 0.38, 1.03, -1.27, -0.3, 0, 0);
    b.tube('stitchRed', [
      [s * 0.2, 0.55, -1.08], [s * 0.2, 0.8, -1.17], [s * 0.2, 0.95, -1.23],
    ], 0.0035, 10, false, 5);
  }

  // --- Pedals ---
  b.bar('trimDark', [0.47, 0.58, 0.78], [0.47, 0.42, 0.66], 0.012, 8);
  b.box('trimAlu', 0.055, 0.17, 0.014, 0.47, 0.36, 0.63, -0.5, 0, 0); // accelerator
  for (let i = 0; i < 4; i++) {
    b.box('rubber', 0.045, 0.014, 0.008, 0.47, 0.31 + i * 0.038, 0.655 - i * 0.02, -0.5, 0, 0);
  }
  b.bar('trimDark', [0.33, 0.6, 0.78], [0.33, 0.48, 0.68], 0.013, 8);
  b.box('trimAlu', 0.1, 0.075, 0.014, 0.33, 0.45, 0.66, -0.5, 0, 0); // brake
  b.box('rubber', 0.09, 0.06, 0.008, 0.33, 0.452, 0.65, -0.5, 0, 0);
  b.box('trimAlu', 0.09, 0.2, 0.012, 0.65, 0.38, 0.66, -0.55, 0, 0); // dead pedal

  // --- Headliner, visors, mirror, pillars ---
  b.profileTop('alcantara', [
    [-0.48, -0.04], [0.48, -0.04], [0.54, -0.35], [0.5, -1.15], [0.38, -1.28],
    [-0.38, -1.28], [-0.5, -1.15], [-0.54, -0.35],
  ], 1.29, 0.022, 0.01);
  for (const s of [1, -1] as const) {
    b.box('alcantara', 0.32, 0.014, 0.14, s * 0.33, 1.29, 0.08, 0.18, 0, 0); // sun visor
    b.box('alcantara', 0.05, 0.42, 0.09, s * 0.73, 1.05, -0.64); // B-pillar
  }
  b.box('trimDark', 0.2, 0.025, 0.12, 0, 1.278, 0.12); // overhead console
  b.box('trimAlu', 0.12, 0.012, 0.06, 0, 1.268, 0.12);
  b.bar('trimDark', [0, 1.3, 0.22], [0, 1.26, 0.32], 0.01, 8);
  b.box('trimDark', 0.24, 0.07, 0.02, 0, 1.24, 0.34, 0.12, 0, 0);
  b.box('mirrorGlass', 0.22, 0.054, 0.006, 0, 1.24, 0.328, 0.12, 0, 0);

  const interiorMeshes = b.build('mus_interior', ownedGeometries);
  const entries: MuscleDetailEntry[] = interiorMeshes.map((mesh) => ({
    mesh,
    panel: 'interior' as PanelKind,
  }));

  // --- Door cards (ride the door pivots, detach with the doors) ---
  for (const s of [1, -1] as const) {
    const d = new PartBuilder(mats);
    d.profileSide('leather', [
      [0.68, 0.9], [0.68, 0.4], [-0.56, 0.4], [-0.62, 0.72], [-0.44, 0.92], [0.32, 0.94],
    ], 0.055, s * 0.8, 0.018);
    d.capsule('leather', 0.036, 1.0, s * 0.79, 0.935, 0.04, Math.PI / 2, 0, 0); // top roll
    d.box('carbon', 0.02, 0.13, 0.95, s * 0.765, 0.79, 0.02);
    d.tube('stitchRed', [
      [s * 0.752, 0.715, 0.45], [s * 0.752, 0.705, 0.0], [s * 0.752, 0.715, -0.42],
    ], 0.0035, 14, false, 5);
    d.blob('leather', 0.055, 0.045, 0.3, s * 0.735, 0.66, -0.06); // armrest
    d.box('trimDark', 0.05, 0.018, 0.2, s * 0.73, 0.705, 0.18); // switch pack
    for (let i = 0; i < 3; i++) {
      d.box('trimAlu', 0.03, 0.01, 0.04, s * 0.725, 0.716, 0.12 + i * 0.06);
    }
    d.bar('trimAlu', [s * 0.745, 0.845, 0.38], [s * 0.745, 0.845, 0.08], 0.013, 10); // pull handle
    d.box('trimDark', 0.03, 0.05, 0.05, s * 0.76, 0.845, 0.4);
    d.box('trimDark', 0.03, 0.05, 0.05, s * 0.76, 0.845, 0.06);
    d.cyl('speaker', 0.095, 0.095, 0.025, s * 0.768, 0.5, 0.42, 'x', 22);
    d.torus('trimAlu', 0.095, 0.007, s * 0.755, 0.5, 0.42, 0, Math.PI / 2, 0);
    d.box('trimDark', 0.035, 0.14, 0.55, s * 0.775, 0.47, -0.28); // pocket
    d.box('accentRed', 0.015, 0.05, 0.03, s * 0.77, 0.55, -0.58); // door reflector
    const pivot = s > 0 ? doorPivotL : doorPivotR;
    const meshes = d.build(s > 0 ? 'mus_doorcard_L' : 'mus_doorcard_R', ownedGeometries);
    for (const mesh of meshes) {
      mesh.geometry.translate(-pivot.x, -pivot.y, -pivot.z);
      mesh.geometry.computeBoundingSphere();
      entries.push({
        mesh,
        panel: s > 0 ? 'doorL' : 'doorR',
        parent: s > 0 ? 'doorL' : 'doorR',
      });
    }
  }

  // --- Detailed steering wheel on the cabin-anchor pivot ---
  const w = new PartBuilder(mats);
  w.torus('leather', 0.185, 0.021, 0, 0, 0, 0, 0, 0, Math.PI * 2, 1, 0.95);
  w.torus('alcantara', 0.185, 0.0235, 0, 0, 0, 0, 0, 0.45, 1.05, 1, 0.95); // right grip
  w.torus('alcantara', 0.185, 0.0235, 0, 0, 0, 0, 0, Math.PI - 1.5, 1.05, 1, 0.95); // left grip
  w.box('stitchRed', 0.016, 0.03, 0.045, 0, 0.176, 0); // centre stripe
  w.box('carbon', 0.31, 0.05, 0.032, 0, -0.015, 0.005);
  w.box('carbon', 0.055, 0.17, 0.032, 0, -0.105, 0.005);
  w.box('trimAlu', 0.31, 0.009, 0.034, 0, -0.045, 0.005);
  w.blob('leather', 0.078, 0.068, 0.048, 0, 0, -0.012); // airbag hub
  w.torus('trimAlu', 0.042, 0.005, 0, 0, -0.052);
  for (const s of [1, -1] as const) {
    w.box('trimDark', 0.075, 0.052, 0.022, s * 0.118, 0.012, -0.018); // button pod
    for (let i = 0; i < 3; i++) {
      w.cyl('trimAlu', 0.008, 0.008, 0.01, s * (0.098 + i * 0.02), 0.02 - (i % 2) * 0.018, -0.032, 'z', 10);
    }
    w.box('trimAlu', 0.028, 0.095, 0.009, s * 0.165, 0.075, 0.05, 0, 0, -s * 0.18); // paddle
    w.bar('trimDark', [s * 0.05, 0.03, 0.09], [s * 0.17, 0.045, 0.1], 0.009, 8); // stalk
    w.cyl('trimDark', 0.013, 0.013, 0.035, s * 0.185, 0.047, 0.1, 'x', 10);
  }
  w.box('trimDark', 0.14, 0.115, 0.24, 0, 0.01, 0.17); // column shroud
  const wheelMeshes = w.build('mus_steerwheel', ownedGeometries);
  const steeringWheel = new THREE.Group();
  steeringWheel.name = 'GLTF_Steering_Pivot';
  for (const mesh of wheelMeshes) steeringWheel.add(mesh);

  return { entries, steeringWheel, wheelMeshes };
}

// ---------------------------------------------------------------------------
// Hood liner (hood panel: lifts and detaches with the hood)
// ---------------------------------------------------------------------------

function buildHoodLiner(
  mats: Record<string, THREE.Material>,
  ownedGeometries: THREE.BufferGeometry[]
): MuscleDetailEntry[] {
  const b = new PartBuilder(mats);
  // Segments follow the measured hood underside (centre y 0.98 -> 0.87),
  // kept ~3 cm below it and inside x +/-0.55 where the shell is high.
  const segs: Array<[number, number, number]> = [
    // [zCentre, y, rx]
    [1.02, 0.938, 0.03],
    [1.32, 0.928, 0.05],
    [1.62, 0.908, 0.08],
    [1.9, 0.868, 0.14],
    [2.08, 0.812, 0.24],
  ];
  for (const [z, y, rx] of segs) {
    b.box('carpet', 1.1, 0.014, 0.34, 0, y, z, rx, 0, 0);
  }
  b.box('plasticBlack', 0.42, 0.035, 0.52, 0, 0.9, 1.38, 0.06, 0, 0); // scoop duct
  b.box('trimDark', 0.34, 0.02, 0.06, 0, 0.885, 1.62, 0.06, 0, 0);
  const meshes = b.build('mus_hood_liner', ownedGeometries);
  return meshes.map((mesh) => ({ mesh, panel: 'hood' as PanelKind }));
}

/**
 * Trunk (Hugo 2026-12-28: "fait le coffre de la dodge"): carpeted tub,
 * side walls, rear seatback bulkhead, spare wheel + jack, and a lid
 * liner riding the 'trunk' panel so it opens/detaches with the lid.
 * Measured shell: lid z -2.50..-1.67, underside y 0.92..1.09,
 * rear panel top y 0.93 at z -2.41..-2.57.
 *
 * Iter4 (Mac playtest: spare invisible, flat black bottom): floor at
 * y 0.50, tyre + spoked rim, red/steel jack, lighter trunk materials
 * + emissive trunk lamp. Iter5 (still invisible in zoom, triangle and
 * jack bars visible, flat bottom): geometry/occlusion ruled out —
 * no original-model triangle covers the tub volume, frustumCulled is
 * false, and the jack from the same builder drew fine. The tyre/rim
 * themselves shaded to a flat dark disc: near-black spokes over a
 * fully metallic rim disc (no diffuse response in the shadowed tub),
 * thin tyre flush with the floor, no cast shadow. Now the tyre is
 * thicker and proud (top y ~0.80, liner at 0.904), tread blocks +
 * light sidewall ring give silhouette, the rim is deep-dish with
 * bright low-metalness spokes/lip over a dark recess, red hold-down
 * straps cross the crown, and the spare casts onto the floor.
 * Everything stays merged per material.
 */
function buildTrunk(
  mats: Record<string, THREE.Material>,
  ownedGeometries: THREE.BufferGeometry[]
): MuscleDetailEntry[] {
  const tub = new PartBuilder(mats);
  tub.box('trunkCarpet', 1.24, 0.04, 0.82, 0, 0.48, -1.95); // floor, top y 0.50
  tub.box('trunkCarpet', 0.03, 0.44, 0.82, -0.62, 0.7, -1.95); // walls to y 0.92
  tub.box('trunkCarpet', 0.03, 0.44, 0.82, 0.62, 0.7, -1.95);
  tub.box('trunkCarpet', 1.24, 0.44, 0.03, 0, 0.7, -1.55); // seatback bulkhead
  tub.box('trunkCarpet', 1.24, 0.38, 0.03, 0, 0.69, -2.35); // rear panel inner
  // Spare-wheel well ring the tyre sits in + carpet seam strips.
  tub.torus('trimDark', 0.36, 0.022, 0.18, 0.505, -1.98, Math.PI / 2, 0, 0);
  tub.box('trimDark', 1.16, 0.012, 0.03, 0, 0.503, -1.62);
  tub.box('trimDark', 1.16, 0.012, 0.03, 0, 0.503, -2.3);
  // Tie-down rings in the four floor corners.
  for (const sx of [1, -1] as const) {
    for (const zz of [-1.66, -2.26]) {
      tub.torus('trimAlu', 0.032, 0.007, sx * 0.52, 0.51, zz, Math.PI / 2, 0, 0);
    }
  }
  // Trunk lamp on the bulkhead (emissive strip + housing): the light
  // source the emissive lift on the trunk materials pretends to be.
  tub.box('plasticBlack', 0.4, 0.07, 0.025, 0, 0.86, -1.572);
  tub.box('trunkLamp', 0.34, 0.038, 0.02, 0, 0.86, -1.585);
  // Side storage tray (passenger corner) with a folded warning triangle.
  tub.box('plasticBlack', 0.3, 0.09, 0.24, -0.45, 0.545, -1.7);
  tub.bar('coverOrange', [-0.56, 0.6, -1.7], [-0.45, 0.78, -1.7], 0.013, 8);
  tub.bar('coverOrange', [-0.34, 0.6, -1.7], [-0.45, 0.78, -1.7], 0.013, 8);
  tub.bar('coverOrange', [-0.56, 0.6, -1.7], [-0.34, 0.6, -1.7], 0.013, 8);
  const tubMeshes = tub.build('mus_trunk_tub', ownedGeometries);

  const spare = new PartBuilder(mats);
  const sx = 0.18;
  const sz = -1.98;
  // Iter5 spare, rebuilt to read as a 3D wheel from above-rear, not a
  // flat dark disc: thicker tyre sitting proud of the floor (top
  // y ~0.80, still 10 cm under the lid liner at y 0.904), tread
  // blocks around the circumference for silhouette/parallax, a light
  // sidewall ring, and a deep-dish rim: dark recessed well, bright
  // lip ring and 5 raised bright spokes (the inverse of iter4's
  // black spokes on a metallic disc that shaded to black).
  spare.cyl('spareTire', 0.305, 0.305, 0.22, sx, 0.63, sz, 'y', 32);
  spare.torus('spareTire', 0.262, 0.052, sx, 0.735, sz, Math.PI / 2, 0, 0);
  spare.torus('spareTire', 0.262, 0.052, sx, 0.545, sz, Math.PI / 2, 0, 0);
  // Tread blocks: chunky lugs proud of the sidewall drum.
  for (let i = 0; i < 28; i++) {
    const a = (i / 28) * Math.PI * 2;
    spare.box('spareTire', 0.055, 0.2, 0.035,
      sx + Math.cos(a) * 0.308, 0.63, sz + Math.sin(a) * 0.308, 0, -a, 0);
  }
  // Light sidewall ring + raised lettering band.
  spare.torus('spareRim', 0.252, 0.011, sx, 0.752, sz, Math.PI / 2, 0, 0);
  spare.torus('trimDark', 0.232, 0.01, sx, 0.762, sz, Math.PI / 2, 0, 0);
  // Deep-dish rim: dark recess, bright lip, raised bright spokes.
  spare.cyl('trimDark', 0.195, 0.195, 0.03, sx, 0.72, sz, 'y', 28);
  spare.torus('spareRim', 0.192, 0.02, sx, 0.745, sz, Math.PI / 2, 0, 0);
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.3;
    // Spoke from hub to lip, raised above the recess.
    spare.box('spareRim', 0.062, 0.035, 0.19,
      sx + Math.cos(a) * 0.105, 0.752, sz + Math.sin(a) * 0.105, 0, -a + Math.PI / 2, 0);
    spare.cyl('spareRim', 0.016, 0.016, 0.035,
      sx + Math.cos(a) * 0.082, 0.775, sz + Math.sin(a) * 0.082, 'y', 6);
  }
  spare.cyl('spareRim', 0.06, 0.065, 0.06, sx, 0.765, sz, 'y', 18);
  spare.bar('trimAlu', [sx + 0.16, 0.75, sz + 0.1], [sx + 0.19, 0.79, sz + 0.12], 0.009, 6);
  // Hold-down straps crossed over the tyre to the floor tie-downs:
  // flat webbing segments over the crown and down both sidewalls.
  for (const rot of [0.5, 0.5 + Math.PI / 2]) {
    const dx = Math.cos(rot);
    const dz = Math.sin(rot);
    spare.box('accentRed', 0.055, 0.014, 0.52, sx, 0.8, sz, 0, -rot + Math.PI / 2, 0);
    for (const sgn of [1, -1] as const) {
      spare.box('accentRed', 0.055, 0.3, 0.014,
        sx + dx * sgn * 0.315, 0.66, sz + dz * sgn * 0.315,
        dz * sgn * 0.18, -rot + Math.PI / 2, -dx * sgn * 0.18);
    }
  }
  // Orange hold-down wing nut clamping the spare to the well.
  spare.cyl('coverOrange', 0.022, 0.022, 0.055, sx, 0.815, sz, 'y', 10);
  spare.box('coverOrange', 0.19, 0.03, 0.055, sx, 0.84, sz, 0, 0.5, 0);
  // Scissor jack standing beside the spare (driver side), red/steel.
  const jx = -0.34; // crank ring at jx-0.24 stays inside the wall (x -0.605)
  const jz = -2.08;
  spare.box('accentRed', 0.36, 0.03, 0.15, jx, 0.52, jz); // base
  for (const dz of [-0.052, 0.052]) {
    spare.bar('accentRed', [jx - 0.15, 0.54, jz + dz], [jx + 0.13, 0.69, jz + dz], 0.017, 8);
    spare.bar('machinedAlu', [jx + 0.15, 0.54, jz + dz], [jx - 0.13, 0.69, jz + dz], 0.017, 8);
  }
  spare.cyl('machinedAlu', 0.02, 0.02, 0.15, jx, 0.615, jz, 'z', 10); // pivot pin
  spare.box('accentRed', 0.14, 0.03, 0.15, jx, 0.705, jz); // saddle
  spare.bar('machinedAlu', [jx - 0.2, 0.615, jz], [jx + 0.2, 0.615, jz], 0.011, 8); // screw
  spare.torus('accentRed', 0.045, 0.01, jx - 0.24, 0.615, jz, 0, Math.PI / 2, 0); // crank ring
  // Lug wrench lying in front of the jack.
  spare.bar('machinedAlu', [-0.55, 0.525, -1.86], [-0.22, 0.525, -1.78], 0.013, 8);
  spare.cyl('trimDark', 0.028, 0.028, 0.05, -0.2, 0.53, -1.775, 'x', 6);
  const spareMeshes = spare.build('mus_trunk_spare', ownedGeometries);
  // Cast onto the tub floor: the contact shadow is the depth cue that
  // stops the wheel reading as a flat painted disc (iter5).
  for (const mesh of spareMeshes) mesh.castShadow = true;

  const liner = new PartBuilder(mats);
  liner.box('trunkCarpet', 1.1, 0.014, 0.72, 0, 0.925, -1.95, -0.04, 0, 0);
  liner.box('plasticBlack', 0.3, 0.03, 0.08, 0, 0.9, -2.28); // latch cover
  liner.box('trunkLamp', 0.3, 0.016, 0.05, 0, 0.912, -2.14); // lamp strip under lid
  liner.box('accentRed', 0.05, 0.14, 0.016, 0.18, 0.845, -2.26, 0.15, 0, 0); // pull strap
  const linerMeshes = liner.build('mus_trunk_liner', ownedGeometries);
  return [
    ...tubMeshes.map((mesh) => ({ mesh, panel: 'body' as PanelKind })),
    ...spareMeshes.map((mesh) => ({ mesh, panel: 'body' as PanelKind })),
    ...linerMeshes.map((mesh) => ({ mesh, panel: 'trunk' as PanelKind })),
  ];
}

// ---------------------------------------------------------------------------
// Public entry
// ---------------------------------------------------------------------------

export function buildMuscleDemonDetail(
  ownedGeometries: THREE.BufferGeometry[],
  ownedMaterials: THREE.Material[],
  ownedTextures: THREE.Texture[],
  doorPivotL: THREE.Vector3,
  doorPivotR: THREE.Vector3
): MuscleDetailResult {
  const mats = buildMaterials(ownedMaterials, ownedTextures);
  const engine = buildEngineBay(mats, ownedGeometries);
  const interior = buildInterior(mats, ownedGeometries, doorPivotL, doorPivotR);
  const liner = buildHoodLiner(mats, ownedGeometries);
  const trunk = buildTrunk(mats, ownedGeometries);
  const entries = [...engine.entries, ...interior.entries, ...liner, ...trunk];
  const engineMeshes = engine.entries.map((e) => e.mesh);
  const interiorMeshes = [
    ...interior.entries.map((e) => e.mesh),
    ...interior.wheelMeshes,
    ...liner.map((e) => e.mesh),
  ];
  return {
    entries,
    steeringWheel: interior.steeringWheel,
    stats: {
      engineMeshes: engineMeshes.length,
      engineTris: triCount(engineMeshes),
      interiorMeshes: interiorMeshes.length,
      interiorTris: triCount(interiorMeshes),
      totalMeshes: engineMeshes.length + interiorMeshes.length,
      totalTris: triCount([...engineMeshes, ...interiorMeshes]),
      engineTopY: engine.topY,
    },
  };
}

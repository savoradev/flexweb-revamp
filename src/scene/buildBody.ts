import * as THREE from 'three';
import { BMW_DIMS } from './carConfig';
import { CarMaterials } from './materials';
import {
  BODY_CHARACTER_LINE_INDEX,
  BODY_PROFILE_COUNT,
  LoftTriangleMeshData,
  Vec3,
  buildGreenhouseLoftMeshes,
  buildLowerBodyLoftMeshes,
  clamp,
  evalBodyLoftNormal,
  evalBodyLoftPoint,
  evalGreenhouseNormal,
  evalGreenhousePoint,
  hofmeisterKinkZ,
  sampleBodyWithOffset,
} from './carLoft';

export interface BodyRig {
  group: THREE.Group;
  leftDoorPivot: THREE.Group;
  rightDoorPivot: THREE.Group;
}

const CHAR_LINE_S = BODY_CHARACTER_LINE_INDEX / (BODY_PROFILE_COUNT - 1);

// ============================================================================
// CORE LOFT GEOMETRY & EXACT SURFACE-PROJECTION HELPERS
// ============================================================================

function loftDataToGeometry(
  data: LoftTriangleMeshData,
  offsetX = 0,
  offsetZ = 0
): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  let positions = data.positions;
  if (offsetX !== 0 || offsetZ !== 0) {
    positions = new Float32Array(data.positions.length);
    for (let i = 0; i < data.positions.length; i += 3) {
      positions[i] = data.positions[i] - offsetX;
      positions[i + 1] = data.positions[i + 1];
      positions[i + 2] = data.positions[i + 2] - offsetZ;
    }
  }
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  return geo;
}

/**
 * Binary-searches profile parameter `s` in [sMin, sMax] at fixed station `z` to match target height `targetY`.
 */
function findBodySAtZY(
  z: number,
  targetY: number,
  side: 1 | -1,
  sMin = 0.0,
  sMax = 0.72
): number {
  let lo = sMin;
  let hi = sMax;
  for (let k = 0; k < 14; k++) {
    const mid = 0.5 * (lo + hi);
    const p = evalBodyLoftPoint(z, mid, side);
    if (p.y < targetY) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Solves exact loft coordinates (z, s) on the wrapped front fascia (z in [1.96, 2.375])
 * matching target half-width `targetW >= 0` and height `targetY` to sub-millimeter precision.
 */
function findFrontLoftAtWY(
  targetW: number,
  targetY: number,
  side: 1 | -1
): { z: number; s: number; p: Vec3; n: Vec3 } {
  const absW = Math.max(0, targetW);
  if (absW < 0.002) {
    const s = findBodySAtZY(2.375, targetY, side, 0.0, 0.92);
    return {
      z: 2.375,
      s,
      p: evalBodyLoftPoint(2.375, s, side),
      n: evalBodyLoftNormal(2.375, s, side),
    };
  }
  // Along front wrap, w decreases monotonically from z = 1.96 (wide) to z = 2.375 (w = 0)
  let loZ = 1.96;
  let hiZ = 2.375;
  let bestS = 0.4;
  for (let k = 0; k < 15; k++) {
    const midZ = 0.5 * (loZ + hiZ);
    const s = findBodySAtZY(midZ, targetY, side, 0.0, 0.85);
    bestS = s;
    const wAt = Math.abs(evalBodyLoftPoint(midZ, s, side).x);
    if (wAt > absW) loZ = midZ;
    else hiZ = midZ;
  }
  const z = 0.5 * (loZ + hiZ);
  const s = findBodySAtZY(z, targetY, side, 0.0, 0.85);
  return {
    z,
    s: s || bestS,
    p: evalBodyLoftPoint(z, s, side),
    n: evalBodyLoftNormal(z, s, side),
  };
}

/**
 * Solves exact loft coordinates (z, s) on the wrapped rear fascia (z in [-2.367, -1.96])
 * matching target half-width `targetW >= 0` and height `targetY` to sub-millimeter precision.
 */
function findRearLoftAtWY(
  targetW: number,
  targetY: number,
  side: 1 | -1
): { z: number; s: number; p: Vec3; n: Vec3 } {
  const absW = Math.max(0, targetW);
  if (absW < 0.002) {
    const s = findBodySAtZY(-2.367, targetY, side, 0.0, 0.92);
    return {
      z: -2.367,
      s,
      p: evalBodyLoftPoint(-2.367, s, side),
      n: evalBodyLoftNormal(-2.367, s, side),
    };
  }
  // Along rear wrap, w increases monotonically from z = -2.367 (w = 0) to z = -1.96 (wide)
  let loZ = -2.367;
  let hiZ = -1.96;
  let bestS = 0.4;
  for (let k = 0; k < 15; k++) {
    const midZ = 0.5 * (loZ + hiZ);
    const s = findBodySAtZY(midZ, targetY, side, 0.0, 0.88);
    bestS = s;
    const wAt = Math.abs(evalBodyLoftPoint(midZ, s, side).x);
    if (wAt < absW) loZ = midZ;
    else hiZ = midZ;
  }
  const z = 0.5 * (loZ + hiZ);
  const s = findBodySAtZY(z, targetY, side, 0.0, 0.88);
  return {
    z,
    s: s || bestS,
    p: evalBodyLoftPoint(z, s, side),
    n: evalBodyLoftNormal(z, s, side),
  };
}

/**
 * Builds a clean thin extruded ribbon mesh hugging any parametric 3D curve + outward normal
 * (used for crisp panel shutlines, Shadowline window surrounds, roof ditch mouldings, and LED light blades!).
 */
function buildSurfaceRibbon(
  samples: Array<{ p: Vec3; n: Vec3 }>,
  halfWidth: number,
  thickness: number,
  normalLift = 0.0018,
  offsetX = 0,
  offsetZ = 0
): THREE.BufferGeometry {
  const nPts = samples.length;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  const tang = new THREE.Vector3();
  const norm = new THREE.Vector3();
  const binorm = new THREE.Vector3();
  const pt = new THREE.Vector3();

  // 4-point cross-section per sample: inner-left, outer-left, outer-right, inner-right
  const profileOffsets: Array<[number, number]> = [
    [-halfWidth, normalLift - 0.001],
    [-halfWidth, normalLift + thickness],
    [halfWidth, normalLift + thickness],
    [halfWidth, normalLift - 0.001],
  ];

  for (let i = 0; i < nPts; i++) {
    const prev = samples[Math.max(0, i - 1)].p;
    const next = samples[Math.min(nPts - 1, i + 1)].p;
    tang.set(next.x - prev.x, next.y - prev.y, next.z - prev.z);
    if (tang.lengthSq() < 1e-10) tang.set(0, 0, -1);
    else tang.normalize();

    norm.set(samples[i].n.x, samples[i].n.y, samples[i].n.z).normalize();
    binorm.crossVectors(tang, norm);
    if (binorm.lengthSq() < 1e-10) binorm.set(0, 1, 0);
    else binorm.normalize();

    const u = i / Math.max(1, nPts - 1);
    for (let k = 0; k < 4; k++) {
      const [bw, nw] = profileOffsets[k];
      pt.set(samples[i].p.x - offsetX, samples[i].p.y, samples[i].p.z - offsetZ)
        .addScaledVector(binorm, bw)
        .addScaledVector(norm, nw);
      positions.push(pt.x, pt.y, pt.z);
      uvs.push(u, k / 3);
    }
  }

  for (let i = 0; i < nPts - 1; i++) {
    const r0 = i * 4;
    const r1 = (i + 1) * 4;
    // Outward winding: (b - a) = +binorm, (d - a) = +tang -> binorm x tang = +norm!
    for (let k = 0; k < 3; k++) {
      const a = r0 + k;
      const b = r0 + k + 1;
      const c = r1 + k + 1;
      const d = r1 + k;
      indices.push(a, b, d, b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a clean thin smooth curved patch grid evaluated directly on a (u, v) surface function.
 */
function buildParametricPatch(
  uSegs: number,
  vSegs: number,
  evalFn: (u: number, v: number) => Vec3,
  flipWinding = false
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= uSegs; i++) {
    const u = i / uSegs;
    for (let j = 0; j <= vSegs; j++) {
      const v = j / vSegs;
      const p = evalFn(u, v);
      positions.push(p.x, p.y, p.z);
      uvs.push(u, v);
    }
  }

  const stride = vSegs + 1;
  for (let i = 0; i < uSegs; i++) {
    for (let j = 0; j < vSegs; j++) {
      const a = i * stride + j;
      const b = (i + 1) * stride + j;
      const c = (i + 1) * stride + j + 1;
      const d = i * stride + j + 1;
      if (!flipWinding) {
        indices.push(a, b, d, b, c, d);
      } else {
        indices.push(a, d, b, b, d, c);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Orients a mesh or group cleanly onto a surface point + outward normal with upright Y alignment.
 */
function orientToSurfaceNormal(obj: THREE.Object3D, pos: Vec3, normal: Vec3): void {
  obj.position.set(pos.x, pos.y, pos.z);
  const n = new THREE.Vector3(normal.x, normal.y, normal.z).normalize();
  const up = Math.abs(n.y) > 0.96 ? new THREE.Vector3(0, 0, -1) : new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(up, n).normalize();
  const trueUp = new THREE.Vector3().crossVectors(n, right).normalize();
  const m = new THREE.Matrix4().makeBasis(right, trueUp, n);
  obj.quaternion.setFromRotationMatrix(m);
}

// ============================================================================
// 1. REAL TRIMMED WHEEL ARCH RETURN LIPS & DARK INNER WHEEL-WELL LINERS
// ============================================================================

function buildWheelArchesAndLiners(materials: CarMaterials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'WheelArchesAndLiners';

  const archConfigs = [
    {
      cz: BMW_DIMS.frontAxleZ,
      cy: BMW_DIMS.frontWheelRadius,
      r: BMW_DIMS.frontArchRadius,
      linerDepth: 0.48,
    },
    {
      cz: BMW_DIMS.rearAxleZ,
      cy: BMW_DIMS.rearWheelRadius,
      r: BMW_DIMS.rearArchRadius,
      linerDepth: 0.50,
    },
  ];

  const angSegs = 40;
  for (const cfg of archConfigs) {
    for (const side of [1, -1] as const) {
      // Sample exact circular arch boundary points right on the loft surface (all the way down to rocker sill!)
      const edgePts: Vec3[] = [];
      for (let i = 0; i <= angSegs; i++) {
        const t = i / angSegs;
        // Walk from forward sill bottom (-0.52 rad) up over arch crest to rear sill bottom (pi + 0.52 rad)
        const ang = -0.52 + t * (Math.PI + 1.04);
        let z: number;
        let y: number;
        if (ang < 0) {
          // Vertical drop below front axle centerline down to rocker sill
          const drop = -ang / 0.52;
          z = cfg.cz + cfg.r;
          y = cfg.cy - drop * (cfg.cy - 0.125);
        } else if (ang > Math.PI) {
          // Vertical drop below rear axle centerline down to rocker sill
          const drop = (ang - Math.PI) / 0.52;
          z = cfg.cz - cfg.r;
          y = cfg.cy - drop * (cfg.cy - 0.125);
        } else {
          z = cfg.cz + Math.cos(ang) * cfg.r;
          y = cfg.cy + Math.sin(ang) * cfg.r;
        }
        const s = findBodySAtZY(z, y, side, 0.0, 0.65);
        const p = evalBodyLoftPoint(z, s, side);
        edgePts.push({ x: p.x, y, z });
      }

      // 1A. Rolled body-color fender return lip (turns smoothly inward 28mm from the exact circular loft cutout!)
      const lipGeo = buildParametricPatch(
        angSegs,
        2,
        (u, v) => {
          const idx = Math.min(angSegs, Math.round(u * angSegs));
          const p = edgePts[idx];
          const insetX = v * 0.028;
          const radialGrow = v * 0.006;
          const dz = p.z - cfg.cz;
          const dy = Math.max(0, p.y - cfg.cy);
          const dist = Math.hypot(dz, dy) || 1;
          return {
            x: p.x - side * insetX,
            y: p.y + (dy / dist) * radialGrow,
            z: p.z + (dz / dist) * radialGrow,
          };
        },
        side === -1
      );
      const lipMesh = new THREE.Mesh(lipGeo, materials.paint);
      lipMesh.receiveShadow = true;
      group.add(lipMesh);

      // 1B. Deep pitch-black inner wheel-well liner barrel (seals the arch cavity completely with zero light leaks!)
      const linerGeo = buildParametricPatch(
        angSegs,
        3,
        (u, v) => {
          const idx = Math.min(angSegs, Math.round(u * angSegs));
          const p = edgePts[idx];
          const insetX = 0.018 + v * (cfg.linerDepth + 0.08);
          const dz = p.z - cfg.cz;
          const dy = Math.max(0, p.y - cfg.cy);
          const dist = Math.hypot(dz, dy) || 1;
          const archExpand = 0.006 + v * 0.022;
          return {
            x: p.x - side * insetX,
            y: Math.max(0.11, p.y + (dy / dist) * archExpand),
            z: p.z + (dz / dist) * archExpand,
          };
        },
        side === -1
      );
      const linerMesh = new THREE.Mesh(linerGeo, materials.panelGapDark);
      group.add(linerMesh);

      // 1C. Flat-bottomed dark inner wheel-well backing wall (bottom strictly >= 0.148m so ZERO dark tab pokes below sill, radius oversized to seal 100% against liner!)
      const wallR = cfg.r + 0.14;
      const bottomClip = 0.148 - cfg.cy; // ~ -0.19m relative to wheel center
      const wallShape = new THREE.Shape();
      wallShape.moveTo(-wallR, bottomClip);
      wallShape.lineTo(wallR, bottomClip);
      wallShape.absarc(0, 0, wallR, Math.asin(bottomClip / wallR), Math.PI - Math.asin(bottomClip / wallR), false);
      wallShape.closePath();
      const backWallGeo = new THREE.ShapeGeometry(wallShape, 28);
      backWallGeo.rotateY(side * (Math.PI / 2));
      const backWall = new THREE.Mesh(backWallGeo, materials.panelGapDark);
      backWall.position.set(side * 0.56, cfg.cy, cfg.cz);
      group.add(backWall);
    }
  }

  return group;
}

// ============================================================================
// 2. GREENHOUSE FRAMING: ROOF DITCHES, B-PILLAR, SHADOWLINE & SHARK-FIN
// ============================================================================

function buildGreenhouseDetails(
  materials: CarMaterials,
  leftDoorPivot: THREE.Group,
  rightDoorPivot: THREE.Group
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'GreenhouseDetails';

  const zHeader = -0.26;
  const zRoofRear = -1.04;
  const sWinTop = 5 / 9;
  const sCarbonEdge = 7 / 9;
  const bPillarZ = BMW_DIMS.doorRearZ; // -0.60

  for (const side of [1, -1] as const) {
    // 2A. Gloss-black roof ditch moulding crisply framing the carbon roof panel between green cant-rails
    const ditchSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 26; i++) {
      const z = zHeader + (i / 26) * (zRoofRear - zHeader);
      ditchSamples.push({
        p: evalGreenhousePoint(z, sCarbonEdge, side),
        n: evalGreenhouseNormal(z, sCarbonEdge, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(ditchSamples, 0.0085, 0.0035, 0.0012),
        materials.glossBlackTrim
      )
    );

    // 2B. Crisp Shadowline upper window surround running along the greenhouse daylight opening (s = 5/9)
    const upperArchSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 34; i++) {
      const z = 0.45 + (i / 34) * (-1.04 - 0.45);
      upperArchSamples.push({
        p: evalGreenhousePoint(z, sWinTop, side),
        n: evalGreenhouseNormal(z, sWinTop, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(upperArchSamples, 0.011, 0.004, 0.0015),
        materials.glossBlackTrim
      )
    );

    // 2C. Shadowline Hofmeister Kink trailing C-pillar window trim curving crisply into the rear quarter!
    const hofSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 22; i++) {
      const s = 0.09 + (i / 22) * (sWinTop - 0.09);
      const z = hofmeisterKinkZ(s);
      hofSamples.push({
        p: evalGreenhousePoint(z, s, side),
        n: evalGreenhouseNormal(z, s, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(hofSamples, 0.011, 0.004, 0.0018),
        materials.glossBlackTrim
      )
    );

    // 2D. Shadowline lower window beltline waist weatherstrip (z = +0.46 to -1.24)
    const beltSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 32; i++) {
      const z = 0.46 + (i / 32) * (-1.24 - 0.46);
      beltSamples.push({
        p: evalGreenhousePoint(z, 0.11, side),
        n: evalGreenhouseNormal(z, 0.11, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(beltSamples, 0.012, 0.0045, 0.0022),
        materials.glossBlackTrim
      )
    );

    // 2E. Slim Gloss-Black B-Pillar separating front frameless door glass from small Hofmeister rear window!
    const bPillarSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 14; i++) {
      const s = 0.10 + (i / 14) * (sWinTop - 0.10);
      bPillarSamples.push({
        p: evalGreenhousePoint(bPillarZ, s, side),
        n: evalGreenhouseNormal(bPillarZ, s, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(bPillarSamples, 0.022, 0.0055, 0.0025),
        materials.glossBlackTrim
      )
    );

    // 2F. Front & rear carbon-roof transverse weatherstrips (z = zHeader and z = zRoofRear)
    for (const zSeal of [zHeader, zRoofRear]) {
      const sealSamples: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let i = 0; i <= 12; i++) {
        const s = sCarbonEdge + (i / 12) * (1.0 - sCarbonEdge);
        sealSamples.push({
          p: evalGreenhousePoint(zSeal, s, side),
          n: evalGreenhouseNormal(zSeal, s, side),
        });
      }
      group.add(
        new THREE.Mesh(
          buildSurfaceRibbon(sealSamples, 0.007, 0.003, 0.0012),
          materials.satinBlackTrim
        )
      );
    }

    // 2G. Subtle black windshield & rear glass frit border seals along A-pillar/C-pillar inner glass edge
    for (const [zA, zB] of [
      [0.59, zHeader],
      [zRoofRear, -1.77],
    ] as const) {
      const glassEdgeSamples: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let i = 0; i <= 18; i++) {
        const z = zA + (i / 18) * (zB - zA);
        glassEdgeSamples.push({
          p: evalGreenhousePoint(z, sCarbonEdge, side),
          n: evalGreenhouseNormal(z, sCarbonEdge, side),
        });
      }
      group.add(
        new THREE.Mesh(
          buildSurfaceRibbon(glassEdgeSamples, 0.008, 0.003, 0.001),
          materials.satinBlackTrim
        )
      );
    }
  }

  // 2H. Windshield Cowl Trim & Low-Profile Wiper Blades (tucked cleanly at base of windshield z = +0.59)
  const cowlSamples: Array<{ p: Vec3; n: Vec3 }> = [];
  for (let i = 0; i <= 24; i++) {
    const u = -1 + (2 * i) / 24; // -1 right to +1 left
    const side: 1 | -1 = u >= 0 ? 1 : -1;
    const s = 1 - Math.abs(u) * (1 - sCarbonEdge);
    cowlSamples.push({
      p: evalGreenhousePoint(0.595, s, side),
      n: evalGreenhouseNormal(0.595, s, side),
    });
  }
  group.add(
    new THREE.Mesh(
      buildSurfaceRibbon(cowlSamples, 0.022, 0.006, 0.0015),
      materials.satinBlackTrim
    )
  );

  for (const wCfg of [
    { x0: 0.04, x1: 0.56, zOff: -0.02 },
    { x0: -0.44, x1: 0.08, zOff: -0.045 },
  ]) {
    const bladeLen = Math.abs(wCfg.x1 - wCfg.x0);
    const midX = 0.5 * (wCfg.x0 + wCfg.x1);
    const blade = new THREE.Mesh(
      new THREE.BoxGeometry(bladeLen, 0.008, 0.014),
      materials.satinBlackTrim
    );
    blade.position.set(midX, 0.985, 0.56 + wCfg.zOff);
    blade.rotation.y = -0.08;
    blade.rotation.x = 0.35;
    group.add(blade);
  }

  // 2I. Numerically Centered Gloss-Black BMW Shark-Fin Roof Antenna (EXACT x = 0!)
  const finAnchor = evalGreenhousePoint(-0.92, 1.0, 1);
  const finShape = new THREE.Shape();
  finShape.moveTo(0.085, 0);
  finShape.quadraticCurveTo(0.01, 0.036, -0.068, 0.056);
  finShape.quadraticCurveTo(-0.082, 0.058, -0.086, 0.042);
  finShape.lineTo(-0.072, 0);
  finShape.closePath();

  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.022,
    bevelEnabled: true,
    bevelThickness: 0.007,
    bevelSize: 0.006,
    bevelSegments: 4,
  });
  finGeo.translate(0, 0, -0.011);
  finGeo.rotateY(-Math.PI / 2); // Aligns fin length along Z, exact centerline X = 0
  const sharkFin = new THREE.Mesh(finGeo, materials.glossBlackTrim);
  sharkFin.position.set(0, finAnchor.y - 0.003, -0.92);
  sharkFin.rotation.x = -0.06;
  sharkFin.castShadow = true;
  group.add(sharkFin);

  // 2J. Inner Door Cards tucked safely inside the concave lower door skin (NEVER pokes through when closed!)
  for (const side of [1, -1] as const) {
    const pivot = side === 1 ? leftDoorPivot : rightDoorPivot;
    const doorLen = BMW_DIMS.doorFrontZ - BMW_DIMS.doorRearZ;
    const midZ = 0.5 * (BMW_DIMS.doorFrontZ + BMW_DIMS.doorRearZ);
    const cardGeo = new THREE.BoxGeometry(0.028, 0.46, doorLen - 0.14);
    const card = new THREE.Mesh(cardGeo, materials.interiorDark);
    card.position.set(side * 0.725 - pivot.position.x, 0.62, midZ - pivot.position.z);
    pivot.add(card);

    // Subtle M ambient accent light strip inside door trim (visible only when doors swing open!)
    const accent = new THREE.Mesh(
      new THREE.BoxGeometry(0.010, 0.010, doorLen - 0.28),
      materials.ambientAccent
    );
    accent.position.set(side * 0.708 - pivot.position.x, 0.74, midZ - pivot.position.z);
    pivot.add(accent);
  }

  return group;
}

// ============================================================================
// 3. FRONT FASCIA: VERTICAL KIDNEYS, 3D LCI HEADLIGHTS, INTAKES, SPLITTER
// ============================================================================

function buildFrontFasciaDetails(materials: CarMaterials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'FrontFasciaDetails';

  // 3A. Tall Frameless Vertical Black Kidney Grilles (100% numeric left/right symmetry, seated cleanly proud of nose pocket!)
  const kidneyTopY = 0.626;
  const kidneyBotY = 0.184;
  const kidneyInnerW = 0.022;
  const kidneyOuterW = 0.278;

  for (const side of [1, -1] as const) {
    // Authentic G82 sculpted vertical hexagonal kidney half-width profile w(v) for v in [0..1]
    const kidneyBounds = (v: number): [number, number] => {
      const topPinch = v > 0.84 ? (v - 0.84) / 0.16 : 0;
      const botPinch = v < 0.18 ? (0.18 - v) / 0.18 : 0;
      const wIn = kidneyInnerW + topPinch * 0.018 + botPinch * 0.020;
      const wOut =
        kidneyOuterW -
        botPinch * 0.052 -
        topPinch * 0.038 +
        Math.sin(v * Math.PI) * 0.018;
      return [wIn, wOut];
    };

    // Deep pitch-dark recessed radiator mesh backing sitting cleanly proud of smooth nose curvature (ZERO green paint bleed!)
    const backingGeo = buildParametricPatch(
      14,
      18,
      (u, v) => {
        const y = kidneyBotY + v * (kidneyTopY - kidneyBotY);
        const [wIn, wOut] = kidneyBounds(v);
        const w = wIn + u * (wOut - wIn);
        const hit = findFrontLoftAtWY(w, y, side);
        return {
          x: hit.p.x,
          y: hit.p.y,
          z: hit.p.z + 0.015,
        };
      },
      side === -1
    );
    group.add(new THREE.Mesh(backingGeo, materials.radiatorDepth));

    // Crisp frameless satin-black recessed surround loop hugging the exact kidney contour
    const rimSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    const perimSteps = 48;
    for (let i = 0; i <= perimSteps; i++) {
      const t = i / perimSteps;
      let w: number;
      let v: number;
      if (t < 0.35) {
        v = t / 0.35;
        w = kidneyBounds(v)[1];
      } else if (t < 0.50) {
        const r = (t - 0.35) / 0.15;
        v = 1;
        const [wIn, wOut] = kidneyBounds(1);
        w = wOut + r * (wIn - wOut);
      } else if (t < 0.85) {
        v = 1 - (t - 0.50) / 0.35;
        w = kidneyBounds(v)[0];
      } else {
        const r = (t - 0.85) / 0.15;
        v = 0;
        const [wIn, wOut] = kidneyBounds(0);
        w = wIn + r * (wOut - wIn);
      }
      const y = kidneyBotY + v * (kidneyTopY - kidneyBotY);
      const hit = findFrontLoftAtWY(w, y, side);
      rimSamples.push({
        p: { x: hit.p.x, y: hit.p.y, z: hit.p.z + 0.015 },
        n: { x: side * 0.14, y: 0.06, z: 0.988 },
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(rimSamples, 0.013, 0.016, 0.002),
        materials.satinBlackTrim
      )
    );

    // 7 Bold G82 M4 Horizontal Twin Grille Slats curving smoothly across both kidneys!
    const slatCount = 7;
    for (let k = 0; k < slatCount; k++) {
      const v = 0.09 + (k / (slatCount - 1)) * 0.82;
      const y = kidneyBotY + v * (kidneyTopY - kidneyBotY);
      const [wIn, wOut] = kidneyBounds(v);
      const slatSamples: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let m = 0; m <= 10; m++) {
        const w = wIn + 0.005 + (m / 10) * (wOut - wIn - 0.010);
        const hit = findFrontLoftAtWY(w, y, side);
        slatSamples.push({
          p: { x: hit.p.x, y: hit.p.y, z: hit.p.z + 0.020 },
          n: { x: side * 0.14, y: 0.06, z: 0.988 },
        });
      }
      group.add(
        new THREE.Mesh(
          buildSurfaceRibbon(slatSamples, 0.0075, 0.012, 0.002),
          materials.satinBlackTrim
        )
      );
    }

    // Signature matte-dark diagonal V-brace behind the slats!
    const braceTop = findFrontLoftAtWY(0.055, 0.57, side);
    const braceBot = findFrontLoftAtWY(0.205, 0.23, side);
    const braceDir = new THREE.Vector3(
      braceTop.p.x - braceBot.p.x,
      braceTop.p.y - braceBot.p.y,
      braceTop.p.z - braceBot.p.z
    );
    const braceMesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.010, 0.010, braceDir.length(), 8),
      materials.glossBlackTrim
    );
    braceMesh.position.set(
      0.5 * (braceTop.p.x + braceBot.p.x),
      0.5 * (braceTop.p.y + braceBot.p.y),
      0.5 * (braceTop.p.z + braceBot.p.z) + 0.017
    );
    braceMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), braceDir.normalize());
    group.add(braceMesh);
  }

  // Debadged clean kidney grille (no grille emblem)

  // 3B. Slim 3D Recessed 2024 G82 LCI LED Headlights Wrapping into Front Fenders (100% Unclipped & Symmetric!)
  for (const side of [1, -1] as const) {
    const evalHeadlightSurf = (u: number, v: number, depthOffset: number): Vec3 => {
      const w = 0.345 + u * (0.875 - 0.345);
      // Aggressive BMW downward-angled inner squint sweeping smoothly upward into front fender!
      const notch = Math.exp(-Math.pow((u - 0.42) / 0.14, 2)) * 0.013;
      const yBot = 0.546 + u * 0.102 - notch;
      const height = 0.068 + Math.sin(u * Math.PI) * 0.026 - Math.pow(u, 2.2) * 0.020;
      const y = yBot + v * height;
      const hit = findFrontLoftAtWY(w, y, side);
      return {
        x: hit.p.x + hit.n.x * depthOffset,
        y: hit.p.y + hit.n.y * depthOffset,
        z: hit.p.z + hit.n.z * depthOffset,
      };
    };

    // Deep dark recessed internal cavity housing cleanly proud of green loft skin (ZERO green bleed-through!)
    const cavityGeo = buildParametricPatch(
      22,
      8,
      (u, v) => evalHeadlightSurf(u, v, 0.0045),
      side === -1
    );
    group.add(new THREE.Mesh(cavityGeo, materials.headlightCavity));

    // Crisp gloss-black outer bezel rim framing the 3D headlight housing
    const hlRimPts: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      const p = evalHeadlightSurf(u, 1, 0.007);
      const hit = findFrontLoftAtWY(0.345 + u * 0.53, p.y, side);
      hlRimPts.push({ p, n: hit.n });
    }
    for (let i = 20; i >= 0; i--) {
      const u = i / 20;
      const p = evalHeadlightSurf(u, 0, 0.007);
      const hit = findFrontLoftAtWY(0.345 + u * 0.53, p.y, side);
      hlRimPts.push({ p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(hlRimPts, 0.006, 0.006, 0.001),
        materials.glossBlackTrim
      )
    );

    // Twin 3D Bi-LED Projector Optic Lenses recessed inside the dark headlight housing
    for (const uProj of [0.27, 0.60]) {
      const c = evalHeadlightSurf(uProj, 0.54, 0.011);
      const proj = new THREE.Mesh(
        new THREE.CylinderGeometry(0.021, 0.023, 0.018, 18),
        materials.headlightOptic
      );
      proj.rotation.x = Math.PI / 2;
      proj.position.set(c.x, c.y, c.z);
      group.add(proj);
    }

    // Iconic 2024 G82 LCI Twin Angular L-Shaped White LED DRL Light Signatures (100% continuous & unclipped!)
    for (const [uStart, uCorner, uEnd] of [
      [0.08, 0.35, 0.41],
      [0.46, 0.73, 0.80],
    ] as const) {
      const drlSamples: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let k = 0; k <= 8; k++) {
        const u = uStart + (k / 8) * (uCorner - uStart);
        const p = evalHeadlightSurf(u, 0.22, 0.011);
        const hit = findFrontLoftAtWY(0.345 + u * 0.53, p.y, side);
        drlSamples.push({ p, n: hit.n });
      }
      for (let k = 1; k <= 6; k++) {
        const t = k / 6;
        const u = uCorner + t * (uEnd - uCorner);
        const v = 0.22 + t * 0.64;
        const p = evalHeadlightSurf(u, v, 0.011);
        const hit = findFrontLoftAtWY(0.345 + u * 0.53, p.y, side);
        drlSamples.push({ p, n: hit.n });
      }
      group.add(
        new THREE.Mesh(
          buildSurfaceRibbon(drlSamples, 0.0055, 0.006, 0.002),
          materials.drlBlade
        )
      );
    }

    // Subtle amber outer sidemarker accent tucked at outer fender tip (u = 0.87..0.97)
    const amberSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 5; k++) {
      const u = 0.86 + (k / 5) * 0.11;
      const p = evalHeadlightSurf(u, 0.48, 0.010);
      const hit = findFrontLoftAtWY(0.345 + u * 0.53, p.y, side);
      amberSamples.push({ p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(amberSamples, 0.006, 0.005, 0.001),
        materials.turnSignalAmber
      )
    );

    // Crystal-clear flush curved polycarbonate outer headlight cover lens
    const lensGeo = buildParametricPatch(
      22,
      8,
      (u, v) => evalHeadlightSurf(u, v, 0.019),
      side === -1
    );
    const lensMesh = new THREE.Mesh(lensGeo, materials.headlightLens);
    lensMesh.renderOrder = 2;
    group.add(lensMesh);
  }

  // 3C. Sculpted Trapezoidal Lower Outboard Intakes + Diagonal Carbon Duct Vanes + Corner Air Curtains
  for (const side of [1, -1] as const) {
    // Sleek angled G82 trapezoidal lower cooling intake (compact height, crisp outward angle!)
    const intakeBacking = buildParametricPatch(
      14,
      10,
      (u, v) => {
        const wMin = 0.345 + v * 0.088;
        const wMax = 0.745 - v * 0.032;
        const w = wMin + u * (wMax - wMin);
        const y = 0.175 + v * 0.195;
        const hit = findFrontLoftAtWY(w, y, side);
        return {
          x: hit.p.x + hit.n.x * 0.006,
          y: hit.p.y + hit.n.y * 0.006,
          z: hit.p.z + hit.n.z * 0.006,
        };
      },
      side === -1
    );
    group.add(new THREE.Mesh(intakeBacking, materials.radiatorDepth));

    // Crisp sculpted woven-carbon intake surround bezel
    const intakeRim: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 10; k++) {
      const u = k / 10;
      const w = 0.433 + u * (0.713 - 0.433);
      const hit = findFrontLoftAtWY(w, 0.370, side);
      intakeRim.push({ p: hit.p, n: hit.n });
    }
    for (let k = 0; k <= 8; k++) {
      const v = 1 - k / 8;
      const w = 0.745 - v * 0.032;
      const hit = findFrontLoftAtWY(w, 0.175 + v * 0.195, side);
      intakeRim.push({ p: hit.p, n: hit.n });
    }
    for (let k = 0; k <= 10; k++) {
      const u = 1 - k / 10;
      const w = 0.345 + u * (0.745 - 0.345);
      const hit = findFrontLoftAtWY(w, 0.175, side);
      intakeRim.push({ p: hit.p, n: hit.n });
    }
    for (let k = 0; k <= 8; k++) {
      const v = k / 8;
      const w = 0.345 + v * 0.088;
      const hit = findFrontLoftAtWY(w, 0.175 + v * 0.195, side);
      intakeRim.push({ p: hit.p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(intakeRim, 0.012, 0.014, 0.007),
        materials.carbon
      )
    );

    // Sculpted horizontal carbon aero fin + angled duct divider inside the outboard intake
    const hBar: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 10; k++) {
      const u = k / 10;
      const w = 0.388 + u * (0.728 - 0.388);
      const hit = findFrontLoftAtWY(w, 0.272, side);
      hBar.push({ p: hit.p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(hBar, 0.010, 0.015, 0.008),
        materials.carbon
      )
    );

    const diagVane: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const w = 0.495 + t * 0.075;
      const y = 0.180 + t * 0.186;
      const hit = findFrontLoftAtWY(w, y, side);
      diagVane.push({ p: hit.p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(diagVane, 0.010, 0.016, 0.009),
        materials.carbon
      )
    );

    // Vertical outer corner aero air-curtain slot ahead of front wheel (w = 0.78..0.82, y = 0.19..0.38)
    const curtainPts: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 10; k++) {
      const t = k / 10;
      const y = 0.190 + t * 0.185;
      const w = 0.788 + Math.sin(t * Math.PI) * 0.016;
      const hit = findFrontLoftAtWY(w, y, side);
      curtainPts.push({ p: hit.p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(curtainPts, 0.013, 0.010, 0.005),
        materials.panelGapDark
      )
    );
  }

  // 3D. Integrated Woven Carbon-Fiber Front Aero Splitter hugging curved lower chin!
  const splitterSamples: Array<{ p: Vec3; n: Vec3 }> = [];
  for (let i = 0; i <= 36; i++) {
    const u = -1 + (2 * i) / 36; // right (-1) to left (+1)
    const side: 1 | -1 = u >= 0 ? 1 : -1;
    const w = Math.abs(u) * 0.822;
    const hit = findFrontLoftAtWY(w, 0.150, side);
    splitterSamples.push({
      p: {
        x: hit.p.x,
        y: 0.130,
        z: hit.p.z + 0.026 * (1 - Math.abs(u) * 0.20),
      },
      n: { x: 0, y: 1, z: 0 },
    });
  }
  const splitterMesh = new THREE.Mesh(
    buildSurfaceRibbon(splitterSamples, 0.036, 0.018, 0.0),
    materials.carbon
  );
  splitterMesh.castShadow = true;
  group.add(splitterMesh);

  return group;
}

// ============================================================================
// 4. SIDE FLANKS: HORIZONTAL M FENDER GILL, DOUBLE-STALK CARBON MIRRORS,
//    CHARACTER-LINE DOOR HANDLES, CARBON SKIRTS, FUEL FLAP, SHUTLINES
// ============================================================================

function buildAerodynamicMMirror(materials: CarMaterials, side: 1 | -1): THREE.Group {
  const mirror = new THREE.Group();
  mirror.name = side === 1 ? 'Left_M_Mirror' : 'Right_M_Mirror';

  // Sculpted angular G82 M twin-stalk base foot attached flush to A-pillar door corner
  const footGeo = new THREE.BoxGeometry(0.036, 0.042, 0.092);
  const foot = new THREE.Mesh(footGeo, materials.glossBlackTrim);
  foot.position.set(0, 0.0, 0.0);
  mirror.add(foot);

  // Lower swept aerodynamic bridge stalk
  const lowerStalkGeo = new THREE.BoxGeometry(0.115, 0.020, 0.044);
  const lowerStalk = new THREE.Mesh(lowerStalkGeo, materials.glossBlackTrim);
  lowerStalk.position.set(side * 0.062, 0.012, -0.010);
  lowerStalk.rotation.z = side * 0.18;
  lowerStalk.rotation.y = -side * 0.16;
  mirror.add(lowerStalk);

  // Upper signature M4 twin-stalk bridge / aero hook arm (distinct daylight slot between the two stalks!)
  const upperStalkGeo = new THREE.BoxGeometry(0.085, 0.015, 0.026);
  const upperStalk = new THREE.Mesh(upperStalkGeo, materials.carbon);
  upperStalk.position.set(side * 0.088, 0.072, -0.016);
  upperStalk.rotation.z = -side * 0.22;
  upperStalk.rotation.y = -side * 0.12;
  mirror.add(upperStalk);

  // Sleek angular sculpted woven-carbon M mirror cap housing (extruded airfoil profile, zero egg-ball!)
  const capShape = new THREE.Shape();
  capShape.moveTo(-0.078, -0.036);
  capShape.lineTo(0.068, -0.042);
  capShape.quadraticCurveTo(0.095, -0.036, 0.092, 0.008);
  capShape.quadraticCurveTo(0.086, 0.048, 0.036, 0.052);
  // Signature M-wing inward upper aero hook crest!
  capShape.lineTo(-0.092, 0.056);
  capShape.quadraticCurveTo(-0.062, 0.028, -0.078, -0.036);

  const capGeo = new THREE.ExtrudeGeometry(capShape, {
    depth: 0.066,
    bevelEnabled: true,
    bevelThickness: 0.014,
    bevelSize: 0.012,
    bevelSegments: 4,
  });
  capGeo.translate(0, 0, -0.033);
  if (side === -1) {
    // Strict exact numeric mirror across X!
    capGeo.scale(-1, 1, 1);
    // Flip triangle winding after negative X scale so normals stay outward
    const pos = capGeo.attributes.position;
    for (let i = 0; i < pos.count; i += 3) {
      for (let k = 0; k < 3; k++) {
        const tmp = pos.array[(i + 1) * 3 + k];
        (pos.array as Float32Array)[(i + 1) * 3 + k] = pos.array[(i + 2) * 3 + k];
        (pos.array as Float32Array)[(i + 2) * 3 + k] = tmp;
      }
    }
    capGeo.computeVertexNormals();
  }
  const capMesh = new THREE.Mesh(capGeo, materials.carbon);
  capMesh.position.set(side * 0.142, 0.044, -0.028);
  capMesh.rotation.y = -side * 0.24;
  capMesh.castShadow = true;
  mirror.add(capMesh);

  // Recessed dark lower bezel & reflective mirror glass facing rearward (-Z)
  const glassGeo = new THREE.PlaneGeometry(0.145, 0.076);
  const glassMesh = new THREE.Mesh(glassGeo, materials.mirrorGlass);
  glassMesh.position.set(side * 0.145, 0.042, -0.072);
  glassMesh.rotation.y = Math.PI - side * 0.24;
  mirror.add(glassMesh);

  // Razor-thin LED indicator strip along outer front edge of mirror cap
  const ledStrip = new THREE.Mesh(
    new THREE.BoxGeometry(0.095, 0.007, 0.008),
    materials.turnSignalAmber
  );
  ledStrip.position.set(side * 0.155, 0.036, 0.014);
  ledStrip.rotation.y = -side * 0.24;
  mirror.add(ledStrip);

  return mirror;
}

function buildSideFlankDetails(
  materials: CarMaterials,
  leftDoorPivot: THREE.Group,
  rightDoorPivot: THREE.Group
): THREE.Group {
  const group = new THREE.Group();
  group.name = 'SideFlankDetails';

  for (const side of [1, -1] as const) {
    const doorPivot = side === 1 ? leftDoorPivot : rightDoorPivot;

    // 4A. High Horizontal Front-Fender M Side Gill (z = 0.72..1.08, right on the character line!)
    // Built flush onto evalBodyLoftPoint — NEVER a stuck-on door plaque!
    const gillZFront = 1.07;
    const gillZRear = 0.71;
    const gillGeo = buildParametricPatch(
      14,
      6,
      (u, v) => {
        const z = gillZFront + u * (gillZRear - gillZFront);
        // Taper sleekly toward the rear door shutline (authentic horizontal boomerang shape!)
        const halfH = 0.024 * (1 - u * 0.42);
        const s = CHAR_LINE_S + (v - 0.5) * (halfH / 0.42);
        return sampleBodyWithOffset(z, s, side, 0.004 + Math.sin(v * Math.PI) * 0.003);
      },
      side === -1
    );
    group.add(new THREE.Mesh(gillGeo, materials.glossBlackTrim));

    // Crisp horizontal brushed-chrome/satin metallic M spear bar bisecting the high front-fender gill
    const spearSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 12; k++) {
      const z = gillZFront - 0.02 + (k / 12) * (gillZRear - gillZFront + 0.04);
      spearSamples.push({
        p: evalBodyLoftPoint(z, CHAR_LINE_S + 0.004, side),
        n: evalBodyLoftNormal(z, CHAR_LINE_S + 0.004, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(spearSamples, 0.0055, 0.007, 0.0055),
        materials.blackChrome
      )
    );

    // Clean debadged side fender spear

    // 4B. Sculpted Body-Color Flush Door Handle mounted directly on character line on Door Pivot!
    const handleZ = -0.34;
    const handleAnchor = sampleBodyWithOffset(handleZ, CHAR_LINE_S - 0.006, side, 0.005);
    const handleRecess = new THREE.Mesh(
      new THREE.BoxGeometry(0.012, 0.030, 0.165),
      materials.panelGapDark
    );
    handleRecess.position.set(
      handleAnchor.x - side * 0.004 - doorPivot.position.x,
      handleAnchor.y,
      handleAnchor.z - doorPivot.position.z
    );
    doorPivot.add(handleRecess);

    const handleBar = new THREE.Mesh(
      new THREE.BoxGeometry(0.016, 0.024, 0.156),
      materials.paint
    );
    handleBar.position.set(
      handleAnchor.x + side * 0.008 - doorPivot.position.x,
      handleAnchor.y,
      handleAnchor.z - doorPivot.position.z
    );
    handleBar.castShadow = true;
    doorPivot.add(handleBar);

    // 4C. Aerodynamic Double-Stalk Carbon M Wing Mirror mounted on Door Pivot at A-pillar base!
    const mirrorAnchor = evalBodyLoftPoint(0.45, 0.675, side);
    const mMirror = buildAerodynamicMMirror(materials, side);
    mMirror.position.set(
      mirrorAnchor.x - side * 0.012 - doorPivot.position.x,
      mirrorAnchor.y + 0.018,
      mirrorAnchor.z - doorPivot.position.z
    );
    doorPivot.add(mMirror);

    // 4D. Sculpted Woven-Carbon Aero Side Skirt running cleanly between the wheel arches!
    const skirtSamples: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 28; k++) {
      const z = 1.13 + (k / 28) * (-0.93 - 1.13);
      const p = evalBodyLoftPoint(z, 0.105, side);
      const n = evalBodyLoftNormal(z, 0.105, side);
      skirtSamples.push({
        p: { x: p.x + side * 0.012, y: p.y - 0.005, z: p.z },
        n,
      });
    }
    const skirtMesh = new THREE.Mesh(
      buildSurfaceRibbon(skirtSamples, 0.022, 0.018, 0.002),
      materials.carbon
    );
    skirtMesh.castShadow = true;
    group.add(skirtMesh);

    // 4E. Crisp Thin Dark Panel Shutlines (Door front/rear, Hood edge, Bumper corners) hugging the loft!
    // Front & Rear Door Shutlines (z = doorFrontZ and z = doorRearZ, s = 0.15..0.72)
    for (const shutZ of [BMW_DIMS.doorFrontZ, BMW_DIMS.doorRearZ]) {
      const pts: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let k = 0; k <= 18; k++) {
        const s = 0.155 + (k / 18) * (0.72 - 0.155);
        pts.push({
          p: evalBodyLoftPoint(shutZ, s, side),
          n: evalBodyLoftNormal(shutZ, s, side),
        });
      }
      group.add(
        new THREE.Mesh(
          buildSurfaceRibbon(pts, 0.0024, 0.0025, 0.0014),
          materials.panelGapDark
        )
      );
    }

    // Hood Clamshell Perimeter Shutline (z = 0.58 to 2.18 along fender top crest s = 0.76)
    const hoodGapPts: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 26; k++) {
      const z = 0.58 + (k / 26) * (2.18 - 0.58);
      const s = 0.745 + (k / 26) * 0.055;
      hoodGapPts.push({
        p: evalBodyLoftPoint(z, s, side),
        n: evalBodyLoftNormal(z, s, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(hoodGapPts, 0.0024, 0.002, 0.0014),
        materials.panelGapDark
      )
    );

    // Trunk Decklid Side Shutline (z = -1.78 to -2.28 along upper deck shoulder s = 0.78)
    const trunkGapPts: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 16; k++) {
      const z = -1.78 + (k / 16) * (-2.28 - -1.78);
      trunkGapPts.push({
        p: evalBodyLoftPoint(z, 0.785, side),
        n: evalBodyLoftNormal(z, 0.785, side),
      });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(trunkGapPts, 0.0024, 0.002, 0.0014),
        materials.panelGapDark
      )
    );
  }

  // 4F. Crisp Rounded-Rectangle Fuel Filler Flap on Right Rear Quarter Haunch (side = -1, z = -1.52..-1.34)
  const fuelPts: Array<{ p: Vec3; n: Vec3 }> = [];
  const fz0 = -1.35;
  const fz1 = -1.53;
  const fs0 = 0.55;
  const fs1 = 0.655;
  const corners: Array<[number, number]> = [
    [fz0, fs0],
    [fz1, fs0],
    [fz1, fs1],
    [fz0, fs1],
    [fz0, fs0],
  ];
  for (let seg = 0; seg < 4; seg++) {
    const [za, sa] = corners[seg];
    const [zb, sb] = corners[seg + 1];
    for (let k = 0; k < 6; k++) {
      const t = k / 6;
      const z = za + t * (zb - za);
      const s = sa + t * (sb - sa);
      fuelPts.push({
        p: evalBodyLoftPoint(z, s, -1),
        n: evalBodyLoftNormal(z, s, -1),
      });
    }
  }
  fuelPts.push(fuelPts[0]);
  group.add(
    new THREE.Mesh(
      buildSurfaceRibbon(fuelPts, 0.0020, 0.0018, 0.0014),
      materials.panelGapDark
    )
  );

  return group;
}

// ============================================================================
// 5. REAR END: SYMMETRIC 3D L-TAILLIGHTS, CENTERED ROUNDEL & RECESSED PLATE,
//    M4 BADGE, BLADED CARBON DIFFUSER & 4 PAIRED BLACK-CHROME EXHAUSTS
// ============================================================================

function buildRearEndDetails(materials: CarMaterials): THREE.Group {
  const group = new THREE.Group();
  group.name = 'RearEndDetails';

  // 5A. Symmetric 3D Recessed L-Shaped Ruby LED Taillights wrapping smoothly from fenders onto trunk!
  for (const side of [1, -1] as const) {
    // Strictly identical width span [0.275 .. 0.855] on BOTH sides -> 100% left/right symmetry!
    const evalTailSurf = (u: number, v: number, depthOffset: number): Vec3 => {
      const w = 0.275 + u * (0.855 - 0.275);
      // Slim inner trunk blade widening smoothly into athletic outer wrap-around housing!
      const yBot = 0.836 + Math.pow(u, 1.4) * 0.022;
      const h = 0.064 + Math.pow(u, 0.85) * 0.044;
      const y = yBot + v * h;
      const hit = findRearLoftAtWY(w, y, side);
      return {
        x: hit.p.x + hit.n.x * depthOffset,
        y: hit.p.y + hit.n.y * depthOffset,
        z: hit.p.z + hit.n.z * depthOffset,
      };
    };

    // Smoked dark recessed taillight cavity cleanly proud of green loft skin (ZERO green bleed-through!)
    const tailCavity = buildParametricPatch(
      22,
      8,
      (u, v) => evalTailSurf(u, v, 0.0045),
      side === 1
    );
    group.add(new THREE.Mesh(tailCavity, materials.headlightCavity));

    // Crisp gloss-black perimeter bezel hugging rear fender & trunk surface
    const tlRim: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let i = 0; i <= 20; i++) {
      const u = i / 20;
      const p = evalTailSurf(u, 1, 0.0075);
      const hit = findRearLoftAtWY(0.275 + u * 0.58, p.y, side);
      tlRim.push({ p, n: hit.n });
    }
    for (let i = 20; i >= 0; i--) {
      const u = i / 20;
      const p = evalTailSurf(u, 0, 0.0075);
      const hit = findRearLoftAtWY(0.275 + u * 0.58, p.y, side);
      tlRim.push({ p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(tlRim, 0.0055, 0.006, 0.001),
        materials.glossBlackTrim
      )
    );

    // Signature BMW G82 L-Shaped Deep Ruby LED Primary Light Blade (100% continuous & unclipped!)
    const lBlade: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 18; k++) {
      const u = 0.04 + (k / 18) * 0.88;
      const v = 0.22 + Math.pow(clamp((u - 0.62) / 0.30, 0, 1), 1.55) * 0.58;
      const p = evalTailSurf(u, v, 0.011);
      const hit = findRearLoftAtWY(0.275 + u * 0.58, p.y, side);
      lBlade.push({ p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(lBlade, 0.0095, 0.007, 0.002),
        materials.taillightBlade
      )
    );

    // Upper CSL/LCI thin floating secondary ruby Laserlight fibers
    for (const vLine of [0.58, 0.78]) {
      const fiber: Array<{ p: Vec3; n: Vec3 }> = [];
      for (let k = 0; k <= 12; k++) {
        const u = 0.14 + (k / 12) * 0.62;
        const p = evalTailSurf(u, vLine, 0.010);
        const hit = findRearLoftAtWY(0.275 + u * 0.58, p.y, side);
        fiber.push({ p, n: hit.n });
      }
      group.add(
        new THREE.Mesh(
          buildSurfaceRibbon(fiber, 0.0044, 0.005, 0.0015),
          materials.taillightBlade
        )
      );
    }

    // Crisp slim inner white reverse-light slit
    const revPts: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 6; k++) {
      const u = 0.06 + (k / 6) * 0.18;
      const p = evalTailSurf(u, 0.54, 0.010);
      const hit = findRearLoftAtWY(0.275 + u * 0.58, p.y, side);
      revPts.push({ p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(revPts, 0.005, 0.005, 0.001),
        materials.reverseLight
      )
    );

    // Smoked ruby flush outer taillight lens cover
    const tlLens = buildParametricPatch(
      22,
      8,
      (u, v) => evalTailSurf(u, v, 0.019),
      side === 1
    );
    const tlLensMesh = new THREE.Mesh(tlLens, materials.taillightLens);
    tlLensMesh.renderOrder = 2;
    group.add(tlLensMesh);

    // 5B. Symmetric Vertical Rear Bumper Corner Reflectors in dark sculpted outer cheek pockets!
    const reflPts: Array<{ p: Vec3; n: Vec3 }> = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const y = 0.435 + t * 0.135;
      const w = 0.745 - t * 0.015;
      const hit = findRearLoftAtWY(w, y, side);
      reflPts.push({ p: hit.p, n: hit.n });
    }
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(reflPts, 0.014, 0.007, 0.002),
        materials.glossBlackTrim
      )
    );
    group.add(
      new THREE.Mesh(
        buildSurfaceRibbon(reflPts.slice(1, 8), 0.008, 0.009, 0.0035),
        materials.reflectorRed
      )
    );
  }

  // 5C/5D. Clean debadged rear trunk lid (no roundel or trunk lettering)

  // 5E. Numerically Centered Recessed German License Plate (EXACT x = 0, cleanly unclipped!)
  const plateHit = findRearLoftAtWY(0.0, 0.744, 1);
  const plateGroup = new THREE.Group();
  plateGroup.name = 'RearLicensePlate';
  const plateFrame = new THREE.Mesh(
    new THREE.BoxGeometry(0.510, 0.118, 0.010),
    materials.glossBlackTrim
  );
  plateGroup.add(plateFrame);
  const plateFace = new THREE.Mesh(new THREE.PlaneGeometry(0.492, 0.104), materials.licensePlate);
  plateFace.position.z = 0.006;
  plateGroup.add(plateFace);
  orientToSurfaceNormal(
    plateGroup,
    {
      x: 0, // STRICT numeric centering!
      y: plateHit.p.y,
      z: plateHit.p.z - 0.018,
    },
    { x: 0, y: 0.05, z: -0.998 }
  );
  group.add(plateGroup);

  // 5F. Sculpted Multi-Tier Woven Carbon M Rear Diffuser hugging curved lower rear loft!
  // Continuous curved carbon diffuser apron spanning w in [-0.75, +0.75], y in [0.22, 0.42]
  const diffGeo = buildParametricPatch(
    36,
    10,
    (u, v) => {
      const signedU = -1 + 2 * u; // -1 right to +1 left
      const side: 1 | -1 = signedU >= 0 ? 1 : -1;
      const absU = Math.abs(signedU);
      const w = absU * 0.755;
      // Stepped iconic M4 arch higher around the paired exhaust bays & stepped lower in center aero channel
      const topArch =
        0.415 -
        Math.pow(absU, 2.4) * 0.065 -
        (absU < 0.30 ? 0.018 * (1 - absU / 0.30) : 0);
      const botEdge = 0.225 - Math.pow(absU, 2.0) * 0.032;
      const y = botEdge + v * (topArch - botEdge);
      const hit = findRearLoftAtWY(w, y, side);
      const recess = 0.010 + (1 - v) * 0.014;
      return {
        x: hit.p.x + hit.n.x * recess,
        y: hit.p.y + hit.n.y * recess,
        z: hit.p.z + hit.n.z * recess,
      };
    },
    true
  );
  const diffuserMesh = new THREE.Mesh(diffGeo, materials.carbon);
  diffuserMesh.receiveShadow = true;
  group.add(diffuserMesh);

  // Crisp upper diffuser perimeter accent lip separating painted rear bumper from woven carbon diffuser!
  const diffLip: Array<{ p: Vec3; n: Vec3 }> = [];
  for (let i = 0; i <= 32; i++) {
    const signedU = -1 + (2 * i) / 32;
    const side: 1 | -1 = signedU >= 0 ? 1 : -1;
    const absU = Math.abs(signedU);
    const w = absU * 0.755;
    const y =
      0.415 -
      Math.pow(absU, 2.4) * 0.065 -
      (absU < 0.30 ? 0.018 * (1 - absU / 0.30) : 0);
    const hit = findRearLoftAtWY(w, y, side);
    diffLip.push({ p: hit.p, n: hit.n });
  }
  group.add(
    new THREE.Mesh(
      buildSurfaceRibbon(diffLip, 0.010, 0.014, 0.004),
      materials.glossBlackTrim
    )
  );

  // 4 Flush Extruded 3D Vertical Carbon Aero Diffuser Fins (100% symmetric, flush inside diffuser — ZERO hanging teeth!)
  for (const finX of [-0.185, -0.068, 0.068, 0.185]) {
    const side: 1 | -1 = finX >= 0 ? 1 : -1;
    const finHit = findRearLoftAtWY(Math.abs(finX), 0.305, side);
    const finShape = new THREE.Shape();
    finShape.moveTo(0, -0.072);
    finShape.lineTo(0.056, -0.058);
    finShape.lineTo(0.044, 0.076);
    finShape.lineTo(0, 0.082);
    finShape.closePath();

    const finGeo = new THREE.ExtrudeGeometry(finShape, {
      depth: 0.014,
      bevelEnabled: true,
      bevelThickness: 0.003,
      bevelSize: 0.003,
      bevelSegments: 2,
    });
    finGeo.translate(0, 0, -0.007);
    finGeo.rotateY(Math.PI / 2); // Extrudes cleanly rearward (-Z) into the airflow
    const fin = new THREE.Mesh(finGeo, materials.carbon);
    fin.position.set(finX, 0.304, finHit.p.z - 0.004);
    group.add(fin);
  }

  // 5G. 4 Paired Smoked Black-Chrome M Competition Exhaust Tips with Deep Double-Wall Inner Tubes!
  for (const side of [1, -1] as const) {
    // Dark recessed twin-exhaust bay housing framing each pair
    const bayHit = findRearLoftAtWY(0.425, 0.282, side);
    const bayBox = new THREE.Mesh(
      new THREE.BoxGeometry(0.285, 0.132, 0.085),
      materials.panelGapDark
    );
    bayBox.position.set(side * 0.425, 0.284, bayHit.p.z + 0.036);
    bayBox.rotation.y = side * 0.11;
    group.add(bayBox);

    // Paired 100mm tips: inner tip at w=0.358, outer tip at w=0.490 (staggered naturally along rear bumper curve!)
    for (const [tipW, tipZLead] of [
      [0.358, -0.022],
      [0.490, -0.008],
    ] as const) {
      const tipHit = findRearLoftAtWY(tipW, 0.280, side);
      const tipGroup = new THREE.Group();
      tipGroup.position.set(side * tipW, 0.282, tipHit.p.z + tipZLead);
      tipGroup.rotation.y = side * 0.07;

      // Outer beveled black-chrome metallic sleeve (100mm OD -> radius 0.050m)
      const outerSleeveGeo = new THREE.CylinderGeometry(0.050, 0.051, 0.115, 28, 1, true);
      outerSleeveGeo.rotateX(Math.PI / 2);
      tipGroup.add(new THREE.Mesh(outerSleeveGeo, materials.blackChrome));

      // Crisp rolled front lip ring catching studio highlights around each exhaust tip!
      const rolledLipGeo = new THREE.TorusGeometry(0.0475, 0.0042, 12, 28);
      const rolledLip = new THREE.Mesh(rolledLipGeo, materials.blackChrome);
      rolledLip.position.z = -0.056;
      tipGroup.add(rolledLip);

      // Deep double-wall dark inner exhaust barrel + recessed soot cap so you clearly see tube depth!
      const innerBarrelGeo = new THREE.CylinderGeometry(0.0435, 0.0435, 0.110, 24, 1, true);
      innerBarrelGeo.rotateX(Math.PI / 2);
      tipGroup.add(new THREE.Mesh(innerBarrelGeo, materials.exhaustSoot));

      const sootBackCap = new THREE.Mesh(
        new THREE.CircleGeometry(0.043, 20),
        materials.panelGapDark
      );
      sootBackCap.rotation.y = Math.PI;
      sootBackCap.position.z = 0.042;
      tipGroup.add(sootBackCap);

      group.add(tipGroup);
    }
  }

  return group;
}

// ============================================================================
// MAIN EXPORT: ASSEMBLE COMPLETE LOFTED 2024 BMW M4 COMPETITION (G82) BODY
// ============================================================================

export function buildBMWBody(materials: CarMaterials): BodyRig {
  const group = new THREE.Group();
  group.name = 'BMW_M4_Body_Lofted';

  // Door Hinge Pivots positioned precisely at the front door shutline (z = doorFrontZ)
  const leftDoorPivot = new THREE.Group();
  leftDoorPivot.name = 'LeftDoorPivot';
  const leftHingePt = evalBodyLoftPoint(BMW_DIMS.doorFrontZ, 0.45, 1);
  leftDoorPivot.position.set(leftHingePt.x - 0.035, 0, BMW_DIMS.doorFrontZ);
  group.add(leftDoorPivot);

  const rightDoorPivot = new THREE.Group();
  rightDoorPivot.name = 'RightDoorPivot';
  const rightHingePt = evalBodyLoftPoint(BMW_DIMS.doorFrontZ, 0.45, -1);
  rightDoorPivot.position.set(rightHingePt.x + 0.035, 0, BMW_DIMS.doorFrontZ);
  group.add(rightDoorPivot);

  // 1. ONE Continuous Catmull-Rom Lofted Lower Body (160 × 48 grid, trimmed circular wheel arches)
  const bodyLoft = buildLowerBodyLoftMeshes(160, 48);

  const mainBodyMesh = new THREE.Mesh(loftDataToGeometry(bodyLoft.mainBody), materials.paint);
  mainBodyMesh.name = 'LoftedLowerBody';
  mainBodyMesh.castShadow = true;
  mainBodyMesh.receiveShadow = true;
  group.add(mainBodyMesh);

  const leftDoorMesh = new THREE.Mesh(
    loftDataToGeometry(bodyLoft.leftDoor, leftDoorPivot.position.x, leftDoorPivot.position.z),
    materials.paint
  );
  leftDoorMesh.name = 'LoftedLeftDoor';
  leftDoorMesh.castShadow = true;
  leftDoorMesh.receiveShadow = true;
  leftDoorPivot.add(leftDoorMesh);

  const rightDoorMesh = new THREE.Mesh(
    loftDataToGeometry(bodyLoft.rightDoor, rightDoorPivot.position.x, rightDoorPivot.position.z),
    materials.paint
  );
  rightDoorMesh.name = 'LoftedRightDoor';
  rightDoorMesh.castShadow = true;
  rightDoorMesh.receiveShadow = true;
  rightDoorPivot.add(rightDoorMesh);

  // 2. Enclosed Dark Underbody Chassis Tray (tucked strictly between axles, zero overhang protrusion!)
  const underbodyTray = new THREE.Mesh(
    new THREE.BoxGeometry(1.30, 0.03, 3.28),
    materials.panelGapDark
  );
  underbodyTray.position.set(0, 0.165, 0.08);
  group.add(underbodyTray);

  // 3. Real Rolled Wheel-Arch Return Lips & Deep Dark Inner Wheel-Well Liners
  group.add(buildWheelArchesAndLiners(materials));

  // 4. SECOND Continuous Catmull-Rom Lofted Greenhouse (88 × 40 grid, partitioned multi-material zones!)
  const ghLoft = buildGreenhouseLoftMeshes(88, 40);

  const pillarsAndRailsMesh = new THREE.Mesh(
    loftDataToGeometry(ghLoft.paintedPillarsAndRails),
    materials.paint
  );
  pillarsAndRailsMesh.name = 'LoftedGreenhousePillarsAndRails';
  pillarsAndRailsMesh.castShadow = true;
  pillarsAndRailsMesh.receiveShadow = true;
  group.add(pillarsAndRailsMesh);

  const carbonRoofMesh = new THREE.Mesh(
    loftDataToGeometry(ghLoft.carbonRoofPanel),
    materials.carbonRoof
  );
  carbonRoofMesh.name = 'LoftedCarbonRoofPanel';
  carbonRoofMesh.castShadow = true;
  carbonRoofMesh.receiveShadow = true;
  group.add(carbonRoofMesh);

  const windshieldMesh = new THREE.Mesh(
    loftDataToGeometry(ghLoft.windshieldGlass),
    materials.windshieldGlass
  );
  windshieldMesh.name = 'LoftedWindshieldGlass';
  group.add(windshieldMesh);

  const rearQuarterGlassMesh = new THREE.Mesh(
    loftDataToGeometry(ghLoft.rearAndQuarterGlass),
    materials.tintedGlass
  );
  rearQuarterGlassMesh.name = 'LoftedRearAndQuarterGlass';
  group.add(rearQuarterGlassMesh);

  const leftDoorGlassMesh = new THREE.Mesh(
    loftDataToGeometry(
      ghLoft.leftDoorGlass,
      leftDoorPivot.position.x,
      leftDoorPivot.position.z
    ),
    materials.tintedGlass
  );
  leftDoorGlassMesh.name = 'LoftedLeftDoorGlass';
  leftDoorPivot.add(leftDoorGlassMesh);

  const rightDoorGlassMesh = new THREE.Mesh(
    loftDataToGeometry(
      ghLoft.rightDoorGlass,
      rightDoorPivot.position.x,
      rightDoorPivot.position.z
    ),
    materials.tintedGlass
  );
  rightDoorGlassMesh.name = 'LoftedRightDoorGlass';
  rightDoorPivot.add(rightDoorGlassMesh);

  // 5. Greenhouse Framing Details (Roof Ditches, Shadowline Window Surrounds, B-Pillars, Shark-Fin)
  group.add(buildGreenhouseDetails(materials, leftDoorPivot, rightDoorPivot));

  // 6. All Exterior Details Repositioned Flush onto Exact Loft Surface!
  group.add(buildFrontFasciaDetails(materials));
  group.add(buildSideFlankDetails(materials, leftDoorPivot, rightDoorPivot));
  group.add(buildRearEndDetails(materials));

  return { group, leftDoorPivot, rightDoorPivot };
}

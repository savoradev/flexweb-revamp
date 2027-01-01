import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BMW_DIMS } from './carConfig';
import { wiperBladeDeg } from './wiperSystem';
import {
  ActiveSpoilerRig,
  buildActiveSpoilerRig,
  SPOILER_ANCHOR_REST,
  splitGeometryByRegion,
} from './activeSpoiler';
import { applyAutomotiveGlassFresnel, CarMaterials, TIRE_SNOW_UNIFORM } from './materials';
import {
  buildMuscleDemonDetail,
  MuscleDetailStats,
} from './muscleDemonDetail';
import {
  createAirbagTextileTextures,
  createLiveDashboardCluster,
  LiveDashboardCluster,
  originalNeedleAngleRad,
} from './dashboardCluster';

/**
 * Repair zero / non-finite vertex normals shipped in a source GLTF.
 *
 * Root cause of the Demon black screen in chase view (Mac playtest
 * 2026-12-28): mus_taillight_blade carries 4 exactly-zero normals.
 * normalize(vec3(0)) is NaN in GLSL, those rear-facing pixels poison
 * the bloom composite and the whole world goes black (GUI stays up) —
 * only from behind, which is why cockpit/orbit looked fine and the
 * chase camera was blamed. Measured in the model file; Luxury/Hyper
 * have none, but the repair is generic for every model/mesh.
 * Bad vertices get their face normal (fallback +Y for degenerate
 * faces). Returns how many normals were repaired; clean geometry is
 * only scanned, never rewritten.
 */
export function sanitizeGeometryNormals(geom: THREE.BufferGeometry): number {
  const normal = geom.getAttribute('normal');
  const position = geom.getAttribute('position');
  if (!normal || !position) return 0;
  const bad: number[] = [];
  for (let i = 0; i < normal.count; i++) {
    const x = normal.getX(i);
    const y = normal.getY(i);
    const z = normal.getZ(i);
    const len2 = x * x + y * y + z * z;
    if (!Number.isFinite(len2) || len2 < 1e-12) bad.push(i);
  }
  if (bad.length === 0) return 0;
  const badSet = new Set(bad);
  const index = geom.getIndex();
  const triCount = Math.floor((index ? index.count : position.count) / 3);
  const vertAt = (t: number, k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
  const repaired = new Set<number>();
  for (let t = 0; t < triCount; t++) {
    const a = vertAt(t, 0);
    const b = vertAt(t, 1);
    const c = vertAt(t, 2);
    if (!badSet.has(a) && !badSet.has(b) && !badSet.has(c)) continue;
    const ax = position.getX(a), ay = position.getY(a), az = position.getZ(a);
    const e1x = position.getX(b) - ax, e1y = position.getY(b) - ay, e1z = position.getZ(b) - az;
    const e2x = position.getX(c) - ax, e2y = position.getY(c) - ay, e2z = position.getZ(c) - az;
    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;
    const len = Math.hypot(nx, ny, nz);
    if (Number.isFinite(len) && len > 1e-12) {
      nx /= len; ny /= len; nz /= len;
    } else {
      nx = 0; ny = 1; nz = 0;
    }
    for (const v of [a, b, c]) {
      if (badSet.has(v) && !repaired.has(v)) {
        normal.setXYZ(v, nx, ny, nz);
        repaired.add(v);
      }
    }
  }
  for (const v of bad) {
    if (!repaired.has(v)) normal.setXYZ(v, 0, 1, 0);
  }
  normal.needsUpdate = true;
  return bad.length;
}

export type GltfCarVariant = 'g82' | 'f82' | 'x7' | 'lux' | 'muscle' | 'hyper' | 'w203' | 'mk2gti' | 'offroad';

export type PanelKind =
  | 'hood'
  | 'fenderL'
  | 'fenderR'
  | 'bumperF'
  | 'bumperR'
  | 'grilleF'
  | 'engine'
  | 'radSupport'
  | 'headlightL'
  | 'headlightR'
  | 'mirrorL'
  | 'mirrorR'
  | 'body'
  | 'doorL'
  | 'doorR'
  | 'doorRL'
  | 'doorRR'
  | 'doorGlassL'
  | 'doorGlassR'
  | 'windshield'
  | 'rearGlass'
  | 'roof'
  | 'trunk'
  | 'rear'
  | 'interior'
  | 'other';

export type RigidAnchorZone =
  | 'cabin'
  | 'headlightL'
  | 'headlightR'
  | 'mirrorL'
  | 'mirrorR'
  | 'spoiler';

export interface WheelAssemblyRecord {
  pivot: THREE.Group;
  spinGroup: THREE.Group;
  baseX: number;
  baseY: number;
  baseZ: number;
  radius: number;
  isFront: boolean;
  side: 1 | -1;
  detached: boolean;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
}

export interface RigidAnchorRecord {
  zone: RigidAnchorZone;
  group: THREE.Group;
  restPos: THREE.Vector3;
  breakable: boolean;
  detached: boolean;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
}

export interface AirbagRig {
  driverBag: THREE.Mesh;
  passengerBag: THREE.Mesh;
  sideCurtainL: THREE.Mesh;
  sideCurtainR: THREE.Mesh;
  setDeploy: (frontRatio: number, sideRatio: number) => void;
}

export interface AirbagAnchors {
  steerPos?: THREE.Vector3;
  dashPos?: THREE.Vector3;
}

export interface HazardLightRig {
  setState: (blinkOn: boolean) => void;
}

export interface HazardLightCoords {
  frontX: number;
  frontY: number;
  frontZ: number;
  rearX: number;
  rearY: number;
  rearZ: number;
}

/** Measured per-model camera anchors, car-local meters (nose +Z, ground y=0). */
export interface CarCameraAnchors {
  /** Driver eye point, derived from the measured steering wheel position. */
  eye: { x: number; y: number; z: number };
  /** Hood-mount point, just above the measured hood panel. */
  hood: { x: number; y: number; z: number };
  /** Overall body height (roof) and length, for chase framing. */
  bodyHeight: number;
  bodyLength: number;
}

export interface WiperRig {
  /** Tilt groups at the cowl pivots (children of the cabin anchor). */
  pivots: THREE.Group[];
  /** Sweep groups; rotation.z is driven by setAngle. */
  sweeps: THREE.Group[];
  /** 0 = parked along the cowl, 1 = full sweep. */
  setAngle: (angle01: number) => void;
  /** Pivot x per blade [driver, passenger], car-local metres (shader sector). */
  pivotXs: [number, number];
  /** Blade tip radius per blade [driver, passenger], metres (shader sector). */
  tipRadii: [number, number];
  /** Measured windshield bbox, car-local metres (null if not found). */
  bounds: {
    minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number;
  } | null;
}

export interface AdaptedCarRig {
  cameraAnchors: CarCameraAnchors;
  root: THREE.Group;
  bodyAssembly: THREE.Group;
  carScale: { sx: number; sy: number; sz: number };
  deformableMeshes: Array<{ mesh: THREE.Mesh; panel: PanelKind }>;
  rigidAnchors: RigidAnchorRecord[];
  wheels: WheelAssemblyRecord[];
  leftDoorPivots: THREE.Group[];
  rightDoorPivots: THREE.Group[];
  steeringWheel: THREE.Object3D | null;
  wipers: WiperRig;
  /** Active rear wing (Hyper GT only, null on every other car). */
  spoiler: ActiveSpoilerRig | null;
  /** Procedural engine/interior detail stats (Muscle Demon only). */
  detailStats: MuscleDetailStats | null;
  /** Measured hood hinge line (car-local), null when no hood panel. */
  hoodHinge: { y: number; z: number } | null;
  /** Measured trunk hinge line (front edge of lid), null when no trunk panel. */
  trunkHinge: { y: number; z: number } | null;
  /** 'tailgate' = pickup bed gate: low hinge, opens to horizontal. */
  trunkHingeMode: 'lid' | 'tailgate';
  airbags: AirbagRig;
  hazardLights: HazardLightRig;
  dashboard: LiveDashboardCluster;
  ownedMaterials: THREE.Material[];
  ownedGeometries: THREE.BufferGeometry[];
  ownedTextures: THREE.Texture[];
  dispose: () => void;
}

/**
 * Sculpts a believable automotive SRS airbag cushion (driver steering-hub pillow, rounded-rectangular
 * passenger bolster, or 4-chamber baffled side curtain) with stitched perimeter seams and fabric pleats.
 */
function buildSculptedAirbagGeo(
  shape: 'driver' | 'passenger' | 'curtain',
  radius: number,
  sx: number,
  sy: number,
  sz: number
): THREE.BufferGeometry {
  const segU = shape === 'curtain' ? 32 : 28;
  const segV = shape === 'curtain' ? 16 : 20;
  const geo = new THREE.SphereGeometry(radius, segU, segV);
  const pos = geo.getAttribute('position');

  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i);
    let y = pos.getY(i);
    let z = pos.getZ(i);
    const len = Math.max(1e-5, Math.hypot(x, y, z));
    const nx = x / len;
    const ny = y / len;
    const nz = z / len;
    const theta = Math.atan2(ny, nx);
    const radial = Math.hypot(nx, ny);

    if (shape === 'driver') {
      // Slightly octagonal-rounded pillow face + center stitched tether dimple + equatorial welt seam + rear hub collar
      const oct = 1.0 + 0.032 * Math.cos(theta * 4);
      const centerDimple = nz < 0 ? -0.18 * Math.exp(-radial * radial * 5.8) : 0;
      const pleat = Math.sin(theta * 9) * 0.032 * radial * (1 - radial * 0.4);
      // Equatorial perimeter seam pinch around nz ≈ 0
      const weltSeam = -0.045 * Math.exp(-(nz * nz) * 28.0);
      // Taper back half (+Z) slightly into steering-wheel hub collar
      const rearTaper = nz > 0.15 ? 1.0 - 0.34 * ((nz - 0.15) / 0.85) : 1.0;
      const rMod = (oct + centerDimple + pleat + weltSeam) * rearTaper;
      x *= sx * rMod;
      y *= sy * rMod;
      // Flatten front impact face like a real inflated steering-wheel cushion
      const zFlat = nz < 0 ? Math.sign(z) * Math.pow(Math.abs(nz), 0.78) * radius : z;
      z = zFlat * sz * (1.0 + centerDimple * 1.45);
    } else if (shape === 'passenger') {
      // Rounded-rectangular squircle upper-dash bolster with center fold & perimeter stitched seam
      const sq = Math.pow(Math.abs(nx), 4) + Math.pow(Math.abs(ny), 4);
      const squircleBoost = 1.0 + 0.12 * Math.min(1, sq * 1.4);
      const centerFold = nz < 0 ? -0.075 * Math.exp(-nx * nx * 18.0) * (1 - ny * ny * 0.4) : 0;
      const weltSeam = -0.04 * Math.exp(-(nz * nz) * 24.0);
      const rearTaper = nz > 0.2 ? 1.0 - 0.28 * ((nz - 0.2) / 0.8) : 1.0;
      const pleat = Math.sin(theta * 8) * 0.024 * radial;
      const rMod = (squircleBoost + centerFold + weltSeam + pleat) * rearTaper;
      x *= sx * rMod;
      y *= sy * (squircleBoost + weltSeam) * rearTaper;
      const zFlat = nz < 0 ? Math.sign(z) * Math.pow(Math.abs(nz), 0.82) * radius : z;
      z = zFlat * sz * (1.0 + centerFold * 1.2);
    } else {
      // 4-chamber vertically baffled side-curtain airbag (pinched vertical chamber dividers along Z!)
      const chamberWave = Math.abs(Math.sin(nz * Math.PI * 2.5));
      const bafflePinch = 0.62 + 0.38 * Math.pow(chamberWave, 0.55);
      const topPinch = ny > 0.3 ? 1.0 - 0.28 * ((ny - 0.3) / 0.7) : 1.0;
      x *= sx * bafflePinch * topPinch;
      y *= sy * (0.94 + 0.06 * chamberWave);
      z *= sz;
    }

    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds matte woven-nylon sculpted SRS airbags (driver steering-wheel cushion, passenger dash bolster,
 * and dual 4-chamber baffled side-curtain airbags) aligned snugly inside the car's cockpit.
 */
/**
 * Side-curtain centre height: tucked inside the roof rail, but never
 * closer than 20 cm to the measured roof peak. Low cars (Hyper GT
 * roof ~1.22 m) used to get the coupe floor of 1.07 m, so the beige
 * curtains poked through the crushed roof skin after a hard crash.
 */
export function airbagCurtainY(steerY: number, roofY?: number): number {
  const desired = Math.max(1.07, steerY + 0.29);
  if (roofY === undefined || !Number.isFinite(roofY)) return desired;
  return Math.min(desired, Math.max(steerY + 0.12, roofY - 0.20));
}

export function buildAirbagRig(
  cabinParent: THREE.Group,
  ownedGeos: THREE.BufferGeometry[],
  ownedMats: THREE.Material[],
  anchors?: AirbagAnchors,
  ownedTextures?: THREE.Texture[],
  roofY?: number
): AirbagRig {
  const textile = createAirbagTextileTextures();
  if (ownedTextures) {
    if (textile.map) ownedTextures.push(textile.map);
    if (textile.bumpMap) ownedTextures.push(textile.bumpMap);
  }

  const bagMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#dedad0'),
    map: textile.map,
    bumpMap: textile.bumpMap,
    bumpScale: 0.0085,
    roughness: 0.96,
    metalness: 0.0,
    envMapIntensity: 0.22,
  });
  ownedMats.push(bagMat);

  const xOff = cabinParent.position.x;
  const yOff = cabinParent.position.y;
  const zOff = cabinParent.position.z;

  const steerX = anchors?.steerPos ? anchors.steerPos.x : 0.34;
  const steerY = anchors?.steerPos ? anchors.steerPos.y : 0.79;
  const steerZ = anchors?.steerPos ? anchors.steerPos.z : 0.26;
  const dashZ = anchors?.dashPos ? anchors.dashPos.z : steerZ + 0.16;

  // Driver steering-wheel SRS cushion: contoured woven nylon pillow seated cleanly on the steering hub
  const driverGeo = buildSculptedAirbagGeo('driver', 0.148, 1.04, 0.98, 0.46);
  const driverBag = new THREE.Mesh(driverGeo, bagMat);
  driverBag.position.set(steerX - xOff, steerY + 0.005 - yOff, steerZ - 0.078 - zOff);
  driverBag.visible = false;
  driverBag.frustumCulled = false;
  cabinParent.add(driverBag);

  // Passenger upper-dashboard SRS cushion: rounded-rectangular dual-bolster pillow from passenger dash
  const passGeo = buildSculptedAirbagGeo('passenger', 0.174, 1.18, 0.90, 0.58);
  const passengerBag = new THREE.Mesh(passGeo, bagMat);
  const passZ = Math.max(steerZ + 0.06, Math.min(dashZ - 0.03, steerZ + 0.15));
  passengerBag.position.set(-steerX - xOff, steerY + 0.042 - yOff, passZ - zOff);
  passengerBag.visible = false;
  passengerBag.frustumCulled = false;
  cabinParent.add(passengerBag);

  // Dual 4-chamber baffled upper side-curtain airbags tucked neatly inside the left & right roof window rails
  const curtainGeo = buildSculptedAirbagGeo('curtain', 0.122, 0.15, 0.48, 1.92);
  const curtainZ = steerZ - 0.24;
  const curtainY = airbagCurtainY(steerY, roofY);

  const sideCurtainL = new THREE.Mesh(curtainGeo, bagMat);
  sideCurtainL.position.set(0.53 - xOff, curtainY - yOff, curtainZ - zOff);
  sideCurtainL.visible = false;
  sideCurtainL.frustumCulled = false;
  cabinParent.add(sideCurtainL);

  const sideCurtainR = new THREE.Mesh(curtainGeo, bagMat);
  sideCurtainR.position.set(-0.53 - xOff, curtainY - yOff, curtainZ - zOff);
  sideCurtainR.visible = false;
  sideCurtainR.frustumCulled = false;
  cabinParent.add(sideCurtainR);

  ownedGeos.push(driverGeo, passGeo, curtainGeo);

  return {
    driverBag,
    passengerBag,
    sideCurtainL,
    sideCurtainR,
    setDeploy(frontRatio: number, sideRatio: number) {
      const f = Math.max(0, Math.min(1, frontRatio));
      if (f > 0.01) {
        driverBag.visible = true;
        passengerBag.visible = true;
        const s = 0.20 + f * 0.80;
        driverBag.scale.set(s, s, 0.24 + f * 0.76);
        passengerBag.scale.set(s, s, 0.24 + f * 0.76);
      } else {
        driverBag.visible = false;
        passengerBag.visible = false;
      }

      const sd = Math.max(0, Math.min(1, sideRatio));
      if (sd > 0.01) {
        sideCurtainL.visible = true;
        sideCurtainR.visible = true;
        const sx = 0.32 + sd * 0.68;
        const sy = 0.22 + sd * 0.78;
        sideCurtainL.scale.set(sx, sy, 1);
        sideCurtainR.scale.set(sx, sy, 1);
      } else {
        sideCurtainL.visible = false;
        sideCurtainR.visible = false;
      }
    },
  };
}

/**
 * Hazard warning lights: the model's OWN turn-signal optics blink amber
 * (turnSignalAmber material assigned to the signal meshes of all three
 * models in classifyMaterial) + real front/rear amber SpotLights casting
 * orange spill onto dark pavement. No external yellow strip meshes.
 */
export function buildHazardLightRig(
  frontParentL: THREE.Group,
  rearParent: THREE.Group,
  setTurnSignal: (on: boolean) => void,
  coords?: HazardLightCoords
): HazardLightRig {
  const c = coords ?? {
    frontX: 0.69,
    frontY: 0.68,
    frontZ: 2.04,
    rearX: 0.63,
    rearY: 0.85,
    rearZ: -2.18,
  };

  // Forward- & rear-facing amber SpotLights cast warm orange spill onto dark asphalt with ZERO hotspot on hood or trunk!
  // Iteration 5 audit: kept as 2 spots. They cost a full BRDF per lit
  // fragment even at intensity 0 (forward renderer, no early-out), but
  // the alternatives all change the blink read: 1 central PointLight
  // washes roof/hood orange (light sits ~0.1-0.8 m from paint vs 2 m+
  // from asphalt), folding into headlight/taillight spots flashes the
  // white beam / red brake spill amber. Angle/distance cuts save
  // nothing (attenuation is computed, then BRDF runs regardless).
  const frontAmberLight = new THREE.SpotLight('#ff7e00', 0, 18, Math.PI * 0.48, 0.78, 1.35);
  frontAmberLight.position.set(
    0 - frontParentL.position.x,
    c.frontY - 0.05 - frontParentL.position.y,
    c.frontZ + 0.18 - frontParentL.position.z
  );
  frontAmberLight.target.position.set(
    0 - frontParentL.position.x,
    -0.5 - frontParentL.position.y,
    c.frontZ + 7.5 - frontParentL.position.z
  );
  frontParentL.add(frontAmberLight);
  frontParentL.add(frontAmberLight.target);

  const rearAmberLight = new THREE.SpotLight('#ff7600', 0, 18, Math.PI * 0.48, 0.78, 1.35);
  rearAmberLight.position.set(
    0 - rearParent.position.x,
    c.rearY - 0.12 - rearParent.position.y,
    c.rearZ - 0.18 - rearParent.position.z
  );
  rearAmberLight.target.position.set(
    0 - rearParent.position.x,
    -0.55 - rearParent.position.y,
    c.rearZ - 7.5 - rearParent.position.z
  );
  rearParent.add(rearAmberLight);
  rearParent.add(rearAmberLight.target);

  return {
    setState(blinkOn: boolean) {
      setTurnSignal(blinkOn);
      frontAmberLight.intensity = blinkOn ? 24.0 : 0;
      rearAmberLight.intensity = blinkOn ? 22.0 : 0;
    },
  };
}

// Variant/duplicate/glitched/badge nodes stripped per car model
const SKIP_PATTERNS_G82: RegExp[] = [
  /^M4_2024_caliper_F[LR]_(blue|gold|red|white)/,
  /^M4_2024_caliper_FR_yellow/,
  /^M4_2024_brakedisc_[FR]_carbon/,
  /^M4_2024_brakedisc_R(\.|$)/,
  /^M4_2024_tire_michelin/,
  /^M4_2024_LED_[LR]_(red|yellow)/,
  /^M4_2024_roof$/,
  /^M4_2024_shifter_console_A_csl/,
  /^M4_2024_fender_lettering_/,
  /^M4_2024_lettering_comp/,
  /^M4_2024_v8_/,
  /^M4_2024_unused/,
  /^M4_2024_needle_speedo/,
  // Leftover model gauges in front of the live dash screen (double
  // screen / hidden speedometer, Hugo 2026-12-24).
  /^M4_2024_dash_tach/,
  /^M4_2024_gearUI/,
];

const SKIP_PATTERNS_F82: RegExp[] = [
  /^ARm4_interior_mirror$/,
  /^ARm4_interior_mirror_forged$/,
  /^ARm4_interior_console_trim$/,
  /^ARm4_interior_console_trim_forged$/,
  /^ARm4_interior_upper_trim_black$/,
  /^ARm4_interior_upper_trim_forged$/,
  /^ARm4_interior_trim_black$/,
  /^ARm4_interior_trim_forged$/,
  /^ARm4_fender_trim_R$/,
  /^ARm4_header_i6$/,
  /^ARm4_gts_pad$/,
  // Debadged (Hugo 2026-12-24): nose/trunk logo nodes incl. their black
  // backing plates and rear badge. The model gauge needles are NOT
  // skipped: Hugo 2026-12-27, the F82 has a complete original cluster
  // (dial faces + 4 needle nodes), so no speedometer is added and the
  // original speedo/tacho needles are animated instead.
  /^ARm4_F_logo_M$/,
  /^ARm4_R_logo_M$/,
  /^ARm4_m4_badge_black$/,
];

const SKIP_PATTERNS_X7: RegExp[] = [
  // Debadged: rear lettering + M stripes node (all 4 children).
  /^inmx7m60i_lettering$/,
];

// New garage cars are pre-cleaned offline (tools/prepare_new_cars.py:
// duplicates, badges, lettering and branded textures already removed);
// these patterns are a safety net only.
const SKIP_PATTERNS_NEW: RegExp[] = [/badge/i, /logo/i, /lettering/i, /emblem/i];

function shouldSkipNode(name: string, variant: GltfCarVariant): boolean {
  const list =
    variant === 'f82'
      ? SKIP_PATTERNS_F82
      : variant === 'x7'
        ? SKIP_PATTERNS_X7
        : variant === 'g82'
          ? SKIP_PATTERNS_G82
          : SKIP_PATTERNS_NEW;
  return list.some((rx) => rx.test(name));
}

/**
 * Debadging (Hugo 2026-12-24: "enleve le logo des voitures"). Every
 * badge/logo/lettering sub-mesh is hidden at load (visible=false before
 * the deformable bake, so it leaves skinning/shadows/detachables too).
 * Audited per model: badges sit on separate panels, so hiding leaves
 * no hole; the two backing pieces that would ghost are named exactly.
 * F82 sparse interior geometry whose name merely contains "badge" is
 * NOT a logo and is excluded (re-materialised as interior trim).
 */
function isBadgeMesh(mesh: THREE.Mesh, variant: GltfCarVariant): boolean {
  const matName = (mesh.material as THREE.Material | undefined)?.name ?? '';
  if (variant === 'f82' && /^ARm4_interior_.*badge/i.test(mesh.name)) {
    return false;
  }
  if (mesh.name === 'M4_2024_grille_F_competi_M4_2024_silver_0') return true;
  if (mesh.name === 'ARm4_steer_carbon_ARm4_common_chrome_0') return true;
  if (variant === 'g82') {
    return /badge/i.test(mesh.name) || /badge/i.test(matName);
  }
  return /badge|logo|lettering|emblem/i.test(mesh.name) || /badge|logo|emblem/i.test(matName);
}

function isTireNode(name: string, variant: GltfCarVariant): boolean {
  if (variant === 'f82') return /^Object_4(\.?\d+)?$/.test(name);
  if (variant === 'x7') return /^m_m_tire_f(\.?\d+)?$/.test(name);
  if (variant === 'lux') return /^w206_tire18/.test(name);
  if (variant === 'muscle') return /^mus_tire_/.test(name);
  if (variant === 'hyper') return /^hyp_tire_/.test(name);
  if (variant === 'w203') return /^w203_tire_/.test(name);
  if (variant === 'mk2gti') return /^mk2_tire_/.test(name);
  if (variant === 'offroad') return /^rap_tire_/.test(name);
  return /^M4_2024_tire_pzero/.test(name);
}

function isBodyMeasureNode(name: string, variant: GltfCarVariant): boolean {
  if (variant === 'f82') {
    return /^ARm4_(body|bumper_F|bumper_R|fender_L|fender_R|hood|roof|trunk)$/.test(name);
  }
  if (variant === 'x7') {
    return /^inmx7m60i_(bodyshell|f_bump1|r_bump1|fender_l|fender_r|hood|tailgate|misc_a)$/.test(name);
  }
  if (variant === 'lux') {
    return /^w206_(body_sedan|bumper_F|bumper_R|fender_L|fender_R|hood|trunk_sedan)$/.test(name);
  }
  if (variant === 'muscle') {
    return /^mus_(body|body_side|bumper_F|bumper_R|hood|trunk|roof)$/.test(name);
  }
  if (variant === 'hyper') {
    return /^hyp_(body_front|body_shell|body_side|body_fender|body_carbon|body_base|body_metal)$/.test(name);
  }
  if (variant === 'w203') {
    return /^w203_(body|bumper_f|bumper_r|fender_l|fender_r|hood|trunk)$/.test(name);
  }
  if (variant === 'mk2gti') {
    return /^mk2_(body|bodykit|bumper_f|bumper_r|fender_l|fender_r|hood|tailgate)$/.test(name);
  }
  if (variant === 'offroad') {
    // Antenna, tow hitch and door mirrors excluded from the measure.
    return /^rap_(bodyshell|bumper_f|tailgate)$/.test(name);
  }
  return /^M4_2024_(body|bumper_F|bumper_R|fender_|hood|roof_carbon)/.test(name);
}

function classifyPanel(nodeName: string, variant: GltfCarVariant, centerX = 0): PanelKind {
  if (variant === 'f82') {
    if (/^ARm4_(hood|F_logo_M)$/.test(nodeName)) return 'hood';
    if (/^ARm4_(fender_L|dender_trim_L|mudflaps_F_L)/.test(nodeName)) return 'fenderL';
    if (/^ARm4_(fender_R|fender_trim_R|mudflaps_F_R)/.test(nodeName)) return 'fenderR';
    if (/^ARm4_(bumper_F|splitter_street_carbon|canards_carbon)/.test(nodeName)) return 'bumperF';
    if (/^ARm4_grille_carbon/.test(nodeName)) return 'grilleF';
    if (/^ARm4_bumper_Support/.test(nodeName)) return 'radSupport';
    if (
      /^ARm4_(engine|enginebay|engine_i6|header_i6|transmission|transfercase|subframe_F|strut_F|steeringbox|swaybar_F|lowerarm_F|tierod_F|hub_F|halfshaft_F|diff_F|driveshaft)/.test(
        nodeName
      )
    ) {
      return 'engine';
    }
    if (/^ARm4_(headlight_L|headlightglass_L)/.test(nodeName)) return 'headlightL';
    if (/^ARm4_(headlight_R|headlightglass_R)/.test(nodeName)) return 'headlightR';
    if (/^ARm4_mirror_L/.test(nodeName)) return 'mirrorL';
    if (/^ARm4_mirror_R/.test(nodeName)) return 'mirrorR';
    if (/^ARm4_doorglass_L/.test(nodeName)) return 'doorGlassL';
    if (/^ARm4_doorglass_R/.test(nodeName)) return 'doorGlassR';
    if (/^ARm4_(door_L|doorpanel_L)/.test(nodeName)) return 'doorL';
    if (/^ARm4_(door_R|doorpanel_R)/.test(nodeName)) return 'doorR';
    if (/^ARm4_windshield$/.test(nodeName)) return 'windshield';
    if (/^ARm4_(sideglass_|backlight_)/.test(nodeName)) return 'rearGlass';
    if (/^ARm4_roof$/.test(nodeName)) return 'roof';
    if (/^ARm4_(trunk$|trunklight_|lip_carbon|R_logo_M|m4_badge_black)/.test(nodeName)) return 'trunk';
    if (/^ARm4_(bumper_R|rear_diffuser)/.test(nodeName)) return 'bumperR';
    if (/^ARm4_(body$|underbody|skirt_race|ariel|mudflaps_R)/.test(nodeName)) return 'body';
    if (
      /^ARm4_(taillight|exhaust|subframe_R|shock_R|spring_R|lowerarm_R|upperarm_R|halfshaft_R|diff$|heatshield)/.test(
        nodeName
      )
    ) {
      return 'rear';
    }
    return 'interior';
  }

  if (variant === 'x7') {
    if (/^inmx7m60i_hood$/.test(nodeName)) return 'hood';
    if (/^inmx7m60i_fender_l$/.test(nodeName)) return 'fenderL';
    if (/^inmx7m60i_fender_r$/.test(nodeName)) return 'fenderR';
    if (/^inmx7m60i_f_bump1$/.test(nodeName)) return 'bumperF';
    if (/^inmx7m60i_f_grille$/.test(nodeName)) return 'grilleF';
    if (/^inmx7m60i_(radsupport|radiator|intercooler|bumperbar_F)$/.test(nodeName)) return 'radSupport';
    if (
      /^inmx7m60i_(subframe_F|transmission|transfercase|strut_F|hub_F|halfshaft_F|lowerarm_F|tierod_F|diff_F|swaybar_F|steeringbox|driveshaft_F|engine_undertray)/.test(
        nodeName
      )
    ) {
      return 'engine';
    }
    if (/^inmx7m60i_(headlights1|headlightglass)/.test(nodeName)) {
      return centerX >= 0 ? 'headlightL' : 'headlightR';
    }
    if (/^inmx7m60i_doorfl$/.test(nodeName)) return 'doorL';
    if (/^inmx7m60i_doorfr$/.test(nodeName)) return 'doorR';
    if (/^inmx7m60i_doorrl$/.test(nodeName)) return 'doorRL';
    if (/^inmx7m60i_doorrr$/.test(nodeName)) return 'doorRR';
    if (/^inmx7m60i_windscreen$/.test(nodeName)) return 'windshield';
    if (/^inmx7m60i_(window_lm|window_rm|gateglass)$/.test(nodeName)) return 'rearGlass';
    if (/^inmx7m60i_misc_a$/.test(nodeName)) return 'roof';
    if (/^inmx7m60i_(tailgate|tailgatelights|lettering)$/.test(nodeName)) return 'trunk';
    if (/^inmx7m60i_r_bump1$/.test(nodeName)) return 'bumperR';
    if (/^inmx7m60i_(bodyshell|chassis|body2|tubs)/.test(nodeName)) return 'body';
    // Note: inmx7m60i_engineblock(.001) in this GLB are rear exhaust tips at z ~ -2.15m!
    if (
      /^inmx7m60i_(engineblock|exhaust|ltaillight|rtaillight|ltailglass|rtailglass|subframe_R|hub_R|shock_R|spring_R|lowerarm_R|upperarm_R|tierod_R|halfshaft_R|swaybar_R|diff$|driveshaft$|heatshield|fueltank)/.test(
        nodeName
      )
    ) {
      return 'rear';
    }
    return 'interior';
  }

  if (variant === 'lux') {
    if (/^w206_hood$/.test(nodeName)) return 'hood';
    if (/^w206_fender_L$/.test(nodeName)) return 'fenderL';
    if (/^w206_fender_R$/.test(nodeName)) return 'fenderR';
    if (/^w206_bumper_F$/.test(nodeName)) return 'bumperF';
    if (/^w206_(radiator|radsupport|intercooler|bumperbar_F)/.test(nodeName)) return 'radSupport';
    if (/^w206_(engine|header|intake|icpipe|radtube|strut_F|subframe_F|steeringbox|swaybar_F|lowerarm_F|tierod_F|hub_F|halfshaft_F|diff_F|driveshaft_F|transfercase|transmission)/.test(nodeName)) return 'engine';
    if (/^w206_headlight_L/.test(nodeName)) return 'headlightL';
    if (/^w206_headlight_R/.test(nodeName)) return 'headlightR';
    if (/^w206_mirror_L$/.test(nodeName)) return 'mirrorL';
    if (/^w206_mirror_R$/.test(nodeName)) return 'mirrorR';
    if (/^w206_doorglass_FL$/.test(nodeName)) return 'doorGlassL';
    if (/^w206_doorglass_FR$/.test(nodeName)) return 'doorGlassR';
    if (/^w206_(door_FL|doorpanel_FL)$/.test(nodeName)) return 'doorL';
    if (/^w206_(door_FR|doorpanel_FR)$/.test(nodeName)) return 'doorR';
    if (/^w206_(door_RL_sedan|doorpanel_RL|doorglass_RL_sedan)$/.test(nodeName)) return 'doorRL';
    if (/^w206_(door_RR_sedan|doorpanel_RR|doorglass_RR_sedan)$/.test(nodeName)) return 'doorRR';
    if (/^w206_windshield$/.test(nodeName)) return 'windshield';
    if (/^w206_rearglass_sedan$/.test(nodeName)) return 'rearGlass';
    if (/^w206_roof_panoramic$/.test(nodeName)) return 'roof';
    if (/^w206_(trunk_sedan|tailgatelight_|tailgatelightglass_|chmsl_sedan)/.test(nodeName)) return 'trunk';
    if (/^w206_bumper_R$/.test(nodeName)) return 'bumperR';
    if (/^w206_(body_sedan|sideskirts|underbody|tubs)/.test(nodeName)) return 'body';
    if (/^w206_(taillight|exhaust|subframe_R|shock_R|spring_R|lowerarm_R|upperarm_R|halfshaft_R|diff$|heatshield|fueltank|swaybar_R|tierod_R|hub_R|driveshaft$)/.test(nodeName)) return 'rear';
    return 'interior';
  }

  if (variant === 'w203') {
    if (/^w203_hood$/.test(nodeName)) return 'hood';
    if (/^w203_fender_l$/.test(nodeName)) return 'fenderL';
    if (/^w203_fender_r$/.test(nodeName)) return 'fenderR';
    if (/^w203_bumper_f$/.test(nodeName)) return 'bumperF';
    if (/^w203_(subframe_f|strut_r|swaybar_r|lowerarm_r|trailingarm_r|hub_r|wires_r|subframe_r)$/.test(nodeName)) return 'engine';
    if (/^w203_(headlight_l|headlightglass_l)$/.test(nodeName)) return 'headlightL';
    if (/^w203_(headlight_r|headlightglass_r)$/.test(nodeName)) return 'headlightR';
    if (/^w203_mirror_l$/.test(nodeName)) return 'mirrorL';
    if (/^w203_mirror_r$/.test(nodeName)) return 'mirrorR';
    if (/^w203_doorglass_fl$/.test(nodeName)) return 'doorGlassL';
    if (/^w203_doorglass_fr$/.test(nodeName)) return 'doorGlassR';
    if (/^w203_door_fl$/.test(nodeName)) return 'doorL';
    if (/^w203_door_fr$/.test(nodeName)) return 'doorR';
    if (/^w203_(door_rl|doorglass_rl)$/.test(nodeName)) return 'doorRL';
    if (/^w203_(door_rr|doorglass_rr)$/.test(nodeName)) return 'doorRR';
    if (/^w203_windshield$/.test(nodeName)) return 'windshield';
    if (/^w203_backlight$/.test(nodeName)) return 'rearGlass';
    if (/^w203_(trunk|spoiler)$/.test(nodeName)) return 'trunk';
    if (/^w203_bumper_r$/.test(nodeName)) return 'bumperR';
    if (/^w203_(body|side_trim)$/.test(nodeName)) return 'body';
    if (/^w203_(taillight|taillightcover)/.test(nodeName)) return 'rear';
    return 'interior';
  }

  if (variant === 'mk2gti') {
    if (/^mk2_hood$/.test(nodeName)) return 'hood';
    if (/^mk2_fender_l$/.test(nodeName)) return 'fenderL';
    if (/^mk2_fender_r$/.test(nodeName)) return 'fenderR';
    if (/^mk2_(bumper_f|lip_f|bumpersignal_[lr])$/.test(nodeName)) return 'bumperF';
    if (/^mk2_fascia$/.test(nodeName)) return 'grilleF';
    if (/^mk2_(engine|header|transmission|radiator|radhose|engbay|subframe_f|coilover_f|hub_f[lr]|halfshaft_[lr]|steeringrack|tierod|strut_bar|lowerarm_f|upperarm_f|swaybar_f)$/.test(nodeName)) return 'engine';
    if (/^mk2_(headlight_l|headlightglass_l)$/.test(nodeName)) return 'headlightL';
    if (/^mk2_(headlight_r|headlightglass_r)$/.test(nodeName)) return 'headlightR';
    if (/^mk2_mirror_l$/.test(nodeName)) return 'mirrorL';
    if (/^mk2_mirror_r$/.test(nodeName)) return 'mirrorR';
    if (/^mk2_doorglass_l$/.test(nodeName)) return 'doorGlassL';
    if (/^mk2_doorglass_r$/.test(nodeName)) return 'doorGlassR';
    if (/^mk2_door_l$/.test(nodeName)) return 'doorL';
    if (/^mk2_door_r$/.test(nodeName)) return 'doorR';
    if (/^mk2_(door_rl|doorglass_rl)$/.test(nodeName)) return 'doorRL';
    if (/^mk2_(door_rr|doorglass_rr)$/.test(nodeName)) return 'doorRR';
    if (/^mk2_windshield$/.test(nodeName)) return 'windshield';
    if (/^mk2_tailgateglass$/.test(nodeName)) return 'rearGlass';
    if (/^mk2_(roof|sunroof)$/.test(nodeName)) return 'roof';
    if (/^mk2_(tailgate|spoiler)$/.test(nodeName)) return 'trunk';
    if (/^mk2_bumper_r$/.test(nodeName)) return 'bumperR';
    if (/^mk2_(body|bodykit|chassis)$/.test(nodeName)) return 'body';
    if (/^mk2_(taillight|taillightframe|rear_panel|exhaust|exhausttip|coilover_r|hub_r|lowerarm_r|upperarm_r|subframe_r|swaybar_r)/.test(nodeName)) return 'rear';
    return 'interior';
  }

  if (variant === 'offroad') {
    if (/^rap_hood$/.test(nodeName)) return 'hood';
    if (/^rap_bumper_f$/.test(nodeName)) return 'bumperF';
    if (/^rap_(headlight_l|indicator_lf)$/.test(nodeName)) return 'headlightL';
    if (/^rap_(headlight_r|indicator_rf)$/.test(nodeName)) return 'headlightR';
    if (/^rap_door_fl$/.test(nodeName)) return 'doorL';
    if (/^rap_door_fr$/.test(nodeName)) return 'doorR';
    if (/^rap_door_rl$/.test(nodeName)) return 'doorRL';
    if (/^rap_door_rr$/.test(nodeName)) return 'doorRR';
    if (/^rap_windshield$/.test(nodeName)) return 'windshield';
    if (/^rap_rear_glass$/.test(nodeName)) return 'rearGlass';
    if (/^rap_tailgate$/.test(nodeName)) return 'trunk';
    if (/^rap_grille/.test(nodeName)) return 'grilleF';
    if (/^rap_(taillight|indicator_l[fr]|indicator_r[fr]|brakelight|reversinglight|exhaust)/.test(nodeName)) return 'rear';
    if (/^rap_(bodyshell|body_misc|running_boards|tow_hitch|antenna|suspension|chassis|skid_plate|spare)$/.test(nodeName)) return 'body';
    return 'interior';
  }

  if (variant === 'muscle') {
    if (/^mus_hood$/.test(nodeName)) return 'hood';
    if (/^mus_bumper_F/.test(nodeName)) return 'bumperF';
    if (/^mus_grille/.test(nodeName)) return 'grilleF';
    if (/^mus_(headlight|signal_F)_L$/.test(nodeName)) return 'headlightL';
    if (/^mus_(headlight|signal_F)_R$/.test(nodeName)) return 'headlightR';
    if (/^mus_mirror(_glass)?_L$/.test(nodeName)) return 'mirrorL';
    if (/^mus_mirror(_glass)?_R$/.test(nodeName)) return 'mirrorR';
    if (/^mus_door_L$/.test(nodeName)) return 'doorL';
    if (/^mus_door_R$/.test(nodeName)) return 'doorR';
    if (/^mus_windshield$/.test(nodeName)) return 'windshield';
    if (/^mus_(sideglass|rearglass)/.test(nodeName)) return 'rearGlass';
    if (/^mus_roof$/.test(nodeName)) return 'roof';
    if (/^mus_(trunk|spoiler)/.test(nodeName)) return 'trunk';
    if (/^mus_bumper_R$/.test(nodeName)) return 'bumperR';
    if (/^mus_(body|body_side|underbody|floor)/.test(nodeName)) return 'body';
    if (/^mus_(taillight|reflector|exhaust|rear_panel)/.test(nodeName)) return 'rear';
    return 'interior';
  }

  if (variant === 'hyper') {
    if (/^hyp_grille_F$/.test(nodeName)) return 'grilleF';
    if (/^hyp_(headlightglass_L|light_optic_FL|light_low_FL)$/.test(nodeName)) return 'headlightL';
    if (/^hyp_(headlightglass_R|light_optic_FR|light_low_FR)$/.test(nodeName)) return 'headlightR';
    if (/^hyp_mirror_L$/.test(nodeName)) return 'mirrorL';
    if (/^hyp_mirror_R$/.test(nodeName)) return 'mirrorR';
    if (/^hyp_windshield$/.test(nodeName)) return 'windshield';
    if (/^hyp_sideglass/.test(nodeName)) return 'rearGlass';
    if (/^hyp_spoiler$/.test(nodeName)) return 'trunk';
    if (/^hyp_(body|underbody|sill|trim)/.test(nodeName)) return 'body';
    if (/^hyp_(taillight|light_optic_R|light_low_R|exhaust)/.test(nodeName)) return 'rear';
    return 'interior';
  }

  // Default: 2024 BMW M4 G82
  if (/^M4_2024_hood$/.test(nodeName)) return 'hood';
  if (/^M4_2024_fender_L/.test(nodeName) || /^M4_2024_fender_lettering_L/.test(nodeName)) return 'fenderL';
  if (/^M4_2024_fender_R/.test(nodeName) || /^M4_2024_fender_lettering_R/.test(nodeName)) return 'fenderR';
  if (/^M4_2024_bumper_F$/.test(nodeName)) return 'bumperF';
  if (/^M4_2024_grille_F/.test(nodeName)) return 'grilleF';
  if (/^M4_2024_(radiator|radfan|radsupport|bumperbar_F|intercooler)/.test(nodeName)) {
    return 'radSupport';
  }
  if (
    /^M4_2024_(engine|enginebay|enginecover|intake|strutbrace_F|strut_F|subframe_F|steeringbox|swaybar_F|swaybar_links_F|lowerarm_F|tierod_F|hub_F|halfshaft_F|diff_F|driveshaft_F)/.test(
      nodeName
    )
  ) {
    return 'engine';
  }
  if (/^M4_2024_(headlight|LED_)/.test(nodeName)) {
    if (/_R(\b|_|\.)/.test(nodeName)) return 'headlightR';
    if (/_L(\b|_|\.)/.test(nodeName)) return 'headlightL';
    return 'headlightL';
  }
  if (/^M4_2024_mirror_R/.test(nodeName)) return 'mirrorR';
  if (/^M4_2024_mirror_L/.test(nodeName)) return 'mirrorL';
  if (/^M4_2024_body$|^M4_2024_body_ground$|^M4_2024_sideskirt$|^M4_2024_fenderint$|^M4_2024_tubs$|^M4_2024_undertray$/.test(nodeName)) {
    return 'body';
  }
  if (/^M4_2024_doorglass_FL/.test(nodeName)) return 'doorGlassL';
  if (/^M4_2024_doorglass_FR/.test(nodeName)) return 'doorGlassR';
  if (/^M4_2024_(door_FL|doorpanel_FL)/.test(nodeName)) return 'doorL';
  if (/^M4_2024_(door_FR|doorpanel_FR)/.test(nodeName)) return 'doorR';
  if (/^M4_2024_windshield$/.test(nodeName)) return 'windshield';
  if (/^M4_2024_(backlight|rearwindow|glass_R|quarterglass|sideglass_)/.test(nodeName)) return 'rearGlass';
  if (/^M4_2024_roof_carbon$/.test(nodeName)) return 'roof';
  if (/^M4_2024_trunk/.test(nodeName)) return 'trunk';
  if (/^M4_2024_bumper_R/.test(nodeName)) return 'bumperR';
  if (/^M4_2024_(diffuser|reinforcement_R|taillight|exhaust|subframe_R|strut_R|lowerarm_R|diff_R|halfshaft_R)/.test(nodeName)) {
    return 'rear';
  }
  return 'interior';
}

type AttachmentRole = 'wheelSpin' | 'wheelCaliper' | 'wheelBrakeAssembly' | 'doorL' | 'doorR' | 'doorRL' | 'doorRR' | 'steer' | 'body';

function classifyAttachmentRole(nodeName: string, variant: GltfCarVariant): AttachmentRole {
  if (variant === 'f82') {
    if (/^(Object_4|ARm4_vt_wheel)(\.?\d+)?$/.test(nodeName)) return 'wheelSpin';
    if (/^amdb11_brakedisc_FR/.test(nodeName)) return 'wheelBrakeAssembly';
    if (/^ARm4_(door_L|doorglass_L|doorpanel_L)/.test(nodeName)) return 'doorL';
    if (/^ARm4_(door_R|doorglass_R|doorpanel_R)/.test(nodeName)) return 'doorR';
    if (/^ARm4_steer_carbon$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'x7') {
    if (/^(m_m_tire_f|inmx7m60i_wheel)(\.?\d+)?$/.test(nodeName)) return 'wheelSpin';
    if (/^inmx7m60i_doorfl$/.test(nodeName)) return 'doorL';
    if (/^inmx7m60i_doorfr$/.test(nodeName)) return 'doorR';
    if (/^inmx7m60i_doorrl$/.test(nodeName)) return 'doorRL';
    if (/^inmx7m60i_doorrr$/.test(nodeName)) return 'doorRR';
    if (/^inmx7m60i_steeringwheel$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'lux') {
    if (/^w206_(tire18|wheel_18x9)/.test(nodeName)) return 'wheelSpin';
    if (/^w206_(door_FL|doorpanel_FL|doorglass_FL)$/.test(nodeName)) return 'doorL';
    if (/^w206_(door_FR|doorpanel_FR|doorglass_FR)$/.test(nodeName)) return 'doorR';
    if (/^w206_(door_RL_sedan|doorpanel_RL|doorglass_RL_sedan)$/.test(nodeName)) return 'doorRL';
    if (/^w206_(door_RR_sedan|doorpanel_RR|doorglass_RR_sedan)$/.test(nodeName)) return 'doorRR';
    if (/^w206_steer$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'w203') {
    if (/^w203_(tire|rim)_/.test(nodeName)) return 'wheelSpin';
    if (/^w203_(door_fl|doorglass_fl)$/.test(nodeName)) return 'doorL';
    if (/^w203_(door_fr|doorglass_fr)$/.test(nodeName)) return 'doorR';
    if (/^w203_(door_rl|doorglass_rl)$/.test(nodeName)) return 'doorRL';
    if (/^w203_(door_rr|doorglass_rr)$/.test(nodeName)) return 'doorRR';
    if (/^w203_steer$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'mk2gti') {
    if (/^mk2_(tire|rim)_/.test(nodeName)) return 'wheelSpin';
    if (/^mk2_(door_l|doorglass_l)$/.test(nodeName)) return 'doorL';
    if (/^mk2_(door_r|doorglass_r)$/.test(nodeName)) return 'doorR';
    if (/^mk2_(door_rl|doorglass_rl)$/.test(nodeName)) return 'doorRL';
    if (/^mk2_(door_rr|doorglass_rr)$/.test(nodeName)) return 'doorRR';
    if (/^mk2_steer$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'offroad') {
    if (/^rap_(tire|rim)_/.test(nodeName)) return 'wheelSpin';
    if (/^rap_door_fl$/.test(nodeName)) return 'doorL';
    if (/^rap_door_fr$/.test(nodeName)) return 'doorR';
    if (/^rap_door_rl$/.test(nodeName)) return 'doorRL';
    if (/^rap_door_rr$/.test(nodeName)) return 'doorRR';
    if (/^rap_steer$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (variant === 'muscle') {
    if (/^mus_(tire|wheel|brakedisk)_/.test(nodeName)) return 'wheelSpin';
    if (/^mus_caliper_/.test(nodeName)) return 'wheelCaliper';
    if (/^mus_door_L$/.test(nodeName)) return 'doorL';
    if (/^mus_door_R$/.test(nodeName)) return 'doorR';
    return 'body';
  }
  if (variant === 'hyper') {
    if (/^hyp_(tire|wheel|hub|brakedisk)/.test(nodeName)) return 'wheelSpin';
    if (/^hyp_caliper_/.test(nodeName)) return 'wheelCaliper';
    if (/^hyp_steer$/.test(nodeName)) return 'steer';
    return 'body';
  }
  if (/^M4_2024_(wheels_m_black|tire_pzero|brakedisc_F)/.test(nodeName)) return 'wheelSpin';
  if (/^M4_2024_caliper_FL_yellow/.test(nodeName)) return 'wheelCaliper';
  if (/^M4_2024_(door_FL|doorglass_FL|doorpanel_FL)/.test(nodeName)) return 'doorL';
  if (/^M4_2024_(door_FR|doorglass_FR|doorpanel_FR)/.test(nodeName)) return 'doorR';
  if (/^M4_2024_steer_comp/.test(nodeName)) return 'steer';
  return 'body';
}

function applyPlanarWindshieldUVs(mesh: THREE.Mesh): void {
  const pos = mesh.geometry.getAttribute('position');
  if (!pos) return;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  if (!bb) return;
  const dx = Math.max(1e-4, bb.max.x - bb.min.x);
  const dy = Math.max(1e-4, bb.max.y - bb.min.y);
  const dz = Math.max(1e-4, bb.max.z - bb.min.z);
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const px = (pos.getX(i) - bb.min.x) / dx;
    const py = (pos.getY(i) - bb.min.y) / dy;
    const pz = (pos.getZ(i) - bb.min.z) / dz;
    uvs[i * 2] = px;
    uvs[i * 2 + 1] = dy >= dz ? py : pz;
  }
  mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

/**
 * Projects clean driver-facing [0..1] UVs onto a baked car-space dashboard display mesh
 * (+X is driver-left => u=0, -X is driver-right => u=1, +Y is screen-top => v=1).
 */
function applyDriverFacingDashboardUVs(mesh: THREE.Mesh, curvedScreen = false): void {
  const pos = mesh.geometry.getAttribute('position');
  if (!pos) return;
  mesh.geometry.computeBoundingBox();
  const bb = mesh.geometry.boundingBox;
  if (!bb) return;
  const dx = Math.max(1e-4, bb.max.x - bb.min.x);
  const dy = Math.max(1e-4, bb.max.y - bb.min.y);
  // Curved/raked screens (G82/X7 combined dash): v from y alone
  // compresses the texture where the surface runs mostly in z.
  // Project (y,z) onto its principal axis (PCA) so v follows surface
  // arc length instead; flat synthetic planes keep the plain y-v.
  let axisY = 1;
  let axisZ = 0;
  let projMin = bb.min.y;
  let projSpan = dy;
  if (curvedScreen && pos.count > 2) {
    let my = 0;
    let mz = 0;
    for (let i = 0; i < pos.count; i++) {
      my += pos.getY(i);
      mz += pos.getZ(i);
    }
    my /= pos.count;
    mz /= pos.count;
    let syy = 0;
    let szz = 0;
    let syz = 0;
    for (let i = 0; i < pos.count; i++) {
      const ey = pos.getY(i) - my;
      const ez = pos.getZ(i) - mz;
      syy += ey * ey;
      szz += ez * ez;
      syz += ey * ez;
    }
    // Principal eigenvector of the 2x2 covariance (closed form).
    const theta = 0.5 * Math.atan2(2 * syz, syy - szz);
    axisY = Math.cos(theta);
    axisZ = Math.sin(theta);
    if (axisY < 0) {
      axisY = -axisY;
      axisZ = -axisZ;
    }
    projMin = Infinity;
    let projMax = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const p = pos.getY(i) * axisY + pos.getZ(i) * axisZ;
      if (p < projMin) projMin = p;
      if (p > projMax) projMax = p;
    }
    projSpan = Math.max(1e-4, projMax - projMin);
  }
  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const u = (bb.max.x - pos.getX(i)) / dx;
    const v = curvedScreen
      ? (pos.getY(i) * axisY + pos.getZ(i) * axisZ - projMin) / projSpan
      : (pos.getY(i) - bb.min.y) / dy;
    uvs[i * 2] = Math.max(0, Math.min(1, u));
    uvs[i * 2 + 1] = Math.max(0, Math.min(1, v));
  }
  mesh.geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
}

function createSideTintedGlass(ownedMaterials: THREE.Material[], opacity = 0.30): THREE.MeshStandardMaterial {
  // Standard, not Physical (iteration 5): base dielectric lobe at
  // roughness 0.016 already mirrors the sky; clearcoat was a second
  // lobe x ~10 lights for the same highlight. See materials.ts.
  const sideGlass = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#283a42'),
    metalness: 0.0,
    roughness: 0.016,
    transparent: true,
    opacity: Math.min(0.32, opacity),
    depthWrite: false,
    envMapIntensity: 0.85,
    side: THREE.DoubleSide,
  });
  applyAutomotiveGlassFresnel(sideGlass, 0.16, 0.52);
  ownedMaterials.push(sideGlass);
  return sideGlass;
}

/**
 * Shared procedural BeamNG-grade performance tire material evaluated in wheel-local coordinates
 * (all 3 models share local X = wheel axle, YZ = wheel radius): sculpted Michelin-style tread channels,
 * diagonal shoulder blocks, molded concentric sidewall ribs, perimeter shoulder lugs, and satin sidewall markings.
 */
function createPerformanceTireMaterial(
  ownedMaterials: THREE.Material[],
  tireRadius = 0.35,
  tireHalfW = 0.14
): THREE.MeshStandardMaterial {
  const rStr = Math.max(0.25, tireRadius).toFixed(4);
  const wStr = Math.max(0.09, tireHalfW).toFixed(4);
  const tireMat = new THREE.MeshStandardMaterial({
    // Dusty warm-dark rubber (shader below paints the tread/sidewall tones)
    color: new THREE.Color('#211e1b'),
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.3,
  });
  tireMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTireSnow = TIRE_SNOW_UNIFORM;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTireLocalPos;
        varying vec3 vTireLocalNorm;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vTireLocalPos = position;
        vTireLocalNorm = normalize(objectNormal);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTireSnow;
        varying vec3 vTireLocalPos;
        varying vec3 vTireLocalNorm;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 tN = normalize(vTireLocalNorm);
        float tRad = length(vTireLocalPos.yz) / ${rStr};
        float tU = clamp(vTireLocalPos.x / ${wStr}, -1.0, 1.0);
        float tAng = atan(vTireLocalPos.y, vTireLocalPos.z);
        float isSidewall = smoothstep(0.46, 0.68, abs(tN.x));

        // 1. Sculpted asymmetric performance tread (4 deep rain channels + angled shoulder/center sipes)
        float g1 = smoothstep(0.068, 0.022, abs(abs(tU) - 0.22));
        float g2 = smoothstep(0.072, 0.024, abs(abs(tU) - 0.56));
        float longGroove = max(g1, g2);
        float sipePhase = tAng * 44.0 + sign(tU) * abs(tU) * 6.8;
        float sipeGroove = smoothstep(0.84, 0.96, sin(sipePhase)) * smoothstep(0.10, 0.28, abs(tU));
        float centerSipe = smoothstep(0.88, 0.98, sin(tAng * 44.0 - tU * 9.0)) * (1.0 - smoothstep(0.12, 0.22, abs(tU)));
        float treadCut = clamp(max(longGroove, max(sipeGroove * 0.78, centerSipe * 0.65)), 0.0, 1.0);
        vec3 treadRubber = mix(vec3(0.058, 0.054, 0.049), vec3(0.013, 0.012, 0.011), treadCut);

        // 2. Molded tire sidewall: rim-protector bead, concentric satin ribs, shoulder lugs & embossed markings
        float beadRing = smoothstep(0.018, 0.005, abs(tRad - 0.73)) + smoothstep(0.016, 0.004, abs(tRad - 0.78));
        float shoulderRib = smoothstep(0.018, 0.005, abs(tRad - 0.93));
        float shoulderLug = smoothstep(0.91, 0.985, tRad) * smoothstep(0.15, 0.75, sin(tAng * 56.0));
        float velvetBand = smoothstep(0.78, 0.81, tRad) * (1.0 - smoothstep(0.89, 0.92, tRad));
        // Subtle radial embossed sidewall markings in 4 quadrants around the velvet band
        float quadArc = smoothstep(0.12, 0.45, abs(sin(tAng * 2.0)));
        float letterTicks = smoothstep(0.55, 0.92, sin(tAng * 124.0)) * smoothstep(0.825, 0.842, tRad) * (1.0 - smoothstep(0.865, 0.882, tRad)) * quadArc;
        vec3 sideRubber = vec3(0.042, 0.040, 0.037);
        sideRubber = mix(sideRubber, vec3(0.026, 0.024, 0.022), velvetBand * 0.65);
        sideRubber += vec3(0.030, 0.028, 0.025) * clamp(beadRing * 0.75 + shoulderRib * 0.75 + shoulderLug * 0.55, 0.0, 1.0);
        sideRubber += vec3(0.052, 0.049, 0.045) * letterTicks;

        diffuseColor.rgb = mix(treadRubber, sideRubber, isSidewall);
        if (uTireSnow > 0.01) {
          // Snow packs into the tread grooves first, then dusts the
          // tread blocks and the sidewall shoulder.
          // Slightly stronger pack (Mac playtest: snowy wheels barely
          // read) at the SAME slow accumulation amount: tread blocks
          // and the sidewall shoulder whiten more, grooves stay packed.
          float snowPack = uTireSnow * (
            treadCut * (1.0 - isSidewall) * 0.98 +
            (1.0 - isSidewall) * 0.55 +
            isSidewall * smoothstep(0.60, 0.98, tRad) * 0.62
          );
          diffuseColor.rgb = mix(
            diffuseColor.rgb, vec3(0.87, 0.90, 0.93), clamp(snowPack, 0.0, 0.96));
        }`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec3 tn2 = normalize(vTireLocalNorm);
          float tr2 = length(vTireLocalPos.yz) / ${rStr};
          float tu2 = clamp(vTireLocalPos.x / ${wStr}, -1.0, 1.0);
          float ta2 = atan(vTireLocalPos.y, vTireLocalPos.z);
          float isSw2 = smoothstep(0.46, 0.68, abs(tn2.x));
          float bumpA = isSw2 > 0.5
            ? (cos(ta2 * 56.0) * smoothstep(0.90, 0.98, tr2) * 0.22 + sin((tr2 - 0.75) * 95.0) * 0.08)
            : (cos(ta2 * 44.0 + sign(tu2) * abs(tu2) * 6.8) * 0.26);
          float bumpB = isSw2 > 0.5
            ? (sin((tr2 - 0.85) * 140.0) * 0.10)
            : (sin(tu2 * 22.0) * 0.20);
          vec3 refUp = abs(normal.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
          vec3 tTan1 = normalize(cross(refUp, normal));
          vec3 tTan2 = cross(normal, tTan1);
          normal = normalize(normal + tTan1 * bumpA + tTan2 * bumpB);
        }`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        float isSwR = smoothstep(0.46, 0.68, abs(normalize(vTireLocalNorm).x));
        roughnessFactor = mix(0.92, 0.88, isSwR);`
      );
  };
  tireMat.customProgramCacheKey = () => `perf-tire-sculpted-snow-${rStr}-${wStr}`;
  ownedMaterials.push(tireMat);
  return tireMat;
}

function upgradeGltfMaterial(
  mesh: THREE.Mesh,
  nodeName: string,
  role: AttachmentRole,
  variant: GltfCarVariant,
  materials: CarMaterials,
  ownedMaterials: THREE.Material[],
  ownedTextures: THREE.Texture[],
  maxAniso: number,
  dashboardMat: THREE.MeshStandardMaterial,
  centerScreenMat: THREE.MeshStandardMaterial,
  combinedDashMat: THREE.MeshStandardMaterial,
  dashboardMeshes: Set<THREE.Mesh>,
  sharedTireMat: THREE.MeshStandardMaterial,
  sharedSideGlassMat: THREE.MeshStandardMaterial,
  sharedAlumMat: THREE.MeshStandardMaterial,
  sharedAlcantaraMat: THREE.MeshStandardMaterial,
  sharedStitchMat: THREE.MeshStandardMaterial,
  sharedLaserBlueMat: THREE.MeshStandardMaterial
): void {
  const srcMat = mesh.material as THREE.MeshStandardMaterial | undefined;
  const matName = srcMat?.name ?? '';

  if (variant === 'f82') {
    // 0. Reflective side & interior mirrors + live center infotainment display
    if (matName === 'mirror' || /_mirror_0$/i.test(mesh.name)) {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (matName === 'etkc_screen' || /etkc_screen/i.test(mesh.name)) {
      // Hugo 2026-12-31 (evening): no speedometer/screen in any car
      // except the Demon. This original centre screen mesh stays in
      // place (no hole in the dash) but is switched OFF: dark trim
      // material, no live infotainment texture.
      mesh.material = materials.interiorTrim;
      return;
    }
    // 1. Forged bi-color wheels & sculpted Michelin tires (NEVER bind wheel ARm4_main to body paint!)
    if (role === 'wheelSpin') {
      if (/^Object_4/.test(nodeName) || matName === 'Scene_-_Root.002' || /michelin/i.test(matName)) {
        mesh.material = sharedTireMat;
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    if (role === 'wheelBrakeAssembly') {
      if (matName === 'amdb11_brake.002') {
        mesh.material = materials.brakeRotor;
      } else if (matName === 'amdb11_caliper.002') {
        mesh.material = materials.brakeCaliper;
      } else if (matName === 'amdb11_misc_chrome.002') {
        mesh.material = sharedAlumMat;
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    // 2. Live interactive car paint
    if (matName === 'ARm4_main') {
      mesh.material = materials.paint;
      return;
    }
    // 3. Woven 2x2 carbon fiber roof & carbon aero trim
    if (nodeName === 'ARm4_roof') {
      mesh.material = materials.carbonRoof;
      return;
    }
    if (matName === 'ARm4_common_carbon' || matName === 'ARm4_forged_carbon') {
      mesh.material = materials.carbon;
      return;
    }
    // 4. Live dynamic windshield with planar [0..1] UVs
    if (nodeName === 'ARm4_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    // 5. Headlight crystal covers, iconic hexagonal angel-eye DRL signature & projectors
    if (/^ARm4_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'ARm4_runninglight') {
      mesh.material = materials.drlBlade;
      return;
    }
    if (matName === 'ARm4_lowbeam' || matName === 'ARm4_highbeam') {
      mesh.material = materials.headlightOptic;
      return;
    }
    if (
      matName === 'ARm4_headsignal_L' ||
      matName === 'ARm4_headsignal_L_alt.001' ||
      matName === 'ARm4_tailsignal_L' ||
      matName === 'ARm4_signal_L' ||
      matName === 'ARm4_signal_R'
    ) {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'ARm4_rev.001') {
      mesh.material = materials.reverseLight;
      return;
    }
    // 6. Taillights: ONLY the 3D GTS/CS OLED signature blades glow crimson inside dark smoked glass!
    if (matName === 'ARm4_taillight_alt.001' || matName === 'ARm4_chmsl') {
      mesh.material = materials.taillightBlade;
      return;
    }
    if (/^ARm4_(taillightglass|trunklight_.*tinted)/.test(nodeName) || matName === 'ARm4_glass_head_tinted') {
      mesh.material = /headlight/i.test(nodeName) ? materials.headlightLens : materials.taillightLens;
      return;
    }
    // 7. Side & rear optical Fresnel glass
    if (matName === 'ARm4_glass' || matName === 'ARm4_glass_tinted' || /doorglass|sideglass|backlight/i.test(nodeName)) {
      mesh.material = sharedSideGlassMat;
      return;
    }
    // 8. Recessed honeycomb grilles & interior leather/Alcantara/stitching hierarchy
    if (matName === 'ARm4_grill_2') {
      mesh.material = materials.radiatorDepth;
      return;
    }
    if (matName === 'ARm4_color_interior' || matName === 'ARm4_INTER_tcz') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'ARm4_alcnt') {
      mesh.material = sharedAlcantaraMat;
      return;
    }
    if (matName === 'ARm4_int_seams') {
      mesh.material = sharedStitchMat;
      return;
    }
    // 9. Gloss black Shadowline, wheel-well arches & matte interior trims
    if (/^ARm4_common_black/.test(matName) || matName === 'ARm4_interior_black') {
      if (/underbody|mudflap/i.test(nodeName)) {
        mesh.material = materials.panelGapDark;
      } else {
        const isExt = /grille|bumper|diffuser|skirt|fender|door_|mirror|body|exhaust|headlight/i.test(nodeName);
        mesh.material = isExt ? materials.glossBlackTrim : materials.interiorTrim;
      }
      return;
    }
    if (matName === 'ARm4_common_chrome') {
      mesh.material = materials.chrome;
      return;
    }
    if (matName === 'ARm4_common_alum' || matName === 'ARm4_common_metal') {
      mesh.material = sharedAlumMat;
      return;
    }
    if (matName === 'ARm4_common_engine' || matName === 'etk_engine_i6' || matName === 'ARm4_Mpower_en') {
      const engMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#222832'),
        roughness: 0.42,
        metalness: 0.52,
        envMapIntensity: 0.85,
      });
      ownedMaterials.push(engMat);
      mesh.material = engMat;
      return;
    }
  } else if (variant === 'x7') {
    // 0. Reflective side & interior mirrors + live curved iDrive driver/nav screens
    if (/^mirror_/i.test(matName) || /_mirror_(CE|CX|F)_0$/i.test(mesh.name)) {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (matName === 'inmx7m60i_navscreen' || /navscreen/i.test(mesh.name)) {
      // The nav screen sits entirely inside the dash screen's footprint
      // at the same depth: both showing the full cluster z-fought and
      // hid the speedometer. Hide it; the dash screen covers the area.
      mesh.visible = false;
      return;
    }
    if (matName === 'inmx7m60i_dashscreen' || /dashscreen/i.test(mesh.name)) {
      // Hugo 2026-12-27: this model screen already carries the
      // original instrument texture (digital speedo/tacho), so NO
      // added speedometer is drawn over it and its UVs are left
      // untouched (not in dashboardMeshes). The centre speed digit is
      // composited live onto the model's own texture after the bake
      // (see the original-cluster wiring below); the navscreen subset
      // stays hidden so it cannot cover/z-fight the original.
      return;
    }
    // 1. Sculpted performance tires & bi-color forged alloy wheels
    if (role === 'wheelSpin') {
      if (/^m_m_tire_f/.test(nodeName) || /mm_tire/i.test(matName)) {
        mesh.material = sharedTireMat;
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    // 2. Live interactive SUV body paint
    if (matName === 'inmx7m60i_body') {
      mesh.material = materials.paint;
      return;
    }
    // 3. Live dynamic windshield
    if (nodeName === 'inmx7m60i_windscreen') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    // 4. Headlights: iconic split-level DRL signature bars vs main projectors
    if (/^inmx7m60i_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'inmx7m60i_running_l' || matName === 'inmx7m60i_running_r') {
      mesh.material = materials.drlBlade;
      return;
    }
    if (
      matName === 'inmx7m60i_highbeam' ||
      matName === 'inmx7m60i_headlight' ||
      matName === 'inmx7m60i_headlight2' ||
      matName === 'inmx7m60i_fog'
    ) {
      mesh.material = materials.headlightOptic;
      return;
    }
    if (matName === 'inmx7m60i_signalL' || matName === 'inmx7m60i_signalR') {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    // 5. Taillights: ONLY the 3D sculpted L-bar LED tubes glow crimson; passive reflectors stay dark glossy ruby
    if (
      matName === 'inmx7m60i_taillight' ||
      matName === 'inmx7m60i_taillight2' ||
      matName === 'inmx7m60i_taillight3' ||
      matName === 'inmx7m60i_rearlights' ||
      matName === 'inmx7m60i_chmsl'
    ) {
      mesh.material = materials.taillightBlade;
      return;
    }
    if (matName === 'inmx7m60i_red') {
      mesh.material = materials.reflectorRed;
      return;
    }
    if (/^inmx7m60i_(ltailglass|rtailglass|gateglass)$/.test(nodeName)) {
      mesh.material = materials.taillightLens;
      return;
    }
    // 6. Side, panoramic roof & rear optical Fresnel glass
    if (matName === 'inmx7m60i_glass' || /^inmx7m60i_(window_lm|window_rm)$/.test(nodeName)) {
      mesh.material = sharedSideGlassMat;
      return;
    }
    // 7. Carbon interior, sculpted luxury leather seats, brushed aluminum/chrome accents & ambient strip
    if (matName === 'inmx7m60i_carbon_interior') {
      mesh.material = materials.carbon;
      return;
    }
    if (matName === 'inmx7m60i_leather1') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'inmx7m60i_amb') {
      mesh.material = materials.ambientAccent;
      return;
    }
    if (matName === 'inmx7m60i_wheel_03a') {
      mesh.material = sharedAlumMat;
      return;
    }
    // 8. Recessed radiator/intercooler depth & deep dark wheel tubs
    if (/radiator|intercooler/i.test(nodeName)) {
      mesh.material = materials.radiatorDepth;
      return;
    }
    if (/^inmx7m60i_tubs/.test(nodeName)) {
      mesh.material = materials.panelGapDark;
      return;
    }
    // 9. Gloss black Shadowline exterior vs matte interior black
    if (matName === 'inmx7m60i_black') {
      const isExt = /grille|bump|body|fender|door|hood|tailgate|misc_a|headlight|taillight/i.test(nodeName);
      mesh.material = isExt ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
    // 10. Underbody mechanical steel
    if (matName === 'bmwx72') {
      const mechMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#3a4350'),
        metalness: 0.76,
        roughness: 0.38,
        envMapIntensity: 0.95,
      });
      ownedMaterials.push(mechMat);
      mesh.material = mechMat;
      return;
    }
  } else if (variant === 'lux') {
    // Luxury Sedan (BeamNG-style named parts, pre-debadged offline).
    if (matName === 'mirror.001' || /_mirror_0$/i.test(mesh.name)) {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (nodeName === 'w206_gauges_screen' || nodeName === 'w206_screen') {
      // Hugo 2026-12-31 (evening): no speedometer/screen except the
      // Demon. The model's own gauge/centre screen meshes stay in
      // place (no dash hole) but switched OFF (dark trim material).
      mesh.material = materials.interiorTrim;
      return;
    }
    if (role === 'wheelSpin') {
      if (/^w206_tire18/.test(nodeName) || matName === 'w206_tyr1_base') {
        mesh.material = sharedTireMat;
      } else if (matName === 'w206_chrome') {
        mesh.material = materials.chrome;
      } else {
        mesh.material = materials.alloyForgedDark;
      }
      return;
    }
    if (matName === 'w206_paint') {
      mesh.material = materials.paint;
      return;
    }
    if (nodeName === 'w206_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (matName === 'w206_glass') {
      mesh.material = sharedSideGlassMat;
      return;
    }
    if (matName === 'w206_glass_F') {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'w206_glass_head') {
      mesh.material = materials.taillightLens;
      return;
    }
    if (matName === 'w206_drl_L' || matName === 'w206_drl_R') {
      // No dedicated front signal optic: DRL switchback blinks amber.
      // Soft optic: large lens area bloomed excessively at blade level.
      mesh.material = materials.drlBladeSoft;
      return;
    }
    if (matName === 'w206_lowbeam' || matName === 'w206_highbeam' || matName === 'w206_lights_29') {
      mesh.material = materials.headlightOpticSoft;
      return;
    }
    if (matName === 'w206_blue' || matName === 'w206_blue2') {
      mesh.material = sharedLaserBlueMat;
      return;
    }
    if (matName === 'w206_headlight') {
      mesh.material = materials.headlightCavity;
      return;
    }
    if (matName === 'w206_leftflash' || matName === 'w206_rightflash') {
      // Model's own mirror + rear turn-signal optics.
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'w206_lights_global') {
      mesh.material = /bumper_R|trunk/.test(nodeName)
        ? materials.reflectorRed
        : materials.taillightBladeSoft;
      return;
    }
    if (
      matName === 'w206_vehiclelights128' ||
      matName === 'w206_lights_13' ||
      matName === 'w206_shader_brake_0'
    ) {
      mesh.material = materials.taillightBladeSoft;
      return;
    }
    if (matName === 'w206_reverese') {
      mesh.material = materials.reverseLight;
      return;
    }
    if (matName === 'w206_chrome' || matName === 'w206_trim') {
      mesh.material = materials.chrome;
      return;
    }
    if (matName === 'w206_grille_center') {
      // Blank sensor plate where the grille emblem was removed:
      // body-colour sensor plate, not a black hole.
      mesh.material = materials.paint;
      return;
    }
    if (matName === 'w206_grill_w206_d' || matName === 'w206_grille8_d') {
      mesh.material = materials.radiatorDepth;
      return;
    }
    if (matName === 'w206_metallic' || matName === 'w206_gray_glossy') {
      mesh.material = sharedAlumMat;
      return;
    }
    if (matName === 'w206_red') {
      mesh.material = materials.reflectorRed;
      return;
    }
    if (matName === 'w206_color1' || matName === 'w206_color2') {
      const isExt = /bumper|body|door_|fender|mirror|trunk|hood|roof|headlight|taillight|sideskirt/.test(nodeName);
      mesh.material = isExt ? materials.satinBlackTrim : materials.interiorTrim;
      return;
    }
    if (matName === 'w206_plast_rgb' || matName === 'w206_simbs' || matName === 'w206_bonnetback_5') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (/^etk/.test(matName)) {
      mesh.material = materials.panelGapDark;
      return;
    }
    // Textured interior (leather, metallic atlas, symbols, speaker
    // grille) falls through and keeps its neutralised texture.
  } else if (variant === 'w203') {
    // Classic Sedan (BeamNG 'midsize' named parts, pre-debadged
    // offline; flat placeholder materials, no baseColor textures).
    if (role === 'wheelSpin') {
      mesh.material = matName === 'w203_tire'
        ? sharedTireMat
        : materials.alloyForgedDark;
      return;
    }
    // Dedicated turn-signal optics front/rear/mirror/bumper + the
    // dash telltales (Pov_L/Pov_R in the body shell).
    if (matName === 'Pov_L' || matName === 'Pov_R' ||
        matName === 'Mat_emperor.123' || matName === 'Mat_emperor.150') {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'Mat_emperor.124' || matName === 'Mat_emperor.151') {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (nodeName === 'w203_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (/^w203_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'Glass') {
      mesh.material = sharedSideGlassMat;
      return;
    }
    if (matName === 'RedGlass') {
      mesh.material = materials.taillightLens;
      return;
    }
    if (matName === 'LightZad') {
      mesh.material = materials.taillightBladeSoft;
      return;
    }
    if (matName === 'ZadHod') {
      mesh.material = materials.reverseLight;
      return;
    }
    if (matName === 'Light' || matName === 'material' ||
        matName === 'Fog1' || matName === 'Mat_emperor.101' ||
        matName === 'Mat_emperor.102') {
      // Headlight/fog optics; the same 'Light' material is the dial
      // strip + speedo needle in the cabin (kept readable, not a
      // blooming optic).
      mesh.material = /headlight|bumper_f/.test(nodeName)
        ? materials.headlightOpticSoft
        : materials.interiorTrim;
      return;
    }
    if (matName === 'Setka') {
      mesh.material = materials.radiatorDepth;
      return;
    }
    if (matName === 'Chrome') {
      mesh.material = materials.chrome;
      return;
    }
    if (matName === 'ChromeInner') {
      mesh.material = materials.satinBlackTrim;
      return;
    }
    if (matName === 'midsize') {
      // Body paint everywhere except the mechanical underbody parts
      // that share the placeholder material.
      mesh.material = /subframe|strut|swaybar|lowerarm|trailingarm|hub_r|wires/.test(nodeName)
        ? materials.panelGapDark
        : materials.paint;
      return;
    }
    if (matName === 'Salon') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'Gray2' || matName === 'Priborka' ||
        matName === 'Mat_emperor.013') {
      mesh.material = materials.interiorTrim;
      return;
    }
    if (matName === 'Gray') {
      const isExt = /bumper|fender/.test(nodeName);
      mesh.material = isExt ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
    if (matName === 'midsize_interior' || matName === 'Mat_emperor.104') {
      mesh.material = materials.interiorDark;
      return;
    }
    mesh.material = materials.interiorTrim;
    return;
  } else if (variant === 'mk2gti') {
    // Classic Hatch (BeamNG-style named parts, pre-debadged offline;
    // flat placeholder materials, no textures). GTI face: 4 round
    // lamps (outer headlight + inner high-beam optics behind clear
    // lens glass), black grille with red surround stripe, amber
    // bumper signals, red/amber rear clusters.
    if (role === 'wheelSpin') {
      mesh.material = matName === 'mk2_tire' ? sharedTireMat : sharedAlumMat;
      return;
    }
    if (matName === 'mk2_paint') {
      mesh.material = materials.paint;
      return;
    }
    if (matName === 'mk2_redstripe') {
      const stripeMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#c8101e'),
        roughness: 0.35,
        metalness: 0.05,
        envMapIntensity: 0.9,
      });
      ownedMaterials.push(stripeMat);
      mesh.material = stripeMat;
      return;
    }
    if (matName === 'mk2_signal') {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (nodeName === 'mk2_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (/^mk2_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'mk2_glass') {
      mesh.material = sharedSideGlassMat;
      return;
    }
    if (matName === 'mk2_headlight_optic' || matName === 'mk2_fog') {
      mesh.material = materials.headlightOpticSoft;
      return;
    }
    if (matName === 'mk2_reflector') {
      mesh.material = materials.chrome;
      return;
    }
    if (matName === 'mk2_mirror_mat') {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (matName === 'mk2_tail') {
      mesh.material = materials.taillightBladeSoft;
      return;
    }
    if (matName === 'mk2_reverse') {
      mesh.material = materials.reverseLight;
      return;
    }
    if (matName === 'mk2_lightglass') {
      mesh.material = /taillightframe/.test(nodeName)
        ? materials.taillightLens
        : materials.headlightLens;
      return;
    }
    if (matName === 'mk2_needle') {
      const needleMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#ff7a1a'),
        emissive: new THREE.Color('#cc4400'),
        emissiveIntensity: 0.55,
        roughness: 0.4,
        metalness: 0.0,
      });
      ownedMaterials.push(needleMat);
      mesh.material = needleMat;
      return;
    }
    if (matName === 'mk2_dial') {
      // Original dial faces (no added speedometer): dark faces kept
      // readable, regenerated needles sweep them live.
      const dialMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#14181f'),
        emissive: new THREE.Color('#232b36'),
        emissiveIntensity: 0.5,
        roughness: 0.42,
        metalness: 0.05,
      });
      ownedMaterials.push(dialMat);
      mesh.material = dialMat;
      return;
    }
    if (nodeName === 'mk2_sunroof') {
      // Source sunroof is modelled tilted open (roof-box look in
      // captures); the painted roof cover stays, glass panel hidden.
      mesh.visible = false;
      return;
    }
    if (matName === 'mk2_black') {
      // Grille-centre plain disc must read matte black, not a chrome
      // medallion/logo (capture 2026-12-31).
      mesh.material =
        nodeName === 'mk2_dash' || /grille_centre/.test(mesh.name)
          ? materials.interiorTrim
          : materials.glossBlackTrim;
      return;
    }
    if (matName === 'mk2_mech') {
      mesh.material =
        materials.panelGapDark; // sooty tip, not a chrome blob
      return;
    }
    if (matName === 'mk2_engine_mat') {
      mesh.material = materials.blackChrome;
      return;
    }
    if (matName === 'mk2_interior') {
      mesh.material = materials.interiorDark;
      return;
    }
    mesh.material = materials.interiorTrim;
    return;
  } else if (variant === 'offroad') {
    // Off-Road Pickup (rap_* groups/materials, pre-debadged offline;
    // source interior factors are near-black, so re-materialise to
    // readable interior tones; textured details keep their maps).
    if (role === 'wheelSpin') {
      // Generated clean 37" wheels (quality pass): dark satin rim
      // with beadlock ring, plain tire, no sidewall lettering.
      mesh.material =
        matName === 'rap_tire'
          ? sharedTireMat
          : matName === 'rap_rim'
            ? materials.alloyForgedDark
            : materials.satinBlackTrim;
      return;
    }
    if (/^rap_spare/.test(nodeName)) {
      // Generated spare wheel lying flat in the bed.
      mesh.material =
        matName === 'rap_tire'
          ? sharedTireMat
          : matName === 'rap_rim'
            ? materials.alloyForgedDark
            : materials.satinBlackTrim;
      return;
    }
    if (matName === 'rap_paint') {
      mesh.material = materials.paint;
      return;
    }
    if (matName === 'rap_mirror_glass') {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (matName === 'rap_mirror_cap') {
      mesh.material = materials.satinBlackTrim;
      return;
    }
    if (nodeName === 'rap_windshield' && matName === 'rap_glass') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (matName === 'rap_glass') {
      mesh.material = nodeName === 'rap_body_misc' ? materials.headlightLens : sharedSideGlassMat;
      return;
    }
    // Generated LED elements inside the source housings: only the
    // strip itself blinks amber / glows red; housings stay smoked
    // trim so the whole lamp no longer flashes as one shard blob.
    if (matName === 'rap_signal') {
      // Rear indicators ship inboard of the taillight housing
      // (x 0.83-0.85 vs housing 0.87-0.96) and 5 cm ahead of its rear
      // face, so they read as a floating orange T in the tailgate gap.
      // Seat them flush in the housing rear face like the real lamp.
      if (/^rap_indicator_(lr|rr)$/.test(nodeName)) {
        const side = nodeName.endsWith('lr') ? 1 : -1;
        mesh.geometry.translate(side * 0.045, 0, -0.025);
      }
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'rap_led') {
      mesh.material = materials.headlightOpticSoft;
      return;
    }
    if (matName === 'rap_projector') {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'rap_led_red') {
      // Same seating as the rear indicators: the red blade ships
      // inboard/recessed of the housing; flush it into the rear face.
      if (/^rap_taillight_[lr]$/.test(nodeName)) {
        const side = nodeName.endsWith('_l') ? 1 : -1;
        mesh.geometry.translate(side * 0.045, 0, -0.025);
      }
      mesh.material = materials.taillightBladeSoft;
      return;
    }
    if (/^rap_indicator_/.test(nodeName)) {
      mesh.material = materials.glossBlackTrim;
      return;
    }
    if (/^rap_headlight_/.test(nodeName) || (nodeName === 'rap_bodyshell' && matName === 'rap_lights')) {
      // Source housing internals only (generated LED/projector are
      // handled above): smoked housing, not white optic squares.
      mesh.material = materials.glossBlackTrim;
      return;
    }
    if (/^rap_(taillight|brakelight)/.test(nodeName) || matName === 'rap_taillight') {
      // Opaque smoked housing, NOT the transparent taillightLens
      // (opacity 0.14): the lens material made the whole housing
      // see-through and exposed the recessed LED blade as an orange T.
      mesh.material = materials.glossBlackTrim;
      return;
    }
    if (/^rap_reversinglight/.test(nodeName)) {
      mesh.material = materials.reverseLight;
      return;
    }
    if (matName === 'rap_lights2') {
      mesh.material = materials.glossBlackTrim;
      return;
    }
    if (matName === 'rap_lights3') {
      mesh.material = materials.taillightLens;
      return;
    }
    // Original dials + centre screen stay in place switched OFF
    // (Hugo 2026-12-31 evening: no added speedometer/screen).
    if (nodeName === 'rap_dials') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'rap_brakedisk') {
      mesh.material = materials.brakeRotor;
      return;
    }
    if (matName === 'rap_hub') {
      mesh.material = materials.satinBlackTrim;
      return;
    }
    if (/rap_exhaust_tip/.test(mesh.name)) {
      // Generated tips ship low (y 0.33) and recessed (rear z -2.77 vs
      // tailgate -2.90), reading as loose tubes on the ground behind
      // the truck. Seat them up under the bumper, flush at the rear.
      mesh.geometry.translate(0, 0.18, -0.1);
      mesh.material = materials.satinBlackTrim;
      return;
    }
    if (/rap_exhaust_mouth/.test(mesh.name)) {
      mesh.geometry.translate(0, 0.18, -0.1);
      mesh.material = materials.exhaustSoot;
      return;
    }
    if (matName === 'rap_underbody' || matName === 'rap_plate_blank') {
      // Flat underbody slabs ship at y 0.32-0.38 and read as a plank
      // sticking out under both bumpers; tuck them up into the body.
      if (mesh.name === 'rap_skid_plate') mesh.geometry.translate(0, 0.12, 0);
      mesh.material = materials.panelGapDark;
      return;
    }
    if (matName === 'rap_boards' || matName === 'rap_grey_trim' || matName === 'rap_grey_trim2') {
      mesh.material = materials.satinBlackTrim;
      return;
    }
    if (matName === 'rap_leather' || matName === 'rap_carpet') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (
      matName === 'rap_leather2' ||
      matName === 'rap_trim' ||
      matName === 'rap_dash_top' ||
      matName === 'rap_carbon'
    ) {
      mesh.material = materials.interiorDark;
      return;
    }
    if (/^rap_(black|black2|black3|chrome_dark)$/.test(matName)) {
      const interiorNode = /^rap_(chassis|console|steer|dials)$/.test(nodeName);
      mesh.material = interiorNode ? materials.interiorDark : materials.satinBlackTrim;
      return;
    }
    // Textured details (symbols, stitching, speaker, vents, pedals,
    // red accents) keep their neutralised source textures.
    if (/^rap_(symbols|stitch|speaker|vent|pedals|keyhole|rivet|screw|red_accent)$/.test(matName)) {
      return;
    }
    mesh.material = materials.interiorDark;
    return;
  } else if (variant === 'muscle') {
    // Muscle Demon (material-merged shells renamed offline).
    if (nodeName === 'mus_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (role === 'wheelSpin') {
      if (matName === 'tire') mesh.material = sharedTireMat;
      else if (matName === 'brakedisk') mesh.material = materials.brakeRotor;
      else mesh.material = materials.alloyForgedDark;
      return;
    }
    if (role === 'wheelCaliper') {
      mesh.material = materials.brakeCaliper;
      return;
    }
    if (matName === 'CARS') {
      mesh.material = materials.paint;
      return;
    }
    if (matName === 'Carbone') {
      mesh.material = materials.carbon;
      return;
    }
    if (matName === 'carpaint_second') {
      mesh.material = materials.glossBlackTrim;
      return;
    }
    if (matName === 'mirror') {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (matName === 'orangeglass' || nodeName.startsWith('mus_signal')) {
      // Dedicated front indicator optics (split L/R offline).
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'lightglass') {
      // Whole-lens emissive: soft optic or the bloom halo swallows it.
      mesh.material = materials.drlBladeSoft;
      return;
    }
    if (matName === 'redglass' || matName === 'GLSS' || matName === 'Material.001') {
      mesh.material = nodeName === 'mus_reflector'
        ? materials.reflectorRed
        : materials.taillightBladeSoft;
      return;
    }
    if (matName === 'clearglass') {
      mesh.material = nodeName === 'mus_taillight_bar'
        ? materials.taillightBladeSoft
        : materials.headlightLens;
      return;
    }
    if (matName === 'GLASS') {
      if (/sideglass|rearglass|glass_frame/.test(nodeName)) mesh.material = sharedSideGlassMat;
      else if (/taillight/.test(nodeName)) mesh.material = materials.taillightLens;
      else mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'interior') {
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'mattemetal') {
      mesh.material = materials.exhaustSoot;
      return;
    }
    if (/^mus_(sideglass|rearglass2)$/.test(nodeName)) {
      // Source side glass is an opaque shell; transparent fresnel
      // glass renders it as black/white facets from the cockpit.
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'black' || matName === 'material') {
      const isExt = /bumper|grille|spoiler|rear_panel|cowl|mirror|door|glass_frame/.test(nodeName);
      mesh.material = isExt ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
  } else if (variant === 'hyper') {
    // Hyper GT (material-merged shells renamed offline, emblem removed).
    if (nodeName === 'hyp_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (role === 'wheelSpin') {
      if (matName === 'Tyre') mesh.material = sharedTireMat;
      else if (/Brake_Disk/.test(matName)) mesh.material = materials.brakeRotor;
      else if (matName === 'disc_hub_metal') mesh.material = sharedAlumMat;
      else mesh.material = materials.alloyForgedDark;
      return;
    }
    if (role === 'wheelCaliper') {
      mesh.material = materials.brakeCaliper;
      return;
    }
    if (
      matName === 'body' ||
      nodeName === 'hyp_body_shell' ||
      nodeName === 'hyp_body_side' ||
      nodeName === 'hyp_body_fender'
    ) {
      mesh.material = materials.paint;
      return;
    }
    if (matName === 'Carbon1_Material' || matName === 'spoiler_down') {
      mesh.material = materials.carbon;
      return;
    }
    if (
      matName === 'Coloured_Material' ||
      matName === 'body2' ||
      matName === 'Base_Material' ||
      matName === 'Details' ||
      matName === 'hyp_trim_mat'
    ) {
      mesh.material = materials.glossBlackTrim;
      return;
    }
    if (matName === 'mirrors') {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (matName === 'Glass_frontlights') {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'Light_Material') {
      // Front optic = DRL signature (switchback amber), rear = tail bar.
      mesh.material = /_F/.test(nodeName) ? materials.drlBlade : materials.taillightBlade;
      return;
    }
    if (matName === 'light_niz_rear') {
      mesh.material = /_F/.test(nodeName) ? materials.headlightOptic : materials.taillightBlade;
      return;
    }
    if (matName === 'rear_glass') {
      mesh.material = materials.taillightBlade;
      return;
    }
    if (matName === 'Window_Material' || matName === 'Glass_Material') {
      mesh.material = sharedSideGlassMat;
      return;
    }
    if (matName === 'Grille2_Material' || matName === 'Grille3_Material') {
      mesh.material = materials.radiatorDepth;
      return;
    }
    if (matName === 'chrome3') {
      mesh.material = materials.chrome;
      return;
    }
    if (matName === 'undercarriage') {
      mesh.material = materials.panelGapDark;
      return;
    }
    if (
      matName === 'Interior_Material' ||
      matName === 'leather' ||
      matName === 'carpet' ||
      matName === 'carbon_int' ||
      matName === 'black2' ||
      matName === 'black' ||
      matName === 'SeatBelt_Material' ||
      matName === 'strelka'
    ) {
      mesh.material = materials.interiorDark;
      return;
    }
    if (matName === 'metal_int') {
      mesh.material = nodeName === 'hyp_body_metal'
        ? materials.satinBlackTrim
        : materials.interiorTrim;
      return;
    }
    if (matName === 'int_circle') {
      mesh.material = sharedAlumMat;
      return;
    }
    // Grille1 / cluster-surround carbon textures fall through.
  } else {
    // Default G82 2024 BMW M4 LCI
    // 0. Reflective side & interior mirrors + live curved iDrive cockpit screen
    if (/^M4_2024_mirror_[LRM]$/.test(nodeName) && /_mirror_0$/i.test(mesh.name)) {
      mesh.material = materials.mirrorGlass;
      return;
    }
    if (nodeName === 'M4_2024_dash_screen') {
      if (/intsignal/i.test(mesh.name) || matName === 'M4_2024_intsignal_L') {
        mesh.visible = false;
        return;
      }
      // Hugo 2026-12-31 (evening): no speedometer/screen except the
      // Demon. The model's curved dash surface stays (no hole) but
      // switched OFF: dark trim instead of the live cluster texture.
      mesh.material = materials.interiorTrim;
      return;
    }
    if (nodeName === 'M4_2024_speedUI' || matName === 'M4_2024_speedo') {
      mesh.visible = false;
      return;
    }
    if (matName === 'M4_2024_paint') {
      mesh.material = materials.paint;
      return;
    }
    if (nodeName === 'M4_2024_roof_carbon') {
      mesh.material = materials.carbonRoof;
      return;
    }
    if (nodeName === 'M4_2024_windshield') {
      applyPlanarWindshieldUVs(mesh);
      mesh.material = materials.windshieldGlass;
      return;
    }
    if (/^M4_2024_headlightglass/.test(nodeName)) {
      mesh.material = materials.headlightLens;
      return;
    }
    if (matName === 'M4_2024_glass_red') {
      mesh.material = materials.taillightLens;
      return;
    }
    // G82 headlight optical depth: reflective chrome projector bowls, Laserlight blue accents, satin housing
    if (/^M4_2024_headlight_[LR]/.test(nodeName)) {
      if (/headlight_frame/i.test(mesh.name)) {
        mesh.material = materials.headlightCavity;
        return;
      }
      if (matName === 'M4_2024_blue' || /_blue_0$/i.test(mesh.name)) {
        mesh.material = sharedLaserBlueMat;
        return;
      }
      if (matName === 'M4_2024_dark_silver' || /dark_silver/i.test(mesh.name)) {
        mesh.material = materials.chrome;
        return;
      }
    }
    // G82 2024 LCI Laserlight 3D fiber-optic taillight signature blades (mesh names end with _taillight_2025_0, _LS5_0, _RS3_0)
    if (
      matName === 'M4_2024_fogred' ||
      /taillight/i.test(matName) ||
      /_taillight_2025_|_LS5_|_RS3_/i.test(mesh.name) ||
      (/^M4_2024_tail/i.test(nodeName) && /led|light|red|running|brake|glow/i.test(matName))
    ) {
      mesh.material = materials.taillightBlade;
      return;
    }
    // G82 iconic vertical twin-fang DRL signature blades vs main projectors
    if (/^M4_2024_LED_/.test(nodeName) && /running/i.test(mesh.name)) {
      mesh.material = materials.drlBlade;
      return;
    }
    if (/^M4_2024_LED_/.test(nodeName) && /signal/i.test(mesh.name)) {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (/lowhighbeam/i.test(mesh.name)) {
      mesh.material = materials.headlightOptic;
      return;
    }
    if (/^M4_2024_LED_/.test(nodeName) || /running/i.test(matName)) {
      mesh.material = materials.drlBlade;
      return;
    }
    if (/signal/i.test(matName)) {
      mesh.material = materials.turnSignalAmber;
      return;
    }
    if (matName === 'M4_2024_glass') {
      mesh.material = sharedSideGlassMat;
      return;
    }
    if (/^M4_2024_caliper_/.test(nodeName) && matName === 'M4_2024_yellow') {
      mesh.material = materials.brakeCaliper;
      return;
    }
    if (matName === 'M4_2024_brakedisc_front') {
      mesh.material = materials.brakeRotor;
      return;
    }
    if (/^M4_2024_tire_/.test(nodeName)) {
      mesh.material = sharedTireMat;
      return;
    }
    if (/^M4_2024_wheels_/.test(nodeName) && matName === 'M4_2024_Black') {
      mesh.material = materials.alloyForgedDark;
      return;
    }
    // Deep recessed honeycomb grille & radiator mesh + dark wheel arches
    if (/grille5/i.test(mesh.name) || /^M4_2024_(radiator|intercooler)/.test(nodeName)) {
      mesh.material = materials.radiatorDepth;
      return;
    }
    if (/^M4_2024_(fenderint|tubs|undertray)$/.test(nodeName)) {
      mesh.material = materials.panelGapDark;
      return;
    }
    // Sculpted interior leather seats, contrast stitching, Alcantara & brushed aluminum console trim
    if (/^M4_2024_seats_/i.test(nodeName)) {
      if (/stitch/i.test(mesh.name)) {
        mesh.material = sharedStitchMat;
        return;
      }
      if (matName === 'M4_2024_Black' || /paint2/i.test(mesh.name)) {
        mesh.material = materials.interiorDark;
        return;
      }
    }
    if (/alcantara/i.test(mesh.name)) {
      mesh.material = sharedAlcantaraMat;
      return;
    }
    if (/_silver_0$/i.test(mesh.name)) {
      mesh.material = sharedAlumMat;
      return;
    }
    if (matName === 'M4_2024_Black') {
      const isExteriorTrim = /grille|bumper|diffuser|sideskirt|fender|door_F|mirror|body|exhaust/i.test(nodeName);
      mesh.material = isExteriorTrim ? materials.glossBlackTrim : materials.interiorTrim;
      return;
    }
    if (/console_carbon/i.test(nodeName)) {
      mesh.material = materials.carbon;
      return;
    }
    if (matName === 'M4_2024_engineB') {
      const engMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#222832'),
        roughness: 0.42,
        metalness: 0.48,
        envMapIntensity: 0.85,
      });
      ownedMaterials.push(engMat);
      mesh.material = engMat;
      return;
    }
    if (matName === 'M4_2024_mechanical_main' || matName === 'M4_2024_dark_silver' || matName === 'M4_2024_mechanical') {
      const metalMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(matName === 'M4_2024_mechanical' ? '#323945' : '#9ca6b5'),
        metalness: 0.84,
        roughness: 0.28,
        envMapIntensity: 1.15,
      });
      ownedMaterials.push(metalMat);
      mesh.material = metalMat;
      return;
    }
  }

  // Preserve textured/standard materials with crisp sRGB & anisotropy
  if (srcMat && srcMat.isMeshStandardMaterial) {
    // Iteration 5: body paint is always re-materialised above, so a
    // preserved material is interior/trim/screen. If the GLB shipped
    // KHR clearcoat/anisotropy, that second GGX lobe is evaluated for
    // every dynamic light on mostly-small interior fragments: strip
    // it (clearcoat=0 drops USE_CLEARCOAT from the program).
    const phys = srcMat as THREE.MeshPhysicalMaterial;
    if (phys.isMeshPhysicalMaterial) {
      phys.clearcoat = 0;
      phys.anisotropy = 0;
    }
    if (srcMat.map) {
      srcMat.map.colorSpace = THREE.SRGBColorSpace;
      // Car/interior textures sit near the camera, rarely at grazing
      // angles like road grain: AF 4 vs 8 is invisible here and halves
      // texture taps on minified interior fragments. (The controller's
      // tier traverse may retune later; that only lowers it further
      // on Auto tier 2.)
      srcMat.map.anisotropy = Math.min(4, maxAniso);
      ownedTextures.push(srcMat.map);
      srcMat.roughness = 0.36;
      srcMat.metalness = 0.24;
      srcMat.envMapIntensity = 0.92;
    } else {
      srcMat.roughness = Math.min(srcMat.roughness, 0.68);
      srcMat.envMapIntensity = 0.78;
    }
    ownedMaterials.push(srcMat);
  }
}

export async function loadAdaptedGltfBMW(
  url: string,
  materials: CarMaterials,
  maxAniso: number,
  variant: GltfCarVariant = 'g82'
): Promise<AdaptedCarRig> {
  const loader = new GLTFLoader();
  // Apex models ship as text parts (scene.gltf.partN + scene.gltf.parts.json)
  // because the full data-URI glTF exceeds the GitHub push body limit.
  // Reassemble the exact original text, then parse it in place.
  const gltf = await (async (): Promise<{ scene: THREE.Group }> => {
    if (variant === 'lux' || variant === 'muscle' || variant === 'hyper' || variant === 'w203' || variant === 'mk2gti' || variant === 'offroad') {
      const manifestRes = await fetch(`${url}.parts.json`);
      if (!manifestRes.ok) throw new Error(`Missing parts manifest for ${url}`);
      const manifest = (await manifestRes.json()) as { parts: string[] };
      const base = url.slice(0, url.lastIndexOf('/') + 1);
      const texts = await Promise.all(
        manifest.parts.map(async (part) => {
          const res = await fetch(base + part);
          if (!res.ok) throw new Error(`Missing model part ${part}`);
          return res.text();
        })
      );
      return new Promise((resolve, reject) => {
        loader.parse(
          texts.join(''),
          base,
          (res) => resolve(res as unknown as { scene: THREE.Group }),
          reject
        );
      });
    }
    return new Promise((resolve, reject) => {
      loader.load(url, (res) => resolve(res as unknown as { scene: THREE.Group }), undefined, reject);
    });
  })();

  const root = new THREE.Group();
  root.name = `Car_${variant.toUpperCase()}_GLTF_Adapted`;

  const ownedMaterials: THREE.Material[] = [];
  const ownedGeometries: THREE.BufferGeometry[] = [];
  const ownedTextures: THREE.Texture[] = [];
  const dashboard = createLiveDashboardCluster(maxAniso, variant);
  const dashboardMeshes = new Set<THREE.Mesh>();

  const rawScene = gltf.scene;
  rawScene.updateMatrixWorld(true);

  const rootNode = rawScene.getObjectByName('RootNode') ?? rawScene;

  // Step 0 (X7 hierarchy flatten): X7 packs 47 named body/door/wheel/headlight groups under `inmx7m60i_chassis`!
  // Promote all non-Mesh sub-groups of `inmx7m60i_chassis` onto `rootNode` preserving exact world transforms.
  if (variant === 'x7') {
    const chassisNode = rootNode.getObjectByName('inmx7m60i_chassis');
    if (chassisNode) {
      chassisNode.updateMatrixWorld(true);
      rootNode.updateMatrixWorld(true);
      for (const ch of [...chassisNode.children]) {
        if (!(ch instanceof THREE.Mesh)) {
          rootNode.attach(ch);
        }
      }
    }
  }

  // Step 1: Remove skipped variant/duplicate/badge nodes immediately
  const toRemove: THREE.Object3D[] = [];
  for (const child of [...rootNode.children]) {
    if (shouldSkipNode(child.name, variant)) {
      toRemove.push(child);
    }
  }
  for (const rem of toRemove) {
    rem.parent?.remove(rem);
    rem.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry?.dispose();
      }
    });
  }

  // Step 2: Measure exact ground alignment (lowest tire Y) & nose Z alignment (+2.397 m)
  rawScene.updateMatrixWorld(true);
  const tireBox = new THREE.Box3();
  const bodyBox = new THREE.Box3();
  const tmpBox = new THREE.Box3();

  for (const child of rootNode.children) {
    tmpBox.setFromObject(child);
    if (tmpBox.isEmpty()) continue;
    if (isTireNode(child.name, variant)) {
      tireBox.union(tmpBox);
    }
    if (isBodyMeasureNode(child.name, variant)) {
      bodyBox.union(tmpBox);
    }
  }

  if (bodyBox.isEmpty()) {
    bodyBox.setFromObject(rootNode);
  }

  const targetLengthM =
    variant === 'x7'
      ? 5.15
      : variant === 'f82'
        ? 4.68
        : variant === 'lux'
          ? 4.75
          : variant === 'muscle'
            ? 5.02
            : variant === 'hyper'
              ? 4.54
              : variant === 'w203'
                ? 4.53
                : variant === 'mk2gti'
                  ? 3.99
                  : variant === 'offroad'
                    ? 5.91
                    : BMW_DIMS.length;
  const rawLenZ = Math.max(0.1, bodyBox.max.z - bodyBox.min.z);
  const uniformScale = targetLengthM / rawLenZ;
  const rawCenterX = (bodyBox.min.x + bodyBox.max.x) * 0.5;
  const rawMinY = Number.isFinite(tireBox.min.y) ? tireBox.min.y : bodyBox.min.y;
  const rawMaxZ = bodyBox.max.z;

  // Apply clean normalization transform onto rawScene so nose sits at exact +2.397 m and tires touch y = 0.000 m!
  rawScene.scale.multiplyScalar(uniformScale);
  rawScene.position.set(
    -rawCenterX * uniformScale,
    -rawMinY * uniformScale,
    BMW_DIMS.halfLength - rawMaxZ * uniformScale
  );
  rawScene.updateMatrixWorld(true);

  // Measure normalized body dimensions for proportional JBeam cage mapping (crucial for taller/longer X7 SUV!)
  const normBodyBox = new THREE.Box3();
  let doorLBox = new THREE.Box3();
  let doorRBox = new THREE.Box3();
  let doorRLBox = new THREE.Box3();
  let doorRRBox = new THREE.Box3();
  const frontLightBox = new THREE.Box3();
  const rearLightBox = new THREE.Box3();

  for (const child of rootNode.children) {
    tmpBox.setFromObject(child);
    if (tmpBox.isEmpty()) continue;
    if (isBodyMeasureNode(child.name, variant)) {
      normBodyBox.union(tmpBox);
    }
    const rolePre = classifyAttachmentRole(child.name, variant);
    if (rolePre === 'doorL') doorLBox.union(tmpBox);
    if (rolePre === 'doorR') doorRBox.union(tmpBox);
    if (rolePre === 'doorRL') doorRLBox.union(tmpBox);
    if (rolePre === 'doorRR') doorRRBox.union(tmpBox);
    if (/headlight/i.test(child.name)) frontLightBox.union(tmpBox);
    if (
      /^(M4_2024_taillight|ARm4_taillight|inmx7m60i_[lr]taillight)/i.test(child.name) ||
      /^(w206_taillight|mus_taillight|hyp_taillight|w203_taillight|mk2_taillight|rap_taillight)/i.test(child.name)
    ) {
      rearLightBox.union(tmpBox);
    }
  }

  const normW = Math.max(1.4, normBodyBox.max.x - normBodyBox.min.x);
  const normH = Math.max(1.1, normBodyBox.max.y);
  const normL = Math.max(3.5, normBodyBox.max.z - normBodyBox.min.z);
  const carScale =
    variant === 'x7'
      ? {
          sx: Math.min(1.05, BMW_DIMS.width / normW),
          sy: Math.min(1.0, BMW_DIMS.height / normH),
          sz: Math.min(1.0, BMW_DIMS.length / normL),
        }
      : variant === 'lux' || variant === 'muscle' || variant === 'hyper' || variant === 'w203' || variant === 'mk2gti' || variant === 'offroad'
        ? {
            // Map the shared JBeam cage onto each car's real footprint
            // (wider/longer/taller than the coupe cage compresses in).
            sx: Math.min(1.0, BMW_DIMS.width / normW),
            sy: Math.min(1.0, BMW_DIMS.height / normH),
            sz: Math.min(1.0, BMW_DIMS.length / normL),
          }
        : { sx: 1, sy: 1, sz: 1 };

  // Step 3: Build structured rig containers — 100% of non-wheel parts live inside bodyAssembly & deform on GPU!
  const bodyAssembly = new THREE.Group();
  bodyAssembly.name = 'GLTF_Deformable_BodyAssembly';
  root.add(bodyAssembly);

  const deformableGroup = new THREE.Group();
  deformableGroup.name = 'GLTF_Deformable_AllParts';
  bodyAssembly.add(deformableGroup);

  const doorLX = !doorLBox.isEmpty() ? doorLBox.max.x - 0.06 : 0.85;
  const doorLY = !doorLBox.isEmpty() ? (doorLBox.min.y + doorLBox.max.y) * 0.5 : 0.72;
  const doorLZ = !doorLBox.isEmpty() ? doorLBox.max.z - 0.04 : 0.76;
  const doorRX = !doorRBox.isEmpty() ? doorRBox.min.x + 0.06 : -0.85;
  const doorRY = !doorRBox.isEmpty() ? (doorRBox.min.y + doorRBox.max.y) * 0.5 : 0.72;
  const doorRZ = !doorRBox.isEmpty() ? doorRBox.max.z - 0.04 : 0.76;

  const leftDoorPivot = new THREE.Group();
  leftDoorPivot.name = 'GLTF_Door_Pivot_L';
  leftDoorPivot.position.set(doorLX, doorLY, doorLZ);
  bodyAssembly.add(leftDoorPivot);

  const rightDoorPivot = new THREE.Group();
  rightDoorPivot.name = 'GLTF_Door_Pivot_R';
  rightDoorPivot.position.set(doorRX, doorRY, doorRZ);
  bodyAssembly.add(rightDoorPivot);

  let leftRearDoorPivot: THREE.Group | null = null;
  if (!doorRLBox.isEmpty()) {
    leftRearDoorPivot = new THREE.Group();
    leftRearDoorPivot.name = 'GLTF_Door_Pivot_RL';
    leftRearDoorPivot.position.set(
      doorRLBox.max.x - 0.06,
      (doorRLBox.min.y + doorRLBox.max.y) * 0.5,
      doorRLBox.max.z - 0.04
    );
    bodyAssembly.add(leftRearDoorPivot);
  }

  let rightRearDoorPivot: THREE.Group | null = null;
  if (!doorRRBox.isEmpty()) {
    rightRearDoorPivot = new THREE.Group();
    rightRearDoorPivot.name = 'GLTF_Door_Pivot_RR';
    rightRearDoorPivot.position.set(
      doorRRBox.min.x + 0.06,
      (doorRRBox.min.y + doorRRBox.max.y) * 0.5,
      doorRRBox.max.z - 0.04
    );
    bodyAssembly.add(rightRearDoorPivot);
  }

  const cabinGroup = new THREE.Group();
  cabinGroup.name = 'GLTF_Anchor_cabin';
  cabinGroup.position.set(0, 0.65, 0);
  root.add(cabinGroup);

  const makeCornerAnchor = (zone: RigidAnchorZone, x: number, y: number, z: number): RigidAnchorRecord => {
    const g = new THREE.Group();
    g.name = `GLTF_Anchor_${zone}`;
    g.position.set(x, y, z);
    root.add(g);
    return {
      zone,
      group: g,
      restPos: new THREE.Vector3(x, y, z),
      breakable: true,
      detached: false,
      vel: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
    };
  };

  const hlY = !frontLightBox.isEmpty() ? (frontLightBox.min.y + frontLightBox.max.y) * 0.5 : 0.68;
  const hlZ = !frontLightBox.isEmpty() ? frontLightBox.max.z - 0.05 : 2.08;
  const hlX = !frontLightBox.isEmpty() ? Math.max(0.55, Math.min(0.86, frontLightBox.max.x - 0.14)) : 0.68;

  const anchorHL = makeCornerAnchor('headlightL', hlX, hlY, hlZ);
  const anchorHR = makeCornerAnchor('headlightR', -hlX, hlY, hlZ);
  const mirrorAnchor =
    variant === 'x7'
      ? { x: 0.94, y: 1.24, z: 0.56 }
      : variant === 'lux'
        ? { x: 0.94, y: 1.03, z: 0.67 }
        : variant === 'muscle'
          ? { x: 1.02, y: 1.07, z: 0.31 }
          : variant === 'hyper'
            ? { x: 1.02, y: 0.94, z: 0.66 }
            : variant === 'w203'
              ? { x: 0.92, y: 0.92, z: 0.78 }
              : variant === 'mk2gti'
                ? { x: 0.82, y: 1.0, z: 0.95 }
                : variant === 'offroad'
                  ? { x: 1.11, y: 1.5, z: 0.53 }
                  : { x: 0.94, y: 0.96, z: 0.56 };
  const anchorML = makeCornerAnchor('mirrorL', mirrorAnchor.x, mirrorAnchor.y, mirrorAnchor.z);
  const anchorMR = makeCornerAnchor('mirrorR', -mirrorAnchor.x, mirrorAnchor.y, mirrorAnchor.z);

  const rigidAnchors: RigidAnchorRecord[] = [
    {
      zone: 'cabin',
      group: cabinGroup,
      restPos: new THREE.Vector3(0, 0.65, 0),
      breakable: false,
      detached: false,
      vel: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
    },
    anchorHL,
    anchorHR,
    anchorML,
    anchorMR,
  ];

  // Create 4 wheel corner hubs (FL, FR, RL, RR) using actual GLTF tire center coordinates!
  const cornerCenters: Array<{
    key: string;
    isFront: boolean;
    side: 1 | -1;
    pos: THREE.Vector3;
    radius: number;
    pivot: THREE.Group;
    spinGroup: THREE.Group;
  }> = [];

  for (const child of rootNode.children) {
    if (!isTireNode(child.name, variant)) continue;
    tmpBox.setFromObject(child);
    if (tmpBox.isEmpty()) continue;
    const center = tmpBox.getCenter(new THREE.Vector3());
    const size = tmpBox.getSize(new THREE.Vector3());
    const isFront = center.z > 0;
    const side: 1 | -1 = center.x >= 0 ? 1 : -1;
    // 0.48 cap: the pickup's 37-inch tire radius is 0.465 m normalised.
    const radius = Math.max(0.27, Math.min(0.48, size.y * 0.5));
    const pivot = new THREE.Group();
    pivot.name = `GLTF_WheelPivot_${isFront ? 'F' : 'R'}${side > 0 ? 'L' : 'R'}`;
    pivot.position.set(center.x, center.y, center.z);
    const spinGroup = new THREE.Group();
    spinGroup.name = `GLTF_WheelSpin_${isFront ? 'F' : 'R'}${side > 0 ? 'L' : 'R'}`;
    pivot.add(spinGroup);
    root.add(pivot);
    cornerCenters.push({
      key: `${isFront ? 'F' : 'R'}${side > 0 ? 'L' : 'R'}`,
      isFront,
      side,
      pos: center,
      radius,
      pivot,
      spinGroup,
    });
  }

  // Measure tire geometry's local-space radius & half-width for millimeter-accurate procedural tread & sidewall shader!
  let localTireRadius = 0.35;
  let localTireHalfW = 0.14;
  for (const child of rootNode.children) {
    if (!isTireNode(child.name, variant)) continue;
    let found = false;
    child.traverse((o) => {
      if (!found && o instanceof THREE.Mesh && o.geometry) {
        o.geometry.computeBoundingBox();
        const bb = o.geometry.boundingBox;
        if (bb && !bb.isEmpty()) {
          localTireRadius = Math.max(0.22, (bb.max.y - bb.min.y) * 0.5);
          localTireHalfW = Math.max(0.08, (bb.max.x - bb.min.x) * 0.5);
          found = true;
        }
      }
    });
    if (found) break;
  }

  // Shared per-car PBR materials (allocated ONCE per vehicle -> zero draw-call bloat, 60 FPS preserved!)
  const sharedTireMat = createPerformanceTireMaterial(ownedMaterials, localTireRadius, localTireHalfW);
  const sharedSideGlassMat = createSideTintedGlass(ownedMaterials, 0.22);
  const sharedAlumMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#cfd8e4'),
    metalness: 0.90,
    roughness: 0.23,
    envMapIntensity: 1.15,
  });
  const sharedAlcantaraMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#232934'),
    metalness: 0.02,
    roughness: 0.88,
    envMapIntensity: 0.52,
  });
  const sharedStitchMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#b0bccd'),
    metalness: 0.08,
    roughness: 0.52,
    envMapIntensity: 0.72,
  });
  const sharedLaserBlueMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#1974ff'),
    emissive: new THREE.Color('#0c54d4'),
    emissiveIntensity: 0.52,
    metalness: 0.28,
    roughness: 0.10, // was 0.12 + clearcoat 1.0 (thin accent stripes)
    envMapIntensity: 1.45,
  });
  ownedMaterials.push(sharedAlumMat, sharedAlcantaraMat, sharedStitchMat, sharedLaserBlueMat);

  const findNearestWheelCorner = (obj: THREE.Object3D) => {
    tmpBox.setFromObject(obj);
    const c = tmpBox.getCenter(new THREE.Vector3());
    let best = cornerCenters[0];
    let bestD = Infinity;
    for (const cc of cornerCenters) {
      const d = (c.x - cc.pos.x) ** 2 + (c.z - cc.pos.z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = cc;
      }
    }
    return best;
  };

  // Step 4: Bake & re-parent 100% of cleaned non-wheel parts into deformableMeshes for GPU skinning!
  const deformableMeshes: Array<{ mesh: THREE.Mesh; panel: PanelKind }> = [];
  // Hyper GT active wing: blade/lip meshes extracted by region below.
  const spoilerWingMeshes: THREE.Mesh[] = [];
  const usedGeometries = new Set<THREE.BufferGeometry>();
  const bakeMat = new THREE.Matrix4();
  const invParentMat = new THREE.Matrix4();
  let steeringWheel: THREE.Object3D | null = null;
  // F82 original gauge needles on pivot groups (animated live, Hugo
  // 2026-12-27); fuel/temp needles stay baked/static as modelled.
  const originalNeedles: { speedo?: THREE.Group; tacho?: THREE.Group } = {};
  let measuredSteerPos: THREE.Vector3 | undefined;
  let muscleDetailStats: MuscleDetailStats | null = null;
  let measuredDashPos: THREE.Vector3 | undefined;
  const windshieldBox = new THREE.Box3();

  const addBakedDeformablePart = (
    partObj: THREE.Object3D,
    targetParent: THREE.Group,
    panelKind: PanelKind,
    partName: string
  ) => {
    partObj.updateMatrixWorld(true);
    targetParent.updateMatrixWorld(true);
    invParentMat.copy(targetParent.matrixWorld).invert();

    const collected: THREE.Mesh[] = [];
    partObj.traverse((o) => {
      if (o instanceof THREE.Mesh && o.visible) {
        collected.push(o);
      }
    });

    for (const m of collected) {
      let geom = m.geometry;
      if (usedGeometries.has(geom)) {
        geom = geom.clone();
        m.geometry = geom;
        ownedGeometries.push(geom);
      } else {
        usedGeometries.add(geom);
      }

      bakeMat.multiplyMatrices(invParentMat, m.matrixWorld);
      geom.applyMatrix4(bakeMat);
      geom.computeBoundingSphere();

      if (dashboardMeshes.has(m)) {
        // G82/X7 dashboard meshes are the curved combined screens;
        // the F82 etkc centre screen keeps the flat y-v mapping.
        applyDriverFacingDashboardUVs(m, variant === 'g82' || variant === 'x7');
      }

      m.position.set(0, 0, 0);
      m.rotation.set(0, 0, 0);
      m.quaternion.identity();
      m.scale.set(1, 1, 1);
      m.updateMatrix();
      targetParent.add(m);

      let effectivePanel = panelKind;
      const mat = m.material as THREE.Material | undefined;
      const isTransparentGlass =
        mat !== undefined && (mat as THREE.MeshPhysicalMaterial).transparent === true;
      if (isTransparentGlass) {
        if (effectivePanel === 'doorL') {
          effectivePanel = 'doorGlassL';
        } else if (effectivePanel === 'doorR') {
          effectivePanel = 'doorGlassR';
        } else if (effectivePanel === 'other' && /glass/i.test(partName)) {
          effectivePanel = 'rearGlass';
        }
      }
      deformableMeshes.push({ mesh: m, panel: effectivePanel });
    }
  };

  root.updateMatrixWorld(true);
  const parts = [...rootNode.children];
  // Off-Road Pickup winding repair (Hugo zoom pass 2027-01-01): the
  // prepared asset ships doubleSided materials, but several generated /
  // decimated meshes have inverted triangle winding (signed volume < 0:
  // tires, rim faces, grille bar + backing, front bumper honeycomb).
  // The loader replaces asset materials with FrontSide shared materials,
  // so those faces were backface-culled in game: transparent grille,
  // tire sidewall missing (rim barrel read as a protruding drum).
  // Scope: pickup only, clone non-dynamic materials to DoubleSide.
  // Paint / lights / glass stay shared (Customize + emissive updates);
  // the tire + alloy shader materials cannot be cloned (onBeforeCompile
  // is lost on clone), so they are switched to DoubleSide in place --
  // closed wheels on the other cars only pay the extra fragment side.
  const offroadDoubleSideCache = new Map<THREE.Material, THREE.Material>();

  for (const part of parts) {
    const name = part.name;
    tmpBox.setFromObject(part);
    const partCenter = tmpBox.isEmpty() ? new THREE.Vector3() : tmpBox.getCenter(new THREE.Vector3());
    const panel = classifyPanel(name, variant, partCenter.x);
    const role = classifyAttachmentRole(name, variant);

    if (
      /^(M4_2024_dash|inmx7m60i_dash|ARm4_interior|w206_dash|mus_dash_top|hyp_dash|mk2_dash|rap_dials)$/i.test(name) &&
      !tmpBox.isEmpty()
    ) {
      measuredDashPos = partCenter.clone();
    }
    if (panel === 'windshield' && !tmpBox.isEmpty()) {
      windshieldBox.union(tmpBox);
    }

    const castsExteriorShadow =
      panel !== 'interior' &&
      panel !== 'engine' &&
      panel !== 'radSupport' &&
      panel !== 'grilleF' &&
      panel !== 'headlightL' &&
      panel !== 'headlightR' &&
      panel !== 'rear' &&
      panel !== 'windshield' &&
      panel !== 'doorGlassL' &&
      panel !== 'doorGlassR' &&
      panel !== 'rearGlass' &&
      role !== 'wheelSpin' &&
      role !== 'wheelCaliper' &&
      role !== 'wheelBrakeAssembly' &&
      role !== 'steer';

    // Track original material names before upgrading (used for F82 brake rotor vs caliper split)
    const rawMatNameMap = new WeakMap<THREE.Mesh, string>();
    part.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        // Zero/non-finite source normals -> NaN pixels -> black bloom
        // composite (Demon taillight, chase view). Repair at load.
        sanitizeGeometryNormals(o.geometry);
        const origMatName = (o.material as THREE.Material | undefined)?.name ?? '';
        rawMatNameMap.set(o, origMatName);
        o.frustumCulled = false;
        ownedGeometries.push(o.geometry);
        if (isBadgeMesh(o, variant)) {
          // Debadged: hide before the deformable bake collects visible
          // meshes, so logos leave rendering, shadows, skinning and
          // detachable groups in one move. No transparent material, no
          // ghost outline (backing plates are in the predicate).
          o.visible = false;
          o.castShadow = false;
          o.receiveShadow = false;
          return;
        }
        if (variant === 'f82' && /^ARm4_interior_.*badge/i.test(o.name)) {
          // Sparse interior geometry, not a logo: plain trim, not chrome.
          o.material = materials.interiorTrim;
          o.castShadow = false;
          o.receiveShadow = true;
          return;
        }
        if (variant === 'f82' && /ARm4_Details_D/i.test(o.name)) {
          // Grille/fender/cowl trim whose atlas contains badge artwork:
          // keep the trim geometry, neutralise the branded texture.
          o.material = materials.glossBlackTrim;
          o.castShadow = false;
          o.receiveShadow = true;
          return;
        }
        o.castShadow = castsExteriorShadow;
        o.receiveShadow =
          castsExteriorShadow ||
          role === 'wheelSpin' ||
          role === 'wheelCaliper' ||
          panel === 'grilleF' ||
          panel === 'headlightL' ||
          panel === 'headlightR' ||
          panel === 'rear' ||
          panel === 'windshield' ||
          panel === 'doorGlassL' ||
          panel === 'doorGlassR' ||
          panel === 'rearGlass';
        upgradeGltfMaterial(
          o,
          name,
          role,
          variant,
          materials,
          ownedMaterials,
          ownedTextures,
          maxAniso,
          dashboard.material,
          dashboard.centerMaterial,
          dashboard.combinedMaterial,
          dashboardMeshes,
          sharedTireMat,
          sharedSideGlassMat,
          sharedAlumMat,
          sharedAlcantaraMat,
          sharedStitchMat,
          sharedLaserBlueMat
        );
        if (variant === 'offroad') {
          const m = o.material as THREE.Material | undefined;
          if (m && m.side !== THREE.DoubleSide) {
            if (m === sharedTireMat || m === materials.alloyForgedDark) {
              m.side = THREE.DoubleSide;
            } else if (
              m !== materials.paint &&
              m !== materials.turnSignalAmber &&
              m !== materials.taillightBladeSoft &&
              m !== materials.headlightOpticSoft &&
              m !== materials.headlightLens &&
              m !== materials.reverseLight &&
              m !== materials.windshieldGlass &&
              m !== materials.mirrorGlass &&
              m !== sharedSideGlassMat &&
              m !== dashboard.material &&
              m !== dashboard.centerMaterial &&
              m !== dashboard.combinedMaterial
            ) {
              let ds = offroadDoubleSideCache.get(m);
              if (!ds) {
                ds = m.clone();
                ds.side = THREE.DoubleSide;
                offroadDoubleSideCache.set(m, ds);
                ownedMaterials.push(ds);
              }
              o.material = ds;
            }
          }
        }
      }
    });

    // Off-Road Pickup winding flip: tires, rim faces and the grille
    // bar/backing ship with inverted triangle winding (signed volume
    // < 0 measured in the asset). DoubleSide alone left the grille bar
    // grey (backface normal flip); flipping the index order makes the
    // authored outward normals the front faces again.
    if (variant === 'offroad') {
      part.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        if (!/^(rap_grille_bar|rap_grille_backing|rap_tire_|rap_rim_(fl|fr|rl|rr)$)/.test(o.name)) return;
        const idx = o.geometry.getIndex();
        if (!idx) return;
        const arr = idx.array as Uint16Array | Uint32Array;
        for (let t = 0; t + 2 < arr.length; t += 3) {
          const tmp = arr[t + 1];
          arr[t + 1] = arr[t + 2];
          arr[t + 2] = tmp;
        }
        idx.needsUpdate = true;
      });
    }

    // Off-Road Pickup exhaust balls: source muffler/frame end caps
    // merged into the bodyshell/chassis/body-misc shells (measured
    // components x 0.71-0.84, y 0.49-0.62, rear z -2.67) read as blue
    // balls under the bumper corners, duplicating the generated
    // exhaust tips. Cut the low rear corner region out of the merged
    // non-paint shells (bumper paint and tow hooks are untouched).
    if (
      variant === 'offroad' &&
      /^(rap_bodyshell|rap_chassis|rap_body_misc)$/.test(name)
    ) {
      const partMeshes: THREE.Mesh[] = [];
      part.traverse((o) => {
        if (o instanceof THREE.Mesh && o.visible && !/_rap_paint$/.test(o.name))
          partMeshes.push(o);
      });
      for (const m of partMeshes) {
        const { kept, extracted, extractedTris } = splitGeometryByRegion(
          m.geometry,
          (cx, cy, cz) => Math.abs(cx) > 0.66 && cy < 0.68 && cz < -2.25
        );
        if (extractedTris === 0) {
          kept.dispose();
          extracted.dispose();
          continue;
        }
        m.geometry = kept;
        ownedGeometries.push(kept);
        extracted.dispose();
        if (kept.getAttribute('position').count === 0) m.visible = false;
      }
    }

    // Off-Road Pickup tailgate fin: the source tailgate shells stick
    // out to |x| 0.827 low on the right, past the rebuilt tailgate face
    // (|x| 0.795), reading as a sheet-metal fin at the lower corner.
    // Trim low tailgate triangles outside the face width.
    if (variant === 'offroad' && name === 'rap_tailgate') {
      const partMeshes: THREE.Mesh[] = [];
      part.traverse((o) => {
        if (o instanceof THREE.Mesh && o.visible && o.name !== 'rap_tailgate_face')
          partMeshes.push(o);
      });
      for (const m of partMeshes) {
        const { kept, extracted, extractedTris } = splitGeometryByRegion(
          m.geometry,
          (cx, cy, cz) => Math.abs(cx) > 0.55 && cy < 1.2 && cz < -2.72
        );
        if (extractedTris === 0) {
          kept.dispose();
          extracted.dispose();
          continue;
        }
        m.geometry = kept;
        ownedGeometries.push(kept);
        extracted.dispose();
        if (kept.getAttribute('position').count === 0) m.visible = false;
      }
    }

    // Hyper GT active wing (Hugo 2026-12-27): the blade is merged into
    // hyp_body_shell, its chrome stanchions into hyp_exhaust and
    // hyp_spoiler is a small central lip (measured, see activeSpoiler.ts).
    // Cut blade + lip out by region into the animated rig and drop the
    // baked stanchions (procedural telescopic pistons replace them).
    // The wing region is separated from the deck by an empty band, so
    // the kept bodywork is untouched.
    if (
      variant === 'hyper' &&
      /^(hyp_body_shell|hyp_exhaust|hyp_spoiler)$/.test(name)
    ) {
      part.updateMatrixWorld(true);
      const extractPred =
        name === 'hyp_body_shell'
          ? (_cx: number, cy: number, cz: number) => cy > 1.12 && cz < -2.05
          : name === 'hyp_exhaust'
            ? (_cx: number, cy: number, cz: number) => cy > 0.95 && cz < -2.0
            : () => true;
      const partMeshes: THREE.Mesh[] = [];
      part.traverse((o) => {
        if (o instanceof THREE.Mesh && o.visible) partMeshes.push(o);
      });
      for (const m of partMeshes) {
        const { kept, extracted, extractedTris } = splitGeometryByRegion(
          m.geometry,
          extractPred
        );
        if (extractedTris === 0) {
          kept.dispose();
          extracted.dispose();
          continue;
        }
        m.geometry = kept;
        ownedGeometries.push(kept);
        if (kept.getAttribute('position').count === 0) m.visible = false;
        if (name === 'hyp_exhaust') {
          extracted.dispose(); // baked stanchions -> procedural pistons
        } else {
          extracted.applyMatrix4(m.matrixWorld);
          ownedGeometries.push(extracted);
          const wingMesh = new THREE.Mesh(extracted, m.material);
          wingMesh.name = `HyperGT_Spoiler_${name}`;
          spoilerWingMeshes.push(wingMesh);
        }
      }
    }

    if (variant === 'mk2gti' && /^mk2_needle_(speedo|tacho)$/.test(name)) {
      // Original dial faces stay; regenerated needles (source ones
      // were modelled along Z) sweep them from the measured dial
      // pivots in normalised coords (speedo x=0.404, tacho x=0.250,
      // y=0.899, z=1.000), resting pointing up like the F82.
      const needlePivot = new THREE.Group();
      needlePivot.name = `${name}_pivot`;
      needlePivot.position.set(
        name === 'mk2_needle_speedo' ? 0.404 : 0.250,
        0.899 - 0.65,
        1.0
      );
      cabinGroup.add(needlePivot);
      cabinGroup.updateMatrixWorld(true);
      needlePivot.updateMatrixWorld(true);
      needlePivot.attach(part);
      if (name === 'mk2_needle_speedo') originalNeedles.speedo = needlePivot;
      else originalNeedles.tacho = needlePivot;
    } else if (variant === 'w203' && name === 'w203_needle_speedo') {
      // Original speedo needle (Hugo: no added speedometer where the
      // model has one). Prepared geometry is baked in car space; the
      // measured dial pivot (normalised coords) is x=0.365, y=0.842,
      // z=0.769, needle resting pointing up like the F82.
      const needlePivot = new THREE.Group();
      needlePivot.name = 'w203_needle_speedo_pivot';
      needlePivot.position.set(0.365, 0.842 - 0.65, 0.769);
      cabinGroup.add(needlePivot);
      cabinGroup.updateMatrixWorld(true);
      needlePivot.updateMatrixWorld(true);
      needlePivot.attach(part);
      originalNeedles.speedo = needlePivot;
    } else if (variant === 'f82' && /^ARm4_needle_(speedo|tacho)$/.test(name)) {
      // Original needle: its group origin is the dial pivot (measured
      // speedo/tacho pivots in the model), so keep it rigid on the
      // cabin anchor like the steering wheel and rotate the pivot
      // live instead of baking it into the deformable skin.
      part.updateMatrixWorld(true);
      const pivotPos = part.getWorldPosition(new THREE.Vector3());
      const needlePivot = new THREE.Group();
      needlePivot.name = `${name}_pivot`;
      needlePivot.position.copy(pivotPos).sub(cabinGroup.position);
      cabinGroup.add(needlePivot);
      cabinGroup.updateMatrixWorld(true);
      needlePivot.updateMatrixWorld(true);
      needlePivot.attach(part);
      if (name === 'ARm4_needle_speedo') originalNeedles.speedo = needlePivot;
      else originalNeedles.tacho = needlePivot;
    } else if (role === 'wheelSpin') {
      const corner = findNearestWheelCorner(part);
      if (corner) {
        corner.spinGroup.attach(part);
      }
    } else if (role === 'wheelCaliper') {
      const corner = findNearestWheelCorner(part);
      if (corner) {
        corner.pivot.attach(part);
      }
    } else if (role === 'wheelBrakeAssembly') {
      // Split combined F82 brake disc + caliper node so rotor spins with wheel while caliper stays fixed!
      const corner = findNearestWheelCorner(part);
      if (corner) {
        const subMeshes: THREE.Mesh[] = [];
        part.traverse((o) => {
          if (o instanceof THREE.Mesh && o.visible) subMeshes.push(o);
        });
        for (const m of subMeshes) {
          const origName = rawMatNameMap.get(m) ?? '';
          if (origName === 'amdb11_brake.002') {
            corner.spinGroup.attach(m);
          } else {
            corner.pivot.attach(m);
          }
        }
      }
    } else if (role === 'steer') {
      measuredSteerPos = partCenter.clone();
      const steerPivot = new THREE.Group();
      steerPivot.name = 'GLTF_Steering_Pivot';
      steerPivot.position.set(partCenter.x, partCenter.y - 0.65, partCenter.z);
      cabinGroup.add(steerPivot);
      cabinGroup.updateMatrixWorld(true);
      steerPivot.updateMatrixWorld(true);
      steerPivot.attach(part);
      steeringWheel = steerPivot;
    } else if (role === 'doorL') {
      const doorPanelKind: PanelKind = panel === 'doorGlassL' ? 'doorGlassL' : 'doorL';
      addBakedDeformablePart(part, leftDoorPivot, doorPanelKind, name);
    } else if (role === 'doorR') {
      const doorPanelKind: PanelKind = panel === 'doorGlassR' ? 'doorGlassR' : 'doorR';
      addBakedDeformablePart(part, rightDoorPivot, doorPanelKind, name);
    } else if (role === 'doorRL' && leftRearDoorPivot) {
      addBakedDeformablePart(part, leftRearDoorPivot, 'doorRL', name);
    } else if (role === 'doorRR' && rightRearDoorPivot) {
      addBakedDeformablePart(part, rightRearDoorPivot, 'doorRR', name);
    } else {
      addBakedDeformablePart(part, deformableGroup, panel, name);
    }
  }

  // BeamNG Wheel Hardware Completion across ALL 4 corners of ALL 3 cars:
  // Ensures every wheel has a drilled/slotted brake rotor, vivid colored caliper, 5 machined lug nuts + center hub cap,
  // and dark recessed wheel-arch occlusion backing so tires sit planted inside deep arches!
  if (cornerCenters.length > 0) {
    // Shared rotor geometry (disc oriented along X axle with clean radial circular cap UVs for brakeRotor texture)
    const buildRotorGeo = (r: number): THREE.BufferGeometry => {
      const g = new THREE.CylinderGeometry(r, r, 0.026, 32, 1, false);
      g.rotateZ(Math.PI / 2);
      const pos = g.getAttribute('position');
      const norm = g.getAttribute('normal');
      const uv = g.getAttribute('uv');
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(norm.getX(i)) > 0.6) {
          const u = 0.5 + (pos.getZ(i) / (r * 2));
          const v = 0.5 + (pos.getY(i) / (r * 2));
          uv.setXY(i, u, v);
        }
      }
      uv.needsUpdate = true;
      ownedGeometries.push(g);
      return g;
    };

    const lugNutGeo = new THREE.CylinderGeometry(0.0085, 0.0095, 0.014, 6);
    lugNutGeo.rotateZ(Math.PI / 2);
    const hubCapRingGeo = new THREE.CylinderGeometry(0.036, 0.038, 0.010, 24);
    hubCapRingGeo.rotateZ(Math.PI / 2);
    const hubCapFaceGeo = new THREE.CircleGeometry(0.032, 24);
    const caliperBodyGeo = new THREE.BoxGeometry(0.068, 0.165, 0.088);
    const caliperBridgeGeo = new THREE.BoxGeometry(0.074, 0.118, 0.056);
    ownedGeometries.push(lugNutGeo, hubCapRingGeo, hubCapFaceGeo, caliperBodyGeo, caliperBridgeGeo);

    const rotorGeoCache = new Map<string, THREE.BufferGeometry>();
    const invSpinMat = new THREE.Matrix4();
    const tmpVert = new THREE.Vector3();

    for (const cc of cornerCenters) {
      cc.pivot.updateMatrixWorld(true);
      cc.spinGroup.updateMatrixWorld(true);

      let hasRotor = false;
      let hasCaliper = false;
      let measuredRimHalfW = 0.115;
      let hubFaceAbsX = 0;

      invSpinMat.copy(cc.spinGroup.matrixWorld).invert();
      cc.spinGroup.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          if (o.material === materials.brakeRotor) hasRotor = true;
          if (o.material === materials.alloyForgedDark || o.material === materials.alloyMachined) {
            const posAttr = o.geometry.getAttribute('position');
            if (posAttr) {
              const step = Math.max(1, Math.floor(posAttr.count / 1200));
              for (let i = 0; i < posAttr.count; i += step) {
                tmpVert.fromBufferAttribute(posAttr, i).applyMatrix4(o.matrixWorld).applyMatrix4(invSpinMat);
                const ax = Math.abs(tmpVert.x);
                const rad = Math.hypot(tmpVert.y, tmpVert.z);
                if (ax > measuredRimHalfW && ax < 0.22) measuredRimHalfW = ax;
                if (rad < 0.075 && ax > hubFaceAbsX && ax < 0.18) {
                  hubFaceAbsX = ax;
                }
              }
            }
          }
        }
      });
      cc.pivot.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material === materials.brakeCaliper) {
          hasCaliper = true;
        }
      });

      // Off-Road Pickup: 37" tire but 17" rim — radius-scaled rotor
      // (0.263) was wider than the rim and read as a silver disc.
      // Real Raptor disc ~350 mm dia.
      const rotorR =
        variant === 'offroad'
          ? cc.isFront
            ? 0.175
            : 0.165
          : Math.max(0.165, cc.radius * (cc.isFront ? 0.56 : 0.52));
      const rotorKey = rotorR.toFixed(3);
      let rotorGeo = rotorGeoCache.get(rotorKey);
      if (!rotorGeo) {
        rotorGeo = buildRotorGeo(rotorR);
        rotorGeoCache.set(rotorKey, rotorGeo);
      }

      const rotorX = cc.side * Math.max(0.015, measuredRimHalfW * 0.18);
      if (!hasRotor) {
        const rotorMesh = new THREE.Mesh(rotorGeo, materials.brakeRotor);
        rotorMesh.name = `Procedural_BrakeRotor_${cc.key}`;
        rotorMesh.position.set(rotorX, 0, 0);
        rotorMesh.frustumCulled = false;
        rotorMesh.receiveShadow = true;
        cc.spinGroup.add(rotorMesh);
      }

      if (!hasCaliper) {
        const calGroup = new THREE.Group();
        calGroup.name = `Procedural_BrakeCaliper_${cc.key}`;
        // Front calipers mounted cleanly behind axle (-Z), rear calipers forward (+Z)
        const calAngle = cc.isFront ? Math.PI * 0.88 : Math.PI * 0.12;
        const calDist = rotorR * 0.84;
        calGroup.position.set(
          rotorX + cc.side * 0.018,
          Math.sin(calAngle) * calDist,
          Math.cos(calAngle) * calDist
        );
        calGroup.rotation.x = cc.isFront ? -0.35 : 0.35;
        // Classic cars: small period calipers in dull grey, not the
        // huge red wedge of the modern cars (Golf capture).
        const classicCaliper = variant === 'mk2gti' || variant === 'w203' || variant === 'offroad';
        if (classicCaliper) calGroup.scale.setScalar(0.58);
        const calMat = classicCaliper ? materials.panelGapDark : materials.brakeCaliper;
        const calMain = new THREE.Mesh(caliperBodyGeo, calMat);
        calMain.frustumCulled = false;
        const calBridge = new THREE.Mesh(caliperBridgeGeo, calMat);
        calBridge.position.set(cc.side * 0.012, 0, 0);
        calBridge.frustumCulled = false;
        calGroup.add(calMain, calBridge);
        cc.pivot.add(calGroup);
      }

      // Flush 5-lug machined chrome wheel bolts + plain dark center hub
      // cap on every wheel corner (debadged: no procedural roundel)
      const outerHubX = cc.side * (hubFaceAbsX > 0.025 ? hubFaceAbsX + 0.004 : measuredRimHalfW * 0.58);
      const hubRing = new THREE.Mesh(hubCapRingGeo, materials.chrome);
      hubRing.name = `Wheel_HubCapRing_${cc.key}`;
      hubRing.position.set(outerHubX, 0, 0);
      hubRing.frustumCulled = false;
      cc.spinGroup.add(hubRing);

      const hubFace = new THREE.Mesh(hubCapFaceGeo, materials.alloyForgedDark);
      hubFace.name = `Wheel_HubCapFace_${cc.key}`;
      hubFace.position.set(outerHubX + cc.side * 0.006, 0, 0);
      hubFace.rotation.y = cc.side > 0 ? Math.PI / 2 : -Math.PI / 2;
      hubFace.frustumCulled = false;
      cc.spinGroup.add(hubFace);

      const lugR = 0.056;
      for (let b = 0; b < 5; b++) {
        const a = (b / 5) * Math.PI * 2;
        const lug = new THREE.Mesh(lugNutGeo, materials.chrome);
        lug.name = `Wheel_LugNut_${cc.key}_${b}`;
        lug.position.set(outerHubX + cc.side * 0.002, Math.sin(a) * lugR, Math.cos(a) * lugR);
        lug.frustumCulled = false;
        cc.spinGroup.add(lug);
      }

      // Dark matte recessed inner wheel-well backing (upper arch +Z -> +Y -> -Z, generously inboard so tires NEVER clip!)
      const archR = cc.radius + 0.075;
      const archGeo = new THREE.CylinderGeometry(
        archR,
        archR,
        0.18,
        18,
        1,
        true,
        Math.PI * 0.08,
        Math.PI * 0.84
      );
      archGeo.rotateZ(Math.PI / 2);
      const archPos = new THREE.Matrix4().makeTranslation(
        cc.pos.x - cc.side * (measuredRimHalfW + 0.095),
        cc.pos.y + 0.015,
        cc.pos.z
      );
      archGeo.applyMatrix4(archPos);
      archGeo.computeBoundingSphere();
      ownedGeometries.push(archGeo);
      const wheelWellMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color('#040507'),
        metalness: 0.02,
        roughness: 0.96,
        side: THREE.DoubleSide,
      });
      ownedMaterials.push(wheelWellMat);
      const archMesh = new THREE.Mesh(archGeo, wheelWellMat);
      archMesh.name = `WheelWell_InnerOcclusion_${cc.key}`;
      archMesh.frustumCulled = false;
      deformableGroup.add(archMesh);
      deformableMeshes.push({ mesh: archMesh, panel: 'body' });
    }
  }

  // Performance CS (F82): add solid sculpted CNC/carbon rear spoiler
  // mounting stanchions + trunk base plates & under-lip gasket baked
  // into deformableGroup with panel='trunk' so the spoiler NEVER
  // floats and deforms with the trunk. (No added instrument cluster:
  // the F82 model cluster is original and complete, Hugo 2026-12-27.)
  if (variant === 'f82') {
    const lipMeshes = deformableMeshes.filter((d) => /lip_carbon/i.test(d.mesh.name));
    const trunkMeshes = deformableMeshes.filter(
      (d) => d.panel === 'trunk' && /ARm4_trunk_ARm4_main/i.test(d.mesh.name)
    );
    if (lipMeshes.length > 0 && trunkMeshes.length > 0) {
      const lipBox = new THREE.Box3();
      for (const d of lipMeshes) {
        d.mesh.geometry.computeBoundingBox();
        if (d.mesh.geometry.boundingBox) lipBox.union(d.mesh.geometry.boundingBox);
      }
      const trunkBox = new THREE.Box3();
      for (const d of trunkMeshes) {
        d.mesh.geometry.computeBoundingBox();
        if (d.mesh.geometry.boundingBox) trunkBox.union(d.mesh.geometry.boundingBox);
      }
      if (!lipBox.isEmpty() && !trunkBox.isEmpty()) {
        const lipHalfW = (lipBox.max.x - lipBox.min.x) * 0.5;
        const lipCenterZ = (lipBox.min.z + lipBox.max.z) * 0.5;
        const lipDepthZ = Math.max(0.06, lipBox.max.z - lipBox.min.z);

        // Helper: sample actual Y height of a mesh group near (targetX, targetZ) for millimeter-accurate seating
        const sampleSurfaceY = (
          entries: Array<{ mesh: THREE.Mesh }>,
          targetX: number,
          targetZ: number,
          mode: 'min' | 'max'
        ): number | null => {
          let best = mode === 'min' ? Infinity : -Infinity;
          let found = false;
          for (const e of entries) {
            const pos = e.mesh.geometry.getAttribute('position');
            if (!pos) continue;
            for (let i = 0; i < pos.count; i++) {
              const vx = pos.getX(i);
              const vz = pos.getZ(i);
              if (Math.abs(vx - targetX) <= 0.055 && Math.abs(vz - targetZ) <= 0.075) {
                const vy = pos.getY(i);
                if (mode === 'min' ? vy < best : vy > best) {
                  best = vy;
                  found = true;
                }
              }
            }
          }
          return found ? best : null;
        };

        const mountMat = new THREE.MeshStandardMaterial({
          color: new THREE.Color('#14171d'),
          metalness: 0.72,
          roughness: 0.28,
          envMapIntensity: 1.15,
        });
        ownedMaterials.push(mountMat);

        const addTrunkHardware = (
          geo: THREE.BufferGeometry,
          px: number,
          py: number,
          pz: number,
          rx = 0,
          rz = 0,
          mat: THREE.Material = mountMat
        ) => {
          const m = new THREE.Matrix4().compose(
            new THREE.Vector3(px, py, pz),
            new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, rz)),
            new THREE.Vector3(1, 1, 1)
          );
          geo.applyMatrix4(m);
          geo.computeBoundingSphere();
          ownedGeometries.push(geo);
          const mesh = new THREE.Mesh(geo, mat);
          mesh.name = 'ARm4_spoiler_mount';
          mesh.castShadow = true;
          mesh.receiveShadow = true;
          mesh.frustumCulled = false;
          deformableGroup.add(mesh);
          deformableMeshes.push({ mesh, panel: 'trunk' });
        };

        // 2 primary sculpted inboard mounting brackets + trunk base pads + upper saddles
        const inboardX = lipHalfW * 0.46;
        for (const side of [-1, 1] as const) {
          const sx = side * inboardX;
          const lipBottomY = sampleSurfaceY(lipMeshes, sx, lipCenterZ, 'min') ?? lipBox.min.y;
          const trunkTopY = sampleSurfaceY(trunkMeshes, sx, lipCenterZ + 0.02, 'max') ?? (lipBottomY - 0.018);
          const yLow = Math.min(trunkTopY - 0.016, lipBottomY - 0.022);
          const yHigh = lipBottomY + 0.014;
          const postH = Math.max(0.028, yHigh - yLow);
          const postMidY = (yLow + yHigh) * 0.5;

          // Sculpted vertical mounting stanchion bridging trunk decklid to spoiler underside
          addTrunkHardware(
            new THREE.BoxGeometry(0.028, postH, Math.min(0.11, lipDepthZ * 0.68)),
            sx,
            postMidY,
            lipCenterZ + 0.012,
            0.14,
            0
          );
          // Chamfered trunk decklid base mounting foot (bolted firmly into trunk lid)
          addTrunkHardware(
            new THREE.BoxGeometry(0.068, 0.016, Math.min(0.125, lipDepthZ * 0.78)),
            sx,
            trunkTopY - 0.002,
            lipCenterZ + 0.016,
            0.08,
            0
          );
          // 2 recessed brushed-titanium CNC hex mounting bolts per trunk foot
          for (const bxOff of [-0.021, 0.021]) {
            addTrunkHardware(
              new THREE.CylinderGeometry(0.0045, 0.0045, 0.006, 6),
              sx + bxOff,
              trunkTopY + 0.007,
              lipCenterZ + 0.020,
              0.08,
              0,
              materials.chrome
            );
          }
          // Upper saddle collar hugging the spoiler underside
          addTrunkHardware(
            new THREE.BoxGeometry(0.056, 0.014, Math.min(0.105, lipDepthZ * 0.62)),
            sx,
            lipBottomY + 0.006,
            lipCenterZ + 0.008,
            0.06,
            0,
            materials.carbon
          );
        }

        // 2 outer shoulder support gussets anchoring the spoiler tips to the trunk corners
        const outerX = lipHalfW * 0.84;
        for (const side of [-1, 1] as const) {
          const sx = side * outerX;
          const lipBottomY = sampleSurfaceY(lipMeshes, sx, lipCenterZ + 0.015, 'min') ?? lipBox.min.y;
          const trunkTopY = sampleSurfaceY(trunkMeshes, sx, lipCenterZ + 0.03, 'max') ?? (lipBottomY - 0.016);
          const yLow = Math.min(trunkTopY - 0.014, lipBottomY - 0.02);
          const yHigh = lipBottomY + 0.012;
          const h = Math.max(0.022, yHigh - yLow);
          addTrunkHardware(
            new THREE.BoxGeometry(0.036, h, Math.min(0.09, lipDepthZ * 0.55)),
            sx,
            (yLow + yHigh) * 0.5,
            lipCenterZ + 0.022,
            0.12,
            side * 0.14
          );
        }

        // Contoured full-width recessed mounting gasket under the spoiler leading edge (eliminates floating gap!)
        const centerLipY = sampleSurfaceY(lipMeshes, 0, lipCenterZ + 0.01, 'min') ?? lipBox.min.y;
        const centerTrunkY = sampleSurfaceY(trunkMeshes, 0, lipCenterZ + 0.025, 'max') ?? (centerLipY - 0.014);
        const stripH = Math.max(0.020, centerLipY + 0.012 - (centerTrunkY - 0.012));
        addTrunkHardware(
          new THREE.BoxGeometry(lipHalfW * 1.72, stripH, Math.min(0.065, lipDepthZ * 0.42)),
          0,
          (centerLipY + 0.012 + centerTrunkY - 0.012) * 0.5,
          lipCenterZ + 0.024,
          0.10,
          0
        );
      }
    }

  }

  // Hugo 2026-12-31 (evening): the added X7 centre screen unit is
  // removed (no speedometer/screen in any car except the Demon); the
  // model's own dashscreen stays in place, switched off below.

  // New-car cockpit completion (2026-12-27): none of these models has
  // an exploitable original cluster (Muscle: no dash/seats/wheel at
  // all; Hyper: carbon cluster surround only; Luxury Sedan: blank
  // binnacle, no gauges_screen node, centre screen a real full mesh
  // that stays), so the needle cluster + ONE centre screen are added
  // at the measured dash positions; Muscle also gets a simple dash,
  // console, seats and a steering wheel on the rigid cabin anchor.
  // Classic Sedan keeps its original dial strip + speedo needle, so
  // only the ONE centre screen is added there.
  if (variant === 'lux' || variant === 'muscle' || variant === 'hyper' || variant === 'w203' || variant === 'mk2gti') {
    const isMuscle = variant === 'muscle';
    const isLux = variant === 'lux';
    const isW203 = variant === 'w203';
    const isMk2 = variant === 'mk2gti';
    const steerPos = isMuscle
      ? new THREE.Vector3(0.38, 0.86, 0.52)
      : isLux
        ? (measuredSteerPos ?? new THREE.Vector3(0.4, 0.9, 0.45))
        : (measuredSteerPos ?? new THREE.Vector3(0.39, 0.74, 0.64));
    if (isMuscle) measuredSteerPos = steerPos.clone();

    const addInteriorBox = (
      w: number, h: number, d: number,
      x: number, y: number, z: number,
      mat: THREE.Material, rx = 0
    ) => {
      const geo = new THREE.BoxGeometry(w, h, d);
      geo.applyMatrix4(
        new THREE.Matrix4().compose(
          new THREE.Vector3(x, y, z),
          new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, 0, 0)),
          new THREE.Vector3(1, 1, 1)
        )
      );
      geo.computeBoundingSphere();
      ownedGeometries.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = isMuscle ? 'mus_procedural_interior' : isLux ? 'lux_procedural_interior' : 'hyp_procedural_interior';
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      deformableGroup.add(mesh);
      deformableMeshes.push({ mesh, panel: 'interior' });
      return mesh;
    };

    if (isMuscle) {
      // Detailed supercharged V8 engine bay + sculpted interior
      // (Hugo 2026-12-28), merged per material, deformable panels.
      const detail = buildMuscleDemonDetail(
        ownedGeometries,
        ownedMaterials,
        ownedTextures,
        leftDoorPivot.position.clone(),
        rightDoorPivot.position.clone()
      );
      muscleDetailStats = detail.stats;
      for (const entry of detail.entries) {
        const parent =
          entry.parent === 'doorL'
            ? leftDoorPivot
            : entry.parent === 'doorR'
              ? rightDoorPivot
              : deformableGroup;
        parent.add(entry.mesh);
        deformableMeshes.push({ mesh: entry.mesh, panel: entry.panel });
      }
      const steerPivot = detail.steeringWheel;
      steerPivot.position.set(steerPos.x, steerPos.y - 0.65, steerPos.z);
      steerPivot.rotation.x = -0.32;
      cabinGroup.add(steerPivot);
      steeringWheel = steerPivot;
    }

    // Needle cluster behind the wheel (+ one centre screen, except
    // Luxury Sedan whose model centre screen is kept as-is, and
    // Classic Sedan whose original cluster stays).
    const clusterW = isLux ? 0.21 : 0.26;
    const clusterH = 0.1;
    const clusterPos = isLux
      ? new THREE.Vector3(steerPos.x - 0.054, steerPos.y + 0.045, steerPos.z + 0.17)
      : isMuscle
        ? new THREE.Vector3(steerPos.x, steerPos.y + 0.09, steerPos.z + 0.05)
        : new THREE.Vector3(steerPos.x, steerPos.y + 0.04, steerPos.z + 0.15);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.14, Math.PI, 0));
    if (isMuscle) {
    const clusterGeo = new THREE.PlaneGeometry(clusterW, clusterH, 4, 2);
    clusterGeo.applyMatrix4(
      new THREE.Matrix4().compose(clusterPos, q, new THREE.Vector3(1, 1, 1))
    );
    clusterGeo.computeBoundingSphere();
    ownedGeometries.push(clusterGeo);
    const clusterMesh = new THREE.Mesh(clusterGeo, dashboard.material);
    clusterMesh.name = isMuscle ? 'mus_needle_cluster' : isLux ? 'lux_needle_cluster' : 'hyp_needle_cluster';
    clusterMesh.frustumCulled = false;
    applyDriverFacingDashboardUVs(clusterMesh);
    deformableGroup.add(clusterMesh);
    deformableMeshes.push({ mesh: clusterMesh, panel: 'interior' });
    addInteriorBox(clusterW + 0.02, clusterH + 0.02, 0.014,
      clusterPos.x, clusterPos.y, clusterPos.z + 0.01, materials.interiorTrim, -0.14);
    }

    // Hugo 2026-12-31 (evening): no added speedometer/screen in any
    // car except the Demon; the Hatch keeps only its original dials.
    if (isMuscle) {
    const centerPos = isMuscle
      ? new THREE.Vector3(0, 1.0, 0.6)
      : isW203
        ? new THREE.Vector3(0, 0.88, 0.72)
        : isMk2
          ? new THREE.Vector3(0, 0.9, 0.92)
          : new THREE.Vector3(0.02, 0.84, 0.92);
    const centerW = isW203 ? 0.24 : isMk2 ? 0.22 : 0.3;
    const centerH = isW203 ? 0.12 : isMk2 ? 0.11 : 0.15;
    const centerGeo = new THREE.PlaneGeometry(centerW, centerH, 4, 2);
    centerGeo.applyMatrix4(
      new THREE.Matrix4().compose(centerPos, q, new THREE.Vector3(1, 1, 1))
    );
    centerGeo.computeBoundingSphere();
    ownedGeometries.push(centerGeo);
    const centerMesh = new THREE.Mesh(centerGeo, dashboard.centerMaterial);
    centerMesh.name = isMuscle ? 'mus_center_screen' : isW203 ? 'w203_center_screen' : isMk2 ? 'mk2_center_screen' : 'hyp_center_screen';
    centerMesh.frustumCulled = false;
    applyDriverFacingDashboardUVs(centerMesh);
    deformableGroup.add(centerMesh);
    deformableMeshes.push({ mesh: centerMesh, panel: 'interior' });
    addInteriorBox(centerW + 0.02, centerH + 0.02, 0.014,
      centerPos.x, centerPos.y, centerPos.z + 0.01, materials.interiorTrim, -0.14);
    }
  }

  // Hugo 2026-12-31 (evening): no speedometer/screen in any car
  // except the Demon (muscle). Original clusters integrated in the
  // models (F82/W203/Mk2 needle dials, X7 dashscreen) are NOT torn
  // out (that would leave holes in the dashboards): they stay in
  // place switched OFF -- needles parked at rest, X7 texture dimmed
  // with its baked "0", no live digit composited.
  if (variant === 'f82' || variant === 'x7' || variant === 'w203' || variant === 'mk2gti' || variant === 'offroad') {
    if (variant === 'x7') {
      const dashEntry = deformableMeshes.find((d) => /dashscreen/i.test(d.mesh.name));
      const srcMat = dashEntry?.mesh.material as THREE.MeshStandardMaterial | undefined;
      if (dashEntry && srcMat && srcMat.map) {
        srcMat.emissive = new THREE.Color('#ffffff');
        srcMat.emissiveMap = srcMat.map;
        srcMat.emissiveIntensity = 0.28;
        srcMat.roughness = 0.35;
        srcMat.metalness = 0;
        srcMat.needsUpdate = true;
        ownedMaterials.push(srcMat);
      }
    }
    const needleAxis = new THREE.Vector3(0.01, 0.223, -1).normalize();
    const parkNeedles = () => {
      if (originalNeedles.speedo) {
        originalNeedles.speedo.quaternion.setFromAxisAngle(
          needleAxis,
          originalNeedleAngleRad(0)
        );
      }
      if (originalNeedles.tacho) {
        originalNeedles.tacho.quaternion.setFromAxisAngle(
          needleAxis,
          originalNeedleAngleRad(0)
        );
      }
    };
    parkNeedles();
    dashboard.update = () => {
      parkNeedles();
    };
  }

  // Procedural windshield wipers (no wiper meshes in any GLTF model):
  // TANDEM layout like the real cars (Hugo 2026-12-26: the old opposed
  // pair parked crossed in the middle and opened like scissors). Both
  // blades park pointing at the passenger side (-X) stacked along the
  // cowl and sweep together toward the driver A-pillar (+X); driver
  // blade longer and reaching further, passenger shorter (real sizes:
  // G82 600/475 mm, F82 600/450, X7 650/500). Pivots under cabinGroup
  // (rigid anchor carries pose/crash), sweep plane tilted to the
  // measured glass rake, arm+blade merged into 1 geometry each
  // (2 draw calls/car), NOT in deformableMeshes (no GPU skinning).
  const wipers: WiperRig = (() => {
    const hasGlass = !windshieldBox.isEmpty();
    const bounds = hasGlass
      ? {
          minX: windshieldBox.min.x, maxX: windshieldBox.max.x,
          minY: windshieldBox.min.y, maxY: windshieldBox.max.y,
          minZ: windshieldBox.min.z, maxZ: windshieldBox.max.z,
        }
      : null;
    // Fallback glass ~1.35x0.65 m raked ~28 deg if a model hides it.
    const minX = bounds?.minX ?? -0.67;
    const maxX = bounds?.maxX ?? 0.67;
    const halfW = Math.max(0.45, (maxX - minX) / 2);
    const cowlY = (bounds?.minY ?? 0.92) + 0.01;
    const topY = bounds?.maxY ?? 1.42;
    const cowlZ = (bounds?.maxZ ?? 0.78) - 0.02;
    const rakeDz = Math.max(0.05, (bounds?.maxZ ?? 0.78) - (bounds?.minZ ?? 0.42));
    const rakeDy = Math.max(0.1, topY - (bounds?.minY ?? 0.92));
    const rake = Math.atan2(rakeDz, rakeDy);
    const slopeLen = Math.hypot(rakeDy, rakeDz);
    // Asymmetric tandem pivots: driver pivot left-of-centre, passenger
    // pivot just right of centre, so both parked blades lie along the
    // cowl pointing passenger-side without leaving the glass.
    const pivotXs: [number, number] = [
      Math.min(0.32, Math.max(0.2, halfW * 0.39)),
      -Math.min(0.22, Math.max(0.13, halfW * 0.24)),
    ];
    const bladeLens: [number, number] =
      variant === 'x7'
        ? [0.65, 0.5]
        : variant === 'offroad'
          ? [0.6, 0.5]
          : variant === 'mk2gti'
            ? [0.53, 0.45]
          : variant === 'f82' || variant === 'lux' || variant === 'w203'
            ? [0.6, 0.475]
          : variant === 'muscle'
            ? [0.56, 0.56]
            : variant === 'hyper'
              ? [0.65, 0.55]
              : [0.6, 0.475];
    // Tip radius = arm reach to blade centre + half the blade; capped
    // by the measured glass slope so the tip stays on the glass.
    const tipRadii: [number, number] = [
      Math.min(bladeLens[0] + 0.06, slopeLen * 0.97),
      Math.min(bladeLens[1] + 0.03, slopeLen * 0.82),
    ];
    // Night-cockpit readability (Mac playtest: blades invisible in
    // rain/night): lighter satin finish catching dash/headlight spill
    // + thicker sections below. Still black hardware, just readable.
    const wiperMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#33383f'),
      roughness: 0.46,
      metalness: 0.5,
      envMapIntensity: 1.05,
    });
    ownedMaterials.push(wiperMat);
    const pivots: THREE.Group[] = [];
    const sweeps: THREE.Group[] = [];
    const bladeMeshes: THREE.Mesh[] = [];
    for (let i = 0; i < 2; i++) {
      const tilt = new THREE.Group();
      tilt.name = i === 0 ? 'GLTF_Wiper_Pivot_L' : 'GLTF_Wiper_Pivot_R';
      // Blade rides ~8 mm off the glass (inner face), arm proud of it;
      // the stacked park angles keep the overlapping parked blades
      // apart in the glass plane, so no extra offset is needed.
      // Pivot sits 35 mm DOWN-slope of the glass bottom edge, on the
      // cowl like the real shaft (Hugo 2026-12-27: parked blades must
      // lie at the very bottom of the glass, not float up it).
      const proud = 0.006;
      const pivotDrop = 0.035;
      tilt.position.set(
        pivotXs[i],
        cowlY - 0.65 - Math.cos(rake) * pivotDrop + Math.sin(rake) * proud,
        cowlZ + Math.sin(rake) * pivotDrop + Math.cos(rake) * proud
      );
      tilt.rotation.x = -rake;
      const sweep = new THREE.Group();
      tilt.add(sweep);
      const bladeLen = bladeLens[i];
      const tipR = tipRadii[i];
      const bladeInnerR = Math.max(0.02, tipR - bladeLen);
      const bladeCenterR = bladeInnerR + bladeLen / 2;
      // Flat blade hugging the glass + aero spoiler strip on top.
      const bladeGeo = new THREE.BoxGeometry(0.019, bladeLen, 0.011);
      bladeGeo.translate(0, bladeCenterR, 0.008);
      const spoilerGeo = new THREE.BoxGeometry(0.026, bladeLen * 0.92, 0.007);
      spoilerGeo.translate(0, bladeCenterR, 0.017);
      // Arm: stout base from the hub, slimmer reach to the blade
      // centre clip, riding proud of the blade like a real arm.
      const armEndR = bladeInnerR + bladeLen * 0.46;
      const armBaseGeo = new THREE.BoxGeometry(0.021, 0.2, 0.01);
      armBaseGeo.translate(0, 0.08, 0.024);
      const armGeo = new THREE.BoxGeometry(0.015, Math.max(0.05, armEndR - 0.14), 0.008);
      armGeo.translate(0, (0.14 + armEndR) / 2, 0.026);
      const clipGeo = new THREE.BoxGeometry(0.024, 0.045, 0.016);
      clipGeo.translate(0, armEndR, 0.018);
      const hubGeo = new THREE.CylinderGeometry(0.02, 0.024, 0.028, 12);
      hubGeo.rotateX(Math.PI / 2);
      hubGeo.translate(0, 0, 0.012);
      const geo =
        mergeGeometries([bladeGeo, spoilerGeo, armBaseGeo, armGeo, clipGeo, hubGeo]) ?? bladeGeo;
      ownedGeometries.push(geo);
      const mesh = new THREE.Mesh(geo, wiperMat);
      mesh.name = i === 0 ? 'GLTF_Wiper_L' : 'GLTF_Wiper_R';
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.frustumCulled = false;
      sweep.add(mesh);
      cabinGroup.add(tilt);
      pivots.push(tilt);
      sweeps.push(sweep);
      bladeMeshes.push(mesh);
    }
    // Blade lip flip: the rubber edge trails behind the direction of
    // travel and snaps over to the other lean just after each
    // reversal. Modelled as a small roll of the whole arm+blade
    // assembly around the blade's long axis, eased toward the lean
    // for the current stroke direction (rate tied to blade speed, so
    // the flip happens as the blade accelerates away from the dead
    // centre, not while it dwells there).
    let prevAngle01 = 0;
    let bladeRoll = 0;
    const setAngle = (angle01: number) => {
      // Tandem: same rotation direction for both blades, constant
      // per-blade offset from WIPER_BLADES (shared with the shader).
      const delta = angle01 - prevAngle01;
      prevAngle01 = angle01;
      if (Math.abs(delta) > 0.0004) {
        const target = delta > 0 ? 0.1 : -0.1;
        bladeRoll += (target - bladeRoll) * Math.min(1, Math.abs(delta) * 7 + 0.12);
      }
      for (let i = 0; i < 2; i++) {
        sweeps[i].rotation.z = THREE.MathUtils.degToRad(wiperBladeDeg(i, angle01));
        bladeMeshes[i].rotation.y = bladeRoll;
      }
    };
    setAngle(0);
    return { pivots, sweeps, setAngle, pivotXs, tipRadii, bounds };
  })();

  // Attach accurately aligned SRS Airbags & 4-corner Hazard Lights inside the rigid cabin/headlight anchors
  const airbags = buildAirbagRig(
    cabinGroup,
    ownedGeometries,
    ownedMaterials,
    {
      steerPos: measuredSteerPos,
      dashPos: measuredDashPos,
    },
    ownedTextures,
    normBodyBox.max.y
  );

  const rearY = !rearLightBox.isEmpty() ? (rearLightBox.min.y + rearLightBox.max.y) * 0.5 : variant === 'x7' ? 1.12 : variant === 'hyper' ? 0.72 : 0.85;
  const rearZ = !rearLightBox.isEmpty() ? rearLightBox.min.z + 0.04 : normBodyBox.min.z + 0.14;
  const rearX = !rearLightBox.isEmpty() ? Math.max(0.55, Math.min(0.84, rearLightBox.max.x - 0.14)) : 0.63;
  const hazardLights = buildHazardLightRig(
    anchorHL.group,
    cabinGroup,
    (on) => materials.setTurnSignal(on),
    {
      frontX: hlX,
      frontY: hlY,
      frontZ: hlZ,
      rearX,
      rearY,
      rearZ,
    }
  );

  // Order wheels consistently: FL, FR, RL, RR
  cornerCenters.sort((a, b) => {
    if (a.isFront !== b.isFront) return a.isFront ? -1 : 1;
    return b.side - a.side;
  });

  const wheels: WheelAssemblyRecord[] = cornerCenters.map((cc) => ({
    pivot: cc.pivot,
    spinGroup: cc.spinGroup,
    baseX: cc.pivot.position.x,
    baseY: cc.pivot.position.y,
    baseZ: cc.pivot.position.z,
    radius: cc.radius,
    isFront: cc.isFront,
    side: cc.side,
    detached: false,
    vel: new THREE.Vector3(),
    angVel: new THREE.Vector3(),
  }));

  // Measured camera anchors per model (the tall SUV must not reuse coupe
  // offsets): eye sits behind/above the real steering wheel, hood cam just
  // above the real hood panel, chase framing from real body height/length.
  const hoodBox = new THREE.Box3();
  const trunkBox = new THREE.Box3();
  for (const dm of deformableMeshes) {
    if (dm.panel !== 'hood' && dm.panel !== 'trunk') continue;
    dm.mesh.geometry.computeBoundingBox();
    if (!dm.mesh.geometry.boundingBox) continue;
    if (dm.panel === 'hood') hoodBox.union(dm.mesh.geometry.boundingBox);
    else trunkBox.union(dm.mesh.geometry.boundingBox);
  }
  const bodyHeight = Math.max(1.1, normBodyBox.max.y);
  const bodyLength = Math.max(3.5, normBodyBox.max.z - normBodyBox.min.z);
  const steer = measuredSteerPos ?? new THREE.Vector3(0.34, 0.72, 0.14);
  const eyeY = Math.min(steer.y + 0.27, bodyHeight - 0.20);
  const cameraAnchors: CarCameraAnchors = {
    eye: { x: steer.x, y: eyeY, z: steer.z - 0.58 },
    hood: {
      x: 0,
      y: !hoodBox.isEmpty() ? hoodBox.max.y + 0.14 : bodyHeight - 0.05,
      z: !hoodBox.isEmpty()
        ? Math.min(hoodBox.max.z - 0.25, (hoodBox.min.z + hoodBox.max.z) * 0.5 + 0.35)
        : 0.35,
    },
    bodyHeight,
    bodyLength,
  };

  // Active spoiler rig on its own rigid anchor: follows the rear cage
  // deformation (getCornerAnchorPose 'spoiler'), is captured/applied by
  // replay as anchor slot 5, and resets with the other anchors.
  let spoiler: ActiveSpoilerRig | null = null;
  if (variant === 'hyper' && spoilerWingMeshes.length > 0) {
    const wingBox = new THREE.Box3();
    for (const m of spoilerWingMeshes) {
      m.geometry.computeBoundingBox();
      if (m.geometry.boundingBox) wingBox.union(m.geometry.boundingBox);
    }
    const wingCenter = wingBox.getCenter(new THREE.Vector3());
    for (const m of spoilerWingMeshes) {
      m.geometry.translate(-wingCenter.x, -wingCenter.y, -wingCenter.z);
      m.geometry.computeBoundingSphere();
    }
    const spoilerGroup = new THREE.Group();
    spoilerGroup.name = 'GLTF_Anchor_spoiler';
    spoilerGroup.position.set(
      SPOILER_ANCHOR_REST.x,
      SPOILER_ANCHOR_REST.y,
      SPOILER_ANCHOR_REST.z
    );
    root.add(spoilerGroup);
    rigidAnchors.push({
      zone: 'spoiler',
      group: spoilerGroup,
      restPos: new THREE.Vector3(
        SPOILER_ANCHOR_REST.x,
        SPOILER_ANCHOR_REST.y,
        SPOILER_ANCHOR_REST.z
      ),
      breakable: false,
      detached: false,
      vel: new THREE.Vector3(),
      angVel: new THREE.Vector3(),
    });
    spoiler = buildActiveSpoilerRig(
      spoilerGroup,
      spoilerWingMeshes,
      wingCenter,
      ownedGeometries,
      ownedMaterials
    );
  }

  root.updateMatrixWorld(true);

  return {
    root,
    bodyAssembly,
    cameraAnchors,
    carScale,
    deformableMeshes,
    rigidAnchors,
    wheels,
    leftDoorPivots: leftRearDoorPivot ? [leftDoorPivot, leftRearDoorPivot] : [leftDoorPivot],
    rightDoorPivots: rightRearDoorPivot ? [rightDoorPivot, rightRearDoorPivot] : [rightDoorPivot],
    steeringWheel,
    wipers,
    spoiler,
    detailStats: muscleDetailStats,
    hoodHinge: hoodBox.isEmpty()
      ? null
      : { y: hoodBox.max.y - 0.03, z: hoodBox.min.z + 0.04 },
    trunkHinge: trunkBox.isEmpty()
      ? null
      : variant === 'offroad'
        ? // Tailgate: hinge at the BOTTOM rear edge of the bed gate.
          { y: trunkBox.min.y + 0.03, z: trunkBox.min.z + 0.04 }
        : { y: trunkBox.max.y - 0.03, z: trunkBox.max.z - 0.04 },
    trunkHingeMode: variant === 'offroad' ? 'tailgate' : 'lid',
    airbags,
    hazardLights,
    dashboard,
    ownedMaterials,
    ownedGeometries,
    ownedTextures,
    dispose() {
      dashboard.dispose();
      for (const g of ownedGeometries) g.dispose();
      for (const m of ownedMaterials) m.dispose();
      for (const t of ownedTextures) t.dispose();
    },
  };
}

/**
 * 6-DOF Airbus A320-200 Flight Dynamics & Oleo-Pneumatic Landing Gear Physics Engine
 * Pure TypeScript (zero Three.js dependency) — deterministic, sub-stepped at 120-240 Hz.
 *
 * Coordinate System (matches FlexWeb world & GLTF normalized aircraft frame):
 *  - World: +Y Up (runway tarmac y = 0), +Z North (Runway 36 heading = 000°), +X Left (West / Port)
 *  - Body:  +Z Nose forward, +Y Up (fin), +X Left wing (port)
 *  - Euler order 'YXZ' (heading yaw around Y, pitch around body X, bank roll around body Z):
 *      pitchRad > 0 => nose UP
 *      rollRad  > 0 => right wing DOWN (right bank, since +X is left wing)
 *      yawRad   > 0 => nose turns LEFT (counter-clockwise looking from above)
 *
 * Physics modeled:
 *  - Barometric atmosphere rho(h) = rho0 * exp(-h / 8500)
 *  - High-bypass twin turbofan thrust (CFM56-5B4 class: 2 x 118 kN) with spool lag, density lapse & thrust reversers
 *  - Airfoil lift/drag polar with Flaps 0/1/2/FULL (CL0, CL_max, CD0)
 *  - Continuous sigmoid pre-/post-stall separation curve blended with flat-plate flow (real stall break & recovery)
 *  - Analytical Wing-in-Ground Effect (McCormick/Phillips formula based on h / wingspan)
 *  - Induced drag (CL^2 / (pi * AR * e)), spoiler/speedbrake drag & landing gear parasite drag
 *  - 3-axis rotational stability & damping (static pitch stability Cm_alpha, dihedral Cl_beta, fin weathercock Cn_beta,
 *    rate damping Cmq/Clp/Cnr, dynamic-pressure-scaled elevator/aileron/rudder authority & gentle bank coordination)
 *  - Independent 3-strut Oleo-Pneumatic Tricycle Landing Gear (Nose, Main L, Main R):
 *      * Polytropic nitrogen gas spring: F_s = F0 * ((V0 / (V0 - s))^gamma - 1) + precharge
 *      * Asymmetric hydraulic orifice damping (firm compression, slower controlled rebound + quadratic term)
 *      * Tire deflection + Coulomb rolling friction + anti-skid wheel braking + nose-wheel steering (speed-faded)
 *      * Real static weight distribution (~13% nose / ~87% main gear)
 *      * Hard-landing touchdown sink-rate tracking (fpm, G-load) & structural collapse detection
 */

import {
  A320SoftBodyLattice,
  DetachedPoseQuery,
  SoftBodyRegion,
} from './aircraftSoftBody';

export type FlapSetting = 0 | 1 | 2 | 3; // 0 = CLEAN, 1 = 1+F, 2 = 2, 3 = FULL

export interface FlightControls {
  pitch: number; // -1 = nose down (W/Up), +1 = nose up (S/Down)
  roll: number; // -1 = bank right (D/Right), +1 = bank left (A/Left)
  yaw: number; // -1 = rudder right (E), +1 = rudder left (Q)
  throttle: number; // 0..1 command
  brakes: boolean;
  reverseThrust: boolean;
  spoilers: boolean;
  gearDown: boolean;
  flaps: FlapSetting;
}

export interface GearStrutState {
  id: 'nose' | 'mainL' | 'mainR';
  /** Body-local tire contact anchor when strut is FULLY extended (y = contact offset below CG). */
  bodyX: number;
  bodyY: number;
  bodyZ: number;
  maxStroke: number;
  compressionM: number; // 0..maxStroke
  compressionFrac: number; // 0..1
  compressionVel: number; // m/s (+ compressing)
  forceN: number;
  onGround: boolean;
  worldY: number;
}

export interface FlightTelemetry {
  airspeedKt: number;
  airspeedKmh: number;
  groundSpeedKt: number;
  altitudeM: number;
  altitudeFt: number;
  vsFpm: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
  aoaDeg: number;
  sideslipDeg: number;
  throttlePct: number;
  n1Pct: number;
  gLoad: number;
  flaps: FlapSetting;
  gearDown: boolean;
  gearProgress: number; // 0 = retracted, 1 = extended
  brakesOn: boolean;
  spoilersOn: boolean;
  reverseActive: boolean;
  onGround: boolean;
  stallWarning: boolean;
  stalled: boolean;
  crashed: boolean;
  crashReason: string;
  detachedCount: number;
  engineFire: boolean;
  fireIntensity: number;
  maxDeformM: number;
  crushedNodes: number;
  airframeDamagePct: number;
  touchdownFpm: number | null;
  touchdownG: number;
  runwayOffsetM: number;
  gear: [GearStrutState, GearStrutState, GearStrutState];
  worldX: number;
  worldY: number;
  worldZ: number;
  onRunway: boolean;
}

export type BreakupPartId =
  | 'fuseNose'
  | 'fuseTail'
  | 'wingL'
  | 'wingR'
  | 'engineL'
  | 'engineR'
  | 'tailL'
  | 'tailR'
  | 'fin'
  | 'gearNose'
  | 'gearMainL'
  | 'gearMainR';

export const ALL_BREAKUP_PARTS: readonly BreakupPartId[] = [
  'fuseNose',
  'fuseTail',
  'wingL',
  'wingR',
  'engineL',
  'engineR',
  'tailL',
  'tailR',
  'fin',
  'gearNose',
  'gearMainL',
  'gearMainR',
];

export const PART_SPECS: Record<
  BreakupPartId,
  { px: number; py: number; pz: number; massKg: number; radiusM: number; drag: number }
> = {
  fuseNose: { px: 0.0, py: 0.15, pz: 11.8, massKg: 6200, radiusM: 1.85, drag: 0.015 },
  fuseTail: { px: 0.0, py: 0.45, pz: -14.2, massKg: 5400, radiusM: 1.65, drag: 0.018 },
  wingL: { px: 9.2, py: 0.0, pz: -2.2, massKg: 4200, radiusM: 1.35, drag: 0.016 },
  wingR: { px: -9.2, py: 0.0, pz: -2.2, massKg: 4200, radiusM: 1.35, drag: 0.016 },
  engineL: { px: 5.64, py: -2.05, pz: 2.0, massKg: 2400, radiusM: 1.25, drag: 0.008 },
  engineR: { px: -5.64, py: -2.05, pz: 2.0, massKg: 2400, radiusM: 1.25, drag: 0.008 },
  tailL: { px: 3.5, py: 1.3, pz: -19.8, massKg: 650, radiusM: 0.72, drag: 0.02 },
  tailR: { px: -3.5, py: 1.3, pz: -19.8, massKg: 650, radiusM: 0.72, drag: 0.02 },
  fin: { px: 0.0, py: 4.9, pz: -19.6, massKg: 750, radiusM: 0.9, drag: 0.022 },
  gearNose: { px: 0.0, py: -3.0, pz: 10.8, massKg: 480, radiusM: 0.65, drag: 0.01 },
  gearMainL: { px: 3.88, py: -2.8, pz: -1.5, massKg: 1100, radiusM: 0.78, drag: 0.01 },
  gearMainR: { px: -3.88, py: -2.8, pz: -1.5, massKg: 1100, radiusM: 0.78, drag: 0.01 },
};

export interface DetachedPartState {
  id: BreakupPartId;
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  pitch: number;
  yaw: number;
  roll: number;
  wx: number;
  wy: number;
  wz: number;
  onGround: boolean;
  settled: boolean;
}

export interface CrashBurstEvent {
  x: number;
  y: number;
  z: number;
  nx: number;
  ny: number;
  nz: number;
  intensity: number;
  kind: 'explosion' | 'spark' | 'scrape' | 'debris';
}

export interface AirportBoxCollider {
  id: string;
  kind: 'building' | 'bridge' | 'hangar';
  cx: number;
  cy: number;
  cz: number;
  sx: number;
  sy: number;
  sz: number;
}

export interface AirportCylCollider {
  id: string;
  kind: 'tower' | 'pole';
  x: number;
  z: number;
  yMin: number;
  yMax: number;
  rBot: number;
  rTop: number;
}

export interface AirportHillCollider {
  id: string;
  cx: number;
  cz: number;
  baseY: number;
  height: number;
  radius: number;
  radiusZ: number;
  rotY: number;
  cosR: number;
  sinR: number;
  colorHex: string;
}

export interface AirportCollisionHit {
  hit: boolean;
  pen: number;
  nx: number;
  ny: number;
  nz: number;
  kind: 'ground' | 'building' | 'bridge' | 'hangar' | 'tower' | 'pole' | 'hill';
  id: string;
}

/** Single source of truth for Airport visual landmarks AND aircraft/debris collision hitboxes. */
export const AIRPORT_BOX_COLLIDERS: readonly AirportBoxCollider[] = [
  { id: 'terminal-base', kind: 'building', cx: 240, cy: 8, cz: 720, sx: 58, sy: 16, sz: 220 },
  { id: 'terminal-roof', kind: 'building', cx: 236, cy: 17.5, cz: 720, sx: 72, sy: 2.6, sz: 240 },
  { id: 'jetbridge-1', kind: 'bridge', cx: 198, cy: 5.2, cz: 645, sx: 28, sy: 3.6, sz: 3.6 },
  { id: 'jetbridge-2', kind: 'bridge', cx: 198, cy: 5.2, cz: 720, sx: 28, sy: 3.6, sz: 3.6 },
  { id: 'jetbridge-3', kind: 'bridge', cx: 198, cy: 5.2, cz: 795, sx: 28, sy: 3.6, sz: 3.6 },
  { id: 'hangar-1', kind: 'hangar', cx: 215, cy: 10, cz: 310, sx: 66, sy: 20, sz: 74 },
  { id: 'hangar-2', kind: 'hangar', cx: 215, cy: 10, cz: 415, sx: 66, sy: 20, sz: 74 },
];

export const AIRPORT_CYL_COLLIDERS: readonly AirportCylCollider[] = [
  { id: 'atc-shaft', kind: 'tower', x: 220, z: 520, yMin: 0, yMax: 42, rBot: 6.2, rTop: 4.2 },
  { id: 'atc-cab', kind: 'tower', x: 220, z: 520, yMin: 41.75, yMax: 49.25, rBot: 6.8, rTop: 9.5 },
  { id: 'atc-roof', kind: 'tower', x: 220, z: 520, yMin: 49.1, yMax: 50.9, rBot: 10.2, rTop: 10.8 },
  { id: 'atc-mast', kind: 'tower', x: 220, z: 520, yMin: 50.5, yMax: 61.5, rBot: 0.55, rTop: 0.35 },
  { id: 'windsock-pole', kind: 'pole', x: -48, z: 15, yMin: 0, yMax: 9.0, rBot: 0.35, rTop: 0.28 },
];

export const AIRPORT_HILLS: readonly AirportHillCollider[] = Array.from({ length: 32 }, (_, i) => {
  const ang = (i / 32) * Math.PI * 2;
  const dist = 2600 + (i % 4) * 380;
  const height = 110 + ((i * 73) % 240);
  const radius = 420 + ((i * 119) % 340);
  const radiusZ = radius * 0.9;
  const rotY = i * 0.7;
  return {
    id: `hill-${i}`,
    cx: Math.cos(ang) * dist,
    cz: 1050 + Math.sin(ang) * dist,
    // Matches ConeGeometry(1,1,6) centered at y = h*0.45 - 8 scaled by h
    baseY: height * 0.45 - 8 - height * 0.5,
    height,
    radius,
    radiusZ,
    rotY,
    cosR: Math.cos(-rotY),
    sinR: Math.sin(-rotY),
    colorHex: i % 3 === 0 ? '#5a6b5f' : '#52606e',
  };
});

/** Exact collision query against tarmac, terminal/roof/jet bridges/hangars, ATC tower, windsock pole & 32 horizon cones. */
export function resolvePointAirportCollision(
  px: number,
  py: number,
  pz: number,
  out: AirportCollisionHit
): boolean {
  out.hit = false;
  out.pen = 0;
  out.nx = 0;
  out.ny = 1;
  out.nz = 0;
  out.kind = 'ground';
  out.id = 'ground';

  // 1. Flat airfield tarmac / grass ground plane
  if (py < 0) {
    out.hit = true;
    out.pen = -py;
    out.nx = 0;
    out.ny = 1;
    out.nz = 0;
    out.kind = 'ground';
    out.id = 'ground';
  }

  // 2. Axis-aligned buildings, terminal roof, jet bridges & hangars
  if (px > 160 && px < 290 && pz > 250 && pz < 860 && py < 22) {
    for (let i = 0; i < AIRPORT_BOX_COLLIDERS.length; i++) {
      const b = AIRPORT_BOX_COLLIDERS[i];
      const hx = b.sx * 0.5;
      const hy = b.sy * 0.5;
      const hz = b.sz * 0.5;
      const dx = px - b.cx;
      const dy = py - b.cy;
      const dz = pz - b.cz;
      const ox = hx - Math.abs(dx);
      const oy = hy - Math.abs(dy);
      const oz = hz - Math.abs(dz);
      if (ox > 0 && oy > 0 && oz > 0) {
        let pen = ox;
        let nx = dx >= 0 ? 1 : -1;
        let ny = 0;
        let nz = 0;
        if (oy < pen) {
          pen = oy;
          nx = 0;
          ny = dy >= 0 ? 1 : -1;
          nz = 0;
        }
        if (oz < pen) {
          pen = oz;
          nx = 0;
          ny = 0;
          nz = dz >= 0 ? 1 : -1;
        }
        if (!out.hit || pen > out.pen) {
          out.hit = true;
          out.pen = pen;
          out.nx = nx;
          out.ny = ny;
          out.nz = nz;
          out.kind = b.kind;
          out.id = b.id;
        }
      }
    }
  }

  // 3. Tapered cylinder landmarks (ATC tower shaft/cab/roof/mast + windsock pole)
  if ((px > 205 && px < 235 && pz > 505 && pz < 535 && py < 63) || (px > -50 && px < -46 && pz > 13 && pz < 17 && py < 10)) {
    for (let i = 0; i < AIRPORT_CYL_COLLIDERS.length; i++) {
      const c = AIRPORT_CYL_COLLIDERS[i];
      if (py < c.yMin || py > c.yMax) continue;
      const t = (py - c.yMin) / Math.max(0.01, c.yMax - c.yMin);
      const rAtY = c.rBot + (c.rTop - c.rBot) * t;
      const dx = px - c.x;
      const dz = pz - c.z;
      const dist = Math.hypot(dx, dz);
      if (dist < rAtY) {
        const penSide = rAtY - dist;
        const penTop = c.yMax - py;
        const useTop = penTop < penSide * 0.8;
        const pen = useTop ? penTop : penSide;
        if (!out.hit || pen > out.pen) {
          out.hit = true;
          out.pen = pen;
          if (useTop) {
            out.nx = 0;
            out.ny = 1;
            out.nz = 0;
          } else {
            const inv = dist > 1e-4 ? 1 / dist : 1;
            out.nx = dist > 1e-4 ? dx * inv : 1;
            out.ny = 0;
            out.nz = dist > 1e-4 ? dz * inv : 0;
          }
          out.kind = c.kind;
          out.id = c.id;
        }
      }
    }
  }

  // 4. 32 elliptical cone horizon mountains (exact match with ConeGeometry instanced matrices!)
  if (Math.hypot(px, pz - 1050) > 1750) {
    for (let i = 0; i < AIRPORT_HILLS.length; i++) {
      const h = AIRPORT_HILLS[i];
      const wx = px - h.cx;
      const wz = pz - h.cz;
      const maxR = h.radius;
      if (wx > maxR || wx < -maxR || wz > maxR || wz < -maxR) continue;
      const lx = wx * h.cosR - wz * h.sinR;
      const lz = wx * h.sinR + wz * h.cosR;
      const rxN = lx / h.radius;
      const rzN = lz / h.radiusZ;
      const rf = Math.hypot(rxN, rzN);
      if (rf >= 1.0) continue;
      const surfY = h.baseY + h.height * (1 - rf);
      if (py < surfY) {
        const pen = surfY - py;
        if (!out.hit || pen > out.pen) {
          out.hit = true;
          out.pen = pen;
          // Approximate outward surface normal pointing perpendicular to slope
          const slopeX = rf > 1e-3 ? (rxN / rf) * (h.height / h.radius) : 0;
          const slopeZ = rf > 1e-3 ? (rzN / rf) * (h.height / h.radiusZ) : 0;
          const lnx = slopeX;
          const lny = 1;
          const lnz = slopeZ;
          // Rotate local normal back to world (+rotY)
          const invLen = 1 / Math.hypot(lnx, lny, lnz);
          const unx = lnx * invLen;
          const uny = lny * invLen;
          const unz = lnz * invLen;
          out.nx = unx * h.cosR + unz * h.sinR;
          out.ny = uny;
          out.nz = -unx * h.sinR + unz * h.cosR;
          out.kind = 'hill';
          out.id = h.id;
        }
      }
    }
  }

  return out.hit;
}

export const A320_SPEC = {
  massKg: 64_000,
  gravity: 9.81,
  wingAreaM2: 122.6,
  wingspanM: 35.8,
  meanChordM: 4.19,
  aspectRatio: (35.8 * 35.8) / 122.6, // ~10.45
  oswaldEff: 0.82,
  maxThrustN: 390_000, // Uprated twin CFM56 class for brisk responsive sim acceleration
  reverseThrustRatio: 0.42,
  /** Body moments of inertia (kg·m²) — realistic Airbus A320 class */
  Ixx: 3.15e6, // Pitch (about X)
  Iyy: 4.55e6, // Yaw (about Y)
  Izz: 1.68e6, // Roll (about Z)
  /** Vertical offset from ground (y=0) to CG when all 3 gear struts sit at rest extension */
  cgHeightRestM: 4.09,
  /** Exact gear tire rest anchors in body frame matching public/models/a320_cockpit_2/scene.gltf * 4.13 */
  noseGear: { x: 0.0, y: -4.09, z: 10.78, stroke: 0.52 },
  mainGearL: { x: 3.86, y: -4.09, z: -1.67, stroke: 0.58 },
  mainGearR: { x: -3.86, y: -4.09, z: -1.67, stroke: 0.58 },
  /** Runway geometry constants (shared with buildAirport.ts) */
  runwayStartZ: -150,
  runwayEndZ: 2250,
  runwayHalfWidthM: 22.5,
  spawnZ: 0,
  /** World boundary (meters from center) wide enough to reach every horizon mountain cone */
  worldBoundM: 4800,
  maxAltitudeM: 3200,
} as const;

const FLAP_TABLE: Record<
  FlapSetting,
  { cl0: number; clAlpha: number; clMax: number; cd0: number; alphaStallDeg: number; cmFlap: number }
> = {
  0: { cl0: 0.24, clAlpha: 5.15, clMax: 1.48, cd0: 0.021, alphaStallDeg: 15.2, cmFlap: 0.0 },
  1: { cl0: 0.48, clAlpha: 5.25, clMax: 1.92, cd0: 0.033, alphaStallDeg: 16.0, cmFlap: -0.025 },
  2: { cl0: 0.72, clAlpha: 5.32, clMax: 2.34, cd0: 0.048, alphaStallDeg: 16.5, cmFlap: -0.032 },
  3: { cl0: 1.04, clAlpha: 5.42, clMax: 2.75, cd0: 0.072, alphaStallDeg: 16.2, cmFlap: -0.045 },
};

const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MS_TO_KT = 1.943844;
const M_TO_FT = 3.28084;
const MS_TO_FPM = 196.8504;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sigmoid(x: number): number {
  if (x > 20) return 1;
  if (x < -20) return 0;
  return 1 / (1 + Math.exp(-x));
}

export class AircraftFlightPhysics {
  // World position of CG (m)
  public x = 0;
  public y: number = A320_SPEC.cgHeightRestM;
  public z: number = A320_SPEC.spawnZ;

  // World linear velocity (m/s)
  public vx = 0;
  public vy = 0;
  public vz = 0;

  // Euler attitude (rad)
  public yaw = 0; // + = nose left
  public pitch = 0; // + = nose up
  public roll = 0; // + = right wing down (since +X is left wing)

  // Body angular rates (rad/s): p=roll(Z), q=pitch(X), r=yaw(Y)
  public pitchRate = 0; // about body X
  public yawRate = 0; // about body Y
  public rollRate = 0; // about body Z

  // Propulsion & surface states
  public n1 = 0.21; // idle ~21% N1
  public reverseLevel = 0;
  public gearProgress = 1.0; // 1 = down & locked, 0 = retracted
  public noseSteerRad = 0;
  public wheelSpinRad = 0;
  public spoilerDeploy = 0;

  // Live aerodynamic & suspension telemetry
  public aoaRad = 0;
  public sideslipRad = 0;
  public gLoad = 1.0;
  public airspeedMs = 0;
  public stallWarning = false;
  public stalled = false;
  public onGround = true;
  public wasOnGround = true;
  public crashed = false;
  public crashReason = '';
  public engineFire = false;
  public fireIntensity = 0;
  public engineOutL = false;
  public engineOutR = false;
  public noseCrushFrac = 0;
  public crashAge = 0;
  public readonly softBody = new A320SoftBodyLattice();
  public readonly brokenParts = new Set<BreakupPartId>();
  public readonly detachedParts: DetachedPartState[] = ALL_BREAKUP_PARTS.map((id) => ({
    id,
    active: false,
    x: 0,
    y: 0,
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    wx: 0,
    wy: 0,
    wz: 0,
    onGround: false,
    settled: false,
  }));
  public touchdownFpm: number | null = null;
  public touchdownG = 1.0;
  public touchdownEvent = false; // consumed once per frame by audio/effects
  public lastTouchdownIntensity = 0;
  private readonly pendingCrashEvents: CrashBurstEvent[] = [];
  private readonly pendingBreaks: Array<{
    id: BreakupPartId;
    timer: number;
    nx: number;
    ny: number;
    nz: number;
    speed: number;
    boost: number;
  }> = [];
  private sparkCooldown = 0;
  private scrapeCooldown = 0;
  private randSeed = 133791;
  private readonly hitScratch: AirportCollisionHit = {
    hit: false,
    pen: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    kind: 'ground',
    id: 'ground',
  };

  public controls: FlightControls = {
    pitch: 0,
    roll: 0,
    yaw: 0,
    throttle: 0,
    brakes: false,
    reverseThrust: false,
    spoilers: false,
    gearDown: true,
    flaps: 1,
  };

  public readonly gear: [GearStrutState, GearStrutState, GearStrutState];

  // Cached body-to-world basis vectors (columns of rotation matrix R_bw)
  private rx = 1; private ry = 0; private rz = 0; // body +X (left wing)
  private ux = 0; private uy = 1; private uz = 0; // body +Y (up)
  private fx = 0; private fy = 0; private fz = 1; // body +Z (nose forward)

  // Oleo-pneumatic strut physical parameters calibrated for A320 (64,000 kg)
  private readonly strutParams: readonly {
    staticLoadN: number;
    p0AreaN: number;
    v0Stroke: number;
    gamma: number;
    cComp: number;
    cRebound: number;
    cQuad: number;
  }[];

  constructor() {
    const W = A320_SPEC.massKg * A320_SPEC.gravity;
    // CG is 1.67 m ahead of main gear on 12.45 m wheelbase => ~13.4% nose, ~43.3% per main gear
    const noseLoad = W * 0.134;
    const mainLoad = W * 0.433;
    const makeOleo = (staticLoadN: number, maxStroke: number) => {
      const targetStaticFrac = 0.36;
      const v0Stroke = maxStroke * 1.18; // gas chamber equivalent length (prevents divide-by-zero at bottom)
      const gamma = 1.18;
      // Solve F_static = p0AreaN * ((v0/(v0 - s_stat))^gamma - 0.5)
      const sStat = maxStroke * targetStaticFrac;
      const ratio = Math.pow(v0Stroke / (v0Stroke - sStat), gamma);
      const p0AreaN = staticLoadN / Math.max(0.25, ratio - 0.4);
      const mEff = staticLoadN / A320_SPEC.gravity;
      // Critical damping estimate from linearized spring rate at static sag
      const kLin = (p0AreaN * gamma * ratio) / Math.max(0.15, v0Stroke - sStat);
      const cCrit = 2 * Math.sqrt(kLin * mEff);
      return {
        staticLoadN,
        p0AreaN,
        v0Stroke,
        gamma,
        cComp: cCrit * 0.62,
        cRebound: cCrit * 1.15, // stiffer rebound orifice prevents pogo bounce!
        cQuad: cCrit * 0.16,
      };
    };

    this.strutParams = [
      makeOleo(noseLoad, A320_SPEC.noseGear.stroke),
      makeOleo(mainLoad, A320_SPEC.mainGearL.stroke),
      makeOleo(mainLoad, A320_SPEC.mainGearR.stroke),
    ];

    this.gear = [
      this.createGearState('nose', A320_SPEC.noseGear),
      this.createGearState('mainL', A320_SPEC.mainGearL),
      this.createGearState('mainR', A320_SPEC.mainGearR),
    ];
    this.resetToRunway();
  }

  private createGearState(
    id: 'nose' | 'mainL' | 'mainR',
    cfg: { x: number; y: number; z: number; stroke: number }
  ): GearStrutState {
    return {
      id,
      bodyX: cfg.x,
      bodyY: cfg.y,
      bodyZ: cfg.z,
      maxStroke: cfg.stroke,
      compressionM: 0,
      compressionFrac: 0,
      compressionVel: 0,
      forceN: 0,
      onGround: false,
      worldY: 0,
    };
  }

  public resetToRunway(): void {
    this.x = 0;
    // Start slightly compressed at exact equilibrium sag so zero initial bounce/jitter!
    this.y = A320_SPEC.cgHeightRestM - 0.17;
    this.z = A320_SPEC.spawnZ;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.roll = 0;
    this.pitchRate = 0;
    this.yawRate = 0;
    this.rollRate = 0;
    this.n1 = 0.21;
    this.reverseLevel = 0;
    this.gearProgress = 1.0;
    this.noseSteerRad = 0;
    this.wheelSpinRad = 0;
    this.spoilerDeploy = 0;
    this.aoaRad = 0;
    this.sideslipRad = 0;
    this.gLoad = 1.0;
    this.airspeedMs = 0;
    this.stallWarning = false;
    this.stalled = false;
    this.onGround = true;
    this.wasOnGround = true;
    this.crashed = false;
    this.crashReason = '';
    this.engineFire = false;
    this.fireIntensity = 0;
    this.engineOutL = false;
    this.engineOutR = false;
    this.noseCrushFrac = 0;
    this.crashAge = 0;
    this.sparkCooldown = 0;
    this.scrapeCooldown = 0;
    this.randSeed = 133791;
    this.brokenParts.clear();
    this.softBody.reset();
    this.pendingCrashEvents.length = 0;
    this.pendingBreaks.length = 0;
    for (const dp of this.detachedParts) {
      dp.active = false;
      dp.onGround = false;
      dp.settled = false;
      dp.vx = 0;
      dp.vy = 0;
      dp.vz = 0;
      dp.wx = 0;
      dp.wy = 0;
      dp.wz = 0;
    }
    this.touchdownFpm = null;
    this.touchdownG = 1.0;
    this.touchdownEvent = false;
    this.lastTouchdownIntensity = 0;
    this.controls = {
      pitch: 0,
      roll: 0,
      yaw: 0,
      throttle: 0,
      brakes: false,
      reverseThrust: false,
      spoilers: false,
      gearDown: true,
      flaps: 1,
    };
    this.updateBasis();
    for (let i = 0; i < 3; i++) {
      const g = this.gear[i];
      g.compressionM = g.maxStroke * 0.34;
      g.compressionFrac = 0.34;
      g.compressionVel = 0;
      g.forceN = this.strutParams[i].staticLoadN;
      g.onGround = true;
      g.worldY = 0;
    }
  }

  /** Spawns aircraft on a crisp 3° glideslope final approach for instant landing & suspension testing! */
  public resetToFinalApproach(): void {
    this.resetToRunway();
    this.x = 0;
    this.z = -920; // 920 m south of Threshold 36
    this.y = 58; // ~3.2° glideslope into aiming point
    this.vx = 0;
    this.vy = -3.6; // ~708 fpm gentle descent
    this.vz = 72; // ~140 kt approach speed
    this.pitch = 2.6 * DEG;
    this.roll = 0;
    this.yaw = 0;
    this.n1 = 0.48;
    this.controls.throttle = 0.36;
    this.controls.flaps = 3;
    this.controls.gearDown = true;
    this.gearProgress = 1.0;
    this.onGround = false;
    this.wasOnGround = false;
    this.updateBasis();
    for (const g of this.gear) {
      g.compressionM = 0;
      g.compressionFrac = 0;
      g.compressionVel = 0;
      g.forceN = 0;
      g.onGround = false;
    }
  }

  /** Computes orthonormal body-to-world basis vectors matching Three.js Euler('YXZ') */
  private updateBasis(): void {
    // Three.js Euler 'YXZ': R = Ry(yaw) * Rx(pitch) * Rz(roll)
    // Positive pitch rotates +Z nose toward +Y up => Rx(-pitch) in right-handed coords!
    // Positive roll rotates +X left wing UP / -X right wing DOWN => Rz(+roll) in right-handed coords!
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(-this.pitch);
    const sp = Math.sin(-this.pitch);
    const cr = Math.cos(this.roll);
    const sr = Math.sin(this.roll);

    // Body +X (left wing)
    this.rx = cy * cr + sy * sp * sr;
    this.ry = cp * sr;
    this.rz = -sy * cr + cy * sp * sr;

    // Body +Y (up)
    this.ux = -cy * sr + sy * sp * cr;
    this.uy = cp * cr;
    this.uz = sy * sr + cy * sp * cr;

    // Body +Z (nose forward)
    this.fx = sy * cp;
    this.fy = -sp;
    this.fz = cy * cp;
  }

  public getBasis(): {
    rx: number; ry: number; rz: number;
    ux: number; uy: number; uz: number;
    fx: number; fy: number; fz: number;
  } {
    return {
      rx: this.rx, ry: this.ry, rz: this.rz,
      ux: this.ux, uy: this.uy, uz: this.uz,
      fx: this.fx, fy: this.fy, fz: this.fz,
    };
  }

  public consumeCrashEvents(): CrashBurstEvent[] {
    if (this.pendingCrashEvents.length === 0) return [];
    const copy = this.pendingCrashEvents.slice();
    this.pendingCrashEvents.length = 0;
    return copy;
  }

  private nextRand(): number {
    this.randSeed = (this.randSeed * 1664525 + 1013904223) >>> 0;
    return this.randSeed / 4294967296;
  }

  private pushCrashEvent(
    kind: CrashBurstEvent['kind'],
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    intensity: number
  ): void {
    if (this.pendingCrashEvents.length > 24) return;
    this.pendingCrashEvents.push({ x, y, z, nx, ny, nz, intensity, kind });
  }

  private detachPart(
    id: BreakupPartId,
    nx: number,
    ny: number,
    nz: number,
    impactSpeed: number,
    extraBoost = 1.0
  ): void {
    if (this.brokenParts.has(id)) return;
    this.brokenParts.add(id);
    if (id !== 'gearNose' && id !== 'gearMainL' && id !== 'gearMainR') {
      this.softBody.detachRegion(id as SoftBodyRegion);
    }

    if (id === 'engineL') {
      this.engineOutL = true;
      this.engineFire = true;
    } else if (id === 'engineR') {
      this.engineOutR = true;
      this.engineFire = true;
    }

    const dp = this.detachedParts.find((p) => p.id === id);
    if (!dp) return;
    const spec = PART_SPECS[id];

    const rxW = spec.px * this.rx + spec.py * this.ux + spec.pz * this.fx;
    const ryW = spec.px * this.ry + spec.py * this.uy + spec.pz * this.fy;
    const rzW = spec.px * this.rz + spec.py * this.uz + spec.pz * this.fz;

    const wxW = this.pitchRate * -this.rx + this.yawRate * this.ux + this.rollRate * this.fx;
    const wyW = this.pitchRate * -this.ry + this.yawRate * this.uy + this.rollRate * this.fy;
    const wzW = this.pitchRate * -this.rz + this.yawRate * this.uz + this.rollRate * this.fz;

    const sideSign = spec.px > 0.2 ? 1 : spec.px < -0.2 ? -1 : this.nextRand() > 0.5 ? 1 : -1;
    const spread = clamp(impactSpeed * 0.16, 3.0, 18.0) * extraBoost;

    dp.active = true;
    dp.settled = false;
    dp.onGround = false;
    dp.x = this.x + rxW;
    dp.y = Math.max(spec.radiusM + 0.2, this.y + ryW);
    dp.z = this.z + rzW;

    // Inherit linear + rotational velocity plus realistic outward structural shear impulse
    dp.vx = this.vx + (wyW * rzW - wzW * ryW) + nx * spread * 0.55 + this.rx * sideSign * spread * 0.72 + (this.nextRand() - 0.5) * 4.5;
    dp.vy = this.vy + (wzW * rxW - wxW * rzW) + Math.max(1.8, ny * spread * 0.65) + this.nextRand() * 5.2;
    dp.vz = this.vz + (wxW * ryW - wyW * rxW) + nz * spread * 0.55 + (this.nextRand() - 0.5) * 4.5;

    // Dramatic longitudinal separation when fuselage snaps into nose / cabin / tail sections
    if (id === 'fuseNose') {
      dp.vx += this.fx * (spread * 0.55 + 4.5);
      dp.vy += 3.2;
      dp.vz += this.fz * (spread * 0.55 + 4.5);
      dp.wx = (this.nextRand() - 0.3) * 3.6;
      dp.wz = (this.nextRand() - 0.5) * 3.2;
    } else if (id === 'fuseTail') {
      dp.vx += -this.fx * 2.5 + this.rx * (this.nextRand() - 0.5) * 8.5;
      dp.vy += 4.4;
      dp.vz += -this.fz * 2.5 + this.rz * (this.nextRand() - 0.5) * 8.5;
      dp.wx = (this.nextRand() - 0.5) * 2.8;
      dp.wy = (this.nextRand() - 0.5) * 2.9;
    } else if ((id === 'tailL' || id === 'tailR' || id === 'fin') && this.brokenParts.has('fuseTail')) {
      const ft = this.detachedParts.find((p) => p.id === 'fuseTail');
      if (ft && ft.active) {
        const ox = spec.px - PART_SPECS.fuseTail.px;
        const oy = spec.py - PART_SPECS.fuseTail.py;
        const oz = spec.pz - PART_SPECS.fuseTail.pz;
        const cy = Math.cos(ft.yaw); const sy = Math.sin(ft.yaw);
        const cp = Math.cos(-ft.pitch); const sp = Math.sin(-ft.pitch);
        const cr = Math.cos(ft.roll); const sr = Math.sin(ft.roll);
        const rx = cy * cr + sy * sp * sr; const ry = cp * sr; const rz = -sy * cr + cy * sp * sr;
        const ux = -cy * sr + sy * sp * cr; const uy = cp * cr; const uz = sy * sr + cy * sp * cr;
        const fx = sy * cp; const fy = -sp; const fz = cy * cp;
        dp.x = ft.x + ox * rx + oy * ux + oz * fx;
        dp.y = Math.max(spec.radiusM + 0.2, ft.y + ox * ry + oy * uy + oz * fy);
        dp.z = ft.z + ox * rz + oy * uz + oz * fz;
        dp.vx = ft.vx + rx * sideSign * spread * 0.45;
        dp.vy = ft.vy + 2.8;
        dp.vz = ft.vz + rz * sideSign * spread * 0.45;
        dp.pitch = ft.pitch;
        dp.yaw = ft.yaw;
        dp.roll = ft.roll;
      }
    }

    if (id !== 'tailL' && id !== 'tailR' && id !== 'fin') {
      dp.pitch = this.pitch;
      dp.yaw = this.yaw;
      dp.roll = this.roll;
    } else if (!this.brokenParts.has('fuseTail')) {
      dp.pitch = this.pitch;
      dp.yaw = this.yaw;
      dp.roll = this.roll;
    }

    dp.wx = dp.wx || (this.nextRand() - 0.5) * 4.8;
    dp.wy = dp.wy || (this.nextRand() - 0.5) * 4.2;
    dp.wz = dp.wz || sideSign * (1.8 + this.nextRand() * 3.4);

    if (
      id === 'fuseNose' ||
      id === 'fuseTail' ||
      id === 'wingL' ||
      id === 'wingR' ||
      id === 'engineL' ||
      id === 'engineR'
    ) {
      this.pushCrashEvent('debris', dp.x, dp.y, dp.z, nx, ny, nz, clamp(impactSpeed / 40, 0.65, 1.6));
      this.pushCrashEvent('spark', dp.x, dp.y, dp.z, nx, ny, nz, 1.15);
    }
  }

  private queueBreak(
    id: BreakupPartId,
    delayS: number,
    nx: number,
    ny: number,
    nz: number,
    speed: number,
    boost: number
  ): void {
    if (this.brokenParts.has(id)) return;
    if (this.pendingBreaks.some((b) => b.id === id)) return;
    this.pendingBreaks.push({ id, timer: delayS, nx, ny, nz, speed, boost });
  }

  private triggerCrash(
    reason: string,
    hitX: number,
    hitY: number,
    hitZ: number,
    nx: number,
    ny: number,
    nz: number,
    impactSpeed: number,
    kind: AirportCollisionHit['kind']
  ): void {
    const firstCrash = !this.crashed;
    this.crashed = true;
    if (firstCrash) this.crashReason = reason;
    this.engineFire = true;
    this.fireIntensity = Math.max(this.fireIntensity, 0.75);
    this.touchdownEvent = true;
    this.lastTouchdownIntensity = clamp(impactSpeed / 25, 0.9, 2.0);
    this.onGround = kind === 'ground';

    const sev = clamp(impactSpeed / 42, 0.5, 1.6);
    this.pushCrashEvent('explosion', hitX, hitY, hitZ, nx, ny, nz, sev);
    this.pushCrashEvent('debris', hitX, hitY, hitZ, nx, ny, nz, sev);

    const frontalAlign = Math.max(0.25, -(nx * this.fx + ny * this.fy + nz * this.fz));
    this.noseCrushFrac = clamp(Math.max(this.noseCrushFrac, sev * frontalAlign * 0.78), 0, 1);

    // Inject real elasto-plastic soft-body crush impulse into A320 airframe lattice!
    const dhx = hitX - this.x;
    const dhy = hitY - this.y;
    const dhz = hitZ - this.z;
    const hbx = dhx * this.rx + dhy * this.ry + dhz * this.rz;
    const hby = dhx * this.ux + dhy * this.uy + dhz * this.uz;
    const hbz = dhx * this.fx + dhy * this.fy + dhz * this.fz;
    const lnx = nx * this.rx + ny * this.ry + nz * this.rz;
    const lny = nx * this.ux + ny * this.uy + nz * this.uz;
    const lnz = nx * this.fx + ny * this.fy + nz * this.fz;
    const kick = clamp(impactSpeed * 0.48, 8, 34);
    this.softBody.applyLocalizedImpulse(hbx, hby, hbz, lnx * kick, lny * kick, lnz * kick, 13.5, clamp(sev * 0.55, 0.25, 0.85));
    if (kind === 'ground') {
      this.softBody.applyLocalizedImpulse(0, -1.8, 12.5, 0, kick * 0.5, -kick * 0.35, 10.5, clamp(sev * 0.38, 0.15, 0.65));
    }

    // Immediate landing gear collapse
    this.detachPart('gearNose', nx, ny, nz, impactSpeed, 1.1);
    this.detachPart('gearMainL', nx, ny, nz, impactSpeed, 1.05);
    this.detachPart('gearMainR', nx, ny, nz, impactSpeed, 1.05);

    // Progressive Sky Wreck / Wing It piece-by-piece airliner breakup sequence!
    if (sev >= 0.58) {
      this.queueBreak('engineL', 0.05, nx, ny, nz, impactSpeed, 1.0);
      this.queueBreak('engineR', 0.09, nx, ny, nz, impactSpeed, 1.0);
    }
    if (sev >= 0.68 || kind !== 'ground') {
      this.queueBreak('fuseNose', 0.16, nx, ny, nz, impactSpeed, 1.05);
    }
    if (sev >= 0.72 || kind !== 'ground') {
      this.queueBreak('fuseTail', 0.26, nx, ny, nz, impactSpeed, 1.08);
    }
    if ((kind !== 'ground' && sev >= 0.72) || sev >= 0.96) {
      const hitLeft = hbx > -0.5;
      const hitRight = hbx < 0.5;
      if (hitLeft || sev >= 1.2) this.queueBreak('wingL', 0.36, nx, ny, nz, impactSpeed, 0.92);
      if (hitRight || sev >= 1.2) this.queueBreak('wingR', 0.44, nx, ny, nz, impactSpeed, 0.92);
    }
    if (sev >= 0.88) {
      this.queueBreak('fin', 0.56, nx, ny, nz, impactSpeed, 0.95);
    }
    if (sev >= 0.98) {
      this.queueBreak('tailL', 0.66, nx, ny, nz, impactSpeed, 0.9);
      this.queueBreak('tailR', 0.72, nx, ny, nz, impactSpeed, 0.9);
    }

    // Immediate rigid-body impact deflection so fuselage bounces/tumbles away cleanly (never tunnels!)
    const vn = this.vx * nx + this.vy * ny + this.vz * nz;
    if (vn < 0) {
      const restitution = 0.25;
      const j = -(1 + restitution) * vn;
      this.vx += j * nx;
      this.vy += j * ny;
      this.vz += j * nz;
      const tx = this.vx - (this.vx * nx + this.vy * ny + this.vz * nz) * nx;
      const ty = this.vy - (this.vx * nx + this.vy * ny + this.vz * nz) * ny;
      const tz = this.vz - (this.vx * nx + this.vy * ny + this.vz * nz) * nz;
      this.vx -= tx * 0.24;
      this.vy -= ty * 0.14;
      this.vz -= tz * 0.24;
    }
    if (kind === 'ground') {
      this.vy = Math.max(this.vy, Math.min(8.5, 2.2 + sev * 3.8));
      this.y = Math.max(this.y, 2.15);
    } else {
      this.x += nx * 1.4;
      this.y += ny * 1.4;
      this.z += nz * 1.4;
    }

    this.pitchRate = clamp(this.pitchRate + (this.nextRand() - 0.35) * 1.45 * sev, -2.4, 2.4);
    this.rollRate = clamp(this.rollRate + (this.nextRand() - 0.5) * 2.6 * sev, -3.2, 3.2);
    this.yawRate = clamp(this.yawRate + (this.nextRand() - 0.5) * 1.9 * sev, -2.2, 2.2);
  }

  public step(dt: number): void {
    const clampedDt = clamp(dt, 0.0005, 0.05);
    this.touchdownEvent = false;
    const spd = Math.hypot(this.vx, this.vy, this.vz);
    const nearObstacle =
      (this.x > 135 && this.x < 310 && this.z > 220 && this.z < 880 && this.y < 85) ||
      Math.hypot(this.x, this.z - 1050) > 1680;
    const substeps = this.crashed || this.onGround || this.y < 18 || nearObstacle || spd > 42 ? 8 : 4;
    const h = clampedDt / substeps;
    for (let s = 0; s < substeps; s++) {
      this.stepSubstep(h);
    }
    this.stepDetachedParts(clampedDt);

    // Step real 52-node elasto-plastic A320 soft-body lattice (plus subtle flight wing aero-flex!)
    this.softBody.updateAeroFlex(this.gLoad, this.onGround || this.crashed, clampedDt);
    if (this.softBody.active) {
      const detachedPoses: Partial<Record<SoftBodyRegion, DetachedPoseQuery>> = {};
      const makePose = (dp: DetachedPartState, px: number, py: number, pz: number): DetachedPoseQuery => {
        const cy = Math.cos(dp.yaw);
        const sy = Math.sin(dp.yaw);
        const cp = Math.cos(-dp.pitch);
        const sp = Math.sin(-dp.pitch);
        const cr = Math.cos(dp.roll);
        const sr = Math.sin(dp.roll);
        return {
          active: true,
          px, py, pz,
          x: dp.x, y: dp.y, z: dp.z,
          rx: cy * cr + sy * sp * sr, ry: cp * sr, rz: -sy * cr + cy * sp * sr,
          ux: -cy * sr + sy * sp * cr, uy: cp * cr, uz: sy * sr + cy * sp * cr,
          fx: sy * cp, fy: -sp, fz: cy * cp,
        };
      };
      let fuseTailDp: DetachedPartState | undefined;
      for (let i = 0; i < this.detachedParts.length; i++) {
        const dp = this.detachedParts[i];
        if (!dp.active) continue;
        if (dp.id === 'gearNose' || dp.id === 'gearMainL' || dp.id === 'gearMainR') continue;
        if (dp.id === 'fuseTail') fuseTailDp = dp;
        const spec = PART_SPECS[dp.id];
        detachedPoses[dp.id as SoftBodyRegion] = makePose(dp, spec.px, spec.py, spec.pz);
      }
      // If fuseTail snapped off while tail surfaces are still attached to it, carry their soft-body poses along!
      if (fuseTailDp) {
        const ftSpec = PART_SPECS.fuseTail;
        for (const sub of ['tailL', 'tailR', 'fin'] as const) {
          if (!detachedPoses[sub]) {
            detachedPoses[sub] = makePose(fuseTailDp, ftSpec.px, ftSpec.py, ftSpec.pz);
          }
        }
      }
      this.softBody.step(
        clampedDt,
        {
          x: this.x, y: this.y, z: this.z,
          rx: this.rx, ry: this.ry, rz: this.rz,
          ux: this.ux, uy: this.uy, uz: this.uz,
          fx: this.fx, fy: this.fy, fz: this.fz,
        },
        this.vx,
        this.vy,
        this.vz,
        detachedPoses,
        resolvePointAirportCollision
      );
    }
  }

  private stepDetachedParts(dt: number): void {
    const steps = 4;
    const h = dt / steps;
    const hit = this.hitScratch;

    for (let i = 0; i < this.detachedParts.length; i++) {
      const dp = this.detachedParts[i];
      if (!dp.active || dp.settled) continue;
      const spec = PART_SPECS[dp.id];

      for (let s = 0; s < steps; s++) {
        dp.vy -= A320_SPEC.gravity * h;
        const dragExp = Math.exp(-spec.drag * 8 * h);
        dp.vx *= dragExp;
        dp.vz *= dragExp;

        dp.x += dp.vx * h;
        dp.y += dp.vy * h;
        dp.z += dp.vz * h;

        dp.pitch += dp.wx * h;
        dp.yaw += dp.wy * h;
        dp.roll += dp.wz * h;

        let touched = false;
        // Check bottom clearance against ground / roof / hill slopes
        if (resolvePointAirportCollision(dp.x, dp.y - spec.radiusM, dp.z, hit)) {
          touched = true;
          dp.x += hit.nx * hit.pen;
          dp.y += hit.ny * hit.pen;
          dp.z += hit.nz * hit.pen;

          const vn = dp.vx * hit.nx + dp.vy * hit.ny + dp.vz * hit.nz;
          if (vn < 0) {
            const impact = -vn;
            const e = impact > 3.2 ? 0.28 : 0.0;
            dp.vx -= (1 + e) * vn * hit.nx;
            dp.vy -= (1 + e) * vn * hit.ny;
            dp.vz -= (1 + e) * vn * hit.nz;

            // Ground / slope Coulomb friction
            const tx = dp.vx - (dp.vx * hit.nx + dp.vy * hit.ny + dp.vz * hit.nz) * hit.nx;
            const ty = dp.vy - (dp.vx * hit.nx + dp.vy * hit.ny + dp.vz * hit.nz) * hit.ny;
            const tz = dp.vz - (dp.vx * hit.nx + dp.vy * hit.ny + dp.vz * hit.nz) * hit.nz;
            const tLen = Math.hypot(tx, ty, tz);
            if (tLen > 0.01) {
              const drop = Math.min(tLen, (impact * 0.62 + 6.5 * h));
              dp.vx -= (tx / tLen) * drop;
              dp.vy -= (ty / tLen) * drop;
              dp.vz -= (tz / tLen) * drop;
            }

            if (impact > 5.5) {
              dp.wx += (this.nextRand() - 0.5) * 2.2;
              dp.wy += (this.nextRand() - 0.5) * 1.8;
              dp.wz += (this.nextRand() - 0.5) * 2.4;
              this.pushCrashEvent('spark', dp.x, dp.y - spec.radiusM * 0.6, dp.z, hit.nx, hit.ny, hit.nz, clamp(impact / 18, 0.35, 1.1));
            }
          }
          const dampSpin = Math.exp(-3.2 * h);
          dp.wx *= dampSpin;
          dp.wy *= dampSpin;
          dp.wz *= dampSpin;
        }

        // Check horizontal obstacle bounce (walls, tower, hangars)
        if (resolvePointAirportCollision(dp.x, dp.y, dp.z, hit) && hit.kind !== 'ground') {
          touched = true;
          dp.x += hit.nx * hit.pen;
          dp.y += hit.ny * hit.pen;
          dp.z += hit.nz * hit.pen;
          const vn = dp.vx * hit.nx + dp.vy * hit.ny + dp.vz * hit.nz;
          if (vn < 0) {
            dp.vx -= 1.25 * vn * hit.nx;
            dp.vy -= 1.25 * vn * hit.ny;
            dp.vz -= 1.25 * vn * hit.nz;
          }
        }

        dp.onGround = touched;
        dp.x = clamp(dp.x, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);
        dp.z = clamp(dp.z, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);

        if (touched) {
          const spd = Math.hypot(dp.vx, dp.vy, dp.vz);
          const wMag = Math.abs(dp.wx) + Math.abs(dp.wy) + Math.abs(dp.wz);
          if (spd < 0.45 && wMag < 0.18) {
            dp.vx = 0;
            dp.vy = 0;
            dp.vz = 0;
            dp.wx = 0;
            dp.wy = 0;
            dp.wz = 0;
            dp.settled = true;
            break;
          }
        }
      }
    }
  }

  private stepWreckage(h: number): void {
    this.crashAge += h;
    this.sparkCooldown = Math.max(0, this.sparkCooldown - h);
    this.scrapeCooldown = Math.max(0, this.scrapeCooldown - h);
    this.n1 = Math.max(0, this.n1 - 0.35 * h);
    this.fireIntensity = this.engineFire ? clamp(0.82 + 0.18 * Math.sin(this.crashAge * 9.5), 0.5, 1.0) : 0;

    // Drain progressive piece-by-piece breakup sequence (cockpit, tail barrel, engines, wings, fin!)
    if (this.pendingBreaks.length > 0) {
      let writeIdx = 0;
      for (let i = 0; i < this.pendingBreaks.length; i++) {
        const pb = this.pendingBreaks[i];
        pb.timer -= h;
        if (pb.timer <= 0) {
          this.detachPart(pb.id, pb.nx, pb.ny, pb.nz, pb.speed, pb.boost);
        } else {
          this.pendingBreaks[writeIdx++] = pb;
        }
      }
      this.pendingBreaks.length = writeIdx;
    }

    // Gravity + light aero drag on tumbling hull
    this.vy -= A320_SPEC.gravity * h;
    const drag = Math.exp(-0.085 * h);
    this.vx *= drag;
    this.vz *= drag;

    this.x += this.vx * h;
    this.y += this.vy * h;
    this.z += this.vz * h;

    this.pitch = clamp(this.pitch + this.pitchRate * h, -78 * DEG, 78 * DEG);
    this.roll = clamp(this.roll + this.rollRate * h, -175 * DEG, 175 * DEG);
    this.yaw += this.yawRate * h;
    this.updateBasis();

    // Check fuselage & still-attached extremity probes against ground + all shared airport colliders
    const probes: Array<{ bx: number; by: number; bz: number; nose?: boolean; skip?: BreakupPartId }> = [
      { bx: 0, by: -0.5, bz: 15.2, nose: true, skip: 'fuseNose' },
      { bx: 0, by: 0.6, bz: -18.5, skip: 'fuseTail' },
      { bx: 0, by: 8.0, bz: -20.0, skip: 'fin' },
      { bx: 17.5, by: 0.3, bz: -4.2, skip: 'wingL' },
      { bx: -17.5, by: 0.3, bz: -4.2, skip: 'wingR' },
      { bx: 5.64, by: -2.05, bz: 2.0, skip: 'engineL' },
      { bx: -5.64, by: -2.05, bz: 2.0, skip: 'engineR' },
      { bx: 0, by: -1.85, bz: 0 },
      { bx: 0, by: -1.85, bz: 6.5 },
      { bx: 0, by: -1.85, bz: -6.5 },
    ];

    const hit = this.hitScratch;
    let touching = false;
    let deepestPen = 0;
    let dNx = 0;
    let dNy = 1;
    let dNz = 0;

    for (let i = 0; i < probes.length; i++) {
      const pr = probes[i];
      if (pr.skip && this.brokenParts.has(pr.skip)) continue;

      const rxW = pr.bx * this.rx + pr.by * this.ux + pr.bz * this.fx;
      const ryW = pr.bx * this.ry + pr.by * this.uy + pr.bz * this.fy;
      const rzW = pr.bx * this.rz + pr.by * this.uz + pr.bz * this.fz;
      const px = this.x + rxW;
      const py = this.y + ryW;
      const pz = this.z + rzW;

      if (!resolvePointAirportCollision(px, py, pz, hit)) continue;
      touching = true;
      if (hit.pen > deepestPen) {
        deepestPen = hit.pen;
        dNx = hit.nx;
        dNy = hit.ny;
        dNz = hit.nz;
      }

      const wxW = this.pitchRate * -this.rx + this.yawRate * this.ux + this.rollRate * this.fx;
      const wyW = this.pitchRate * -this.ry + this.yawRate * this.uy + this.rollRate * this.fy;
      const wzW = this.pitchRate * -this.rz + this.yawRate * this.uz + this.rollRate * this.fz;

      const pvx = this.vx + (wyW * rzW - wzW * ryW);
      const pvy = this.vy + (wzW * rxW - wxW * rzW);
      const pvz = this.vz + (wxW * ryW - wyW * rxW);

      const vn = pvx * hit.nx + pvy * hit.ny + pvz * hit.nz;
      if (vn < 0) {
        const impact = -vn;
        const e = impact > 4.0 ? 0.22 : 0.0;
        const jN = -(1 + e) * vn * 0.45;
        this.vx += jN * hit.nx;
        this.vy += jN * hit.ny;
        this.vz += jN * hit.nz;

        // Tangent Coulomb skid friction (realistic tarmac scrape deceleration)
        const tx = pvx - vn * hit.nx;
        const ty = pvy - vn * hit.ny;
        const tz = pvz - vn * hit.nz;
        const tLen = Math.hypot(tx, ty, tz);
        if (tLen > 0.05) {
          const mu = hit.kind === 'ground' ? 0.44 : 0.56;
          const jT = Math.min(tLen * 0.25, (mu * Math.max(jN, 9.81 * h * 0.6)));
          this.vx -= (tx / tLen) * jT;
          this.vy -= (ty / tLen) * jT;
          this.vz -= (tz / tLen) * jT;
        }

        // Off-center impact torque kicks realistic tumble pitch/roll/yaw!
        const torqueScale = 0.0085;
        const tqx = ryW * hit.nz - rzW * hit.ny;
        const tqy = rzW * hit.nx - rxW * hit.nz;
        const tqz = rxW * hit.ny - ryW * hit.nx;
        const tPitch = -(tqx * this.rx + tqy * this.ry + tqz * this.rz);
        const tYaw = tqx * this.ux + tqy * this.uy + tqz * this.uz;
        const tRoll = tqx * this.fx + tqy * this.fy + tqz * this.fz;
        this.pitchRate = clamp(this.pitchRate + tPitch * impact * torqueScale, -2.5, 2.5);
        this.yawRate = clamp(this.yawRate + tYaw * impact * torqueScale, -2.0, 2.0);
        this.rollRate = clamp(this.rollRate + tRoll * impact * torqueScale, -3.2, 3.2);

        if (pr.nose && impact > 6) {
          this.noseCrushFrac = clamp(this.noseCrushFrac + impact * 0.012, 0, 1);
        }

        const detachThresh = pr.skip === 'wingL' || pr.skip === 'wingR' ? 16.5 : 12.5;
        if (pr.skip && impact > detachThresh) {
          this.detachPart(pr.skip, hit.nx, hit.ny, hit.nz, impact + tLen, 0.85);
        }

        if ((tLen > 6 || impact > 5) && this.sparkCooldown <= 0) {
          this.sparkCooldown = 0.045;
          this.pushCrashEvent('spark', px, py + 0.15, pz, hit.nx, hit.ny, hit.nz, clamp((tLen + impact) / 36, 0.35, 1.3));
        }
        if (hit.kind === 'ground' && tLen > 5 && this.scrapeCooldown <= 0) {
          this.scrapeCooldown = 0.055;
          this.pushCrashEvent('scrape', px, 0.05, pz, 0, 1, 0, clamp(tLen / 35, 0.5, 1.4));
        }
      }
    }

    if (deepestPen > 0) {
      this.x += dNx * deepestPen;
      this.y += dNy * deepestPen;
      this.z += dNz * deepestPen;
    }

    // Never sink below flat tarmac belly clearance
    if (this.y < 1.75) {
      this.y = 1.75;
      if (this.vy < 0) this.vy = -this.vy * 0.15;
      touching = true;
    }

    this.x = clamp(this.x, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);
    this.z = clamp(this.z, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);

    const hSpd = Math.hypot(this.vx, this.vz);
    if (touching) {
      this.onGround = true;
      const damp = Math.exp(-0.92 * h);
      this.vx *= damp;
      this.vz *= damp;
      this.pitchRate *= Math.exp(-3.4 * h);
      this.rollRate *= Math.exp(-3.2 * h);
      this.yawRate *= Math.exp(-2.8 * h);

      // Gently settle onto belly when almost stopped
      if (hSpd < 4.5 && Math.abs(this.vy) < 1.5) {
        this.pitch *= Math.exp(-2.4 * h);
        this.roll *= Math.exp(-1.6 * h);
      }
      if (hSpd < 0.5 && Math.abs(this.vy) < 0.5) {
        this.vx = 0;
        this.vz = 0;
        this.vy = 0;
        this.pitchRate = 0;
        this.rollRate = 0;
        this.yawRate = 0;
      }
    } else {
      this.onGround = false;
    }

    this.airspeedMs = Math.hypot(this.vx, this.vy, this.vz);
    this.gLoad += (1.0 - this.gLoad) * Math.min(1, h * 8);
    this.updateBasis();
  }

  private stepSubstep(h: number): void {
    if (this.crashed) {
      this.stepWreckage(h);
      return;
    }

    this.updateBasis();
    this.sparkCooldown = Math.max(0, this.sparkCooldown - h);

    const m = A320_SPEC.massKg;
    const g = A320_SPEC.gravity;
    const altAGL = Math.max(0, this.y - A320_SPEC.cgHeightRestM);

    // 1. Atmosphere & engine spool lag
    const rhoRatio = Math.exp(-Math.max(0, this.y) / 8500);
    const rho = 1.225 * rhoRatio;

    const targetN1 = clamp(0.21 + this.controls.throttle * 0.79, 0.21, 1.0);
    const tauN1 = targetN1 > this.n1 ? 0.55 : 0.65;
    this.n1 += (targetN1 - this.n1) * Math.min(1, h / tauN1);

    const gearTarget = this.controls.gearDown ? 1 : 0;
    const gearRate = 0.22; // ~4.5 s full transit
    this.gearProgress += clamp(gearTarget - this.gearProgress, -gearRate * h, gearRate * h);

    // Spoilers deploy manually OR automatically on ground with brakes/reverse
    const spoilerTarget =
      this.controls.spoilers || (this.onGround && (this.controls.brakes || this.controls.reverseThrust))
        ? 1
        : 0;
    this.spoilerDeploy += (spoilerTarget - this.spoilerDeploy) * Math.min(1, h / 0.35);

    const revTarget = this.onGround && this.controls.reverseThrust && this.airspeedMs > 12 ? 1 : 0;
    this.reverseLevel += (revTarget - this.reverseLevel) * Math.min(1, h / 0.45);

    // 2. Transform world velocity into body frame: u=left(X), v=up(Y), w=forward(Z)
    const vbX = this.vx * this.rx + this.vy * this.ry + this.vz * this.rz;
    const vbY = this.vx * this.ux + this.vy * this.uy + this.vz * this.uz;
    const vbZ = this.vx * this.fx + this.vy * this.fy + this.vz * this.fz;

    const Vsq = vbX * vbX + vbY * vbY + vbZ * vbZ;
    const V = Math.sqrt(Vsq);
    this.airspeedMs = V;

    const qDyn = 0.5 * rho * Vsq;
    const S = A320_SPEC.wingAreaM2;
    const b = A320_SPEC.wingspanM;
    const c = A320_SPEC.meanChordM;

    // 3. Angle of attack & sideslip
    const alpha = V > 4.0 ? Math.atan2(-vbY, Math.max(2.0, vbZ)) : 0;
    const beta = V > 4.0 ? Math.atan2(vbX, Math.max(2.0, V)) : 0;
    this.aoaRad = alpha;
    this.sideslipRad = beta;

    // Structural damage flags affecting flight physics
    const wingLMiss = this.brokenParts.has('wingL');
    const wingRMiss = this.brokenParts.has('wingR');
    const tailMiss = this.brokenParts.has('tailL') || this.brokenParts.has('tailR');
    const finMiss = this.brokenParts.has('fin');
    const liftDamageScale = 1 - (wingLMiss ? 0.44 : 0) - (wingRMiss ? 0.44 : 0);

    // 4. Aerodynamic Forces (Continuous Sigmoid Pre-/Post-Stall Polar + Ground Effect)
    const flap = FLAP_TABLE[this.controls.flaps];
    const alphaStall = flap.alphaStallDeg * DEG;
    const blend = sigmoid(28 * (Math.abs(alpha) - alphaStall));
    const clLinear = clamp(flap.cl0 + flap.clAlpha * alpha, -1.25, flap.clMax);
    const clFlatPlate = 1.9 * Math.sin(alpha) * Math.cos(alpha);
    let CL = (1 - blend) * clLinear + blend * clFlatPlate;

    // Spoilers dump lift strongly on ground for planted braking; missing wings drop lift heavily!
    CL *= (1 - 0.36 * this.spoilerDeploy) * Math.max(0.12, liftDamageScale);

    // Analytical Wing-in-Ground Effect (McCormick / Phillips)
    const hEff = Math.max(1.2, altAGL + 2.6);
    const hb16 = (16 * hEff) / b;
    const kGe = (hb16 * hb16) / (1 + hb16 * hb16);
    CL *= 1 + 0.14 * (1 - kGe);

    const stallActive = V > 26 && Math.abs(alpha) > alphaStall && !this.onGround;
    const warnActive = V > 26 && Math.abs(alpha) > alphaStall * 0.78 && !this.onGround;
    this.stalled = stallActive;
    this.stallWarning = warnActive;

    const CDi = (kGe * CL * CL) / (Math.PI * A320_SPEC.aspectRatio * A320_SPEC.oswaldEff);
    const CD0 =
      flap.cd0 +
      0.018 * this.gearProgress +
      0.055 * this.spoilerDeploy +
      (wingLMiss ? 0.16 : 0) +
      (wingRMiss ? 0.16 : 0) +
      (this.engineOutL ? 0.03 : 0) +
      (this.engineOutR ? 0.03 : 0) +
      0.55 * blend * Math.sin(alpha) * Math.sin(alpha);
    const CD = CD0 + CDi;

    const liftMag = qDyn * S * CL;
    const dragMag = qDyn * S * CD;
    const sideAeroMag = -qDyn * S * ((finMiss ? 0.14 : 0.42) * beta); // lateral fin/fuselage weathercock force

    // Project lift & drag from wind axes into body axes
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    const faAeroX = sideAeroMag;
    const faAeroY = liftMag * cosA + dragMag * sinA;
    const faAeroZ = liftMag * sinA - dragMag * cosA;

    // Turbofan thrust (each engine provides 50%; losing an engine cuts thrust & adds asymmetric yaw!)
    const thrustFrac = Math.max(0, (this.n1 - 0.21) / 0.79);
    const singleEngThrust = 0.5 * A320_SPEC.maxThrustN * Math.pow(thrustFrac, 1.85) * Math.pow(rhoRatio, 0.7);
    const engL = this.engineOutL ? 0 : singleEngThrust;
    const engR = this.engineOutR ? 0 : singleEngThrust;
    const forwardThrust = engL + engR;
    const revFactor = (this.engineOutL ? 0 : 0.5) + (this.engineOutR ? 0 : 0.5);
    const reverseThrust =
      this.reverseLevel * revFactor * A320_SPEC.maxThrustN * A320_SPEC.reverseThrustRatio * (0.45 + 0.55 * thrustFrac);
    const fThrustZ = forwardThrust - reverseThrust;

    // Total non-gravitational body force -> convert to world
    const fbX = faAeroX;
    const fbY = faAeroY;
    const fbZ = faAeroZ + fThrustZ;

    let Fx = fbX * this.rx + fbY * this.ux + fbZ * this.fx;
    let Fy = fbX * this.ry + fbY * this.uy + fbZ * this.fy - m * g;
    let Fz = fbX * this.rz + fbY * this.uz + fbZ * this.fz;

    // Total body moments (about CG)
    let Mx = 0; // Pitch (+ = nose up)
    let My = (engR - engL) * 5.64; // Asymmetric thrust yaw (+ = nose left when left engine fails!)
    let Mz = 0; // Roll (+ = right wing down)

    // 5. Aerodynamic Control Moments & Stability Derivatives
    const qNorm = clamp(V / 68, 0, 1.35);
    const elevAuthority = qNorm * qNorm;
    const pitchCmd = clamp(this.controls.pitch, -1, 1);
    const rollCmd = clamp(this.controls.roll, -1, 1);
    const yawCmd = clamp(this.controls.yaw, -1, 1);

    const cmTrim = this.onGround ? 0 : 0.015;
    const cmAlpha = (tailMiss ? -0.18 : -0.62) * alpha;
    const cmFlap = this.onGround ? 0 : flap.cmFlap * 0.25;
    const cmDamp = (tailMiss ? -5.0 : -16.5) * ((this.pitchRate * c) / Math.max(25, 2 * V));
    const rotBoost = this.onGround && V > 52 ? 1.35 : 1.0;
    const cmElev = (tailMiss ? 0.28 : 0.88) * pitchCmd * clamp(elevAuthority * rotBoost, 0.05, 1.15);
    const stallNoseDrop = stallActive ? -0.35 * Math.sign(alpha) : 0;
    const qPitch = Math.max(qDyn, this.onGround ? 0.5 * rho * Math.min(V, 45) ** 2 : qDyn);
    Mx += qPitch * S * c * (cmTrim + cmAlpha + cmFlap + cmDamp + cmElev + stallNoseDrop);

    const clBeta = 0.14 * beta;
    const clDamp = -0.58 * ((this.rollRate * b) / Math.max(25, 2 * V));
    const clAil = 0.28 * rollCmd * clamp(elevAuthority, 0, 1.15);
    // Missing wing violently rolls toward the broken side!
    const wingLossRoll = (wingLMiss ? -0.58 : 0) + (wingRMiss ? 0.58 : 0);
    const rollAutoLevel =
      !this.onGround && !wingLMiss && !wingRMiss && Math.abs(rollCmd) < 0.05 && Math.abs(this.roll) < 0.6
        ? -0.18 * this.roll
        : 0;
    Mz += qDyn * S * b * (clBeta + clDamp + clAil + wingLossRoll + rollAutoLevel);

    const cnBeta = (finMiss ? -0.04 : -0.22) * beta;
    const cnDamp = (finMiss ? -0.1 : -0.45) * ((this.yawRate * b) / Math.max(25, 2 * V));
    const cnRud = (finMiss ? 0.04 : 0.24) * yawCmd * clamp(elevAuthority, 0.08, 1.1);
    const turnCoord = !this.onGround && !finMiss ? -0.42 * Math.sin(this.roll) * clamp(1 - V / 260, 0.35, 1) : 0;
    My += qDyn * S * b * (cnBeta + cnDamp + cnRud) + A320_SPEC.Iyy * (turnCoord - this.yawRate) * 1.4;

    if (this.engineFire) {
      this.fireIntensity = clamp(0.7 + 0.18 * Math.sin(this.y + this.z * 0.1), 0.5, 1.0);
    }

    // 6. Independent 3-Strut Oleo-Pneumatic Tricycle Landing Gear Suspension
    const maxSteer = V < 15 ? 42 * DEG : V < 45 ? (42 - (V - 15) * 1.1) * DEG : 6 * DEG;
    const targetSteer = (rollCmd * 0.85 + yawCmd * 1.0) * maxSteer;
    this.noseSteerRad += (clamp(targetSteer, -42 * DEG, 42 * DEG) - this.noseSteerRad) * Math.min(1, h / 0.14);

    let anyGearOnGround = false;
    let totalNormalForce = 0;
    const gearPartIds: readonly BreakupPartId[] = ['gearNose', 'gearMainL', 'gearMainR'];

    if (this.gearProgress > 0.7) {
      for (let i = 0; i < 3; i++) {
        const gs = this.gear[i];
        if (this.brokenParts.has(gearPartIds[i])) {
          gs.onGround = false;
          gs.forceN = 0;
          gs.compressionM = 0;
          gs.compressionFrac = 0;
          gs.compressionVel = 0;
          continue;
        }
        const sp = this.strutParams[i];
        const isNose = i === 0;

        const gx = this.x + gs.bodyX * this.rx + gs.bodyY * this.ux + gs.bodyZ * this.fx;
        const gy = this.y + gs.bodyX * this.ry + gs.bodyY * this.uy + gs.bodyZ * this.fy;
        const gz = this.z + gs.bodyX * this.rz + gs.bodyY * this.uz + gs.bodyZ * this.fz;
        gs.worldY = gy;

        const pen = -gy; // tarmac y = 0
        if (pen > 0) {
          anyGearOnGround = true;
          gs.onGround = true;

          const rxW = gx - this.x;
          const ryW = gy - this.y;
          const rzW = gz - this.z;
          const wx = this.pitchRate * -this.rx + this.yawRate * this.ux + this.rollRate * this.fx;
          const wy = this.pitchRate * -this.ry + this.yawRate * this.uy + this.rollRate * this.fy;
          const wz = this.pitchRate * -this.rz + this.yawRate * this.uz + this.rollRate * this.fz;

          const pvx = this.vx + (wy * rzW - wz * ryW);
          const pvy = this.vy + (wz * rxW - wx * rzW);
          const pvz = this.vz + (wx * ryW - wy * rxW);

          const stroke = clamp(pen, 0, gs.maxStroke);
          const strokeVel = -pvy;

          const denom = Math.max(0.14, sp.v0Stroke - stroke);
          const gasRatio = Math.pow(sp.v0Stroke / denom, sp.gamma);
          const fSpring = sp.p0AreaN * Math.max(0, gasRatio - 0.4);
          const fBottomStop = pen > gs.maxStroke ? (pen - gs.maxStroke) * sp.staticLoadN * 18 : 0;

          const cLin = strokeVel >= 0 ? sp.cComp : sp.cRebound;
          const fDamp = cLin * strokeVel + sp.cQuad * strokeVel * Math.abs(strokeVel);
          const fNorm = clamp(fSpring + fBottomStop + fDamp, 0, sp.staticLoadN * 8.5);

          gs.compressionM = stroke;
          gs.compressionFrac = clamp(stroke / gs.maxStroke, 0, 1);
          gs.compressionVel = strokeVel;
          gs.forceN = fNorm;
          totalNormalForce += fNorm;

          Fy += fNorm;
          Mx += fNorm * gs.bodyZ;
          Mz += fNorm * gs.bodyX;

          const horizFwd = pvx * this.fx + pvz * this.fz;
          const horizLat = pvx * this.rx + pvz * this.rz;
          const muLong = isNose ? 0.01 : this.controls.brakes ? 0.56 : 0.012;
          const fLong = -Math.sign(horizFwd) * Math.min(muLong * fNorm, Math.abs(horizFwd) * (m * 0.45) / Math.max(h, 0.008));

          const steerAngle = isNose ? this.noseSteerRad : 0;
          const sinS = Math.sin(steerAngle);
          const cosS = Math.cos(steerAngle);
          const tireLatVel = horizLat * cosS - horizFwd * sinS;
          const cornerK = isNose ? 2.6 : 4.2;
          const fLatMax = fNorm * (isNose ? 0.92 : 1.05);
          const fLat = clamp(-tireLatVel * cornerK * (fNorm / Math.max(2000, V + 3.5)), -fLatMax, fLatMax);

          Fx += fLat * this.rx + fLong * this.fx;
          Fz += fLat * this.rz + fLong * this.fz;
          My += fLat * gs.bodyZ * 0.95 - fLong * gs.bodyX * 0.25;
        } else {
          gs.onGround = false;
          gs.forceN = 0;
          gs.compressionVel = -gs.compressionM * 4.5;
          gs.compressionM = Math.max(0, gs.compressionM - 1.2 * h);
          gs.compressionFrac = gs.compressionM / gs.maxStroke;
        }
      }
    } else {
      for (const gs of this.gear) {
        gs.onGround = false;
        gs.forceN = 0;
        gs.compressionM = 0;
        gs.compressionFrac = 0;
        gs.compressionVel = 0;
      }
    }

    // Touchdown event detection & hard-landing structural collapse!
    this.wasOnGround = this.onGround;
    this.onGround = anyGearOnGround;
    if (!this.wasOnGround && this.onGround) {
      const sinkMs = -this.vy;
      this.touchdownFpm = Math.round(this.vy * MS_TO_FPM);
      this.touchdownG = clamp(1 + sinkMs * 0.34, 1, 6.5);
      this.touchdownEvent = true;
      this.lastTouchdownIntensity = clamp(sinkMs / 7.5, 0.25, 1.8);
      if (sinkMs > 12.5) {
        this.triggerCrash(
          `Hard landing (${Math.abs(this.touchdownFpm)} fpm)`,
          this.x,
          0.6,
          this.z,
          0,
          1,
          0,
          Math.max(sinkMs * 2.2, Math.hypot(this.vx, this.vy, this.vz) * 0.55),
          'ground'
        );
        return;
      }
    }

    // 7. Integrate linear & angular motion
    this.vx += (Fx / m) * h;
    this.vy += (Fy / m) * h;
    this.vz += (Fz / m) * h;

    const targetG = clamp((liftMag * Math.cos(this.roll) + totalNormalForce) / (m * g), -2.5, 5.5);
    this.gLoad += (targetG - this.gLoad) * Math.min(1, h * 16);

    this.x += this.vx * h;
    this.y += this.vy * h;
    this.z += this.vz * h;

    this.pitchRate = clamp(this.pitchRate + (Mx / A320_SPEC.Ixx) * h, -1.4, 1.4);
    this.yawRate = clamp(this.yawRate + (My / A320_SPEC.Iyy) * h, -1.3, 1.3);
    this.rollRate = clamp(this.rollRate + (Mz / A320_SPEC.Izz) * h, -2.2, 2.2);

    if (this.onGround) {
      this.pitchRate *= Math.exp(-2.1 * h);
      this.rollRate *= Math.exp(-3.4 * h);
      this.yawRate *= Math.exp(-2.6 * h);
    }

    this.pitch = clamp(this.pitch + this.pitchRate * h, -52 * DEG, 52 * DEG);
    this.roll = clamp(this.roll + this.rollRate * h, -85 * DEG, 85 * DEG);
    this.yaw += this.yawRate * h;

    if (this.onGround) {
      const fwdSpd = this.vx * this.fx + this.vz * this.fz;
      this.wheelSpinRad += (fwdSpd / 0.58) * h;
    }

    if (this.onGround && this.pitch > 13.5 * DEG) {
      this.pitch = 13.5 * DEG;
      this.pitchRate = Math.min(0, this.pitchRate);
    }
    if (this.onGround && this.pitch < -5.5 * DEG) {
      this.pitch = -5.5 * DEG;
      this.pitchRate = Math.max(0, this.pitchRate);
    }

    // 8. 8-Point Airframe Collision Probes against Airport Buildings, ATC Tower, Hangars, Poles, Hills & Ground!
    this.updateBasis();
    const airframeProbes: Array<{
      name: string;
      bx: number;
      by: number;
      bz: number;
      part: BreakupPartId | null;
    }> = [
      { name: 'nose', bx: 0, by: -0.5, bz: 16.0, part: null },
      { name: 'tail', bx: 0, by: 0.9, bz: -19.0, part: null },
      { name: 'finTop', bx: 0, by: 8.2, bz: -20.5, part: 'fin' },
      { name: 'wingTipL', bx: 17.8, by: 0.3, bz: -4.3, part: 'wingL' },
      { name: 'wingTipR', bx: -17.8, by: 0.3, bz: -4.3, part: 'wingR' },
      { name: 'engineL', bx: 5.64, by: -2.05, bz: 2.0, part: 'engineL' },
      { name: 'engineR', bx: -5.64, by: -2.05, bz: 2.0, part: 'engineR' },
      { name: 'belly', bx: 0, by: -2.2, bz: 0, part: null },
    ];

    const hit = this.hitScratch;
    const speed = Math.hypot(this.vx, this.vy, this.vz);
    for (let i = 0; i < airframeProbes.length; i++) {
      const pr = airframeProbes[i];
      if (pr.part && this.brokenParts.has(pr.part)) continue;

      const px = this.x + pr.bx * this.rx + pr.by * this.ux + pr.bz * this.fx;
      const py = this.y + pr.bx * this.ry + pr.by * this.uy + pr.bz * this.fy;
      const pz = this.z + pr.bx * this.rz + pr.by * this.uz + pr.bz * this.fz;

      if (!resolvePointAirportCollision(px, py, pz, hit)) continue;

      // Ignore benign ground contact for tail during normal <=13.5° runway rotation
      if (hit.kind === 'ground' && pr.name === 'tail' && this.onGround && this.pitch <= 13.8 * DEG) {
        continue;
      }

      const vn = -(this.vx * hit.nx + this.vy * hit.ny + this.vz * hit.nz);
      const label = hit.kind === 'hill' ? 'Mountain terrain' : hit.kind === 'tower' ? 'ATC Tower' : hit.kind === 'hangar' ? 'Hangar' : hit.kind === 'building' ? 'Terminal' : hit.kind === 'bridge' ? 'Jet Bridge' : hit.kind === 'pole' ? 'Windsock pole' : 'Ground';

      if (hit.kind !== 'ground') {
        if (pr.part === 'wingL' || pr.part === 'wingR') {
          if (vn < 9.0 && speed < 26) {
            // Glancing brush against pole/hangar/building: sparks, dent & push away without snapping wing!
            this.x += hit.nx * hit.pen;
            this.z += hit.nz * hit.pen;
            this.rollRate += pr.part === 'wingL' ? -0.35 : 0.35;
            this.yawRate += pr.part === 'wingL' ? 0.25 : -0.25;
            this.softBody.applyLocalizedImpulse(pr.bx, pr.by, pr.bz, hit.nx * 5, 1.5, hit.nz * 5, 5.5, 0.14);
            if (this.sparkCooldown <= 0) {
              this.sparkCooldown = 0.05;
              this.pushCrashEvent('spark', px, py, pz, hit.nx, hit.ny, hit.nz, 0.75);
            }
            continue;
          }
          this.detachPart(pr.part, hit.nx, hit.ny, hit.nz, Math.max(speed, 24), 1.0);
          this.rollRate += pr.part === 'wingL' ? -1.4 : 1.4;
          this.yawRate += pr.part === 'wingL' ? 0.9 : -0.9;
          this.pushCrashEvent('explosion', px, py, pz, hit.nx, hit.ny, hit.nz, 0.85);
          if (vn > 22 || speed > 58) {
            this.triggerCrash(`${label} wing strike`, px, py, pz, hit.nx, hit.ny, hit.nz, Math.max(speed, vn), hit.kind);
            return;
          }
          continue;
        }
        if (pr.part === 'engineL' || pr.part === 'engineR') {
          if (vn < 8.5 && speed < 24) {
            this.x += hit.nx * hit.pen;
            this.z += hit.nz * hit.pen;
            this.softBody.applyLocalizedImpulse(pr.bx, pr.by, pr.bz, hit.nx * 5, 1.5, hit.nz * 5, 4.5, 0.16);
            if (this.sparkCooldown <= 0) {
              this.sparkCooldown = 0.05;
              this.pushCrashEvent('spark', px, py, pz, hit.nx, hit.ny, hit.nz, 0.75);
            }
            continue;
          }
          this.detachPart(pr.part, hit.nx, hit.ny, hit.nz, Math.max(speed, 22), 1.05);
          this.pushCrashEvent('explosion', px, py, pz, hit.nx, hit.ny, hit.nz, 0.9);
          if (vn > 18 || speed > 48) {
            this.triggerCrash(`${label} engine impact`, px, py, pz, hit.nx, hit.ny, hit.nz, Math.max(speed, vn), hit.kind);
            return;
          }
          continue;
        }
        if (pr.part === 'fin') {
          this.detachPart('fin', hit.nx, hit.ny, hit.nz, Math.max(speed, 20), 1.0);
          if (vn > 18) {
            this.triggerCrash(`${label} tail impact`, px, py, pz, hit.nx, hit.ny, hit.nz, Math.max(speed, vn), hit.kind);
            return;
          }
          continue;
        }
        // Frontal / belly / tail collision against building, tower, hangar, jet bridge or mountain!
        if (vn > 4.5 || speed > 10) {
          this.triggerCrash(`${label} collision`, px, py, pz, hit.nx, hit.ny, hit.nz, Math.max(speed, 18), hit.kind);
          return;
        }
        // Low-speed taxi bump pushes gently back off the wall
        this.x += hit.nx * hit.pen;
        this.z += hit.nz * hit.pen;
        if (vn > 0) {
          this.vx += hit.nx * vn * 1.15;
          this.vz += hit.nz * vn * 1.15;
        }
        continue;
      }

      // Ground strikes (gear-up belly slam, wingtip scrape, engine scrape, tailstrike)
      if (pr.name === 'belly' && (this.gearProgress < 0.7 || Math.abs(this.roll) > 35 * DEG || Math.abs(this.pitch) > 25 * DEG)) {
        if (vn > 6.5) {
          this.triggerCrash(
            this.gearProgress < 0.7 ? 'Gear-up belly impact' : 'Belly ground impact',
            px,
            0.4,
            pz,
            0,
            1,
            0,
            Math.max(speed * 0.65, vn * 2.4),
            'ground'
          );
          return;
        }
        this.y += hit.pen;
        if (this.vy < 0) this.vy = -this.vy * 0.14;
        this.vx *= 0.96;
        this.vz *= 0.96;
        if (speed > 8 && this.sparkCooldown <= 0) {
          this.sparkCooldown = 0.05;
          this.pushCrashEvent('spark', px, 0.15, pz, 0, 1, 0, 0.7);
        }
      } else if (pr.part === 'wingL' || pr.part === 'wingR') {
        const isSevereWingSlam = vn >= 13.5 || (Math.abs(this.roll) >= 58 * DEG && speed > 42);
        if (isSevereWingSlam) {
          this.detachPart(pr.part, 0, 1, 0, speed * 0.68, 0.9);
          this.rollRate += pr.part === 'wingL' ? -1.1 : 1.1;
          this.pushCrashEvent('spark', px, 0.2, pz, 0, 1, 0, 1.0);
          if (vn >= 16.5) {
            this.triggerCrash('Wing ground strike', px, 0.3, pz, 0, 1, 0, Math.max(speed * 0.7, vn * 2.2), 'ground');
            return;
          }
        } else {
          // Realistic tarmac wingtip scrape: spark, slight upward bounce, roll kick back level & soft-body dent!
          this.y += Math.min(hit.pen, 0.45);
          if (this.vy < 0) this.vy *= 0.3;
          this.rollRate = pr.part === 'wingL' ? Math.max(this.rollRate, 0.28) : Math.min(this.rollRate, -0.28);
          this.softBody.applyLocalizedImpulse(pr.bx, pr.by, pr.bz, 0, Math.min(4.5, 1.5 + vn * 0.4), -1.0, 5.2, Math.min(0.16, 0.03 + vn * 0.01));
          if (speed > 10 && this.sparkCooldown <= 0) {
            this.sparkCooldown = 0.045;
            this.pushCrashEvent('spark', px, 0.15, pz, 0, 1, 0, 0.8);
          }
        }
      } else if (pr.part === 'engineL' || pr.part === 'engineR') {
        const isSevereEngSlam = vn >= 11.5 || (Math.abs(this.roll) >= 42 * DEG && speed > 38);
        if (isSevereEngSlam) {
          this.detachPart(pr.part, 0, 1, 0, speed * 0.65, 0.9);
          this.pushCrashEvent('explosion', px, 0.4, pz, 0, 1, 0, 0.75);
          if (vn >= 14.5) {
            this.triggerCrash('Engine pod strike', px, 0.4, pz, 0, 1, 0, Math.max(speed * 0.7, vn * 2.2), 'ground');
            return;
          }
        } else {
          this.y += Math.min(hit.pen, 0.4);
          if (this.vy < 0) this.vy *= 0.3;
          this.rollRate = pr.part === 'engineL' ? Math.max(this.rollRate, 0.22) : Math.min(this.rollRate, -0.22);
          this.softBody.applyLocalizedImpulse(pr.bx, pr.by, pr.bz, 0, 2.0, -0.8, 3.8, 0.05);
          if (speed > 10 && this.sparkCooldown <= 0) {
            this.sparkCooldown = 0.05;
            this.pushCrashEvent('spark', px, 0.18, pz, 0, 1, 0, 0.75);
          }
        }
      } else if (pr.name === 'nose' && vn > 7.5) {
        this.triggerCrash('Nose-first impact', px, 0.5, pz, 0, 1, 0, Math.max(speed * 0.85, vn * 2.6), 'ground');
        return;
      } else if (pr.name === 'tail' && vn > 5.5) {
        this.detachPart('tailL', 0, 1, 0, speed * 0.5, 0.8);
        this.detachPart('tailR', 0, 1, 0, speed * 0.5, 0.8);
        this.pushCrashEvent('spark', px, 0.25, pz, 0, 1, 0, 0.95);
        if (vn > 11) {
          this.triggerCrash('Severe tailstrike', px, 0.4, pz, 0, 1, 0, Math.max(speed * 0.7, vn * 2.0), 'ground');
          return;
        }
      }
    }

    // Keep within 9.6 km airfield basin (past all horizon mountain cones!)
    this.x = clamp(this.x, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);
    this.z = clamp(this.z, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);
    this.y = clamp(this.y, 1.5, A320_SPEC.maxAltitudeM);
  }

  public getTelemetry(): FlightTelemetry {
    const hdgRaw = ((-this.yaw * RAD_TO_DEG) % 360 + 360) % 360;
    const altM = Math.max(0, this.y - (A320_SPEC.cgHeightRestM - 0.17));
    const groundSpdMs = Math.hypot(this.vx, this.vz);
    const onRunway =
      Math.abs(this.x) <= A320_SPEC.runwayHalfWidthM &&
      this.z >= A320_SPEC.runwayStartZ &&
      this.z <= A320_SPEC.runwayEndZ;

    return {
      airspeedKt: this.airspeedMs * MS_TO_KT,
      airspeedKmh: this.airspeedMs * 3.6,
      groundSpeedKt: groundSpdMs * MS_TO_KT,
      altitudeM: altM,
      altitudeFt: altM * M_TO_FT,
      vsFpm: this.vy * MS_TO_FPM,
      headingDeg: hdgRaw,
      pitchDeg: this.pitch * RAD_TO_DEG,
      rollDeg: this.roll * RAD_TO_DEG,
      aoaDeg: this.aoaRad * RAD_TO_DEG,
      sideslipDeg: this.sideslipRad * RAD_TO_DEG,
      throttlePct: this.controls.throttle * 100,
      n1Pct: this.n1 * 100,
      gLoad: this.gLoad,
      flaps: this.controls.flaps,
      gearDown: this.controls.gearDown,
      gearProgress: this.gearProgress,
      brakesOn: this.controls.brakes,
      spoilersOn: this.spoilerDeploy > 0.25,
      reverseActive: this.reverseLevel > 0.15,
      onGround: this.onGround,
      stallWarning: this.stallWarning,
      stalled: this.stalled,
      crashed: this.crashed,
      crashReason: this.crashReason,
      detachedCount: this.brokenParts.size,
      engineFire: this.engineFire,
      fireIntensity: this.fireIntensity,
      maxDeformM: this.softBody.maxDeformM,
      crushedNodes: this.softBody.crushedNodes,
      airframeDamagePct: Math.round(this.softBody.avgDamage * 100),
      touchdownFpm: this.touchdownFpm,
      touchdownG: this.touchdownG,
      runwayOffsetM: this.x,
      gear: [{ ...this.gear[0] }, { ...this.gear[1] }, { ...this.gear[2] }],
      worldX: this.x,
      worldY: this.y,
      worldZ: this.z,
      onRunway,
    };
  }
}

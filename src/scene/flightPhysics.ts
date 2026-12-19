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
  touchdownFpm: number | null;
  touchdownG: number;
  runwayOffsetM: number;
  gear: [GearStrutState, GearStrutState, GearStrutState];
  worldX: number;
  worldY: number;
  worldZ: number;
  onRunway: boolean;
}

export const A320_SPEC = {
  massKg: 64_000,
  gravity: 9.81,
  wingAreaM2: 122.6,
  wingspanM: 35.8,
  meanChordM: 4.19,
  aspectRatio: (35.8 * 35.8) / 122.6, // ~10.45
  oswaldEff: 0.82,
  maxThrustN: 236_000, // 2 x 118 kN CFM56-5B4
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
  /** World boundary (meters from center) so pilot stays inside airfield basin */
  worldBoundM: 3600,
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
  public touchdownFpm: number | null = null;
  public touchdownG = 1.0;
  public touchdownEvent = false; // consumed once per frame by audio/effects
  public lastTouchdownIntensity = 0;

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
    this.n1 = 0.56;
    this.controls.throttle = 0.54;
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

  public step(dt: number): void {
    const clampedDt = clamp(dt, 0.0005, 0.05);
    this.touchdownEvent = false;
    const substeps = this.onGround || this.y < 14 ? 8 : 4;
    const h = clampedDt / substeps;
    for (let s = 0; s < substeps; s++) {
      this.stepSubstep(h);
    }
  }

  private stepSubstep(h: number): void {
    if (this.crashed) {
      // Settled wreckage slides cleanly to a stop on tarmac
      this.vx *= Math.exp(-2.8 * h);
      this.vz *= Math.exp(-2.8 * h);
      this.vy = 0;
      this.x += this.vx * h;
      this.z += this.vz * h;
      this.y = Math.max(1.75, this.y);
      this.pitchRate = 0;
      this.yawRate = 0;
      this.rollRate = 0;
      this.n1 = Math.max(0, this.n1 - 0.35 * h);
      this.airspeedMs = Math.hypot(this.vx, this.vz);
      this.updateBasis();
      return;
    }

    this.updateBasis();

    const m = A320_SPEC.massKg;
    const g = A320_SPEC.gravity;
    const altAGL = Math.max(0, this.y - A320_SPEC.cgHeightRestM);

    // 1. Atmosphere & engine spool lag
    const rhoRatio = Math.exp(-Math.max(0, this.y) / 8500);
    const rho = 1.225 * rhoRatio;

    const targetN1 = clamp(0.21 + this.controls.throttle * 0.79, 0.21, 1.0);
    const tauN1 = targetN1 > this.n1 ? 1.35 : 0.95;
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

    // 4. Aerodynamic Forces (Continuous Sigmoid Pre-/Post-Stall Polar + Ground Effect)
    const flap = FLAP_TABLE[this.controls.flaps];
    const alphaStall = flap.alphaStallDeg * DEG;
    const blend = sigmoid(28 * (Math.abs(alpha) - alphaStall));
    const clLinear = clamp(flap.cl0 + flap.clAlpha * alpha, -1.25, flap.clMax);
    const clFlatPlate = 1.9 * Math.sin(alpha) * Math.cos(alpha);
    let CL = (1 - blend) * clLinear + blend * clFlatPlate;

    // Spoilers dump lift strongly on ground for planted braking
    CL *= 1 - 0.36 * this.spoilerDeploy;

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
      0.55 * blend * Math.sin(alpha) * Math.sin(alpha);
    const CD = CD0 + CDi;

    const liftMag = qDyn * S * CL;
    const dragMag = qDyn * S * CD;
    const sideAeroMag = -qDyn * S * (0.42 * beta); // lateral fin/fuselage weathercock force

    // Project lift & drag from wind axes into body axes
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    const faAeroX = sideAeroMag;
    const faAeroY = liftMag * cosA + dragMag * sinA;
    const faAeroZ = liftMag * sinA - dragMag * cosA;

    // Turbofan thrust (spool N1 curve ~ N1^2.4 for realistic jet feel!)
    const thrustFrac = Math.max(0, (this.n1 - 0.21) / 0.79);
    const forwardThrust = A320_SPEC.maxThrustN * Math.pow(thrustFrac, 2.05) * Math.pow(rhoRatio, 0.7);
    const reverseThrust =
      this.reverseLevel * A320_SPEC.maxThrustN * A320_SPEC.reverseThrustRatio * (0.45 + 0.55 * thrustFrac);
    const fThrustZ = forwardThrust - reverseThrust;

    // Total non-gravitational body force -> convert to world
    const fbX = faAeroX;
    const fbY = faAeroY;
    const fbZ = faAeroZ + fThrustZ;

    let Fx = fbX * this.rx + fbY * this.ux + fbZ * this.fx;
    let Fy = fbX * this.ry + fbY * this.uy + fbZ * this.fy - m * g;
    let Fz = fbX * this.rz + fbY * this.uz + fbZ * this.fz;

    // Total body moments (about CG)
    let Mx = 0; // Pitch (+ = nose up -> angular accel about -X in right-hand rule!)
    let My = 0; // Yaw (+ = nose left)
    let Mz = 0; // Roll (+ = right wing down)

    // 5. Aerodynamic Control Moments & Stability Derivatives
    const qNorm = clamp(V / 68, 0, 1.35);
    const elevAuthority = qNorm * qNorm; // elevator/aileron/rudder scale naturally with airspeed!
    const pitchCmd = clamp(this.controls.pitch, -1, 1);
    const rollCmd = clamp(this.controls.roll, -1, 1);
    const yawCmd = clamp(this.controls.yaw, -1, 1);

    // Pitch moment: trim stability + static Cm_alpha + damping Cmq + elevator authority
    const cmTrim = this.onGround ? 0 : 0.015;
    const cmAlpha = -0.62 * alpha;
    const cmFlap = this.onGround ? 0 : flap.cmFlap * 0.25;
    const cmDamp = -16.5 * ((this.pitchRate * c) / Math.max(25, 2 * V));
    // Extra elevator bite during Vr rotation (>115 kt) so takeoff feels crisp & authentic
    const rotBoost = this.onGround && V > 52 ? 1.35 : 1.0;
    const cmElev = 0.88 * pitchCmd * clamp(elevAuthority * rotBoost, 0.05, 1.15);
    const stallNoseDrop = stallActive ? -0.35 * Math.sign(alpha) : 0;
    const qPitch = Math.max(qDyn, this.onGround ? 0.5 * rho * Math.min(V, 45) ** 2 : qDyn);
    // Notice sign: in our basis convention, pitchRate = d(pitch)/dt (+ nose up)
    Mx += qPitch * S * c * (cmTrim + cmAlpha + cmFlap + cmDamp + cmElev + stallNoseDrop);

    // Roll moment: dihedral restoring + roll damping Clp + aileron Cl_da
    const clBeta = 0.14 * beta;
    const clDamp = -0.58 * ((this.rollRate * b) / Math.max(25, 2 * V));
    const clAil = 0.28 * rollCmd * clamp(elevAuthority, 0, 1.15);
    // Subtle Airbus wing-leveler feel when stick centered
    const rollAutoLevel = !this.onGround && Math.abs(rollCmd) < 0.05 && Math.abs(this.roll) < 0.6 ? -0.18 * this.roll : 0;
    Mz += qDyn * S * b * (clBeta + clDamp + clAil + rollAutoLevel);

    // Yaw moment: vertical fin weathercock + yaw damping Cnr + rudder + natural banked-turn coordination
    const cnBeta = -0.22 * beta;
    const cnDamp = -0.45 * ((this.yawRate * b) / Math.max(25, 2 * V));
    const cnRud = 0.24 * yawCmd * clamp(elevAuthority, 0.08, 1.1);
    const turnCoord = !this.onGround ? -0.42 * Math.sin(this.roll) * clamp(1 - V / 260, 0.35, 1) : 0;
    My += qDyn * S * b * (cnBeta + cnDamp + cnRud) + A320_SPEC.Iyy * (turnCoord - this.yawRate) * 1.4;

    // 6. Independent 3-Strut Oleo-Pneumatic Tricycle Landing Gear Suspension
    const maxSteer = V < 15 ? 42 * DEG : V < 45 ? (42 - (V - 15) * 1.1) * DEG : 6 * DEG;
    const targetSteer = (rollCmd * 0.85 + yawCmd * 1.0) * maxSteer;
    this.noseSteerRad += (clamp(targetSteer, -42 * DEG, 42 * DEG) - this.noseSteerRad) * Math.min(1, h / 0.14);

    let anyGearOnGround = false;
    let totalNormalForce = 0;

    if (this.gearProgress > 0.7) {
      for (let i = 0; i < 3; i++) {
        const gs = this.gear[i];
        const sp = this.strutParams[i];
        const isNose = i === 0;

        // World position of unloaded tire contact patch
        const gx = this.x + gs.bodyX * this.rx + gs.bodyY * this.ux + gs.bodyZ * this.fx;
        const gy = this.y + gs.bodyX * this.ry + gs.bodyY * this.uy + gs.bodyZ * this.fy;
        const gz = this.z + gs.bodyX * this.rz + gs.bodyY * this.uz + gs.bodyZ * this.fz;
        gs.worldY = gy;

        const pen = -gy; // tarmac y = 0
        if (pen > 0) {
          anyGearOnGround = true;
          gs.onGround = true;

          // Tire velocity at contact point (v_cg + omega x r)
          const rxW = gx - this.x;
          const ryW = gy - this.y;
          const rzW = gz - this.z;
          // Angular velocity vector in world frame (approx using basis vectors)
          const wx = this.pitchRate * -this.rx + this.yawRate * this.ux + this.rollRate * this.fx;
          const wy = this.pitchRate * -this.ry + this.yawRate * this.uy + this.rollRate * this.fy;
          const wz = this.pitchRate * -this.rz + this.yawRate * this.uz + this.rollRate * this.fz;

          const pvx = this.vx + (wy * rzW - wz * ryW);
          const pvy = this.vy + (wz * rxW - wx * rzW);
          const pvz = this.vz + (wx * ryW - wy * rxW);

          const stroke = clamp(pen, 0, gs.maxStroke);
          const strokeVel = -pvy; // + when compressing downward

          // Real polytropic nitrogen gas-spring force + bottom-out bump stop
          const denom = Math.max(0.14, sp.v0Stroke - stroke);
          const gasRatio = Math.pow(sp.v0Stroke / denom, sp.gamma);
          const fSpring = sp.p0AreaN * Math.max(0, gasRatio - 0.4);
          const fBottomStop = pen > gs.maxStroke ? (pen - gs.maxStroke) * sp.staticLoadN * 18 : 0;

          // Asymmetric hydraulic orifice damping (softer on compression, firmer on rebound!)
          const cLin = strokeVel >= 0 ? sp.cComp : sp.cRebound;
          const fDamp = cLin * strokeVel + sp.cQuad * strokeVel * Math.abs(strokeVel);
          const fNorm = clamp(fSpring + fBottomStop + fDamp, 0, sp.staticLoadN * 8.5);

          gs.compressionM = stroke;
          gs.compressionFrac = clamp(stroke / gs.maxStroke, 0, 1);
          gs.compressionVel = strokeVel;
          gs.forceN = fNorm;
          totalNormalForce += fNorm;

          // Apply upward normal force & moment about CG
          Fy += fNorm;
          // Pitch moment from strut vertical force (nose ahead of CG +Z => pitches nose UP!)
          Mx += fNorm * gs.bodyZ;
          // Roll moment from strut vertical force (left gear +X => rolls RIGHT wing down!)
          Mz += fNorm * gs.bodyX;

          // Tire longitudinal rolling / braking friction
          const horizFwd = pvx * this.fx + pvz * this.fz;
          const horizLat = pvx * this.rx + pvz * this.rz;
          const muLong = isNose ? 0.016 : this.controls.brakes ? 0.56 : 0.018;
          const fLong = -Math.sign(horizFwd) * Math.min(muLong * fNorm, Math.abs(horizFwd) * (m * 0.45) / Math.max(h, 0.008));

          // Lateral tire cornering stiffness (steered on nose wheel!)
          const steerAngle = isNose ? this.noseSteerRad : 0;
          const sinS = Math.sin(steerAngle);
          const cosS = Math.cos(steerAngle);
          const tireLatVel = horizLat * cosS - horizFwd * sinS;
          const cornerK = isNose ? 2.6 : 4.2;
          const fLatMax = fNorm * (isNose ? 0.92 : 1.05);
          const fLat = clamp(-tireLatVel * cornerK * (fNorm / Math.max(2000, V + 3.5)), -fLatMax, fLatMax);

          const fxTire = fLat * this.rx + fLong * this.fx;
          const fzTire = fLat * this.rz + fLong * this.fz;
          Fx += fxTire;
          Fz += fzTire;

          // Yaw steering torque around Y (+ nose left!)
          My += fLat * gs.bodyZ * 0.95 - fLong * gs.bodyX * 0.25;
        } else {
          // Strut extends smoothly back to zero when airborne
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

    // Touchdown event detection & hard-landing structural check!
    this.wasOnGround = this.onGround;
    this.onGround = anyGearOnGround;
    if (!this.wasOnGround && this.onGround) {
      const sinkMs = -this.vy;
      this.touchdownFpm = Math.round(this.vy * MS_TO_FPM);
      this.touchdownG = clamp(1 + sinkMs * 0.34, 1, 6.5);
      this.touchdownEvent = true;
      this.lastTouchdownIntensity = clamp(sinkMs / 7.5, 0.25, 1.8);
      if (sinkMs > 12.5) {
        this.crashed = true;
        this.crashReason = `Hard landing (${Math.abs(this.touchdownFpm)} fpm)`;
      }
    }

    // Check belly / wingtip ground strike
    if (this.y < 1.85 && (this.gearProgress < 0.7 || Math.abs(this.roll) > 38 * DEG || Math.abs(this.pitch) > 28 * DEG)) {
      this.y = 1.85;
      if (this.vy < -6.5) {
        this.crashed = true;
        this.crashReason = this.gearProgress < 0.7 ? 'Gear-up belly impact' : 'Wing/nose ground strike';
      } else {
        this.vy = Math.max(0, -this.vy * 0.15);
        this.vx *= 0.96;
        this.vz *= 0.96;
        this.roll *= Math.exp(-3.0 * h);
      }
    }

    // 7. Integrate linear & angular motion
    const ax = Fx / m;
    const ay = Fy / m;
    const az = Fz / m;
    this.vx += ax * h;
    this.vy += ay * h;
    this.vz += az * h;

    // Live vertical G-load (1.0G in level flight/rest)
    const targetG = clamp((liftMag * Math.cos(this.roll) + totalNormalForce) / (m * g), -2.5, 5.5);
    this.gLoad += (targetG - this.gLoad) * Math.min(1, h * 16);

    this.x += this.vx * h;
    this.y += this.vy * h;
    this.z += this.vz * h;

    // Keep within huge 8 km airfield skybox
    this.x = clamp(this.x, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);
    this.z = clamp(this.z, -A320_SPEC.worldBoundM, A320_SPEC.worldBoundM);
    this.y = clamp(this.y, 1.5, A320_SPEC.maxAltitudeM);

    this.pitchRate += (Mx / A320_SPEC.Ixx) * h;
    this.yawRate += (My / A320_SPEC.Iyy) * h;
    this.rollRate += (Mz / A320_SPEC.Izz) * h;

    // Soft angular damping on ground so aircraft sits rock-steady on its 3 oleo struts
    if (this.onGround) {
      this.pitchRate *= Math.exp(-2.1 * h);
      this.rollRate *= Math.exp(-3.4 * h);
      this.yawRate *= Math.exp(-2.6 * h);
    }

    this.pitchRate = clamp(this.pitchRate, -1.2, 1.2);
    this.rollRate = clamp(this.rollRate, -1.8, 1.8);
    this.yawRate = clamp(this.yawRate, -1.1, 1.1);

    this.pitch = clamp(this.pitch + this.pitchRate * h, -52 * DEG, 52 * DEG);
    this.roll = clamp(this.roll + this.rollRate * h, -85 * DEG, 85 * DEG);
    this.yaw = this.yaw + this.yawRate * h;

    // Spin wheels smoothly when rolling on runway
    if (this.onGround) {
      const fwdSpd = this.vx * this.fx + this.vz * this.fz;
      this.wheelSpinRad += (fwdSpd / 0.58) * h;
    }

    // Prevent tail-strike while rotating on ground (>13.5° nose-up)
    if (this.onGround && this.pitch > 13.5 * DEG) {
      this.pitch = 13.5 * DEG;
      this.pitchRate = Math.min(0, this.pitchRate);
    }
    if (this.onGround && this.pitch < -5.5 * DEG) {
      this.pitch = -5.5 * DEG;
      this.pitchRate = Math.max(0, this.pitchRate);
    }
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

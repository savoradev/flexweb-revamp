import * as THREE from 'three';

/**
 * Active rear wing for the Apex Hyper GT (Hugo 2026-12-27):
 * "je veux que l'aileron de la buggati soit active donc a basse vitesse
 * elle est rettracter et a haute vitesse elle monte et quand je freine
 * a haute vitesse bas sa fait en mode spoiler".
 *
 * Model audit (public/models/apex_hyper_gt/scene.gltf, raw metres,
 * nose +Z): the visible wing is NOT a separate node. The blade is
 * merged into hyp_body_shell (x ±0.82, y 1.18..1.35, z -2.54..-2.16,
 * rear edge high: ~25 deg rest pitch), the two chrome stanchions are
 * merged into hyp_exhaust (x ±0.45, y 1.00..1.26, z -2.36..-2.13) and
 * hyp_spoiler is only a small central lip (x ±0.49, y 1.18..1.23,
 * z -2.35..-2.25). The loader therefore extracts the blade + lip
 * triangles by region (splitGeometryByRegion), drops the baked
 * stanchions and replaces them with telescopic procedural pistons, so
 * the original blade itself animates — no fake wing, no logo.
 *
 * Behaviour (Chiron-like):
 *  - retracted flush on the rear deck at low speed (lift 0, 4 deg)
 *  - progressive deployment on the way up (lift ramp 140 -> 180 km/h,
 *    fully deployed ~180), handling pitch 25 deg (the model's rest)
 *  - hysteresis: once deployed (>=170) the descending curve keeps the
 *    wing up (full >=150, half ~120) and only unlatches <=100 km/h,
 *    so cruising near a threshold never flickers
 *  - top-speed flattening: latch >=310 km/h, pitch eases 25 -> 8 deg,
 *    releases <=285 km/h
 *  - airbrake: strong braking at speed (>=120 km/h and brake >=0.55,
 *    or brake >=0.32 with >=5.5 m/s^2 decel) pitches the blade to
 *    55 deg fast (~0.35 s), releases when the pedal lifts (<0.28) or
 *    speed drops <80 km/h, then returns gently. No pops anywhere:
 *    lift/angle are rate-limited integrators.
 *
 * Aero is light and measured (spoilerAero): downforce feeds the rear
 * axle load and drag opposes velocity in VehicleFundamentalsSim.
 */

export type SpoilerMode = 'retracted' | 'handling' | 'topSpeed' | 'airbrake';

export const SPOILER = {
  /** Ascending deployment ramp (km/h): starts moving / fully up. */
  deployStartKmh: 140,
  deployFullKmh: 180,
  /** Deployed latch on/off (hysteresis). */
  latchOnKmh: 170,
  latchOffKmh: 100,
  /** Descending curve while latched: full above, zero below. */
  descendFullKmh: 150,
  descendZeroKmh: 90,
  /** Top-speed flatten latch on/off (km/h). */
  topSpeedOnKmh: 310,
  topSpeedOffKmh: 285,
  /** Airbrake entry/exit. */
  airbrakeMinKmh: 120,
  airbrakeBrake: 0.55,
  airbrakeBrakeSoft: 0.32,
  airbrakeDecelMs2: 5.5,
  airbrakeExitKmh: 80,
  airbrakeExitBrake: 0.28,
  /** Blade pitch targets (deg, absolute; model rest = 25). */
  angleRetractedDeg: 4,
  angleHandlingDeg: 25,
  angleTopSpeedDeg: 8,
  angleAirbrakeDeg: 55,
  /** Rate limits (no pop). */
  liftDeployPerSec: 0.55,
  liftRetractPerSec: 0.38,
  liftAirbrakePerSec: 1.6,
  anglePerSec: 28,
  angleAirbrakePerSec: 95,
  angleReturnPerSec: 45,
  /** Wing planform area (span ~1.48 m x chord ~0.30 m, scaled model). */
  areaM2: 0.42,
} as const;

export interface SpoilerInput {
  /** Signed forward speed (km/h); reverse never deploys. */
  speedKmh: number;
  /** Brake pedal 0..1. */
  brake: number;
  /** Longitudinal deceleration (m/s^2, positive when slowing). */
  decelMs2?: number;
}

export interface SpoilerState {
  mode: SpoilerMode;
  /** 0 = flush on deck, 1 = fully raised. */
  lift01: number;
  /** Absolute blade pitch (deg). */
  angleDeg: number;
  deployedLatched: boolean;
  airbrakeLatched: boolean;
  topSpeedLatched: boolean;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(a: number, b: number, v: number): number {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
}

function approach(current: number, target: number, maxDelta: number): number {
  if (target > current) return Math.min(target, current + maxDelta);
  return Math.max(target, current - maxDelta);
}

export class ActiveSpoilerController {
  readonly state: SpoilerState = {
    mode: 'retracted',
    lift01: 0,
    angleDeg: SPOILER.angleRetractedDeg,
    deployedLatched: false,
    airbrakeLatched: false,
    topSpeedLatched: false,
  };

  reset(): void {
    this.state.mode = 'retracted';
    this.state.lift01 = 0;
    this.state.angleDeg = SPOILER.angleRetractedDeg;
    this.state.deployedLatched = false;
    this.state.airbrakeLatched = false;
    this.state.topSpeedLatched = false;
  }

  /** Deterministic pose for captures/debug (bypasses the integrators). */
  forcePose(mode: SpoilerMode): SpoilerState {
    const s = this.state;
    s.mode = mode;
    s.lift01 = mode === 'retracted' ? 0 : 1;
    s.angleDeg =
      mode === 'retracted'
        ? SPOILER.angleRetractedDeg
        : mode === 'handling'
          ? SPOILER.angleHandlingDeg
          : mode === 'topSpeed'
            ? SPOILER.angleTopSpeedDeg
            : SPOILER.angleAirbrakeDeg;
    s.deployedLatched = mode !== 'retracted';
    s.airbrakeLatched = mode === 'airbrake';
    s.topSpeedLatched = mode === 'topSpeed';
    return s;
  }

  step(dtSec: number, input: SpoilerInput): SpoilerState {
    const s = this.state;
    const dt = Math.min(0.1, Math.max(0, dtSec));
    const speed = Math.max(0, input.speedKmh);
    const brake = clamp01(input.brake);
    const decel = Math.max(0, input.decelMs2 ?? 0);

    // Latches (hysteresis on every threshold).
    if (!s.deployedLatched && speed >= SPOILER.latchOnKmh) s.deployedLatched = true;
    if (s.deployedLatched && speed <= SPOILER.latchOffKmh) s.deployedLatched = false;
    if (!s.topSpeedLatched && speed >= SPOILER.topSpeedOnKmh) s.topSpeedLatched = true;
    if (s.topSpeedLatched && speed <= SPOILER.topSpeedOffKmh) s.topSpeedLatched = false;
    if (!s.airbrakeLatched) {
      const strongBrake =
        brake >= SPOILER.airbrakeBrake ||
        (brake >= SPOILER.airbrakeBrakeSoft && decel >= SPOILER.airbrakeDecelMs2);
      if (speed >= SPOILER.airbrakeMinKmh && strongBrake) s.airbrakeLatched = true;
    } else if (speed < SPOILER.airbrakeExitKmh || brake < SPOILER.airbrakeExitBrake) {
      s.airbrakeLatched = false;
    }

    // Lift target: ascending ramp while unlatched, shifted descending
    // curve while latched (the hysteresis loop), full for airbrake.
    let liftTarget: number;
    if (s.airbrakeLatched) {
      liftTarget = 1;
    } else if (s.deployedLatched) {
      liftTarget = smoothstep(SPOILER.descendZeroKmh, SPOILER.descendFullKmh, speed);
    } else {
      liftTarget = smoothstep(SPOILER.deployStartKmh, SPOILER.deployFullKmh, speed);
    }

    // Pitch target.
    let angleTarget: number;
    if (s.airbrakeLatched) {
      angleTarget = SPOILER.angleAirbrakeDeg;
    } else if (liftTarget > 0.08 || s.lift01 > 0.55) {
      angleTarget = s.topSpeedLatched
        ? SPOILER.angleTopSpeedDeg
        : SPOILER.angleHandlingDeg;
    } else {
      angleTarget = SPOILER.angleRetractedDeg;
    }

    // Rate-limited integrators: mechanical, never a pop. Airbrake is
    // deliberately fast; the return from it is gentler.
    const liftRate = s.airbrakeLatched
      ? SPOILER.liftAirbrakePerSec
      : liftTarget > s.lift01
        ? SPOILER.liftDeployPerSec
        : SPOILER.liftRetractPerSec;
    s.lift01 = approach(s.lift01, liftTarget, liftRate * dt);
    const angleRate = s.airbrakeLatched
      ? SPOILER.angleAirbrakePerSec
      : s.angleDeg > SPOILER.angleHandlingDeg + 2
        ? SPOILER.angleReturnPerSec
        : SPOILER.anglePerSec;
    s.angleDeg = approach(s.angleDeg, angleTarget, angleRate * dt);

    s.mode = s.airbrakeLatched
      ? 'airbrake'
      : s.lift01 < 0.04 && liftTarget < 0.04
        ? 'retracted'
        : s.topSpeedLatched && s.lift01 > 0.8
          ? 'topSpeed'
          : 'handling';
    return s;
  }
}

/**
 * Light measured aero for the current pose. Cl/Cd are smooth functions
 * of lift and pitch (no mode steps): handling 25 deg Cl~0.68 Cd~0.20,
 * top-speed 8 deg Cl~0.41 Cd~0.04, airbrake 55 deg Cl~1.16 Cd~0.87,
 * retracted ~0. Forces scale with dynamic pressure x planform area.
 */
export function spoilerAero(
  speedKmh: number,
  lift01: number,
  angleDeg: number
): { downforceN: number; dragN: number; cl: number; cd: number } {
  const v = Math.abs(speedKmh) / 3.6;
  const lift = clamp01(lift01);
  const ang = Math.max(0, angleDeg);
  const cl = lift * (0.28 + 0.016 * ang);
  const cd = lift * (0.02 + 0.00028 * ang * ang);
  const qA = 0.5 * 1.225 * v * v * SPOILER.areaM2;
  return { downforceN: qA * cl, dragN: qA * cd, cl, cd };
}

/**
 * Split a BufferGeometry into kept / extracted triangle sets by a
 * centroid predicate in geometry-local coordinates. Handles indexed
 * and non-indexed geometry and copies every attribute. Used by the
 * loader to cut the merged Hyper GT wing blade (and its baked
 * stanchions) out of body_shell / exhaust without touching the deck:
 * the wing region is separated from the deck by an empty band.
 */
export function splitGeometryByRegion(
  geometry: THREE.BufferGeometry,
  extract: (cx: number, cy: number, cz: number) => boolean
): { kept: THREE.BufferGeometry; extracted: THREE.BufferGeometry; extractedTris: number } {
  const pos = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(pos.count / 3);
  const keptTris: number[] = [];
  const extractedTris: number[] = [];
  const idx = (t: number, k: number) => (index ? index.getX(t * 3 + k) : t * 3 + k);
  for (let t = 0; t < triCount; t++) {
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let k = 0; k < 3; k++) {
      const i = idx(t, k);
      cx += pos.getX(i);
      cy += pos.getY(i);
      cz += pos.getZ(i);
    }
    (extract(cx / 3, cy / 3, cz / 3) ? extractedTris : keptTris).push(t);
  }
  const build = (tris: number[]): THREE.BufferGeometry => {
    const out = new THREE.BufferGeometry();
    for (const name of Object.keys(geometry.attributes)) {
      const attr = geometry.getAttribute(name) as THREE.BufferAttribute;
      const itemSize = attr.itemSize;
      const arr = new Float32Array(tris.length * 3 * itemSize);
      let o = 0;
      for (const t of tris) {
        for (let k = 0; k < 3; k++) {
          const i = idx(t, k);
          for (let c = 0; c < itemSize; c++) arr[o++] = attr.getComponent(i, c);
        }
      }
      out.setAttribute(name, new THREE.BufferAttribute(arr, itemSize));
    }
    out.computeBoundingSphere();
    return out;
  };
  return {
    kept: build(keptTris),
    extracted: build(extractedTris),
    extractedTris: extractedTris.length,
  };
}

/** Car-local rest position of the spoiler rigid anchor (deck point). */
export const SPOILER_ANCHOR_REST = { x: 0, y: 0.95, z: -1.97 } as const;
/** Model rest pitch of the extracted blade; rig rotation is relative. */
export const SPOILER_REST_PITCH_DEG = 25;
/** How far the blade drops from deployed to flush (m). */
export const SPOILER_DROP_M = 0.21;

export interface ActiveSpoilerRig {
  /** Wing subgroup (blade + lip), child of the rigid anchor group. */
  wing: THREE.Group;
  setPose: (lift01: number, angleDeg: number) => void;
  getPose: () => { lift01: number; angleDeg: number };
}

/**
 * Build the animated rig inside the spoiler rigid-anchor group.
 * `wingMeshes` carry geometry already baked to car-local coordinates
 * and translated so the blade centre is the origin; `wingCenter` is
 * that centre in car-local rest coordinates. Telescopic stanchions
 * (fixed sleeve on the deck + piston following the blade underside)
 * are procedural carbon, replacing the baked chrome ones.
 */
export function buildActiveSpoilerRig(
  anchorGroup: THREE.Group,
  wingMeshes: THREE.Mesh[],
  wingCenter: { x: number; y: number; z: number },
  ownedGeometries: THREE.BufferGeometry[],
  ownedMaterials: THREE.Material[]
): ActiveSpoilerRig {
  const carbon = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#14171c'),
    metalness: 0.35,
    roughness: 0.42,
    envMapIntensity: 0.9,
  });
  const pistonMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color('#9aa3ae'),
    metalness: 0.9,
    roughness: 0.28,
    envMapIntensity: 1.1,
  });
  ownedMaterials.push(carbon, pistonMat);

  const wing = new THREE.Group();
  wing.name = 'HyperGT_ActiveSpoiler_Wing';
  for (const m of wingMeshes) {
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    wing.add(m);
  }
  anchorGroup.add(wing);

  // Deck recess plate the blade sits in when retracted + base plates.
  const recessGeo = new THREE.BoxGeometry(0.95, 0.016, 0.28);
  ownedGeometries.push(recessGeo);
  const recess = new THREE.Mesh(recessGeo, carbon);
  recess.name = 'HyperGT_Spoiler_Recess';
  recess.position.set(0, -0.062, 0.06);
  recess.rotation.x = -0.06;
  recess.receiveShadow = true;
  recess.frustumCulled = false;
  anchorGroup.add(recess);

  const sleeveGeo = new THREE.BoxGeometry(0.04, 0.09, 0.07);
  const pistonGeo = new THREE.BoxGeometry(0.026, 1, 0.045);
  const plateGeo = new THREE.BoxGeometry(0.13, 0.016, 0.17);
  ownedGeometries.push(sleeveGeo, pistonGeo, plateGeo);
  const pistons: THREE.Mesh[] = [];
  for (const side of [1, -1]) {
    const plate = new THREE.Mesh(plateGeo, carbon);
    plate.position.set(side * 0.405, -0.055, 0.095);
    plate.castShadow = true;
    plate.receiveShadow = true;
    plate.frustumCulled = false;
    anchorGroup.add(plate);
    const sleeve = new THREE.Mesh(sleeveGeo, carbon);
    sleeve.position.set(side * 0.405, -0.045, 0.095);
    sleeve.castShadow = true;
    sleeve.frustumCulled = false;
    anchorGroup.add(sleeve);
    const piston = new THREE.Mesh(pistonGeo, pistonMat);
    piston.position.set(side * 0.405, 0.05, 0.095);
    piston.castShadow = true;
    piston.frustumCulled = false;
    anchorGroup.add(piston);
    pistons.push(piston);
  }

  const baseY = wingCenter.y - SPOILER_ANCHOR_REST.y;
  const baseZ = wingCenter.z - SPOILER_ANCHOR_REST.z;
  let curLift = 0;
  let curAngle: number = SPOILER.angleRetractedDeg;

  const setPose = (lift01: number, angleDeg: number) => {
    curLift = clamp01(lift01);
    curAngle = angleDeg;
    const drop = (1 - curLift) * SPOILER_DROP_M;
    wing.position.set(0, baseY - drop, baseZ + (1 - curLift) * 0.05);
    // Nose +Z: positive rotation.x raises the rear edge (airbrake).
    wing.rotation.x = THREE.MathUtils.degToRad(angleDeg - SPOILER_REST_PITCH_DEG);
    // Pistons telescope from the sleeve mouth to the blade underside.
    const topY = wing.position.y - 0.045;
    const bottomY = -0.01;
    const len = Math.max(0.012, topY - bottomY);
    for (const p of pistons) {
      p.scale.y = len;
      p.position.y = bottomY + len * 0.5;
      p.visible = len > 0.02;
    }
  };
  setPose(0, SPOILER.angleRetractedDeg);

  return {
    wing,
    setPose,
    getPose: () => ({ lift01: curLift, angleDeg: curAngle }),
  };
}

/**
 * Crash dummy simulation (Hugo, 2027-01-01).
 *
 * Pure, renderer-free articulated dummy:
 *  - seated: hands pinned at 9h-3h on the steering rim, two-bone IK
 *    elbows, feet on the pedals, body sway from car acceleration;
 *  - crash: verlet ragdoll (pelvis/chest/head/arms/legs, distance
 *    constraints, joint limits via secondary constraints) with cabin
 *    collisions (dashboard, windshield plane, seat back, doors, floor,
 *    roof) and a seatbelt tether when belted;
 *  - ejection: ONLY unbelted, frontal, hard crash. Calibrated
 *    threshold: frontal delta-v >= 10.5 m/s (37.8 km/h) accumulated
 *    over a 0.35 s window AND pre-impact forward speed >= 13 m/s
 *    (46.8 km/h). An offset-64 barrier hit (delta-v ~12-15 m/s)
 *    ejects; a 30 km/h hit (delta-v ~7 m/s) does not; belted never
 *    ejects. The dummy leaves through the windshield plane with the
 *    pre-impact car velocity, then ragdolls on the ground.
 */

export interface Vec3 { x: number; y: number; z: number }
const v3 = (x = 0, y = 0, z = 0): Vec3 => ({ x, y, z });
const add = (a: Vec3, b: Vec3): Vec3 => v3(a.x + b.x, a.y + b.y, a.z + b.z);
const sub = (a: Vec3, b: Vec3): Vec3 => v3(a.x - b.x, a.y - b.y, a.z - b.z);
const scale = (a: Vec3, s: number): Vec3 => v3(a.x * s, a.y * s, a.z * s);
const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Vec3, b: Vec3): Vec3 =>
  v3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
const len = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
const norm = (a: Vec3): Vec3 => { const l = len(a) || 1; return scale(a, 1 / l); };
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export const DUMMY_JOINTS = [
  'pelvis', 'chest', 'neck', 'head',
  'shoulderL', 'elbowL', 'handL', 'shoulderR', 'elbowR', 'handR',
  'hipL', 'kneeL', 'footL', 'hipR', 'kneeR', 'footR',
] as const;
export type DummyJoint = (typeof DUMMY_JOINTS)[number];

/** Source-space joints (x backward, y up, z lateral), seated pose. */
export const DUMMY_SOURCE_JOINTS: Record<DummyJoint, Vec3> = {
  pelvis: v3(0.44, 0.38, 0), chest: v3(0.45, 0.66, 0), neck: v3(0.44, 0.79, 0),
  head: v3(0.435, 0.93, 0),
  shoulderL: v3(0.46, 0.73, 0.185), elbowL: v3(0.415, 0.515, 0.20), handL: v3(0.235, 0.365, 0.20),
  shoulderR: v3(0.46, 0.73, -0.185), elbowR: v3(0.415, 0.515, -0.20), handR: v3(0.235, 0.365, -0.20),
  hipL: v3(0.42, 0.365, 0.10), kneeL: v3(0.03, 0.365, 0.115), footL: v3(-0.055, 0.085, 0.115),
  hipR: v3(0.42, 0.365, -0.10), kneeR: v3(0.03, 0.365, -0.115), footR: v3(-0.055, 0.085, -0.115),
};
export const DUMMY_SCALE = 1.0;

/** Car-local rest position (x lateral driver+, y up from ground, z fwd),
 *  pelvis at origin of the seat anchor frame. */
export function dummyRestLocal(j: DummyJoint): Vec3 {
  const s = DUMMY_SOURCE_JOINTS[j];
  return v3(s.z * DUMMY_SCALE, (s.y - 0.38) * DUMMY_SCALE, -(s.x - 0.44) * DUMMY_SCALE);
}

export interface DummyAnchors {
  /** Seat pelvis anchor, car-local metres. */
  seat: Vec3;
  /** Steering wheel centre, car-local metres. */
  steer: Vec3;
  steerRadius: number;
  /** Dashboard face z (car-local); windshield base. */
  dashZ: number;
  /** Roof inner height (car-local y). */
  roofY: number;
  /** Door inner x on driver side / centre tunnel x. */
  doorX: number;
  tunnelX: number;
}

export interface CarPose {
  origin: Vec3; right: Vec3; up: Vec3; fwd: Vec3;
}

export const EJECT_DELTA_V_MS = 10.5;
export const EJECT_MIN_PRE_SPEED_MS = 13;
export const RAGDOLL_DELTA_V_MS = 3.4;

const BONES: Array<[DummyJoint, DummyJoint, number]> = [
  ['pelvis', 'chest', 1], ['chest', 'neck', 1], ['neck', 'head', 1],
  ['chest', 'shoulderL', 1], ['chest', 'shoulderR', 1],
  ['shoulderL', 'elbowL', 1], ['elbowL', 'handL', 1],
  ['shoulderR', 'elbowR', 1], ['elbowR', 'handR', 1],
  ['pelvis', 'hipL', 1], ['pelvis', 'hipR', 1],
  ['hipL', 'kneeL', 1], ['kneeL', 'footL', 1],
  ['hipR', 'kneeR', 1], ['kneeR', 'footR', 1],
  // secondary limits (spine / shoulder girdle / hips stay humanoid)
  ['pelvis', 'neck', 0.85], ['pelvis', 'head', 0.7],
  ['shoulderL', 'shoulderR', 0.9], ['hipL', 'hipR', 0.95],
  ['chest', 'hipL', 0.8], ['chest', 'hipR', 0.8],
  ['neck', 'shoulderL', 0.8], ['neck', 'shoulderR', 0.8],
];
const JOINT_RADIUS: Record<DummyJoint, number> = {
  pelvis: 0.17, chest: 0.19, neck: 0.09, head: 0.13,
  shoulderL: 0.09, elbowL: 0.07, handL: 0.06, shoulderR: 0.09, elbowR: 0.07, handR: 0.06,
  hipL: 0.11, kneeL: 0.09, footL: 0.07, hipR: 0.11, kneeR: 0.09, footR: 0.07,
};

/** Two-bone IK elbow: shoulder S, hand H, lengths L1/L2, pole direction. */
export function solveElbow(S: Vec3, H: Vec3, L1: number, L2: number, pole: Vec3): Vec3 {
  const d = clamp(len(sub(H, S)), 0.05, (L1 + L2) * 0.999);
  const dir = norm(sub(H, S));
  const a = (L1 * L1 - L2 * L2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, L1 * L1 - a * a));
  let perp = sub(pole, scale(dir, dot(pole, dir)));
  if (len(perp) < 1e-5) perp = v3(0, -1, 0);
  perp = norm(perp);
  return add(add(S, scale(dir, a)), scale(perp, h));
}

export type DummyMode = 'seated' | 'ragdoll' | 'ejected' | 'settled';

export class CrashDummySim {
  mode: DummyMode = 'seated';
  beltOn = false;
  joints: Record<DummyJoint, Vec3>;
  private prev: Record<DummyJoint, Vec3>;
  private restLen = new Map<string, number>();
  private velHistory: Array<{ t: number; vel: Vec3; fwd: Vec3 }> = [];
  private time = 0;
  private prevCarVel: Vec3 | null = null;
  private sway = v3();
  /** Events consumed by the controller each frame. */
  ejectedNow = false;
  windshieldBreakNow = false;
  /** Last measured total delta-v (m/s, frontal + lateral), HUD/tests. */
  lastDeltaV = 0;
  private settleTime = 0;
  private ragdollStartTime = -1;
  /** 0..1 ground-slump factor (Hugo, 2027-01-01: the ejected dummy
   *  must end sprawled on the ground, not balanced upright on the
   *  barrier). Ramps up once the body is slow and near the ground:
   *  spine limits relax, upper-body gravity grows, a topple push
   *  tips the torso over, ground friction bites. */
  private slump = 0;
  private ejectDir: Vec3 = v3(0, 0, 1);

  constructor() {
    this.joints = {} as Record<DummyJoint, Vec3>;
    this.prev = {} as Record<DummyJoint, Vec3>;
    for (const j of DUMMY_JOINTS) { this.joints[j] = v3(); this.prev[j] = v3(); }
    for (const [a, b] of BONES) {
      this.restLen.set(`${a}|${b}`, len(sub(dummyRestLocal(a), dummyRestLocal(b))));
    }
  }

  reset(): void {
    this.mode = 'seated';
    this.velHistory = [];
    this.prevCarVel = null;
    this.sway = v3();
    this.lastDeltaV = 0;
    this.settleTime = 0;
    this.slump = 0;
    this.ejectedNow = false;
    this.windshieldBreakNow = false;
  }

  setBelt(on: boolean): void { this.beltOn = on; }

  /** Rim grip points (car-local) at 9h/3h for a steering angle. */
  handTargets(anchors: DummyAnchors, steerRad: number): { handL: Vec3; handR: Vec3 } {
    const theta = -steerRad * 4.5; // matches steeringWheel.rotation.z
    const r = anchors.steerRadius;
    const tilt = 0.36; // wheel plane rake: top of rim toward driver
    const pt = (angle: number): Vec3 => {
      const lx = Math.cos(angle) * r;
      const ly = Math.sin(angle) * r;
      return v3(
        anchors.steer.x + lx,
        anchors.steer.y + ly * Math.cos(tilt),
        anchors.steer.z - ly * Math.sin(tilt)
      );
    };
    // Facing +z, driver's left is +x: 9h grip is the +x rim point.
    return { handL: pt(theta), handR: pt(Math.PI + theta) };
  }

  /** Seated joint positions in car-local space. */
  seatedLocal(anchors: DummyAnchors, steerRad: number, throttle = 0, brake = 0): Record<DummyJoint, Vec3> {
    const out = {} as Record<DummyJoint, Vec3>;
    for (const j of DUMMY_JOINTS) out[j] = add(anchors.seat, dummyRestLocal(j));
    // body sway (lean) grows toward the head
    for (const j of ['chest', 'neck', 'head', 'shoulderL', 'shoulderR'] as DummyJoint[]) {
      const k = j === 'head' ? 1 : j === 'neck' ? 0.8 : 0.55;
      out[j] = add(out[j], scale(this.sway, k));
    }
    // Torso twists into the turn so the crossing arm can reach the
    // rim at full lock (real drivers rotate shoulders ~25 deg).
    const twist = -steerRad * 0.85;
    const cosT = Math.cos(twist);
    const sinT = Math.sin(twist);
    for (const j of ['chest', 'neck', 'head', 'shoulderL', 'shoulderR'] as DummyJoint[]) {
      const rel = sub(out[j], anchors.seat);
      out[j] = add(anchors.seat, v3(
        rel.x * cosT + rel.z * sinT,
        rel.y,
        -rel.x * sinT + rel.z * cosT
      ));
    }
    // Lean into the wheel at large lock so arms reach without stretch.
    const lean = Math.min(0.075, Math.abs(steerRad) * 0.14);
    for (const j of ['chest', 'neck', 'head', 'shoulderL', 'shoulderR'] as DummyJoint[]) {
      out[j] = add(out[j], v3(0, -lean * 0.25, lean));
    }
    const hands = this.handTargets(anchors, steerRad);
    out.handL = hands.handL;
    out.handR = hands.handR;
    // 8% IK stretch allowance; the mesh scales along the bone to match.
    const upper = len(sub(dummyRestLocal('shoulderL'), dummyRestLocal('elbowL'))) * 1.12;
    const fore = len(sub(dummyRestLocal('elbowL'), dummyRestLocal('handL'))) * 1.12;
    out.elbowL = solveElbow(out.shoulderL, out.handL, upper, fore, v3(0.55, -1, -0.35));
    out.elbowR = solveElbow(out.shoulderR, out.handR, upper, fore, v3(-0.55, -1, -0.35));
    // feet: left on dead pedal, right works throttle/brake
    out.footR = add(out.footR, v3(0, 0.015 + brake * 0.03, 0.05 + throttle * 0.035 - brake * 0.02));
    out.kneeR = add(out.kneeR, v3(0, brake * 0.02, throttle * 0.012));
    return out;
  }

  private toWorld(pose: CarPose, local: Vec3): Vec3 {
    return add(pose.origin, add(add(scale(pose.right, local.x), scale(pose.up, local.y)), scale(pose.fwd, local.z)));
  }
  private toLocal(pose: CarPose, world: Vec3): Vec3 {
    const d = sub(world, pose.origin);
    return v3(dot(d, pose.right), dot(d, pose.up), dot(d, pose.fwd));
  }

  update(
    dt: number,
    pose: CarPose,
    carVel: Vec3,
    steerRad: number,
    anchors: DummyAnchors,
    groundYAt: (x: number, z: number) => number,
    throttle = 0,
    brake = 0
  ): void {
    dt = clamp(dt, 0.0005, 0.05);
    this.time += dt;
    this.ejectedNow = false;
    this.windshieldBreakNow = false;

    // --- delta-v bookkeeping (rolling 0.35 s window) ---
    this.velHistory.push({ t: this.time, vel: { ...carVel }, fwd: { ...pose.fwd } });
    while (this.velHistory.length > 2 && this.time - this.velHistory[0].t > 0.4) this.velHistory.shift();
    // Delta-v for ragdoll is the TOTAL horizontal velocity change:
    // a low side impact (Hugo 2027-01-01) shoves the car sideways
    // with almost no frontal component, and the dummy must still
    // ragdoll laterally. Ejection stays frontal-only (deltaVFwd +
    // pre-impact forward speed gates below).
    let deltaV = 0;
    let deltaVFwd = 0;
    let preVel = carVel;
    let preFwdSpeed = dot(carVel, pose.fwd);
    for (const h of this.velHistory) {
      if (this.time - h.t < 0.05 || this.time - h.t > 0.38) continue;
      const dvFwd = dot(sub(h.vel, carVel), h.fwd);
      const latAxis = v3(h.fwd.z, 0, -h.fwd.x);
      const dvLat = dot(sub(carVel, h.vel), latAxis);
      const dvTotal = Math.hypot(Math.max(0, dvFwd), dvLat);
      if (dvTotal > deltaV) deltaV = dvTotal;
      if (dvFwd > deltaVFwd) {
        deltaVFwd = dvFwd;
        preVel = h.vel;
        preFwdSpeed = dot(h.vel, h.fwd);
      }
    }
    this.lastDeltaV = Math.max(this.lastDeltaV * 0.92, deltaV);

    if (this.mode === 'seated') {
      // sway from car acceleration (low-passed, capped)
      if (this.prevCarVel) {
        const acc = scale(sub(carVel, this.prevCarVel), 1 / dt);
        const localAcc = v3(dot(acc, pose.right), 0, dot(acc, pose.fwd));
        const target = v3(clamp(-localAcc.x * 0.006, -0.09, 0.09), 0, clamp(-localAcc.z * 0.008, -0.11, 0.07));
        this.sway = add(this.sway, scale(sub(target, this.sway), Math.min(1, dt * 7)));
      }
      const local = this.seatedLocal(anchors, steerRad, throttle, brake);
      for (const j of DUMMY_JOINTS) {
        const w = this.toWorld(pose, local[j]);
        // verlet velocity = car velocity (so a crash keeps momentum)
        this.prev[j] = sub(w, scale(carVel, dt));
        this.joints[j] = w;
      }
      if (deltaV >= RAGDOLL_DELTA_V_MS) {
        if (!this.beltOn && deltaVFwd >= EJECT_DELTA_V_MS && preFwdSpeed >= EJECT_MIN_PRE_SPEED_MS) {
          this.mode = 'ejected';
          this.ejectedNow = true;
          this.windshieldBreakNow = true;
          // leave with pre-impact velocity + a small upward arc, already
          // nudged toward the windshield so the path exits the opening
          const exitVel = add(preVel, add(scale(pose.up, 1.1), scale(pose.fwd, 0.6)));
          this.ejectDir = norm(v3(pose.fwd.x, 0, pose.fwd.z));
          for (const j of DUMMY_JOINTS) {
            this.joints[j] = add(this.joints[j], scale(pose.fwd, 0.12));
            this.prev[j] = sub(this.joints[j], scale(exitVel, dt));
          }
        } else {
          this.mode = 'ragdoll';
          this.ragdollStartTime = this.time;
          // hands release the wheel: keep current momentum, no pinning
          for (const j of DUMMY_JOINTS) {
            this.prev[j] = sub(this.joints[j], scale(carVel, dt));
          }
        }
      }
    } else if (this.mode === 'ragdoll' || this.mode === 'ejected' || this.mode === 'settled') {
      // Delta-v keeps accumulating for ~0.15 s after the ragdoll
      // triggers; an unbelted hard frontal hit upgrades to ejection
      // through the windshield while the dummy is still in the cabin.
      if (
        this.mode === 'ragdoll' && !this.beltOn &&
        this.time - this.ragdollStartTime < 0.32 &&
        deltaVFwd >= EJECT_DELTA_V_MS && preFwdSpeed >= EJECT_MIN_PRE_SPEED_MS
      ) {
        this.mode = 'ejected';
        this.ejectedNow = true;
        this.windshieldBreakNow = true;
        const exitVel = add(preVel, add(scale(pose.up, 1.1), scale(pose.fwd, 0.6)));
        this.ejectDir = norm(v3(pose.fwd.x, 0, pose.fwd.z));
        for (const j of DUMMY_JOINTS) {
          this.prev[j] = sub(this.joints[j], scale(exitVel, dt));
        }
      }
      this.stepRagdoll(dt, pose, anchors, groundYAt);
    }
    this.prevCarVel = { ...carVel };
  }

  private stepRagdoll(
    dt: number,
    pose: CarPose,
    anchors: DummyAnchors,
    groundYAt: (x: number, z: number) => number
  ): void {
    const ejected = this.mode === 'ejected' || this.mode === 'settled';
    if (ejected) {
      // Slump ramp: slow + near the ground => the body gives up and
      // sprawls. Airborne or still sliding fast => no interference
      // with the flight/tumble.
      let speed = 0;
      for (const j of DUMMY_JOINTS) speed = Math.max(speed, len(sub(this.joints[j], this.prev[j])) / dt);
      const pelvisH = this.joints.pelvis.y - groundYAt(this.joints.pelvis.x, this.joints.pelvis.z);
      if (speed < 3.0 && pelvisH < 1.05) {
        this.slump = Math.min(1, this.slump + dt * 1.5);
      } else if (pelvisH > 1.4) {
        this.slump = Math.max(0, this.slump - dt * 2);
      }
    }
    const slump = ejected ? this.slump : 0;
    // Topple direction: wherever the torso already leans, else the
    // ejection direction (falls forward over the barrier, not back).
    const lean = sub(this.joints.chest, this.joints.pelvis);
    const leanH = Math.hypot(lean.x, lean.z);
    const topple = leanH > 0.06 ? v3(lean.x / leanH, 0, lean.z / leanH) : this.ejectDir;
    const torsoUpright = lean.y > 0.16;
    const UPPER: DummyJoint[] = ['chest', 'neck', 'head', 'shoulderL', 'shoulderR'];
    const substeps = 3;
    const h = dt / substeps;
    for (let s = 0; s < substeps; s++) {
      for (const j of DUMMY_JOINTS) {
        const p = this.joints[j];
        const damp = 0.995 - 0.085 * slump;
        const vel = scale(sub(p, this.prev[j]), damp);
        this.prev[j] = { ...p };
        const gScale = UPPER.includes(j) ? 1 + 0.9 * slump : 1;
        let next = add(add(p, vel), v3(0, -9.81 * gScale * h * h, 0));
        if (slump > 0 && torsoUpright && UPPER.includes(j)) {
          next = add(next, scale(topple, 3.4 * slump * h * h));
        }
        this.joints[j] = next;
      }
      for (let iter = 0; iter < 5; iter++) {
        for (const [a, b, stiff] of BONES) {
          const pa = this.joints[a]; const pb = this.joints[b];
          const rest = this.restLen.get(`${a}|${b}`) ?? 0.2;
          const d = sub(pb, pa); const dist = len(d) || 1e-6;
          // Primary bones keep their length; secondary spine/limit
          // constraints (stiff < 1) relax as the body slumps so the
          // torso can fold flat instead of propping itself up.
          const effStiff = stiff < 1 ? stiff * (1 - 0.78 * slump) : stiff;
          const corr = scale(d, ((dist - rest) / dist) * 0.5 * effStiff);
          this.joints[a] = add(pa, corr);
          this.joints[b] = sub(pb, corr);
        }
        if (this.mode === 'ragdoll') this.collideCabin(pose, anchors);
        else this.collideGround(groundYAt);
      }
    }
    if (this.mode === 'ejected') {
      let speed = 0;
      for (const j of DUMMY_JOINTS) speed = Math.max(speed, len(sub(this.joints[j], this.prev[j])) / dt);
      const hOf = (j: DummyJoint) => this.joints[j].y - groundYAt(this.joints[j].x, this.joints[j].z);
      // Settled only when pelvis, chest AND head are down (sprawled),
      // never while balanced upright on a barrier or a limb.
      if (speed < 0.55 && hOf('pelvis') < 0.45 && hOf('chest') < 0.52 && hOf('head') < 0.58) {
        this.settleTime += dt;
        if (this.settleTime > 0.5) this.mode = 'settled';
      } else this.settleTime = 0;
    }
  }

  private collideCabin(pose: CarPose, anchors: DummyAnchors): void {
    for (const j of DUMMY_JOINTS) {
      const r = JOINT_RADIUS[j];
      const local = this.toLocal(pose, this.joints[j]);
      const before = { ...local };
      // floor / roof
      local.y = clamp(local.y, 0.10 + r * 0.6, anchors.roofY - r * 0.7);
      // doors / tunnel
      local.x = clamp(local.x, anchors.tunnelX + r * 0.5, anchors.doorX - r * 0.6);
      // seat back (torso/head cannot pass through the seat)
      if (j === 'pelvis' || j === 'chest' || j === 'neck' || j === 'head') {
        local.z = Math.max(local.z, anchors.seat.z - 0.30);
      }
      // dashboard + raked windshield plane
      const maxZ = anchors.dashZ + 0.34 - Math.max(0, local.y - 0.82) * 0.78 - r * 0.55;
      if (local.z > maxZ) local.z = maxZ;
      // steering wheel disc (hands/chest bounce off the rim plane)
      const sd = sub(local, anchors.steer);
      if (Math.hypot(sd.x, sd.y) < anchors.steerRadius + 0.03 && Math.abs(sd.z) < 0.05 + r * 0.4) {
        local.z = anchors.steer.z - Math.sign(sd.z || -1) * (0.05 + r * 0.4);
      }
      if (local.x !== before.x || local.y !== before.y || local.z !== before.z) {
        this.joints[j] = this.toWorld(pose, local);
        // kill the into-surface velocity (inelastic body contact)
        const vel = sub(this.joints[j], this.prev[j]);
        this.prev[j] = sub(this.joints[j], scale(vel, 0.35));
      }
    }
    if (this.beltOn) {
      // belt tether: pelvis + chest stay near the seat anchor
      const seatW = this.toWorld(pose, anchors.seat);
      const chestAnchor = this.toWorld(pose, add(anchors.seat, v3(0, 0.30, -0.02)));
      const tether = (j: DummyJoint, anchor: Vec3, maxDist: number) => {
        const d = sub(this.joints[j], anchor);
        const dist = len(d);
        if (dist > maxDist) this.joints[j] = add(anchor, scale(d, maxDist / dist));
      };
      tether('pelvis', seatW, 0.20);
      tether('chest', chestAnchor, 0.30);
      tether('head', chestAnchor, 0.62);
    }
  }

  private collideGround(groundYAt: (x: number, z: number) => number): void {
    for (const j of DUMMY_JOINTS) {
      const p = this.joints[j];
      const gy = groundYAt(p.x, p.z) + JOINT_RADIUS[j] * 0.82;
      if (p.y < gy) {
        const vel = sub(p, this.prev[j]);
        p.y = gy;
        // friction + damped bounce; a slumping body grips and stays
        const retain = 0.45 * (1 - 0.7 * this.slump);
        const bounce = 0.22 * (1 - this.slump);
        this.prev[j] = v3(p.x - vel.x * retain, p.y + Math.abs(vel.y) * bounce, p.z - vel.z * retain);
      }
    }
  }

  /** Joint world positions snapshot (replay / tests). */
  snapshot(): Float32Array {
    const out = new Float32Array(DUMMY_JOINTS.length * 3);
    DUMMY_JOINTS.forEach((j, i) => {
      out[i * 3] = this.joints[j].x;
      out[i * 3 + 1] = this.joints[j].y;
      out[i * 3 + 2] = this.joints[j].z;
    });
    return out;
  }
  restore(data: Float32Array): void {
    DUMMY_JOINTS.forEach((j, i) => {
      this.joints[j] = v3(data[i * 3], data[i * 3 + 1], data[i * 3 + 2]);
      this.prev[j] = { ...this.joints[j] };
    });
  }
}

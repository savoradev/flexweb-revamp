/**
 * Human-like Traffic AI Engine (IDM + imperfect human drivers) —
 * Forest Highway / Forest Mist edition (Hugo, 2027-01-01: "Remet le
 * traffic"; the generic-cars fleet was removed with the Lago/Highway/
 * Downhill maps on 2026-12-31 and is restored here on the Forest loop
 * only — no traffic on Grid).
 *
 * Hugo (2026-12-27): "le traffic ai est trop smart il doit être réaliste".
 * Drivers are seeded individuals, not perfect optimisers: reaction delay
 * with lagged perception, varied cruise speeds / following gaps, jerk-limited
 * (progressive) braking, small lateral wander inside the lane.
 *
 * The Forest road is a closed ~2,812 m spline loop with ONE lane per
 * direction (right-hand traffic: forward lane lateral -2.45 travelling
 * +s, oncoming lane lateral +2.45 travelling -s). Forest Highway spawns
 * the player in the forward lane; Forest Mist spawns the player in the
 * oncoming lane travelling -s (wet, so traffic cruises slower). There
 * is no overtaking into the oncoming lane: a blocked lane forms a
 * braking queue with brake lights, exactly like the old Lago loop.
 * Cars circulate forever; crashed cars recycle far ahead of the player
 * (out of sight) once left behind.
 *
 * Pure TypeScript (zero DOM/Three.js dependencies), verified by
 * deterministic Node unit tests (`trafficAI.test.ts`).
 *
 *  - Intelligent Driver Model (IDM) longitudinal controller with lagged
 *    perception: brake lights under deceleration, never rear-ends a
 *    stopped vehicle or the player, queues behind a parked player.
 *  - Curve-speed discipline: drivers slow into tight forest bends.
 *  - Real Collision Reaction: when struck by the player, enters a
 *    knocked/decelerating crashed state with hazard lights and a
 *    progressive 3D crush zone, becoming a blocked-lane obstacle the
 *    following traffic brakes for.
 */

import { CarModelId } from './carConfig';
import {
  FOREST_SPEC,
  FOREST_TRACK,
  forestRoadToWorld,
  queryForestRoad,
  testForestBarrierContact,
} from './forestLayout';

/** Forest Highway ('forest', dry, player +s) / Forest Mist
 *  ('forest-mist', wet, player -s on the other lane). Traffic itself
 *  always circulates both ways; only the player spawn side and the
 *  cruise-speed factor differ. */
export type TrafficMapMode = 'forest' | 'forest-mist';

export type LaneChangePhase = 'none' | 'signaling' | 'changing' | 'settling';

export interface TrafficVehicleSpec {
  modelId: CarModelId;
  length: number;
  width: number;
  wheelRadius: number;
}

export const TRAFFIC_VEHICLE_SPECS: readonly TrafficVehicleSpec[] = [
  { modelId: 'bmw-m4-gltf', length: 4.82, width: 1.92, wheelRadius: 0.355 },
  { modelId: 'bmw-m4-f82', length: 4.74, width: 1.89, wheelRadius: 0.35 },
  { modelId: 'bmw-x7-m60i', length: 5.18, width: 2.04, wheelRadius: 0.415 },
] as const;

export const TRAFFIC_OEM_PAINTS: readonly string[] = [
  '#e6e8ec', // Alpine White
  '#b4bac2', // Skyscraper Silver
  '#5c646e', // Mineral Grey
  '#1c2026', // Sapphire Black
  '#23354d', // Tanzanite Blue
  '#6e2228', // Aventurine Red
  '#c7beae', // Champagne Quartz
  '#1f3a2e', // British Racing Green
  '#8c7a64', // Manhattan Bronze
] as const;

export interface TrafficAgent {
  id: number;
  modelId: CarModelId;
  paintHex: string;
  length: number;
  width: number;
  wheelRadius: number;
  /** World position (m) */
  x: number;
  y: number;
  z: number;
  /** Curved-road spline state on the Forest loop */
  splineS: number;
  splineLateral: number;
  /** Heading yaw (rad, 0 = +Z, PI = -Z) */
  yaw: number;
  /** World velocity (m/s) */
  vx: number;
  vz: number;
  /** Longitudinal speed along travel direction (m/s, >= 0) */
  speed: number;
  /** Current acceleration (m/s²) */
  accel: number;
  /** Travel direction along the loop spline: +1 (+s) or -1 (-s) */
  dir: 1 | -1;
  /** Corridor index (0 = forward +s lane, 1 = oncoming -s lane) */
  corridorIndex: number;
  /** Current lane index within corridor direction */
  laneIndex: number;
  /** Target lane index while signaling/changing */
  targetLaneIndex: number;
  /** Preferred cruise speed (m/s) */
  desiredSpeed: number;
  /** Driver personality factors for natural non-robotic variation */
  timeHeadway: number;
  comfortDecel: number;
  maxAccel: number;
  aggressiveness: number;
  /** Human driver profile (seeded per driver, rerolled on recycle) */
  reactionTime: number; // s of perception lag before reacting
  standstillGap: number; // m bumper gap kept when stopped
  lateralOffset: number; // m preferred offset inside the lane (+ = driver left)
  wanderAmp: number; // m slow lateral wander amplitude
  wanderPhase: number;
  wanderFreq: number; // rad/s
  signalLeadTime: number; // s of indicator before steering (1.1-2.0)
  gapAcceptance: number; // <1 accepts tighter gaps, >1 cautious
  perceptionBias: number; // perceived leader speed factor (imperfect anticipation)
  jerkLimit: number; // m/s^3 comfort limit on accel changes
  cruiseWanderPhase: number;
  ageSec: number;
  decisionTimer: number; // glance interval before next lane-change decision
  settleTimer: number;
  perceivedFrontExists: boolean;
  perceivedFrontDist: number;
  perceivedFrontSpeed: number;
  /** Lane-change state machine */
  laneChangePhase: LaneChangePhase;
  signalTimer: number;
  signalDuration: number;
  laneChangeElapsed: number;
  laneChangeDuration: number;
  laneChangeStartX: number;
  laneChangeTargetX: number;
  laneChangeCooldown: number;
  /** Lights & visual kinematics */
  braking: boolean;
  brakeIntensity: number;
  signalLeft: boolean;
  signalRight: boolean;
  hazardsOn: boolean;
  pitchRad: number;
  rollRad: number;
  wheelSpinRad: number;
  steerAngleRad: number;
  /** Collision / disabled state */
  crashed: boolean;
  crashTimer: number;
  spinRate: number;
  /** Progressive 3D crash deformation zones in car-local space (+X left, +Y up, +Z front) */
  impacts: TrafficImpactZone[];
  damageLevel: number;
  brokenHeadlightL: boolean;
  brokenHeadlightR: boolean;
  brokenTaillightL: boolean;
  brokenTaillightR: boolean;
  crashTiltPitch: number;
  crashTiltRoll: number;
}

export interface TrafficImpactZone {
  localX: number;
  localY: number;
  localZ: number;
  dirX: number;
  dirZ: number;
  severity: number;
  /** Progressive crush ramp 0..1 (~0.16s) so deformation folds smoothly instead of snapping in 1 frame */
  progress: number;
}

export interface ExternalObstacle {
  x: number;
  z: number;
  vx: number;
  vz: number;
  length: number;
  width: number;
  /** Optional unique ID to exclude self */
  id?: number;
}

export interface TrafficCollisionResult {
  agent: TrafficAgent;
  normalX: number;
  normalZ: number;
  relSpeedMs: number;
  contactX: number;
  contactZ: number;
}

interface LaneCorridor {
  /** Lane center X values ordered from leftmost (+X) to rightmost (-X) in travel direction */
  laneXs: readonly number[];
  /** Nominal cruise speeds per lane (m/s) */
  laneSpeeds: readonly number[];
  dir: 1 | -1;
}

const FOREST_CORRIDORS: readonly LaneCorridor[] = [
  // Right-hand forward lane (+s around the Forest loop), ~68 km/h cruise
  { laneXs: [FOREST_SPEC.forwardLaneLateral], laneSpeeds: [18.9], dir: 1 },
  // Oncoming lane (-s), ~72 km/h cruise
  { laneXs: [FOREST_SPEC.oncomingLaneLateral], laneSpeeds: [20.0], dir: -1 },
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}


export interface DriverProfile {
  timeHeadway: number;
  comfortDecel: number;
  maxAccel: number;
  aggressiveness: number;
  reactionTime: number;
  standstillGap: number;
  lateralOffset: number;
  wanderAmp: number;
  wanderPhase: number;
  wanderFreq: number;
  signalLeadTime: number;
  gapAcceptance: number;
  perceptionBias: number;
  jerkLimit: number;
  cruiseWanderPhase: number;
  desiredSpeedFactor: number;
}

/** One seeded human driver: cautious-to-assertive spread, never optimal. */
export function makeDriverProfile(rand: () => number): DriverProfile {
  const aggressiveness = 0.15 + rand() * 0.75;
  return {
    aggressiveness,
    // 0.85 s tailgaters .. 2.3 s cautious followers
    timeHeadway: 2.3 - aggressiveness * 1.45 + (rand() - 0.5) * 0.25,
    comfortDecel: 1.8 + aggressiveness * 1.5 + rand() * 0.4,
    maxAccel: 1.6 + aggressiveness * 1.6 + rand() * 0.5,
    reactionTime: 0.95 - aggressiveness * 0.45 + rand() * 0.25, // ~0.35-1.0 s
    standstillGap: 5.4 - aggressiveness * 3.2 + rand() * 0.8,
    lateralOffset: (rand() - 0.5) * 0.55,
    wanderAmp: 0.04 + rand() * 0.14,
    wanderPhase: rand() * Math.PI * 2,
    wanderFreq: 0.25 + rand() * 0.45,
    signalLeadTime: 2.0 - aggressiveness * 0.75 + rand() * 0.25, // ~1.1-2.1 s
    gapAcceptance: 1.35 - aggressiveness * 0.55 + (rand() - 0.5) * 0.12,
    perceptionBias: 0.92 + rand() * 0.13,
    jerkLimit: 2.1 + aggressiveness * 2.4 + rand() * 0.6,
    cruiseWanderPhase: rand() * Math.PI * 2,
    desiredSpeedFactor: 0.84 + rand() * 0.27, // some dawdle, some hurry
  };
}

function driverFields(d: DriverProfile) {
  return {
    timeHeadway: d.timeHeadway,
    comfortDecel: d.comfortDecel,
    maxAccel: d.maxAccel,
    aggressiveness: d.aggressiveness,
    reactionTime: d.reactionTime,
    standstillGap: d.standstillGap,
    lateralOffset: d.lateralOffset,
    wanderAmp: d.wanderAmp,
    wanderPhase: d.wanderPhase,
    wanderFreq: d.wanderFreq,
    signalLeadTime: d.signalLeadTime,
    gapAcceptance: d.gapAcceptance,
    perceptionBias: d.perceptionBias,
    jerkLimit: d.jerkLimit,
    cruiseWanderPhase: d.cruiseWanderPhase,
    ageSec: 0,
    decisionTimer: 0,
    settleTimer: 0,
    perceivedFrontExists: false,
    perceivedFrontDist: Infinity,
    perceivedFrontSpeed: 0,
  };
}


export class SmartTrafficManager {
  public readonly mode: TrafficMapMode;
  public readonly agents: TrafficAgent[] = [];
  public enabled = true;

  private readonly corridors: readonly LaneCorridor[];
  private rand: () => number;
  private nextId = 1;
  private spawnCounter = 0;

  private readonly initialCount: number;
  private readonly initialSeed: number;

  constructor(mode: TrafficMapMode, initialCount?: number, seed = 20261221) {
    this.mode = mode;
    this.corridors = FOREST_CORRIDORS;
    this.initialSeed = seed;
    this.rand = mulberry32(seed);
    this.initialCount = initialCount ?? 14;
    this.populateInitial(this.initialCount);
  }

  public reset(_anchorZ = 0): void {
    this.rand = mulberry32(this.initialSeed);
    this.spawnCounter = 0;
    this.populateInitial(this.initialCount);
  }

  public getCorridor(index: number): LaneCorridor {
    return this.corridors[index];
  }

  private pickVehicleSpec(): TrafficVehicleSpec {
    // Spec cycle only sets length/width/wheel radius; the renderer
    // maps every agent onto Hugo's two generic cars (never player cars).
    const idx = this.spawnCounter % TRAFFIC_VEHICLE_SPECS.length;
    this.spawnCounter++;
    return TRAFFIC_VEHICLE_SPECS[idx];
  }

  private pickPaintHex(): string {
    return TRAFFIC_OEM_PAINTS[Math.floor(this.rand() * TRAFFIC_OEM_PAINTS.length)];
  }

  private populateInitial(count: number): void {
    this.agents.length = 0;
    const L = FOREST_TRACK.totalLength;
    const baseS = FOREST_SPEC.spawn.s;
    // Player travel direction on this variant: Highway +s in the
    // forward lane, Mist -s in the oncoming lane (same spawn point).
    const playerDir = this.mode === 'forest-mist' ? -1 : 1;
    const speedFactor = this.mode === 'forest-mist' ? 0.85 : 1;
    // Corridor of the player's own direction / the oncoming one.
    const sameDirCorridor = playerDir === 1 ? 0 : 1;
    const oncomingCorridor = playerDir === 1 ? 1 : 0;
    for (let i = 0; i < count; i++) {
      // Balanced both directions around the loop; even slots are the
      // oncoming-to-player corridor so slot 0 stages the approaching
      // car and slot 1 the same-direction car on BOTH variants.
      const corridorIndex = i % 2 === 0 ? oncomingCorridor : sameDirCorridor;
      const corridor = this.corridors[corridorIndex];
      const lat = corridor.laneXs[0];

      // Stage the first two cars in view of the spawn (one oncoming,
      // one same-direction ahead), spread the rest around the loop so
      // same-direction spacing stays ~400 m at the default fleet size.
      let sPos: number;
      let customPaint: string | null = null;
      if (i === 0) {
        // Oncoming car approaching the player, 56 m ahead of spawn.
        sPos = baseS + playerDir * 56;
        customPaint = '#1f5a3e'; // British Racing Green oncoming coupe
      } else if (i === 1) {
        sPos = baseS + playerDir * 108;
      } else {
        const frac = (i - 1) / Math.max(1, count - 1);
        sPos = baseS + playerDir * (190 + frac * (L - 300));
      }
      sPos = ((sPos % L) + L) % L;

      const spec = this.pickVehicleSpec();
      const driver = makeDriverProfile(this.rand);
      const desiredSpeed = corridor.laneSpeeds[0] * speedFactor * driver.desiredSpeedFactor;
      const pose = forestRoadToWorld(sPos, lat);
      const yaw = corridor.dir === 1 ? pose.yaw : pose.yaw + Math.PI;
      const vx = Math.sin(yaw) * desiredSpeed;
      const vz = Math.cos(yaw) * desiredSpeed;

      this.agents.push({
        id: this.nextId++,
        modelId: spec.modelId,
        paintHex: customPaint ?? this.pickPaintHex(),
        length: spec.length,
        width: spec.width,
        wheelRadius: spec.wheelRadius,
        x: pose.x,
        y: pose.y,
        z: pose.z,
        splineS: sPos,
        splineLateral: lat,
        yaw,
        vx,
        vz,
        speed: desiredSpeed,
        accel: 0,
        dir: corridor.dir,
        corridorIndex,
        laneIndex: 0,
        targetLaneIndex: 0,
        desiredSpeed,
        ...driverFields(driver),
        laneChangePhase: 'none',
        signalTimer: 0,
        signalDuration: 0.6,
        laneChangeElapsed: 0,
        laneChangeDuration: 2.6,
        laneChangeStartX: lat,
        laneChangeTargetX: lat,
        laneChangeCooldown: 2.0,
        braking: false,
        brakeIntensity: 0,
        signalLeft: false,
        signalRight: false,
        hazardsOn: false,
        pitchRad: 0,
        rollRad: 0,
        wheelSpinRad: 0,
        steerAngleRad: 0,
        crashed: false,
        crashTimer: 0,
        spinRate: 0,
        impacts: [],
        damageLevel: 0,
        brokenHeadlightL: false,
        brokenHeadlightR: false,
        brokenTaillightL: false,
        brokenTaillightR: false,
        crashTiltPitch: 0,
        crashTiltRoll: 0,
      });
    }
  }

  /**
   * Programmatically add a custom traffic agent (also ideal for deterministic unit tests).
   */
  public spawnAgent(opts: {
    corridorIndex: number;
    /** Spline position s (m along the Forest loop). */
    s: number;
    speed?: number;
    desiredSpeed?: number;
    modelId?: CarModelId;
    crashed?: boolean;
    driver?: Partial<DriverProfile>;
  }): TrafficAgent {
    const corridor = this.corridors[opts.corridorIndex];
    const lat = corridor.laneXs[0];
    const L = FOREST_TRACK.totalLength;
    const sPos = ((opts.s % L) + L) % L;
    const spec =
      TRAFFIC_VEHICLE_SPECS.find((s) => s.modelId === opts.modelId) ?? this.pickVehicleSpec();
    const driver = { ...makeDriverProfile(this.rand), ...opts.driver };
    const desiredSpeed =
      opts.desiredSpeed ?? corridor.laneSpeeds[0] * driver.desiredSpeedFactor;
    const speed = opts.speed ?? desiredSpeed;
    const pose = forestRoadToWorld(sPos, lat);
    const yaw = corridor.dir === 1 ? pose.yaw : pose.yaw + Math.PI;
    const agent: TrafficAgent = {
      id: this.nextId++,
      modelId: spec.modelId,
      paintHex: this.pickPaintHex(),
      length: spec.length,
      width: spec.width,
      wheelRadius: spec.wheelRadius,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      splineS: sPos,
      splineLateral: lat,
      yaw,
      vx: Math.sin(yaw) * speed,
      vz: Math.cos(yaw) * speed,
      speed,
      accel: 0,
      dir: corridor.dir,
      corridorIndex: opts.corridorIndex,
      laneIndex: 0,
      targetLaneIndex: 0,
      desiredSpeed,
      ...driverFields(driver),
      laneChangePhase: 'none',
      signalTimer: 0,
      signalDuration: 0.6,
      laneChangeElapsed: 0,
      laneChangeDuration: 2.7,
      laneChangeStartX: lat,
      laneChangeTargetX: lat,
      laneChangeCooldown: 0,
      braking: false,
      brakeIntensity: 0,
      signalLeft: false,
      signalRight: false,
      hazardsOn: !!opts.crashed,
      pitchRad: 0,
      rollRad: 0,
      wheelSpinRad: 0,
      steerAngleRad: 0,
      crashed: !!opts.crashed,
      crashTimer: 0,
      spinRate: 0,
      impacts: [],
      damageLevel: 0,
      brokenHeadlightL: false,
      brokenHeadlightR: false,
      brokenTaillightL: false,
      brokenTaillightR: false,
      crashTiltPitch: 0,
      crashTiltRoll: 0,
    };
    this.agents.push(agent);
    return agent;
  }

  /**
   * Intelligent Driver Model (IDM) longitudinal acceleration (m/s²).
   */
  private computeIdmAccel(
    agent: TrafficAgent,
    frontExists: boolean,
    frontDist: number,
    frontSpeed: number,
    desiredSpeedOverride?: number
  ): number {
    const v = Math.max(0, agent.speed);
    const v0 = Math.max(2, desiredSpeedOverride ?? agent.desiredSpeed);
    const a = agent.maxAccel;
    const b = agent.comfortDecel;
    const s0 = agent.standstillGap; // driver-specific standstill bumper gap (m)
    const T = agent.timeHeadway;

    const freeTerm = 1 - Math.pow(v / v0, 4);
    if (!frontExists || frontDist > 125) {
      return a * freeTerm;
    }

    const dv = v - Math.max(0, frontSpeed);
    const sStar = s0 + Math.max(0, v * T + (v * dv) / (2 * Math.sqrt(a * b)));
    const safeGap = Math.max(0.45, frontDist);
    const interaction = (sStar / safeGap) * (sStar / safeGap);
    let acc = a * (freeTerm - interaction);

    // Extra firm emergency braking if gap gets critically tight behind a stopped/slow obstacle
    if (frontDist < 12 && dv > 1.5) {
      const neededDecel = (dv * dv) / Math.max(1.0, 2 * Math.max(0.6, frontDist - 1.2));
      acc = Math.min(acc, -neededDecel);
    }

    return clamp(acc, -9.2, a);
  }

  /**
   * Human perception: the leader is seen through a reaction-time lag and a
   * small speed misjudgement, so braking starts late and builds progressively
   * instead of the instant perfect anticipation Hugo called "trop smart".
   * A closing emergency (low TTC) shortens the lag — reflex, not planning.
   */
  private perceive(
    a: TrafficAgent,
    frontExists: boolean,
    frontDist: number,
    frontSpeed: number,
    dt: number
  ): { exists: boolean; dist: number; speed: number } {
    if (!frontExists) {
      a.perceivedFrontExists = false;
      a.perceivedFrontDist = Infinity;
      return { exists: false, dist: Infinity, speed: a.desiredSpeed };
    }
    const dv = Math.max(0, a.speed - frontSpeed);
    const ttc = dv > 0.5 ? frontDist / dv : Infinity;
    const tau = a.reactionTime * (ttc < 1.6 ? 0.3 : ttc < 3 ? 0.6 : 1);
    if (!a.perceivedFrontExists || !Number.isFinite(a.perceivedFrontDist)) {
      // First sighting: noticed, but distance/speed not yet judged well.
      a.perceivedFrontDist = frontDist * 1.12;
      a.perceivedFrontSpeed = frontSpeed * a.perceptionBias + dv * 0.25;
      a.perceivedFrontExists = true;
    }
    const alpha = 1 - Math.exp(-dt / Math.max(0.05, tau));
    a.perceivedFrontDist += (frontDist - a.perceivedFrontDist) * alpha;
    a.perceivedFrontSpeed +=
      (frontSpeed * a.perceptionBias - a.perceivedFrontSpeed) * alpha;
    return {
      exists: true,
      dist: Math.max(0.3, a.perceivedFrontDist),
      speed: Math.max(0, a.perceivedFrontSpeed),
    };
  }

  /** Progressive throttle/brake: accel cannot jump, except emergency reflex. */
  private applyJerkLimit(
    a: TrafficAgent,
    targetAccel: number,
    dt: number,
    frontExists: boolean,
    frontDist: number,
    frontSpeed: number,
    decelCap = Infinity,
    reflexAllowed = true
  ): number {
    // A driver escaping into a clear lane lifts off / brakes gently for the
    // blocked lane instead of standing on the brakes mid-manoeuvre.
    let target = Math.max(targetAccel, -decelCap);
    // Reflex floor: whatever the driver misjudged, a bumper about to be hit
    // gets full braking (keeps imperfection from becoming absurd pile-ups).
    if (reflexAllowed && frontExists && frontDist < 7) {
      const dv = Math.max(0, a.speed - Math.max(0, frontSpeed));
      if (dv > 1.5) {
        const needed = (dv * dv) / Math.max(1.0, 2 * Math.max(0.6, frontDist - 1.0));
        target = Math.min(target, -needed);
      }
    }
    const emergency = target < -4.2;
    const jerk = emergency ? 16 : a.jerkLimit;
    const next = a.accel + clamp(target - a.accel, -jerk * dt, jerk * dt);
    return clamp(next, -9.2, a.maxAccel);
  }

  /**
   * Applies a physical collision hit to a traffic agent (e.g. struck by player vehicle or another sliding car)
   * and records an exact car-local progressive 3D crush zone for real mesh crumpling & lamp breakage.
   */
  public applyCollisionImpact(
    agent: TrafficAgent,
    impulseVx: number,
    impulseVz: number,
    spinImpulse: number,
    contactX?: number,
    contactZ?: number,
    normalX?: number,
    normalZ?: number,
    relSpeedMs?: number
  ): void {
    agent.crashed = true;
    agent.crashTimer = 0;
    agent.hazardsOn = true;
    agent.signalLeft = false;
    agent.signalRight = false;
    agent.laneChangePhase = 'none';
    agent.braking = true;
    agent.brakeIntensity = 1.0;
    agent.vx += impulseVx;
    agent.vz += impulseVz;
    agent.speed = Math.hypot(agent.vx, agent.vz);
    agent.spinRate = clamp(agent.spinRate + spinImpulse, -3.5, 3.5);

    // Transform world contact point & inward crush direction into traffic car local space (+X left, +Z front)
    const fx = Math.sin(agent.yaw);
    const fz = Math.cos(agent.yaw);
    const lx = Math.cos(agent.yaw);
    const lz = -Math.sin(agent.yaw);

    const halfL = agent.length * 0.5;
    const halfW = agent.width * 0.5;
    const wx = contactX !== undefined ? contactX - agent.x : -impulseVx * 0.08;
    const wz = contactZ !== undefined ? contactZ - agent.z : -impulseVz * 0.08;
    const localX = clamp(wx * lx + wz * lz, -halfW, halfW);
    const localZ = clamp(wx * fx + wz * fz, -halfL, halfL);

    // Push direction into the traffic car body (opposite player's outward collision normal)
    let rawDirX = 0;
    let rawDirZ = 0;
    if (normalX !== undefined && normalZ !== undefined && (normalX !== 0 || normalZ !== 0)) {
      rawDirX = (-normalX) * lx + (-normalZ) * lz;
      rawDirZ = (-normalX) * fx + (-normalZ) * fz;
    } else {
      rawDirX = -localX;
      rawDirZ = -localZ;
    }
    const dLen = Math.hypot(rawDirX, rawDirZ);
    const dirX = dLen > 1e-4 ? rawDirX / dLen : 0;
    const dirZ = dLen > 1e-4 ? rawDirZ / dLen : (localZ >= 0 ? -1 : 1);

    const impactSpeed = relSpeedMs ?? Math.max(4, Math.hypot(impulseVx, impulseVz) * 1.45);
    const severity = clamp(impactSpeed / 22, 0.32, 1.5);

    if (agent.impacts.length < 4) {
      agent.impacts.push({
        localX,
        localY: 0.64,
        localZ,
        dirX,
        dirZ,
        severity,
        progress: 0.24,
      });
    } else {
      // Deepen existing closest impact zone if struck repeatedly
      const last = agent.impacts[agent.impacts.length - 1];
      last.severity = Math.min(1.65, last.severity + severity * 0.45);
      last.progress = Math.min(last.progress, 0.55);
    }

    agent.damageLevel = clamp(agent.damageLevel + severity * 0.55, 0, 1);

    // Break corner headlights/taillights on the impacted side
    if (localZ > halfL * 0.35 && severity > 0.35) {
      if (localX >= -0.25) agent.brokenHeadlightL = true;
      if (localX <= 0.25) agent.brokenHeadlightR = true;
    }
    if (localZ < -halfL * 0.35 && severity > 0.35) {
      if (localX >= -0.25) agent.brokenTaillightL = true;
      if (localX <= 0.25) agent.brokenTaillightR = true;
    }

    // Subtle permanent suspension sag toward the crushed corner
    const sagPitch = clamp((localZ / Math.max(0.5, halfL)) * severity * 0.032, -0.055, 0.055);
    const sagRoll = clamp(-(localX / Math.max(0.4, halfW)) * severity * 0.042, -0.065, 0.065);
    agent.crashTiltPitch = clamp(agent.crashTiltPitch + sagPitch, -0.065, 0.065);
    agent.crashTiltRoll = clamp(agent.crashTiltRoll + sagRoll, -0.08, 0.08);
  }

  /**
   * Advances all traffic vehicles by `dt` seconds with IDM braking on
   * the Forest spline loop and player collision detection.
   */
  public step(
    dt: number,
    player: ExternalObstacle,
    extraObstacles: readonly ExternalObstacle[] = []
  ): TrafficCollisionResult | null {
    if (!this.enabled || dt <= 0) return null;
    const clampedDt = Math.min(0.05, dt);
    const L = FOREST_TRACK.totalLength;
    const playerQ = queryForestRoad(player.x, player.z);
    let playerCollision: TrafficCollisionResult | null = null;

    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const corridor = this.corridors[a.corridorIndex];
      a.ageSec += clampedDt;

      if (a.crashed) {
        a.crashTimer += clampedDt;
        // Post-impact realistic slide & skid to a halt with flashing hazard lights
        const drag = Math.exp(-2.4 * clampedDt);
        a.vx *= drag;
        a.vz *= drag;
        a.spinRate *= Math.exp(-3.2 * clampedDt);
        a.x += a.vx * clampedDt;
        a.z += a.vz * clampedDt;
        a.yaw += a.spinRate * clampedDt;
        a.speed = Math.hypot(a.vx, a.vz);
        a.wheelSpinRad += (a.speed / a.wheelRadius) * clampedDt * 0.4;
        a.hazardsOn = true;
        a.braking = a.speed > 0.4;
        a.brakeIntensity = a.speed > 0.4 ? 1.0 : 0.35;
        a.pitchRad += (a.crashTiltPitch - a.pitchRad) * (1 - Math.exp(-5 * clampedDt));
        a.rollRad += (a.crashTiltRoll - a.rollRad) * (1 - Math.exp(-5 * clampedDt));

        // Progressively advance 3D metal crumpling over ~0.16s so impacts look fluid, never snapped!
        for (let m = 0; m < a.impacts.length; m++) {
          if (a.impacts[m].progress < 1) {
            a.impacts[m].progress = Math.min(1, a.impacts[m].progress + clampedDt * 6.2);
          }
        }

        // Keep crashed traffic inside the forest guardrails, on the road height
        const q = queryForestRoad(a.x, a.z);
        a.y = q.roadY;
        const bar = testForestBarrierContact(a.x, a.y + 0.5, a.z);
        if (bar) {
          a.x = bar.hitX + bar.normalX * 0.8;
          a.z = bar.hitZ + bar.normalZ * 0.8;
          const vn = a.vx * bar.normalX + a.vz * bar.normalZ;
          if (vn < 0) {
            a.vx -= vn * 1.25 * bar.normalX;
            a.vz -= vn * 1.25 * bar.normalZ;
          }
        }

        // Chain-reaction traffic-to-traffic collision when a spinning wreck slides into another car
        if (a.speed > 3.0) {
          for (let j = 0; j < this.agents.length; j++) {
            if (j === i) continue;
            const other = this.agents[j];
            const tdx = other.x - a.x;
            const tdz = other.z - a.z;
            const distSq = tdx * tdx + tdz * tdz;
            if (distSq < 11.5) {
              const rvx = a.vx - other.vx;
              const rvz = a.vz - other.vz;
              const rSpd = Math.hypot(rvx, rvz);
              if (rSpd > 3.0) {
                const dist = Math.sqrt(distSq) || 1;
                const nx = tdx / dist;
                const nz = tdz / dist;
                const cx = (a.x + other.x) * 0.5;
                const cz = (a.z + other.z) * 0.5;
                this.applyCollisionImpact(
                  other,
                  nx * rSpd * 0.48,
                  nz * rSpd * 0.48,
                  (tdx >= 0 ? -1 : 1) * Math.min(2.0, rSpd * 0.06),
                  cx,
                  cz,
                  -nx,
                  -nz,
                  rSpd
                );
                a.vx *= 0.45;
                a.vz *= 0.45;
                a.x -= nx * 0.25;
                a.z -= nz * 0.25;
              }
            }
          }
        }

        // Recycle distant crashed car once player drives well past it
        if (a.crashTimer > 12 && Math.hypot(a.x - player.x, a.z - player.z) > 220) {
          this.recycleAgent(a, player);
        }
        continue;
      }

      // --- Spline-loop driving: one lane per direction, IDM queueing ---
      let frontExists = false;
      let frontDist = Infinity;
      let frontSpeed = a.desiredSpeed;
      const considerFront = (
        oS: number,
        oLat: number,
        oLength: number,
        oSpeedAlong: number
      ) => {
        if (Math.abs(oLat - a.splineLateral) > 1.9) return;
        const ds = a.dir === 1 ? ((oS - a.splineS + L) % L) : ((a.splineS - oS + L) % L);
        const gap = ds - (a.length + oLength) * 0.5;
        if (gap > -0.5 && gap < 110 && gap < frontDist) {
          frontExists = true;
          frontDist = Math.max(0.2, gap);
          frontSpeed = Math.max(0, oSpeedAlong);
        }
      };

      // Player ahead in the same lane (or head-on in this lane: the
      // along-speed goes negative and clamps to a stopped obstacle,
      // so traffic brakes instead of ramming a wrong-way player).
      considerFront(
        playerQ.s,
        playerQ.lateral,
        player.length,
        (player.vx * playerQ.tx + player.vz * playerQ.tz) * a.dir
      );
      // Extra fleet cars parked/driving on the road.
      for (const obs of extraObstacles) {
        const oq = queryForestRoad(obs.x, obs.z);
        considerFront(
          oq.s,
          oq.lateral,
          obs.length,
          (obs.vx * oq.tx + obs.vz * oq.tz) * a.dir
        );
      }
      // Other AI agents ahead in the same lane (crashed wrecks included:
      // they project back onto the spline wherever they slid to).
      for (let j = 0; j < this.agents.length; j++) {
        if (j === i) continue;
        const o = this.agents[j];
        if (o.crashed) {
          const oq = queryForestRoad(o.x, o.z);
          considerFront(oq.s, oq.lateral, o.length, 0);
        } else if (o.dir === a.dir) {
          considerFront(o.splineS, o.splineLateral, o.length, o.speed);
        }
        // Oncoming agents in their own lane are never front obstacles;
        // the lateral gate in considerFront already excludes them, and
        // a crashed oncoming wreck is handled by the crashed branch.
      }

      // Slow gently into tight forest bends for authentic cornering speed
      const curSample = forestRoadToWorld(a.splineS, a.splineLateral).sample;
      const cruise =
        a.desiredSpeed *
        (1 + 0.028 * Math.sin(a.ageSec * 0.11 + a.cruiseWanderPhase));
      const curveMaxSpd = Math.min(cruise, 13 + 0.17 / (Math.abs(curSample.curvature) + 0.004));
      const perceived = this.perceive(a, frontExists, frontDist, frontSpeed, clampedDt);
      const targetAccel = this.computeIdmAccel(
        a,
        perceived.exists,
        perceived.dist,
        perceived.speed,
        curveMaxSpd
      );
      const accel = this.applyJerkLimit(a, targetAccel, clampedDt, frontExists, frontDist, frontSpeed);
      a.accel = accel;
      // Small human wander inside the lane (never across the centre line)
      const baseLat = corridor.laneXs[0];
      a.splineLateral =
        baseLat +
        clamp(
          a.lateralOffset * 0.6 +
            a.wanderAmp * Math.sin(a.ageSec * a.wanderFreq + a.wanderPhase),
          -0.42,
          0.42
        ) *
          a.dir;
      const nextSpeed = Math.max(0, a.speed + accel * clampedDt);
      a.speed = nextSpeed;
      a.splineS = ((a.splineS + nextSpeed * a.dir * clampedDt) % L + L) % L;

      const pose = forestRoadToWorld(a.splineS, a.splineLateral);
      a.x = pose.x;
      a.y = pose.y;
      a.z = pose.z;
      const targetYaw = a.dir === 1 ? pose.yaw : pose.yaw + Math.PI;
      a.yaw = targetYaw;
      a.vx = Math.sin(targetYaw) * nextSpeed;
      a.vz = Math.cos(targetYaw) * nextSpeed;

      const isDecel = accel < -0.65 || (nextSpeed < 0.8 && frontExists && frontDist < 16);
      a.braking = isDecel;
      const targetBrake = isDecel ? clamp(-accel / 4.2, 0.45, 1.0) : 0;
      a.brakeIntensity += (targetBrake - a.brakeIntensity) * (1 - Math.exp(-12 * clampedDt));

      const latAccel = pose.sample.curvature * a.dir * nextSpeed * nextSpeed;
      const steerTarget = clamp(pose.sample.curvature * a.dir * 3.2, -0.35, 0.35);
      a.steerAngleRad += clamp(
        steerTarget - a.steerAngleRad,
        -1.1 * clampedDt,
        1.1 * clampedDt
      );
      a.pitchRad += (clamp(-accel * 0.0055, -0.04, 0.03) - a.pitchRad) * (1 - Math.exp(-7 * clampedDt));
      a.rollRad += (clamp(-latAccel * 0.0085, -0.055, 0.055) - a.rollRad) * (1 - Math.exp(-7 * clampedDt));
      a.wheelSpinRad += (nextSpeed / a.wheelRadius) * clampedDt;

      // Exact rotated OBB player collision check at any heading on the loop
      if (!playerCollision) {
        const dx = player.x - a.x;
        const dz = player.z - a.z;
        if (dx * dx + dz * dz < 28) {
          const fx = Math.sin(a.yaw);
          const fz = Math.cos(a.yaw);
          const lx = Math.cos(a.yaw);
          const lz = -Math.sin(a.yaw);
          const localX = dx * lx + dz * lz;
          const localZ = dx * fx + dz * fz;
          const halfW = (player.width + a.width) * 0.45;
          const halfL = (player.length + a.length) * 0.45;
          if (Math.abs(localX) < halfW && Math.abs(localZ) < halfL) {
            const penX = halfW - Math.abs(localX);
            const penZ = halfL - Math.abs(localZ);
            let nx = 0;
            let nz = 0;
            if (penX < penZ) {
              const sgn = localX >= 0 ? 1 : -1;
              nx = lx * sgn;
              nz = lz * sgn;
            } else {
              const sgn = localZ >= 0 ? 1 : -1;
              nx = fx * sgn;
              nz = fz * sgn;
            }
            const relVx = player.vx - a.vx;
            const relVz = player.vz - a.vz;
            const closing = -(relVx * nx + relVz * nz);
            if (closing > 0.5 || penX > 0.14 || penZ > 0.14) {
              playerCollision = {
                agent: a,
                normalX: nx,
                normalZ: nz,
                relSpeedMs: Math.max(closing, Math.hypot(relVx, relVz)),
                contactX: (player.x + a.x) * 0.5,
                contactZ: (player.z + a.z) * 0.5,
              };
            }
          }
        }
      }
    }

    return playerCollision;
  }

  private recycleAgent(agent: TrafficAgent, player: ExternalObstacle): void {
    const corridor = this.corridors[agent.corridorIndex];
    // A recycled slot is a new car with a new human driver.
    const driver = makeDriverProfile(this.rand);
    Object.assign(agent, driverFields(driver));
    const L = FOREST_TRACK.totalLength;
    const pq = queryForestRoad(player.x, player.z);
    // Respawn far along the loop in the agent's own travel direction
    // relative to the player (380-700 m of spline distance: beyond the
    // renderer's 520 m cull on straights, hidden by bends/fog before),
    // nudged until no same-direction car is within 34 m.
    let nextS = ((pq.s + agent.dir * (380 + this.rand() * 320)) % L + L) % L;
    for (let attempt = 0; attempt < 8; attempt++) {
      let conflict = false;
      for (const o of this.agents) {
        if (o.id === agent.id || o.dir !== agent.dir || o.crashed) continue;
        const ds = Math.abs(((o.splineS - nextS + L * 1.5) % L) - L * 0.5);
        if (ds < 34) { conflict = true; break; }
      }
      if (!conflict) break;
      nextS = ((nextS + agent.dir * 47) % L + L) % L;
    }
    const lat = corridor.laneXs[0];
    const pose = forestRoadToWorld(nextS, lat);
    const speedFactor = this.mode === 'forest-mist' ? 0.85 : 1;
    agent.splineS = nextS;
    agent.splineLateral = lat;
    agent.x = pose.x;
    agent.y = pose.y;
    agent.z = pose.z;
    agent.yaw = agent.dir === 1 ? pose.yaw : pose.yaw + Math.PI;
    agent.desiredSpeed = corridor.laneSpeeds[0] * speedFactor * driver.desiredSpeedFactor;
    agent.speed = agent.desiredSpeed;
    agent.vx = Math.sin(agent.yaw) * agent.speed;
    agent.vz = Math.cos(agent.yaw) * agent.speed;
    agent.laneChangePhase = 'none';
    agent.signalLeft = false;
    agent.signalRight = false;
    agent.hazardsOn = false;
    agent.braking = false;
    agent.brakeIntensity = 0;
    agent.crashed = false;
    agent.crashTimer = 0;
    agent.spinRate = 0;
    agent.impacts.length = 0;
    agent.damageLevel = 0;
    agent.brokenHeadlightL = false;
    agent.brokenHeadlightR = false;
    agent.brokenTaillightL = false;
    agent.brokenTaillightR = false;
    agent.crashTiltPitch = 0;
    agent.crashTiltRoll = 0;
    agent.steerAngleRad = 0;
    agent.accel = 0;
    agent.laneChangeCooldown = 1.5 + this.rand() * 2.5;
  }
}

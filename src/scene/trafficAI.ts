/**
 * Ultra-Smart Realistic Traffic AI Engine (IDM + MOBIL Anticipatory Lane-Change Microsimulation)
 *
 * Pure TypeScript (zero DOM/Three.js dependencies) so it runs at microseconds per frame
 * and is exhaustively verified by deterministic Node unit tests (`trafficAI.test.ts`).
 *
 * Core Realism & Intelligence:
 *  - Uses the exact 3 player vehicle models (`bmw-m4-g82`, `bmw-m4-f82`, `bmw-x7-m60i`)
 *    with realistic OEM traffic paint finishes and physical lengths/widths.
 *  - Intelligent Driver Model (IDM) longitudinal controller:
 *      * Smoothly modulates throttle & brakes well ahead when a slower/stopped car is in-lane
 *      * Activates brake lights naturally under deceleration
 *      * Never rear-ends stopped vehicles or overlaps other traffic
 *  - Anticipatory MOBIL + Blocked-Lane Overtake Controller:
 *      * Scans 100 m+ ahead for slow or blocked lanes (stopped car, crashed car, parked player)
 *      * Evaluates adjacent lanes for safe front AND rear gaps (including closing speed of fast
 *        approaching cars or the player!) so it NEVER cuts off another vehicle abruptly
 *      * Pre-signals with Left/Right amber turn indicator (0.55-0.85 s) BEFORE steering
 *      * Executes butter-smooth quintic S-curve lateral lane changes (2.4-3.3 s duration)
 *        with natural gentle yaw heading and body roll (zero snapping or robotic zig-zags!)
 *      * If a single lane is blocked, smoothly merges around it; if ALL lanes are blocked,
 *        forms a realistic braking queue with brake lights illuminated until a lane clears
 *  - Real Collision Reaction:
 *      * When struck by the player, enters a physically knocked/decelerating crashed state
 *        with flashing hazard lights, turning into a live blocked-lane obstacle that
 *        other smart AI traffic cars detect and smoothly change lanes around!
 */

import { CarModelId } from './carConfig';
import { HIGHWAY_SPEC } from './highwayLayout';
import {
  LAGO_SPEC,
  LAGO_TRACK,
  lagoRoadToWorld,
  queryLagoRoad,
  testLagoBarrierContact,
} from './lagoLayout';

export type TrafficMapMode = 'highway' | 'lago';

export type LaneChangePhase = 'none' | 'signaling' | 'changing';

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
  /** Curved-road spline state (used in 'lago' mode) */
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
  /** Travel direction along Z: +1 (northbound) or -1 (southbound) */
  dir: 1 | -1;
  /** Road group index (0 = main corridor, or avenue index in City) */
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

const LAGO_CORRIDORS: readonly LaneCorridor[] = [
  // Right-hand forward lane (+s around Lago di Sera & Bosco Verde)
  { laneXs: [LAGO_SPEC.forwardLaneLateral], laneSpeeds: [19.5], dir: 1 },
  // Oncoming left-hand lane (-s around Lago di Sera & Bosco Verde)
  { laneXs: [LAGO_SPEC.oncomingLaneLateral], laneSpeeds: [21.0], dir: -1 },
];

const HIGHWAY_CORRIDORS: readonly LaneCorridor[] = [
  // 4 Northbound (+Z) lanes: [fast inner -> slow outer]
  {
    laneXs: HIGHWAY_SPEC.northboundLaneXs,
    laneSpeeds: HIGHWAY_SPEC.northboundSpeedMs,
    dir: 1,
  },
  // 2 Southbound (-Z) oncoming lanes across central concrete Jersey median
  {
    laneXs: HIGHWAY_SPEC.southboundLaneXs,
    laneSpeeds: HIGHWAY_SPEC.southboundSpeedMs,
    dir: -1,
  },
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

/** Quintic smootherstep S(t) in [0,1] with zero velocity & zero acceleration at endpoints */
function smootherstep(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
}

/** Analytical derivative dS/dt of quintic smootherstep for smooth yaw heading & roll */
function smootherstepDeriv(t: number): number {
  const c = clamp(t, 0, 1);
  return 30 * c * c * (1 - c) * (1 - c);
}

interface NeighborScan {
  frontDist: number;
  frontSpeed: number;
  frontExists: boolean;
  frontIsStopped: boolean;
  rearDist: number;
  rearSpeed: number;
  rearExists: boolean;
}

export class SmartTrafficManager {
  public readonly mode: TrafficMapMode;
  public readonly agents: TrafficAgent[] = [];
  public enabled = true;

  private readonly corridors: readonly LaneCorridor[];
  private rand: () => number;
  private nextId = 1;
  private spawnCounter = 0;

  // Scratch list of all obstacles (AI + player) reused every tick for zero GC
  private readonly obstacleScratch: ExternalObstacle[] = [];

  private readonly initialCount: number;
  private readonly initialSeed: number;

  constructor(mode: TrafficMapMode, initialCount?: number, seed = 20261221) {
    this.mode = mode;
    this.corridors = mode === 'highway' ? HIGHWAY_CORRIDORS : LAGO_CORRIDORS;
    this.initialSeed = seed;
    this.rand = mulberry32(seed);
    this.initialCount = initialCount ?? (mode === 'highway' ? 12 : 10);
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
    // Balanced mix of all 3 player vehicles: GT Coupe, CS Coupe, V8 SUV
    const idx = this.spawnCounter % TRAFFIC_VEHICLE_SPECS.length;
    this.spawnCounter++;
    return TRAFFIC_VEHICLE_SPECS[idx];
  }

  private pickPaintHex(): string {
    return TRAFFIC_OEM_PAINTS[Math.floor(this.rand() * TRAFFIC_OEM_PAINTS.length)];
  }

  private populateInitial(count: number): void {
    this.agents.length = 0;

    if (this.mode === 'lago') {
      const L = LAGO_TRACK.totalLength;
      const baseS = LAGO_SPEC.spawnS;
      for (let i = 0; i < count; i++) {
        const corridorIndex = i % 2 === 0 ? 1 : 0; // Balanced oncoming & forward traffic
        const corridor = this.corridors[corridorIndex];
        const lat = corridor.laneXs[0];

        // Put an iconic emerald-green oncoming sports car & forward car right in view down Bosco Verde!
        let sPos: number;
        let customPaint: string | null = null;
        if (i === 0) {
          sPos = (baseS + 56) % L;
          customPaint = '#1f5a3e'; // Iconic British/Alpine Racing Green oncoming coupe!
        } else if (i === 1) {
          sPos = (baseS + 108) % L;
        } else {
          const frac = (i - 1) / Math.max(1, count - 1);
          sPos = (baseS + 160 + frac * (L - 220)) % L;
        }

        const spec = this.pickVehicleSpec();
        const desiredSpeed = corridor.laneSpeeds[0] * (0.9 + this.rand() * 0.2);
        const pose = lagoRoadToWorld(sPos, lat);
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
          timeHeadway: 1.35 + this.rand() * 0.4,
          comfortDecel: 2.5 + this.rand() * 0.6,
          maxAccel: 2.3 + this.rand() * 0.7,
          aggressiveness: 0.4 + this.rand() * 0.4,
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
      return;
    }

    for (let i = 0; i < count; i++) {
      // On Highway: ~75% northbound (player side for exciting overtaking/flow), ~25% oncoming southbound
      const corridorIndex = i % 4 === 3 ? 1 : 0;
      const corridor = this.corridors[corridorIndex];
      const laneIndex = i % corridor.laneXs.length;
      const laneX = corridor.laneXs[laneIndex];

      // Space traffic cleanly ahead and behind player without ever overlapping spawn
      let z = 0;
      if (corridor.dir === 1) {
        const nbSlot = Math.floor((i * 3) / 4);
        z = nbSlot === 0 ? 42 : nbSlot === 1 ? 82 : 40 + nbSlot * 34 + (this.rand() - 0.5) * 10;
      } else {
        const sbSlot = Math.floor(i / 4);
        z = 75 + sbSlot * 78 + (this.rand() - 0.5) * 18;
      }

      // Ensure minimum longitudinal spacing from existing agents in same lane
      for (let attempt = 0; attempt < 8; attempt++) {
        let tooClose = false;
        for (const other of this.agents) {
          if (Math.abs(other.x - laneX) < 2.6 && Math.abs(other.z - z) < 24) {
            tooClose = true;
            break;
          }
        }
        if (!tooClose) break;
        z += 28 * corridor.dir;
      }

      const spec = this.pickVehicleSpec();
      const baseSpeed = corridor.laneSpeeds[laneIndex];
      const desiredSpeed = baseSpeed * (0.92 + this.rand() * 0.16);
      const yaw = corridor.dir === 1 ? 0 : Math.PI;

      this.agents.push({
        id: this.nextId++,
        modelId: spec.modelId,
        paintHex: this.pickPaintHex(),
        length: spec.length,
        width: spec.width,
        wheelRadius: spec.wheelRadius,
        x: laneX,
        y: 0,
        z,
        splineS: 0,
        splineLateral: laneX,
        yaw,
        vx: 0,
        vz: desiredSpeed * corridor.dir,
        speed: desiredSpeed,
        accel: 0,
        dir: corridor.dir,
        corridorIndex,
        laneIndex,
        targetLaneIndex: laneIndex,
        desiredSpeed,
        timeHeadway: 1.25 + this.rand() * 0.45,
        comfortDecel: 2.3 + this.rand() * 0.65,
        maxAccel: 2.2 + this.rand() * 0.8,
        aggressiveness: 0.35 + this.rand() * 0.5,
        laneChangePhase: 'none',
        signalTimer: 0,
        signalDuration: 0.65,
        laneChangeElapsed: 0,
        laneChangeDuration: 2.75,
        laneChangeStartX: laneX,
        laneChangeTargetX: laneX,
        laneChangeCooldown: 1.2 + this.rand() * 2.5,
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
    laneIndex: number;
    z: number;
    speed?: number;
    desiredSpeed?: number;
    modelId?: CarModelId;
    crashed?: boolean;
  }): TrafficAgent {
    const corridor = this.corridors[opts.corridorIndex];
    const laneX = corridor.laneXs[opts.laneIndex];
    const spec =
      TRAFFIC_VEHICLE_SPECS.find((s) => s.modelId === opts.modelId) ?? this.pickVehicleSpec();
    const desiredSpeed = opts.desiredSpeed ?? corridor.laneSpeeds[opts.laneIndex];
    const speed = opts.speed ?? desiredSpeed;
    const yaw = corridor.dir === 1 ? 0 : Math.PI;
    const agent: TrafficAgent = {
      id: this.nextId++,
      modelId: spec.modelId,
      paintHex: this.pickPaintHex(),
      length: spec.length,
      width: spec.width,
      wheelRadius: spec.wheelRadius,
      x: laneX,
      y: 0,
      z: opts.z,
      splineS: opts.z,
      splineLateral: laneX,
      yaw,
      vx: 0,
      vz: speed * corridor.dir,
      speed,
      accel: 0,
      dir: corridor.dir,
      corridorIndex: opts.corridorIndex,
      laneIndex: opts.laneIndex,
      targetLaneIndex: opts.laneIndex,
      desiredSpeed,
      timeHeadway: 1.35,
      comfortDecel: 2.6,
      maxAccel: 2.5,
      aggressiveness: 0.55,
      laneChangePhase: 'none',
      signalTimer: 0,
      signalDuration: 0.6,
      laneChangeElapsed: 0,
      laneChangeDuration: 2.7,
      laneChangeStartX: laneX,
      laneChangeTargetX: laneX,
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
   * Scans all obstacles in a candidate lane around an agent's longitudinal position.
   * Uses travel-direction projection so both +Z and -Z traffic use identical math.
   */
  private scanLane(
    agent: TrafficAgent,
    laneX: number,
    laneHalfBand: number,
    obstacles: readonly ExternalObstacle[]
  ): NeighborScan {
    let frontDist = Infinity;
    let frontSpeed = agent.desiredSpeed;
    let frontExists = false;
    let frontIsStopped = false;
    let rearDist = Infinity;
    let rearSpeed = 0;
    let rearExists = false;

    const dir = agent.dir;
    const halfLenSelf = agent.length * 0.5;

    for (let i = 0; i < obstacles.length; i++) {
      const obs = obstacles[i];
      if (obs.id === agent.id) continue;

      // Lateral overlap with target lane corridor
      const latDist = Math.abs(obs.x - laneX);
      if (latDist > laneHalfBand + obs.width * 0.38) continue;

      // Signed longitudinal center distance along agent's travel direction
      const dzSigned = (obs.z - agent.z) * dir;
      const bumperGap = Math.abs(dzSigned) - halfLenSelf - obs.length * 0.5;
      // Component of obstacle velocity along agent's travel direction
      const obsSpeedAlong = obs.vz * dir;

      if (dzSigned >= 0) {
        if (bumperGap < frontDist) {
          frontDist = bumperGap;
          frontSpeed = obsSpeedAlong;
          frontExists = true;
          frontIsStopped = Math.abs(obsSpeedAlong) < 2.2;
        }
      } else {
        if (bumperGap < rearDist) {
          rearDist = bumperGap;
          rearSpeed = obsSpeedAlong;
          rearExists = true;
        }
      }
    }

    return {
      frontDist,
      frontSpeed,
      frontExists,
      frontIsStopped,
      rearDist,
      rearSpeed,
      rearExists,
    };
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
    const s0 = 4.2; // Minimum standstill bumper-to-bumper gap (m)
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
   * Evaluates whether switching from `agent.laneIndex` to `candLane` is safe AND beneficial
   * (MOBIL-inspired criterion with strict closing-speed safety margin).
   */
  private evaluateLaneChange(
    agent: TrafficAgent,
    corridor: LaneCorridor,
    candLane: number,
    currentScan: NeighborScan,
    currentAccel: number,
    obstacles: readonly ExternalObstacle[]
  ): { safe: boolean; score: number } {
    const candX = corridor.laneXs[candLane];
    const laneHalfBand = this.mode === 'highway' ? 1.85 : 1.55;
    const candScan = this.scanLane(agent, candX, laneHalfBand, obstacles);

    // 1. Strict side-by-side & front safety check (never merge into an occupied spot!)
    const minFrontClear = Math.max(7.5, 4.5 + agent.speed * 0.32);
    if (candScan.frontExists && candScan.frontDist < minFrontClear) {
      return { safe: false, score: -999 };
    }
    // Also reject if target lane is equally blocked right ahead
    if (candScan.frontExists && candScan.frontIsStopped && candScan.frontDist < 42) {
      return { safe: false, score: -999 };
    }

    // 2. Strict rear closing-speed safety check (never cut off a fast approaching car or player!)
    if (candScan.rearExists) {
      const rearClosing = Math.max(0, candScan.rearSpeed - agent.speed);
      const minRearClear = Math.max(
        8.5,
        6.0 + candScan.rearSpeed * 0.42 + rearClosing * 1.45
      );
      if (candScan.rearDist < minRearClear) {
        return { safe: false, score: -999 };
      }
      // MOBIL politeness check: would the rear car in target lane have to brake dangerously hard?
      if (rearClosing > 4 && candScan.rearDist < (rearClosing * rearClosing) / 4.5 + 8) {
        return { safe: false, score: -999 };
      }
    }

    // 3. Benefit / incentive score:
    // Strongly incentivize escaping a blocked lane or slow leader!
    const candAccel = this.computeIdmAccel(
      agent,
      candScan.frontExists,
      candScan.frontDist,
      candScan.frontSpeed,
      Math.max(agent.desiredSpeed, corridor.laneSpeeds[candLane])
    );

    let score = candAccel - currentAccel;

    // Strong bonus when current lane is blocked by a stopped/crashed vehicle ahead
    const laneBlockedAhead =
      currentScan.frontExists &&
      currentScan.frontIsStopped &&
      currentScan.frontDist < 95;
    if (laneBlockedAhead) {
      score += 3.8;
    } else if (
      currentScan.frontExists &&
      currentScan.frontDist < 72 &&
      currentScan.frontSpeed < agent.desiredSpeed * 0.80
    ) {
      // Smoothly overtake slower vehicle ahead
      score += 1.25;
    }

    // Mild preference for overtaking on the inner (left/lower index) lane on Highway
    if (this.mode === 'highway') {
      if (candLane < agent.laneIndex) {
        score += 0.22; // passing lane bias
      } else if (
        !laneBlockedAhead &&
        (!currentScan.frontExists || currentScan.frontDist > 90) &&
        (!candScan.frontExists || candScan.frontDist > 110) &&
        agent.laneIndex < corridor.laneXs.length - 1 &&
        agent.desiredSpeed <= corridor.laneSpeeds[candLane] * 1.06
      ) {
        // Courtesy keep-right when lane to the right is wide open and matches our pace
        score += 0.45;
      }
    }

    return { safe: true, score };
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
   * Advances all traffic vehicles by `dt` seconds with IDM braking, smooth MOBIL lane changes,
   * endless recycling around the player, and player collision detection.
   */
  public step(
    dt: number,
    player: ExternalObstacle,
    extraObstacles: readonly ExternalObstacle[] = []
  ): TrafficCollisionResult | null {
    if (!this.enabled || dt <= 0) return null;
    const clampedDt = Math.min(0.05, dt);

    // Build shared obstacle list (player + extra fleet vehicles + all traffic agents)
    const obs = this.obstacleScratch;
    obs.length = 0;
    obs.push(player);
    for (let i = 0; i < extraObstacles.length; i++) {
      obs.push(extraObstacles[i]);
    }
    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      obs.push({
        id: a.id,
        x: a.x,
        z: a.z,
        vx: a.vx,
        vz: a.vz,
        length: a.length,
        width: a.width,
      });
    }

    const laneHalfBand = this.mode === 'highway' ? 1.85 : 1.55;
    let playerCollision: TrafficCollisionResult | null = null;

    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      const corridor = this.corridors[a.corridorIndex];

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

        // Keep crashed traffic inside road guardrails & matching terrain height
        if (this.mode === 'highway') {
          if (a.dir === 1) {
            a.x = clamp(a.x, HIGHWAY_SPEC.rightGuardrailX + 1.1, -HIGHWAY_SPEC.medianHalfWidth - 1.1);
          } else {
            a.x = clamp(a.x, HIGHWAY_SPEC.medianHalfWidth + 1.1, HIGHWAY_SPEC.leftGuardrailX - 1.1);
          }
        } else if (this.mode === 'lago') {
          const q = queryLagoRoad(a.x, a.z);
          a.y = q.roadY;
          const bar = testLagoBarrierContact(a.x, a.y + 0.5, a.z);
          if (bar) {
            a.x = bar.hitX + bar.normalX * 0.8;
            a.z = bar.hitZ + bar.normalZ * 0.8;
            const vn = a.vx * bar.normalX + a.vz * bar.normalZ;
            if (vn < 0) {
              a.vx -= vn * 1.25 * bar.normalX;
              a.vz -= vn * 1.25 * bar.normalZ;
            }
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

      // Dedicated curved-spline bidirectional AI loop for Lago di Sera
      if (this.mode === 'lago') {
        const L = LAGO_TRACK.totalLength;
        const playerQ = queryLagoRoad(player.x, player.z);
        let frontExists = false;
        let frontDist = Infinity;
        let frontSpeed = a.desiredSpeed;

        // Check player ahead in same lane on spline
        if (Math.abs(playerQ.lateral - a.splineLateral) < 1.9) {
          const dsP = a.dir === 1 ? ((playerQ.s - a.splineS + L) % L) : ((a.splineS - playerQ.s + L) % L);
          const gap = dsP - (a.length + player.length) * 0.5;
          if (gap > -0.5 && gap < 85 && gap < frontDist) {
            frontExists = true;
            frontDist = Math.max(0.2, gap);
            const pSpdAlong = (player.vx * playerQ.tx + player.vz * playerQ.tz) * a.dir;
            frontSpeed = Math.max(0, pSpdAlong);
          }
        }
        // Check other AI agents ahead in same lane on spline
        for (let j = 0; j < this.agents.length; j++) {
          if (j === i) continue;
          const o = this.agents[j];
          const oLat = o.crashed ? queryLagoRoad(o.x, o.z).lateral : o.splineLateral;
          if (Math.abs(oLat - a.splineLateral) > 2.0) continue;
          const oS = o.crashed ? queryLagoRoad(o.x, o.z).s : o.splineS;
          const ds = a.dir === 1 ? ((oS - a.splineS + L) % L) : ((a.splineS - oS + L) % L);
          const gap = ds - (a.length + o.length) * 0.5;
          if (gap > -0.5 && gap < 85 && gap < frontDist) {
            frontExists = true;
            frontDist = Math.max(0.2, gap);
            frontSpeed = o.crashed ? 0 : o.dir === a.dir ? o.speed : 0;
          }
        }

        // Slow gently into tight alpine curves for authentic cornering speed
        const curSample = lagoRoadToWorld(a.splineS, a.splineLateral).sample;
        const curveMaxSpd = Math.min(a.desiredSpeed, 14 + 0.16 / (Math.abs(curSample.curvature) + 0.004));
        const accel = this.computeIdmAccel(a, frontExists, frontDist, frontSpeed, curveMaxSpd);
        a.accel = accel;
        const nextSpeed = Math.max(0, a.speed + accel * clampedDt);
        a.speed = nextSpeed;
        a.splineS = ((a.splineS + nextSpeed * a.dir * clampedDt) % L + L) % L;

        const pose = lagoRoadToWorld(a.splineS, a.splineLateral);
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
        a.steerAngleRad = clamp(pose.sample.curvature * a.dir * 3.2, -0.35, 0.35);
        a.pitchRad += (clamp(-accel * 0.0055, -0.04, 0.03) - a.pitchRad) * (1 - Math.exp(-7 * clampedDt));
        a.rollRad += (clamp(-latAccel * 0.0085, -0.055, 0.055) - a.rollRad) * (1 - Math.exp(-7 * clampedDt));
        a.wheelSpinRad += (nextSpeed / a.wheelRadius) * clampedDt;

        // Exact rotated OBB player collision check at ANY heading angle around the 360° loop!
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
        continue;
      }

      a.laneChangeCooldown = Math.max(0, a.laneChangeCooldown - clampedDt);

      // 1. Scan active lane (and destination lane if mid-change!)
      const activeLaneX = corridor.laneXs[a.laneIndex];
      const currentScan = this.scanLane(a, activeLaneX, laneHalfBand, obs);

      let effectiveFrontExists = currentScan.frontExists;
      let effectiveFrontDist = currentScan.frontDist;
      let effectiveFrontSpeed = currentScan.frontSpeed;

      if (a.laneChangePhase === 'changing' || a.laneChangePhase === 'signaling') {
        const tgtX = corridor.laneXs[a.targetLaneIndex];
        const tgtScan = this.scanLane(a, tgtX, laneHalfBand, obs);
        // While changing lanes, obey the closer of current-lane & target-lane leaders
        if (tgtScan.frontExists && (!effectiveFrontExists || tgtScan.frontDist < effectiveFrontDist)) {
          effectiveFrontExists = true;
          effectiveFrontDist = tgtScan.frontDist;
          effectiveFrontSpeed = tgtScan.frontSpeed;
        }
      }

      // 2. Compute smooth IDM acceleration & realistic braking
      const desiredSpd =
        a.laneChangePhase === 'changing'
          ? Math.max(a.desiredSpeed, corridor.laneSpeeds[a.targetLaneIndex])
          : a.desiredSpeed;
      const accel = this.computeIdmAccel(
        a,
        effectiveFrontExists,
        effectiveFrontDist,
        effectiveFrontSpeed,
        desiredSpd
      );
      a.accel = accel;

      // 3. Ultra-Smart Anticipatory Lane-Change State Machine
      const canMultiLane = corridor.laneXs.length > 1;
      if (canMultiLane && a.laneChangePhase === 'none' && a.laneChangeCooldown <= 0) {
        const wantCheck =
          (currentScan.frontExists &&
            (currentScan.frontIsStopped ||
              currentScan.frontSpeed < a.desiredSpeed * 0.85 ||
              currentScan.frontDist < 68)) ||
          (this.mode === 'highway' && a.laneIndex < corridor.laneXs.length - 1);

        if (wantCheck) {
          let bestLane = -1;
          let bestScore = 0.42; // Hysteresis threshold prevents nervous weaving!

          // Check left (index - 1) and right (index + 1) adjacent lanes
          const candidates = [a.laneIndex - 1, a.laneIndex + 1];
          for (let c = 0; c < candidates.length; c++) {
            const cand = candidates[c];
            if (cand < 0 || cand >= corridor.laneXs.length) continue;
            const res = this.evaluateLaneChange(a, corridor, cand, currentScan, accel, obs);
            if (res.safe && res.score > bestScore) {
              bestScore = res.score;
              bestLane = cand;
            }
          }

          if (bestLane !== -1) {
            a.targetLaneIndex = bestLane;
            a.laneChangePhase = 'signaling';
            a.signalTimer = 0;
            // Realistic pre-merge turn signal duration (0.55 - 0.80 s)
            a.signalDuration = 0.55 + (1 - a.aggressiveness) * 0.28;
            a.laneChangeStartX = a.x;
            a.laneChangeTargetX = corridor.laneXs[bestLane];
            // Gradual non-abrupt S-curve lane-change duration (2.4 - 3.2 s)
            a.laneChangeDuration = 2.4 + (1 - a.aggressiveness) * 0.85;
            a.laneChangeElapsed = 0;
          }
        }
      }

      // Advance signaling -> smooth quintic lane change
      let lateralVel = 0;
      if (a.laneChangePhase === 'signaling') {
        a.signalTimer += clampedDt;
        const deltaX = a.laneChangeTargetX - a.x;
        // For +Z driver: +X is left, -X is right. For -Z driver: -X is left, +X is right.
        const movingDriverLeft = deltaX * a.dir > 0;
        a.signalLeft = movingDriverLeft;
        a.signalRight = !movingDriverLeft;

        // Re-verify target lane safety right before committing to steer!
        const recheck = this.evaluateLaneChange(
          a,
          corridor,
          a.targetLaneIndex,
          currentScan,
          accel,
          obs
        );
        if (!recheck.safe) {
          // Abort smoothly if someone surged into the gap!
          a.laneChangePhase = 'none';
          a.targetLaneIndex = a.laneIndex;
          a.signalLeft = false;
          a.signalRight = false;
          a.laneChangeCooldown = 0.9;
        } else if (a.signalTimer >= a.signalDuration) {
          a.laneChangePhase = 'changing';
          a.laneChangeElapsed = 0;
          a.laneChangeStartX = a.x;
        }
      } else if (a.laneChangePhase === 'changing') {
        a.laneChangeElapsed += clampedDt;
        const u = clamp(a.laneChangeElapsed / a.laneChangeDuration, 0, 1);
        const s = smootherstep(u);
        const dsDu = smootherstepDeriv(u);
        const totalDx = a.laneChangeTargetX - a.laneChangeStartX;
        const nextX = a.laneChangeStartX + totalDx * s;
        lateralVel = (totalDx * dsDu) / a.laneChangeDuration;
        a.x = nextX;

        const movingDriverLeft = totalDx * a.dir > 0;
        a.signalLeft = movingDriverLeft && u < 0.92;
        a.signalRight = !movingDriverLeft && u < 0.92;

        if (u >= 1) {
          a.x = a.laneChangeTargetX;
          a.laneIndex = a.targetLaneIndex;
          a.laneChangePhase = 'none';
          a.signalLeft = false;
          a.signalRight = false;
          a.laneChangeCooldown = 2.6 + (1 - a.aggressiveness) * 2.2;
          // Gently adapt desired pace toward new lane's natural flow
          a.desiredSpeed = a.desiredSpeed * 0.65 + corridor.laneSpeeds[a.laneIndex] * 0.35;
        }
      } else {
        // Gentle lane-centering spring so cars stay dead-centered in their lane
        const targetX = corridor.laneXs[a.laneIndex];
        const err = targetX - a.x;
        lateralVel = clamp(err * 2.8, -1.6, 1.6);
        a.x += lateralVel * clampedDt;
        a.signalLeft = false;
        a.signalRight = false;
      }

      // 4. Integrate longitudinal speed & position
      const nextSpeed = Math.max(0, a.speed + accel * clampedDt);
      a.speed = nextSpeed;
      a.vx = lateralVel;
      a.vz = nextSpeed * a.dir;
      a.z += a.vz * clampedDt;

      // Realistic yaw heading tangent to velocity (subtle 3-7 deg angle during lane changes!)
      const baseYaw = a.dir === 1 ? 0 : Math.PI;
      const headingOffset =
        nextSpeed > 1.2 ? clamp(Math.atan2(lateralVel * a.dir, nextSpeed), -0.22, 0.22) : 0;
      const targetYaw = baseYaw + headingOffset * a.dir;
      a.yaw += (targetYaw - a.yaw) * (1 - Math.exp(-8.5 * clampedDt));
      a.steerAngleRad = clamp(headingOffset * 1.6, -0.32, 0.32);

      // Realistic brake light activation & suspension pitch/roll
      const isDecelerating = accel < -0.65 || (nextSpeed < 0.8 && effectiveFrontExists && effectiveFrontDist < 16);
      a.braking = isDecelerating;
      const targetBrake = isDecelerating ? clamp(-accel / 4.2, 0.45, 1.0) : 0;
      a.brakeIntensity += (targetBrake - a.brakeIntensity) * (1 - Math.exp(-12 * clampedDt));

      const targetPitch = clamp(-accel * 0.0055, -0.042, 0.028);
      const targetRoll = clamp(-lateralVel * a.dir * 0.018, -0.045, 0.045);
      a.pitchRad += (targetPitch - a.pitchRad) * (1 - Math.exp(-7 * clampedDt));
      a.rollRad += (targetRoll - a.rollRad) * (1 - Math.exp(-7 * clampedDt));
      a.wheelSpinRad += (nextSpeed / a.wheelRadius) * clampedDt;

      // 5. Endless Highway Boundary Recycling
      if (this.mode === 'highway') {
        const relZ = a.z - player.z;
        if (relZ < -185 || relZ > 365) {
          this.recycleAgent(a, player);
        }
      }

      // 6. Player-to-Traffic OBB/AABB proximity collision check
      if (!playerCollision) {
        const dx = player.x - a.x;
        const dz = player.z - a.z;
        const halfW = (player.width + a.width) * 0.47;
        const halfL = (player.length + a.length) * 0.47;
        if (Math.abs(dx) < halfW && Math.abs(dz) < halfL) {
          const penX = halfW - Math.abs(dx);
          const penZ = halfL - Math.abs(dz);
          let nx = 0;
          let nz = 0;
          if (penX < penZ) {
            nx = dx >= 0 ? 1 : -1;
          } else {
            nz = dz >= 0 ? 1 : -1;
          }
          const relVx = player.vx - a.vx;
          const relVz = player.vz - a.vz;
          const closing = -(relVx * nx + relVz * nz);
          if (closing > 0.6 || penX > 0.15 || penZ > 0.15) {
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

    return playerCollision;
  }

  private nudgeIfOccupied(agent: TrafficAgent, player: ExternalObstacle): void {
    for (let attempt = 0; attempt < 6; attempt++) {
      let conflict =
        Math.abs(agent.x - player.x) < 3.0 && Math.abs(agent.z - player.z) < 28;
      if (!conflict) {
        for (let i = 0; i < this.agents.length; i++) {
          const o = this.agents[i];
          if (o.id === agent.id) continue;
          if (Math.abs(agent.x - o.x) < 2.6 && Math.abs(agent.z - o.z) < 26) {
            conflict = true;
            break;
          }
        }
      }
      if (!conflict) return;
      agent.z += 32 * agent.dir;
    }
  }

  private recycleAgent(agent: TrafficAgent, player: ExternalObstacle): void {
    const corridor = this.corridors[agent.corridorIndex];
    if (this.mode === 'lago') {
      const L = LAGO_TRACK.totalLength;
      const pq = queryLagoRoad(player.x, player.z);
      const nextS = ((pq.s + 260 + this.rand() * 340) % L + L) % L;
      const lat = corridor.laneXs[0];
      const pose = lagoRoadToWorld(nextS, lat);
      agent.splineS = nextS;
      agent.splineLateral = lat;
      agent.x = pose.x;
      agent.y = pose.y;
      agent.z = pose.z;
      agent.yaw = agent.dir === 1 ? pose.yaw : pose.yaw + Math.PI;
      agent.desiredSpeed = corridor.laneSpeeds[0] * (0.9 + this.rand() * 0.2);
      agent.speed = agent.desiredSpeed;
      agent.vx = Math.sin(agent.yaw) * agent.speed;
      agent.vz = Math.cos(agent.yaw) * agent.speed;
    } else {
      const laneIdx = Math.floor(this.rand() * corridor.laneXs.length);
      const laneX = corridor.laneXs[laneIdx];
      const spawnAhead =
        agent.dir === -1 || player.vz >= -2
          ? player.z + 210 + this.rand() * 135
          : player.z - 165 - this.rand() * 90;

      agent.laneIndex = laneIdx;
      agent.targetLaneIndex = laneIdx;
      agent.x = laneX;
      agent.y = 0;
      agent.z = spawnAhead;
      agent.yaw = agent.dir === 1 ? 0 : Math.PI;
      agent.desiredSpeed = corridor.laneSpeeds[laneIdx] * (0.92 + this.rand() * 0.16);
      agent.speed = agent.desiredSpeed;
      agent.vx = 0;
      agent.vz = agent.speed * agent.dir;
    }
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
    agent.laneChangeCooldown = 1.5 + this.rand() * 2.0;

    if (this.mode === 'highway') {
      this.nudgeIfOccupied(agent, player);
    }
  }
}

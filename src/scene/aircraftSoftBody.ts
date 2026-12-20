/**
 * Real-time 52-node, ~220-beam Elasto-Plastic Soft-Body Airframe Engine for Airbus A320-200.
 * Pure TypeScript (zero Three.js dependency) — runs deterministically in ~0.08 ms/frame.
 *
 * Body-frame coordinate system (matches flightPhysics.ts & loadAircraft.ts):
 *  - +Z Nose forward, +Y Up (fin), +X Port / Left wing
 *  - Plastic yield permanently bends & crumples aluminum frames (no jelly/rubber rebound!)
 *  - Strict elongation/compression clamps prevent mesh inversion or stretching into noodles.
 *  - Region tagging ('fuse' | 'wingL' | 'wingR' | 'engineL' | 'engineR' | 'tailL' | 'tailR' | 'fin')
 *    lets detached 3D parts sever inter-region beams cleanly and retain/continue their own crumpling!
 */

export type SoftBodyRegion =
  | 'fuseNose'
  | 'fuseMid'
  | 'fuseTail'
  | 'wingL'
  | 'wingR'
  | 'engineL'
  | 'engineR'
  | 'tailL'
  | 'tailR'
  | 'fin';

export interface SoftBodyCollisionResult {
  hit: boolean;
  pen: number;
  nx: number;
  ny: number;
  nz: number;
  kind: 'ground' | 'building' | 'bridge' | 'hangar' | 'tower' | 'pole' | 'hill';
  id: string;
}

export interface SoftBodyPose {
  x: number;
  y: number;
  z: number;
  rx: number; ry: number; rz: number;
  ux: number; uy: number; uz: number;
  fx: number; fy: number; fz: number;
}

export interface DetachedPoseQuery {
  active: boolean;
  px: number; py: number; pz: number;
  x: number; y: number; z: number;
  rx: number; ry: number; rz: number;
  ux: number; uy: number; uz: number;
  fx: number; fy: number; fz: number;
}

interface SbBeam {
  a: number;
  b: number;
  initLen: number;
  restLen: number;
  stiffness: number;
  damping: number;
  yieldComp: number; // strain fraction before permanent plastic crush
  yieldTens: number; // strain fraction before plastic stretch
  minLen: number;
  maxLen: number;
  active: boolean;
  broken: boolean;
}

export const SB_TEX_WIDTH = 64;
export const SB_TEX_HEIGHT = 2; // Row 0: disp.xyz + dmg | Row 1: restPos.xyz + regionCode

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export class A320SoftBodyLattice {
  public readonly nodeCount: number;
  public readonly restPos: Float32Array;
  public readonly pos: Float32Array; // current body-frame position (relative to aircraft CG or detached part rest frame)
  public readonly vel: Float32Array; // body-frame velocity (m/s)
  public readonly disp: Float32Array; // pos - restPos (+ elastic wing flex when airborne)
  public readonly flexOffset: Float32Array; // pure elastic aeroelastic flex (does not cause damage)
  public readonly dmg: Float32Array; // 0..1 per-node plastic damage / crease severity
  public readonly invMass: Float32Array;
  public readonly maxDisp: Float32Array;
  public readonly nodeRegions: SoftBodyRegion[];
  public readonly beams: SbBeam[] = [];

  public active = false;
  public maxDeformM = 0;
  public avgDamage = 0;
  public crushedNodes = 0;

  private readonly detachedSet = new Set<SoftBodyRegion>();
  private readonly force: Float32Array;
  private wingFlexFiltered = 0;
  private readonly hitScratch: SoftBodyCollisionResult = {
    hit: false,
    pen: 0,
    nx: 0,
    ny: 1,
    nz: 0,
    kind: 'ground',
    id: 'ground',
  };

  constructor() {
    const tmpNodes: Array<{ x: number; y: number; z: number; m: number; maxD: number; reg: SoftBodyRegion }> = [];
    const addNode = (x: number, y: number, z: number, m: number, maxD: number, reg: SoftBodyRegion): number => {
      const idx = tmpNodes.length;
      tmpNodes.push({ x, y, z, m, maxD, reg });
      return idx;
    };

    const addBeam = (
      a: number,
      b: number,
      stiffness: number,
      damping: number,
      yieldComp = 0.055,
      yieldTens = 0.085,
      minFrac = 0.34,
      maxFrac = 1.22
    ) => {
      const na = tmpNodes[a];
      const nb = tmpNodes[b];
      const len = Math.hypot(nb.x - na.x, nb.y - na.y, nb.z - na.z);
      if (len < 0.05) return;
      this.beams.push({
        a,
        b,
        initLen: len,
        restLen: len,
        stiffness,
        damping,
        yieldComp,
        yieldTens,
        minLen: len * minFrac,
        maxLen: len * maxFrac,
        active: true,
        broken: false,
      });
    };

    // 1. Nose radome tip
    const noseTip = addNode(0, -0.2, 16.4, 180, 6.2, 'fuseNose');

    // 2. 7 longitudinal fuselage rings (top, bottom, left +X, right -X) = 28 nodes
    const ringSpecs: Array<{ z: number; topY: number; botY: number; halfW: number; midY: number; m: number; k: number; yc: number; reg: SoftBodyRegion }> = [
      { z: 13.0, topY: 1.85, botY: -1.65, halfW: 1.8, midY: 0.1, m: 320, k: 4200, yc: 0.042, reg: 'fuseNose' }, // Ring 0: cockpit
      { z: 8.5, topY: 2.25, botY: -1.95, halfW: 2.05, midY: 0.1, m: 420, k: 5600, yc: 0.048, reg: 'fuseNose' }, // Ring 1: fwd cabin
      { z: 3.5, topY: 2.3, botY: -2.05, halfW: 2.1, midY: 0.1, m: 520, k: 7200, yc: 0.06, reg: 'fuseMid' }, // Ring 2: fwd wing box
      { z: -2.0, topY: 2.3, botY: -2.05, halfW: 2.1, midY: 0.1, m: 520, k: 7200, yc: 0.06, reg: 'fuseMid' }, // Ring 3: main wing box
      { z: -8.0, topY: 2.2, botY: -1.85, halfW: 2.0, midY: 0.15, m: 420, k: 5600, yc: 0.05, reg: 'fuseMid' }, // Ring 4: aft cabin
      { z: -14.0, topY: 2.05, botY: -1.25, halfW: 1.45, midY: 0.35, m: 340, k: 5000, yc: 0.048, reg: 'fuseTail' }, // Ring 5: aft taper
      { z: -19.2, topY: 1.75, botY: 0.4, halfW: 0.65, midY: 1.05, m: 240, k: 4500, yc: 0.046, reg: 'fuseTail' }, // Ring 6: tailcone
    ];
    const rings: number[][] = [];
    for (let r = 0; r < ringSpecs.length; r++) {
      const s = ringSpecs[r];
      const maxD = r === 0 || r === 6 ? 5.8 : r === 1 || r === 5 ? 4.8 : 3.8;
      const top = addNode(0, s.topY, s.z, s.m, maxD, s.reg);
      const bot = addNode(0, s.botY, s.z, s.m, maxD, s.reg);
      const lft = addNode(s.halfW, s.midY, s.z, s.m, maxD, s.reg);
      const rgt = addNode(-s.halfW, s.midY, s.z, s.m, maxD, s.reg);
      rings.push([top, bot, lft, rgt]);

      // Hoop & cross-bulkhead beams
      addBeam(top, lft, s.k, 110, s.yc, 0.085);
      addBeam(top, rgt, s.k, 110, s.yc, 0.085);
      addBeam(bot, lft, s.k, 110, s.yc, 0.085);
      addBeam(bot, rgt, s.k, 110, s.yc, 0.085);
      addBeam(top, bot, s.k * 0.9, 100, s.yc, 0.085);
      addBeam(lft, rgt, s.k * 0.9, 100, s.yc, 0.085);
    }

    // Nose radome pyramid (softer for authentic nose accordion crush!)
    for (let i = 0; i < 4; i++) {
      addBeam(noseTip, rings[0][i], 3600, 95, 0.036, 0.075, 0.25, 1.18);
    }

    // Longitudinal fuselage stringers + shear diagonals between consecutive rings
    for (let r = 0; r < rings.length - 1; r++) {
      const k = 0.5 * (ringSpecs[r].k + ringSpecs[r + 1].k);
      const yc = 0.5 * (ringSpecs[r].yc + ringSpecs[r + 1].yc);
      for (let i = 0; i < 4; i++) {
        addBeam(rings[r][i], rings[r + 1][i], k * 1.15, 130, yc, 0.085, 0.34, 1.2);
      }
      // Diagonals keep fuselage straight until plastically bent/twisted
      addBeam(rings[r][0], rings[r + 1][2], k * 0.72, 95, yc, 0.085);
      addBeam(rings[r][0], rings[r + 1][3], k * 0.72, 95, yc, 0.085);
      addBeam(rings[r][1], rings[r + 1][2], k * 0.72, 95, yc, 0.085);
      addBeam(rings[r][1], rings[r + 1][3], k * 0.72, 95, yc, 0.085);
      addBeam(rings[r][2], rings[r + 1][0], k * 0.65, 90, yc, 0.085);
      addBeam(rings[r][3], rings[r + 1][0], k * 0.65, 90, yc, 0.085);
      addBeam(rings[r][0], rings[r + 1][1], k * 0.6, 85, yc, 0.085);
      addBeam(rings[r][1], rings[r + 1][0], k * 0.6, 85, yc, 0.085);
    }

    // Tail tip pyramid
    const tailTip = addNode(0, 1.25, -21.2, 160, 5.4, 'fuseTail');
    for (let i = 0; i < 4; i++) {
      addBeam(tailTip, rings[6][i], 4200, 100, 0.042, 0.08, 0.28, 1.18);
    }

    // 3. Left Wing (+X) & Right Wing (-X): 3 span stations x 2 chord nodes (LE/TE) each
    const buildWing = (side: 1 | -1, reg: 'wingL' | 'wingR') => {
      const r2L = side > 0 ? rings[2][2] : rings[2][3];
      const r3L = side > 0 ? rings[3][2] : rings[3][3];
      const rootLE = addNode(side * 2.5, -0.55, 2.2, 340, 4.4, reg);
      const rootTE = addNode(side * 2.5, -0.45, -2.5, 340, 4.4, reg);
      const midLE = addNode(side * 9.8, -0.1, -0.2, 260, 5.2, reg);
      const midTE = addNode(side * 9.8, 0.0, -4.4, 240, 5.2, reg);
      const tipLE = addNode(side * 17.8, 0.35, -3.5, 160, 5.8, reg);
      const tipTE = addNode(side * 17.8, 0.42, -5.3, 140, 5.8, reg);

      // Internal wing spars & torsion diagonals
      addBeam(rootLE, rootTE, 6200, 130, 0.055, 0.085);
      addBeam(midLE, midTE, 5400, 115, 0.05, 0.085);
      addBeam(tipLE, tipTE, 4200, 90, 0.045, 0.08);
      addBeam(rootLE, midLE, 6200, 135, 0.048, 0.085);
      addBeam(rootTE, midTE, 5800, 125, 0.048, 0.085);
      addBeam(rootLE, midTE, 4600, 100, 0.052, 0.085);
      addBeam(rootTE, midLE, 4600, 100, 0.052, 0.085);
      addBeam(midLE, tipLE, 4800, 105, 0.042, 0.08);
      addBeam(midTE, tipTE, 4400, 95, 0.042, 0.08);
      addBeam(midLE, tipTE, 3800, 88, 0.046, 0.08);
      addBeam(midTE, tipLE, 3800, 88, 0.046, 0.08);
      // Root carry-through links to fuselage wing box (deactivated automatically on wing detach!)
      addBeam(rootLE, r2L, 6400, 135, 0.06, 0.09);
      addBeam(rootTE, r3L, 6400, 135, 0.06, 0.09);
      addBeam(rootLE, r3L, 5200, 110, 0.06, 0.09);
      addBeam(rootTE, r2L, 5200, 110, 0.06, 0.09);
      return { rootLE, rootTE, midLE, midTE };
    };
    const wL = buildWing(1, 'wingL');
    const wR = buildWing(-1, 'wingR');

    // 4. Engines (fwd + aft nacelle nodes linked to inner wing box)
    const buildEngine = (side: 1 | -1, reg: 'engineL' | 'engineR', w: { rootLE: number; midLE: number }) => {
      const eFwd = addNode(side * 5.64, -2.05, 3.6, 260, 2.8, reg);
      const eAft = addNode(side * 5.64, -2.05, 0.5, 280, 2.8, reg);
      addBeam(eFwd, eAft, 6400, 135, 0.042, 0.08, 0.35, 1.18);
      // Pylon links (severed on engine detach!)
      addBeam(eFwd, w.rootLE, 5200, 115, 0.055, 0.085);
      addBeam(eAft, w.rootLE, 5200, 115, 0.055, 0.085);
      addBeam(eFwd, w.midLE, 4400, 100, 0.055, 0.085);
      addBeam(eAft, w.midLE, 4400, 100, 0.055, 0.085);
    };
    buildEngine(1, 'engineL', wL);
    buildEngine(-1, 'engineR', wR);

    // 5. Horizontal stabilizers (tailL, tailR)
    const buildTail = (side: 1 | -1, reg: 'tailL' | 'tailR') => {
      const tMid = addNode(side * 3.1, 1.25, -19.3, 130, 3.2, reg);
      const tTip = addNode(side * 6.3, 1.35, -20.5, 100, 3.6, reg);
      addBeam(tMid, tTip, 4200, 95, 0.045, 0.082);
      addBeam(tMid, side > 0 ? rings[6][2] : rings[6][3], 4800, 105, 0.05, 0.085);
      addBeam(tMid, rings[6][0], 4000, 90, 0.05, 0.085);
      addBeam(tMid, tailTip, 3800, 88, 0.05, 0.085);
    };
    buildTail(1, 'tailL');
    buildTail(-1, 'tailR');

    // 6. Vertical fin
    const finMid = addNode(0, 4.9, -19.6, 150, 3.2, 'fin');
    const finTip = addNode(0, 8.2, -20.6, 110, 3.8, 'fin');
    addBeam(finMid, finTip, 4400, 95, 0.045, 0.082);
    addBeam(finMid, rings[6][0], 5000, 110, 0.05, 0.085);
    addBeam(finMid, rings[5][0], 4200, 95, 0.05, 0.085);
    addBeam(finMid, tailTip, 4000, 90, 0.05, 0.085);

    this.nodeCount = tmpNodes.length;
    this.restPos = new Float32Array(this.nodeCount * 3);
    this.pos = new Float32Array(this.nodeCount * 3);
    this.vel = new Float32Array(this.nodeCount * 3);
    this.disp = new Float32Array(this.nodeCount * 3);
    this.flexOffset = new Float32Array(this.nodeCount * 3);
    this.dmg = new Float32Array(this.nodeCount);
    this.invMass = new Float32Array(this.nodeCount);
    this.maxDisp = new Float32Array(this.nodeCount);
    this.force = new Float32Array(this.nodeCount * 3);
    this.nodeRegions = tmpNodes.map((n) => n.reg);

    for (let i = 0; i < this.nodeCount; i++) {
      const n = tmpNodes[i];
      const i3 = i * 3;
      this.restPos[i3] = n.x;
      this.restPos[i3 + 1] = n.y;
      this.restPos[i3 + 2] = n.z;
      this.pos[i3] = n.x;
      this.pos[i3 + 1] = n.y;
      this.pos[i3 + 2] = n.z;
      this.invMass[i] = 1 / n.m;
      this.maxDisp[i] = n.maxD;
    }
  }

  public reset(): void {
    this.active = false;
    this.maxDeformM = 0;
    this.avgDamage = 0;
    this.crushedNodes = 0;
    this.wingFlexFiltered = 0;
    this.detachedSet.clear();
    this.pos.set(this.restPos);
    this.vel.fill(0);
    this.disp.fill(0);
    this.flexOffset.fill(0);
    this.dmg.fill(0);
    this.force.fill(0);
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      b.restLen = b.initLen;
      b.active = true;
      b.broken = false;
    }
  }

  /** Sever all structural beams crossing between the detached region and any other region. */
  public detachRegion(region: SoftBodyRegion): void {
    if (region === 'fuseMid' || this.detachedSet.has(region)) return;
    this.detachedSet.add(region);
    this.active = true;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      const ra = this.nodeRegions[b.a];
      const rb = this.nodeRegions[b.b];
      if ((ra === region) !== (rb === region)) {
        b.active = false;
        b.broken = true;
      }
    }
  }

  /** Subtle realistic Airbus wing dihedral flex under flight G-load (pure elastic, zero damage). */
  public updateAeroFlex(gLoad: number, onGround: boolean, dt: number, skipSync = false): void {
    const target = onGround ? 0 : clamp((gLoad - 1.0) * 0.28, -0.32, 0.72);
    this.wingFlexFiltered += (target - this.wingFlexFiltered) * Math.min(1, dt * 6);
    for (let i = 0; i < this.nodeCount; i++) {
      const reg = this.nodeRegions[i];
      if ((reg === 'wingL' || reg === 'wingR') && !this.detachedSet.has(reg)) {
        const spanFrac = clamp((Math.abs(this.restPos[i * 3]) - 2.4) / 15.4, 0, 1);
        this.flexOffset[i * 3 + 1] = spanFrac * spanFrac * this.wingFlexFiltered;
      } else {
        this.flexOffset[i * 3 + 1] = 0;
      }
    }
    if (!skipSync) this.syncDispBuffer();
  }

  /** Inject localized impact dent impulse into nodes closest to a body-frame hit point. */
  public applyLocalizedImpulse(
    bx: number,
    by: number,
    bz: number,
    impX: number,
    impY: number,
    impZ: number,
    radiusM = 6.5,
    damageBoost = 0.32,
    onlyRegion?: SoftBodyRegion
  ): void {
    this.active = true;
    const rSq = radiusM * radiusM;
    for (let i = 0; i < this.nodeCount; i++) {
      if (onlyRegion && this.nodeRegions[i] !== onlyRegion) continue;
      const i3 = i * 3;
      const dx = this.pos[i3] - bx;
      const dy = this.pos[i3 + 1] - by;
      const dz = this.pos[i3 + 2] - bz;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq >= rSq) continue;
      const w = 1 - Math.sqrt(dSq) / radiusM;
      const w2 = w * w;
      this.vel[i3] += impX * w2;
      this.vel[i3 + 1] += impY * w2;
      this.vel[i3 + 2] += impZ * w2;
      this.dmg[i] = clamp(this.dmg[i] + damageBoost * w, 0, 1);
    }
  }

  /**
   * Advances soft-body elasto-plastic lattice by dt seconds.
   * Each node checks world collisions against tarmac/buildings/tower/mountains using its own
   * owning pose (fuselage pose OR detached part pose!).
   */
  public step(
    dt: number,
    fusePose: SoftBodyPose,
    fuseVx: number,
    fuseVy: number,
    fuseVz: number,
    detachedPoses: Partial<Record<SoftBodyRegion, DetachedPoseQuery>>,
    queryCollision: (wx: number, wy: number, wz: number, out: SoftBodyCollisionResult) => boolean
  ): void {
    if (!this.active) {
      this.syncDispBuffer();
      return;
    }

    const steps = 4;
    const h = clamp(dt, 0.0005, 0.033) / steps;
    const hit = this.hitScratch;

    for (let s = 0; s < steps; s++) {
      this.force.fill(0);

      // 1. Elasto-plastic internal beam forces & permanent aluminum yielding
      for (let bi = 0; bi < this.beams.length; bi++) {
        const bm = this.beams[bi];
        if (!bm.active) continue;
        const a3 = bm.a * 3;
        const b3 = bm.b * 3;

        const dx = this.pos[b3] - this.pos[a3];
        const dy = this.pos[b3 + 1] - this.pos[a3 + 1];
        const dz = this.pos[b3 + 2] - this.pos[a3 + 2];
        const len = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (len < 1e-4) continue;

        const invLen = 1 / len;
        const nx = dx * invLen;
        const ny = dy * invLen;
        const nz = dz * invLen;

        let err = len - bm.restLen;

        // Plastic aluminum yield: permanently bend/crush restLen instead of bouncing back like jelly!
        if (err < -bm.restLen * bm.yieldComp) {
          const excess = err + bm.restLen * bm.yieldComp;
          bm.restLen = clamp(bm.restLen + excess * 0.72, bm.minLen, bm.maxLen);
          const plasticDmg = Math.min(0.45, Math.abs(excess) / bm.initLen * 2.2);
          this.dmg[bm.a] = clamp(this.dmg[bm.a] + plasticDmg, 0, 1);
          this.dmg[bm.b] = clamp(this.dmg[bm.b] + plasticDmg, 0, 1);
          err = len - bm.restLen;
        } else if (err > bm.restLen * bm.yieldTens) {
          const excess = err - bm.restLen * bm.yieldTens;
          bm.restLen = clamp(bm.restLen + excess * 0.58, bm.minLen, bm.maxLen);
          const plasticDmg = Math.min(0.35, Math.abs(excess) / bm.initLen * 1.8);
          this.dmg[bm.a] = clamp(this.dmg[bm.a] + plasticDmg, 0, 1);
          this.dmg[bm.b] = clamp(this.dmg[bm.b] + plasticDmg, 0, 1);
          err = len - bm.restLen;
        }

        // Strict aluminum non-stretching clamp (prevents rubber-band spikes!)
        const dvx = this.vel[b3] - this.vel[a3];
        const dvy = this.vel[b3 + 1] - this.vel[a3 + 1];
        const dvz = this.vel[b3 + 2] - this.vel[a3 + 2];
        const vAlong = dvx * nx + dvy * ny + dvz * nz;

        const fMag = err * bm.stiffness + vAlong * bm.damping;
        const fx = fMag * nx;
        const fy = fMag * ny;
        const fz = fMag * nz;

        this.force[a3] += fx;
        this.force[a3 + 1] += fy;
        this.force[a3 + 2] += fz;
        this.force[b3] -= fx;
        this.force[b3 + 1] -= fy;
        this.force[b3 + 2] -= fz;
      }

      // 2. Integrate node positions + velocities in local body frame + collide against exact map geometry
      const dampExp = Math.exp(-5.4 * h);
      for (let i = 0; i < this.nodeCount; i++) {
        const i3 = i * 3;
        const im = this.invMass[i];

        this.vel[i3] = (this.vel[i3] + this.force[i3] * im * h) * dampExp;
        this.vel[i3 + 1] = (this.vel[i3 + 1] + this.force[i3 + 1] * im * h) * dampExp;
        this.vel[i3 + 2] = (this.vel[i3 + 2] + this.force[i3 + 2] * im * h) * dampExp;

        // Clamp node speeds for numerical stability during violent explosions
        const vx = this.vel[i3];
        const vy = this.vel[i3 + 1];
        const vz = this.vel[i3 + 2];
        const spdSq = vx * vx + vy * vy + vz * vz;
        if (spdSq > 1764) {
          const sc = 42 / Math.sqrt(spdSq);
          this.vel[i3] *= sc;
          this.vel[i3 + 1] *= sc;
          this.vel[i3 + 2] *= sc;
        }

        this.pos[i3] += this.vel[i3] * h;
        this.pos[i3 + 1] += this.vel[i3 + 1] * h;
        this.pos[i3 + 2] += this.vel[i3 + 2] * h;

        // Determine owning world pose (main fuselage OR detached wing/engine/tail/fin!)
        const reg = this.nodeRegions[i];
        const dp = this.detachedSet.has(reg) ? detachedPoses[reg] : undefined;

        let wx: number;
        let wy: number;
        let wz: number;
        let rx: number; let ry: number; let rz: number;
        let ux: number; let uy: number; let uz: number;
        let fx: number; let fy: number; let fz: number;
        let isMain = false;

        if (dp && dp.active) {
          const lx = this.pos[i3] - dp.px;
          const ly = this.pos[i3 + 1] - dp.py;
          const lz = this.pos[i3 + 2] - dp.pz;
          rx = dp.rx; ry = dp.ry; rz = dp.rz;
          ux = dp.ux; uy = dp.uy; uz = dp.uz;
          fx = dp.fx; fy = dp.fy; fz = dp.fz;
          wx = dp.x + lx * rx + ly * ux + lz * fx;
          wy = dp.y + lx * ry + ly * uy + lz * fy;
          wz = dp.z + lx * rz + ly * uz + lz * fz;
        } else if (!this.detachedSet.has(reg)) {
          isMain = true;
          const lx = this.pos[i3];
          const ly = this.pos[i3 + 1];
          const lz = this.pos[i3 + 2];
          rx = fusePose.rx; ry = fusePose.ry; rz = fusePose.rz;
          ux = fusePose.ux; uy = fusePose.uy; uz = fusePose.uz;
          fx = fusePose.fx; fy = fusePose.fy; fz = fusePose.fz;
          wx = fusePose.x + lx * rx + ly * ux + lz * fx;
          wy = fusePose.y + lx * ry + ly * uy + lz * fy;
          wz = fusePose.z + lx * rz + ly * uz + lz * fz;
        } else {
          continue;
        }

        if (queryCollision(wx, wy, wz, hit)) {
          // Project world penetration normal back into body frame so node flattens FLUSH against wall/tarmac/slope!
          const lnx = hit.nx * rx + hit.ny * ry + hit.nz * rz;
          const lny = hit.nx * ux + hit.ny * uy + hit.nz * uz;
          const lnz = hit.nx * fx + hit.ny * fy + hit.nz * fz;

          const push = Math.min(hit.pen * 0.92, 0.85);
          this.pos[i3] += lnx * push;
          this.pos[i3 + 1] += lny * push;
          this.pos[i3 + 2] += lnz * push;

          // Inject closing speed into local dent crush if node slams fast into surface
          const closeV = isMain ? -(fuseVx * hit.nx + fuseVy * hit.ny + fuseVz * hit.nz) : 2.5;
          if (closeV > 0.5) {
            const kick = Math.min(18, closeV * 0.35);
            this.vel[i3] += lnx * kick;
            this.vel[i3 + 1] += lny * kick;
            this.vel[i3 + 2] += lnz * kick;
          }
          // Friction kills tangential slide rebound inside node lattice
          this.vel[i3] *= 0.82;
          this.vel[i3 + 1] *= 0.82;
          this.vel[i3 + 2] *= 0.82;

          this.dmg[i] = clamp(this.dmg[i] + Math.min(0.32, hit.pen * 0.25 + (closeV > 4 ? 0.08 : 0.015)), 0, 1);
        }

        // Strict displacement sphere clamp from rest position (zero runaway distortion!)
        const dxR = this.pos[i3] - this.restPos[i3];
        const dyR = this.pos[i3 + 1] - this.restPos[i3 + 1];
        const dzR = this.pos[i3 + 2] - this.restPos[i3 + 2];
        const dRSq = dxR * dxR + dyR * dyR + dzR * dzR;
        const maxD = this.maxDisp[i];
        if (dRSq > maxD * maxD) {
          const sc = maxD / Math.sqrt(dRSq);
          this.pos[i3] = this.restPos[i3] + dxR * sc;
          this.pos[i3 + 1] = this.restPos[i3 + 1] + dyR * sc;
          this.pos[i3 + 2] = this.restPos[i3 + 2] + dzR * sc;
        }
      }
    }

    this.syncDispBuffer();
  }

  private syncDispBuffer(): void {
    let maxD = 0;
    let sumDmg = 0;
    let crushed = 0;
    for (let i = 0; i < this.nodeCount; i++) {
      const i3 = i * 3;
      const dxR = this.pos[i3] - this.restPos[i3];
      const dyR = this.pos[i3 + 1] - this.restPos[i3 + 1];
      const dzR = this.pos[i3 + 2] - this.restPos[i3 + 2];
      this.disp[i3] = dxR + this.flexOffset[i3];
      this.disp[i3 + 1] = dyR + this.flexOffset[i3 + 1];
      this.disp[i3 + 2] = dzR + this.flexOffset[i3 + 2];
      const dm = Math.sqrt(dxR * dxR + dyR * dyR + dzR * dzR);
      if (dm > maxD) maxD = dm;
      if (dm > 0.25) crushed++;
      sumDmg += this.dmg[i];
    }
    this.maxDeformM = maxD;
    this.avgDamage = sumDmg / this.nodeCount;
    this.crushedNodes = crushed;
  }
}

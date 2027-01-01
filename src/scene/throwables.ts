/**
 * Throwable PBR props (wheel, rock, barrel, crate, cone) — pure physics,
 * no THREE/DOM, so headless tests run the exact code the controller uses.
 *
 * Bodies are sphere-colliders with an orientation quaternion for rolling /
 * tumbling visuals. Ground contact uses an orientation-aware support
 * height (a wheel resting on its side sits lower than one standing up, a
 * barrel on its side rolls, a crate rests on a face). Car contact is
 * sphere-vs-cage-nodes: impulses are distributed over the nodes inside the
 * sphere with distance falloff, so a rock dents the hood through the real
 * beam solver instead of teleporting one node.
 */

export type ThrowableKind = 'wheel' | 'rock' | 'barrel' | 'crate' | 'cone';

export interface ThrowableSpec {
  kind: ThrowableKind;
  label: string;
  /** Collision sphere radius (m). */
  radius: number;
  massKg: number;
  /** Ground bounce restitution. */
  restitution: number;
  /** Car-body bounce restitution. */
  carRestitution: number;
  /** Ground friction coefficient (rolling objects keep rolling). */
  friction: number;
  /** Rolling resistance (1/s velocity decay while grounded & rolling). */
  rollingResistance: number;
  /** Inertia factor I = k·m·r². */
  inertiaK: number;
  /** True for bodies that roll credibly (wheel/rock/barrel on side). */
  rolls: boolean;
}

export const THROWABLE_SPECS: Record<ThrowableKind, ThrowableSpec> = {
  wheel: {
    kind: 'wheel', label: 'Roue', radius: 0.34, massKg: 18,
    restitution: 0.38, carRestitution: 0.28, friction: 0.95,
    rollingResistance: 0.22, inertiaK: 0.55, rolls: true,
  },
  rock: {
    kind: 'rock', label: 'Pierre', radius: 0.27, massKg: 30,
    restitution: 0.16, carRestitution: 0.12, friction: 0.85,
    rollingResistance: 0.8, inertiaK: 0.4, rolls: true,
  },
  barrel: {
    kind: 'barrel', label: 'Baril', radius: 0.34, massKg: 22,
    restitution: 0.3, carRestitution: 0.22, friction: 0.7,
    rollingResistance: 0.45, inertiaK: 0.6, rolls: true,
  },
  crate: {
    kind: 'crate', label: 'Caisse', radius: 0.36, massKg: 14,
    restitution: 0.22, carRestitution: 0.18, friction: 0.8,
    rollingResistance: 1.4, inertiaK: 0.65, rolls: false,
  },
  cone: {
    kind: 'cone', label: 'Cône', radius: 0.24, massKg: 4,
    restitution: 0.34, carRestitution: 0.3, friction: 0.75,
    rollingResistance: 1.1, inertiaK: 0.5, rolls: false,
  },
};

export const THROWABLE_KINDS: ThrowableKind[] = ['wheel', 'rock', 'barrel', 'crate', 'cone'];

/** Perf-safe cap on simultaneously simulated props. */
export const MAX_THROWABLES = 12;

export interface ThrowableBody {
  id: number;
  kind: ThrowableKind;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  /** Orientation quaternion (x,y,z,w). */
  qx: number; qy: number; qz: number; qw: number;
  /** Angular velocity (rad/s). */
  wx: number; wy: number; wz: number;
  sleeping: boolean;
  sleepTimer: number;
  grounded: boolean;
  ageSec: number;
}

let nextThrowableId = 1;

export function createThrowable(
  kind: ThrowableKind,
  pos: { x: number; y: number; z: number },
  vel: { x: number; y: number; z: number },
  angVel: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 }
): ThrowableBody {
  return {
    id: nextThrowableId++,
    kind,
    x: pos.x, y: pos.y, z: pos.z,
    vx: vel.x, vy: vel.y, vz: vel.z,
    qx: 0, qy: 0, qz: 0, qw: 1,
    wx: angVel.x, wy: angVel.y, wz: angVel.z,
    sleeping: false,
    sleepTimer: 0,
    grounded: false,
    ageSec: 0,
  };
}

/** Rotate a local axis by the body quaternion. */
function rotateAxis(b: ThrowableBody, ax: number, ay: number, az: number) {
  const { qx, qy, qz, qw } = b;
  // v' = v + 2·q_xyz × (q_xyz × v + w·v)
  const cx = qy * az - qz * ay + qw * ax;
  const cy = qz * ax - qx * az + qw * ay;
  const cz = qx * ay - qy * ax + qw * az;
  return {
    x: ax + 2 * (qy * cz - qz * cy),
    y: ay + 2 * (qz * cx - qx * cz),
    z: az + 2 * (qx * cy - qy * cx),
  };
}

/**
 * Height of the body centre above the ground when resting, from its
 * orientation. Wheel local axle = X, barrel/cone local axis = Y, crate
 * half-extents 0.275 m.
 */
export function supportHeight(b: ThrowableBody): number {
  const spec = THROWABLE_SPECS[b.kind];
  switch (b.kind) {
    case 'wheel': {
      const axle = rotateAxis(b, 1, 0, 0);
      const upDot = Math.min(1, Math.abs(axle.y));
      return spec.radius * Math.sqrt(Math.max(0, 1 - upDot * upDot)) + 0.12 * upDot;
    }
    case 'barrel': {
      const axis = rotateAxis(b, 0, 1, 0);
      const upDot = Math.min(1, Math.abs(axis.y));
      return 0.44 * upDot + 0.3 * Math.sqrt(Math.max(0, 1 - upDot * upDot));
    }
    case 'crate': {
      const ax = rotateAxis(b, 1, 0, 0);
      const ay = rotateAxis(b, 0, 1, 0);
      const az = rotateAxis(b, 0, 0, 1);
      return 0.275 * (Math.abs(ax.y) + Math.abs(ay.y) + Math.abs(az.y));
    }
    case 'cone': {
      const axis = rotateAxis(b, 0, 1, 0);
      return 0.16 + 0.14 * Math.abs(axis.y);
    }
    default:
      return spec.radius * 0.92;
  }
}

export interface CarContactNode {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  mass: number;
  damage: number;
  abrasion: number;
}

export interface ThrowableEnv {
  groundY: (x: number, z: number) => number;
  /** Cage nodes to collide with, or null (e.g. during crash launch). */
  carNodes: readonly CarContactNode[] | null;
  onCarContact?: (body: ThrowableBody, intensity01: number, x: number, y: number, z: number) => void;
}

const GRAVITY = 9.81;

function integrateOrientation(b: ThrowableBody, h: number): void {
  const { wx, wy, wz } = b;
  const wLen = Math.hypot(wx, wy, wz);
  if (wLen < 1e-6) return;
  const half = 0.5 * h;
  const dqX = half * (wx * b.qw + wy * b.qz - wz * b.qy);
  const dqY = half * (-wx * b.qz + wy * b.qw + wz * b.qx);
  const dqZ = half * (wx * b.qy - wy * b.qx + wz * b.qw);
  const dqW = half * (-wx * b.qx - wy * b.qy - wz * b.qz);
  b.qx += dqX; b.qy += dqY; b.qz += dqZ; b.qw += dqW;
  const len = Math.hypot(b.qx, b.qy, b.qz, b.qw) || 1;
  b.qx /= len; b.qy /= len; b.qz /= len; b.qw /= len;
}

function stepBody(b: ThrowableBody, h: number, env: ThrowableEnv): void {
  const spec = THROWABLE_SPECS[b.kind];
  b.ageSec += h;

  // --- car contact (checked even while sleeping: a car can hit a prop) ---
  let carContact = false;
  if (env.carNodes) {
    const reach = spec.radius + 0.3;
    const reachSq = reach * reach;
    // Collect contacts first so the impulse distribution is stable.
    let sumW = 0;
    let nx = 0, ny = 0, nz = 0;
    let maxPen = 0;
    const contacts: Array<{ n: CarContactNode; w: number; pen: number; ux: number; uy: number; uz: number }> = [];
    for (const n of env.carNodes) {
      const dx = b.x - n.x;
      const dy = b.y - n.y;
      const dz = b.z - n.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq >= reachSq || dSq < 1e-10) continue;
      const d = Math.sqrt(dSq);
      const pen = reach - d;
      const w = pen / reach;
      contacts.push({ n, w, pen, ux: dx / d, uy: dy / d, uz: dz / d });
      sumW += w;
      nx += (dx / d) * w;
      ny += (dy / d) * w;
      nz += (dz / d) * w;
      if (pen > maxPen) maxPen = pen;
    }
    if (contacts.length > 0 && sumW > 0) {
      carContact = true;
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nx /= nLen; ny /= nLen; nz /= nLen;
      // Average node velocity along the contact normal.
      let nodeVn = 0;
      for (const c of contacts) {
        nodeVn += ((c.n.vx * nx + c.n.vy * ny + c.n.vz * nz) * c.w) / sumW;
      }
      const bodyVn = b.vx * nx + b.vy * ny + b.vz * nz;
      const relVn = bodyVn - nodeVn;
      if (b.sleeping && Math.abs(relVn) < 1.2) {
        carContact = false; // resting touch, stay asleep
      } else {
        b.sleeping = false;
        b.sleepTimer = 0;
        if (relVn < 0) {
          // Impulse for the body against an effective cage mass that grows
          // with the number of engaged nodes (hood skin vs cabin cage).
          const effNodeMass = 14 + contacts.length * 5;
          const j =
            (-(1 + spec.carRestitution) * relVn) /
            (1 / spec.massKg + 1 / effNodeMass);
          b.vx += (j / spec.massKg) * nx;
          b.vy += (j / spec.massKg) * ny;
          b.vz += (j / spec.massKg) * nz;
          // Distribute the opposite impulse over engaged nodes, capped per
          // node so one light skin node is never catapulted into a sheet.
          const impact01 = Math.min(1, Math.abs(relVn) / 16);
          for (const c of contacts) {
            const share = c.w / sumW;
            let dvx = (-j * share * nx) / c.n.mass;
            let dvy = (-j * share * ny) / c.n.mass;
            let dvz = (-j * share * nz) / c.n.mass;
            const dvMag = Math.hypot(dvx, dvy, dvz);
            const dvCap = 8.0;
            if (dvMag > dvCap) {
              const s = dvCap / dvMag;
              dvx *= s; dvy *= s; dvz *= s;
            }
            c.n.vx += dvx;
            c.n.vy += dvy;
            c.n.vz += dvz;
            if (impact01 > 0.12) {
              c.n.damage = Math.min(1, c.n.damage + impact01 * share * 0.55);
              c.n.abrasion = Math.min(1, c.n.abrasion + impact01 * share * 0.4);
            }
          }
          // Tangential friction drags the prop across the panel + spins it.
          const tx = b.vx - (b.vx * nx + b.vy * ny + b.vz * nz) * nx;
          const ty = b.vy - (b.vx * nx + b.vy * ny + b.vz * nz) * ny;
          const tz = b.vz - (b.vx * nx + b.vy * ny + b.vz * nz) * nz;
          const fric = Math.min(0.35, spec.friction * 0.3);
          b.vx -= tx * fric;
          b.vy -= ty * fric;
          b.vz -= tz * fric;
          b.wx += (ny * tz - nz * ty) * 0.35;
          b.wy += (nz * tx - nx * tz) * 0.35;
          b.wz += (nx * ty - ny * tx) * 0.35;
          if (relVn < -1.5) {
            env.onCarContact?.(b, impact01, b.x - nx * spec.radius, b.y - ny * spec.radius, b.z - nz * spec.radius);
          }
        }
        // Positional contact: body de-penetrates, engaged nodes are pushed
        // into the panel proportionally to penetration (MDB-honeycomb
        // style) so the beam solver yields plastically — an impulse alone
        // only rang the hood by ~1 cm. Per-substep node push is capped.
        for (const c of contacts) {
          const nodePush = Math.min(0.03 * Math.min(1, h * 240), c.pen * 0.6 * c.w);
          c.n.x -= c.ux * nodePush;
          c.n.y -= c.uy * nodePush;
          c.n.z -= c.uz * nodePush;
        }
        const push = Math.min(maxPen, 0.02 * Math.min(1, h * 240));
        b.x += nx * push;
        b.y += ny * push;
        b.z += nz * push;
      }
    }
  }
  if (b.sleeping) return;

  // --- gravity + integrate ---
  b.vy -= GRAVITY * h;
  // Mild air drag.
  const dragK = Math.exp(-0.06 * h);
  b.vx *= dragK; b.vy *= dragK; b.vz *= dragK;
  b.x += b.vx * h;
  b.y += b.vy * h;
  b.z += b.vz * h;
  integrateOrientation(b, h);

  // --- ground ---
  const gy = env.groundY(b.x, b.z);
  const restY = gy + supportHeight(b);
  b.grounded = false;
  if (b.y <= restY) {
    b.y = restY;
    b.grounded = true;
    if (b.vy < 0) {
      const impactSpeed = -b.vy;
      b.vy = impactSpeed > 1.1 ? impactSpeed * spec.restitution : 0;
      if (impactSpeed > 2.2) {
        // Bounce scrubs some horizontal speed + adds tumble.
        const scrub = 1 - Math.min(0.3, spec.friction * 0.22);
        b.vx *= scrub;
        b.vz *= scrub;
        b.wx += b.vz * 0.22;
        b.wz -= b.vx * 0.22;
      }
    }
    // Contact-point friction: drive angular velocity toward true rolling
    // (ω = up × v / r) for round bodies, damp tumble for boxy ones.
    const r = Math.max(0.12, supportHeight(b));
    if (spec.rolls) {
      const targetWx = b.vz / r;
      const targetWz = -b.vx / r;
      const blend = 1 - Math.exp(-(2 + spec.friction * 7) * h);
      b.wx += (targetWx - b.wx) * blend;
      b.wz += (targetWz - b.wz) * blend;
      b.wy *= Math.exp(-2.2 * h);
      const rr = Math.exp(-spec.rollingResistance * h);
      b.vx *= rr;
      b.vz *= rr;
    } else {
      const fricDecay = Math.exp(-(1.5 + spec.friction * 4.5) * h);
      b.vx *= fricDecay;
      b.vz *= fricDecay;
      b.wx *= Math.exp(-4.5 * h);
      b.wy *= Math.exp(-4.5 * h);
      b.wz *= Math.exp(-4.5 * h);
    }
    if (carContact) {
      // Resting against the car: don't sleep while the solver pushes back.
      b.sleepTimer = 0;
    }
  } else {
    b.sleepTimer = 0;
  }

  // --- sleep ---
  const speed = Math.hypot(b.vx, b.vy, b.vz);
  const angSpeed = Math.hypot(b.wx, b.wy, b.wz);
  if ((b.grounded || carContact) && speed < 0.16 && angSpeed < 0.45 && Math.abs(b.vy) < 0.05) {
    b.sleepTimer += h;
    if (b.sleepTimer > 0.45) {
      b.sleeping = true;
      b.vx = 0; b.vy = 0; b.vz = 0;
      b.wx = 0; b.wy = 0; b.wz = 0;
    }
  } else if (!b.grounded) {
    b.sleepTimer = 0;
  }
}

/**
 * Advance all bodies with fixed substeps (≤1/240 s) so a 28 m/s rock cannot
 * tunnel through the cage between frames.
 */
export function stepThrowables(
  bodies: readonly ThrowableBody[],
  dt: number,
  env: ThrowableEnv
): void {
  if (dt <= 0 || bodies.length === 0) return;
  const substeps = Math.max(1, Math.min(32, Math.ceil(dt / (1 / 240))));
  const h = dt / substeps;
  for (let s = 0; s < substeps; s++) {
    for (const b of bodies) stepBody(b, h, env);
  }
}

/** Throw speed (m/s) for a 0..1 power charge. */
export function throwSpeedForPower(power01: number): number {
  const p = Math.max(0, Math.min(1, power01));
  return 6 + 22 * p;
}


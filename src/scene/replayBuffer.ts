/**
 * Crash replay ring buffer.
 *
 * Records the last ~15 s of live driving/crash at 30 Hz so Hugo can press
 * Replay after any crash and watch the approach + impact + deformation
 * again, then return to the exact live state (the live physics is never
 * touched by playback; the controller snapshots/restores node positions).
 *
 * Storage is fully preallocated: one Float32Array for cage node positions,
 * one for nearby traffic poses, plus small per-frame meta arrays. Recording
 * a frame is a flat copy into the ring — zero allocation per frame.
 */

export const REPLAY_SAMPLE_HZ = 30;
export const REPLAY_DURATION_SEC = 15;
export const REPLAY_CAPACITY_FRAMES = REPLAY_SAMPLE_HZ * REPLAY_DURATION_SEC; // 450
export const REPLAY_MAX_TRAFFIC = 16;
/** Per traffic car: id, x, y, z, yaw, pitch, roll, hazardsOn(0/1) */
export const REPLAY_TRAFFIC_STRIDE = 8;

/**
 * Per-frame visual state channel (flat Float32 layout). Recording only the
 * cage nodes was not a faithful replay (Hugo 2026-12-24: wheels frozen,
 * debris already on the ground, car already deformed at replay start):
 * wheel spin/steer, detached panels, rigid anchors, instanced debris and
 * the driven damage state all live outside the node positions, so they are
 * recorded explicitly here.
 *
 * Layout:
 *  wheels   4 x [x,y,z, qx,qy,qz,qw, spinRad, visible, detached]
 *  damage   26 x [windshield, headlight, bodyCrush, fire, smoke,
 *                 airbagFront, airbagSide, braking, reversing, steerRad,
 *                 glassMask, hood, doorL, doorR, trunk, splitActive,
 *                 splitZ, rearOX, rearOY, rearOZ, rearPitch, rearYaw,
 *                 rearRoll, impacted, spoilerLift01, spoilerAngleDeg]
 *  anchors  8 x [x,y,z, rx,ry,rz, detached, present]
 *  detached 16 x [groupCode, cx,cy,cz, rx,ry,rz, present]
 *  debris   96 x [pool, index, x,y,z, rx,ry,rz, sx,sy,sz] (pool -1 = empty)
 */
export const REPLAY_WHEEL_OFFSET = 0;
export const REPLAY_WHEEL_STRIDE = 10;
export const REPLAY_DAMAGE_OFFSET = 40;
// 26 base slots + 9 low-obstacle trio slots (side trolley x/z/crush/
// spin, offset trolley offsetZ/crush/spin/bend, wall crush).
export const REPLAY_DAMAGE_STRIDE = 35;
export const REPLAY_ANCHOR_OFFSET = REPLAY_DAMAGE_OFFSET + REPLAY_DAMAGE_STRIDE;
export const REPLAY_MAX_ANCHORS = 8;
export const REPLAY_ANCHOR_STRIDE = 8;
export const REPLAY_DETACHED_OFFSET = REPLAY_ANCHOR_OFFSET + REPLAY_MAX_ANCHORS * REPLAY_ANCHOR_STRIDE;
export const REPLAY_MAX_DETACHED = 16;
export const REPLAY_DETACHED_STRIDE = 8;
export const REPLAY_DEBRIS_OFFSET =
  REPLAY_DETACHED_OFFSET + REPLAY_MAX_DETACHED * REPLAY_DETACHED_STRIDE;
export const REPLAY_MAX_DEBRIS = 96;
export const REPLAY_DEBRIS_STRIDE = 11;
export const REPLAY_VISUAL_STRIDE =
  REPLAY_DEBRIS_OFFSET + REPLAY_MAX_DEBRIS * REPLAY_DEBRIS_STRIDE;

export interface ReplayFrameMeta {
  timeSec: number;
  hazardsOn: boolean;
  speedKmh: number;
  rpm: number;
  trafficCount: number;
  impacted: boolean;
}

export class ReplayRingBuffer {
  readonly nodeCount: number;
  readonly capacity: number;
  private readonly nodeData: Float32Array;
  private readonly trafficData: Float32Array;
  private readonly times: Float64Array;
  private readonly hazards: Uint8Array;
  private readonly speeds: Float32Array;
  private readonly rpms: Float32Array;
  private readonly trafficCounts: Uint8Array;
  private readonly visualData: Float32Array;
  private readonly nodeStateData: Float32Array;
  private readonly impactedFlags: Uint8Array;
  private head = 0; // next write slot
  private count = 0;

  constructor(nodeCount: number, capacity: number = REPLAY_CAPACITY_FRAMES) {
    this.nodeCount = nodeCount;
    this.capacity = capacity;
    this.nodeData = new Float32Array(capacity * nodeCount * 3);
    this.trafficData = new Float32Array(capacity * REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
    this.times = new Float64Array(capacity);
    this.hazards = new Uint8Array(capacity);
    this.speeds = new Float32Array(capacity);
    this.rpms = new Float32Array(capacity);
    this.trafficCounts = new Uint8Array(capacity);
    this.visualData = new Float32Array(capacity * REPLAY_VISUAL_STRIDE);
    // Per-node [damage, bend, abrasion]: paint/glass damage shading is driven
    // by live node damage fields, not positions, so it must rewind too.
    this.nodeStateData = new Float32Array(capacity * nodeCount * 3);
    this.impactedFlags = new Uint8Array(capacity);
  }

  get frameCount(): number {
    return this.count;
  }

  /** Bytes held by the preallocated ring (for reporting / budget checks). */
  get byteSize(): number {
    return (
      this.nodeData.byteLength +
      this.trafficData.byteLength +
      this.times.byteLength +
      this.hazards.byteLength +
      this.speeds.byteLength +
      this.rpms.byteLength +
      this.trafficCounts.byteLength +
      this.visualData.byteLength +
      this.nodeStateData.byteLength +
      this.impactedFlags.byteLength
    );
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  private slotOf(frameIndex: number): number {
    // frameIndex 0 = oldest retained frame
    const start = (this.head - this.count + this.capacity) % this.capacity;
    return (start + frameIndex) % this.capacity;
  }

  /**
   * Append one frame. `nodePositions` is nodeCount*3 (x,y,z per cage node),
   * `traffic` is trafficCount*REPLAY_TRAFFIC_STRIDE (may be null/empty).
   */
  push(
    timeSec: number,
    nodePositions: Float32Array,
    traffic: Float32Array | null,
    trafficCount: number,
    hazardsOn: boolean,
    speedKmh: number,
    rpm: number,
    visual?: Float32Array | null,
    nodeState?: Float32Array | null,
    impacted = false
  ): void {
    const slot = this.head;
    this.nodeData.set(
      nodePositions.subarray(0, this.nodeCount * 3),
      slot * this.nodeCount * 3
    );
    const tc = Math.max(0, Math.min(REPLAY_MAX_TRAFFIC, trafficCount));
    if (traffic && tc > 0) {
      this.trafficData.set(
        traffic.subarray(0, tc * REPLAY_TRAFFIC_STRIDE),
        slot * REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE
      );
    }
    this.times[slot] = timeSec;
    this.hazards[slot] = hazardsOn ? 1 : 0;
    this.speeds[slot] = speedKmh;
    this.rpms[slot] = rpm;
    this.trafficCounts[slot] = tc;
    const vBase = slot * REPLAY_VISUAL_STRIDE;
    if (visual) {
      this.visualData.set(visual.subarray(0, REPLAY_VISUAL_STRIDE), vBase);
    } else {
      this.visualData.fill(0, vBase, vBase + REPLAY_VISUAL_STRIDE);
      for (let d = 0; d < REPLAY_MAX_DEBRIS; d++) {
        this.visualData[vBase + REPLAY_DEBRIS_OFFSET + d * REPLAY_DEBRIS_STRIDE] = -1;
      }
    }
    const nsStride = this.nodeCount * 3;
    if (nodeState) {
      this.nodeStateData.set(nodeState.subarray(0, nsStride), slot * nsStride);
    } else {
      this.nodeStateData.fill(0, slot * nsStride, slot * nsStride + nsStride);
    }
    this.impactedFlags[slot] = impacted ? 1 : 0;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  /** Recorded span in seconds (0 when fewer than 2 frames). */
  durationSec(): number {
    if (this.count < 2) return 0;
    return this.times[this.slotOf(this.count - 1)] - this.times[this.slotOf(0)];
  }

  startTimeSec(): number {
    return this.count > 0 ? this.times[this.slotOf(0)] : 0;
  }

  endTimeSec(): number {
    return this.count > 0 ? this.times[this.slotOf(this.count - 1)] : 0;
  }

  /** Recorded time of the first impacted frame, or -1 when none. */
  firstImpactTimeSec(): number {
    for (let i = 0; i < this.count; i++) {
      const slot = this.slotOf(i);
      if (this.impactedFlags[slot] === 1) return this.times[slot];
    }
    return -1;
  }

  /**
   * Where playback should start: a few seconds of intact approach before
   * the first impact when one is recorded, else the oldest frame. This
   * keeps the approach in frame even when Hugo presses Replay a while
   * after the crash (recording also freezes once the wreck settles).
   */
  replayStartTimeSec(approachSec = 6): number {
    const impact = this.firstImpactTimeSec();
    if (impact < 0) return this.startTimeSec();
    return Math.max(this.startTimeSec(), impact - approachSec);
  }

  /**
   * Sample the recording at absolute recorded time `timeSec` (clamped to the
   * retained span), interpolating node positions and traffic poses between
   * the two bracketing frames. Writes into caller-owned buffers:
   * `outNodes` nodeCount*3, `outTraffic` REPLAY_MAX_TRAFFIC*stride.
   * Returns frame meta, or null when the buffer is empty.
   */
  sample(
    timeSec: number,
    outNodes: Float32Array,
    outTraffic: Float32Array,
    outVisual?: Float32Array | null,
    outNodeState?: Float32Array | null
  ): ReplayFrameMeta | null {
    if (this.count === 0) return null;
    const t0 = this.startTimeSec();
    const t1 = this.endTimeSec();
    const t = Math.max(t0, Math.min(t1, timeSec));

    // Binary search for the last frame with time <= t.
    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.times[this.slotOf(mid)] <= t) lo = mid;
      else hi = mid - 1;
    }
    const iA = lo;
    const iB = Math.min(this.count - 1, iA + 1);
    const slotA = this.slotOf(iA);
    const slotB = this.slotOf(iB);
    const timeA = this.times[slotA];
    const timeB = this.times[slotB];
    const span = timeB - timeA;
    const alpha = span > 1e-9 ? Math.max(0, Math.min(1, (t - timeA) / span)) : 0;

    const nodeStride = this.nodeCount * 3;
    const baseA = slotA * nodeStride;
    const baseB = slotB * nodeStride;
    if (alpha <= 0 || iA === iB) {
      outNodes.set(this.nodeData.subarray(baseA, baseA + nodeStride));
    } else {
      for (let i = 0; i < nodeStride; i++) {
        const a = this.nodeData[baseA + i];
        outNodes[i] = a + (this.nodeData[baseB + i] - a) * alpha;
      }
    }

    const trafficStride = REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE;
    const tBaseA = slotA * trafficStride;
    const tBaseB = slotB * trafficStride;
    const countA = this.trafficCounts[slotA];
    const countB = this.trafficCounts[slotB];
    // Interpolate only cars present (same id) in both frames; ids are copied
    // from the nearer frame so a recycled agent never morphs into another.
    const nearSlot = alpha < 0.5 ? slotA : slotB;
    const nearBase = alpha < 0.5 ? tBaseA : tBaseB;
    const nearCount = alpha < 0.5 ? countA : countB;
    outTraffic.fill(0);
    for (let c = 0; c < nearCount; c++) {
      const src = nearBase + c * REPLAY_TRAFFIC_STRIDE;
      const dst = c * REPLAY_TRAFFIC_STRIDE;
      for (let k = 0; k < REPLAY_TRAFFIC_STRIDE; k++) {
        outTraffic[dst + k] = this.trafficData[src + k];
      }
      if (alpha > 0 && iA !== iB) {
        const id = this.trafficData[src];
        // Find the same car in both frames and interpolate A -> B.
        let aSrc = -1;
        let bSrc = -1;
        for (let c2 = 0; c2 < countA; c2++) {
          const s2 = tBaseA + c2 * REPLAY_TRAFFIC_STRIDE;
          if (this.trafficData[s2] === id) aSrc = s2;
        }
        for (let c2 = 0; c2 < countB; c2++) {
          const s2 = tBaseB + c2 * REPLAY_TRAFFIC_STRIDE;
          if (this.trafficData[s2] === id) bSrc = s2;
        }
        if (aSrc >= 0 && bSrc >= 0) {
          // x,y,z,yaw,pitch,roll interpolate (yaw shortest-arc); id/hazards snap.
          for (let k = 1; k <= 6; k++) {
            let d = this.trafficData[bSrc + k] - this.trafficData[aSrc + k];
            if (k === 4) {
              while (d > Math.PI) d -= Math.PI * 2;
              while (d < -Math.PI) d += Math.PI * 2;
            }
            outTraffic[dst + k] = this.trafficData[aSrc + k] + d * alpha;
          }
        }
      }
    }

    if (outNodeState) {
      const nsStride = this.nodeCount * 3;
      const nsA = slotA * nsStride;
      const nsB = slotB * nsStride;
      if (alpha <= 0 || iA === iB) {
        outNodeState.set(this.nodeStateData.subarray(nsA, nsA + nsStride));
      } else {
        for (let i = 0; i < nsStride; i++) {
          const a = this.nodeStateData[nsA + i];
          outNodeState[i] = a + (this.nodeStateData[nsB + i] - a) * alpha;
        }
      }
    }
    if (outVisual) this.sampleVisual(slotA, slotB, alpha, outVisual);

    return {
      timeSec: t,
      hazardsOn: this.hazards[nearSlot] === 1,
      speedKmh: this.speeds[nearSlot],
      rpm: this.rpms[nearSlot],
      trafficCount: nearCount,
      impacted: this.impactedFlags[nearSlot] === 1,
    };
  }

  private sampleVisual(slotA: number, slotB: number, alpha: number, out: Float32Array): void {
    const baseA = slotA * REPLAY_VISUAL_STRIDE;
    const baseB = slotB * REPLAY_VISUAL_STRIDE;
    const nearBase = alpha < 0.5 ? baseA : baseB;
    const lerp = (a: number, b: number) => a + (b - a) * alpha;
    const lerpAngle = (a: number, b: number) => {
      let d = b - a;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      return a + d * alpha;
    };
    out.fill(0);
    for (let d = 0; d < REPLAY_MAX_DEBRIS; d++) {
      out[REPLAY_DEBRIS_OFFSET + d * REPLAY_DEBRIS_STRIDE] = -1;
    }
    // Wheels: position + quaternion (nlerp) + spin; flags snap to nearer.
    for (let w = 0; w < 4; w++) {
      const o = REPLAY_WHEEL_OFFSET + w * REPLAY_WHEEL_STRIDE;
      for (let k = 0; k < 3; k++) out[o + k] = lerp(this.visualData[baseA + o + k], this.visualData[baseB + o + k]);
      let dot = 0;
      for (let k = 3; k < 7; k++) dot += this.visualData[baseA + o + k] * this.visualData[baseB + o + k];
      const sign = dot < 0 ? -1 : 1;
      let len = 0;
      for (let k = 3; k < 7; k++) {
        out[o + k] = lerp(this.visualData[baseA + o + k], sign * this.visualData[baseB + o + k]);
        len += out[o + k] * out[o + k];
      }
      len = Math.sqrt(len) || 1;
      for (let k = 3; k < 7; k++) out[o + k] /= len;
      out[o + 7] = lerp(this.visualData[baseA + o + 7], this.visualData[baseB + o + 7]);
      out[o + 8] = this.visualData[nearBase + o + 8];
      out[o + 9] = this.visualData[nearBase + o + 9];
    }
    // Damage channel: continuous values lerp, boolean flags snap.
    for (let k = 0; k < REPLAY_DAMAGE_STRIDE; k++) {
      const o = REPLAY_DAMAGE_OFFSET + k;
      out[o] = k === 7 || k === 8 || k === 10 || k === 15 || k === 23
        ? this.visualData[nearBase + o]
        : lerp(this.visualData[baseA + o], this.visualData[baseB + o]);
    }
    // Anchors by slot.
    for (let a = 0; a < REPLAY_MAX_ANCHORS; a++) {
      const o = REPLAY_ANCHOR_OFFSET + a * REPLAY_ANCHOR_STRIDE;
      for (let k = 0; k < 3; k++) out[o + k] = lerp(this.visualData[baseA + o + k], this.visualData[baseB + o + k]);
      for (let k = 3; k < 6; k++) out[o + k] = lerpAngle(this.visualData[baseA + o + k], this.visualData[baseB + o + k]);
      out[o + 6] = this.visualData[nearBase + o + 6];
      out[o + 7] = this.visualData[nearBase + o + 7];
    }
    // Detached panels matched by group code; presence snaps to nearer frame
    // so a panel appears exactly when it detaches, never before.
    let outSlot = 0;
    for (let d = 0; d < REPLAY_MAX_DETACHED; d++) {
      const nearO = nearBase + REPLAY_DETACHED_OFFSET + d * REPLAY_DETACHED_STRIDE;
      if (this.visualData[nearO + 7] < 0.5) continue;
      const code = this.visualData[nearO];
      let aO = -1;
      let bO = -1;
      for (let d2 = 0; d2 < REPLAY_MAX_DETACHED; d2++) {
        const oA = baseA + REPLAY_DETACHED_OFFSET + d2 * REPLAY_DETACHED_STRIDE;
        const oB = baseB + REPLAY_DETACHED_OFFSET + d2 * REPLAY_DETACHED_STRIDE;
        if (this.visualData[oA + 7] > 0.5 && this.visualData[oA] === code) aO = oA;
        if (this.visualData[oB + 7] > 0.5 && this.visualData[oB] === code) bO = oB;
      }
      const o = REPLAY_DETACHED_OFFSET + outSlot++ * REPLAY_DETACHED_STRIDE;
      out[o] = code;
      out[o + 7] = 1;
      if (aO >= 0 && bO >= 0) {
        for (let k = 1; k < 4; k++) out[o + k] = lerp(this.visualData[aO + k], this.visualData[bO + k]);
        for (let k = 4; k < 7; k++) out[o + k] = lerpAngle(this.visualData[aO + k], this.visualData[bO + k]);
      } else {
        for (let k = 1; k < 7; k++) out[o + k] = this.visualData[nearO + k];
      }
    }
    // Debris matched by (pool, index); presence snaps to nearer frame so
    // the ground is clean during the approach and pieces appear at impact.
    outSlot = 0;
    for (let d = 0; d < REPLAY_MAX_DEBRIS; d++) {
      const nearO = nearBase + REPLAY_DEBRIS_OFFSET + d * REPLAY_DEBRIS_STRIDE;
      const pool = this.visualData[nearO];
      if (pool < 0) continue;
      const index = this.visualData[nearO + 1];
      let aO = -1;
      let bO = -1;
      for (let d2 = 0; d2 < REPLAY_MAX_DEBRIS; d2++) {
        const oA = baseA + REPLAY_DEBRIS_OFFSET + d2 * REPLAY_DEBRIS_STRIDE;
        const oB = baseB + REPLAY_DEBRIS_OFFSET + d2 * REPLAY_DEBRIS_STRIDE;
        if (this.visualData[oA] === pool && this.visualData[oA + 1] === index) aO = oA;
        if (this.visualData[oB] === pool && this.visualData[oB + 1] === index) bO = oB;
      }
      const o = REPLAY_DEBRIS_OFFSET + outSlot++ * REPLAY_DEBRIS_STRIDE;
      out[o] = pool;
      out[o + 1] = index;
      if (aO >= 0 && bO >= 0) {
        for (let k = 2; k < 5; k++) out[o + k] = lerp(this.visualData[aO + k], this.visualData[bO + k]);
        for (let k = 5; k < 8; k++) out[o + k] = lerpAngle(this.visualData[aO + k], this.visualData[bO + k]);
        for (let k = 8; k < 11; k++) out[o + k] = lerp(this.visualData[aO + k], this.visualData[bO + k]);
      } else {
        for (let k = 2; k < 11; k++) out[o + k] = this.visualData[nearO + k];
      }
    }
  }
}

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

export interface ReplayFrameMeta {
  timeSec: number;
  hazardsOn: boolean;
  speedKmh: number;
  rpm: number;
  trafficCount: number;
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
      this.trafficCounts.byteLength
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
    rpm: number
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
    outTraffic: Float32Array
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

    return {
      timeSec: t,
      hazardsOn: this.hazards[nearSlot] === 1,
      speedKmh: this.speeds[nearSlot],
      rpm: this.rpms[nearSlot],
      trafficCount: nearCount,
    };
  }
}

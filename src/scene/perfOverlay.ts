/**
 * Debug performance instrumentation (Hugo playtest 2026-12-28: the game
 * ran in dilated time at 150% on a real GPU with no FPS readout to
 * prove it). Off by default: enable with F9 or `?perf=1`. The normal
 * HUD is untouched; when hidden the only cost is a few counter adds
 * per frame (no DOM writes, no string building).
 *
 * `window.__perf` is installed by BMWSceneController:
 *   __perf.stats()  -> snapshot object (also __perf.snapshot())
 *   __perf.reset()  -> zero the counters
 *   __perf.toggle() -> show/hide the overlay, returns visibility
 */

export interface PerfFrameStats {
  frames: number;
  /** Mean frame time since reset (ms). */
  avgFrameMs: number;
  /** 1000 / avgFrameMs. */
  fps: number;
  /** Slowest single frame since reset (ms). */
  worstFrameMs: number;
  lastFrameMs: number;
  framesOver33Ms: number;
  framesOver50Ms: number;
  /** Impact-spike frames (submit compile / physics spiral class). */
  framesOver100Ms: number;
}

/**
 * Per-section frame decomposition (iteration 3, 2026-12-28: frames stayed
 * 100-235 ms even at ~330 draws, so "draw calls" alone could not explain
 * it). All values are EMA ms/frame supplied by the controller; gpuMs is
 * -1 when EXT_disjoint_timer_query_webgl2 is unavailable, in which case
 * frame - cpu is the GPU/throttle remainder.
 */
export interface PerfSectionStats {
  /** stepAnimations total (physics + sync + traffic + fx + cameras). */
  cpuStepMs: number;
  /** Soft-body solver only, inside cpuStepMs. */
  physicsMs: number;
  /** renderFrame JS submission (shadow + scene + post enqueue). */
  renderSubmitMs: number;
  /** GPU timer query result, -1 = unavailable. */
  gpuMs: number;
  /** Canvas backing-store size actually rendered. */
  canvasW: number;
  canvasH: number;
}

/** Extra live values the controller supplies at readout time. */
export interface PerfExtraStats extends PerfSectionStats {
  /** Effective render scale actually used (adaptive), percent. */
  resolutionPct: number;
  /** Selected target scale, percent. */
  targetResolutionPct: number;
  drawCalls: number;
  triangles: number;
  physicsPhase: string;
  emaFrameMs: number;
  /** Simulation dt handed to physics for the last frame (ms). */
  simDtMs: number;
  /** simDt / raw frame time: < 1 means dilated (slow-motion) time. */
  timeScale: number;
  /**
   * Impact solver budget telemetry (iteration 5), optional until the
   * controller wires physics.lastSolver* through: substeps executed,
   * simulated ms advanced, and whether the 12 ms budget trimmed.
   */
  solverSubsteps?: number;
  solverSimDtMs?: number;
  solverBudgeted?: boolean;
}

export type PerfSnapshot = PerfFrameStats & Partial<PerfExtraStats>;

/**
 * Pure frame-time accumulator, unit-tested. Allocation-free per frame:
 * record() only touches number fields.
 */
export class PerfStatsTracker {
  private frames = 0;
  private totalMs = 0;
  private worstMs = 0;
  private lastMs = 0;
  private over33 = 0;
  private over50 = 0;
  private over100 = 0;

  public record(frameMs: number): void {
    if (!(frameMs > 0) || !Number.isFinite(frameMs)) return;
    this.frames++;
    this.totalMs += frameMs;
    this.lastMs = frameMs;
    if (frameMs > this.worstMs) this.worstMs = frameMs;
    if (frameMs > 33) this.over33++;
    if (frameMs > 50) this.over50++;
    if (frameMs > 100) this.over100++;
  }

  public reset(): void {
    this.frames = 0;
    this.totalMs = 0;
    this.worstMs = 0;
    this.lastMs = 0;
    this.over33 = 0;
    this.over50 = 0;
    this.over100 = 0;
  }

  public snapshot(): PerfFrameStats {
    const avg = this.frames > 0 ? this.totalMs / this.frames : 0;
    return {
      frames: this.frames,
      avgFrameMs: avg,
      fps: avg > 0 ? 1000 / avg : 0,
      worstFrameMs: this.worstMs,
      lastFrameMs: this.lastMs,
      framesOver33Ms: this.over33,
      framesOver50Ms: this.over50,
      framesOver100Ms: this.over100,
    };
  }
}

const DOM_UPDATE_INTERVAL_MS = 250; // 4 Hz: readout never costs a frame

/**
 * Discreet monospace overlay, left side UNDER the Lago minimap/badge
 * (top-left corner is the map icons: radar 74px + location badge ends
 * ~124px down, so the readout starts at 132px and never covers them;
 * on other maps that corner is empty). pointer-events none. DOM text
 * is rewritten at most 4x/s and only while visible; the extra-stats
 * callback runs at that same cadence, never per frame.
 */
export class PerfOverlay {
  public readonly tracker = new PerfStatsTracker();
  private readonly el: HTMLDivElement;
  private readonly getExtra: () => PerfExtraStats;
  private visible = false;
  private lastDomMs = -Infinity;
  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (e.code === 'F9' || e.key === 'F9') {
      e.preventDefault();
      this.toggle();
    }
  };

  constructor(container: HTMLElement, getExtra: () => PerfExtraStats) {
    this.getExtra = getExtra;
    this.el = document.createElement('div');
    this.el.setAttribute('data-testid', 'perf-overlay');
    const s = this.el.style;
    s.position = 'fixed';
    s.top = '132px';
    s.left = '16px';
    s.zIndex = '9999';
    s.pointerEvents = 'none';
    s.font = '11px/1.45 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    s.color = '#d7ffd7';
    s.background = 'rgba(0,0,0,0.55)';
    s.padding = '6px 8px';
    s.borderRadius = '4px';
    s.whiteSpace = 'pre';
    s.display = 'none';
    container.appendChild(this.el);
    window.addEventListener('keydown', this.onKeyDown);
    try {
      if (new URLSearchParams(window.location.search).get('perf') === '1') {
        this.setVisible(true);
      }
    } catch {
      // No location (tests): stay hidden, F9 / __perf.toggle() still work.
    }
  }

  public get isVisible(): boolean {
    return this.visible;
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    this.el.style.display = visible ? 'block' : 'none';
    if (visible) this.lastDomMs = -Infinity; // paint on the next frame
  }

  public toggle(): boolean {
    this.setVisible(!this.visible);
    return this.visible;
  }

  public reset(): void {
    this.tracker.reset();
    this.lastDomMs = -Infinity;
  }

  public snapshot(): PerfSnapshot {
    return { ...this.tracker.snapshot(), ...this.getExtra() };
  }

  /** Called once per rendered frame with the raw frame time. */
  public record(frameMs: number, nowMs: number): void {
    this.tracker.record(frameMs);
    if (!this.visible || nowMs - this.lastDomMs < DOM_UPDATE_INTERVAL_MS) return;
    this.lastDomMs = nowMs;
    const st = this.tracker.snapshot();
    const ex = this.getExtra();
    this.el.textContent =
      `FPS ${st.fps.toFixed(1)}  frame avg ${st.avgFrameMs.toFixed(1)}ms ` +
      `last ${st.lastFrameMs.toFixed(1)} worst ${st.worstFrameMs.toFixed(1)}\n` +
      `>33ms ${st.framesOver33Ms}  >50ms ${st.framesOver50Ms}  >100ms ${st.framesOver100Ms}  frames ${st.frames}\n` +
      `res ${ex.resolutionPct.toFixed(0)}% (target ${ex.targetResolutionPct.toFixed(0)}%)  ` +
      `ema ${ex.emaFrameMs.toFixed(1)}ms\n` +
      `draws ${ex.drawCalls}  tris ${(ex.triangles / 1000).toFixed(0)}k  ` +
      `phase ${ex.physicsPhase}\n` +
      `sim dt ${ex.simDtMs.toFixed(1)}ms  time x${ex.timeScale.toFixed(2)}` +
      (ex.solverSubsteps !== undefined
        ? `  solver ${ex.solverSubsteps} sub/${(ex.solverSimDtMs ?? 0).toFixed(1)}ms` +
          (ex.solverBudgeted ? ' BUDGET' : '')
        : '') +
      `\n` +
      `cpu step ${ex.cpuStepMs.toFixed(1)}ms (phys ${ex.physicsMs.toFixed(1)})  ` +
      `submit ${ex.renderSubmitMs.toFixed(1)}ms\n` +
      (ex.gpuMs >= 0
        ? `gpu ${ex.gpuMs.toFixed(1)}ms`
        : `gpu n/a (frame-cpu ${(st.avgFrameMs - ex.cpuStepMs - ex.renderSubmitMs).toFixed(1)}ms)`) +
      `  canvas ${ex.canvasW}x${ex.canvasH}`;
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    this.el.remove();
  }
}

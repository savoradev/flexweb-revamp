/**
 * Animated weather / day-night transitions (Hugo, 2026-12-24: "quand je
 * change weather ou jour/nuit, voir la transition — nuages qui recouvrent
 * le ciel, lumière qui diminue, pluie qui commence, pareil nuit").
 *
 * Pure value blender, no THREE dependency: each map rig registers every
 * numeric / colour value its instant applyTheme/setWeather writes, then
 * `begin(applyTarget)` captures the currently DISPLAYED state, runs the
 * existing instant apply to capture the target state, restores the
 * displayed state, and `step(dt)` eases displayed -> target over ~2.8 s
 * (was 5 s: Mac playtest read it as slow/grey, the change must land
 * frankly while still being seen).
 * Re-beginning mid-transition re-captures the displayed state, so an
 * interruption (rain toggled back, day->night->rain) never jumps.
 * The final step writes the captured target values EXACTLY (no lerp
 * residue), so a settled transition is bit-identical to the old instant
 * apply. `step` allocates nothing: bindings and from/to tables are
 * preallocated at registration time.
 */

export const ATMOSPHERE_TRANSITION_SEC = 2.8;

/**
 * Frank easing: half linear, half smoothstep. Pure smoothstep spent
 * most of the old 5 s in the grey middle (slow ends); this reaches
 * visible change immediately, crosses the midpoint at the midpoint,
 * and still settles without a hard linear stop.
 */
export function atmosphereEase(t: number): number {
  const c = t <= 0 ? 0 : t >= 1 ? 1 : t;
  const smooth = c * c * (3 - 2 * c);
  return c * 0.5 + smooth * 0.5;
}

export interface ColorLike {
  r: number;
  g: number;
  b: number;
}

interface NumberBinding {
  get: () => number;
  set: (value: number) => void;
}

export interface AtmosphereBeginOptions {
  /**
   * Day<->night only: registered twilight-warm colours (sun disc, key
   * light) swing toward a warm orange at mid-transition (sin curve, zero
   * at both ends) so dusk/dawn reads as a sunset instead of a grey fade.
   * Never enabled for rain changes: a greying sky must not warm up.
   */
  twilightWarm?: boolean;
  /**
   * Fired once when the eased progress crosses 0.5 (texture swaps that
   * cannot blend — Grid floor light/dark maps — happen here, at peak
   * dimming, instead of popping at full daylight). Also fired on the
   * finishing step if dt jumps straight past the end.
   */
  onCrossHalf?: () => void;
}

export class AtmosphereBlender {
  private readonly numbers: NumberBinding[] = [];
  private readonly colors: ColorLike[] = [];
  private readonly warmColors: ColorLike[] = [];
  private readonly warmTargets: ColorLike[] = [];
  private readonly warmAmounts: number[] = [];

  // Preallocated from/to tables, grown only when a binding registers.
  private numFrom = new Float64Array(0);
  private numTo = new Float64Array(0);
  private colFrom = new Float64Array(0);
  private colTo = new Float64Array(0);

  private elapsedSec = 0;
  private durationSec = 0;
  private easedProgress = 1;
  private twilightWarm = false;
  private onCrossHalf: (() => void) | null = null;
  private crossedHalf = true;
  private isActive = false;

  public get active(): boolean {
    return this.isActive;
  }

  /** Eased 0..1 progress of the current (or last) transition. */
  public get progress(): number {
    return this.easedProgress;
  }

  public registerNumber(get: () => number, set: (value: number) => void): void {
    this.numbers.push({ get, set });
    const from = new Float64Array(this.numbers.length);
    const to = new Float64Array(this.numbers.length);
    from.set(this.numFrom);
    to.set(this.numTo);
    this.numFrom = from;
    this.numTo = to;
  }

  public registerColor(color: ColorLike): void {
    this.colors.push(color);
    const from = new Float64Array(this.colors.length * 3);
    const to = new Float64Array(this.colors.length * 3);
    from.set(this.colFrom);
    to.set(this.colTo);
    this.colFrom = from;
    this.colTo = to;
  }

  /**
   * Colour that additionally warms toward `warm` mid-transition when the
   * transition is flagged twilightWarm. The colour must also be
   * registered with registerColor (its exact end states come from there).
   */
  public registerTwilightWarm(color: ColorLike, warm: ColorLike, amount: number): void {
    this.warmColors.push(color);
    this.warmTargets.push(warm);
    this.warmAmounts.push(amount);
  }

  /**
   * Start (or restart) a transition: capture displayed state, run the
   * instant apply to capture the target, restore displayed state.
   * durationSec <= 0 applies instantly. A begin whose target equals the
   * displayed state settles immediately (re-clicking the same weather).
   */
  public begin(
    applyTarget: () => void,
    durationSec: number = ATMOSPHERE_TRANSITION_SEC,
    options?: AtmosphereBeginOptions
  ): void {
    if (durationSec <= 0) {
      applyTarget();
      this.isActive = false;
      this.easedProgress = 1;
      this.onCrossHalf = null;
      return;
    }

    const nums = this.numbers;
    const cols = this.colors;
    for (let i = 0; i < nums.length; i++) this.numFrom[i] = nums[i].get();
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      this.colFrom[i * 3] = c.r;
      this.colFrom[i * 3 + 1] = c.g;
      this.colFrom[i * 3 + 2] = c.b;
    }

    try {
      applyTarget();
    } catch (err) {
      // Never leave the scene half-applied at target values.
      this.writeState(this.numFrom, this.colFrom);
      this.isActive = false;
      throw err;
    }

    // Finite guard: a single NaN/Infinity captured here (uninitialised
    // uniform, bad theme value) would lerp into exposure/light/fog and
    // black out the whole world while the GUI stays visible. A
    // non-finite end falls back to the other end; both bad -> 0.
    const finitePair = (from: number, to: number): [number, number] => {
      const f = Number.isFinite(from) ? from : Number.isFinite(to) ? to : 0;
      const t = Number.isFinite(to) ? to : f;
      return [f, t];
    };
    let anyDiff = false;
    for (let i = 0; i < nums.length; i++) {
      const [from, to] = finitePair(this.numFrom[i], nums[i].get());
      this.numFrom[i] = from;
      this.numTo[i] = to;
      if (to !== from) anyDiff = true;
    }
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const [fr, tr] = finitePair(this.colFrom[i * 3], c.r);
      const [fg, tg] = finitePair(this.colFrom[i * 3 + 1], c.g);
      const [fb, tb] = finitePair(this.colFrom[i * 3 + 2], c.b);
      this.colFrom[i * 3] = fr;
      this.colFrom[i * 3 + 1] = fg;
      this.colFrom[i * 3 + 2] = fb;
      this.colTo[i * 3] = tr;
      this.colTo[i * 3 + 1] = tg;
      this.colTo[i * 3 + 2] = tb;
      if (tr !== fr || tg !== fg || tb !== fb) anyDiff = true;
    }

    // Back to the displayed state: the first rendered frame after begin
    // is identical to the frame before it (zero jump, even interrupted).
    this.writeState(this.numFrom, this.colFrom);

    this.elapsedSec = 0;
    this.durationSec = durationSec;
    this.easedProgress = 0;
    this.twilightWarm = options?.twilightWarm === true;
    this.onCrossHalf = options?.onCrossHalf ?? null;
    this.crossedHalf = false;
    this.isActive = anyDiff;
    if (!anyDiff) {
      // Already there: exact target is already displayed.
      this.easedProgress = 1;
      this.crossedHalf = true;
      this.onCrossHalf = null;
    }
  }

  /** Advance the transition. Returns true while still animating. */
  public step(dt: number): boolean {
    if (!this.isActive) return false;
    this.elapsedSec += dt > 0 ? dt : 0;
    const t = this.durationSec > 0 ? this.elapsedSec / this.durationSec : 1;

    if (t >= 1) {
      if (!this.crossedHalf) {
        this.crossedHalf = true;
        const cb = this.onCrossHalf;
        this.onCrossHalf = null;
        if (cb) cb();
      }
      // Exact target values, no lerp residue.
      this.writeState(this.numTo, this.colTo);
      this.easedProgress = 1;
      this.isActive = false;
      return false;
    }

    const e = atmosphereEase(t);
    this.easedProgress = e;
    if (!this.crossedHalf && e >= 0.5) {
      this.crossedHalf = true;
      const cb = this.onCrossHalf;
      this.onCrossHalf = null;
      if (cb) cb();
    }

    const nums = this.numbers;
    for (let i = 0; i < nums.length; i++) {
      const from = this.numFrom[i];
      nums[i].set(from + (this.numTo[i] - from) * e);
    }
    const cols = this.colors;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const j = i * 3;
      c.r = this.colFrom[j] + (this.colTo[j] - this.colFrom[j]) * e;
      c.g = this.colFrom[j + 1] + (this.colTo[j + 1] - this.colFrom[j + 1]) * e;
      c.b = this.colFrom[j + 2] + (this.colTo[j + 2] - this.colFrom[j + 2]) * e;
    }

    if (this.twilightWarm) {
      // sin(pi*e): 0 at both ends, peak warmth at mid-transition. The
      // finishing step above rewrites exact targets, so the settled
      // state carries no warm residue.
      const swing = Math.sin(Math.PI * e);
      for (let i = 0; i < this.warmColors.length; i++) {
        const c = this.warmColors[i];
        const warm = this.warmTargets[i];
        const k = swing * this.warmAmounts[i];
        c.r += (warm.r - c.r) * k;
        c.g += (warm.g - c.g) * k;
        c.b += (warm.b - c.b) * k;
      }
    }
    return true;
  }

  private writeState(numValues: Float64Array, colValues: Float64Array): void {
    const nums = this.numbers;
    for (let i = 0; i < nums.length; i++) nums[i].set(numValues[i]);
    const cols = this.colors;
    for (let i = 0; i < cols.length; i++) {
      const c = cols[i];
      const j = i * 3;
      c.r = colValues[j];
      c.g = colValues[j + 1];
      c.b = colValues[j + 2];
    }
  }
}

/**
 * Grid proving-ground lamp level (0 = off, 1 = full night). Pure so the
 * day/night/rain contract is unit-testable: clear day fully off (the
 * furniture is visible, heads dark), rainy day a faint glow so the
 * overcast map still reads, dusk ('dark') most of the way up, midnight
 * full. Night stays night — this only lifts the ground near the lamps.
 */
export function gridLampLevel(studioId: string, weather: string): number {
  if (studioId === 'midnight') return 1;
  if (studioId === 'dark') return 0.72;
  // Overcast precipitation days: lamps glow faintly (rain) / a touch
  // more in snow, where the white ground bounces their light back.
  if (weather === 'snow') return 0.3;
  return weather === 'rain' ? 0.18 : 0;
}

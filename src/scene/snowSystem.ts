import * as THREE from 'three';
import { StudioId } from './carConfig';

/**
 * Snow weather (Hugo, 2026-12-26: falling snow, car getting dirty /
 * covered, snow on the wheels — BeamNG-style, no copied assets).
 *
 * Pure helpers first (unit-tested): grip/rolling-resistance from the
 * accumulated ground amount, and the accumulation integrator. Then the
 * GPU pieces: falling flakes (1 draw call, zero CPU uploads, density
 * progressive via a per-flake phase threshold), wheel spray (small CPU
 * ring buffer, 1 draw call) and sunken 4-wheel track ribbons with
 * berm/rut cross-section (1 merged draw call, shader birth fade).
 */

/**
 * Packed-snow grip scale vs dry. Hugo 2026-12-27: launch on snow was
 * far too slow (0-50 km/h in 12.4 s) — root cause was a double surface
 * scaling in the rolling-traction branch (see vehicleFundamentals),
 * not this constant. With that fixed, 0.35 + ploughing resistance
 * below measures 0-50 in ~4.4 s, 50-0 braking ~22 m (dry 1.48 s /
 * 9.5 m), lateral deviation ~38% of dry: launches credibly, still
 * slippery to steer and brake.
 */
export const SNOW_GRIP_SCALE = 0.35;
/** Extra rolling resistance coefficient ploughing through deep snow. */
export const SNOW_ROLLING_RESISTANCE = 0.055;

/**
 * Accumulation timing (Hugo 2026-12-27: snow must settle MORE SLOWLY
 * on ground and bodywork, and be able to build HIGHER). Amount 0..1
 * is both cover and depth: the ground shader mask completes near
 * amount 1 while drift shading / track relief / body thickness key
 * off the deep phase (amount >~0.45), so a 52 s rise reads as light
 * dusting -> blanket -> deep snow. Melt is slower than the rise so
 * deep snow lingers. Previous: ground 22/28 s, car 14/20 s.
 */
export const SNOW_GROUND_RISE_SEC = 52;
export const SNOW_GROUND_MELT_SEC = 75;
export const SNOW_CAR_RISE_SEC = 35;
export const SNOW_CAR_MELT_SEC = 50;

/** Deep-snow phase 0..1 from ground amount (drift/track/body depth). */
export function snowDepth01(groundAmount: number): number {
  const a = Math.max(0, Math.min(1, groundAmount));
  const t = Math.min(1, Math.max(0, (a - 0.45) / 0.55));
  return t * t * (3 - 2 * t);
}

export function snowGripForAmount(groundAmount: number): number {
  const a = Math.max(0, Math.min(1, groundAmount));
  return 1 + (SNOW_GRIP_SCALE - 1) * a;
}

export function snowRollingForAmount(groundAmount: number): number {
  const a = Math.max(0, Math.min(1, groundAmount));
  return SNOW_ROLLING_RESISTANCE * a;
}

/**
 * Accumulation integrator: `amount` eases toward `target` (0 or 1) at
 * `risePerSec` when growing and `fallPerSec` when melting. Linear (not
 * exponential) so full cover / full melt land in a predictable time.
 */
export function stepAccumulation(
  amount: number,
  target: number,
  dt: number,
  risePerSec: number,
  fallPerSec: number
): number {
  if (!(dt > 0)) return amount;
  const rate = target > amount ? risePerSec : fallPerSec;
  const next = amount + Math.sign(target - amount) * rate * dt;
  return target > amount ? Math.min(target, next) : Math.max(target, next);
}

/**
 * 100% GPU-animated falling snow (zero per-frame CPU buffer uploads,
 * 1 draw call). ~4200 soft round flakes in a 52 m x 24 m x 52 m volume
 * following the car (was 2600 small flakes: Mac playtest read sparse,
 * partly because pixel ratio is capped at 1 on retina); slow fall
 * (1.1-2.6 m/s), sinusoidal sway, gentle wind drift. Density is
 * progressive: a flake is only drawn when its phase is below
 * uDensity, so the snowfall thickens/thins with the ~2.8 s
 * atmosphere transition instead of popping.
 */
export class GpuSnowSystem {
  public readonly mesh: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms: {
    uTime: { value: number };
    uCenter: { value: THREE.Vector3 };
    uColor: { value: THREE.Color };
    uOpacity: { value: number };
    uDensity: { value: number };
    uPixelRatio: { value: number };
  };
  private density = 0;
  private baseOpacity = 0.9;

  constructor(flakeCount = 4200) {
    const positions = new Float32Array(flakeCount * 3);
    const phases = new Float32Array(flakeCount);
    const speeds = new Float32Array(flakeCount);
    const sizes = new Float32Array(flakeCount);
    const sways = new Float32Array(flakeCount);

    let seed = 20261226;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const spanXZ = 52.0;
    const spanY = 24.0;
    for (let i = 0; i < flakeCount; i++) {
      positions[i * 3] = (rand() - 0.5) * spanXZ;
      positions[i * 3 + 1] = rand() * spanY;
      positions[i * 3 + 2] = (rand() - 0.5) * spanXZ;
      phases[i] = rand();
      speeds[i] = 1.1 + rand() * 1.5;
      sizes[i] = 0.75 + rand() * 1.35;
      sways[i] = rand() * Math.PI * 2;
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    this.geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    this.geometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    this.geometry.setAttribute('aSway', new THREE.BufferAttribute(sways, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uCenter: { value: new THREE.Vector3(0, 0, 0) },
      uColor: { value: new THREE.Color('#ffffff') },
      uOpacity: { value: 0 },
      uDensity: { value: 0 },
      uPixelRatio: { value: 1 },
    };

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aPhase;
        attribute float aSpeed;
        attribute float aSize;
        attribute float aSway;
        uniform float uTime;
        uniform vec3 uCenter;
        uniform float uDensity;
        uniform float uPixelRatio;
        varying float vAlpha;

        void main() {
          float spanXZ = 52.0;
          float spanY = 24.0;
          float on = step(aPhase, uDensity);

          float y = mod(position.y - uTime * aSpeed, spanY);
          // Gentle wind drift + per-flake sinusoidal sway (snow never
          // falls straight like rain).
          float swayX = sin(uTime * (0.7 + aSpeed * 0.35) + aSway) * 0.55;
          float swayZ = cos(uTime * (0.55 + aSpeed * 0.3) + aSway * 1.7) * 0.45;
          float x = mod(position.x + uTime * 0.85 + swayX + spanXZ * 0.5, spanXZ) - spanXZ * 0.5;
          float z = mod(position.z + uTime * -0.55 + swayZ + spanXZ * 0.5, spanXZ) - spanXZ * 0.5;

          vec3 worldPos = vec3(uCenter.x + x, uCenter.y + y, uCenter.z + z);
          vec4 mv = modelViewMatrix * vec4(worldPos, 1.0);
          float dist = max(0.1, -mv.z);
          // Soft fade at box edges / near ground / very close to camera.
          float edgeFade = 1.0 - smoothstep(20.0, 26.0, length(vec2(x, z)));
          float groundFade = smoothstep(0.0, 0.9, y);
          float nearFade = smoothstep(0.35, 1.6, dist);
          vAlpha = on * edgeFade * groundFade * nearFade;

          gl_PointSize = on * clamp(aSize * 46.0 * uPixelRatio / dist, 1.5, 30.0 * uPixelRatio);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;

        void main() {
          vec2 pc = gl_PointCoord - 0.5;
          float d = length(pc) * 2.0;
          float disc = smoothstep(1.0, 0.25, d);
          float a = disc * vAlpha * uOpacity;
          if (a < 0.012) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    this.mesh = new THREE.Points(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 26;
  }

  /** Progressive snowfall density 0..1 (atmosphere transition). */
  public setDensity(density: number): void {
    this.density = Math.max(0, Math.min(1, density));
    this.mesh.visible = this.density > 0.001;
    this.uniforms.uDensity.value = this.density;
    this.uniforms.uOpacity.value = this.baseOpacity * Math.min(1, this.density * 1.6);
  }

  public get densityValue(): number {
    return this.density;
  }

  public get baseOpacityValue(): number {
    return this.baseOpacity;
  }

  public set baseOpacityValue(value: number) {
    this.baseOpacity = value;
    this.uniforms.uOpacity.value = value * Math.min(1, this.density * 1.6);
  }

  /** Live flake colour object (registered with the controller blender). */
  public get colorValue(): THREE.Color {
    return this.uniforms.uColor.value;
  }

  public applyTheme(studio: StudioId): void {
    if (studio === 'midnight') {
      // Snow stays readable at night (lamps/headlights catch it) but
      // never glows brighter than the lit ground.
      this.uniforms.uColor.value.set('#c7d4e6');
      this.baseOpacityValue = 0.85;
    } else if (studio === 'dark') {
      this.uniforms.uColor.value.set('#dde6f0');
      this.baseOpacityValue = 0.88;
    } else {
      this.uniforms.uColor.value.set('#ffffff');
      this.baseOpacityValue = 0.92;
    }
  }

  public setPixelRatio(ratio: number): void {
    this.uniforms.uPixelRatio.value = Math.max(0.5, Math.min(2.5, ratio));
  }

  public update(dt: number, centerX: number, centerY: number, centerZ: number): void {
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value += dt;
    this.uniforms.uCenter.value.set(centerX, centerY, centerZ);
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Snow spray kicked up behind the driven wheels. Small CPU ring buffer
 * (640 points, 1 draw call): particles spawn at the rear contact
 * patches with backward/upward velocity scaled by road speed, fall
 * under gravity, fade in ~0.7 s. Perf-trivial, no per-frame allocation.
 */
export class SnowSpraySystem {
  public readonly mesh: THREE.Points;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly positions: Float32Array;
  private readonly alphas: Float32Array;
  private readonly velocities: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private cursor = 0;
  private spawnAcc = 0;
  private readonly count: number;

  constructor(count = 640) {
    this.count = count;
    this.positions = new Float32Array(count * 3);
    this.alphas = new Float32Array(count);
    this.velocities = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.maxLife = new Float32Array(count).fill(1);
    for (let i = 0; i < count; i++) this.positions[i * 3 + 1] = -50;

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uColor: { value: new THREE.Color('#eef2f6') },
        uPixelRatio: { value: 1 },
      },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        uniform float uPixelRatio;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float dist = max(0.1, -mv.z);
          gl_PointSize = clamp(30.0 * uPixelRatio / dist, 1.0, 26.0 * uPixelRatio);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          vec2 pc = gl_PointCoord - 0.5;
          float disc = smoothstep(1.0, 0.15, length(pc) * 2.0);
          float a = disc * vAlpha;
          if (a < 0.012) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    this.mesh = new THREE.Points(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 24;
  }

  public setPixelRatio(ratio: number): void {
    (this.material.uniforms.uPixelRatio as { value: number }).value =
      Math.max(0.5, Math.min(2.5, ratio));
  }

  /**
   * Advance spray. `emitters` are the four contact patches
   * (front rateScale < rear);
   * (backX, backZ) is the unit backward direction, speedMs the signed
   * forward speed, groundAmount the snow cover 0..1.
   */
  public update(
    dt: number,
    emitters: ReadonlyArray<{ x: number; y: number; z: number; rateScale?: number }>,
    backX: number,
    backZ: number,
    speedMs: number,
    groundAmount: number
  ): void {
    const speed = Math.abs(speedMs);
    const emitting = groundAmount > 0.25 && speed > 3.5;
    if (emitting && dt > 0) {
      // ~26 particles/s per (m/s) across both wheels, capped; deep
      // snow throws a denser rooster tail than a dusting.
      this.spawnAcc +=
        Math.min(340, speed * 15) * groundAmount * (0.7 + 0.6 * snowDepth01(groundAmount)) * dt;
      const dirSign = speedMs >= 0 ? 1 : -1;
      const totalWeight = emitters.reduce((sum, e) => sum + (e.rateScale ?? 1), 0);
      while (this.spawnAcc >= 1) {
        this.spawnAcc -= 1;
        // Weighted pick: front wheels spray less than rears (rateScale),
        // total rate/cap unchanged.
        let pick = Math.random() * totalWeight;
        let e = emitters[emitters.length - 1];
        for (const cand of emitters) {
          pick -= cand.rateScale ?? 1;
          if (pick <= 0) { e = cand; break; }
        }
        const i = this.cursor;
        this.cursor = (this.cursor + 1) % this.count;
        const jitter = () => (Math.random() - 0.5) * 0.22;
        this.positions[i * 3] = e.x + jitter();
        this.positions[i * 3 + 1] = e.y + 0.06 + Math.random() * 0.1;
        this.positions[i * 3 + 2] = e.z + jitter();
        const backSpeed = (2.2 + speed * 0.34) * (0.7 + Math.random() * 0.6) * dirSign;
        this.velocities[i * 3] = backX * backSpeed + jitter() * 3;
        this.velocities[i * 3 + 1] = 1.1 + speed * 0.11 * (0.6 + Math.random() * 0.8);
        this.velocities[i * 3 + 2] = backZ * backSpeed + jitter() * 3;
        this.maxLife[i] = 0.45 + Math.random() * 0.4;
        this.life[i] = this.maxLife[i];
      }
    }

    let anyAlive = false;
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) {
        this.alphas[i] = 0;
        continue;
      }
      anyAlive = true;
      this.life[i] -= dt;
      this.velocities[i * 3 + 1] -= 6.5 * dt;
      this.positions[i * 3] += this.velocities[i * 3] * dt;
      this.positions[i * 3 + 1] += this.velocities[i * 3 + 1] * dt;
      this.positions[i * 3 + 2] += this.velocities[i * 3 + 2] * dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      this.alphas[i] = 0.5 * groundAmount * Math.min(1, t * 2.2);
    }
    this.mesh.visible = anyAlive;
    if (anyAlive) {
      (this.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.geometry.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public clear(): void {
    this.life.fill(0);
    this.alphas.fill(0);
    this.mesh.visible = false;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Sunken snow tracks (Hugo, 2026-12-26): the ground snow is albedo-only
 * (no thickness, untessellated meshes), so the rut is faked with a
 * ribbon cross-section: outer berm crest +0.030 m, shoulder, compacted
 * rut floor +0.004 m, mirrored. All four wheels share ONE merged mesh
 * (1 draw call, preallocated 4 x 240 segments x 7 verts). Fade is in
 * the shader from aBirth + uTime (14 s refill) x ground amount, so
 * parked/clear costs zero CPU beyond a uniform; only laid segments
 * upload (update ranges).
 */

/** Cross-section: [lateral in tyre half-widths, height above ground m]. */
export const SNOW_TRACK_PROFILE: ReadonlyArray<readonly [number, number]> = [
  [-1.45, 0.002],
  [-1.15, 0.03],
  [-0.8, 0.008],
  [0, 0.004],
  [0.8, 0.008],
  [1.15, 0.03],
  [1.45, 0.002],
];
export const SNOW_TRACK_SEGMENT_M = 0.35;
/**
 * Track refill (fade-out) time grows with snow depth: a shallow
 * dusting refills in ~12 s, deep snow keeps sunken ruts ~50 s
 * (Hugo 2026-12-27: when the snow is high you must see it pushed
 * down where a car passed). Was a flat 14 s.
 */
export function snowTrackRefillSec(groundAmount: number): number {
  return 12 + 38 * snowDepth01(groundAmount);
}
/** Extra berm-crest height (m) added in the vertex shader at depth. */
export function snowTrackBermExtraM(groundAmount: number): number {
  return 0.075 * snowDepth01(groundAmount);
}

/** Profile height at a lateral offset (tyre half-widths), interpolated. */
export function snowTrackProfileHeight(latHalfWidths: number): number {
  const prof = SNOW_TRACK_PROFILE;
  if (latHalfWidths <= prof[0][0]) return prof[0][1];
  for (let i = 1; i < prof.length; i++) {
    if (latHalfWidths <= prof[i][0]) {
      const [x0, y0] = prof[i - 1];
      const [x1, y1] = prof[i];
      return y0 + ((y1 - y0) * (latHalfWidths - x0)) / (x1 - x0);
    }
  }
  return prof[prof.length - 1][1];
}

/** Shader fade mirrored for tests: 1 fresh -> 0 after refill, x cover. */
export function snowTrackFade(ageSec: number, groundAmount: number): number {
  const g = Math.max(0, Math.min(1, groundAmount));
  return Math.max(0, 1 - ageSec / snowTrackRefillSec(g)) * g;
}

export interface SnowTrackWheel {
  x: number;
  z: number;
  /** Unit travel/heading direction (first-segment orientation). */
  dirX: number;
  dirZ: number;
  /** Tyre width m (front 0.27 / rear 0.29). */
  width: number;
  /** Hub near the ground and wheel attached. */
  grounded: boolean;
}

export class SnowTrackRibbons {
  public readonly group = new THREE.Group();
  private readonly wheels: number;
  private readonly segments: number;
  private readonly segmentM: number;
  private readonly vertsPerSegment = SNOW_TRACK_PROFILE.length;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly positions: Float32Array;
  private readonly births: Float32Array;
  private readonly dists: Float32Array;
  private readonly rights: Float32Array;
  private readonly heads: number[];
  private readonly lastPos: Array<{ x: number; z: number }>;
  private readonly travel: number[];
  private timeSec = 0;
  private lastLaySec = -1e9;
  private readonly posAttr: THREE.BufferAttribute;
  private readonly birthAttr: THREE.BufferAttribute;
  private readonly distAttr: THREE.BufferAttribute;
  private readonly rightAttr: THREE.BufferAttribute;

  /**
   * Player instance: 4 wheels x 240 segments x 0.35 m (84 m of rut).
   * Traffic instance: more wheels, coarser segments (cheaper, longer
   * trails behind AI cars) — still one merged draw call each.
   */
  constructor(opts: { wheels?: number; segments?: number; segmentM?: number } = {}) {
    this.wheels = opts.wheels ?? 4;
    this.segments = opts.segments ?? 240;
    this.segmentM = opts.segmentM ?? SNOW_TRACK_SEGMENT_M;
    this.heads = new Array(this.wheels).fill(0);
    this.lastPos = Array.from({ length: this.wheels }, () => ({
      x: Number.NaN,
      z: Number.NaN,
    }));
    this.travel = new Array(this.wheels).fill(0);
    const vertCount = this.wheels * this.segments * this.vertsPerSegment;
    this.positions = new Float32Array(vertCount * 3);
    this.births = new Float32Array(vertCount).fill(-1e9);
    this.dists = new Float32Array(vertCount);
    this.rights = new Float32Array(vertCount * 2);
    const lats = new Float32Array(vertCount);
    const profiles = new Float32Array(vertCount);
    for (let v = 0; v < vertCount; v++) {
      this.positions[v * 3 + 1] = -50;
      const k = v % this.vertsPerSegment;
      lats[v] = SNOW_TRACK_PROFILE[k][0];
      profiles[v] = SNOW_TRACK_PROFILE[k][1] / 0.03;
    }
    const idx: number[] = [];
    for (let w = 0; w < this.wheels; w++) {
      const base = w * this.segments * this.vertsPerSegment;
      for (let s = 0; s < this.segments - 1; s++) {
        const a = base + s * this.vertsPerSegment;
        const b = a + this.vertsPerSegment;
        for (let k = 0; k < this.vertsPerSegment - 1; k++) {
          idx.push(a + k, b + k, a + k + 1, a + k + 1, b + k, b + k + 1);
        }
      }
    }
    this.geometry = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(this.positions, 3);
    this.birthAttr = new THREE.BufferAttribute(this.births, 1);
    this.distAttr = new THREE.BufferAttribute(this.dists, 1);
    this.rightAttr = new THREE.BufferAttribute(this.rights, 2);
    for (const attr of [this.posAttr, this.birthAttr, this.distAttr, this.rightAttr]) {
      attr.setUsage(THREE.DynamicDrawUsage);
    }
    this.geometry.setAttribute('position', this.posAttr);
    this.geometry.setAttribute('aBirth', this.birthAttr);
    this.geometry.setAttribute('aDist', this.distAttr);
    this.geometry.setAttribute('aRight', this.rightAttr);
    this.geometry.setAttribute('aLat', new THREE.BufferAttribute(lats, 1));
    this.geometry.setAttribute('aProfile', new THREE.BufferAttribute(profiles, 1));
    this.geometry.setIndex(idx);

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: {
        uTime: { value: 0 },
        uGroundAmount: { value: 0 },
        // Depth phase 0..1 (snowDepth01): berm height, rut contrast
        // and refill time all scale with how high the snow has built.
        uDepth: { value: 0 },
        uRefillSec: { value: snowTrackRefillSec(0) },
        uBermExtraM: { value: 0 },
        // Fixed sun azimuth (matches the daylight key light bearing);
        // only used for fake berm-wall shading.
        uSunDir: { value: new THREE.Vector2(0.55, 0.83) },
      },
      vertexShader: /* glsl */ `
        attribute float aBirth;
        attribute float aDist;
        attribute vec2 aRight;
        attribute float aLat;
        attribute float aProfile;
        uniform float uTime;
        uniform float uRefillSec;
        uniform float uDepth;
        uniform float uBermExtraM;
        uniform vec2 uSunDir;
        varying float vFade;
        varying float vDist;
        varying float vLat;
        varying float vProfile;
        varying float vSun;
        void main() {
          float age = uTime - aBirth;
          vFade = clamp(1.0 - age / uRefillSec, 0.0, 1.0);
          vDist = aDist;
          vLat = aLat;
          vProfile = aProfile;
          // Berm wall facing the sun brightens, opposite wall shades.
          vSun = dot(aRight, uSunDir) * sign(aLat);
          vec3 pos = position;
          // Deep snow: berms pile higher (aProfile = 1 at the crest,
          // ~0.13 on the rut floor, so relief grows from 2.6 cm to
          // ~9 cm) and the whole rut widens as snow is pushed aside.
          // The floor stays put: the car reads sunk INTO the layer.
          pos.y += aProfile * uBermExtraM;
          pos.xz += aRight * aLat * 0.14 * (0.38 * uDepth);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uGroundAmount;
        uniform float uDepth;
        varying float vFade;
        varying float vDist;
        varying float vLat;
        varying float vProfile;
        varying float vSun;
        void main() {
          float edge = 1.0 - smoothstep(1.12, 1.45, abs(vLat));
          float a = vFade * uGroundAmount * edge * 0.96;
          if (a < 0.01) discard;
          float rut = smoothstep(0.98, 0.55, abs(vLat)) * (1.0 - vProfile * 0.65);
          vec3 berm = mix(vec3(0.90, 0.93, 0.97), vec3(0.97, 0.98, 1.0), uDepth);
          // Compacted floor darkens/blues with depth: shadowed snow
          // pressed down by the tyre vs the bright untouched layer.
          vec3 compacted = mix(vec3(0.45, 0.51, 0.58), vec3(0.27, 0.34, 0.44), uDepth);
          vec3 col = mix(berm, compacted, rut * (0.82 + 0.18 * uDepth));
          // Chevron tread stripes pressed into the rut floor.
          float chev = fract(vDist * 2.3 + abs(vLat) * 0.85);
          float stripe = smoothstep(0.0, 0.16, chev) * smoothstep(0.52, 0.34, chev);
          col *= 1.0 - stripe * rut * (0.22 + 0.16 * uDepth);
          // Twin circumferential grooves.
          float groove = smoothstep(0.10, 0.0, abs(abs(vLat) - 0.38));
          col *= 1.0 - groove * rut * 0.15;
          // Fake sun shading on the berm walls sells the relief.
          col *= 1.0 + vSun * vProfile * (0.13 + 0.17 * uDepth);
          gl_FragColor = vec4(col, a);
        }
      `,
    });
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 3;
    this.group.add(mesh);
    this.group.visible = false;
  }

  private markSegmentDirty(wheel: number, segment: number): void {
    const v0 = (wheel * this.segments + segment) * this.vertsPerSegment;
    const n = this.vertsPerSegment;
    this.posAttr.addUpdateRange(v0 * 3, n * 3);
    this.birthAttr.addUpdateRange(v0, n);
    this.distAttr.addUpdateRange(v0, n);
    this.rightAttr.addUpdateRange(v0 * 2, n * 2);
    this.posAttr.needsUpdate = true;
    this.birthAttr.needsUpdate = true;
    this.distAttr.needsUpdate = true;
    this.rightAttr.needsUpdate = true;
  }

  private laySegment(
    wheel: number,
    x: number,
    z: number,
    dirX: number,
    dirZ: number,
    width: number,
    groundYAt: (x: number, z: number) => number
  ): void {
    const head = this.heads[wheel];
    const rightX = dirZ;
    const rightZ = -dirX;
    const halfW = width * 0.5;
    const v0 = (wheel * this.segments + head) * this.vertsPerSegment;
    for (let k = 0; k < this.vertsPerSegment; k++) {
      const [lat, h] = SNOW_TRACK_PROFILE[k];
      const vx = x + rightX * lat * halfW;
      const vz = z + rightZ * lat * halfW;
      const v = v0 + k;
      this.positions[v * 3] = vx;
      this.positions[v * 3 + 1] = groundYAt(vx, vz) + h;
      this.positions[v * 3 + 2] = vz;
      this.births[v] = this.timeSec;
      this.dists[v] = this.travel[wheel];
      this.rights[v * 2] = rightX;
      this.rights[v * 2 + 1] = rightZ;
    }
    this.markSegmentDirty(wheel, head);
    this.heads[wheel] = (head + 1) % this.segments;
    // Break the strip across the ring wrap so the oldest quad does not
    // streak across the map: collapse the next segment.
    const next = this.heads[wheel];
    const n0 = (wheel * this.segments + next) * this.vertsPerSegment;
    for (let k = 0; k < this.vertsPerSegment; k++) {
      this.positions[(n0 + k) * 3 + 1] = -50;
      this.births[n0 + k] = -1e9;
    }
    this.markSegmentDirty(wheel, next);
    this.lastLaySec = this.timeSec;
  }

  /**
   * Lay segments for grounded wheels while cover is significant.
   * `groundYAt` is the map ground sampler (terrain/lanes aware).
   */
  public update(
    dt: number,
    wheels: ReadonlyArray<SnowTrackWheel>,
    groundAmount: number,
    groundYAt: (x: number, z: number) => number
  ): void {
    if (groundAmount <= 0.001) {
      if (this.group.visible) this.clear();
      return;
    }
    this.timeSec += Math.max(0, dt);
    this.material.uniforms.uTime.value = this.timeSec;
    this.material.uniforms.uGroundAmount.value = Math.min(1, groundAmount);
    this.material.uniforms.uDepth.value = snowDepth01(groundAmount);
    this.material.uniforms.uRefillSec.value = snowTrackRefillSec(groundAmount);
    this.material.uniforms.uBermExtraM.value = snowTrackBermExtraM(groundAmount);
    // Tracks start in a light dusting (shallow, pale) and deepen with
    // the layer instead of popping in at 30% cover.
    const active = groundAmount > 0.18;
    if (active) {
      for (let w = 0; w < Math.min(this.wheels, wheels.length); w++) {
        const p = wheels[w];
        const last = this.lastPos[w];
        if (!p.grounded) {
          last.x = Number.NaN;
          continue;
        }
        if (Number.isNaN(last.x)) {
          last.x = p.x;
          last.z = p.z;
          this.laySegment(w, p.x, p.z, p.dirX, p.dirZ, p.width, groundYAt);
          continue;
        }
        const dx = p.x - last.x;
        const dz = p.z - last.z;
        const moved = Math.hypot(dx, dz);
        if (moved < this.segmentM) continue;
        if (moved > 6) {
          // Teleport/respawn: restart the strip here, no streak.
          last.x = p.x;
          last.z = p.z;
          this.laySegment(w, p.x, p.z, p.dirX, p.dirZ, p.width, groundYAt);
          continue;
        }
        const dirX = dx / moved;
        const dirZ = dz / moved;
        const steps = Math.min(10, Math.floor(moved / this.segmentM));
        for (let sIdx = 1; sIdx <= steps; sIdx++) {
          const t = (sIdx * this.segmentM) / moved;
          this.travel[w] += this.segmentM;
          this.laySegment(
            w, last.x + dx * t, last.z + dz * t, dirX, dirZ, p.width, groundYAt
          );
        }
        last.x += dx * ((steps * this.segmentM) / moved);
        last.z += dz * ((steps * this.segmentM) / moved);
      }
    } else {
      for (const last of this.lastPos) last.x = Number.NaN;
    }
    this.group.visible =
      this.timeSec - this.lastLaySec < snowTrackRefillSec(groundAmount) + 0.5;
  }

  public clear(): void {
    this.births.fill(-1e9);
    for (let v = 0; v < this.births.length; v++) this.positions[v * 3 + 1] = -50;
    for (const last of this.lastPos) {
      last.x = Number.NaN;
      last.z = Number.NaN;
    }
    this.lastLaySec = -1e9;
    this.posAttr.needsUpdate = true;
    this.birthAttr.needsUpdate = true;
    this.group.visible = false;
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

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
 * ring buffer, 1 draw call) and dark track ribbons behind the rear
 * wheels (2 draw calls, vertex-alpha fade).
 */

/** Packed-snow grip scale vs dry (mu ~0.38 of dry peak: long braking). */
export const SNOW_GRIP_SCALE = 0.38;
/** Extra rolling resistance coefficient ploughing through snow. */
export const SNOW_ROLLING_RESISTANCE = 0.035;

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
 * 1 draw call). ~2600 soft round flakes in a 52 m x 24 m x 52 m volume
 * following the car; slow fall (1.1-2.6 m/s), sinusoidal sway, gentle
 * wind drift. Density is progressive: a flake is only drawn when its
 * phase is below uDensity, so the snowfall thickens/thins with the
 * ~5 s atmosphere transition instead of popping.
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

  constructor(flakeCount = 2600) {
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
      sizes[i] = 0.55 + rand() * 1.15;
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
          float edgeFade = 1.0 - smoothstep(17.0, 26.0, length(vec2(x, z)));
          float groundFade = smoothstep(0.0, 0.9, y);
          float nearFade = smoothstep(0.35, 1.6, dist);
          vAlpha = on * edgeFade * groundFade * nearFade;

          gl_PointSize = on * clamp(aSize * 38.0 * uPixelRatio / dist, 1.0, 26.0 * uPixelRatio);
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
   * Advance spray. `emitters` are the two rear contact patches;
   * (backX, backZ) is the unit backward direction, speedMs the signed
   * forward speed, groundAmount the snow cover 0..1.
   */
  public update(
    dt: number,
    emitters: ReadonlyArray<{ x: number; y: number; z: number }>,
    backX: number,
    backZ: number,
    speedMs: number,
    groundAmount: number
  ): void {
    const speed = Math.abs(speedMs);
    const emitting = groundAmount > 0.25 && speed > 3.5;
    if (emitting && dt > 0) {
      // ~26 particles/s per (m/s) across both wheels, capped.
      this.spawnAcc += Math.min(340, speed * 15) * groundAmount * dt;
      const dirSign = speedMs >= 0 ? 1 : -1;
      while (this.spawnAcc >= 1) {
        this.spawnAcc -= 1;
        const e = emitters[this.cursor % emitters.length];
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
 * Dark compacted tracks behind the rear wheels: two ribbons of quads
 * laid every ~0.4 m of travel, vertex-alpha fading over ~14 s (fresh
 * snow slowly covers them). 2 draw calls, preallocated, no allocation
 * in update. Only laid while ground snow cover is significant.
 */
export class SnowTrackRibbons {
  public readonly group = new THREE.Group();
  private readonly segments = 160;
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly positions: Float32Array[] = [];
  private readonly colors: Float32Array[] = [];
  private readonly ages: Float32Array[] = [];
  private readonly heads = [0, 0];
  private readonly lastPos = [
    { x: Number.NaN, z: Number.NaN },
    { x: Number.NaN, z: Number.NaN },
  ];
  private material: THREE.ShaderMaterial;

  constructor() {
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uColor: { value: new THREE.Color('#55636f') } },
      vertexShader: /* glsl */ `
        attribute float aAlpha;
        varying float vAlpha;
        void main() {
          vAlpha = aAlpha;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vAlpha;
        void main() {
          float a = vAlpha * 0.45;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });
    for (let w = 0; w < 2; w++) {
      const pos = new Float32Array(this.segments * 2 * 3);
      const col = new Float32Array(this.segments * 2);
      for (let i = 0; i < this.segments * 2; i++) pos[i * 3 + 1] = -50;
      const idx: number[] = [];
      for (let s = 0; s < this.segments - 1; s++) {
        const a = s * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('aAlpha', new THREE.BufferAttribute(col, 1));
      geo.setIndex(idx);
      const mesh = new THREE.Mesh(geo, this.material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 3;
      this.group.add(mesh);
      this.geometries.push(geo);
      this.positions.push(pos);
      this.colors.push(col);
      this.ages.push(new Float32Array(this.segments).fill(1e9));
    }
    this.group.visible = false;
  }

  /**
   * `wheels` = rear contact patches with unit right vector (rx, rz);
   * lays a new segment when a wheel moved > 0.4 m. Ages all segments.
   */
  public update(
    dt: number,
    wheels: ReadonlyArray<{ x: number; y: number; z: number }>,
    rightX: number,
    rightZ: number,
    groundAmount: number
  ): void {
    const active = groundAmount > 0.3;
    let anyVisible = false;
    for (let w = 0; w < 2; w++) {
      const ages = this.ages[w];
      const col = this.colors[w];
      for (let s = 0; s < this.segments; s++) {
        ages[s] += dt;
        const fade = Math.max(0, 1 - ages[s] / 14);
        const v = fade * groundAmount;
        col[s * 2] = v;
        col[s * 2 + 1] = v;
        if (v > 0.01) anyVisible = true;
      }
      if (active) {
        const p = wheels[w];
        const last = this.lastPos[w];
        const moved = Number.isNaN(last.x)
          ? 1
          : Math.hypot(p.x - last.x, p.z - last.z);
        if (moved > 0.4) {
          last.x = p.x;
          last.z = p.z;
          const head = this.heads[w];
          const pos = this.positions[w];
          const halfW = 0.14;
          pos[head * 6] = p.x - rightX * halfW;
          pos[head * 6 + 1] = p.y + 0.015;
          pos[head * 6 + 2] = p.z - rightZ * halfW;
          pos[head * 6 + 3] = p.x + rightX * halfW;
          pos[head * 6 + 4] = p.y + 0.015;
          pos[head * 6 + 5] = p.z + rightZ * halfW;
          ages[head] = 0;
          this.heads[w] = (head + 1) % this.segments;
          anyVisible = true;
          // Break the strip across the ring wrap so the oldest quad
          // does not streak across the map: collapse the next segment.
          const next = this.heads[w];
          pos[next * 6 + 1] = -50;
          pos[next * 6 + 4] = -50;
          ages[next] = 1e9;
        }
      }
      (this.geometries[w].getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.geometries[w].getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    }
    this.group.visible = anyVisible;
  }

  public clear(): void {
    for (let w = 0; w < 2; w++) {
      this.ages[w].fill(1e9);
      this.lastPos[w].x = Number.NaN;
      this.lastPos[w].z = Number.NaN;
      const pos = this.positions[w];
      for (let i = 0; i < this.segments * 2; i++) pos[i * 3 + 1] = -50;
    }
    this.group.visible = false;
  }

  public dispose(): void {
    for (const g of this.geometries) g.dispose();
    this.material.dispose();
  }
}

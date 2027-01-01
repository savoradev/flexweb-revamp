import * as THREE from 'three';
import { StudioId } from './carConfig';

/**
 * 100% GPU-animated 3D Rain Volume (zero per-frame CPU buffer uploads, 1 draw call).
 * Renders ~950 crisp slanted rain streaks in a 44m × 22m × 44m volume following the active car/camera.
 */
export class GpuRainSystem {
  public readonly mesh: THREE.LineSegments;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly uniforms: {
    uTime: { value: number };
    uCenter: { value: THREE.Vector3 };
    uColor: { value: THREE.Color };
    uOpacity: { value: number };
    uWindX: { value: number };
    uWindZ: { value: number };
  };

  constructor(dropCount = 950) {
    const positions = new Float32Array(dropCount * 2 * 3);
    const phases = new Float32Array(dropCount * 2);
    const speeds = new Float32Array(dropCount * 2);
    const ends = new Float32Array(dropCount * 2);

    let seed = 987654321;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const spanXZ = 44.0;
    const spanY = 22.0;

    for (let i = 0; i < dropCount; i++) {
      const rx = (rand() - 0.5) * spanXZ;
      const ry = rand() * spanY;
      const rz = (rand() - 0.5) * spanXZ;
      const ph = rand();
      const spd = 17.5 + rand() * 8.5;

      const i0 = i * 2;
      const i1 = i0 + 1;
      positions[i0 * 3] = rx;
      positions[i0 * 3 + 1] = ry;
      positions[i0 * 3 + 2] = rz;
      positions[i1 * 3] = rx;
      positions[i1 * 3 + 1] = ry;
      positions[i1 * 3 + 2] = rz;

      phases[i0] = ph;
      phases[i1] = ph;
      speeds[i0] = spd;
      speeds[i1] = spd;
      ends[i0] = 0.0; // top of streak
      ends[i1] = 1.0; // bottom of streak
    }

    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    this.geometry.setAttribute('aSpeed', new THREE.BufferAttribute(speeds, 1));
    this.geometry.setAttribute('aEnd', new THREE.BufferAttribute(ends, 1));

    this.uniforms = {
      uTime: { value: 0 },
      uCenter: { value: new THREE.Vector3(0, 0, 0) },
      uColor: { value: new THREE.Color('#dbe8f5') },
      uOpacity: { value: 0.42 },
      uWindX: { value: 1.4 },
      uWindZ: { value: -1.8 },
    };

    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        attribute float aPhase;
        attribute float aSpeed;
        attribute float aEnd;
        uniform float uTime;
        uniform vec3 uCenter;
        uniform float uWindX;
        uniform float uWindZ;
        varying float vAlpha;

        void main() {
          float spanXZ = 44.0;
          float spanY = 22.0;

          // Wrap drop continuously in world-aligned box around car/camera
          float y = mod(position.y - uTime * aSpeed, spanY);
          float x = mod(position.x + uTime * uWindX + spanXZ * 0.5, spanXZ) - spanXZ * 0.5;
          float z = mod(position.z + uTime * uWindZ + spanXZ * 0.5, spanXZ) - spanXZ * 0.5;

          // Stretch along velocity vector for crisp motion-blurred rain streak
          float streakLen = 0.52 + (aSpeed - 17.5) * 0.025;
          vec3 worldPos = vec3(
            uCenter.x + x + aEnd * uWindX * 0.045,
            y - aEnd * streakLen,
            uCenter.z + z + aEnd * uWindZ * 0.045
          );

          // Soft fade near ground and box edges so streaks never pop
          float edgeFade = 1.0 - smoothstep(14.0, 22.0, length(vec2(x, z)));
          float topFade = smoothstep(0.0, 1.4, y) * (1.0 - smoothstep(18.5, 22.0, y));
          vAlpha = edgeFade * topFade * (0.55 + 0.45 * aEnd);

          gl_Position = projectionMatrix * modelViewMatrix * vec4(worldPos, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uOpacity;
        varying float vAlpha;

        void main() {
          float a = vAlpha * uOpacity;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });

    this.mesh = new THREE.LineSegments(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 25;
  }

  private density = 0;
  private baseOpacity = 0.26;

  /**
   * Progressive rain density 0..1 for animated weather transitions:
   * streak opacity scales with density, mesh visible as soon as
   * density > 0 and hidden exactly at 0 (rain starts/stops gradually
   * instead of popping at full strength).
   */
  public setDensity(density: number): void {
    this.density = Math.max(0, Math.min(1, density));
    this.mesh.visible = this.density > 0;
    this.uniforms.uOpacity.value = this.baseOpacity * this.density;
  }

  public get densityValue(): number {
    return this.density;
  }

  /** Theme base opacity (registered with the controller blender). */
  public get baseOpacityValue(): number {
    return this.baseOpacity;
  }

  public set baseOpacityValue(value: number) {
    this.baseOpacity = value;
    this.uniforms.uOpacity.value = value * this.density;
  }

  /** Live streak colour object (registered with the controller blender). */
  public get colorValue(): THREE.Color {
    return this.uniforms.uColor.value;
  }

  public setEnabled(enabled: boolean): void {
    this.setDensity(enabled ? 1 : 0);
  }

  public applyTheme(studio: StudioId): void {
    if (studio === 'midnight') {
      this.uniforms.uColor.value.set('#a8c4e4');
      this.baseOpacityValue = 0.34;
    } else if (studio === 'dark') {
      this.uniforms.uColor.value.set('#d8c4b0');
      this.baseOpacityValue = 0.30;
    } else {
      this.uniforms.uColor.value.set('#d4e2f0');
      this.baseOpacityValue = 0.26;
    }
  }

  public update(dt: number, centerX: number, centerZ: number, carVx = 0, carVz = 0): void {
    if (!this.mesh.visible) return;
    this.uniforms.uTime.value += dt;
    this.uniforms.uCenter.value.set(centerX, 0, centerZ);
    // Subtle relative wind slant when driving fast through rain
    this.uniforms.uWindX.value = 1.2 - Math.max(-12, Math.min(12, carVx * 0.22));
    this.uniforms.uWindZ.value = -1.6 - Math.max(-14, Math.min(14, carVz * 0.22));
  }

  public dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

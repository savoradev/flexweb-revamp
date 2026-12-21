import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  GraphicsQualityId,
  ResolutionScaleId,
  StudioId,
} from './carConfig';
import { AirportHandle, buildAirportScene } from './buildAirport';
import {
  AircraftFlightPhysics,
  CrashBurstEvent,
  FlapSetting,
  FlightControls,
  FlightTelemetry,
} from './flightPhysics';
import { AircraftRig, loadAirbusA320 } from './loadAircraft';

export type AirportCameraMode = 'chase' | 'cockpit' | 'tower';

export interface AirportControllerOptions {
  container: HTMLElement;
  studio: StudioId;
  graphicsQuality: GraphicsQualityId;
  resolutionScale: ResolutionScaleId;
  muted: boolean;
  onTelemetry: (telemetry: FlightTelemetry) => void;
  onLoading: (loading: boolean, pct?: number) => void;
  onError: (msg: string) => void;
}

class JetAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private rumbleOsc: OscillatorNode | null = null;
  private rumbleGain: GainNode | null = null;
  private fanGain: GainNode | null = null;
  private fanFilter: BiquadFilterNode | null = null;
  private muted = false;
  private stallCooldown = 0;

  public unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ctx = new AC();
      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.25;
      master.connect(ctx.destination);

      // Deep twin-CFM56 exhaust rumble
      const osc = ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = 54;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 160;
      const rGain = ctx.createGain();
      rGain.gain.value = 0.08;
      osc.connect(lp);
      lp.connect(rGain);
      rGain.connect(master);
      osc.start();

      // Filtered white-noise jet fan / airflow whoosh
      const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
      const noise = ctx.createBufferSource();
      noise.buffer = buf;
      noise.loop = true;
      const fFilter = ctx.createBiquadFilter();
      fFilter.type = 'bandpass';
      fFilter.frequency.value = 420;
      fFilter.Q.value = 0.9;
      const fGain = ctx.createGain();
      fGain.gain.value = 0.04;
      noise.connect(fFilter);
      fFilter.connect(fGain);
      fGain.connect(master);
      noise.start();

      this.ctx = ctx;
      this.masterGain = master;
      this.rumbleOsc = osc;
      this.rumbleGain = rGain;
      this.fanFilter = fFilter;
      this.fanGain = fGain;
    } catch {
      // Audio unavailable in headless / restricted environments
    }
  }

  public setMuted(m: boolean): void {
    this.muted = m;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(m ? 0 : 0.25, this.ctx.currentTime, 0.05);
    }
  }

  public update(n1Frac: number, speedMs: number, stall: boolean, dt: number): void {
    if (!this.ctx || !this.rumbleOsc || !this.rumbleGain || !this.fanFilter || !this.fanGain) return;
    if (this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const p = Math.max(0, Math.min(1, (n1Frac - 0.2) / 0.8));
    this.rumbleOsc.frequency.setTargetAtTime(48 + p * 68, t, 0.08);
    this.rumbleGain.gain.setTargetAtTime(0.05 + p * 0.24, t, 0.08);
    this.fanFilter.frequency.setTargetAtTime(280 + p * 740 + Math.min(1, speedMs / 100) * 520, t, 0.08);
    this.fanGain.gain.setTargetAtTime(0.025 + p * 0.22 + Math.min(1, speedMs / 120) * 0.14, t, 0.08);

    this.stallCooldown = Math.max(0, this.stallCooldown - dt);
    if (stall && !this.muted && this.stallCooldown <= 0) {
      this.stallCooldown = 0.42;
      const b = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      b.frequency.value = 680;
      g.gain.setValueAtTime(0.18, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      b.connect(g);
      g.connect(this.masterGain!);
      b.start(t);
      b.stop(t + 0.19);
    }
  }

  public playTouchdown(intensity: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    // Brief rubber tire chirp + low oleo thump
    const thump = this.ctx.createOscillator();
    const gT = this.ctx.createGain();
    thump.frequency.setValueAtTime(85, t);
    thump.frequency.exponentialRampToValueAtTime(32, t + 0.22);
    gT.gain.setValueAtTime(Math.min(0.8, 0.35 * intensity), t);
    gT.gain.exponentialRampToValueAtTime(0.001, t + 0.24);
    thump.connect(gT);
    gT.connect(this.masterGain);
    thump.start(t);
    thump.stop(t + 0.25);

    const chirp = this.ctx.createOscillator();
    const gC = this.ctx.createGain();
    chirp.type = 'triangle';
    chirp.frequency.setValueAtTime(1450, t);
    chirp.frequency.exponentialRampToValueAtTime(980, t + 0.14);
    gC.gain.setValueAtTime(Math.min(0.28, 0.16 * intensity), t);
    gC.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
    chirp.connect(gC);
    gC.connect(this.masterGain);
    chirp.start(t);
    chirp.stop(t + 0.17);
  }

  public playExplosion(intensity: number): void {
    if (!this.ctx || !this.masterGain || this.muted || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime;
    const gainScale = Math.min(1.0, Math.max(0.35, intensity * 0.72));

    // Sub-bass boom drop
    const sub = this.ctx.createOscillator();
    const gSub = this.ctx.createGain();
    sub.type = 'triangle';
    sub.frequency.setValueAtTime(115, t);
    sub.frequency.exponentialRampToValueAtTime(24, t + 0.65);
    gSub.gain.setValueAtTime(0.75 * gainScale, t);
    gSub.gain.exponentialRampToValueAtTime(0.001, t + 0.75);
    sub.connect(gSub);
    gSub.connect(this.masterGain);
    sub.start(t);
    sub.stop(t + 0.78);

    // Filtered noise explosion / tearing aluminum crunch
    const len = Math.floor(this.ctx.sampleRate * 0.9);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 1.4);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(1400, t);
    lp.frequency.exponentialRampToValueAtTime(180, t + 0.85);
    const gN = this.ctx.createGain();
    gN.gain.setValueAtTime(0.85 * gainScale, t);
    gN.gain.exponentialRampToValueAtTime(0.001, t + 0.9);
    src.connect(lp);
    lp.connect(gN);
    gN.connect(this.masterGain);
    src.start(t);
  }

  public dispose(): void {
    try {
      this.rumbleOsc?.stop();
      void this.ctx?.close().catch(() => {});
    } catch {
      // Ignore cleanup errors
    }
    this.ctx = null;
  }
}

interface FxBillboard {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  expandMul: number;
  angle: number;
  spin: number;
  drag: number;
  buoyancy: number;
  seed: number;
  r: number;
  g: number;
  b: number;
}

interface FxSolid {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  size: number;
  rx: number;
  ry: number;
  rz: number;
  wrx: number;
  wry: number;
  color: THREE.Color;
}

function createFlameTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);

  // Outer irregular turbulent flame envelope
  const lobes = [
    { x: 64, y: 68, r: 50, a: 0.52 },
    { x: 54, y: 58, r: 36, a: 0.42 },
    { x: 76, y: 60, r: 34, a: 0.4 },
    { x: 64, y: 42, r: 32, a: 0.48 },
    { x: 60, y: 30, r: 22, a: 0.36 },
    { x: 72, y: 34, r: 20, a: 0.32 },
  ];
  for (const l of lobes) {
    const g = ctx.createRadialGradient(l.x, l.y, 1, l.x, l.y, l.r);
    g.addColorStop(0, `rgba(255,255,255,${l.a})`);
    g.addColorStop(0.38, `rgba(255,235,200,${l.a * 0.72})`);
    g.addColorStop(0.75, `rgba(255,190,130,${l.a * 0.28})`);
    g.addColorStop(1, 'rgba(255,140,80,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(l.x, l.y, l.r, 0, Math.PI * 2);
    ctx.fill();
  }
  // White-hot plasma core
  const core = ctx.createRadialGradient(64, 70, 2, 64, 68, 28);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.5, 'rgba(255,255,255,0.65)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(64, 68, 28, 0, Math.PI * 2);
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createSmokeTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);

  // Billowy multi-lobed cloud puff with subtle 3D top-left shading
  const puffs = [
    { x: 64, y: 66, r: 44, shade: 205, a: 0.42 },
    { x: 46, y: 58, r: 30, shade: 235, a: 0.36 },
    { x: 82, y: 60, r: 29, shade: 175, a: 0.34 },
    { x: 56, y: 42, r: 28, shade: 250, a: 0.35 },
    { x: 74, y: 44, r: 26, shade: 215, a: 0.32 },
    { x: 44, y: 78, r: 27, shade: 165, a: 0.3 },
    { x: 80, y: 79, r: 26, shade: 140, a: 0.32 },
    { x: 62, y: 84, r: 28, shade: 155, a: 0.28 },
    { x: 64, y: 56, r: 26, shade: 245, a: 0.34 },
  ];
  for (const p of puffs) {
    const g = ctx.createRadialGradient(p.x - p.r * 0.14, p.y - p.r * 0.14, 2, p.x, p.y, p.r);
    g.addColorStop(0, `rgba(${p.shade},${p.shade},${p.shade},${p.a})`);
    g.addColorStop(0.55, `rgba(${Math.round(p.shade * 0.85)},${Math.round(p.shade * 0.85)},${Math.round(p.shade * 0.85)},${p.a * 0.55})`);
    g.addColorStop(1, `rgba(${Math.round(p.shade * 0.6)},${Math.round(p.shade * 0.6)},${Math.round(p.shade * 0.6)},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createScorchTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, S, S);

  // Feathered elliptical soot cloud
  const base = ctx.createRadialGradient(64, 64, 6, 64, 64, 58);
  base.addColorStop(0, 'rgba(18,16,15,0.88)');
  base.addColorStop(0.45, 'rgba(22,20,18,0.52)');
  base.addColorStop(0.8, 'rgba(20,18,16,0.16)');
  base.addColorStop(1, 'rgba(20,18,16,0)');
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, S, S);

  // Parallel scraping / gouge skid streaks along Z
  const lanes = [34, 48, 63, 79, 92];
  for (let i = 0; i < lanes.length; i++) {
    const lx = lanes[i];
    const g = ctx.createLinearGradient(0, 6, 0, 122);
    g.addColorStop(0, 'rgba(8,8,10,0)');
    g.addColorStop(0.25, `rgba(8,8,10,${i % 2 === 0 ? 0.55 : 0.32})`);
    g.addColorStop(0.75, `rgba(12,10,8,${i % 2 === 0 ? 0.45 : 0.25})`);
    g.addColorStop(1, 'rgba(8,8,10,0)');
    ctx.fillStyle = g;
    ctx.fillRect(lx - (i === 2 ? 7 : 3), 6, i === 2 ? 14 : 6, 116);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

function createGroundGlowTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(255,190,85,0.68)');
  g.addColorStop(0.35, 'rgba(255,110,20,0.34)');
  g.addColorStop(0.7, 'rgba(200,45,5,0.1)');
  g.addColorStop(1, 'rgba(160,20,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

const FIRE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAngle;
  attribute float aLife;
  uniform float uScale;
  varying float vAngle;
  varying float vLife;
  void main() {
    vAngle = aAngle;
    vLife = aLife;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp(aSize * uScale / dist, 2.0, 180.0);
  }
`;

const FIRE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying float vAngle;
  varying float vLife;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float ca = cos(vAngle);
    float sa = sin(vAngle);
    uv = mat2(ca, -sa, sa, ca) * uv + 0.5;
    vec4 tex = texture2D(uMap, uv);
    if (tex.a < 0.02) discard;

    // Physical blackbody ramp: white-hot core -> bright amber -> deep crimson -> fading ember
    vec3 c0 = vec3(1.0, 0.97, 0.80);
    vec3 c1 = vec3(1.0, 0.56, 0.11);
    vec3 c2 = vec3(0.84, 0.16, 0.04);
    vec3 c3 = vec3(0.22, 0.04, 0.01);
    vec3 col;
    if (vLife < 0.25) {
      col = mix(c0, c1, vLife / 0.25);
    } else if (vLife < 0.65) {
      col = mix(c1, c2, (vLife - 0.25) / 0.40);
    } else {
      col = mix(c2, c3, (vLife - 0.65) / 0.35);
    }
    // Brighter interior core using texture alpha density
    col = mix(col, c0, smoothstep(0.68, 0.98, tex.a) * (1.0 - vLife) * 0.65);

    float fadeIn = smoothstep(0.0, 0.08, vLife);
    float fadeOut = 1.0 - smoothstep(0.32, 1.0, vLife);
    float alpha = tex.a * fadeIn * fadeOut * 0.88;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

const SMOKE_VERT = /* glsl */ `
  attribute float aSize;
  attribute float aAngle;
  attribute float aLife;
  attribute vec3 aColor;
  uniform float uScale;
  varying float vAngle;
  varying float vLife;
  varying vec3 vColor;
  void main() {
    vAngle = aAngle;
    vLife = aLife;
    vColor = aColor;
    vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPos;
    float dist = max(1.0, -mvPos.z);
    gl_PointSize = clamp(aSize * uScale / dist, 2.0, 210.0);
  }
`;

const SMOKE_FRAG = /* glsl */ `
  uniform sampler2D uMap;
  varying float vAngle;
  varying float vLife;
  varying vec3 vColor;
  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float ca = cos(vAngle);
    float sa = sin(vAngle);
    uv = mat2(ca, -sa, sa, ca) * uv + 0.5;
    vec4 tex = texture2D(uMap, uv);
    if (tex.a < 0.02) discard;

    // Preserve subtle 3D cloud shading from texture RGB + gentle warm darkening at base
    vec3 col = vColor * (0.68 + tex.rgb * 0.58);
    float fadeIn = smoothstep(0.0, 0.14, vLife);
    float fadeOut = 1.0 - smoothstep(0.38, 1.0, vLife);
    float alpha = tex.a * fadeIn * fadeOut * 0.66;
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col, alpha);
  }
`;

/** Ultra-fast 6-draw-call soft volumetric VFX pool (zero extra dynamic lights!). */
class CrashFxPool {
  private readonly fireMax = 180;
  private readonly smokeMax = 260;
  private readonly sparkMax = 180;
  private readonly debrisMax = 90;
  private readonly scorchMax = 280;
  private readonly glowMax = 6;

  private readonly fireList: FxBillboard[] = [];
  private readonly smokeList: FxBillboard[] = [];
  private readonly sparkList: FxSolid[] = [];
  private readonly debrisList: FxSolid[] = [];

  private readonly fireGeo: THREE.BufferGeometry;
  private readonly fireMat: THREE.ShaderMaterial;
  private readonly firePoints: THREE.Points;
  private readonly firePos = new Float32Array(this.fireMax * 3);
  private readonly fireSize = new Float32Array(this.fireMax);
  private readonly fireAngle = new Float32Array(this.fireMax);
  private readonly fireLife = new Float32Array(this.fireMax);

  private readonly smokeGeo: THREE.BufferGeometry;
  private readonly smokeMat: THREE.ShaderMaterial;
  private readonly smokePoints: THREE.Points;
  private readonly smokePos = new Float32Array(this.smokeMax * 3);
  private readonly smokeSize = new Float32Array(this.smokeMax);
  private readonly smokeAngle = new Float32Array(this.smokeMax);
  private readonly smokeLife = new Float32Array(this.smokeMax);
  private readonly smokeCol = new Float32Array(this.smokeMax * 3);

  private readonly sparkInst: THREE.InstancedMesh;
  private readonly debrisInst: THREE.InstancedMesh;
  private readonly scorchInst: THREE.InstancedMesh;
  private readonly glowInst: THREE.InstancedMesh;

  private scorchCount = 0;
  private scorchCursor = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpZ = new THREE.Vector3(0, 0, 1);
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpBufSize = new THREE.Vector2();
  private readonly tmpColor = new THREE.Color();
  private readonly cSparkHi = new THREE.Color('#fff6b8');
  private readonly cSparkLo = new THREE.Color('#ff9c1f');
  private readonly cEmber = new THREE.Color('#ffbd55');
  private readonly cDebrisLt = new THREE.Color('#f1f5f9');
  private readonly cDebrisMd = new THREE.Color('#94a3b8');
  private readonly cDebrisDk = new THREE.Color('#334155');
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(scene: THREE.Scene) {
    const flameTex = createFlameTexture();
    const smokeTex = createSmokeTexture();
    const scorchTex = createScorchTexture();
    const glowTex = createGroundGlowTexture();

    // 1. Soft additive volumetric fire billboards (1 draw call)
    this.fireGeo = new THREE.BufferGeometry();
    this.fireGeo.setAttribute('position', new THREE.BufferAttribute(this.firePos, 3));
    this.fireGeo.setAttribute('aSize', new THREE.BufferAttribute(this.fireSize, 1));
    this.fireGeo.setAttribute('aAngle', new THREE.BufferAttribute(this.fireAngle, 1));
    this.fireGeo.setAttribute('aLife', new THREE.BufferAttribute(this.fireLife, 1));
    this.fireGeo.setDrawRange(0, 0);
    this.fireMat = new THREE.ShaderMaterial({
      vertexShader: FIRE_VERT,
      fragmentShader: FIRE_FRAG,
      uniforms: {
        uMap: { value: flameTex },
        uScale: { value: 600 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.firePoints = new THREE.Points(this.fireGeo, this.fireMat);
    this.firePoints.frustumCulled = false;
    this.firePoints.renderOrder = 3;
    scene.add(this.firePoints);

    // 2. Soft billowing turbulent smoke & dirt billboards (1 draw call)
    this.smokeGeo = new THREE.BufferGeometry();
    this.smokeGeo.setAttribute('position', new THREE.BufferAttribute(this.smokePos, 3));
    this.smokeGeo.setAttribute('aSize', new THREE.BufferAttribute(this.smokeSize, 1));
    this.smokeGeo.setAttribute('aAngle', new THREE.BufferAttribute(this.smokeAngle, 1));
    this.smokeGeo.setAttribute('aLife', new THREE.BufferAttribute(this.smokeLife, 1));
    this.smokeGeo.setAttribute('aColor', new THREE.BufferAttribute(this.smokeCol, 3));
    this.smokeGeo.setDrawRange(0, 0);
    this.smokeMat = new THREE.ShaderMaterial({
      vertexShader: SMOKE_VERT,
      fragmentShader: SMOKE_FRAG,
      uniforms: {
        uMap: { value: smokeTex },
        uScale: { value: 600 },
      },
      transparent: true,
      depthWrite: false,
    });
    this.smokePoints = new THREE.Points(this.smokeGeo, this.smokeMat);
    this.smokePoints.frustumCulled = false;
    this.smokePoints.renderOrder = 2;
    scene.add(this.smokePoints);

    // 3. Velocity-aligned thin incandescent spark streaks (1 draw call)
    const sparkGeo = new THREE.BoxGeometry(0.08, 0.08, 1.45);
    const sparkMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.sparkInst = new THREE.InstancedMesh(sparkGeo, sparkMat, this.sparkMax);
    this.sparkInst.renderOrder = 4;

    // 4. Flat spinning metallic airframe shards (1 draw call)
    const debrisGeo = new THREE.BoxGeometry(0.75, 0.09, 1.15);
    const debrisMat = new THREE.MeshStandardMaterial({
      color: '#cbd5e1',
      roughness: 0.52,
      metalness: 0.58,
    });
    this.debrisInst = new THREE.InstancedMesh(debrisGeo, debrisMat, this.debrisMax);

    // 5. Feathered textured ground scorch & mud furrow decals (1 draw call)
    const scorchGeo = new THREE.PlaneGeometry(4.4, 7.6);
    scorchGeo.rotateX(-Math.PI / 2);
    const scorchMat = new THREE.MeshBasicMaterial({
      map: scorchTex,
      color: '#ffffff',
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.scorchInst = new THREE.InstancedMesh(scorchGeo, scorchMat, this.scorchMax);

    // 6. Additive ground fire glow decals (zero dynamic lights!)
    const glowGeo = new THREE.PlaneGeometry(24, 24);
    glowGeo.rotateX(-Math.PI / 2);
    const glowMat = new THREE.MeshBasicMaterial({
      map: glowTex,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.glowInst = new THREE.InstancedMesh(glowGeo, glowMat, this.glowMax);
    this.glowInst.renderOrder = 1;

    for (const inst of [this.sparkInst, this.debrisInst, this.scorchInst, this.glowInst]) {
      inst.count = 0;
      inst.frustumCulled = false;
      scene.add(inst);
    }

    this.disposables.push(
      flameTex, smokeTex, scorchTex, glowTex,
      this.fireGeo, this.fireMat,
      this.smokeGeo, this.smokeMat,
      sparkGeo, sparkMat,
      debrisGeo, debrisMat,
      scorchGeo, scorchMat,
      glowGeo, glowMat
    );
  }

  public spawnEvent(ev: CrashBurstEvent): void {
    const isGrass = ev.surface === 'grass';
    if (ev.kind === 'scrape') {
      const k = Math.max(0.6, Math.min(1.65, ev.intensity));
      const yaw = ev.dirX !== undefined && ev.dirZ !== undefined ? Math.atan2(ev.dirX, ev.dirZ) : Math.random() * Math.PI;
      this.dummy.position.set(ev.x, 0.045, ev.z);
      this.dummy.rotation.set(0, yaw, 0);
      this.dummy.scale.set(0.88 * k, 1, 1.05 * k);
      this.dummy.updateMatrix();
      const idx = this.scorchCursor;
      this.scorchCursor = (this.scorchCursor + 1) % this.scorchMax;
      if (this.scorchCount < this.scorchMax) this.scorchCount++;
      this.scorchInst.setMatrixAt(idx, this.dummy.matrix);
      this.tmpColor.set(isGrass ? '#2f2419' : '#141518');
      this.scorchInst.setColorAt(idx, this.tmpColor);
      this.scorchInst.count = this.scorchCount;
      this.scorchInst.instanceMatrix.needsUpdate = true;
      if (this.scorchInst.instanceColor) this.scorchInst.instanceColor.needsUpdate = true;
      return;
    }

    if (ev.kind === 'dust') {
      const k = Math.max(0.45, Math.min(1.5, ev.intensity));
      const count = Math.round(4 + k * 5);
      for (let i = 0; i < count; i++) {
        const tone = Math.random();
        const r = isGrass ? 0.42 + tone * 0.14 : 0.72 + tone * 0.16;
        const g = isGrass ? 0.34 + tone * 0.11 : 0.74 + tone * 0.14;
        const b = isGrass ? 0.24 + tone * 0.09 : 0.76 + tone * 0.14;
        this.push(this.smokeList, this.smokeMax, {
          x: ev.x + (Math.random() - 0.5) * 4.0,
          y: Math.max(0.5, ev.y + Math.random() * 1.4),
          z: ev.z + (Math.random() - 0.5) * 4.0,
          vx: (Math.random() - 0.5) * 10 * k + 1.8,
          vy: (2.2 + Math.random() * 5.2) * k,
          vz: (Math.random() - 0.5) * 10 * k,
          life: 0,
          maxLife: 1.15 + Math.random() * 1.1,
          size: (2.4 + Math.random() * 3.0) * k,
          expandMul: 2.6,
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 1.4,
          drag: 1.55,
          buoyancy: 0.7,
          seed: Math.random(),
          r, g, b,
        });
      }
      return;
    }

    if (ev.kind === 'explosion') {
      const k = Math.max(0.6, Math.min(1.85, ev.intensity));
      // Intense billowing fireball core
      for (let i = 0; i < 24; i++) {
        this.push(this.fireList, this.fireMax, {
          x: ev.x + (Math.random() - 0.5) * 5.5,
          y: Math.max(0.9, ev.y + Math.random() * 3.0),
          z: ev.z + (Math.random() - 0.5) * 5.5,
          vx: (Math.random() - 0.5) * 18 * k + ev.nx * 5,
          vy: (2.5 + Math.random() * 13) * k,
          vz: (Math.random() - 0.5) * 18 * k + ev.nz * 5,
          life: 0,
          maxLife: 0.65 + Math.random() * 0.75,
          size: (4.8 + Math.random() * 5.4) * k,
          expandMul: 1.9,
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 2.2,
          drag: 1.65,
          buoyancy: 5.5,
          seed: Math.random(),
          r: 1, g: 1, b: 1,
        });
      }
      // Dense rolling dark fuel smoke mushroom + warm fire-lit base clouds
      for (let i = 0; i < 26; i++) {
        const litBase = i < 7;
        const v = 0.08 + Math.random() * 0.14;
        this.push(this.smokeList, this.smokeMax, {
          x: ev.x + (Math.random() - 0.5) * 7.5,
          y: Math.max(1.2, ev.y + Math.random() * 4.2),
          z: ev.z + (Math.random() - 0.5) * 7.5,
          vx: (Math.random() - 0.5) * 11 * k + 1.8,
          vy: (4.0 + Math.random() * 9.5) * k,
          vz: (Math.random() - 0.5) * 11 * k,
          life: 0,
          maxLife: 3.4 + Math.random() * 2.6,
          size: (5.2 + Math.random() * 5.8) * k,
          expandMul: 3.0,
          angle: Math.random() * Math.PI * 2,
          spin: (Math.random() - 0.5) * 0.9,
          drag: 0.85,
          buoyancy: 2.8,
          seed: Math.random(),
          r: litBase ? 0.52 : v,
          g: litBase ? 0.24 : v,
          b: litBase ? 0.1 : v + 0.02,
        });
      }
      // Fast glowing sparks
      for (let i = 0; i < 22; i++) {
        this.push(this.sparkList, this.sparkMax, {
          x: ev.x + (Math.random() - 0.5) * 2.5,
          y: Math.max(0.5, ev.y + 0.5),
          z: ev.z + (Math.random() - 0.5) * 2.5,
          vx: (Math.random() - 0.5) * 38 * k + ev.nx * 10,
          vy: (6 + Math.random() * 22) * k,
          vz: (Math.random() - 0.5) * 38 * k + ev.nz * 10,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.55,
          size: 0.75 + Math.random() * 0.75,
          rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0,
          color: i % 2 === 0 ? this.cSparkHi : this.cSparkLo,
        });
      }
      // Spinning metallic shards
      for (let i = 0; i < 12; i++) {
        this.push(this.debrisList, this.debrisMax, {
          x: ev.x + (Math.random() - 0.5) * 3.0,
          y: Math.max(0.5, ev.y + 0.6),
          z: ev.z + (Math.random() - 0.5) * 3.0,
          vx: (Math.random() - 0.5) * 28 * k + ev.nx * 8,
          vy: (5 + Math.random() * 18) * k,
          vz: (Math.random() - 0.5) * 28 * k + ev.nz * 8,
          life: 0,
          maxLife: 1.8 + Math.random() * 1.4,
          size: 0.9 + Math.random() * 1.35,
          rx: Math.random() * 6, ry: Math.random() * 6, rz: Math.random() * 6,
          wrx: (Math.random() - 0.5) * 14, wry: (Math.random() - 0.5) * 14,
          color: i % 3 === 0 ? this.cDebrisLt : i % 2 === 0 ? this.cDebrisMd : this.cDebrisDk,
        });
      }
      return;
    }

    if (ev.kind === 'debris') {
      const k = Math.max(0.5, Math.min(1.5, ev.intensity));
      for (let i = 0; i < 14; i++) {
        this.push(this.debrisList, this.debrisMax, {
          x: ev.x + (Math.random() - 0.5) * 2.4,
          y: Math.max(0.5, ev.y),
          z: ev.z + (Math.random() - 0.5) * 2.4,
          vx: (Math.random() - 0.5) * 24 * k + ev.nx * 6,
          vy: (4 + Math.random() * 14) * k,
          vz: (Math.random() - 0.5) * 24 * k + ev.nz * 6,
          life: 0,
          maxLife: 1.6 + Math.random() * 1.2,
          size: 1.0 + Math.random() * 1.3,
          rx: Math.random() * 6, ry: Math.random() * 6, rz: Math.random() * 6,
          wrx: (Math.random() - 0.5) * 12, wry: (Math.random() - 0.5) * 12,
          color: i % 2 === 0 ? this.cDebrisLt : this.cDebrisDk,
        });
      }
      return;
    }

    // High-speed grinding spark shower
    const count = Math.round(7 + ev.intensity * 7);
    for (let i = 0; i < count; i++) {
      this.push(this.sparkList, this.sparkMax, {
        x: ev.x + (Math.random() - 0.5) * 1.2,
        y: Math.max(0.15, ev.y),
        z: ev.z + (Math.random() - 0.5) * 1.2,
        vx: (Math.random() - 0.5) * 20 + ev.nx * 7,
        vy: 2.2 + Math.random() * 9.5 + ev.ny * 4,
        vz: (Math.random() - 0.5) * 20 + ev.nz * 7,
        life: 0,
        maxLife: 0.28 + Math.random() * 0.34,
        size: 0.55 + Math.random() * 0.75,
        rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0,
        color: i % 2 === 0 ? this.cSparkHi : this.cSparkLo,
      });
    }
  }

  public emitPlume(x: number, y: number, z: number, intensity: number, windMul = 1.0): void {
    const k = Math.max(0.55, intensity);
    // Layered rising soft flame tongues
    this.push(this.fireList, this.fireMax, {
      x: x + (Math.random() - 0.5) * 2.6,
      y: y + Math.random() * 0.8,
      z: z + (Math.random() - 0.5) * 2.6,
      vx: (Math.random() - 0.5) * 3.0 + 1.0 * windMul,
      vy: 3.8 + Math.random() * 5.2,
      vz: (Math.random() - 0.5) * 3.0 + 0.4 * windMul,
      life: 0,
      maxLife: 0.48 + Math.random() * 0.42,
      size: (3.2 + Math.random() * 2.6) * k,
      expandMul: 1.15,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 1.8,
      drag: 1.1,
      buoyancy: 4.5,
      seed: Math.random(),
      r: 1, g: 1, b: 1,
    });
    // Dense towering black smoke column (with occasional fire-lit warm underbelly!)
    const lit = Math.random() < 0.22;
    const tone = 0.08 + Math.random() * 0.14;
    this.push(this.smokeList, this.smokeMax, {
      x: x + (Math.random() - 0.5) * 3.4,
      y: y + 1.8 + Math.random() * 1.2,
      z: z + (Math.random() - 0.5) * 3.4,
      vx: (Math.random() - 0.5) * 3.6 + 2.2 * windMul,
      vy: 5.5 + Math.random() * 5.0,
      vz: (Math.random() - 0.5) * 3.6 + 0.8 * windMul,
      life: 0,
      maxLife: 3.6 + Math.random() * 2.4,
      size: (4.4 + Math.random() * 3.2) * k,
      expandMul: 3.1,
      angle: Math.random() * Math.PI * 2,
      spin: (Math.random() - 0.5) * 0.75,
      drag: 0.55,
      buoyancy: 2.4,
      seed: Math.random(),
      r: lit ? 0.56 : tone,
      g: lit ? 0.24 : tone,
      b: lit ? 0.08 : tone + 0.02,
    });
    // Occasional rising burning ember spark
    if (Math.random() < 0.45) {
      this.push(this.sparkList, this.sparkMax, {
        x: x + (Math.random() - 0.5) * 2.4,
        y: y + 0.8,
        z: z + (Math.random() - 0.5) * 2.4,
        vx: (Math.random() - 0.5) * 5.0 + 1.5,
        vy: 5.0 + Math.random() * 6.5,
        vz: (Math.random() - 0.5) * 5.0,
        life: 0,
        maxLife: 0.7 + Math.random() * 0.6,
        size: 0.42,
        rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0,
        color: this.cEmber,
      });
    }
  }

  public syncFireGlows(sources: ReadonlyArray<{ x: number; z: number; intensity: number }>, timeSec: number): void {
    const count = Math.min(this.glowMax, sources.length);
    for (let i = 0; i < count; i++) {
      const s = sources[i];
      const pulse = 0.9 + 0.16 * Math.sin(timeSec * 14.0 + i * 2.3);
      const sz = Math.max(0.4, s.intensity) * pulse;
      this.dummy.position.set(s.x, 0.09, s.z);
      this.dummy.rotation.set(0, 0, 0);
      this.dummy.scale.set(sz, 1, sz);
      this.dummy.updateMatrix();
      this.glowInst.setMatrixAt(i, this.dummy.matrix);
    }
    this.glowInst.count = count;
    if (count > 0) this.glowInst.instanceMatrix.needsUpdate = true;
  }

  private push<T>(list: T[], max: number, p: T): void {
    if (list.length >= max) list.shift();
    list.push(p);
  }

  public update(dt: number, camera: THREE.PerspectiveCamera, renderer: THREE.WebGLRenderer): void {
    const drawH = renderer.getDrawingBufferSize(this.tmpBufSize).y || 720;
    const uScale = (drawH * 0.5) / Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5));
    this.fireMat.uniforms.uScale.value = uScale;
    this.smokeMat.uniforms.uScale.value = uScale;

    // Update volumetric fire billboards
    let wf = 0;
    for (let i = 0; i < this.fireList.length; i++) {
      const p = this.fireList[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      const dragExp = Math.exp(-p.drag * dt);
      p.vx *= dragExp;
      p.vz *= dragExp;
      p.vy += p.buoyancy * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.angle += p.spin * dt;
      const t = p.life / p.maxLife;
      const i3 = wf * 3;
      this.firePos[i3] = p.x;
      this.firePos[i3 + 1] = p.y;
      this.firePos[i3 + 2] = p.z;
      this.fireSize[wf] = p.size * (0.55 + t * p.expandMul);
      this.fireAngle[wf] = p.angle;
      this.fireLife[wf] = t;
      this.fireList[wf] = p;
      wf++;
    }
    this.fireList.length = wf;
    this.fireGeo.setDrawRange(0, wf);
    if (wf > 0) {
      const pAttr = this.fireGeo.getAttribute('position') as THREE.BufferAttribute;
      const sAttr = this.fireGeo.getAttribute('aSize') as THREE.BufferAttribute;
      const aAttr = this.fireGeo.getAttribute('aAngle') as THREE.BufferAttribute;
      const lAttr = this.fireGeo.getAttribute('aLife') as THREE.BufferAttribute;
      pAttr.clearUpdateRanges(); pAttr.addUpdateRange(0, wf * 3); pAttr.needsUpdate = true;
      sAttr.clearUpdateRanges(); sAttr.addUpdateRange(0, wf); sAttr.needsUpdate = true;
      aAttr.clearUpdateRanges(); aAttr.addUpdateRange(0, wf); aAttr.needsUpdate = true;
      lAttr.clearUpdateRanges(); lAttr.addUpdateRange(0, wf); lAttr.needsUpdate = true;
    }

    // Update billowing smoke & dust billboards
    let ws = 0;
    for (let i = 0; i < this.smokeList.length; i++) {
      const p = this.smokeList[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      const dragExp = Math.exp(-p.drag * dt);
      p.vx *= dragExp;
      p.vz *= dragExp;
      p.vy = p.vy * dragExp + p.buoyancy * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      p.angle += p.spin * dt;
      const t = p.life / p.maxLife;
      const i3 = ws * 3;
      this.smokePos[i3] = p.x;
      this.smokePos[i3 + 1] = p.y;
      this.smokePos[i3 + 2] = p.z;
      this.smokeSize[ws] = p.size * (0.45 + Math.sqrt(t) * p.expandMul);
      this.smokeAngle[ws] = p.angle;
      this.smokeLife[ws] = t;
      this.smokeCol[i3] = p.r;
      this.smokeCol[i3 + 1] = p.g;
      this.smokeCol[i3 + 2] = p.b;
      this.smokeList[ws] = p;
      ws++;
    }
    this.smokeList.length = ws;
    this.smokeGeo.setDrawRange(0, ws);
    if (ws > 0) {
      const pAttr = this.smokeGeo.getAttribute('position') as THREE.BufferAttribute;
      const sAttr = this.smokeGeo.getAttribute('aSize') as THREE.BufferAttribute;
      const aAttr = this.smokeGeo.getAttribute('aAngle') as THREE.BufferAttribute;
      const lAttr = this.smokeGeo.getAttribute('aLife') as THREE.BufferAttribute;
      const cAttr = this.smokeGeo.getAttribute('aColor') as THREE.BufferAttribute;
      pAttr.clearUpdateRanges(); pAttr.addUpdateRange(0, ws * 3); pAttr.needsUpdate = true;
      sAttr.clearUpdateRanges(); sAttr.addUpdateRange(0, ws); sAttr.needsUpdate = true;
      aAttr.clearUpdateRanges(); aAttr.addUpdateRange(0, ws); aAttr.needsUpdate = true;
      lAttr.clearUpdateRanges(); lAttr.addUpdateRange(0, ws); lAttr.needsUpdate = true;
      cAttr.clearUpdateRanges(); cAttr.addUpdateRange(0, ws * 3); cAttr.needsUpdate = true;
    }

    // Update velocity-aligned spark streaks
    let wk = 0;
    for (let i = 0; i < this.sparkList.length; i++) {
      const p = this.sparkList[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      p.vy -= 18.0 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0.08) {
        p.y = 0.08;
        p.vy = -p.vy * 0.36;
        p.vx *= 0.68;
        p.vz *= 0.68;
      }
      const t = p.life / p.maxLife;
      const spd = Math.hypot(p.vx, p.vy, p.vz);
      this.dummy.position.set(p.x, p.y, p.z);
      if (spd > 0.2) {
        this.tmpDir.set(p.vx / spd, p.vy / spd, p.vz / spd);
        this.tmpQuat.setFromUnitVectors(this.tmpZ, this.tmpDir);
        this.dummy.quaternion.copy(this.tmpQuat);
      } else {
        this.dummy.rotation.set(0, 0, 0);
      }
      const sc = p.size * (1 - t * 0.55);
      const stretch = Math.min(3.0, Math.max(0.45, spd * 0.085));
      this.dummy.scale.set(sc, sc, sc * stretch);
      this.dummy.updateMatrix();
      this.sparkInst.setMatrixAt(wk, this.dummy.matrix);
      this.sparkInst.setColorAt(wk, p.color);
      this.sparkList[wk] = p;
      wk++;
    }
    this.sparkList.length = wk;
    this.sparkInst.count = wk;
    if (wk > 0) {
      this.sparkInst.instanceMatrix.needsUpdate = true;
      if (this.sparkInst.instanceColor) this.sparkInst.instanceColor.needsUpdate = true;
    }

    // Update spinning metallic debris shards
    let wd = 0;
    for (let i = 0; i < this.debrisList.length; i++) {
      const p = this.debrisList[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      p.vy -= 15.0 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (p.y < 0.1) {
        p.y = 0.1;
        p.vy = -p.vy * 0.28;
        p.vx *= 0.65;
        p.vz *= 0.65;
      }
      p.rx += p.wrx * dt;
      p.ry += p.wry * dt;
      const t = p.life / p.maxLife;
      const sc = p.size * (1 - t * 0.35);
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.rx, p.ry, p.rz);
      this.dummy.scale.setScalar(Math.max(0.05, sc));
      this.dummy.updateMatrix();
      this.debrisInst.setMatrixAt(wd, this.dummy.matrix);
      this.debrisInst.setColorAt(wd, p.color);
      this.debrisList[wd] = p;
      wd++;
    }
    this.debrisList.length = wd;
    this.debrisInst.count = wd;
    if (wd > 0) {
      this.debrisInst.instanceMatrix.needsUpdate = true;
      if (this.debrisInst.instanceColor) this.debrisInst.instanceColor.needsUpdate = true;
    }
  }

  public clear(): void {
    this.fireList.length = 0;
    this.smokeList.length = 0;
    this.sparkList.length = 0;
    this.debrisList.length = 0;
    this.fireGeo.setDrawRange(0, 0);
    this.smokeGeo.setDrawRange(0, 0);
    this.sparkInst.count = 0;
    this.debrisInst.count = 0;
    this.scorchInst.count = 0;
    this.glowInst.count = 0;
    this.scorchCount = 0;
    this.scorchCursor = 0;
  }

  public dispose(): void {
    this.firePoints.parent?.remove(this.firePoints);
    this.smokePoints.parent?.remove(this.smokePoints);
    for (const inst of [this.sparkInst, this.debrisInst, this.scorchInst, this.glowInst]) {
      inst.parent?.remove(inst);
    }
    for (const d of this.disposables) d.dispose();
  }
}

export class AirportSceneController {
  private readonly container: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly airport: AirportHandle;
  private readonly fxPool: CrashFxPool;
  public readonly physics: AircraftFlightPhysics;
  private readonly audio = new JetAudioEngine();
  private aircraft: AircraftRig | null = null;

  private readonly onTelemetry: (t: FlightTelemetry) => void;
  private readonly onLoading: (loading: boolean, pct?: number) => void;
  private readonly onError: (msg: string) => void;
  private readonly resizeObserver: ResizeObserver;

  private graphicsQuality: GraphicsQualityId;
  private resolutionScale: ResolutionScaleId;
  private cameraMode: AirportCameraMode = 'chase';
  private userOrbitedOffset = false;
  private disposed = false;
  private frameId = 0;
  private lastTickMs = 0;
  private simTime = 0;
  private lastEmitMs = 0;
  private lastPrevX = 0;
  private lastPrevY = 0;
  private lastPrevZ = 0;
  private isSoftwareGl = false;
  private shadowDirty = true;
  private shakeIntensity = 0;
  private fxEmitTimer = 0;
  private readonly glowSources: Array<{ x: number; z: number; intensity: number }> = Array.from(
    { length: 6 },
    () => ({ x: 0, z: 0, intensity: 0 })
  );
  private readonly glowView: Array<{ x: number; z: number; intensity: number }> = [];

  // Live merged keyboard + touch control state
  private readonly keys = new Set<string>();
  private touchPatch: Partial<FlightControls> = {};
  private throttleCmd = 0;

  private readonly tmpVec = new THREE.Vector3();
  private readonly tmpLook = new THREE.Vector3();
  private readonly tmpBasisX = new THREE.Vector3();
  private readonly tmpBasisY = new THREE.Vector3();
  private readonly tmpBasisZ = new THREE.Vector3();
  private readonly tmpMat = new THREE.Matrix4();
  private readonly tmpQuat = new THREE.Quaternion();

  private readonly onKeyDownHandler: (e: KeyboardEvent) => void;
  private readonly onKeyUpHandler: (e: KeyboardEvent) => void;
  private readonly onPointerUnlockHandler: () => void;

  constructor(opts: AirportControllerOptions) {
    this.container = opts.container;
    this.onTelemetry = opts.onTelemetry;
    this.onLoading = opts.onLoading;
    this.onError = opts.onError;
    this.graphicsQuality = opts.graphicsQuality;
    this.resolutionScale = opts.resolutionScale;
    this.audio.setMuted(opts.muted);

    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
    });
    const gl = this.renderer.getContext();
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const rName = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    this.isSoftwareGl = /swiftshader|llvmpipe|software/i.test(rName);

    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.domElement.style.touchAction = 'none';
    this.container.appendChild(this.renderer.domElement);

    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, w / h, 0.25, 9500);
    this.camera.position.set(16, 11, -38);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 8;
    this.controls.maxDistance = 320;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.addEventListener('start', () => {
      if (this.cameraMode === 'chase') {
        this.userOrbitedOffset = true;
      }
    });

    this.physics = new AircraftFlightPhysics();
    this.airport = buildAirportScene(this.scene, this.isSoftwareGl, maxAniso);
    this.fxPool = new CrashFxPool(this.scene);
    this.airport.applyTheme(opts.studio);
    this.applyQualityAndResolution();

    this.lastPrevX = this.physics.x;
    this.lastPrevY = this.physics.y;
    this.lastPrevZ = this.physics.z;
    this.controls.target.set(this.physics.x, this.physics.y + 1.5, this.physics.z);
    this.controls.update();

    this.onLoading(true, 0);
    loadAirbusA320(maxAniso, this.physics.softBody, (pct) => {
      if (!this.disposed) this.onLoading(true, pct);
    })
      .then((rig) => {
        if (this.disposed) {
          rig.dispose();
          return;
        }
        this.aircraft = rig;
        this.scene.add(rig.root);
        this.scene.add(rig.detachedRoot);
        this.shadowDirty = true;
        this.syncAircraftTransform();
        this.onLoading(false, 100);
      })
      .catch((err) => {
        if (this.disposed) return;
        this.onLoading(false);
        this.onError(`Impossible de charger l'A320: ${err instanceof Error ? err.message : String(err)}`);
      });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    this.onKeyDownHandler = (e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      this.audio.unlock();
      const k = e.code;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(k)) {
        e.preventDefault();
      }
      this.keys.add(k);
      if (k === 'KeyF') this.cycleFlaps();
      else if (k === 'KeyG') this.toggleGear();
      else if (k === 'KeyC') this.cycleCamera();
      else if (k === 'KeyR') this.resetToRunway();
      else if (k === 'KeyL') this.startFinalApproach();
    };
    this.onKeyUpHandler = (e) => {
      this.keys.delete(e.code);
    };
    this.onPointerUnlockHandler = () => {
      this.audio.unlock();
    };
    window.addEventListener('keydown', this.onKeyDownHandler);
    window.addEventListener('keyup', this.onKeyUpHandler);
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerUnlockHandler);

    this.lastTickMs = performance.now();
    this.loop(this.lastTickMs);
  }

  public setStudio(studio: StudioId): void {
    this.airport.applyTheme(studio);
    this.shadowDirty = true;
  }

  public setMuted(muted: boolean): void {
    this.audio.setMuted(muted);
  }

  public setGraphicsQuality(q: GraphicsQualityId): void {
    this.graphicsQuality = q;
    this.applyQualityAndResolution();
  }

  public setResolutionScale(r: ResolutionScaleId): void {
    this.resolutionScale = r;
    this.applyQualityAndResolution();
  }

  private applyQualityAndResolution(): void {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const q = this.graphicsQuality;
    if (q === 'low') {
      this.renderer.shadowMap.enabled = false;
      this.airport.setShadowQuality(false, 512);
    } else if (q === 'ultra') {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.airport.setShadowQuality(true, 2048);
    } else if (q === 'high') {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.airport.setShadowQuality(true, 1536);
    } else {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.airport.setShadowQuality(true, 1024);
    }
    const targetDpr =
      this.resolutionScale !== 'auto'
        ? parseFloat(this.resolutionScale)
        : q === 'low'
          ? 0.75
          : q === 'medium'
            ? Math.min(dpr, 0.9)
            : q === 'ultra'
              ? Math.min(dpr, 1.5)
              : Math.min(dpr, 1.0);
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : targetDpr);
    this.shadowDirty = true;
  }

  public setTouchPatch(patch: Partial<FlightControls>): void {
    this.audio.unlock();
    if (patch.throttle !== undefined) {
      this.throttleCmd = Math.max(0, Math.min(1, patch.throttle));
    }
    this.touchPatch = { ...this.touchPatch, ...patch };
  }

  public setThrottle(val01: number): void {
    this.audio.unlock();
    this.throttleCmd = Math.max(0, Math.min(1, val01));
    this.physics.controls.throttle = this.throttleCmd;
  }

  public setFlaps(f: FlapSetting): void {
    this.physics.controls.flaps = f;
  }

  public cycleFlaps(): void {
    this.physics.controls.flaps = ((this.physics.controls.flaps + 1) % 4) as FlapSetting;
  }

  public toggleGear(): void {
    if (this.physics.onGround) return; // safety squat switch prevents gear retract on runway!
    this.physics.controls.gearDown = !this.physics.controls.gearDown;
  }

  public toggleBrakes(): void {
    this.physics.controls.brakes = !this.physics.controls.brakes;
  }

  public toggleSpoilers(): void {
    this.physics.controls.spoilers = !this.physics.controls.spoilers;
  }

  public toggleReverse(): void {
    this.physics.controls.reverseThrust = !this.physics.controls.reverseThrust;
  }

  public setCameraMode(mode: AirportCameraMode): void {
    this.cameraMode = mode;
    this.userOrbitedOffset = false;
    if (mode === 'chase') {
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
      this.controls.enabled = true;
      this.positionChaseCamera(true);
    } else if (mode === 'cockpit') {
      this.camera.fov = 62;
      this.camera.updateProjectionMatrix();
      this.controls.enabled = false;
    } else {
      this.camera.fov = 44;
      this.camera.updateProjectionMatrix();
      this.controls.enabled = true;
      this.camera.position.set(220, 48, 520);
    }
  }

  public cycleCamera(): void {
    const order: AirportCameraMode[] = ['chase', 'cockpit', 'tower'];
    const idx = order.indexOf(this.cameraMode);
    this.setCameraMode(order[(idx + 1) % order.length]);
  }

  public resetToRunway(): void {
    this.physics.resetToRunway();
    this.aircraft?.resetParts();
    this.fxPool.clear();
    this.shakeIntensity = 0;
    this.fxEmitTimer = 0;
    this.shadowDirty = true;
    this.throttleCmd = 0;
    this.touchPatch = {};
    this.userOrbitedOffset = false;
    this.lastPrevX = this.physics.x;
    this.lastPrevY = this.physics.y;
    this.lastPrevZ = this.physics.z;
    this.syncAircraftTransform();
    if (this.cameraMode === 'chase') this.positionChaseCamera(true);
    this.onTelemetry(this.physics.getTelemetry());
  }

  public startFinalApproach(): void {
    this.physics.resetToFinalApproach();
    this.aircraft?.resetParts();
    this.fxPool.clear();
    this.shakeIntensity = 0;
    this.fxEmitTimer = 0;
    this.shadowDirty = true;
    this.throttleCmd = this.physics.controls.throttle;
    this.touchPatch = {};
    this.userOrbitedOffset = false;
    this.lastPrevX = this.physics.x;
    this.lastPrevY = this.physics.y;
    this.lastPrevZ = this.physics.z;
    this.syncAircraftTransform();
    if (this.cameraMode === 'chase') this.positionChaseCamera(true);
    this.onTelemetry(this.physics.getTelemetry());
  }

  private handleResize(): void {
    if (this.disposed) return;
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  private applyInputs(dt: number): void {
    const k = this.keys;
    if (k.has('ShiftLeft') || k.has('ShiftRight') || k.has('Equal') || k.has('NumpadAdd')) {
      this.throttleCmd = Math.min(1, this.throttleCmd + 0.55 * dt);
    }
    if (k.has('ControlLeft') || k.has('ControlRight') || k.has('Minus') || k.has('NumpadSubtract')) {
      this.throttleCmd = Math.max(0, this.throttleCmd - 0.55 * dt);
    }

    // Elevator: S / ArrowDown pulls nose UP (+1), W / ArrowUp pushes nose DOWN (-1)
    const keyPitch =
      (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) -
      (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0);
    // Aileron / ground steer: A / ArrowLeft = LEFT (+1), D / ArrowRight = RIGHT (-1)
    const keyRoll =
      (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) -
      (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0);
    // Rudder: Q = LEFT (+1), E = RIGHT (-1)
    const keyYaw = (k.has('KeyQ') ? 1 : 0) - (k.has('KeyE') ? 1 : 0);

    const c = this.physics.controls;
    c.pitch = this.touchPatch.pitch ?? keyPitch;
    c.roll = this.touchPatch.roll ?? keyRoll;
    c.yaw = this.touchPatch.yaw ?? keyYaw;
    c.throttle = this.throttleCmd;
    if (k.has('KeyB')) c.brakes = true;
    else if (this.touchPatch.brakes !== undefined) c.brakes = this.touchPatch.brakes;
    if (k.has('Space')) c.spoilers = true;
    else if (this.touchPatch.spoilers !== undefined) c.spoilers = this.touchPatch.spoilers;
    if (this.touchPatch.reverseThrust !== undefined) c.reverseThrust = this.touchPatch.reverseThrust;
  }

  private syncAircraftTransform(): void {
    if (!this.aircraft) return;
    const p = this.physics;
    const b = p.getBasis();
    this.aircraft.root.position.set(p.x, p.y, p.z);
    this.tmpBasisX.set(b.rx, b.ry, b.rz);
    this.tmpBasisY.set(b.ux, b.uy, b.uz);
    this.tmpBasisZ.set(b.fx, b.fy, b.fz);
    this.tmpMat.makeBasis(this.tmpBasisX, this.tmpBasisY, this.tmpBasisZ);
    this.tmpQuat.setFromRotationMatrix(this.tmpMat);
    this.aircraft.root.quaternion.copy(this.tmpQuat);

    this.aircraft.updateVisuals(
      p.gear,
      p.gearProgress,
      p.noseSteerRad,
      this.simTime,
      this.cameraMode === 'cockpit'
    );
    this.aircraft.syncDetachedParts(p.detachedParts, p.fireIntensity);
    this.aircraft.syncSoftBody(p.softBody);
  }

  private positionChaseCamera(snap: boolean): void {
    const p = this.physics;
    const b = p.getBasis();
    const dx = p.x - this.lastPrevX;
    const dy = p.y - this.lastPrevY;
    const dz = p.z - this.lastPrevZ;
    this.lastPrevX = p.x;
    this.lastPrevY = p.y;
    this.lastPrevZ = p.z;

    if (this.userOrbitedOffset && !snap) {
      // Carry user's free orbit angle seamlessly with the moving aircraft!
      this.camera.position.x += dx;
      this.camera.position.y = Math.max(0.8, this.camera.position.y + dy);
      this.camera.position.z += dz;
      this.controls.target.set(p.x, p.y + 1.5, p.z);
      return;
    }

    const hLen = Math.hypot(b.fx, b.fz) || 1;
    const dirX = b.fx / hLen;
    const dirZ = b.fz / hLen;
    this.tmpVec.set(
      p.x - dirX * 48 + dirZ * 0.1,
      Math.max(2.5, p.y + 14.5 - b.fy * 12),
      p.z - dirZ * 48
    );
    this.tmpLook.set(p.x + dirX * 14, p.y + 1.8, p.z + dirZ * 14);
    if (snap) {
      this.camera.position.copy(this.tmpVec);
      this.controls.target.copy(this.tmpLook);
    } else {
      const a = 1 - Math.exp(-5.0 * 0.016);
      this.camera.position.lerp(this.tmpVec, a);
      this.controls.target.lerp(this.tmpLook, a);
    }
  }

  private updateCamera(): void {
    const p = this.physics;
    const b = p.getBasis();
    if (this.cameraMode === 'chase') {
      this.positionChaseCamera(false);
    } else if (this.cameraMode === 'cockpit' && this.aircraft) {
      const lp = this.aircraft.cockpitLocalPos;
      this.camera.position.set(
        p.x + lp.x * b.rx + lp.y * b.ux + lp.z * b.fx,
        p.y + lp.x * b.ry + lp.y * b.uy + lp.z * b.fy,
        p.z + lp.x * b.rz + lp.y * b.uz + lp.z * b.fz
      );
      this.tmpLook.set(
        this.camera.position.x + b.fx * 120,
        this.camera.position.y + b.fy * 120 - 4.2,
        this.camera.position.z + b.fz * 120
      );
      this.camera.up.set(b.ux, b.uy, b.uz);
      this.camera.lookAt(this.tmpLook);
    } else {
      // Tower camera tracks aircraft dramatically from the ATC cab!
      this.controls.target.set(p.x, p.y + 1.5, p.z);
    }
    if (this.cameraMode !== 'cockpit') {
      this.camera.up.set(0, 1, 0);
      this.controls.update();
    }
  }

  private loop = (now: number): void => {
    if (this.disposed) return;
    this.frameId = window.requestAnimationFrame(this.loop);
    if (document.hidden) {
      this.lastTickMs = now;
      return;
    }
    const dt = Math.min(0.033, Math.max(0.001, (now - this.lastTickMs) / 1000));
    this.lastTickMs = now;
    this.simTime += dt;

    this.applyInputs(dt);
    this.physics.step(dt);

    const events = this.physics.consumeCrashEvents();
    let playedExplosion = false;
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      this.fxPool.spawnEvent(ev);
      if (ev.kind === 'explosion') {
        this.shakeIntensity = Math.min(2.4, Math.max(this.shakeIntensity, ev.intensity * 1.45));
        if (!playedExplosion) {
          playedExplosion = true;
          this.audio.playExplosion(ev.intensity);
        }
      } else if (ev.kind === 'debris' && ev.intensity > 0.85) {
        this.shakeIntensity = Math.min(1.6, Math.max(this.shakeIntensity, ev.intensity * 0.68));
      }
    }

    if (this.physics.touchdownEvent && !playedExplosion) {
      this.audio.playTouchdown(this.physics.lastTouchdownIntensity);
      this.shakeIntensity = Math.max(this.shakeIntensity, Math.min(0.65, this.physics.lastTouchdownIntensity * 0.35));
    }

    if (this.physics.engineFire) {
      let gi = 0;
      const g0 = this.glowSources[gi++];
      g0.x = this.physics.x;
      g0.z = this.physics.z;
      g0.intensity = Math.max(0.85, this.physics.fireIntensity * 1.15);
      this.fxEmitTimer += dt;
      const shouldEmit = this.fxEmitTimer >= 0.072;
      if (shouldEmit) {
        this.fxEmitTimer = 0;
        this.fxPool.emitPlume(
          this.physics.x,
          Math.max(1.2, this.physics.y + 0.8),
          this.physics.z,
          Math.max(0.95, this.physics.fireIntensity * 1.2)
        );
      }
      for (let i = 0; i < this.physics.detachedParts.length; i++) {
        const dp = this.physics.detachedParts[i];
        if (!dp.active) continue;
        const isFuel = dp.id === 'wingL' || dp.id === 'wingR';
        const isEng = dp.id === 'engineL' || dp.id === 'engineR';
        if (!isFuel && !isEng) continue;
        const inten = isFuel ? 0.96 : 0.78;
        if (gi < this.glowSources.length) {
          const slot = this.glowSources[gi++];
          slot.x = dp.x;
          slot.z = dp.z;
          slot.intensity = inten * 0.85;
        }
        if (shouldEmit) {
          this.fxPool.emitPlume(dp.x, Math.max(0.75, dp.y + 0.35), dp.z, inten, 1.0);
        }
      }
      this.glowView.length = gi;
      for (let i = 0; i < gi; i++) this.glowView[i] = this.glowSources[i];
      this.fxPool.syncFireGlows(this.glowView, this.simTime);
    } else {
      this.glowView.length = 0;
      this.fxPool.syncFireGlows(this.glowView, this.simTime);
    }

    this.fxPool.update(dt, this.camera, this.renderer);
    this.audio.update(this.physics.n1, this.physics.airspeedMs, this.physics.stallWarning, dt);

    this.syncAircraftTransform();
    this.airport.update(this.simTime, this.physics.x, this.physics.y, this.physics.z);
    this.updateCamera();

    // Update 2048x2048 shadow map every frame while moving/crashing (zero lag/flicker!), skip when parked/settled
    if (this.renderer.shadowMap.enabled) {
      let movingDebris = false;
      for (let i = 0; i < this.physics.detachedParts.length; i++) {
        const dp = this.physics.detachedParts[i];
        if (dp.active && !dp.settled) {
          movingDebris = true;
          break;
        }
      }
      const moving =
        this.physics.airspeedMs > 0.08 ||
        Math.abs(this.physics.pitchRate) + Math.abs(this.physics.rollRate) + Math.abs(this.physics.yawRate) > 0.005 ||
        movingDebris ||
        (this.physics.crashed && this.physics.crashAge < 3.5);
      if (this.shadowDirty || moving) {
        this.renderer.shadowMap.needsUpdate = true;
        this.shadowDirty = false;
      }
    }

    // Non-drifting camera shake around render() so OrbitControls target never shifts permanently
    if (this.shakeIntensity > 0.01) {
      const cx = this.camera.position.x;
      const cy = this.camera.position.y;
      const cz = this.camera.position.z;
      const s = this.shakeIntensity;
      this.camera.position.set(
        cx + (Math.random() - 0.5) * s * 1.8,
        cy + (Math.random() - 0.5) * s * 1.4,
        cz + (Math.random() - 0.5) * s * 1.8
      );
      this.renderer.render(this.scene, this.camera);
      this.camera.position.set(cx, cy, cz);
      this.shakeIntensity *= Math.exp(-3.4 * dt);
    } else {
      this.shakeIntensity = 0;
      this.renderer.render(this.scene, this.camera);
    }

    if (now - this.lastEmitMs > 66) {
      this.lastEmitMs = now;
      this.onTelemetry(this.physics.getTelemetry());
    }
  };

  public dispose(): void {
    this.disposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.removeEventListener('keydown', this.onKeyDownHandler);
    window.removeEventListener('keyup', this.onKeyUpHandler);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerUnlockHandler);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.audio.dispose();
    this.fxPool.dispose();
    this.aircraft?.dispose();
    this.airport.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

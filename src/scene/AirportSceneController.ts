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
        void this.ctx.resume();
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
      void this.ctx?.close();
    } catch {
      // Ignore cleanup errors
    }
    this.ctx = null;
  }
}

interface FxParticle {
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
  isDebris: boolean;
  color: THREE.Color;
}

/** Ultra-lightweight 3-draw-call InstancedMesh pool for A320 fireballs, smoke plumes, sparks & debris. */
class CrashFxPool {
  private readonly fireInst: THREE.InstancedMesh;
  private readonly smokeInst: THREE.InstancedMesh;
  private readonly sparkInst: THREE.InstancedMesh;
  private readonly scorchInst: THREE.InstancedMesh;
  private readonly fireList: FxParticle[] = [];
  private readonly smokeList: FxParticle[] = [];
  private readonly sparkList: FxParticle[] = [];
  private readonly fireMax = 64;
  private readonly smokeMax = 96;
  private readonly sparkMax = 144;
  private readonly scorchMax = 220;
  private scorchCount = 0;
  private scorchCursor = 0;
  private readonly dummy = new THREE.Object3D();
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(scene: THREE.Scene) {
    const icoGeo = new THREE.IcosahedronGeometry(1, 0);
    const boxGeo = new THREE.BoxGeometry(0.45, 0.14, 1.0);
    const scorchGeo = new THREE.PlaneGeometry(3.6, 5.2);
    scorchGeo.rotateX(-Math.PI / 2);
    const fireMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const smokeMat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      opacity: 0.56,
      depthWrite: false,
    });
    const sparkMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
    const scorchMat = new THREE.MeshBasicMaterial({
      color: '#121316',
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    });

    this.fireInst = new THREE.InstancedMesh(icoGeo, fireMat, this.fireMax);
    this.smokeInst = new THREE.InstancedMesh(icoGeo, smokeMat, this.smokeMax);
    this.sparkInst = new THREE.InstancedMesh(boxGeo, sparkMat, this.sparkMax);
    this.scorchInst = new THREE.InstancedMesh(scorchGeo, scorchMat, this.scorchMax);
    for (const inst of [this.fireInst, this.smokeInst, this.sparkInst, this.scorchInst]) {
      inst.count = 0;
      inst.frustumCulled = false;
      scene.add(inst);
    }
    this.disposables.push(icoGeo, boxGeo, scorchGeo, fireMat, smokeMat, sparkMat, scorchMat);
  }

  public spawnEvent(ev: CrashBurstEvent): void {
    if (ev.kind === 'scrape') {
      const k = Math.max(0.6, Math.min(1.6, ev.intensity));
      this.dummy.position.set(ev.x, 0.05, ev.z);
      this.dummy.rotation.set(0, Math.random() * Math.PI, 0);
      this.dummy.scale.set(0.85 * k, 1, 1.05 * k);
      this.dummy.updateMatrix();
      const idx = this.scorchCursor;
      this.scorchCursor = (this.scorchCursor + 1) % this.scorchMax;
      if (this.scorchCount < this.scorchMax) this.scorchCount++;
      this.scorchInst.setMatrixAt(idx, this.dummy.matrix);
      this.scorchInst.count = this.scorchCount;
      this.scorchInst.instanceMatrix.needsUpdate = true;
      return;
    }
    if (ev.kind === 'explosion') {
      const k = Math.max(0.6, Math.min(1.8, ev.intensity));
      for (let i = 0; i < 16; i++) {
        this.push(this.fireList, this.fireMax, {
          x: ev.x + (Math.random() - 0.5) * 4.5,
          y: Math.max(0.8, ev.y + Math.random() * 2.5),
          z: ev.z + (Math.random() - 0.5) * 4.5,
          vx: (Math.random() - 0.5) * 16 * k + ev.nx * 5,
          vy: (3 + Math.random() * 14) * k,
          vz: (Math.random() - 0.5) * 16 * k + ev.nz * 5,
          life: 0,
          maxLife: 0.48 + Math.random() * 0.45,
          size: (2.2 + Math.random() * 3.6) * k,
          rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0, isDebris: false,
          color: new THREE.Color(i % 3 === 0 ? '#fff09c' : i % 2 === 0 ? '#ff7a14' : '#e02a14'),
        });
      }
      for (let i = 0; i < 18; i++) {
        this.push(this.smokeList, this.smokeMax, {
          x: ev.x + (Math.random() - 0.5) * 6,
          y: Math.max(1.0, ev.y + Math.random() * 3.5),
          z: ev.z + (Math.random() - 0.5) * 6,
          vx: (Math.random() - 0.5) * 9,
          vy: (5 + Math.random() * 9) * k,
          vz: (Math.random() - 0.5) * 9,
          life: 0,
          maxLife: 2.2 + Math.random() * 1.8,
          size: (2.6 + Math.random() * 3.8) * k,
          rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0, isDebris: false,
          color: new THREE.Color(i % 2 === 0 ? '#1f2329' : '#3a3f48'),
        });
      }
      for (let i = 0; i < 24; i++) {
        this.push(this.sparkList, this.sparkMax, {
          x: ev.x + (Math.random() - 0.5) * 2.5,
          y: Math.max(0.5, ev.y + 0.5),
          z: ev.z + (Math.random() - 0.5) * 2.5,
          vx: (Math.random() - 0.5) * 32 * k + ev.nx * 10,
          vy: (6 + Math.random() * 20) * k,
          vz: (Math.random() - 0.5) * 32 * k + ev.nz * 10,
          life: 0,
          maxLife: 0.7 + Math.random() * 0.9,
          size: i % 3 === 0 ? 1.4 : 0.7,
          rx: Math.random() * 6, ry: Math.random() * 6, rz: Math.random() * 6,
          wrx: (Math.random() - 0.5) * 14, wry: (Math.random() - 0.5) * 14,
          isDebris: i % 3 === 0,
          color: new THREE.Color(i % 3 === 0 ? '#94a3b8' : i % 2 === 0 ? '#ffef8a' : '#ff9119'),
        });
      }
    } else if (ev.kind === 'debris') {
      const k = Math.max(0.5, Math.min(1.5, ev.intensity));
      for (let i = 0; i < 14; i++) {
        this.push(this.sparkList, this.sparkMax, {
          x: ev.x + (Math.random() - 0.5) * 2.2,
          y: Math.max(0.5, ev.y),
          z: ev.z + (Math.random() - 0.5) * 2.2,
          vx: (Math.random() - 0.5) * 24 * k + ev.nx * 6,
          vy: (4 + Math.random() * 14) * k,
          vz: (Math.random() - 0.5) * 24 * k + ev.nz * 6,
          life: 0,
          maxLife: 1.4 + Math.random() * 1.1,
          size: 1.1 + Math.random() * 1.2,
          rx: Math.random() * 6, ry: Math.random() * 6, rz: Math.random() * 6,
          wrx: (Math.random() - 0.5) * 12, wry: (Math.random() - 0.5) * 12,
          isDebris: true,
          color: new THREE.Color(i % 2 === 0 ? '#cbd5e1' : '#475569'),
        });
      }
    } else {
      const count = Math.round(6 + ev.intensity * 6);
      for (let i = 0; i < count; i++) {
        this.push(this.sparkList, this.sparkMax, {
          x: ev.x + (Math.random() - 0.5) * 1.1,
          y: Math.max(0.15, ev.y),
          z: ev.z + (Math.random() - 0.5) * 1.1,
          vx: (Math.random() - 0.5) * 18 + ev.nx * 7,
          vy: 2.5 + Math.random() * 9 + ev.ny * 4,
          vz: (Math.random() - 0.5) * 18 + ev.nz * 7,
          life: 0,
          maxLife: 0.35 + Math.random() * 0.4,
          size: 0.55 + Math.random() * 0.65,
          rx: Math.random() * 6, ry: Math.random() * 6, rz: Math.random() * 6,
          wrx: (Math.random() - 0.5) * 12, wry: (Math.random() - 0.5) * 12,
          isDebris: false,
          color: new THREE.Color(i % 2 === 0 ? '#fff29c' : '#ff9f1c'),
        });
      }
    }
  }

  public emitPlume(x: number, y: number, z: number, intensity: number): void {
    this.push(this.fireList, this.fireMax, {
      x: x + (Math.random() - 0.5) * 2.2,
      y: y + (Math.random() - 0.5) * 0.6,
      z: z + (Math.random() - 0.5) * 2.2,
      vx: (Math.random() - 0.5) * 3.5,
      vy: 3.5 + Math.random() * 5.0,
      vz: (Math.random() - 0.5) * 3.5,
      life: 0,
      maxLife: 0.38 + Math.random() * 0.28,
      size: (1.5 + Math.random() * 1.8) * Math.max(0.6, intensity),
      rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0, isDebris: false,
      color: new THREE.Color(Math.random() > 0.4 ? '#ff7518' : '#ffd166'),
    });
    this.push(this.smokeList, this.smokeMax, {
      x: x + (Math.random() - 0.5) * 2.8,
      y: y + 1.4,
      z: z + (Math.random() - 0.5) * 2.8,
      vx: (Math.random() - 0.5) * 4.0 + 1.2,
      vy: 5.5 + Math.random() * 4.5,
      vz: (Math.random() - 0.5) * 4.0,
      life: 0,
      maxLife: 2.4 + Math.random() * 1.6,
      size: 2.2 + Math.random() * 2.2,
      rx: 0, ry: 0, rz: 0, wrx: 0, wry: 0, isDebris: false,
      color: new THREE.Color(Math.random() > 0.5 ? '#1f242b' : '#3a4048'),
    });
  }

  private push(list: FxParticle[], max: number, p: FxParticle): void {
    if (list.length >= max) list.shift();
    list.push(p);
  }

  public update(dt: number): void {
    this.stepGroup(this.fireList, this.fireInst, dt, -2.5, 1.6, true);
    this.stepGroup(this.smokeList, this.smokeInst, dt, -1.8, 3.0, true);
    this.stepGroup(this.sparkList, this.sparkInst, dt, 16.0, 0.2, false);
  }

  private stepGroup(
    list: FxParticle[],
    inst: THREE.InstancedMesh,
    dt: number,
    gravity: number,
    expandMul: number,
    fadeShrink: boolean
  ): void {
    let w = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      p.life += dt;
      if (p.life >= p.maxLife) continue;
      p.vy -= gravity * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
      if (!fadeShrink && p.y < 0.12) {
        p.y = 0.12;
        p.vy = -p.vy * (p.isDebris ? 0.35 : 0.42);
        p.vx *= 0.7;
        p.vz *= 0.7;
      }
      p.rx += p.wrx * dt;
      p.ry += p.wry * dt;

      const t = p.life / p.maxLife;
      const sc = fadeShrink
        ? p.size * (0.45 + t * expandMul) * (1 - t * t)
        : p.size * (1 - t * 0.65);

      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.rx, p.ry, p.rz);
      this.dummy.scale.setScalar(Math.max(0.01, sc));
      this.dummy.updateMatrix();
      inst.setMatrixAt(w, this.dummy.matrix);
      inst.setColorAt(w, p.color);
      list[w] = p;
      w++;
    }
    list.length = w;
    inst.count = w;
    if (w > 0) {
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    }
  }

  public clear(): void {
    this.fireList.length = 0;
    this.smokeList.length = 0;
    this.sparkList.length = 0;
    this.fireInst.count = 0;
    this.smokeInst.count = 0;
    this.sparkInst.count = 0;
    this.scorchInst.count = 0;
    this.scorchCount = 0;
    this.scorchCursor = 0;
  }

  public dispose(): void {
    for (const inst of [this.fireInst, this.smokeInst, this.sparkInst, this.scorchInst]) {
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
  private shakeIntensity = 0;
  private fxEmitTimer = 0;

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
      this.fxEmitTimer += dt;
      if (this.fxEmitTimer >= 0.085) {
        this.fxEmitTimer = 0;
        this.fxPool.emitPlume(this.physics.x, Math.max(1.2, this.physics.y + 0.8), this.physics.z, this.physics.fireIntensity);
        for (const dp of this.physics.detachedParts) {
          if (
            dp.active &&
            (dp.id === 'engineL' || dp.id === 'engineR' || dp.id === 'wingL' || dp.id === 'wingR')
          ) {
            this.fxPool.emitPlume(
              dp.x,
              Math.max(0.8, dp.y + 0.4),
              dp.z,
              dp.id === 'wingL' || dp.id === 'wingR' ? 0.88 : 0.72
            );
          }
        }
      }
    }

    this.fxPool.update(dt);
    this.audio.update(this.physics.n1, this.physics.airspeedMs, this.physics.stallWarning, dt);

    this.syncAircraftTransform();
    this.airport.update(this.simTime, this.physics.x, this.physics.y, this.physics.z);
    this.updateCamera();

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

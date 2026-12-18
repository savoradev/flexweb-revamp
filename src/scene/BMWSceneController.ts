import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BMW_DIMS,
  CameraPresetId,
  CarModelId,
  GRID_MAP_SPEC,
  ImpactType,
  ShowroomState,
  getCaliperFinish,
  getCameraPreset,
  getCarModel,
  getPaintFinish,
  getStudioTheme,
} from './carConfig';
import { dampValue } from './carMath';
import { createProceduralTextures } from './textures';
import { createCarMaterials } from './materials';
import { buildAutomotiveStudio, createAutomotiveStudioEnvironment } from './buildStudio';
import {
  BreakGroupEvent,
  CrashTelemetry,
  DrivingControls,
  OBSTACLE_SPEC,
  SoftBodyCarPhysics,
} from './softBodyPhysics';
import { CrashAudioEngine } from './crashAudio';
import { JBeamGpuSkinningState } from './jbeamGpuSkinning';
import {
  CarMeshDeformer,
  CrashEffectsSystem,
  DeformationStats,
  JBeamDebugVisualizer,
  PerfStats,
  RigidAnchorSystem,
} from './meshDeformer';
import { AdaptedCarRig, loadAdaptedGltfBMW } from './loadGltfCar';

const _targetCamPos = new THREE.Vector3();
const _targetLookAt = new THREE.Vector3();
const _wheelBasisX = new THREE.Vector3();
const _wheelBasisY = new THREE.Vector3();
const _wheelBasisZ = new THREE.Vector3();
const _wheelRotMat = new THREE.Matrix4();
const _wheelBaseQuat = new THREE.Quaternion();
const _wheelLocalQuat = new THREE.Quaternion();
const _wheelLocalEuler = new THREE.Euler(0, 0, 0, 'YXZ');

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

declare global {
  interface Window {
    __bmwCrashTest?: {
      launchCrash: (
        speedKmh: number,
        startDistFromWallM?: number,
        impactType?: ImpactType
      ) => void;
      startFreeDrive: () => void;
      setDrivingControls: (ctrl: Partial<DrivingControls>) => void;
      resetCrash: () => void;
      stepSim: (steps: number, dt?: number) => CrashTelemetry;
      getTelemetry: () => CrashTelemetry;
      setCamera: (preset: CameraPresetId) => void;
      setShowJBeam: (visible: boolean) => void;
      setSlowMo: (scale: number) => void;
      setImpactType: (type: ImpactType) => void;
      setCarModel: (id: CarModelId) => void;
      isGltfReady: () => boolean;
      isOpponentReady: () => boolean;
      preloadOpponent: () => Promise<void>;
      getOpponentTelemetry: () => CrashTelemetry;
      getActiveCarModel: () => CarModelId;
      getDeformationStats: () => DeformationStats;
      getPerfStats: () => PerfStats;
    };
  }
}

interface MountedCarEntry {
  rig: AdaptedCarRig;
  deformer: CarMeshDeformer;
  rigidAnchors: RigidAnchorSystem;
}

export class BMWSceneController {
  private container: HTMLElement;
  private isSoftwareGl: boolean;
  private maxAniso: number;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private envRenderTarget: THREE.WebGLRenderTarget;

  private textures: ReturnType<typeof createProceduralTextures>;
  private materials: ReturnType<typeof createCarMaterials>;
  private opponentMaterials: ReturnType<typeof createCarMaterials>;
  private studio: ReturnType<typeof buildAutomotiveStudio>;

  private gltfEntries = new Map<CarModelId, MountedCarEntry>();
  private gltfLoadingPromises = new Map<CarModelId, Promise<void>>();
  private activeModelId: CarModelId;
  private desiredModelId: CarModelId;
  private activeEntry: MountedCarEntry | null = null;

  private opponentEntries = new Map<CarModelId, MountedCarEntry>();
  private opponentLoadingPromises = new Map<CarModelId, Promise<MountedCarEntry | null>>();
  private opponentEntry: MountedCarEntry | null = null;
  private opponentModelId: CarModelId | null = null;
  private opponentAutoHazards = false;
  private pendingLaunch: {
    speedKmh: number;
    startDistFromWallM?: number;
    impactType?: ImpactType;
  } | null = null;

  private physics: SoftBodyCarPhysics;
  private gpuSkin: JBeamGpuSkinningState;
  private opponentPhysics: SoftBodyCarPhysics;
  private opponentGpuSkin: JBeamGpuSkinningState;
  private jbeamVisualizer: JBeamDebugVisualizer;
  private crashEffects: CrashEffectsSystem;
  private crashAudio: CrashAudioEngine;
  private lastShakeOffset = new THREE.Vector3();

  private state: ShowroomState;
  private impactType: ImpactType = 'full';
  private currentDoorAngle = 0;
  private currentSteerRad = 0;
  private cameraAnimating = false;
  private userOrbitedDuringCrash = false;
  private targetFov = 32;
  private slowMoScale = 1;
  private autoSlowMo = false;
  private autoSlowMoTriggered = false;
  private autoSlowMoElapsed = 0;
  private chaseDirX = 0;
  private chaseDirZ = 1;
  private prevFollowX = 0;
  private prevFollowY = 0.65;
  private prevFollowZ = 0;
  private hasPrevFollow = false;
  private showJBeam = false;
  private hazardClock = 0;
  private autoHazardsTriggered = false;
  private onTelemetry?: (telemetry: CrashTelemetry) => void;
  private onModelLoading?: (loading: boolean) => void;
  private lastTelemetryEmitMs = 0;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private lastTickMs = 0;
  private disposed = false;

  private resizeObserver: ResizeObserver;
  private onContextLostHandler: (e: Event) => void;
  private onContextRestoredHandler: () => void;

  constructor(
    container: HTMLElement,
    initialState: ShowroomState,
    onError?: (msg: string) => void,
    onTelemetry?: (telemetry: CrashTelemetry) => void,
    onModelLoading?: (loading: boolean) => void
  ) {
    this.container = container;
    this.state = { ...initialState };
    this.activeModelId = initialState.carModel;
    this.desiredModelId = initialState.carModel;
    this.onTelemetry = onTelemetry;
    this.onModelLoading = onModelLoading;
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.5));
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'bmw-canvas');
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();

    // Custom dark-wall automotive softbox studio reflections (rich emerald paint from every angle!)
    this.envRenderTarget = createAutomotiveStudioEnvironment(this.renderer);
    this.scene.environment = this.envRenderTarget.texture;

    const startPreset = getCameraPreset(initialState.camera);
    const aspect = width / height;
    this.targetFov = startPreset.fov;
    this.camera = new THREE.PerspectiveCamera(
      this.computeResponsiveFov(startPreset.fov, aspect),
      aspect,
      0.1,
      650
    );
    this.camera.position.set(...startPreset.position);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(...startPreset.target);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.065;
    this.controls.minDistance = 1.55;
    this.controls.maxDistance = 165;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.minPolarAngle = 0.08;
    this.controls.enablePan = true;
    this.controls.update();

    this.controls.addEventListener('start', () => {
      this.cameraAnimating = false;
      if (this.physics.phase !== 'idle') {
        this.userOrbitedDuringCrash = true;
      }
    });
    this.controls.addEventListener('change', () => {
      this.requestRender();
    });

    // Build textures, PBR materials (primary + 2nd BMW opponent), 100m Grid Map & Euro NCAP/IIHS Barriers
    this.maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.textures = createProceduralTextures(this.maxAniso);
    this.materials = createCarMaterials(this.textures);
    this.opponentMaterials = createCarMaterials(this.textures);
    this.studio = buildAutomotiveStudio(this.scene, this.textures, this.isSoftwareGl, this.maxAniso);

    // Build BeamNG-style JBeam Soft-Body Physics (primary BMW + 2nd BMW for Car-to-Car crashes!)
    this.physics = new SoftBodyCarPhysics();
    this.gpuSkin = new JBeamGpuSkinningState(
      this.physics.nodes.length,
      this.physics.getNodeRestPositions()
    );
    this.opponentPhysics = new SoftBodyCarPhysics();
    this.opponentGpuSkin = new JBeamGpuSkinningState(
      this.opponentPhysics.nodes.length,
      this.opponentPhysics.getNodeRestPositions()
    );

    this.jbeamVisualizer = new JBeamDebugVisualizer(this.physics);
    this.scene.add(this.jbeamVisualizer.group);

    this.crashEffects = new CrashEffectsSystem(this.textures.steamPuff);
    this.crashEffects.setPaintTint(getPaintFinish(initialState.paint).hex);
    this.scene.add(this.crashEffects.group);
    this.crashAudio = new CrashAudioEngine();

    // Apply initial showroom configuration
    this.currentSteerRad = THREE.MathUtils.degToRad(initialState.steerDeg);
    this.currentDoorAngle = initialState.doorsOpen ? BMW_DIMS.maxDoorAngleRad : 0;

    this.materials.applyPaint(getPaintFinish(initialState.paint));
    this.materials.applyCaliper(getCaliperFinish(initialState.caliper));
    this.materials.applyLightMode(initialState.lightMode);
    this.syncOpponentAppearance();
    this.studio.applyTheme(getStudioTheme(initialState.studio), this.scene, this.renderer);
    this.studio.setImpactType(this.impactType);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.onContextLostHandler = (e: Event) => {
      e.preventDefault();
      onError?.('WebGL rendering context paused. Restoring automatically.');
    };
    this.onContextRestoredHandler = () => {
      this.requestRender();
    };
    this.renderer.domElement.addEventListener('webglcontextlost', this.onContextLostHandler);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onContextRestoredHandler);

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(container);

    // Expose deterministic crash test handle for verification & debugging
    window.__bmwCrashTest = {
      launchCrash: (speedKmh, startDistFromWallM, impactType) =>
        this.launchCrash(speedKmh, startDistFromWallM, impactType),
      startFreeDrive: () => this.startFreeDrive(),
      setDrivingControls: (ctrl) => this.setDrivingControls(ctrl),
      resetCrash: () => this.resetCrash(),
      stepSim: (steps, dt = 1 / 60) => this.stepCrashSynchronously(steps, dt),
      getTelemetry: () => this.physics.getTelemetry(),
      setCamera: (preset) => this.snapCameraPreset(preset),
      setShowJBeam: (visible) => this.setShowJBeam(visible),
      setSlowMo: (scale) => this.setSlowMo(scale),
      setImpactType: (type) => this.setImpactType(type),
      setCarModel: (id) => this.setCarModel(id),
      isGltfReady: () =>
        this.activeEntry !== null &&
        this.activeModelId === this.desiredModelId &&
        this.gltfEntries.has(this.desiredModelId),
      isOpponentReady: () =>
        this.opponentEntries.has(this.getDesiredOpponentModelId()),
      preloadOpponent: () =>
        this.ensureOpponentLoaded(this.getDesiredOpponentModelId()).then(() => undefined),
      getOpponentTelemetry: () => this.opponentPhysics.getTelemetry(),
      getActiveCarModel: () => this.activeModelId,
      getDeformationStats: () =>
        this.activeEntry
          ? this.activeEntry.deformer.getDeformationStats(this.physics)
          : {
              totalMeshes: 0,
              totalVertices: 0,
              engineMeshes: 0,
              engineVertices: 0,
              engineAvgDispCm: 0,
              engineMaxDispCm: 0,
              engineZCompressionCm: 0,
            },
      getPerfStats: () =>
        this.activeEntry
          ? this.activeEntry.deformer.getPerfStats()
          : {
              skinnedMeshes: 0,
              skinnedVertices: 0,
              lastUpdateMs: 0,
              avgUpdateMs: 0,
              peakUpdateMs: 0,
              updateCalls: 0,
            },
    };

    // Kick off async streaming of the selected 3D HD GLTF/GLB car model immediately
    void this.ensureGltfLoaded(this.desiredModelId);

    this.emitTelemetry(true);
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  private isCarToCarMode(type: ImpactType = this.impactType): boolean {
    return type === 'c2c-headon' || type === 'c2c-tbone';
  }

  private getDesiredOpponentModelId(): CarModelId {
    return this.desiredModelId === 'bmw-m4-gltf' ? 'bmw-m4-f82' : 'bmw-m4-gltf';
  }

  private syncOpponentAppearance(): void {
    const oppPaintId =
      this.state.paint === 'toronto-red' || this.state.paint === 'fire-orange'
        ? 'frozen-blue'
        : 'toronto-red';
    const oppCaliperId = oppPaintId === 'toronto-red' ? 'm-blue' : 'm-gold';
    this.opponentMaterials.applyPaint(getPaintFinish(oppPaintId));
    this.opponentMaterials.applyCaliper(getCaliperFinish(oppCaliperId));
    this.opponentMaterials.applyLightMode(this.state.lightMode);
  }

  private async ensureGltfLoaded(id: CarModelId): Promise<void> {
    if (this.gltfEntries.has(id)) return;
    const existing = this.gltfLoadingPromises.get(id);
    if (existing) return existing;

    const spec = getCarModel(id);
    if (!spec.modelUrl) return;
    const variant = spec.variant;

    this.onModelLoading?.(true);
    const loadPromise = (async () => {
      try {
        const rig = await loadAdaptedGltfBMW(
          spec.modelUrl,
          this.materials,
          this.maxAniso,
          variant
        );
        if (this.disposed) {
          rig.dispose();
          return;
        }

        for (const w of rig.wheels) {
          w.pivot.rotation.order = 'YXZ';
        }
        rig.root.visible = false;
        this.scene.add(rig.root);

        const deformer = new CarMeshDeformer(
          rig.root,
          [],
          this.physics,
          rig.deformableMeshes,
          rig.bodyAssembly,
          this.gpuSkin,
          this.materials.paint,
          rig.carScale
        );
        const rigidAnchors = new RigidAnchorSystem(rig.rigidAnchors);
        const entry: MountedCarEntry = { rig, deformer, rigidAnchors };
        this.gltfEntries.set(id, entry);

        if (this.desiredModelId === id) {
          this.activateCarEntry(id, entry);
          if (this.pendingLaunch) {
            const p = this.pendingLaunch;
            this.pendingLaunch = null;
            this.launchCrash(p.speedKmh, p.startDistFromWallM, p.impactType);
          }
          // Preload the contrasting 2nd HD BMW in background so Car-to-Car switches are instant!
          if (!this.isSoftwareGl) {
            void this.ensureOpponentLoaded(this.getDesiredOpponentModelId());
          }
        }
      } catch (err) {
        console.error(`Failed to load GLTF car ${id}:`, err);
      } finally {
        this.gltfLoadingPromises.delete(id);
        if (!this.disposed) {
          this.onModelLoading?.(this.gltfLoadingPromises.has(this.desiredModelId));
          this.requestRender();
        }
      }
    })();

    this.gltfLoadingPromises.set(id, loadPromise);
    return loadPromise;
  }

  private async ensureOpponentLoaded(id: CarModelId): Promise<MountedCarEntry | null> {
    const cached = this.opponentEntries.get(id);
    if (cached) return cached;
    const existing = this.opponentLoadingPromises.get(id);
    if (existing) return existing;

    const spec = getCarModel(id);
    if (!spec.modelUrl) return null;

    const loadPromise = (async (): Promise<MountedCarEntry | null> => {
      try {
        const rig = await loadAdaptedGltfBMW(
          spec.modelUrl,
          this.opponentMaterials,
          this.maxAniso,
          spec.variant
        );
        if (this.disposed) {
          rig.dispose();
          return null;
        }
        for (const w of rig.wheels) {
          w.pivot.rotation.order = 'YXZ';
        }
        rig.root.visible = false;
        this.scene.add(rig.root);

        const deformer = new CarMeshDeformer(
          rig.root,
          [],
          this.opponentPhysics,
          rig.deformableMeshes,
          rig.bodyAssembly,
          this.opponentGpuSkin,
          this.opponentMaterials.paint,
          rig.carScale
        );
        const rigidAnchors = new RigidAnchorSystem(rig.rigidAnchors);
        const entry: MountedCarEntry = { rig, deformer, rigidAnchors };
        this.opponentEntries.set(id, entry);
        this.syncOpponentAppearance();
        if (!this.isSoftwareGl) {
          this.renderer.compile(this.scene, this.camera);
        }
        return entry;
      } catch (err) {
        console.error(`Failed to load opponent GLTF car ${id}:`, err);
        return null;
      } finally {
        this.opponentLoadingPromises.delete(id);
        if (!this.disposed) {
          this.requestRender();
        }
      }
    })();

    this.opponentLoadingPromises.set(id, loadPromise);
    return loadPromise;
  }

  private hideOpponentCar(): void {
    if (this.opponentEntry) {
      this.opponentEntry.rig.root.visible = false;
      this.opponentEntry.deformer.reset();
      this.opponentEntry.rigidAnchors.reset();
      this.opponentEntry.rig.airbags.setDeploy(0, 0);
      this.opponentEntry.rig.hazardLights.setState(false);
    }
    this.opponentPhysics.reset();
    this.opponentGpuSkin.setActive(false);
    this.opponentAutoHazards = false;
    this.opponentMaterials.applyCrashDamage(0, 0, 0, 0);
    this.opponentMaterials.setDrivingLights(false, false);
    this.studio.updateSecondCarShadow(false, 0, 0, 1, 0, 0);
  }

  private activateCarEntry(id: CarModelId, entry: MountedCarEntry): void {
    // Reset active crash state cleanly when swapping car meshes
    const wasRunning = this.physics.phase !== 'idle';
    if (wasRunning) {
      this.physics.reset();
      this.hideOpponentCar();
      this.crashEffects.reset();
      this.materials.applyCrashDamage(0, 0, 0, 0);
      this.materials.setDrivingLights(false, false);
      this.crashAudio.updateEngineSound(820, 0, false);
      this.studio.updateCarShadow(0, 0, 1, 0, 0);
    }
    this.gpuSkin.setActive(false);
    this.gpuSkin.setCarScale(
      entry.rig.carScale.sx,
      entry.rig.carScale.sy,
      entry.rig.carScale.sz
    );

    if (this.activeEntry) {
      this.activeEntry.deformer.reset();
      this.activeEntry.rigidAnchors.reset();
      this.activeEntry.rig.airbags.setDeploy(0, 0);
      this.activeEntry.rig.hazardLights.setState(false);
      this.activeEntry.rig.root.visible = false;
    }

    this.activeEntry = entry;
    this.activeModelId = id;
    entry.rig.root.visible = true;

    entry.deformer.reset();
    entry.rigidAnchors.reset();
    entry.rigidAnchors.update(this.physics, 0.001);
    entry.rig.airbags.setDeploy(0, 0);
    entry.rig.hazardLights.setState(this.state.hazardsOn);
    this.resetWheelPosesFor(entry);
    this.applyDoorPose(this.currentDoorAngle);
    this.applySteerPose(this.currentSteerRad);

    // Re-apply active paint/caliper/lights so newly mounted GLTF reflects current showroom palette
    this.materials.applyPaint(getPaintFinish(this.state.paint));
    this.materials.applyCaliper(getCaliperFinish(this.state.caliper));
    this.materials.applyLightMode(this.state.lightMode);

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
    if (wasRunning) {
      this.emitTelemetry(true);
    }
    this.requestRender();
  }

  public setCarModel(id: CarModelId): void {
    this.desiredModelId = id;
    this.state.carModel = id;

    const cached = this.gltfEntries.get(id);
    if (cached) {
      this.onModelLoading?.(false);
      this.activateCarEntry(id, cached);
    } else {
      void this.ensureGltfLoaded(id);
    }
  }

  public setImpactType(type: ImpactType): void {
    this.impactType = type;
    this.physics.setImpactType(type);
    this.studio.setImpactType(type);
    if (this.isCarToCarMode(type)) {
      void this.ensureOpponentLoaded(this.getDesiredOpponentModelId());
    } else if (this.physics.phase === 'idle') {
      this.hideOpponentCar();
    }
    this.emitTelemetry(true);
    this.requestRender();
  }

  public launchCrash(
    speedKmh: number,
    startDistFromWallM?: number,
    impactType?: ImpactType
  ): void {
    if (impactType) {
      this.impactType = impactType;
      this.studio.setImpactType(impactType);
    }
    if (!this.activeEntry) {
      this.pendingLaunch = { speedKmh, startDistFromWallM, impactType: this.impactType };
      void this.ensureGltfLoaded(this.desiredModelId);
      return;
    }

    const isC2C = this.isCarToCarMode(this.impactType);
    if (isC2C) {
      const oppId = this.getDesiredOpponentModelId();
      const cachedOpp = this.opponentEntries.get(oppId);
      if (!cachedOpp) {
        this.onModelLoading?.(true);
        void this.ensureOpponentLoaded(oppId).then((loaded) => {
          this.onModelLoading?.(false);
          if (loaded && !this.disposed && this.isCarToCarMode(this.impactType)) {
            this.launchCrash(speedKmh, startDistFromWallM, this.impactType);
          }
        });
        return;
      }
      if (this.opponentEntry && this.opponentEntry !== cachedOpp) {
        this.opponentEntry.rig.root.visible = false;
      }
      this.opponentEntry = cachedOpp;
      this.opponentModelId = oppId;
    } else {
      this.hideOpponentCar();
    }

    // Restore pristine primary BMW before launching a new crash run
    this.activeEntry.deformer.reset();
    this.activeEntry.rigidAnchors.reset();
    this.activeEntry.rig.airbags.setDeploy(0, 0);
    this.autoHazardsTriggered = false;
    this.autoSlowMoTriggered = false;
    this.autoSlowMoElapsed = 0;
    this.chaseDirX = 0;
    this.chaseDirZ = 1;
    this.activeEntry.rig.hazardLights.setState(this.state.hazardsOn);
    this.crashEffects.reset();
    this.materials.applyCrashDamage(0, 0, 0, 0);
    this.resetWheelPosesFor(this.activeEntry);

    // Auto-close doors and straighten front wheels for an authentic test run
    this.currentDoorAngle = 0;
    this.applyDoorPose(0);
    this.currentSteerRad = 0;
    this.applySteerPose(0);

    this.crashAudio.unlock();
    this.clearCameraShakeOffset();
    this.physics.setImpactType(this.impactType);
    const organicSeed = ((Date.now() ^ Math.floor(Math.random() * 0x7fffffff)) | 1) >>> 0;

    if (isC2C && this.opponentEntry) {
      this.opponentGpuSkin.setActive(false);
      this.opponentGpuSkin.setCarScale(
        this.opponentEntry.rig.carScale.sx,
        this.opponentEntry.rig.carScale.sy,
        this.opponentEntry.rig.carScale.sz
      );
      this.opponentEntry.deformer.reset();
      this.opponentEntry.rigidAnchors.reset();
      this.opponentEntry.rig.airbags.setDeploy(0, 0);
      this.opponentAutoHazards = false;
      this.opponentEntry.rig.hazardLights.setState(false);
      this.opponentMaterials.applyCrashDamage(0, 0, 0, 0);
      this.opponentMaterials.setDrivingLights(false, false);
      this.syncOpponentAppearance();
      this.resetWheelPosesFor(this.opponentEntry);
      this.opponentEntry.rig.root.visible = true;

      const c2cMode = this.impactType as 'c2c-headon' | 'c2c-tbone';
      const oppSeed = ((organicSeed ^ 0x5bd1e995) | 1) >>> 0;
      this.physics.initCarToCarRole(speedKmh, c2cMode, 'player', startDistFromWallM, organicSeed);
      this.opponentPhysics.initCarToCarRole(speedKmh, c2cMode, 'opponent', startDistFromWallM, oppSeed);
    } else {
      this.physics.launchCrash(speedKmh, startDistFromWallM, this.impactType, organicSeed);
    }
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;

    const isDynamicObstacle =
      this.impactType === 'ramp' ||
      this.impactType === 'pillars' ||
      this.impactType === 'blocks' ||
      this.impactType === 'wedge' ||
      this.impactType === 'bumps' ||
      this.impactType === 'side-mdb' ||
      this.impactType === 'side-pole' ||
      this.impactType === 'c2c-headon' ||
      this.impactType === 'c2c-tbone';
    const isOnboard = this.state.camera === 'cockpit' || this.state.camera === 'hood';
    const keepCam =
      isOnboard ||
      (!isDynamicObstacle && (this.state.camera === 'wall-side' || this.state.camera === 'wall-34'));
    if (!keepCam) {
      this.state.camera = 'chase';
      this.cameraAnimating = false;
      this.updateCrashChaseCamera(1.0);
    } else if (isOnboard) {
      this.cameraAnimating = false;
      this.updateOnboardCamera(this.state.camera as 'cockpit' | 'hood', 1.0);
    }

    const telemetry = this.syncVisualsFromPhysics(0.001, true);
    this.emitTelemetry(true, telemetry);
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  public startFreeDrive(): void {
    if (!this.activeEntry) return;
    this.hideOpponentCar();
    this.activeEntry.deformer.reset();
    this.activeEntry.rigidAnchors.reset();
    this.activeEntry.rig.airbags.setDeploy(0, 0);
    this.autoHazardsTriggered = false;
    this.autoSlowMoTriggered = false;
    this.autoSlowMoElapsed = 0;
    this.chaseDirX = 0;
    this.chaseDirZ = 1;
    this.activeEntry.rig.hazardLights.setState(this.state.hazardsOn);
    this.crashEffects.reset();
    this.materials.applyCrashDamage(0, 0, 0, 0);
    this.materials.setDrivingLights(false, false);
    this.gpuSkin.setActive(false);
    this.resetWheelPosesFor(this.activeEntry);

    this.currentDoorAngle = 0;
    this.applyDoorPose(0);
    this.currentSteerRad = 0;
    this.applySteerPose(0);

    this.crashAudio.unlock();
    this.clearCameraShakeOffset();
    this.physics.setImpactType(this.impactType);
    this.physics.startFreeDrive();
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;

    const isOnboard = this.state.camera === 'cockpit' || this.state.camera === 'hood';
    if (!isOnboard) {
      this.state.camera = 'chase';
      this.cameraAnimating = false;
      this.updateCrashChaseCamera(1.0);
    } else {
      this.cameraAnimating = false;
      this.updateOnboardCamera(this.state.camera as 'cockpit' | 'hood', 1.0);
    }

    const telemetry = this.syncVisualsFromPhysics(0.001, false);
    this.emitTelemetry(true, telemetry);
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  public setDrivingControls(ctrl: Partial<DrivingControls>): void {
    const wasIdle = this.physics.phase === 'idle';
    const hasInput =
      (ctrl.throttle ?? 0) > 0.05 ||
      (ctrl.brake ?? 0) > 0.05 ||
      Boolean(ctrl.handbrake);
    if (hasInput) {
      this.crashAudio.unlock();
    }

    if (wasIdle && hasInput) {
      this.hideOpponentCar();
      this.currentDoorAngle = 0;
      this.applyDoorPose(0);
      this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;
    }

    this.physics.setDrivingControls(ctrl);

    if (wasIdle && this.physics.phase === 'driving') {
      const isOnboard = this.state.camera === 'cockpit' || this.state.camera === 'hood';
      if (!isOnboard) {
        this.state.camera = 'chase';
        this.cameraAnimating = false;
        this.updateCrashChaseCamera(0.35);
      }
      this.emitTelemetry(true);
    }
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  public resetCrash(): void {
    this.physics.reset();
    this.gpuSkin.setActive(false);
    this.hideOpponentCar();
    if (this.activeEntry) {
      this.activeEntry.deformer.reset();
      this.activeEntry.rigidAnchors.reset();
      this.activeEntry.rigidAnchors.update(this.physics, 0.001);
      this.activeEntry.rig.airbags.setDeploy(0, 0);
      this.activeEntry.rig.hazardLights.setState(this.state.hazardsOn);
      this.resetWheelPosesFor(this.activeEntry);
    }
    this.autoHazardsTriggered = false;
    this.autoSlowMoTriggered = false;
    this.autoSlowMoElapsed = 0;
    this.chaseDirX = 0;
    this.chaseDirZ = 1;
    this.crashEffects.reset();
    this.materials.applyCrashDamage(0, 0, 0, 0);
    this.materials.setDrivingLights(false, false);
    this.crashAudio.updateEngineSound(820, 0, false);
    this.clearCameraShakeOffset();
    this.studio.setImpactType(this.impactType);
    this.studio.updateCarShadow(0, 0, 1, 0, 0);
    if (this.showJBeam) {
      this.jbeamVisualizer.update(this.physics);
    }
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;

    // Return camera cleanly to Grid 100m overview if currently stuck down at the 100 m wall
    if (
      this.state.camera === 'chase' ||
      this.state.camera === 'wall-side' ||
      this.state.camera === 'wall-34'
    ) {
      this.state.camera = 'grid100';
      this.snapCameraPreset('grid100');
    } else if (this.state.camera === 'cockpit' || this.state.camera === 'hood') {
      this.updateOnboardCamera(this.state.camera, 1.0);
    }

    this.emitTelemetry(true);
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  public setSlowMo(scale: number): void {
    this.slowMoScale = Math.max(0.05, Math.min(1, scale));
  }

  public setAutoSlowMo(enabled: boolean): void {
    this.autoSlowMo = enabled;
    if (!enabled) {
      this.autoSlowMoTriggered = false;
      this.autoSlowMoElapsed = 0;
    }
  }

  public setAudioMuted(muted: boolean): void {
    this.crashAudio.setMuted(muted);
  }

  public getEffectiveSlowMoScale(): number {
    if (this.autoSlowMo && this.autoSlowMoTriggered) {
      // Smooth BeamNG cinematic slow-mo impact burst (0.14x for 1.5s real-time, then smoothly ramps back!)
      if (this.autoSlowMoElapsed < 1.5) {
        return Math.min(this.slowMoScale, 0.14);
      }
      if (this.autoSlowMoElapsed < 2.3) {
        const t = (this.autoSlowMoElapsed - 1.5) / 0.8;
        return Math.min(this.slowMoScale, THREE.MathUtils.lerp(0.14, 1.0, t));
      }
    }
    return this.slowMoScale;
  }

  public setShowJBeam(visible: boolean): void {
    this.showJBeam = visible;
    this.jbeamVisualizer.setVisible(visible);
    if (visible) {
      this.jbeamVisualizer.update(this.physics);
    }
    this.requestRender();
  }

  private drainEventsFor(
    phys: SoftBodyCarPhysics,
    entry: MountedCarEntry | null,
    playAudio: boolean
  ): void {
    const effSlowMo = this.getEffectiveSlowMoScale();
    const bursts = phys.drainImpactBursts();
    for (const b of bursts) {
      this.crashEffects.triggerBurst(b);
      if (playAudio) {
        this.crashAudio.playImpact(
          b.intensity,
          phys.glassBroken.windshield || b.intensity > 0.72,
          effSlowMo
        );
      }
    }
    const glassEvents = phys.drainGlassShatterEvents();
    for (const g of glassEvents) {
      this.crashEffects.triggerGlassShatter(g);
      if (playAudio) {
        this.crashAudio.playGlassShatter(Math.min(1.5, g.intensity * 1.08), effSlowMo);
      }
    }
    const sparkEvents = phys.drainScrapeSparkEvents();
    for (const sp of sparkEvents) {
      this.crashEffects.triggerScrapeSpark(sp);
      if (playAudio && sp.intensity > 0.45) {
        this.crashAudio.playScrape(sp.intensity * 0.75, effSlowMo);
      }
    }
    const breakEvents = phys.drainBreakGroupEvents();
    if (breakEvents.length > 0 && entry) {
      this.processBreakGroupEventsFor(entry, phys, breakEvents, playAudio);
    }
    const driveAudioEvents = phys.drainDriveAudioEvents();
    if (playAudio && driveAudioEvents.length > 0) {
      for (const ev of driveAudioEvents) {
        if (ev.type === 'shift_up') this.crashAudio.playShiftBrap(ev.intensity);
        else if (ev.type === 'shift_down') this.crashAudio.playDownshiftBlip(ev.intensity);
        else if (ev.type === 'bov') this.crashAudio.playBovFlutter(ev.intensity);
        else if (ev.type === 'backfire') this.crashAudio.playExhaustPop(ev.intensity);
      }
    }
  }

  private stepCrashSynchronously(steps: number, dt: number): CrashTelemetry {
    const isC2C = this.isCarToCarMode(this.physics.impactType) && this.opponentEntry !== null;
    for (let i = 0; i < steps; i++) {
      if (isC2C) {
        SoftBodyCarPhysics.stepCarToCar(this.physics, this.opponentPhysics, dt);
        this.drainEventsFor(this.physics, this.activeEntry, false);
        this.drainEventsFor(this.opponentPhysics, this.opponentEntry, false);
        if (this.activeEntry) {
          this.activeEntry.deformer.stepDetachedParts(dt, this.physics);
          this.stepDetachedWheelsFor(this.activeEntry, dt);
          this.activeEntry.rigidAnchors.update(this.physics, dt);
        }
        if (this.opponentEntry) {
          this.opponentEntry.deformer.stepDetachedParts(dt, this.opponentPhysics);
          this.stepDetachedWheelsFor(this.opponentEntry, dt);
          this.opponentEntry.rigidAnchors.update(this.opponentPhysics, dt);
        }
      } else {
        this.physics.step(dt);
        this.drainEventsFor(this.physics, this.activeEntry, false);
        if (this.activeEntry) {
          this.activeEntry.deformer.stepDetachedParts(dt, this.physics);
          this.stepDetachedWheelsFor(this.activeEntry, dt);
          this.activeEntry.rigidAnchors.update(this.physics, dt);
        }
      }
      this.crashEffects.step(dt, this.physics);
    }
    this.clearCameraShakeOffset();
    const telemetry = this.syncVisualsFromPhysics(dt, true, false);
    if (this.state.camera === 'chase' && !this.userOrbitedDuringCrash) {
      this.updateCrashChaseCamera(1.0);
    } else if (
      (this.state.camera === 'cockpit' || this.state.camera === 'hood') &&
      !this.userOrbitedDuringCrash
    ) {
      this.updateOnboardCamera(this.state.camera, 1.0);
    }
    this.emitTelemetry(true, telemetry);
    this.renderFrame();
    return telemetry;
  }

  private snapCameraPreset(presetId: CameraPresetId): void {
    this.state.camera = presetId;
    const preset = getCameraPreset(presetId);
    this.targetFov = preset.fov;

    if (presetId === 'chase') {
      this.userOrbitedDuringCrash = false;
      this.hasPrevFollow = false;
      this.updateCrashChaseCamera(1.0);
    } else if (presetId === 'cockpit' || presetId === 'hood') {
      this.userOrbitedDuringCrash = false;
      this.updateOnboardCamera(presetId, 1.0);
    } else if (
      (presetId === 'hero' ||
        presetId === 'side' ||
        presetId === 'front' ||
        presetId === 'rear' ||
        presetId === 'wheel') &&
      this.physics.phase !== 'idle'
    ) {
      const cz = this.physics.cabinCenterZ;
      const cx = this.physics.cabinCenterX;
      this.camera.position.set(
        preset.position[0] + cx,
        preset.position[1],
        preset.position[2] + cz
      );
      this.controls.target.set(
        preset.target[0] + cx,
        preset.target[1],
        preset.target[2] + cz
      );
    } else {
      this.camera.position.set(...preset.position);
      this.controls.target.set(...preset.target);
    }

    this.camera.fov = this.computeResponsiveFov(this.targetFov, this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.controls.update();
    this.cameraAnimating = false;
    this.renderFrame();
    this.requestRender();
  }

  public updateState(next: ShowroomState, cameraPresetTriggered?: CameraPresetId): void {
    const prev = this.state;
    this.state = { ...next };

    if (prev.carModel !== next.carModel) {
      this.setCarModel(next.carModel);
    }
    if (prev.paint !== next.paint) {
      const finish = getPaintFinish(next.paint);
      this.materials.applyPaint(finish);
      this.crashEffects.setPaintTint(finish.hex);
      this.syncOpponentAppearance();
    }
    if (prev.caliper !== next.caliper) {
      this.materials.applyCaliper(getCaliperFinish(next.caliper));
    }
    if (prev.lightMode !== next.lightMode) {
      this.materials.applyLightMode(next.lightMode);
      this.opponentMaterials.applyLightMode(next.lightMode);
    }
    if (prev.hazardsOn !== next.hazardsOn) {
      this.activeEntry?.rig.hazardLights.setState(next.hazardsOn || this.autoHazardsTriggered);
    }
    if (prev.studio !== next.studio) {
      this.studio.applyTheme(getStudioTheme(next.studio), this.scene, this.renderer);
    }

    if (cameraPresetTriggered) {
      this.userOrbitedDuringCrash = false;
      const preset = getCameraPreset(cameraPresetTriggered);
      this.targetFov = preset.fov;

      if (cameraPresetTriggered === 'chase') {
        this.updateCrashChaseCamera(this.isSoftwareGl ? 1.0 : 0.35);
        this.cameraAnimating = false;
      } else if (cameraPresetTriggered === 'cockpit' || cameraPresetTriggered === 'hood') {
        this.updateOnboardCamera(cameraPresetTriggered, 1.0);
        this.cameraAnimating = false;
      } else {
        const trackCar =
          this.physics.phase !== 'idle' &&
          cameraPresetTriggered !== 'grid100' &&
          cameraPresetTriggered !== 'overview' &&
          cameraPresetTriggered !== 'wall-side' &&
          cameraPresetTriggered !== 'wall-34';
        const zOffset = trackCar ? this.physics.cabinCenterZ : 0;
        const xOffset = trackCar ? this.physics.cabinCenterX : 0;
        _targetCamPos.set(
          preset.position[0] + xOffset,
          preset.position[1],
          preset.position[2] + zOffset
        );
        _targetLookAt.set(
          preset.target[0] + xOffset,
          preset.target[1],
          preset.target[2] + zOffset
        );

        if (this.isSoftwareGl) {
          this.camera.position.copy(_targetCamPos);
          this.controls.target.copy(_targetLookAt);
          this.camera.fov = this.computeResponsiveFov(this.targetFov, this.camera.aspect);
          this.camera.updateProjectionMatrix();
          this.controls.update();
          this.cameraAnimating = false;
        } else {
          this.cameraAnimating = true;
        }
      }
    }

    if (this.isSoftwareGl && prev.doorsOpen !== next.doorsOpen && this.physics.phase === 'idle') {
      this.currentDoorAngle = next.doorsOpen ? BMW_DIMS.maxDoorAngleRad : 0;
      this.applyDoorPose(this.currentDoorAngle);
    }

    if (this.isSoftwareGl && prev.steerDeg !== next.steerDeg && this.physics.phase === 'idle') {
      this.currentSteerRad = THREE.MathUtils.degToRad(next.steerDeg);
      this.applySteerPose(this.currentSteerRad);
    }

    this.lastTickMs = performance.now();
    this.requestRender();
  }

  private resetWheelPosesFor(entry: MountedCarEntry): void {
    const isPrimary = entry === this.activeEntry;
    for (const w of entry.rig.wheels) {
      w.detached = false;
      w.vel.set(0, 0, 0);
      w.angVel.set(0, 0, 0);
      w.pivot.position.set(w.baseX, w.baseY, w.baseZ);
      w.pivot.quaternion.identity();
      w.pivot.rotation.order = 'YXZ';
      w.pivot.rotation.set(0, w.isFront && isPrimary ? this.currentSteerRad : 0, 0);
      w.spinGroup.rotation.set(0, 0, 0);
    }
  }

  private getActiveBackstopWallZ(): number {
    const type = this.physics.impactType;
    const offset =
      type === 'ramp'
        ? OBSTACLE_SPEC.ramp.backstopOffset
        : type === 'pillars'
          ? OBSTACLE_SPEC.pillars.backstopOffset
          : type === 'blocks'
            ? OBSTACLE_SPEC.blocks.backstopOffset
            : type === 'wedge'
              ? OBSTACLE_SPEC.wedge.backstopOffset
              : type === 'bumps'
                ? OBSTACLE_SPEC.bumps.backstopOffset
                : type === 'pole' || type === 'side-pole'
                  ? 5.0
                  : type === 'side-mdb' || type === 'c2c-headon' || type === 'c2c-tbone'
                    ? 12.0
                    : 0;
    return GRID_MAP_SPEC.wallFrontZ + offset;
  }

  private processBreakGroupEventsFor(
    entry: MountedCarEntry,
    phys: SoftBodyCarPhysics,
    events: BreakGroupEvent[],
    playAudio: boolean
  ): void {
    if (events.length === 0) return;
    entry.deformer.handleBreakGroupEvents(events, phys);
    entry.rigidAnchors.handleBreakGroupEvents(events);
    for (const ev of events) {
      if (playAudio) {
        this.crashAudio.playPartSnap(ev.intensity, this.getEffectiveSlowMoScale());
      }
      if (
        ev.group === 'wheel_FL' ||
        ev.group === 'wheel_FR' ||
        ev.group === 'wheel_RL' ||
        ev.group === 'wheel_RR'
      ) {
        const targetFront = ev.group === 'wheel_FL' || ev.group === 'wheel_FR';
        const targetSide: 1 | -1 = ev.group === 'wheel_FL' || ev.group === 'wheel_RL' ? 1 : -1;
        for (const w of entry.rig.wheels) {
          if (w.isFront === targetFront && w.side === targetSide && !w.detached) {
            w.detached = true;
            // Launch detached wheel from its live hub position so it flies/rolls across the concrete!
            w.vel.set(ev.vx, ev.vy, ev.vz);
            w.angVel.set(ev.angX, ev.angY, ev.angZ);
          }
        }
      }
    }
  }

  private stepDetachedWheelsFor(entry: MountedCarEntry, dt: number): boolean {
    const clampedDt = Math.min(0.04, Math.max(0.0005, dt));
    const wallLimitZ = this.getActiveBackstopWallZ() - 0.36;
    let anyMoving = false;

    for (const w of entry.rig.wheels) {
      if (!w.detached) continue;

      w.vel.y -= 9.81 * clampedDt;
      w.pivot.position.x += w.vel.x * clampedDt;
      w.pivot.position.y += w.vel.y * clampedDt;
      w.pivot.position.z += w.vel.z * clampedDt;

      // Bounce off concrete barrier face
      if (w.pivot.position.z > wallLimitZ) {
        w.pivot.position.z = wallLimitZ;
        if (w.vel.z > 0) {
          w.vel.z = -w.vel.z * 0.48;
          w.vel.x *= 0.86;
          w.angVel.y += w.side * 3.5;
        }
      }

      // Dynamic floor height: full tire radius when upright, settling down to sidewall thickness (~0.155m) when tipped flat!
      const tiltMag = Math.min(1, Math.abs(Math.sin(w.pivot.rotation.z)));
      const groundY = THREE.MathUtils.lerp(w.radius, 0.155, tiltMag);

      if (w.pivot.position.y < groundY) {
        w.pivot.position.y = groundY;
        if (Math.abs(w.vel.y) > 0.7) {
          w.vel.y = -w.vel.y * 0.44;
          w.vel.x *= 0.80;
          w.vel.z *= 0.80;
          w.angVel.multiplyScalar(0.84);
        } else {
          w.vel.y = 0;
          const groundDrag = Math.exp(-2.15 * clampedDt);
          w.vel.x *= groundDrag;
          w.vel.z *= groundDrag;
          w.angVel.y *= Math.exp(-2.8 * clampedDt);
          const horizSpeed = Math.hypot(w.vel.x, w.vel.z);
          if (horizSpeed < 2.6) {
            const targetTip = w.side * (Math.PI * 0.49);
            w.pivot.rotation.z = THREE.MathUtils.lerp(
              w.pivot.rotation.z,
              targetTip,
              1 - Math.exp(-4.2 * clampedDt)
            );
            w.angVel.z *= Math.exp(-4.8 * clampedDt);
          }
        }
      }

      w.pivot.rotation.order = 'YXZ';
      w.pivot.rotation.y += w.angVel.y * clampedDt;
      w.pivot.rotation.z += w.angVel.z * clampedDt;
      const rollRate = w.vel.z / Math.max(0.2, w.radius) + w.angVel.x * 0.35;
      w.spinGroup.rotation.x += rollRate * clampedDt;

      const energy = w.vel.lengthSq() + w.angVel.lengthSq() * 0.04;
      if (energy > 0.015) {
        anyMoving = true;
      } else {
        w.vel.set(0, 0, 0);
        w.angVel.set(0, 0, 0);
      }
    }

    return anyMoving;
  }

  private clearCameraShakeOffset(): void {
    if (this.lastShakeOffset.lengthSq() > 0) {
      this.camera.position.sub(this.lastShakeOffset);
      this.lastShakeOffset.set(0, 0, 0);
    }
  }

  private applyCameraShakeOffset(): void {
    this.clearCameraShakeOffset();
    const intensity = Math.max(
      this.physics.impactShakeIntensity,
      this.isCarToCarMode(this.physics.impactType) ? this.opponentPhysics.impactShakeIntensity : 0
    );
    if (intensity <= 0.01 || this.physics.phase !== 'impact' || this.isSoftwareGl) return;
    const t = performance.now() * 0.065;
    const amp = Math.min(0.11, intensity * 0.095);
    this.lastShakeOffset.set(
      Math.sin(t * 1.9) * amp * 0.65,
      Math.cos(t * 2.7) * amp,
      Math.sin(t * 2.3) * amp * 0.45
    );
    this.camera.position.add(this.lastShakeOffset);
  }

  private applyDoorPose(angle: number): void {
    if (!this.activeEntry) return;
    for (const p of this.activeEntry.rig.leftDoorPivots) {
      p.rotation.y = -angle;
    }
    for (const p of this.activeEntry.rig.rightDoorPivots) {
      p.rotation.y = angle;
    }
  }

  private applySteerPose(rad: number): void {
    if (!this.activeEntry) return;
    for (const w of this.activeEntry.rig.wheels) {
      if (w.isFront) {
        w.pivot.rotation.y = rad;
      }
    }
    if (this.activeEntry.rig.steeringWheel) {
      this.activeEntry.rig.steeringWheel.rotation.z = -rad * 4.5;
    }
  }

  private updateOnboardCamera(mode: 'cockpit' | 'hood', lerpAlpha: number): void {
    const p = this.physics.livePose;
    // Transform car-local eye & target offsets through live 3D 6-DOF cabin basis (tracks rollovers & yaw seamlessly!)
    const ex = mode === 'cockpit' ? 0.34 : 0.0;
    const ey = mode === 'cockpit' ? 0.41 : 0.73; // relative to cabinCenterY (~0.65)
    const ez = mode === 'cockpit' ? -0.34 : 0.35;

    const tx = mode === 'cockpit' ? 0.24 : 0.0;
    const ty = mode === 'cockpit' ? 0.21 : 0.07;
    const tz = mode === 'cockpit' ? 2.8 : 6.2;

    const cx = this.physics.cabinCenterX;
    const cy = this.physics.cabinCenterY;
    const cz = this.physics.cabinCenterZ;
    _targetCamPos.set(
      cx + p.rx * ex + p.ux * ey + p.fx * ez,
      cy + p.ry * ex + p.uy * ey + p.fy * ez,
      cz + p.rz * ex + p.uz * ey + p.fz * ez
    );
    _targetLookAt.set(
      cx + p.rx * tx + p.ux * ty + p.fx * tz,
      cy + p.ry * tx + p.uy * ty + p.fy * tz,
      cz + p.rz * tx + p.uz * ty + p.fz * tz
    );

    if (lerpAlpha >= 0.99) {
      this.camera.position.copy(_targetCamPos);
      this.controls.target.copy(_targetLookAt);
    } else {
      this.camera.position.lerp(_targetCamPos, lerpAlpha);
      this.controls.target.lerp(_targetLookAt, lerpAlpha);
    }
    const desiredFov = this.computeResponsiveFov(mode === 'cockpit' ? 56 : 50, this.camera.aspect);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, lerpAlpha);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private updateCrashChaseCamera(lerpAlpha: number): void {
    const cz = this.physics.cabinCenterZ;
    const cx = this.physics.cabinCenterX;
    const cy = this.physics.cabinCenterY;
    const wallZ = GRID_MAP_SPEC.wallFrontZ;
    const type = this.physics.impactType;

    // Interactive BeamNG Free-Drive dynamic velocity-blended drift chase camera
    if (this.physics.phase === 'driving') {
      const p = this.physics.livePose;
      const fwdLen = Math.hypot(p.fx, p.fz) || 1;
      const hx = p.fx / fwdLen;
      const hz = p.fz / fwdLen;
      const vMag = Math.hypot(this.physics.driveVx, this.physics.driveVz);
      const speedKmh = vMag * 3.6;

      // Blend car heading with actual velocity direction when moving forward -> frames drifts dynamically like BeamNG/Forza!
      let targetDirX = hx;
      let targetDirZ = hz;
      if (vMag > 3.5 && this.physics.carForwardSpeedMs > 1.5) {
        const vxUnit = this.physics.driveVx / vMag;
        const vzUnit = this.physics.driveVz / vMag;
        const velWeight = THREE.MathUtils.clamp((vMag - 3.5) / 14, 0, 0.52);
        targetDirX = hx * (1 - velWeight) + vxUnit * velWeight;
        targetDirZ = hz * (1 - velWeight) + vzUnit * velWeight;
        const dLen = Math.hypot(targetDirX, targetDirZ) || 1;
        targetDirX /= dLen;
        targetDirZ /= dLen;
      }

      const dirAlpha = lerpAlpha >= 0.99 ? 1 : Math.min(1, lerpAlpha * 0.72);
      this.chaseDirX += (targetDirX - this.chaseDirX) * dirAlpha;
      this.chaseDirZ += (targetDirZ - this.chaseDirZ) * dirAlpha;
      const cLen = Math.hypot(this.chaseDirX, this.chaseDirZ) || 1;
      const cdx = this.chaseDirX / cLen;
      const cdz = this.chaseDirZ / cLen;

      const speedFrac = THREE.MathUtils.clamp(speedKmh / 280, 0, 1);
      const accelPull = THREE.MathUtils.clamp(this.physics.driveLongG * 0.42, -0.35, 0.55);
      const distBack = THREE.MathUtils.lerp(6.25, 7.65, speedFrac) + accelPull;
      const camH = THREE.MathUtils.lerp(2.18, 2.58, speedFrac);

      _targetCamPos.set(cx - cdx * distBack, Math.max(1.75, cy + camH - 0.65), cz - cdz * distBack);
      _targetLookAt.set(cx + hx * 2.45, Math.max(0.42, cy - 0.08), cz + hz * 2.45);

      if (lerpAlpha >= 0.99) {
        this.camera.position.copy(_targetCamPos);
        this.controls.target.copy(_targetLookAt);
      } else {
        this.camera.position.lerp(_targetCamPos, lerpAlpha);
        this.controls.target.lerp(_targetLookAt, lerpAlpha);
      }
      const speedFov = THREE.MathUtils.lerp(40, 58, speedFrac);
      const desiredFov = this.computeResponsiveFov(speedFov, this.camera.aspect);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, lerpAlpha);
      this.camera.updateProjectionMatrix();
      this.controls.update();
      return;
    }

    const isBeamObstacle =
      type === 'ramp' ||
      type === 'pillars' ||
      type === 'blocks' ||
      type === 'wedge' ||
      type === 'bumps';

    let desiredBaseFov = isBeamObstacle ? 40 : 36;

    if (type === 'side-mdb') {
      // Euro NCAP Side AE-MDB camera: elevated 3/4 lab view framing BOTH the BMW driver side and the incoming trolley!
      const mdb = this.physics.getMdbState();
      const midX = 0.5 * (cx + Math.min(cx + 5.5, mdb.x));
      _targetCamPos.set(midX + 4.4, 3.05, cz - 7.4);
      _targetLookAt.set(midX + 0.35, 0.78, cz + 0.15);
      desiredBaseFov = 38;
    } else if (type === 'side-pole') {
      // Euro NCAP 75° Oblique Pole camera: frames sideways slide and deep driver-door wrap around the rigid steel pole!
      const nearPoleT = THREE.MathUtils.smoothstep(cz, wallZ - 14, wallZ - 1.5);
      _targetCamPos.set(
        THREE.MathUtils.lerp(cx + 4.6, 5.1, nearPoleT),
        THREE.MathUtils.lerp(2.3, 2.55, nearPoleT),
        THREE.MathUtils.lerp(cz - 6.8, wallZ - 5.2, nearPoleT)
      );
      _targetLookAt.set(
        THREE.MathUtils.lerp(cx, cx * 0.45, nearPoleT),
        0.82,
        THREE.MathUtils.lerp(cz + 1.4, wallZ - 0.25, nearPoleT)
      );
      desiredBaseFov = 38;
    } else if (type === 'c2c-headon' || type === 'c2c-tbone') {
      // Wide dynamic Dual-BMW Car-to-Car camera centered cleanly on the midpoint between BOTH BMWs!
      const ox = this.opponentPhysics.cabinCenterX;
      const oz = this.opponentPhysics.cabinCenterZ;
      const midX = 0.5 * (cx + ox);
      const midZ = 0.5 * (cz + oz);
      const sep = Math.min(18, Math.hypot(cx - ox, cz - oz));
      if (type === 'c2c-tbone') {
        _targetCamPos.set(midX + 5.2 + sep * 0.16, 3.15 + sep * 0.08, midZ - 7.6 - sep * 0.18);
        _targetLookAt.set(midX + 0.25, 0.78, midZ);
      } else {
        _targetCamPos.set(midX + 6.4 + sep * 0.24, 2.75 + sep * 0.08, midZ - 5.2 - sep * 0.16);
        _targetLookAt.set(midX, 0.78, midZ);
      }
      desiredBaseFov = 40;
    } else if (isBeamObstacle) {
      // Dynamic BeamNG proving-ground camera: starts rear-3/4, swings wide front-side 3/4 as car hits obstacle,
      // and tracks the full 3D airborne trajectory, barrel roll, and tumbling landing cleanly!
      const engageZ = type === 'ramp' ? wallZ + OBSTACLE_SPEC.ramp.zStartOffset - 12 : wallZ - 16;
      const sideSwingT = THREE.MathUtils.smoothstep(cz, engageZ, wallZ + 1.5);
      const liftY = Math.max(0, cy - 0.65);

      const approachX = cx - 4.4;
      const approachY = 1.95;
      const approachZ = cz - 6.8;

      const trackX = cx + (type === 'ramp' ? 7.8 : 6.4);
      const trackY = Math.max(2.25, 2.05 + liftY * 0.72);
      const trackZ = cz + (type === 'ramp' ? -3.4 : -4.6);

      _targetCamPos.set(
        THREE.MathUtils.lerp(approachX, trackX, sideSwingT),
        THREE.MathUtils.lerp(approachY, trackY, sideSwingT),
        THREE.MathUtils.lerp(approachZ, trackZ, sideSwingT)
      );
      _targetLookAt.set(
        cx,
        Math.max(0.68, cy * 0.88 + 0.12),
        THREE.MathUtils.lerp(cz + 2.2, cz + 0.4, sideSwingT)
      );
    } else {
      // Smoothly transition from dynamic rear-3/4 chase camera to dramatic front-3/4 impact camera near the 100 m wall!
      const nearWallT = THREE.MathUtils.smoothstep(cz, wallZ - 18, wallZ - 3.5);
      const chaseX = cx - 4.4;
      const chaseY = 1.95;
      const chaseZ = cz - 6.8;

      const wallX = 5.95;
      const wallY = 2.05;
      const wallCamZ = wallZ - 4.8;

      _targetCamPos.set(
        THREE.MathUtils.lerp(chaseX, wallX, nearWallT),
        THREE.MathUtils.lerp(chaseY, wallY, nearWallT),
        THREE.MathUtils.lerp(chaseZ, wallCamZ, nearWallT)
      );
      _targetLookAt.set(
        THREE.MathUtils.lerp(cx, cx * 0.45 + 0.15, nearWallT),
        Math.max(0.72, cy * 0.85),
        THREE.MathUtils.lerp(cz + 2.2, wallZ - 0.8, nearWallT)
      );
    }

    if (lerpAlpha >= 0.99) {
      this.camera.position.copy(_targetCamPos);
      this.controls.target.copy(_targetLookAt);
    } else {
      this.camera.position.lerp(_targetCamPos, lerpAlpha);
      this.controls.target.lerp(_targetLookAt, lerpAlpha);
    }
    const desiredFov = this.computeResponsiveFov(desiredBaseFov, this.camera.aspect);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, lerpAlpha);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  private syncSingleCarVisuals(
    entry: MountedCarEntry,
    phys: SoftBodyCarPhysics,
    mats: ReturnType<typeof createCarMaterials>,
    isOpponent: boolean,
    simDt: number,
    forceNormals: boolean,
    updateAnchors: boolean
  ): CrashTelemetry {
    entry.deformer.update(phys, forceNormals || true);
    if (updateAnchors) {
      entry.rigidAnchors.update(phys, simDt);
    }

    const rollSpeed = phys.carForwardSpeedMs;
    const cabinPose = phys.livePose;
    if (phys.phase === 'driving') {
      // Keep tires aligned upright on asphalt (yaw-only base) while sprung body rolls & pitches independently above them!
      const fwdLen = Math.hypot(cabinPose.fx, cabinPose.fz) || 1;
      const fx = cabinPose.fx / fwdLen;
      const fz = cabinPose.fz / fwdLen;
      _wheelBasisX.set(fz, 0, -fx);
      _wheelBasisY.set(0, 1, 0);
      _wheelBasisZ.set(fx, 0, fz);
    } else {
      _wheelBasisX.set(cabinPose.rx, cabinPose.ry, cabinPose.rz);
      _wheelBasisY.set(cabinPose.ux, cabinPose.uy, cabinPose.uz);
      _wheelBasisZ.set(cabinPose.fx, cabinPose.fy, cabinPose.fz);
    }
    _wheelRotMat.makeBasis(_wheelBasisX, _wheelBasisY, _wheelBasisZ);
    _wheelBaseQuat.setFromRotationMatrix(_wheelRotMat);
    const isUpright = cabinPose.uy > 0.35;

    for (const w of entry.rig.wheels) {
      if (w.detached) continue;
      const hub = phys.getWheelHubState(w.isFront, w.side, w.baseX, w.baseY, w.baseZ);
      const minY = isUpright
        ? hub.suspensionHealth === 'collapsed'
          ? w.radius * 0.62
          : w.radius * 0.86
        : 0.16;
      const wheelY = Math.max(minY, hub.worldY);
      w.pivot.position.set(hub.worldX, wheelY, hub.worldZ);

      _wheelLocalEuler.set(0, hub.toeRad, hub.camberRad, 'YXZ');
      _wheelLocalQuat.setFromEuler(_wheelLocalEuler);
      w.pivot.quaternion.copy(_wheelBaseQuat).multiply(_wheelLocalQuat);

      const spinBonus =
        phys.phase === 'driving' && !w.isFront
          ? phys.drivingControls.handbrake && Math.abs(rollSpeed) > 1.5
            ? -rollSpeed // Handbrake locks rear wheels visually during slides!
            : phys.driveRearWheelSpin * 16.0
          : 0;
      const effRollSpeed = rollSpeed + spinBonus;
      if (Math.abs(effRollSpeed) > 0.05) {
        w.spinGroup.rotation.x += (effRollSpeed / w.radius) * simDt;
      }
    }

    if (!isOpponent && entry.rig.steeringWheel && phys.phase === 'driving') {
      entry.rig.steeringWheel.rotation.z = -phys.driveSteerRad * 4.5;
    }

    const telemetry = phys.getTelemetry();
    entry.rig.airbags.setDeploy(telemetry.airbagFront, telemetry.airbagSide);
    const hazardTrigger =
      (phys.phase === 'impact' || phys.phase === 'settled') &&
      (telemetry.frontalCrushCm > 10 ||
        telemetry.sideCrushCm > 8 ||
        telemetry.maxRollDeg > 18 ||
        telemetry.peakG > 8);
    if (hazardTrigger) {
      if (isOpponent) {
        if (!this.opponentAutoHazards) {
          this.opponentAutoHazards = true;
          if (this.isSoftwareGl) entry.rig.hazardLights.setState(true);
        }
      } else if (!this.autoHazardsTriggered) {
        this.autoHazardsTriggered = true;
        if (this.isSoftwareGl) entry.rig.hazardLights.setState(true);
      }
    }

    const crushScaleZ = Math.max(0.65, 1 - telemetry.frontalCrushCm / 100 / BMW_DIMS.length);
    const airborneLift = Math.max(0, (phys.cabinCenterY - 0.72) / 2.2);
    const liftRatio = Math.min(1, Math.max(telemetry.rearLiftCm / 75, airborneLift));
    if (isOpponent) {
      this.studio.updateSecondCarShadow(
        true,
        phys.cabinCenterX,
        phys.cabinCenterZ,
        crushScaleZ,
        liftRatio,
        phys.cabinYawRad
      );
    } else {
      this.studio.updateCarShadow(
        phys.cabinCenterX,
        phys.cabinCenterZ,
        crushScaleZ,
        liftRatio,
        phys.cabinYawRad
      );
    }

    const bodyCrushRatio = Math.min(
      1,
      Math.max(telemetry.frontalCrushCm, telemetry.sideCrushCm) / 95
    );
    mats.applyCrashDamage(
      telemetry.windshieldDamage,
      telemetry.headlightDamage,
      bodyCrushRatio,
      telemetry.engineFire
    );
    mats.setDrivingLights(telemetry.isBraking, telemetry.isReversing);

    return telemetry;
  }

  private syncVisualsFromPhysics(
    simDt: number,
    forceNormals = false,
    updateAnchors = true
  ): CrashTelemetry {
    if (!this.activeEntry) {
      return this.physics.getTelemetry();
    }
    const telemetry = this.syncSingleCarVisuals(
      this.activeEntry,
      this.physics,
      this.materials,
      false,
      simDt,
      forceNormals,
      updateAnchors
    );

    if (this.isCarToCarMode(this.physics.impactType) && this.opponentEntry) {
      this.syncSingleCarVisuals(
        this.opponentEntry,
        this.opponentPhysics,
        this.opponentMaterials,
        true,
        simDt,
        forceNormals,
        updateAnchors
      );
    } else {
      this.studio.updateSecondCarShadow(false, 0, 0, 1, 0, 0);
    }

    if (this.physics.impactType === 'side-mdb') {
      this.studio.updateMdbTrolley(this.physics.getMdbState());
    }

    if (this.showJBeam) {
      this.jbeamVisualizer.update(this.physics);
    }

    return telemetry;
  }

  private emitTelemetry(force = false, cachedTelemetry?: CrashTelemetry): void {
    if (!this.onTelemetry) return;
    const now = performance.now();
    if (!force && now - this.lastTelemetryEmitMs < 16) return;
    this.lastTelemetryEmitMs = now;
    this.onTelemetry(cachedTelemetry ?? this.physics.getTelemetry());
  }

  private computeResponsiveFov(baseFov: number, aspect: number): number {
    if (aspect >= 1.1) return baseFov;
    const boost = Math.min(24, (1.1 - aspect) * 36);
    return baseFov + boost;
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.fov = this.computeResponsiveFov(this.targetFov, this.camera.aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
    this.requestRender();
  }

  private renderFrame(): void {
    this.renderer.render(this.scene, this.camera);
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 65);
        }
      };
      this.frameId = window.setTimeout(poll, 5);
    } else {
      this.frameId = window.setTimeout(cb, 65);
    }
  }

  private stepAnimations(dt: number): boolean {
    let stillActive = false;

    // 0. Live BeamNG-Style Soft-Body JBeam Crash Physics Loop (Single-BMW & Coupled Dual-BMW Car-to-Car!)
    if (this.physics.phase !== 'idle') {
      // Trigger cinematic BeamNG Auto Slow-Mo right on physical surface contact!
      if (this.autoSlowMo && this.physics.hasImpacted && !this.autoSlowMoTriggered) {
        this.autoSlowMoTriggered = true;
        this.autoSlowMoElapsed = 0;
      }
      if (this.autoSlowMoTriggered) {
        this.autoSlowMoElapsed += dt;
      }
      const effSlowMo = this.getEffectiveSlowMoScale();
      const simDt = dt * effSlowMo;
      const isC2C = this.isCarToCarMode(this.physics.impactType) && this.opponentEntry !== null;
      const anySimActive =
        this.physics.phase !== 'settled' || (isC2C && this.opponentPhysics.phase !== 'settled');
      let stepTelemetry: CrashTelemetry | undefined;

      if (anySimActive) {
        if (isC2C) {
          SoftBodyCarPhysics.stepCarToCar(this.physics, this.opponentPhysics, simDt);
          this.drainEventsFor(this.physics, this.activeEntry, true);
          this.drainEventsFor(this.opponentPhysics, this.opponentEntry, true);
          if (this.activeEntry) {
            this.activeEntry.deformer.stepDetachedParts(simDt, this.physics);
            this.stepDetachedWheelsFor(this.activeEntry, simDt);
          }
          if (this.opponentEntry) {
            this.opponentEntry.deformer.stepDetachedParts(simDt, this.opponentPhysics);
            this.stepDetachedWheelsFor(this.opponentEntry, simDt);
          }
        } else {
          this.physics.step(simDt);
          this.drainEventsFor(this.physics, this.activeEntry, true);
          if (this.activeEntry) {
            this.activeEntry.deformer.stepDetachedParts(simDt, this.physics);
            this.stepDetachedWheelsFor(this.activeEntry, simDt);
          }
        }
        stepTelemetry = this.syncVisualsFromPhysics(simDt);
        this.emitTelemetry(false, stepTelemetry);
        stillActive = true;
      } else {
        // Continue tumbling any detached panels, wheels, mirrors, or lenses even after chassis settles!
        let moving = false;
        if (this.activeEntry) {
          moving =
            this.activeEntry.deformer.stepDetachedParts(simDt, this.physics) ||
            this.stepDetachedWheelsFor(this.activeEntry, simDt) ||
            this.activeEntry.rigidAnchors.update(this.physics, simDt) ||
            moving;
        }
        if (isC2C && this.opponentEntry) {
          moving =
            this.opponentEntry.deformer.stepDetachedParts(simDt, this.opponentPhysics) ||
            this.stepDetachedWheelsFor(this.opponentEntry, simDt) ||
            this.opponentEntry.rigidAnchors.update(this.opponentPhysics, simDt) ||
            moving;
        }
        if (moving) stillActive = true;
      }

      const fxActive = this.crashEffects.step(simDt, this.physics, stepTelemetry);
      if (fxActive) {
        stillActive = true;
      }

      if (this.state.camera === 'chase') {
        const cx = this.physics.cabinCenterX;
        const cy = this.physics.cabinCenterY;
        const cz = this.physics.cabinCenterZ;
        if (!this.userOrbitedDuringCrash) {
          const camAlpha = 1 - Math.exp(-(this.physics.phase === 'driving' ? 8.5 : 5.5) * dt);
          this.updateCrashChaseCamera(camAlpha);
        } else if (this.hasPrevFollow) {
          // User orbited in Chase mode: keep orbiting freely around the moving/crashing car without detaching!
          const dx = cx - this.prevFollowX;
          const dy = cy - this.prevFollowY;
          const dz = cz - this.prevFollowZ;
          this.camera.position.x += dx;
          this.camera.position.y = Math.max(0.35, this.camera.position.y + dy);
          this.camera.position.z += dz;
          this.controls.target.x += dx;
          this.controls.target.y += dy;
          this.controls.target.z += dz;
          // Gently keep orbit center anchored on the car's cabin so it never drifts away
          const recenter = 1 - Math.exp(-6.0 * dt);
          this.controls.target.x += (cx - this.controls.target.x) * recenter;
          this.controls.target.y += (Math.max(0.65, cy) - this.controls.target.y) * recenter;
          this.controls.target.z += (cz - this.controls.target.z) * recenter;
          this.controls.update();
        }
        this.prevFollowX = cx;
        this.prevFollowY = cy;
        this.prevFollowZ = cz;
        this.hasPrevFollow = true;
      } else if (
        (this.state.camera === 'cockpit' || this.state.camera === 'hood') &&
        !this.userOrbitedDuringCrash
      ) {
        const camAlpha = 1 - Math.exp(-18.0 * dt);
        this.updateOnboardCamera(this.state.camera, camAlpha);
      }
    }

    // 0A. Continuous Procedural BMW S58 Inline-6 Twin-Turbo + Tire Screech + Wind + Steam Audio
    const effSlowMoAudio = this.getEffectiveSlowMoScale();
    const engineAudioActive =
      !this.isSoftwareGl &&
      (this.physics.phase === 'driving' ||
        this.physics.phase === 'accelerating' ||
        this.physics.phase === 'cruising' ||
        (this.physics.phase === 'impact' &&
          this.physics.engineFireIntensity < 0.35 &&
          this.physics.drivingControls.throttle > 0.05));
    const audioThrottle =
      this.physics.phase === 'accelerating' || this.physics.phase === 'cruising'
        ? 1.0
        : this.physics.drivingControls.throttle;
    const liveSpeedKmh =
      this.physics.phase === 'driving'
        ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
        : Math.abs(this.physics.carForwardSpeedMs) * 3.6;
    this.crashAudio.updateContinuousAudio({
      rpm: this.physics.driveRpm,
      throttle: audioThrottle,
      speedKmh: liveSpeedKmh,
      boostBar:
        this.physics.phase === 'accelerating' || this.physics.phase === 'cruising'
          ? Math.max(0.45, this.physics.driveBoostBar)
          : this.physics.driveBoostBar,
      tireSlip: this.physics.phase === 'driving' ? this.physics.driveTireSlip : 0,
      engineSmoke: this.physics.engineSmokeIntensity,
      slowMoScale: effSlowMoAudio,
      active: engineAudioActive,
    });

    // 0B. Automatic Post-Crash & Manual Hazard Warning Lights (1.6 Hz authentic European flasher on BOTH BMWs!)
    const hazardsActive = this.state.hazardsOn || this.autoHazardsTriggered;
    const oppHazardsActive =
      this.isCarToCarMode(this.physics.impactType) &&
      this.opponentEntry !== null &&
      this.opponentAutoHazards;
    if (hazardsActive || oppHazardsActive) {
      if (this.isSoftwareGl) {
        if (hazardsActive) this.activeEntry?.rig.hazardLights.setState(true);
        if (oppHazardsActive) this.opponentEntry?.rig.hazardLights.setState(true);
      } else {
        this.hazardClock += dt;
        const blinkOn = Math.floor(this.hazardClock * 3.2) % 2 === 0;
        this.activeEntry?.rig.hazardLights.setState(hazardsActive && blinkOn);
        if (this.opponentEntry) {
          this.opponentEntry.rig.hazardLights.setState(oppHazardsActive && blinkOn);
        }
        stillActive = true;
      }
    } else {
      this.activeEntry?.rig.hazardLights.setState(false);
      this.opponentEntry?.rig.hazardLights.setState(false);
    }

    // 1. Exponentially damped door hinge kinematics (disabled while crashed)
    if (this.physics.phase === 'idle') {
      const targetDoor = this.state.doorsOpen ? BMW_DIMS.maxDoorAngleRad : 0;
      if (Math.abs(this.currentDoorAngle - targetDoor) > 0.0015) {
        this.currentDoorAngle = dampValue(this.currentDoorAngle, targetDoor, 7.5, dt);
        this.applyDoorPose(this.currentDoorAngle);
        stillActive = true;
      } else if (this.currentDoorAngle !== targetDoor) {
        this.currentDoorAngle = targetDoor;
        this.applyDoorPose(this.currentDoorAngle);
      }

      // 2. Exponentially damped front wheel steering + interior steering wheel
      const targetSteer = THREE.MathUtils.degToRad(this.state.steerDeg);
      if (Math.abs(this.currentSteerRad - targetSteer) > 0.001) {
        this.currentSteerRad = dampValue(this.currentSteerRad, targetSteer, 10, dt);
        this.applySteerPose(this.currentSteerRad);
        stillActive = true;
      } else if (this.currentSteerRad !== targetSteer) {
        this.currentSteerRad = targetSteer;
        this.applySteerPose(this.currentSteerRad);
      }

      // 4. Rolling wheel + brake rotor spin showcase (calipers remain fixed!)
      if (this.state.wheelSpin && this.activeEntry) {
        const angularSpeed = 4.2;
        const deltaAngle = angularSpeed * dt;
        for (const w of this.activeEntry.rig.wheels) {
          w.spinGroup.rotation.x += deltaAngle;
        }
        this.studio.updateFloorRotation(dt * 0.14);
        stillActive = true;
      }
    }

    // 3. Smooth damped camera preset transition
    if (this.cameraAnimating) {
      const alpha = 1 - Math.exp(-6.5 * dt);
      const desiredFov = this.computeResponsiveFov(this.targetFov, this.camera.aspect);
      this.camera.position.lerp(_targetCamPos, alpha);
      this.controls.target.lerp(_targetLookAt, alpha);
      this.camera.fov = dampValue(this.camera.fov, desiredFov, 6.5, dt);
      this.camera.updateProjectionMatrix();

      const posDist = this.camera.position.distanceTo(_targetCamPos);
      const tgtDist = this.controls.target.distanceTo(_targetLookAt);
      if (
        posDist < 0.015 &&
        tgtDist < 0.015 &&
        Math.abs(this.camera.fov - desiredFov) < 0.08
      ) {
        this.camera.position.copy(_targetCamPos);
        this.controls.target.copy(_targetLookAt);
        this.camera.fov = desiredFov;
        this.camera.updateProjectionMatrix();
        this.cameraAnimating = false;
      } else {
        stillActive = true;
      }
    }

    return stillActive;
  }

  public requestRender(): void {
    if (this.disposed) return;
    if (this.renderBusy) {
      this.renderDirty = true;
      return;
    }
    this.renderBusy = true;

    this.frameId = window.requestAnimationFrame((now) => {
      if (this.disposed) return;
      this.renderDirty = false;
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTickMs) / 1000));
      this.lastTickMs = now;

      const animActive = this.stepAnimations(dt);
      const dampingChanged = this.controls.update();
      this.applyCameraShakeOffset();
      this.renderFrame();
      this.clearCameraShakeOffset();

      const done = () => {
        this.renderBusy = false;
        if (this.disposed) return;
        if (this.renderDirty || animActive || (!this.isSoftwareGl && dampingChanged)) {
          this.requestRender();
        }
      };

      if (this.isSoftwareGl) {
        this.afterDraw(done);
      } else {
        done();
      }
    });
  }

  public dispose(): void {
    this.disposed = true;
    delete window.__bmwCrashTest;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.controls.dispose();

    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLostHandler);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestoredHandler);

    this.jbeamVisualizer.dispose();
    this.crashEffects.dispose();
    this.crashAudio.dispose();
    this.gpuSkin.dispose();
    this.opponentGpuSkin.dispose();

    for (const entry of this.gltfEntries.values()) {
      entry.rig.dispose();
    }
    this.gltfEntries.clear();
    for (const entry of this.opponentEntries.values()) {
      entry.rig.dispose();
    }
    this.opponentEntries.clear();

    this.studio.dispose();
    this.materials.dispose();
    this.opponentMaterials.dispose();
    this.textures.dispose();
    this.envRenderTarget.dispose();
    this.renderer.dispose();

    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

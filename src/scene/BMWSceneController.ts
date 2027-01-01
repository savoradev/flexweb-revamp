import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  BMW_DIMS,
  CAR_MODELS,
  CRASH_EXTENSION_SPEC,
  CaliperId,
  CameraPresetId,
  CarModelId,
  DEFAULT_SUSPENSION_TUNING,
  GRID_MAP_SPEC,
  GraphicsQualityId,
  ImpactType,
  PERMANENT_OBSTACLE_LANES,
  PaintId,
  ResolutionScaleId,
  ShowroomState,
  StudioId,
  SuspensionTuning,
  WeatherId,
  ZONE_ENTRIES,
  ZoneId,
  getCaliperFinish,
  getCameraPreset,
  getCarModel,
  getPaintFinish,
  getStudioTheme,
  isCrashExtensionType,
} from './carConfig';
import { dampValue } from './carMath';
import { createProceduralTextures } from './textures';
import { createCarMaterials } from './materials';
import {
  bakeSeamlessCloudTexture,
  buildAutomotiveStudio,
  createAutomotiveStudioEnvironment,
} from './buildStudio';
import { buildForestMap } from './buildForest';
import { CrashDummySim, type DummyAnchors } from './crashDummy';
import { CrashDummyMesh } from './crashDummyMesh';
import { forestGroundHeightAt, forestRoadToWorld, forestSpawnFor, forestSurfaceGripAt, queryForestRoad, type ForestVariant } from './forestLayout';
import { ExternalObstacle, SmartTrafficManager } from './trafficAI';
import { TrafficCarRenderer } from './trafficRenderer';
import { GpuRainSystem } from './rainSystem';
import {
  GpuSnowSystem,
  SnowSpraySystem,
  SnowTrackRibbons,
  SNOW_CAR_MELT_SEC,
  SNOW_CAR_RISE_SEC,
  SNOW_GROUND_MELT_SEC,
  SNOW_GROUND_RISE_SEC,
  snowGripForAmount,
  snowRollingForAmount,
  stepAccumulation,
} from './snowSystem';
import {
  nextWiperMode,
  wiperAngle01,
  wiperDrive,
  type WiperMode,
} from './wiperSystem';
import {
  ATMOSPHERE_TRANSITION_SEC,
  AtmosphereBlender,
} from './atmosphereTransition';
import { StradaGradePipeline } from './stradaGrade';
import {
  ActiveSpoilerController,
  spoilerAero,
  type SpoilerMode,
} from './activeSpoiler';
import { clarityForQuality, photorealGradeParams } from './photorealGrade';
import {
  AUTO_RESOLUTION_FLOOR,
  adaptiveAdjustIntervalMs,
  msaaSamplesForQuality,
  nextAdaptivePixelRatio,
  nextAutoTier,
  nextFrameEmaMs,
} from './adaptiveResolution';
import { PerfOverlay, type PerfSnapshot } from './perfOverlay';
import {
  computeChaseCameraRig,
  computeHighSpeedRoadShake,
  computeOnboardSpeedFov,
  computeRealTimeFrameDt,
} from './speedSense';
import {
  chaseDriftCamera,
  gradeDriftAmount,
  speedBlurAmount,
} from './driftRealism';
import {
  BreakGroupEvent,
  CrashTelemetry,
  DrivingControls,
  MdbTrolleyState,
  OBSTACLE_SPEC,
  OffsetLowTrolleyState,
  OffsetLowWallState,
  SoftBodyCarPhysics,
  sampleWorldGroundHeight,
} from './softBodyPhysics';
import { CrashAudioEngine, type EngineAudioState } from './crashAudio';
import {
  GrabVec3,
  applyGrabberForce,
  clampGrabTarget,
  pickNodeAlongRay,
} from './nodeGrabber';
import {
  MAX_THROWABLES,
  ThrowableBody,
  ThrowableKind,
  createThrowable,
  stepThrowables,
  throwSpeedForPower,
} from './throwables';
import { ThrowableMeshFactory } from './throwableMeshes';
import {
  ReplayRingBuffer,
  REPLAY_DAMAGE_OFFSET,
  REPLAY_MAX_TRAFFIC,
  REPLAY_SAMPLE_HZ,
  REPLAY_TRAFFIC_STRIDE,
  REPLAY_VISUAL_STRIDE,
  REPLAY_WHEEL_OFFSET,
  REPLAY_WHEEL_STRIDE,
} from './replayBuffer';
import {
  ReplayCamBasis,
  ReplayCamVec,
  rigidReplayOnboardCamera,
  translateReplayOrbitCamera,
} from './replayCamera';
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
import { computeArchSafeWheelPose, computeVisualWheelY } from './wheelFitment';
import { stepHoodDynamics } from './hoodPanel';
import {
  applyGroundCoulombFriction,
  CarHullObb,
  resolveCarHullPushOut,
  resolvePoleCylinderBounce,
} from './debrisGrounding';

/** Hood showcase opening angle (~53 deg, gas-strut pose). */
const HOOD_OPEN_ANGLE_RAD = 0.92;
const TRUNK_OPEN_ANGLE_RAD = 0.85;
const _targetCamPos = new THREE.Vector3();
const _targetLookAt = new THREE.Vector3();
const _wheelBasisX = new THREE.Vector3();
const _wheelBasisY = new THREE.Vector3();
const _wheelBasisZ = new THREE.Vector3();
const _wheelRotMat = new THREE.Matrix4();
const _wheelBaseQuat = new THREE.Quaternion();
const _wheelLocalQuat = new THREE.Quaternion();
const _wheelLocalEuler = new THREE.Euler(0, 0, 0, 'YXZ');

/** Corona sprite pose; module-level so updateVehicleLighting allocates nothing. */
function setHaloSprite(sp: THREE.Sprite, opacity: number, scale: number): void {
  sp.visible = opacity > 0.01;
  (sp.material as THREE.SpriteMaterial).opacity = Math.min(0.55, opacity);
  sp.scale.set(scale, scale, 1);
}

function setStreakMesh(mesh: THREE.Mesh, opacity: number, hasCar: boolean): void {
  mesh.visible = opacity > 0.01 && hasCar;
  (mesh.material as THREE.MeshBasicMaterial).opacity = Math.min(0.38, opacity);
}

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
    /** Perf instrumentation: F9 / ?perf=1 overlay + programmatic stats. */
    __perf?: {
      stats: () => PerfSnapshot;
      snapshot: () => PerfSnapshot;
      reset: () => void;
      toggle: () => boolean;
    };
    __bmwCrashTest?: {
      launchCrash: (
        speedKmh: number,
        startDistFromWallM?: number,
        impactType?: ImpactType
      ) => void;
      startFreeDrive: () => void;
      teleportToZone: (zone: ZoneId) => void;
      setDrivingControls: (ctrl: Partial<DrivingControls>) => void;
      resetCrash: () => void;
      stepSim: (steps: number, dt?: number) => CrashTelemetry;
      getTelemetry: () => CrashTelemetry;
      getOffsetLowTrolleyState: () => OffsetLowTrolleyState;
      getSideLowTrolleyState: () => MdbTrolleyState;
      getOffsetLowWallState: () => OffsetLowWallState;
      setCamera: (preset: CameraPresetId) => void;
      setShowJBeam: (visible: boolean) => void;
      setGrabberMode: (on: boolean) => boolean;
      getGrabberState: () => { mode: boolean; hoverNodeId: number; grabbedNodeId: number };
      throwObject: (kind: ThrowableKind, power01: number) => boolean;
      dropObject: (kind: ThrowableKind) => boolean;
      clearThrowables: () => void;
      getThrowablesState: () => Array<{
        kind: ThrowableKind;
        x: number; y: number; z: number;
        speed: number;
        sleeping: boolean;
      }>;
      setSlowMo: (scale: number) => void;
      setImpactType: (type: ImpactType) => void;
      setCarModel: (id: CarModelId) => void;
      spawnVehicle: (id: CarModelId) => Promise<void>;
      selectVehicle: (id: string) => void;
      setSuspensionTuning: (tuning: Partial<SuspensionTuning>) => void;
      getVehicles: () => SpawnedVehicleInfo[];
      isGltfReady: () => boolean;
      isOpponentReady: () => boolean;
      preloadOpponent: () => Promise<void>;
      getOpponentTelemetry: () => CrashTelemetry;
      getActiveCarModel: () => CarModelId;
      getDeformationStats: () => DeformationStats;
      getPerfStats: () => PerfStats;
      getTrafficCount: () => number;
      getTrafficAudit: () => ReturnType<TrafficCarRenderer['getAudit']>;
      getTrafficState: () => Array<{
        id: number; modelId: CarModelId; x: number; y: number; z: number;
        speed: number; dir: number; corridorIndex: number;
        splineS: number; splineLateral: number; yaw: number;
        braking: boolean; hazardsOn: boolean; crashed: boolean;
        signalLeft: boolean; signalRight: boolean; steerDeg: number;
      }>;
      /** Deterministically pose one traffic car near the player (verification captures). */
      stageTrafficCar: (
        pose: 'oncoming' | 'ahead' | 'side',
        aheadM?: number
      ) => boolean;
      setTrafficEnabled: (enabled: boolean) => void;
      getMapMode: () => 'grid' | 'forest' | 'forest-mist';
      setSeatbelt: (on: boolean) => void;
      getDummyState: () => {
        mode: string; beltOn: boolean; loaded: boolean; lastDeltaV: number;
        head: { x: number; y: number; z: number };
        handL: { x: number; y: number; z: number };
        handR: { x: number; y: number; z: number };
        pelvis: { x: number; y: number; z: number };
      };
      getPlayerPos: () => { x: number; z: number };
      getVehicleStateSnapshot: () => {
        carModel: CarModelId;
        paintId: PaintId;
        paintHex: string;
        materialPaintHex: string;
        doorsOpen: boolean;
        doorAngleRad: number;
        hoodOpen: boolean;
        hoodAngleRad: number;
        trunkOpen: boolean;
        trunkAngleRad: number;
        detachedMeshCount: number;
        detachedAnchorCount: number;
        detachedWheelCount: number;
        activeDebrisCount: number;
        gpuSkinActive: boolean;
      };
      getDebrisGroundReport: () => {
        detachedParts: Array<{ group: string; minY: number; active: boolean }>;
        detachedAnchorMinYs: number[];
        detachedWheelMinYs: number[];
        shards: { activeShards: number; unsettledShards: number; maxShardY: number; minShardY: number };
      };
      setSteerDeg: (deg: number) => void;
      setWeather: (weather: WeatherId) => void;
      /** Deterministically advance atmosphere + snow accumulation (verification). */
      stepAtmosphereSeconds: (seconds: number) => void;
      getWiperState: () => {
        mode: WiperMode;
        angle01: number;
        bounds: { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } | null;
        pivotXs: [number, number] | null;
        tipRadii: [number, number] | null;
      };
      /** Deterministically pose the wipers (verification captures). */
      setWiperAngle01: (angle01: number) => void;
      getSpoilerState: () => {
        mode: SpoilerMode;
        lift01: number;
        angleDeg: number;
        downforceN: number;
        dragN: number;
        hasRig: boolean;
      };
      /** Deterministically pose the active wing (verification captures). */
      setSpoilerMode: (mode: SpoilerMode | 'auto') => void;
      /** Deterministically pose the hood 0=closed..1=open (captures). */
      setHoodOpen01: (open01: number) => void;
      /** Deterministic free camera pose in car-local metres (captures). */
      setDebugCameraPose: (
        px: number, py: number, pz: number,
        tx: number, ty: number, tz: number,
        fov?: number
      ) => void;
      /** Procedural detail + renderer draw stats (budget verification). */
      getDetailStats: () => {
        detail: import('./muscleDemonDetail').MuscleDetailStats | null;
        hoodHinge: { y: number; z: number } | null;
        hoodAngleRad: number;
        renderCalls: number;
        renderTriangles: number;
      };
      getSnowState: () => {
        weather: WeatherId;
        density: number;
        ground: number;
        car: number;
        dirt: number;
        grip: number;
      };
    };
  }
}

export interface SpawnedVehicleInfo {
  id: string;
  index: number;
  modelId: CarModelId;
  paintId: PaintId;
  caliperId: CaliperId;
  label: string;
  paintHex: string;
  isActive: boolean;
}

interface MountedCarEntry {
  rig: AdaptedCarRig;
  deformer: CarMeshDeformer;
  rigidAnchors: RigidAnchorSystem;
}

interface FleetVehicle {
  id: string;
  index: number;
  modelId: CarModelId;
  paintId: PaintId;
  caliperId: CaliperId;
  materials: ReturnType<typeof createCarMaterials>;
  physics: SoftBodyCarPhysics;
  gpuSkin: JBeamGpuSkinningState;
  entries: Map<CarModelId, MountedCarEntry>;
  activeEntry: MountedCarEntry | null;
  autoHazards: boolean;
  suspension: SuspensionTuning;
}

export class BMWSceneController {
  private container: HTMLElement;
  private isSoftwareGl: boolean;
  private maxAniso: number;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private cloudRenderTarget: THREE.WebGLRenderTarget;
  private envRenderTarget: THREE.WebGLRenderTarget;
  private envRenderTargetCache = new Map<string, THREE.WebGLRenderTarget>();
  private appliedAnisotropy = 0;

  private textures: ReturnType<typeof createProceduralTextures>;
  private materials: ReturnType<typeof createCarMaterials>;
  private opponentMaterials: ReturnType<typeof createCarMaterials>;
  private studio: ReturnType<typeof buildAutomotiveStudio>;

  private gltfEntries = new Map<CarModelId, MountedCarEntry>();
  private gltfLoadingPromises = new Map<string, Promise<void>>();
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
  private readonly wheelShadowScratch: Array<{
    x: number;
    z: number;
    yaw: number;
    radius: number;
    grounded: boolean;
  }> = [
    { x: 0, z: 0, yaw: 0, radius: 0.34, grounded: true },
    { x: 0, z: 0, yaw: 0, radius: 0.34, grounded: true },
    { x: 0, z: 0, yaw: 0, radius: 0.34, grounded: true },
    { x: 0, z: 0, yaw: 0, radius: 0.34, grounded: true },
  ];

  // Real physical vehicle lighting rig (dual headlight beams + vivid crimson taillight spill + lens coronas)
  private vehicleLightGroup: THREE.Group;
  private headlightSpotL: THREE.SpotLight;
  private headlightSpotR: THREE.SpotLight;
  private taillightGlowLight: THREE.SpotLight;
  private headlightSpriteL: THREE.Sprite;
  private headlightSpriteR: THREE.Sprite;
  private taillightSpriteL: THREE.Sprite;
  private taillightSpriteR: THREE.Sprite;
  // DRFT wet-road light streaks: 2 additive ground planes (head/tail)
  private headlightStreak: THREE.Mesh;
  private taillightStreak: THREE.Mesh;
  private vehicleLightTextures: THREE.Texture[] = [];
  private vehicleLightMaterials: THREE.Material[] = [];

  private state: ShowroomState;
  private impactType: ImpactType = 'full';
  private currentDoorAngle = 0;
  private currentHoodAngle = 0;
  private hoodAngVel = 0;
  private hoodDynamicsTime = 0;
  // Trunk pose invariant (2026-12-29, spare "invisible" on Mac):
  // state.trunkOpen, currentTrunkAngle and the lid meshes must agree.
  // The trunk was omitted from every transient-pose reset the hood/
  // doors get, while deformer.reset() restores the lid meshes closed
  // — after a car switch / repair / crash run the stale angle already
  // equalled the open target, so the damping loop never called
  // applyTrunkPose and the first T opening was a no-op (lid stayed
  // shut over the spare; a crash popping the lid made it appear).
  // Every reset below therefore resets the trunk beside the hood.
  private currentTrunkAngle = 0;
  private hoodPoseFrozen = false;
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
  // drft_realism chase framing (smoothed): banking/offset/FOV kick.
  private driftCamBankDeg = 0;
  private driftCamOffsetM = 0;
  private driftCamFovKick = 0;
  private driftGradeAmount = 0;
  private prevFollowX = 0;
  private prevFollowY = 0.65;
  private prevFollowZ = 0;
  private hasPrevFollow = false;
  private showJBeam = false;
  // Node grabber (BeamNG-style): drag a cage node with a capped spring.
  private grabberMode = false;
  private grabberHoverNodeId = -1;
  private grabberNodeId = -1;
  private grabberTarget: GrabVec3 = { x: 0, y: 0, z: 0 };
  private grabberStart: GrabVec3 = { x: 0, y: 0, z: 0 };
  private grabberPlanePoint = new THREE.Vector3();
  private grabberPlaneNormal = new THREE.Vector3(0, 0, 1);
  private grabberGroup: THREE.Group | null = null;
  private grabberNodePositions: Float32Array | null = null;
  private grabberNodeColors: Float32Array | null = null;
  private grabberPointsGeo: THREE.BufferGeometry | null = null;
  private grabberHighlight: THREE.Mesh | null = null;
  private grabberTargetMarker: THREE.Mesh | null = null;
  private grabberLineGeo: THREE.BufferGeometry | null = null;
  private grabberLinePositions = new Float32Array(6);
  public onGrabberModeChange?: (on: boolean) => void;
  private readonly onGrabberPointerDown = (e: PointerEvent) => this.handleGrabberPointerDown(e);
  private readonly onGrabberPointerMove = (e: PointerEvent) => this.handleGrabberPointerMove(e);
  private readonly onGrabberPointerUp = (e: PointerEvent) => this.handleGrabberPointerUp(e);
  // Throwable PBR props (wheel/rock/barrel/crate/cone).
  private throwableFactory = new ThrowableMeshFactory();
  private throwableGroup: THREE.Group | null = null;
  private throwableEntries: Array<{ body: ThrowableBody; mesh: THREE.Group }> = [];
  private throwableSoundCooldownSec = 0;
  private throwableSpawnCount = 0;
  private hazardClock = 0;
  private autoHazardsTriggered = false;
  private autoHazardsDismissed = false;
  private suppressManualHazards = false;
  private fleet: FleetVehicle[] = [];
  private readonly extraShadowCache = new WeakMap<
    FleetVehicle,
    { slot: number; x: number; z: number; crush: number; lift: number; yaw: number }
  >();
  private activeVehicleId = 'car-1';
  private nextVehicleSeq = 1;
  private spawningVehicle = false;
  private onTelemetry?: (telemetry: CrashTelemetry) => void;
  private onModelLoading?: (loading: boolean) => void;
  private onVehiclesChange?: (vehicles: SpawnedVehicleInfo[]) => void;
  private onSuspensionChange?: (tuning: SuspensionTuning) => void;
  private lastTelemetryEmitMs = 0;
  private hudVisible = true;
  private graphicsQuality: GraphicsQualityId = 'auto';
  private gradePipeline: StradaGradePipeline | null = null;
  private postEnabled = true;
  private resolutionScale: ResolutionScaleId = 'auto';
  private maxPixelRatio = 1.25;
  private currentPixelRatio = 1.25;
  private emaFrameMs = 16.6;
  private lastDprAdjustMs = 0;
  // Perf instrumentation (F9 / ?perf=1, window.__perf). Draw stats are
  // captured around renderFrame with info.autoReset off, so composer
  // passes + shadow map are summed instead of only the final grade pass.
  private perfOverlay: PerfOverlay;
  private lastDrawCalls = 0;
  private lastTriangles = 0;
  private lastSimDtMs = 0;
  private lastRawFrameMs = 16.6;
  // Section decomposition EMAs (iteration 3): where the frame ms go.
  private emaCpuStepMs = 0;
  private emaPhysicsMs = 0;
  private emaRenderSubmitMs = 0;
  private emaGpuMs = -1;
  private physicsMsThisFrame = 0;
  private gpuTimerExt: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null | undefined;
  private gpuTimerQueries: WebGLQuery[] = [];
  /** True when the previous RAF callback immediately queued this one
   *  (continuous animation), as opposed to an on-demand render after
   *  an idle gap. Only continuous frames feed the adaptive EMA, so a
   *  parked showroom cannot poison it, while genuinely dilated
   *  driving frames (>= 120 ms) finally count. */
  private rafChainContinuous = false;
  // Idle fetch-only preload of the other garage cars (see
  // scheduleIdleCarPreload): one AbortController for the whole queue.
  private preloadAbort: AbortController | null = null;
  private preloadStarted = false;
  // Per-frame scratch objects (zero allocation in stepAnimations).
  private readonly trafficPlayerObstacle: ExternalObstacle = {
    x: 0, z: 0, vx: 0, vz: 0, length: 0, width: 0,
  };
  private readonly trafficObstaclePool: ExternalObstacle[] = [];
  private readonly engineAudioScratch: EngineAudioState = {
    rpm: 0, throttle: 0, speedKmh: 0, boostBar: 0, tireSlip: 0,
    driftAngleDeg: 0, snowAmount: 0, engineSmoke: 0, slowMoScale: 1,
    active: false,
  };
  private shadowDirty = true;
  private shadowFrameParity = false;
  private shadowFrameCounter = 0;
  private autoTier = 0;
  private autoTierSinceMs = 0;

  private frameId = 0;
  private renderBusy = false;
  private renderDirty = false;
  private lastTickMs = 0;
  private disposed = false;

  private resizeObserver: ResizeObserver;
  private onContextLostHandler: (e: Event) => void;
  private onContextRestoredHandler: () => void;

  private readonly mapMode: 'grid' | 'forest' | 'forest-mist';
  // Crash dummy (Hugo 2027-01-01): sim + segmented mesh, belt state.
  private readonly dummySim = new CrashDummySim();
  private dummyMesh: CrashDummyMesh | null = null;
  private dummyPrevCabin: { x: number; y: number; z: number } | null = null;
  private dummyLastUpdateMs = 0;
  private dummyReplay: Array<{ t: number; joints: Float32Array }> = [];
  private readonly rainSystem: GpuRainSystem;
  private readonly snowSystem: GpuSnowSystem;
  private readonly snowSpray: SnowSpraySystem;
  private readonly snowTracks: SnowTrackRibbons;
  private readonly trafficSnowTracks: SnowTrackRibbons;
  // Generic-cars traffic, Forest Highway/Mist only (Hugo 2027-01-01:
  // "Remet le traffic"; never on Grid).
  private trafficManager: SmartTrafficManager | null = null;
  private trafficRenderer: TrafficCarRenderer | null = null;
  private trafficEnabled = true;
  private trafficClockSec = 0;
  private trafficCollisionCooldown = 0;
  private trafficPoseFrozen = false;
  private readonly trafficExtraObstacles: ExternalObstacle[] = [];
  private weather: WeatherId = 'clear';
  // Animated weather/day-night transition (controller side, stepped in
  // sync with the map rig's blender: same duration/easing). Registered
  // vars below are the DISPLAYED values; applyAtmosphereTargets writes
  // the logical targets inside blender.begin's capture.
  private readonly atmosphere = new AtmosphereBlender();
  private atmoSaturation = 0.92;
  private atmoGradeStrength = 1.0;
  private atmoRainDensity = 0;
  private atmoWetAmount = 0;
  private atmoPhotoAmount = 0.5;
  private atmoWarmAmount = 0.2;
  private atmoNightAmount = 0;
  private atmoGrainAmount = 0.0022;
  private atmoSnowDensity = 0;
  // Snow accumulation (slower than the 2.8 s sky transition): ground
  // cover ~52 s to full / ~75 s melt, car cover ~35 s / ~50 s, slush
  // dirt builds while driving in snow and fades slowly out of it.
  private snowGroundAmount = 0;
  private snowCarAmount = 0;
  private snowDirtAmount = 0;
  // Last amounts actually pushed to the rig/car shaders. Compared
  // against the INTEGRATED amount (not the per-frame delta): the old
  // per-frame delta gate (>0.0004) never fired at >=60 fps for the
  // ground (1/52 s rise = 0.00032/frame at 60, 0.00016 at 120), so
  // the ground shader and snow grip never received the accumulation
  // on a fast Mac — snow fell but nothing whitened.
  private appliedSnowGround = -1;
  private appliedSnowCar = -1;
  private appliedSnowDirt = -1;
  private appliedSnowGrip = 1;
  private atmoHeadlightBoost = 0.45;
  private atmoTailLightBoost = 0.35;
  // Crash replay: ring buffer of cage nodes + traffic, recorded live,
  // played back without touching live physics (snapshot/restore).
  private replayBuffer: ReplayRingBuffer | null = null;
  private replayRecordClockSec = 0;
  private replayRecordAccSec = 0;
  private replayActive = false;
  private replayTimeSec = 0;
  private replayNodeScratch: Float32Array | null = null;
  private replayTrafficScratch = new Float32Array(REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE);
  private replayRecordTrafficScratch = new Float32Array(
    REPLAY_MAX_TRAFFIC * REPLAY_TRAFFIC_STRIDE
  );
  private liveNodeSnapshot: Float32Array | null = null;
  private liveTrafficSnapshot = new Map<
    number,
    { x: number; y: number; z: number; yaw: number; pitchRad: number; rollRad: number; hazardsOn: boolean }
  >();
  private replayOrderScratch: number[] = [];
  private replayVisualScratch = new Float32Array(REPLAY_VISUAL_STRIDE);
  private replayRecordVisualScratch = new Float32Array(REPLAY_VISUAL_STRIDE);
  private replayNodeStateScratch: Float32Array | null = null;
  private replayRecordNodeStateScratch: Float32Array | null = null;
  private liveVisualSnapshot = new Float32Array(REPLAY_VISUAL_STRIDE);
  private liveDebrisSnapshot: { matrices: Float32Array[]; visible: boolean[] } | null = null;
  private replayEndTimeSec = 0;
  // Once a crash settles, recording freezes (after a short tail) so the
  // approach stays in the buffer however long Hugo waits before pressing
  // Replay; driving away again starts a fresh recording segment.
  private replayFrozen = false;
  private replaySettleSec = 0;
  // Free camera during playback: once Hugo drags / zooms / pans (mouse
  // or touch, via OrbitControls 'start'), the default chase/onboard
  // framing stops being rewritten every frame and his chosen offset
  // follows the replayed car instead (see replayCamera.ts). Picking a
  // camera preset (C cycle / HUD buttons) hands control back to the
  // default framing of that preset.
  private replayCamUserControlled = false;
  private replayCamHasPrev = false;
  private readonly replayCamPrevAnchor: ReplayCamVec = { x: 0, y: 0.65, z: 0 };
  private readonly replayCamAnchor: ReplayCamVec = { x: 0, y: 0.65, z: 0 };
  private readonly replayCamPrevBasis: ReplayCamBasis = {
    rx: 1, ry: 0, rz: 0, ux: 0, uy: 1, uz: 0, fx: 0, fy: 0, fz: 1,
  };
  private liveUserOrbitedSnapshot = false;
  /** Camera preset before replay forced the external default framing. */
  private liveCameraSnapshot: CameraPresetId = 'chase';
  public onReplayStateChange?: (active: boolean, availableSec: number) => void;
  private rainElapsedSec = 0;
  // Windshield wipers: auto in rain/snow, Y cycles auto->on->off.
  private wiperMode: WiperMode = 'auto';
  private wiperPhase = 0;
  private wiperAngle = 0;
  private wiperPrevAngle = 0;
  private wiperPrevTimer = 0;
  private wiperClearAmount = 0;
  private wiperLastDwell = 0;
  private wiperLastArc = 1;
  private wiperPoseFrozen = false;
  // Active rear wing (Apex Hyper GT): state machine + measured aero.
  private spoiler = new ActiveSpoilerController();
  private spoilerPoseFrozen = false;
  private spoilerPrevSpeedKmh = 0;
  private spoilerAeroNow = { downforceN: 0, dragN: 0 };

  constructor(
    container: HTMLElement,
    initialState: ShowroomState,
    onError?: (msg: string) => void,
    onTelemetry?: (telemetry: CrashTelemetry) => void,
    onModelLoading?: (loading: boolean) => void,
    onVehiclesChange?: (vehicles: SpawnedVehicleInfo[]) => void,
    onSuspensionChange?: (tuning: SuspensionTuning) => void,
    mapMode: 'grid' | 'forest' | 'forest-mist' = 'grid'
  ) {
    this.mapMode = mapMode;
    this.container = container;
    this.state = { ...initialState };
    this.activeModelId = initialState.carModel;
    this.desiredModelId = initialState.carModel;
    this.onTelemetry = onTelemetry;
    this.onModelLoading = onModelLoading;
    this.onVehiclesChange = onVehiclesChange;
    this.onSuspensionChange = onSuspensionChange;
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      stencil: false,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.maxPixelRatio = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 1.0);
    this.currentPixelRatio = this.maxPixelRatio;
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.setAttribute('data-testid', 'bmw-canvas');
    container.appendChild(this.renderer.domElement);
    this.perfOverlay = new PerfOverlay(container, () => ({
      resolutionPct: this.currentPixelRatio * 100,
      targetResolutionPct: this.maxPixelRatio * 100,
      drawCalls: this.lastDrawCalls,
      triangles: this.lastTriangles,
      physicsPhase: this.physics ? this.physics.phase : 'boot',
      emaFrameMs: this.emaFrameMs,
      simDtMs: this.lastSimDtMs,
      timeScale:
        this.lastRawFrameMs > 0 ? this.lastSimDtMs / this.lastRawFrameMs : 1,
      cpuStepMs: this.emaCpuStepMs,
      physicsMs: this.emaPhysicsMs,
      renderSubmitMs: this.emaRenderSubmitMs,
      gpuMs: this.emaGpuMs,
      canvasW: this.renderer.domElement.width,
      canvasH: this.renderer.domElement.height,
    }));
    window.__perf = {
      stats: () => this.perfOverlay.snapshot(),
      snapshot: () => this.perfOverlay.snapshot(),
      reset: () => this.perfOverlay.reset(),
      toggle: () => this.perfOverlay.toggle(),
    };

    this.scene = new THREE.Scene();
    // Identity root: matrixAutoUpdate would mark the whole graph
    // matrixWorldNeedsUpdate every frame, forcing a world-matrix
    // multiply for every node (thousands, incl. hidden traffic
    // clones). With it off, only subtrees whose ancestor actually
    // moved recompute; static map chunks are frozen at build time
    // (freezeStaticSubtree) and cost a traversal check only.
    this.scene.matrixAutoUpdate = false;

    // 8x AF baseline (auto/high): road markings stay crisp at grazing angles.
    // applyQualityAndResolution retunes existing textures per tier (2/4/8/16).
    this.maxAniso = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());

    // One-time GPU bake (<3ms) of seamless 1024x1024 volumetric cumulus/cirrus atlas shared by BOTH skybox & PMREM reflections!
    this.cloudRenderTarget = bakeSeamlessCloudTexture(this.renderer, this.maxAniso);

    // High-contrast outdoor sky + sunlit clouds + dark-tarmac horizon PMREM reflections (cached per theme -> 0ms Day/Night switch!)
    const envVariant = this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 'forest' : 'grid';
    this.envRenderTarget = createAutomotiveStudioEnvironment(
      this.renderer,
      initialState.studio,
      this.cloudRenderTarget.texture,
      envVariant
    );
    this.envRenderTargetCache.set(
      `${envVariant}:${initialState.studio}`,
      this.envRenderTarget
    );
    // Pre-cache the opposite primary lighting mode (daylight <-> midnight) once at startup on GPU so first Day/Night click is 0ms!
    if (!this.isSoftwareGl) {
      const altStudio: StudioId = initialState.studio === 'midnight' ? 'daylight' : 'midnight';
      this.envRenderTargetCache.set(
        `${envVariant}:${altStudio}`,
        createAutomotiveStudioEnvironment(
          this.renderer,
          altStudio,
          this.cloudRenderTarget.texture,
          envVariant
        )
      );
    }
    this.scene.environment = this.envRenderTarget.texture;

    const startPreset = getCameraPreset(initialState.camera);
    const aspect = width / height;
    this.targetFov = startPreset.fov;
    this.camera = new THREE.PerspectiveCamera(
      this.computeResponsiveFov(startPreset.fov, aspect),
      aspect,
      0.1,
      // Giant Downhill (420 m face, 950 m descent): far plane must
      // reach the valley/mountains; other maps keep 650 (depth precision).
      this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 2400 : 650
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
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.renderer.domElement.style.touchAction = 'none';
    this.controls.update();

    this.controls.addEventListener('start', () => {
      this.cameraAnimating = false;
      if (this.physics.phase !== 'idle') {
        this.userOrbitedDuringCrash = true;
      }
      // Drag, wheel zoom and touch all funnel through OrbitControls
      // 'start': grabbing the camera during a replay switches playback
      // to the free follow so the chosen angle is never overwritten.
      if (this.replayActive) {
        this.replayCamUserControlled = true;
      }
    });
    this.controls.addEventListener('change', () => {
      this.requestRender();
    });

    // STRADA-style final grade + soft bloom (see stradaGrade.ts). Quality
    // gating happens in applyQualityAndResolution: 'low' renders direct,
    // software GL / medium run grade-only without bloom.
    this.gradePipeline = new StradaGradePipeline(
      this.renderer,
      this.scene,
      this.camera,
      width,
      height
    );
    this.gradePipeline.setPixelRatio(this.currentPixelRatio);
    this.gradePipeline.setBloomEnabled(!this.isSoftwareGl);
    this.gradePipeline.setStrength(initialState.studio === 'daylight' ? 1.0 : 0.8); // night grade carries lifted blacks
    const photoInit = photorealGradeParams(initialState.studio, 'clear', this.mapMode);
    this.atmoPhotoAmount = photoInit.photo;
    this.atmoWarmAmount = photoInit.warm;
    this.atmoNightAmount = photoInit.night;
    this.atmoGrainAmount = photoInit.grain;
    this.atmoSaturation = photoInit.saturation;
    this.gradePipeline.setPhoto(this.atmoPhotoAmount);
    this.gradePipeline.setSaturation(this.atmoSaturation);
    this.gradePipeline.setPhotoreal(this.atmoWarmAmount, this.atmoNightAmount, this.atmoGrainAmount);

    // Build textures, PBR materials (primary + 2nd BMW opponent), 100m Grid Map & Euro NCAP/IIHS Barriers
    this.textures = createProceduralTextures(this.maxAniso);
    this.materials = createCarMaterials(this.textures);
    this.materials.setFrontSignalSwitchback(
      getCarModel(initialState.carModel).frontSignal
    );
    this.opponentMaterials = createCarMaterials(this.textures);
    // Hugo 2026-12-31: Grid + Forest Highway/Mist only (City removed
    // 2027-01-01 at his request).
    this.studio =
      this.mapMode === 'forest' || this.mapMode === 'forest-mist'
        ? buildForestMap(
            this.scene,
            this.textures,
            this.isSoftwareGl,
            this.maxAniso,
            this.cloudRenderTarget.texture,
            this.mapMode === 'forest-mist' ? 'mist' : 'golden'
          )
        : buildAutomotiveStudio(
            this.scene,
            this.textures,
            this.isSoftwareGl,
            this.maxAniso,
            this.cloudRenderTarget.texture
          );

    // Build Soft-Body Physics (primary vehicle + 2nd vehicle for Car-to-Car crashes!)
    this.physics = new SoftBodyCarPhysics();
    if (this.mapMode === 'forest' || this.mapMode === 'forest-mist') {
      const variant: ForestVariant = this.mapMode === 'forest-mist' ? 'mist' : 'golden';
      this.physics.setForestMapMode(true, variant);
      this.physics.startFreeDrive();
      this.state.camera = 'chase';
      const fSpawn = forestSpawnFor(variant);
      const fwdX = Math.sin(fSpawn.yaw);
      const fwdZ = Math.cos(fSpawn.yaw);
      this.chaseDirX = fwdX;
      this.chaseDirZ = fwdZ;
      this.camera.position.set(fSpawn.x - fwdX * 6.5, fSpawn.y + 2.25, fSpawn.z - fwdZ * 6.5);
      this.controls.target.set(fSpawn.x + fwdX * 4.5, fSpawn.y + 0.95, fSpawn.z + fwdZ * 4.5);
      this.controls.update();
    } else {
      this.physics.enableWorldObstacles = true;
    }
    // Crash dummy in every car/map.
    this.dummyMesh = new CrashDummyMesh();
    this.scene.add(this.dummyMesh.group);

    // Generic-cars traffic on Forest Highway + Forest Mist only
    // (Hugo 2027-01-01). 14 cars (7 per direction) on the 2,812 m
    // loop; software-GL captures run a lighter fleet. Renderer culls
    // past 520 m (LOD tiers near/mid/far inside that).
    if (this.mapMode === 'forest' || this.mapMode === 'forest-mist') {
      const count = this.isSoftwareGl ? 10 : 14;
      this.trafficManager = new SmartTrafficManager(this.mapMode, count);
      this.trafficRenderer = new TrafficCarRenderer(this.scene, this.textures.contactShadow);
      this.trafficRenderer.setNightMode(initialState.studio !== 'daylight');
      this.trafficRenderer.sync(this.trafficManager.agents, 0, this.camera.position.x, this.camera.position.z, 520);
    }

    this.gpuSkin = new JBeamGpuSkinningState(
      this.physics.nodes.length,
      this.physics.getNodeRestPositions()
    );
    this.opponentPhysics = new SoftBodyCarPhysics();
    this.opponentGpuSkin = new JBeamGpuSkinningState(
      this.opponentPhysics.nodes.length,
      this.opponentPhysics.getNodeRestPositions()
    );

    // Register primary vehicle (#1) into the multi-vehicle fleet
    this.fleet.push({
      id: this.activeVehicleId,
      index: 1,
      modelId: initialState.carModel,
      paintId: initialState.paint,
      caliperId: initialState.caliper,
      materials: this.materials,
      physics: this.physics,
      gpuSkin: this.gpuSkin,
      entries: this.gltfEntries,
      activeEntry: null,
      autoHazards: false,
      suspension: { ...DEFAULT_SUSPENSION_TUNING },
    });

    this.jbeamVisualizer = new JBeamDebugVisualizer(this.physics);
    this.scene.add(this.jbeamVisualizer.group);
    this.initGrabberVisuals();
    this.throwableGroup = new THREE.Group();
    this.throwableGroup.name = 'Throwables';
    this.scene.add(this.throwableGroup);
    this.installExternalForceHook(this.physics);
    // Capture phase on the container: a pointer-down that hits a node is
    // stopped before OrbitControls (on the canvas) ever sees it, so drag
    // on a node pulls it and drag anywhere else orbits — no fight.
    container.addEventListener('pointerdown', this.onGrabberPointerDown, true);
    window.addEventListener('pointermove', this.onGrabberPointerMove);
    window.addEventListener('pointerup', this.onGrabberPointerUp);
    window.addEventListener('pointercancel', this.onGrabberPointerUp);

    this.crashEffects = new CrashEffectsSystem(this.textures.steamPuff, this.maxAniso);
    this.crashEffects.setPaintTint(getPaintFinish(initialState.paint).hex);
    this.scene.add(this.crashEffects.group);
    this.rainSystem = new GpuRainSystem(650);
    this.rainSystem.applyTheme(initialState.studio);
    this.scene.add(this.rainSystem.mesh);
    this.snowSystem = new GpuSnowSystem(4200);
    this.snowSystem.applyTheme(initialState.studio);
    this.snowSystem.setPixelRatio(this.currentPixelRatio);
    this.scene.add(this.snowSystem.mesh);
    this.snowSpray = new SnowSpraySystem();
    this.snowSpray.setPixelRatio(this.currentPixelRatio);
    this.scene.add(this.snowSpray.mesh);
    this.snowTracks = new SnowTrackRibbons();
    this.scene.add(this.snowTracks.group);
    // Traffic ruts: 6 nearest AI cars x 4 wheels, coarser segments
    // (0.8 m x 90 = 72 m trails), one extra merged draw call.
    this.trafficSnowTracks = new SnowTrackRibbons({ wheels: 24, segments: 90, segmentM: 0.8 });
    this.scene.add(this.trafficSnowTracks.group);
    // Controller-side transition bindings (saturation, grade strength,
    // rain density, wet-car amount, vehicle-light boosts, rain streak
    // colour/opacity). Initial displayed values match the boot state so
    // the first user change eases from exactly what is on screen.
    this.atmoGradeStrength = initialState.studio === 'daylight' ? 1.0 : 0.8;
    // Lago frank day: DRL signature stays, but beam spots + fake-bloom
    // coronas nearly vanish (day boost 0.45 read as headlights-on at
    // dusk on Mac). Snow day keeps its visibility boost below.
    this.atmoHeadlightBoost =
      initialState.studio === 'midnight' ? 1.25 : initialState.studio === 'dark' ? 0.95 : this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 0.06 : 0.45;
    this.atmoTailLightBoost =
      initialState.studio === 'midnight' ? 1.4 : initialState.studio === 'dark' ? 1.05 : this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 0.12 : 0.35;
    const regAtmo = (get: () => number, set: (v: number) => void) =>
      this.atmosphere.registerNumber(get, set);
    regAtmo(() => this.atmoSaturation, (v) => {
      this.atmoSaturation = v;
      this.gradePipeline?.setSaturation(v);
    });
    regAtmo(() => this.atmoGradeStrength, (v) => {
      this.atmoGradeStrength = v;
      this.gradePipeline?.setStrength(v);
    });
    regAtmo(() => this.atmoRainDensity, (v) => {
      this.atmoRainDensity = v;
      this.rainSystem.setDensity(v);
    });
    regAtmo(() => this.atmoWetAmount, (v) => {
      this.atmoWetAmount = v;
    });
    regAtmo(() => this.atmoPhotoAmount, (v) => {
      this.atmoPhotoAmount = v;
      this.gradePipeline?.setPhoto(v);
    });
    regAtmo(() => this.atmoWarmAmount, (v) => {
      this.atmoWarmAmount = v;
      this.gradePipeline?.setPhotoreal(v, this.atmoNightAmount, this.atmoGrainAmount);
    });
    regAtmo(() => this.atmoNightAmount, (v) => {
      this.atmoNightAmount = v;
      this.gradePipeline?.setPhotoreal(this.atmoWarmAmount, v, this.atmoGrainAmount);
    });
    regAtmo(() => this.atmoGrainAmount, (v) => {
      this.atmoGrainAmount = v;
      this.gradePipeline?.setPhotoreal(this.atmoWarmAmount, this.atmoNightAmount, v);
    });
    regAtmo(() => this.atmoSnowDensity, (v) => {
      this.atmoSnowDensity = v;
      this.snowSystem.setDensity(v);
    });
    regAtmo(() => this.atmoHeadlightBoost, (v) => {
      this.atmoHeadlightBoost = v;
    });
    regAtmo(() => this.atmoTailLightBoost, (v) => {
      this.atmoTailLightBoost = v;
    });
    regAtmo(
      () => this.rainSystem.baseOpacityValue,
      (v) => {
        this.rainSystem.baseOpacityValue = v;
      }
    );
    this.atmosphere.registerColor(this.rainSystem.colorValue);
    regAtmo(
      () => this.snowSystem.baseOpacityValue,
      (v) => {
        this.snowSystem.baseOpacityValue = v;
      }
    );
    this.atmosphere.registerColor(this.snowSystem.colorValue);
    this.crashAudio = new CrashAudioEngine();
    this.crashAudio.setEngineProfile(getCarModel(initialState.carModel).audioProfile);
    this.physics.setVehicleModel(initialState.carModel);

    // Build real physical vehicle lighting rig (Headlight SpotLights + Vivid Red Taillight PointLight & lens coronas)
    const makeCoronaTexture = (inner: string, mid: string, outer: string): THREE.CanvasTexture => {
      const c = document.createElement('canvas');
      c.width = 128;
      c.height = 128;
      const g = c.getContext('2d');
      if (g) {
        const grad = g.createRadialGradient(64, 64, 3, 64, 64, 62);
        grad.addColorStop(0.0, inner);
        grad.addColorStop(0.24, mid);
        grad.addColorStop(0.58, outer);
        grad.addColorStop(1.0, 'rgba(0,0,0,0)');
        g.fillStyle = grad;
        g.fillRect(0, 0, 128, 128);
      }
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      this.vehicleLightTextures.push(tex);
      return tex;
    };

    const hlCoronaTex = makeCoronaTexture(
      'rgba(255,248,232,1.0)',
      'rgba(255,222,176,0.72)',
      'rgba(255,190,120,0.22)'
    );
    const tlCoronaTex = makeCoronaTexture(
      'rgba(255,80,90,1.0)',
      'rgba(255,10,24,0.82)',
      'rgba(220,0,16,0.26)'
    );

    this.vehicleLightGroup = new THREE.Group();
    this.vehicleLightGroup.name = 'VehicleLightRig';

    const makeSpot = (
      color: string,
      distance: number,
      angle: number,
      penumbra: number,
      decay: number,
      pos: [number, number, number],
      targetPos: [number, number, number]
    ): THREE.SpotLight => {
      const sp = new THREE.SpotLight(color, 0, distance, angle, penumbra, decay);
      sp.position.set(...pos);
      sp.castShadow = false;
      sp.target.position.set(...targetPos);
      this.vehicleLightGroup.add(sp);
      this.vehicleLightGroup.add(sp.target);
      return sp;
    };

    // Twin LED projector beams. Decay 1.25 (was 1.05) + lower base
    // below: the old pair put ~59x at a white wall 5 m ahead (bloom
    // threshold 1.35, unchanged) and washed it out in rain/night;
    // now ~23x there, still ~4x on asphalt at 20 m.
    // Iteration 4: the separate wide foreground fill spot is folded
    // into the pair (angle 0.25pi -> 0.31pi, penumbra 0.56 -> 0.68,
    // base +18% in updateVehicleLighting). Every spot in the scene
    // is paid by EVERY lit fragment even at intensity 0 (forward
    // renderer, no per-light early-out), so 6 -> 5 spots is a
    // permanent fragment saving, largest in rain/night where the
    // beams cover most of the frame. Beam footprint on the road is
    // kept: wider cone + softer edge replaces the fill pool.
    this.headlightSpotL = makeSpot(
      '#eef6ff',
      128,
      Math.PI * 0.31,
      0.68,
      1.25,
      [0.68, 0.72, 2.22],
      [1.35, -0.35, 28.0]
    );
    this.headlightSpotR = makeSpot(
      '#eef6ff',
      128,
      Math.PI * 0.31,
      0.68,
      1.25,
      [-0.68, 0.72, 2.22],
      [-1.35, -0.35, 28.0]
    );

    // Vivid ruby-red rear SpotLight pointing backward onto dark asphalt (zero specular hotspot on trunk lid!)
    this.taillightGlowLight = makeSpot(
      '#ff0004',
      15,
      Math.PI * 0.30,
      0.76,
      1.25,
      [0, 0.74, -2.36],
      [0, -0.55, -7.5]
    );

    const makeCoronaSprite = (tex: THREE.Texture): THREE.Sprite => {
      const mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      this.vehicleLightMaterials.push(mat);
      const sp = new THREE.Sprite(mat);
      sp.renderOrder = 10;
      sp.visible = false;
      this.vehicleLightGroup.add(sp);
      return sp;
    };

    this.headlightSpriteL = makeCoronaSprite(hlCoronaTex);
    this.headlightSpriteR = makeCoronaSprite(hlCoronaTex);
    this.taillightSpriteL = makeCoronaSprite(tlCoronaTex);
    this.taillightSpriteR = makeCoronaSprite(tlCoronaTex);
    // DRFT wet mirror light streaks: elongated additive reflections of
    // the car's own lights on wet asphalt (rain/night), 2 draw calls,
    // no SSR. Children of the light group so they follow pose/yaw;
    // opacity driven by animated wet amount x night boost.
    const makeStreak = (tex: THREE.Texture, color: number): THREE.Mesh => {
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        color,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      });
      this.vehicleLightMaterials.push(mat);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 6.4), mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 3;
      mesh.visible = false;
      this.vehicleLightGroup.add(mesh);
      return mesh;
    };
    this.headlightStreak = makeStreak(hlCoronaTex, 0xffe6c4);
    this.headlightStreak.position.set(0, -0.60, 4.9);
    this.taillightStreak = makeStreak(tlCoronaTex, 0xff2a30);
    this.taillightStreak.position.set(0, -0.60, -4.6);
    this.scene.add(this.vehicleLightGroup);

    // Apply initial showroom configuration
    this.currentSteerRad = THREE.MathUtils.degToRad(initialState.steerDeg);
    this.currentDoorAngle = initialState.doorsOpen ? BMW_DIMS.maxDoorAngleRad : 0;
    this.currentHoodAngle = initialState.hoodOpen ? HOOD_OPEN_ANGLE_RAD : 0;

    this.materials.applyPaint(getPaintFinish(initialState.paint));
    this.materials.applyCaliper(getCaliperFinish(initialState.caliper));
    this.materials.applyLightMode(initialState.lightMode);
    this.syncOpponentAppearance();
    this.studio.applyTheme(getStudioTheme(initialState.studio), this.scene, this.renderer);
    // Apply the (auto) quality tier at startup too: shadow size, env factor,
    // anisotropy and bloom gating previously only kicked in on a manual change.
    this.applyQualityAndResolution();
    this.studio.setImpactType(this.impactType);
    this.updateVehicleLighting();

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
      teleportToZone: (zone) => this.teleportToZone(zone),
      setDrivingControls: (ctrl) => this.setDrivingControls(ctrl),
      resetCrash: () => this.resetCrash(),
      stepSim: (steps, dt = 1 / 60) => this.stepCrashSynchronously(steps, dt),
      getTelemetry: () => this.physics.getTelemetry(),
      getOffsetLowTrolleyState: () => ({ ...this.physics.getOffsetLowTrolleyState() }),
      getSideLowTrolleyState: () => ({ ...this.physics.getSideLowTrolleyState() }),
      getOffsetLowWallState: () => ({ ...this.physics.getOffsetLowWallState() }),
      setCamera: (preset) => this.snapCameraPreset(preset),
      setShowJBeam: (visible) => this.setShowJBeam(visible),
      setGrabberMode: (on) => this.setGrabberMode(on),
      getGrabberState: () => ({
        mode: this.grabberMode,
        hoverNodeId: this.grabberHoverNodeId,
        grabbedNodeId: this.grabberNodeId,
      }),
      throwObject: (kind, power01) => this.throwObject(kind, power01),
      dropObject: (kind) => this.dropObject(kind),
      clearThrowables: () => this.clearThrowables(),
      getThrowablesState: () =>
        this.throwableEntries.map((e) => ({
          kind: e.body.kind,
          x: e.body.x,
          y: e.body.y,
          z: e.body.z,
          speed: Math.hypot(e.body.vx, e.body.vy, e.body.vz),
          sleeping: e.body.sleeping,
        })),
      setSlowMo: (scale) => this.setSlowMo(scale),
      setImpactType: (type) => this.setImpactType(type),
      setCarModel: (id) => this.setCarModel(id),
      spawnVehicle: (id) => this.spawnVehicle(id),
      selectVehicle: (id) => this.selectVehicle(id),
      setSuspensionTuning: (tuning) => this.setSuspensionTuning(tuning),
      getVehicles: () => this.getVehicles(),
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
      getTrafficCount: () =>
        this.trafficEnabled && this.trafficManager ? this.trafficManager.agents.length : 0,
      getTrafficAudit: () => this.trafficRenderer?.getAudit() ?? [],
      getTrafficState: () =>
        (this.trafficManager?.agents ?? []).map((a) => ({
          id: a.id,
          modelId: a.modelId,
          x: a.x,
          y: a.y,
          z: a.z,
          speed: a.speed,
          dir: a.dir,
          corridorIndex: a.corridorIndex,
          splineS: a.splineS,
          splineLateral: a.splineLateral,
          yaw: a.yaw,
          braking: a.braking,
          hazardsOn: a.hazardsOn,
          crashed: a.crashed,
          signalLeft: a.signalLeft,
          signalRight: a.signalRight,
          steerDeg: (a.steerAngleRad * 180) / Math.PI,
        })),
      stageTrafficCar: (pose, aheadM = 26) => {
        if (!this.trafficManager || !this.trafficRenderer) return false;
        const playerQ = queryForestRoad(this.physics.cabinCenterX, this.physics.cabinCenterZ);
        const playerDir = this.mapMode === 'forest-mist' ? -1 : 1;
        // Park every other traffic car far around the loop.
        for (const a of this.trafficManager.agents) {
          a.splineS = playerQ.s + playerDir * 900;
          const p = forestRoadToWorld(a.splineS, a.splineLateral);
          a.x = p.x; a.y = p.y; a.z = p.z;
          a.signalLeft = false;
          a.signalRight = false;
        }
        const wantDir = pose === 'oncoming' ? -playerDir : playerDir;
        const agent = this.trafficManager.agents.find((a) => a.dir === wantDir);
        if (!agent) return false;
        const sPos = playerQ.s + playerDir * aheadM;
        const lat = agent.corridorIndex === 0 ? -2.45 : 2.45;
        const p = forestRoadToWorld(sPos, lat);
        agent.splineS = sPos;
        agent.splineLateral = lat;
        agent.x = p.x;
        agent.y = p.y;
        agent.z = p.z;
        agent.yaw = agent.dir === 1 ? p.yaw : p.yaw + Math.PI;
        agent.speed = 16;
        agent.vx = Math.sin(agent.yaw) * 16;
        agent.vz = Math.cos(agent.yaw) * 16;
        agent.laneChangePhase = 'none';
        agent.signalLeft = false;
        agent.signalRight = false;
        agent.hazardsOn = false;
        agent.crashed = false;
        agent.impacts.length = 0;
        agent.steerAngleRad = 0.12;
        agent.wheelSpinRad = 0.7;
        agent.braking = false;
        agent.brakeIntensity = 0;
        this.trafficPoseFrozen = true;
        this.trafficClockSec = 0;
        this.trafficRenderer.sync(this.trafficManager.agents, 0, this.camera.position.x, this.camera.position.z, 520);
        this.requestRender();
        return true;
      },
      setTrafficEnabled: (enabled) => this.setTrafficEnabled(enabled),
      getMapMode: () => this.mapMode,
      setSeatbelt: (on) => this.setSeatbelt(on),
      getDummyState: () => ({
        mode: this.dummySim.mode,
        beltOn: this.dummySim.beltOn,
        loaded: this.dummyMesh?.loaded ?? false,
        lastDeltaV: this.dummySim.lastDeltaV,
        head: { ...this.dummySim.joints.head },
        handL: { ...this.dummySim.joints.handL },
        handR: { ...this.dummySim.joints.handR },
        pelvis: { ...this.dummySim.joints.pelvis },
      }),
      getPlayerPos: () => ({ x: this.physics.cabinCenterX, z: this.physics.cabinCenterZ }),
      setWeather: (weather) => this.setWeather(weather),
      stepAtmosphereSeconds: (seconds) => {
        const steps = Math.max(0, Math.min(3600, Math.round(seconds * 30)));
        for (let i = 0; i < steps; i++) {
          this.studio.updateSky(1 / 30);
          this.atmosphere.step(1 / 30);
          this.stepSnow(1 / 30);
        }
        this.updateVehicleLighting();
        this.applyWetCarState();
        this.shadowDirty = true;
        this.requestRender();
      },
      getWiperState: () => ({
        mode: this.wiperMode,
        angle01: this.wiperAngle,
        bounds: this.activeEntry?.rig.wipers.bounds ?? null,
        pivotXs: this.activeEntry?.rig.wipers.pivotXs ?? null,
        tipRadii: this.activeEntry?.rig.wipers.tipRadii ?? null,
      }),
      setWiperAngle01: (angle01) => {
        this.wiperPoseFrozen = true;
        this.wiperAngle = Math.max(0, Math.min(1, angle01));
        this.wiperPrevAngle = this.wiperAngle;
        this.wiperClearAmount = 1;
        for (const fv of this.fleet) fv.activeEntry?.rig.wipers.setAngle(this.wiperAngle);
        this.opponentEntry?.rig.wipers.setAngle(this.wiperAngle);
        this.applyWetCarState();
        this.requestRender();
      },
      getSpoilerState: () => ({
        mode: this.spoiler.state.mode,
        lift01: this.spoiler.state.lift01,
        angleDeg: this.spoiler.state.angleDeg,
        downforceN: this.spoilerAeroNow.downforceN,
        dragN: this.spoilerAeroNow.dragN,
        hasRig: this.activeEntry?.rig.spoiler != null,
      }),
      setSpoilerMode: (mode) => {
        if (mode === 'auto') {
          this.spoilerPoseFrozen = false;
        } else {
          this.spoilerPoseFrozen = true;
          this.spoiler.forcePose(mode);
          this.applySpoilerPose();
        }
        this.requestRender();
      },
      setHoodOpen01: (open01) => {
        const v = Math.max(0, Math.min(1, open01));
        this.hoodPoseFrozen = true;
        this.state.hoodOpen = v > 0.5;
        this.currentHoodAngle = v * HOOD_OPEN_ANGLE_RAD;
        this.applyHoodPose(this.currentHoodAngle);
        this.requestRender();
      },
      setDebugCameraPose: (px, py, pz, tx, ty, tz, fov = 40) => {
        this.state.camera = 'hero';
        this.cameraAnimating = false;
        this.userOrbitedDuringCrash = false;
        const cx = this.physics.cabinCenterX;
        const cz = this.physics.cabinCenterZ;
        this.camera.position.set(px + cx, py, pz + cz);
        this.controls.target.set(tx + cx, ty, tz + cz);
        this.targetFov = fov;
        this.camera.fov = this.computeResponsiveFov(fov, this.camera.aspect);
        this.camera.updateProjectionMatrix();
        this.controls.update();
        this.renderFrame();
        this.requestRender();
      },
      getDetailStats: () => {
        this.renderer.info.autoReset = false;
        this.renderer.info.reset();
        this.renderFrame();
        const stats = {
          detail: this.activeEntry?.rig.detailStats ?? null,
          hoodHinge: this.activeEntry?.rig.hoodHinge ?? null,
          hoodAngleRad: this.currentHoodAngle,
          renderCalls: this.renderer.info.render.calls,
          renderTriangles: this.renderer.info.render.triangles,
        };
        this.renderer.info.autoReset = true;
        return stats;
      },
      getSnowState: () => ({
        weather: this.weather,
        density: this.atmoSnowDensity,
        ground: this.snowGroundAmount,
        car: this.snowCarAmount,
        dirt: this.snowDirtAmount,
        grip: this.appliedSnowGrip,
      }),
      getVehicleStateSnapshot: () => {
        const detachedWheelCount = this.activeEntry
          ? this.activeEntry.rig.wheels.filter((w) => w.detached).length
          : 0;
        return {
          carModel: this.activeModelId,
          paintId: this.state.paint,
          paintHex: getPaintFinish(this.state.paint).hex.toLowerCase(),
          materialPaintHex: `#${this.materials.paint.color.getHexString().toLowerCase()}`,
          doorsOpen: this.state.doorsOpen,
          doorAngleRad: this.currentDoorAngle,
          hoodOpen: this.state.hoodOpen,
          hoodAngleRad: this.currentHoodAngle,
          trunkOpen: this.state.trunkOpen,
          trunkAngleRad: this.currentTrunkAngle,
          detachedMeshCount: this.activeEntry?.deformer.getDetachedCount() ?? 0,
          detachedAnchorCount: this.activeEntry?.rigidAnchors.getDetachedCount() ?? 0,
          detachedWheelCount,
          activeDebrisCount: this.crashEffects.getActiveDebrisCount(),
          gpuSkinActive: this.gpuSkin.uniforms.uJBeamActive.value > 0.5,
        };
      },
      getDebrisGroundReport: () => {
        const detachedWheelMinYs: number[] = [];
        if (this.activeEntry) {
          for (const w of this.activeEntry.rig.wheels) {
            if (!w.detached) continue;
            const tiltMag = Math.min(1, Math.abs(Math.sin(w.pivot.rotation.z)));
            const halfH = THREE.MathUtils.lerp(w.radius, 0.155, tiltMag);
            detachedWheelMinYs.push(w.pivot.position.y - halfH);
          }
        }
        return {
          detachedParts: this.activeEntry?.deformer.getDetachedPartMinHeights() ?? [],
          detachedAnchorMinYs: this.activeEntry?.rigidAnchors.getDetachedAnchorMinHeights() ?? [],
          detachedWheelMinYs,
          shards: this.crashEffects.getShardHeightStats(),
        };
      },
      setSteerDeg: (deg: number) => {
        this.state.steerDeg = deg;
        this.currentSteerRad = THREE.MathUtils.degToRad(deg);
        this.applySteerPose(this.currentSteerRad);
        if (this.physics.phase === 'idle') this.updateDummy(1 / 60);
        this.renderFrame();
      },
    };

    // Kick off async streaming of the selected 3D HD GLTF/GLB car model immediately
    void this.ensureGltfLoaded(this.desiredModelId);

    this.emitVehiclesList();
    this.emitTelemetry(true);
    this.lastTickMs = performance.now();
    this.requestRender();
  }

  private getActiveFleetVehicle(): FleetVehicle | undefined {
    return this.fleet.find((v) => v.id === this.activeVehicleId) ?? this.fleet[0];
  }

  public getVehicles(): SpawnedVehicleInfo[] {
    return this.fleet.map((v) => {
      const effectiveModelId = v.id === this.activeVehicleId ? this.desiredModelId : v.modelId;
      const model = getCarModel(effectiveModelId);
      return {
        id: v.id,
        index: v.index,
        modelId: effectiveModelId,
        paintId: v.paintId,
        caliperId: v.caliperId,
        label: `#${v.index} ${model.shortLabel}`,
        paintHex: getPaintFinish(v.paintId).hex,
        isActive: v.id === this.activeVehicleId,
      };
    });
  }

  private emitVehiclesList(): void {
    this.onVehiclesChange?.(this.getVehicles());
  }

  public setSuspensionTuning(tuning: Partial<SuspensionTuning>): void {
    this.physics.setSuspensionTuning(tuning);
    const active = this.getActiveFleetVehicle();
    if (active) {
      active.suspension = { ...this.physics.suspensionTuning };
    }
    if (this.activeEntry) {
      this.syncSingleCarVisuals(
        this.activeEntry,
        this.physics,
        this.materials,
        false,
        0.001,
        false,
        true
      );
    }
    this.onSuspensionChange?.({ ...this.physics.suspensionTuning });
    this.requestRender();
  }

  public async spawnVehicle(modelId: CarModelId): Promise<void> {
    if (this.disposed || this.spawningVehicle || this.fleet.length >= 4) return;
    const spec = getCarModel(modelId);
    if (!spec.modelUrl) return;

    this.spawningVehicle = true;
    this.onModelLoading?.(true);
    try {
      const seq = ++this.nextVehicleSeq;
      const id = `car-${seq}`;
      // Selected paint & caliper are the single source of truth across showroom, spawn, and map switches
      const paintId = this.state.paint;
      const caliperId = this.state.caliper;

      const mats = createCarMaterials(this.textures);
      mats.setFrontSignalSwitchback(this.frontSignalSwitchbackFor(modelId));
      mats.applyPaint(getPaintFinish(paintId));
      mats.applyCaliper(getCaliperFinish(caliperId));
      mats.applyLightMode(this.state.lightMode);

      const phys = new SoftBodyCarPhysics();
      if (this.mapMode === 'forest' || this.mapMode === 'forest-mist') {
        phys.setForestMapMode(true, this.mapMode === 'forest-mist' ? 'mist' : 'golden');
      } else {
        phys.enableWorldObstacles = true;
      }
      phys.setVehicleModel(modelId);
      phys.setSurfaceGrip(
        snowGripForAmount(this.snowGroundAmount),
        snowRollingForAmount(this.snowGroundAmount)
      );
      mats.setSnowAmount(this.snowCarAmount, this.snowDirtAmount);
      const skin = new JBeamGpuSkinningState(phys.nodes.length, phys.getNodeRestPositions());
      skin.setSnowState(this.snowCarAmount, this.snowDirtAmount);

      const rig = await loadAdaptedGltfBMW(spec.modelUrl, mats, this.maxAniso, spec.variant);
      if (this.disposed) {
        rig.dispose();
        mats.dispose();
        skin.dispose();
        return;
      }

      for (const w of rig.wheels) {
        w.pivot.rotation.order = 'YXZ';
      }
      this.scene.add(rig.root);
      skin.setActive(false);
      skin.setCarScale(rig.carScale.sx, rig.carScale.sy, rig.carScale.sz);

      const deformer = new CarMeshDeformer(
        rig.root,
        [],
        phys,
        rig.deformableMeshes,
        rig.bodyAssembly,
        skin,
        mats.paint,
        rig.carScale
      );
      const rigidAnchors = new RigidAnchorSystem(rig.rigidAnchors);
      const entry: MountedCarEntry = { rig, deformer, rigidAnchors };
      const entries = new Map<CarModelId, MountedCarEntry>([[modelId, entry]]);

      // Find a clean open spot beside the active car so spawned vehicles never intersect!
      const baseX = this.physics.cabinCenterX;
      const baseZ = this.physics.cabinCenterZ;
      const baseYaw = this.physics.cabinYawRad;
      const lx = Math.cos(baseYaw);
      const lz = -Math.sin(baseYaw);
      const candidates = [3.9, -3.9, 7.8, -7.8, 11.7];
      let spawnX = baseX + lx * 3.9;
      let spawnZ = baseZ + lz * 3.9;
      for (const off of candidates) {
        const cx = baseX + lx * off;
        const cz = baseZ + lz * off;
        const clear = this.fleet.every(
          (v) => Math.hypot(v.physics.cabinCenterX - cx, v.physics.cabinCenterZ - cz) > 3.1
        );
        if (clear) {
          spawnX = cx;
          spawnZ = cz;
          break;
        }
      }

      phys.spawnAt(spawnX, spawnZ, baseYaw);
      const vehicle: FleetVehicle = {
        id,
        index: seq,
        modelId,
        paintId,
        caliperId,
        materials: mats,
        physics: phys,
        gpuSkin: skin,
        entries,
        activeEntry: entry,
        autoHazards: false,
        suspension: { ...DEFAULT_SUSPENSION_TUNING },
      };
      this.fleet.push(vehicle);

      // Render newly spawned car in its exact world position & switch control to it!
      this.syncSingleCarVisuals(entry, phys, mats, false, 0.001, false, true);
      if (!this.isSoftwareGl) {
        this.renderer.compile(this.scene, this.camera);
      }
      this.selectVehicle(id);
    } catch (err) {
      if (!this.disposed) {
        console.error(`Failed to spawn vehicle ${modelId}:`, err);
      }
    } finally {
      this.spawningVehicle = false;
      if (!this.disposed) {
        this.refreshModelLoading();
        this.requestRender();
      }
    }
  }

  public selectVehicle(id: string): void {
    const target = this.fleet.find((v) => v.id === id);
    if (!target) return;
    this.clearReplayRecording();

    // Close doors cleanly before stepping out so door state never carries over between vehicles
    this.state.doorsOpen = false;
    this.state.hoodOpen = false;
    this.state.trunkOpen = false;
    this.hoodPoseFrozen = false;
    this.currentDoorAngle = 0;
    this.currentHoodAngle = 0;
        this.hoodAngVel = 0;
    this.currentTrunkAngle = 0;
    this.state.steerDeg = 0;
    this.currentSteerRad = 0;
    this.state.wheelSpin = false;
    // Repair: wing back flush on the deck, aero cleared.
    this.spoiler.reset();
    this.spoilerPoseFrozen = false;
    this.spoilerPrevSpeedKmh = 0;
    this.spoilerAeroNow = { downforceN: 0, dragN: 0 };
    this.physics.setActiveSpoilerAero(0, 0);
    this.applySpoilerPose();
    this.applyDoorPose(0);
    this.applyHoodPose(0);
    this.applyTrunkPose(0);
    this.applySteerPose(0);

    // Persist active vehicle fields & release its pedals cleanly when stepping out
    const prev = this.getActiveFleetVehicle();
    if (prev) {
      prev.activeEntry = this.activeEntry;
      prev.modelId = this.activeModelId;
      prev.paintId = this.state.paint;
      prev.caliperId = this.state.caliper;
      prev.autoHazards = this.autoHazardsTriggered;
      prev.suspension = { ...this.physics.suspensionTuning };
      if (prev.id !== target.id) {
        prev.physics.setDrivingControls({ throttle: 0, brake: 0, steer: 0, handbrake: false });
      }
    }

    // Keep the user's selected paint & caliper as the single source of truth
    const selectedPaint = this.state.paint;
    const selectedCaliper = this.state.caliper;
    target.paintId = selectedPaint;
    target.caliperId = selectedCaliper;

    this.activeVehicleId = target.id;
    this.materials = target.materials;
    this.releaseGrab();
    this.physics = target.physics;
    this.installExternalForceHook(this.physics);
    this.gpuSkin = target.gpuSkin;
    this.gltfEntries = target.entries;
    this.activeEntry = target.activeEntry;
    this.activeModelId = target.modelId;
    this.desiredModelId = target.modelId;
    this.autoHazardsTriggered = target.autoHazards;
    this.state.carModel = target.modelId;
    this.state.paint = selectedPaint;
    this.state.caliper = selectedCaliper;

    this.crashAudio.setEngineProfile(getCarModel(target.modelId).audioProfile);
    this.materials.setFrontSignalSwitchback(this.frontSignalSwitchbackFor(target.modelId));
    this.physics.setVehicleModel(target.modelId);
    const paintFinish = getPaintFinish(selectedPaint);
    this.materials.applyPaint(paintFinish);
    this.materials.applyCaliper(getCaliperFinish(selectedCaliper));
    this.crashEffects.setPaintTint(paintFinish.hex);
    this.materials.applyLightMode(this.state.lightMode);
    this.applyDoorPose(0);
    this.applyHoodPose(0);
    this.applyTrunkPose(0);
    this.applySteerPose(0);
    this.updateVehicleLighting();

    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;
    const p = this.physics.livePose;
    const fLen = Math.hypot(p.fx, p.fz) || 1;
    this.chaseDirX = p.fx / fLen;
    this.chaseDirZ = p.fz / fLen;

    this.frameCarOnSelection(
      this.physics.phase !== 'idle' &&
        this.physics.phase !== 'driving'
    );

    this.emitVehiclesList();
    this.onSuspensionChange?.({ ...this.physics.suspensionTuning });
    this.emitTelemetry(true);
    this.requestRender();
  }

  public cycleVehicle(): void {
    if (this.fleet.length <= 1) return;
    const curIdx = this.fleet.findIndex((v) => v.id === this.activeVehicleId);
    const next = this.fleet[(curIdx + 1) % this.fleet.length];
    if (next) {
      this.selectVehicle(next.id);
    }
  }

  public removeVehicle(id: string): void {
    if (this.fleet.length <= 1) return;
    const idx = this.fleet.findIndex((v) => v.id === id);
    if (idx < 0) return;

    if (id === this.activeVehicleId) {
      const fallback = this.fleet[idx === 0 ? 1 : 0];
      if (fallback) this.selectVehicle(fallback.id);
    }
    const removeIdx = this.fleet.findIndex((v) => v.id === id);
    if (removeIdx < 0) return;
    const [removed] = this.fleet.splice(removeIdx, 1);
    for (const entry of removed.entries.values()) {
      this.scene.remove(entry.rig.root);
      entry.rig.dispose();
    }
    removed.entries.clear();
    removed.materials.dispose();
    removed.gpuSkin.dispose();
    for (let s = 0; s < 4; s++) {
      this.studio.updateExtraVehicleShadow(s, false, 0, 0, 1, 0, 0);
    }
    this.emitVehiclesList();
    this.requestRender();
  }

  private isCarToCarMode(type: ImpactType = this.impactType): boolean {
    return type === 'c2c-headon' || type === 'c2c-tbone';
  }

  private getDesiredOpponentModelId(): CarModelId {
    return this.desiredModelId === 'bmw-m4-f82' ? 'bmw-m4-gltf' : 'bmw-m4-f82';
  }

  private syncOpponentAppearance(): void {
    const oppPaintId =
      this.state.paint === 'toronto-red' || this.state.paint === 'fire-orange'
        ? 'frozen-blue'
        : 'toronto-red';
    const oppCaliperId = oppPaintId === 'toronto-red' ? 'm-blue' : 'm-gold';
    this.opponentMaterials.applyPaint(getPaintFinish(oppPaintId));
    this.opponentMaterials.applyCaliper(getCaliperFinish(oppCaliperId));
    this.opponentMaterials.setFrontSignalSwitchback(
      this.frontSignalSwitchbackFor(this.getDesiredOpponentModelId())
    );
    this.opponentMaterials.applyLightMode(this.state.lightMode);
  }

  /**
   * Single source of truth for the HUD loading flag: it is on exactly
   * while the DESIRED model of the ACTIVE vehicle is still streaming
   * (or a fleet spawn is in flight). Every load path recomputes it
   * instead of blindly emitting true/false, so overlapping loads
   * (model swap during a preload, opponent preload finishing after
   * the player car, spawn finishing during a model load) can neither
   * strand the spinner on a loaded car nor clear it early.
   */
  private refreshModelLoading(): void {
    if (this.disposed) return;
    const activeKey = `${this.activeVehicleId}:${this.desiredModelId}`;
    this.onModelLoading?.(
      this.spawningVehicle || this.gltfLoadingPromises.has(activeKey)
    );
  }

  /**
   * Frame the car on selection (playtest: Demon selected with a fixed
   * orbit preset left the camera inside/away from the model = black
   * screen; only chase/cockpit/hood used to snap). Onboard presets
   * snap onboard; every other preset becomes a snapped chase view.
   * Exception: swapping mid-crash-run keeps the fixed lab presets
   * (wall/grid/overview) the crash was launched from.
   */
  private frameCarOnSelection(preserveFixedLabPresets: boolean): void {
    if (this.state.camera === 'cockpit' || this.state.camera === 'hood') {
      this.cameraAnimating = false;
      this.updateOnboardCamera(this.state.camera, 1.0);
      return;
    }
    if (
      preserveFixedLabPresets &&
      (this.state.camera === 'wall-side' ||
        this.state.camera === 'wall-34' ||
        this.state.camera === 'grid100' ||
        this.state.camera === 'overview')
    ) {
      return;
    }
    this.state.camera = 'chase';
    this.cameraAnimating = false;
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;
    this.updateCrashChaseCamera(1.0);
  }

  private async ensureGltfLoaded(id: CarModelId): Promise<void> {
    const targetVehicle = this.getActiveFleetVehicle();
    if (!targetVehicle) return;
    if (targetVehicle.entries.has(id)) {
      if (this.activeVehicleId === targetVehicle.id && this.desiredModelId === id) {
        this.activateCarEntry(id, targetVehicle.entries.get(id)!);
      }
      return;
    }
    const loadKey = `${targetVehicle.id}:${id}`;
    const existing = this.gltfLoadingPromises.get(loadKey);
    if (existing) {
      // Re-selecting a model already streaming (after a cached car
      // cleared the flag in between) must show loading again.
      this.refreshModelLoading();
      return existing;
    }

    const spec = getCarModel(id);
    if (!spec.modelUrl) return;
    const variant = spec.variant;

    this.onModelLoading?.(true);
    const loadPromise = (async () => {
      try {
        const rig = await loadAdaptedGltfBMW(
          spec.modelUrl,
          targetVehicle.materials,
          this.maxAniso,
          variant
        );
        if (this.disposed || !this.fleet.some((v) => v.id === targetVehicle.id)) {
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
          targetVehicle.physics,
          rig.deformableMeshes,
          rig.bodyAssembly,
          targetVehicle.gpuSkin,
          targetVehicle.materials.paint,
          rig.carScale
        );
        const rigidAnchors = new RigidAnchorSystem(rig.rigidAnchors);
        const entry: MountedCarEntry = { rig, deformer, rigidAnchors };
        targetVehicle.entries.set(id, entry);

        if (this.activeVehicleId === targetVehicle.id && this.desiredModelId === id) {
          this.activateCarEntry(id, entry);
          if (this.pendingLaunch) {
            const p = this.pendingLaunch;
            this.pendingLaunch = null;
            this.launchCrash(p.speedKmh, p.startDistFromWallM, p.impactType);
          }
          // Preload the contrasting 2nd HD vehicle in background so Car-to-Car switches are instant!
          if (!this.isSoftwareGl) {
            void this.ensureOpponentLoaded(this.getDesiredOpponentModelId());
            this.scheduleIdleCarPreload();
          }
        }
      } catch (err) {
        if (!this.disposed) {
          console.error(`Failed to load GLTF car ${id}:`, err);
        }
      } finally {
        this.gltfLoadingPromises.delete(loadKey);
        if (!this.disposed) {
          this.refreshModelLoading();
          this.requestRender();
        }
      }
    })();

    this.gltfLoadingPromises.set(loadKey, loadPromise);
    return loadPromise;
  }

  /**
   * Idle preload of the OTHER garage cars, fetch-only (2026-12-28).
   *
   * Why not fully parse all 6 cars like the opponent preload does for
   * one? The garage totals ~86 MB on disk (G82 29 MB, F82 23 MB, X7
   * 18 MB, Demon 7 MB, Sedan 5 MB, Hyper 3.5 MB); keeping every rig +
   * deformer record + texture set resident is a real memory risk on
   * the tablet-class GPUs Hugo targets, and each parse is a main-
   * thread hitch of its own. Instead, one car at a time during idle
   * time, we fetch its .gltf, read the buffer/image URIs from the
   * JSON, and fetch those too, discarding the bytes chunk by chunk.
   * That warms the service-worker cache (public/sw.js, cache-first
   * for /models/*) and the HTTP cache, so a later garage switch pays
   * only parse + GPU upload, not the network. Transient memory is one
   * network chunk; nothing is retained. The .glb (X7) is fetched as
   * a single file. Skipped on software GL, on Save-Data / 2G
   * connections, and for cars already loaded or loading; aborted on
   * dispose. Shader prewarm needs nothing extra here: activation
   * already calls renderer.compile (which traverses invisible rigs
   * too), and the opponent preload compiles its materials early.
   */
  private scheduleIdleCarPreload(): void {
    if (this.preloadStarted || this.isSoftwareGl || this.disposed) return;
    const conn = (
      navigator as Navigator & {
        connection?: { saveData?: boolean; effectiveType?: string };
      }
    ).connection;
    if (conn?.saveData || conn?.effectiveType === '2g' || conn?.effectiveType === 'slow-2g') {
      return;
    }
    this.preloadStarted = true;
    const abort = new AbortController();
    this.preloadAbort = abort;
    const queue = CAR_MODELS.map((m) => m.id).filter(
      (id) => id !== this.desiredModelId
    );
    const idle = (cb: () => void): void => {
      const ric = (
        window as Window & {
          requestIdleCallback?: (
            cb: () => void,
            opts?: { timeout: number }
          ) => number;
        }
      ).requestIdleCallback;
      if (ric) ric(cb, { timeout: 4000 });
      else window.setTimeout(cb, 1500);
    };
    const step = (): void => {
      if (this.disposed || abort.signal.aborted) return;
      const id = queue.shift();
      if (!id) return;
      const alreadyResident =
        this.gltfEntries.has(id) ||
        this.opponentEntries.has(id) ||
        [...this.gltfLoadingPromises.keys()].some((k) => k.endsWith(`:${id}`)) ||
        this.opponentLoadingPromises.has(id);
      if (alreadyResident || id === this.desiredModelId) {
        idle(step);
        return;
      }
      void this.fetchCarFilesToCache(getCarModel(id).modelUrl, abort.signal)
        .catch(() => undefined) // preload is best-effort, never surfaces
        .then(() => idle(step));
    };
    idle(step);
  }

  /** Fetch one car's files into the SW/HTTP cache, retaining nothing. */
  private async fetchCarFilesToCache(
    modelUrl: string,
    signal: AbortSignal
  ): Promise<void> {
    const drain = async (url: string): Promise<string | null> => {
      const res = await fetch(url, { signal, credentials: 'same-origin' });
      if (!res.ok || !res.body) return null;
      if (url.endsWith('.gltf')) return res.text();
      const reader = res.body.getReader();
      for (;;) {
        const { done } = await reader.read();
        if (done) break; // chunks dropped immediately: no retention
      }
      return null;
    };
    const gltfText = await drain(modelUrl);
    if (!gltfText) return; // .glb: the single fetch already warmed it
    let doc: {
      buffers?: Array<{ uri?: string }>;
      images?: Array<{ uri?: string }>;
    };
    try {
      doc = JSON.parse(gltfText) as typeof doc;
    } catch {
      return;
    }
    const base = modelUrl.slice(0, modelUrl.lastIndexOf('/') + 1);
    const uris = [
      ...(doc.buffers ?? []).map((b) => b.uri),
      ...(doc.images ?? []).map((i) => i.uri),
    ];
    for (const uri of uris) {
      if (signal.aborted || this.disposed) return;
      if (!uri || uri.startsWith('data:')) continue;
      await drain(new URL(uri, new URL(base, window.location.href)).href);
    }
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
        if (!this.disposed) {
          console.error(`Failed to load opponent GLTF car ${id}:`, err);
        }
        return null;
      } finally {
        this.opponentLoadingPromises.delete(id);
        if (!this.disposed) {
          this.refreshModelLoading();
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
    this.clearReplayRecording();
    // Preserve live world position when swapping an intact car while parked or driving,
    // while ALWAYS spawning the incoming vehicle factory-clean (doors closed, zero detached parts, zero debris).
    const wasIntact =
      (this.physics.phase === 'idle' || this.physics.phase === 'driving') &&
      !this.physics.hasImpacted;
    const wasDriving = this.physics.phase === 'driving';
    const wasRunning = this.physics.phase !== 'idle';
    const keepX = this.physics.cabinCenterX;
    const keepZ = this.physics.cabinCenterZ;
    const keepYaw = this.physics.cabinYawRad;

    // Reset transient pose controls before swapping so doors/steering NEVER carry over
    this.state.doorsOpen = false;
    this.state.hoodOpen = false;
    this.state.trunkOpen = false;
    this.hoodPoseFrozen = false;
    this.currentDoorAngle = 0;
    this.currentHoodAngle = 0;
        this.hoodAngVel = 0;
    this.currentTrunkAngle = 0;
    this.state.steerDeg = 0;
    this.currentSteerRad = 0;
    this.state.wheelSpin = false;

    if (this.activeEntry && this.activeEntry !== entry) {
      this.applyDoorPose(0);
      this.applyHoodPose(0);
      this.applyTrunkPose(0);
      this.applySteerPose(0);
      this.activeEntry.deformer.reset();
      this.activeEntry.rigidAnchors.reset();
      this.resetWheelPosesFor(this.activeEntry);
      this.activeEntry.rig.airbags.setDeploy(0, 0);
      this.activeEntry.rig.hazardLights.setState(false);
      this.activeEntry.rig.root.visible = false;
    }

    this.hideOpponentCar();
    this.crashEffects.reset();
    this.gpuSkin.reset();
    this.gpuSkin.setCarScale(
      entry.rig.carScale.sx,
      entry.rig.carScale.sy,
      entry.rig.carScale.sz
    );
    this.autoHazardsTriggered = false;
    this.autoHazardsDismissed = false;
    this.autoSlowMoTriggered = false;
    this.autoSlowMoElapsed = 0;

    this.crashAudio.setEngineProfile(getCarModel(id).audioProfile);
    this.materials.setFrontSignalSwitchback(this.frontSignalSwitchbackFor(id));
    this.physics.setVehicleModel(id);

    if (wasIntact) {
      // Grid Map selection resets to the spawn (playtest expectation:
      // the swapped car used to appear at the previous car's current
      // position, away from the fixed lab cameras). Open-world maps
      // keep the current position so swapping while driving Lago /
      // Highway never teleports the player back to the start.
      if (this.mapMode === 'grid') {
        this.physics.spawnAt(0, 0, 0);
      } else {
        this.physics.spawnAt(keepX, keepZ, keepYaw);
      }
      if (wasDriving || this.mapMode === 'forest' || this.mapMode === 'forest-mist') {
        this.physics.phase = 'driving';
      }
    } else if (this.mapMode === 'forest' || this.mapMode === 'forest-mist') {
      this.physics.startFreeDrive();
    } else {
      this.physics.reset();
      this.crashAudio.updateEngineSound(820, 0, false);
    }
    this.dummySim.reset();
    this.dummyPrevCabin = null;

    this.activeEntry = entry;
    this.activeModelId = id;
    entry.rig.root.visible = true;
    entry.rig.bodyAssembly.visible = true;
    const activeFleet = this.getActiveFleetVehicle();
    if (activeFleet) {
      activeFleet.activeEntry = entry;
      activeFleet.modelId = id;
      activeFleet.paintId = this.state.paint;
      activeFleet.caliperId = this.state.caliper;
    }

    entry.deformer.reset();
    entry.rigidAnchors.reset();
    entry.rigidAnchors.update(this.physics, 0.001);
    entry.rig.airbags.setDeploy(0, 0);
    entry.rig.hazardLights.setState(this.state.hazardsOn);
    this.resetWheelPosesFor(entry);
    this.applyDoorPose(0);
    this.applyHoodPose(0);
    this.applyTrunkPose(0);
    this.applySteerPose(0);

    // Re-apply active paint/caliper/lights cleanly (single source of truth, zero damage residue)
    this.materials.applyCrashDamage(0, 0, 0, 0);
    this.materials.setDrivingLights(false, false);
    const paintFinish = getPaintFinish(this.state.paint);
    this.materials.applyPaint(paintFinish);
    this.materials.applyCaliper(getCaliperFinish(this.state.caliper));
    this.materials.applyLightMode(this.state.lightMode);
    this.crashEffects.setPaintTint(paintFinish.hex);
    this.updateVehicleLighting();
    this.syncSingleCarVisuals(entry, this.physics, this.materials, false, 0.001, true, true);
    this.applyDoorPose(0);
    this.applyHoodPose(0);
    this.applyTrunkPose(0);
    this.applySteerPose(0);

    const p = this.physics.livePose;
    const fLen = Math.hypot(p.fx, p.fz) || 1;
    this.chaseDirX = p.fx / fLen;
    this.chaseDirZ = p.fz / fLen;
    this.studio.updateCarShadow(p.x, p.z, 1, 0, Math.atan2(p.fx, p.fz));

    // Always frame the swapped vehicle (chase unless onboard); fixed
    // lab presets survive only when swapping mid-crash-run.
    this.frameCarOnSelection(!wasIntact);

    this.emitVehiclesList();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }
    if (wasRunning || !wasIntact) {
      this.emitTelemetry(true);
    }
    this.renderFrame();
    this.requestRender();
  }


  /** Front indicator switchback per model (GLB-verified: only F82 has a dedicated front signal optic). */
  private frontSignalSwitchbackFor(id: CarModelId): 'drl' | 'optic' | null {
    return getCarModel(id).frontSignal;
  }

  public setCarModel(id: CarModelId): void {
    this.desiredModelId = id;
    this.state.carModel = id;

    const cached = this.gltfEntries.get(id);
    if (cached) {
      this.activateCarEntry(id, cached);
      this.refreshModelLoading();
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
    this.releaseGrab();
    this.physics.endExternalInteraction();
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
          this.refreshModelLoading();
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

    this.clearReplayRecording();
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
    this.state.doorsOpen = false;
    this.state.hoodOpen = false;
    this.state.trunkOpen = false;
    this.hoodPoseFrozen = false;
    this.state.steerDeg = 0;
    this.state.wheelSpin = false;
    this.currentDoorAngle = 0;
    this.currentHoodAngle = 0;
        this.hoodAngVel = 0;
    this.currentTrunkAngle = 0;
    this.applyDoorPose(0);
    this.applyHoodPose(0);
    this.applyTrunkPose(0);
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
      const permanentLaneX = PERMANENT_OBSTACLE_LANES[this.impactType] ?? 0;
      this.physics.launchCrash(
        speedKmh,
        startDistFromWallM,
        this.impactType,
        organicSeed,
        permanentLaneX
      );
    }
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;

    const isDynamicObstacle =
      this.impactType === 'ramp' ||
      this.impactType === 'pillars' ||
      this.impactType === 'blocks' ||
      this.impactType === 'wedge' ||
      this.impactType === 'bumps' ||
      isCrashExtensionType(this.impactType) ||
      this.impactType === 'side-mdb' ||
      this.impactType === 'side-impact-low' ||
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
    this.beginFreeDrive(() => this.physics.startFreeDrive(), 0);
  }

  /**
   * One-click access to the far Grid zones (suspension east / crash
   * west): clean repaired car at the zone entry, facing down the
   * lanes, chase camera snapped behind it. Grid map only — the zones
   * do not exist on Lago/Highway.
   */
  public teleportToZone(zone: ZoneId): void {
    if (this.mapMode !== 'grid' || !this.activeEntry) return;
    const entry = ZONE_ENTRIES[zone];
    this.beginFreeDrive(
      () => this.physics.teleportFreeDrive(entry.x, entry.z, entry.yawRad),
      entry.yawRad
    );
  }

  private beginFreeDrive(placeCar: () => void, yawRad: number): void {
    if (!this.activeEntry) return;
    this.releaseGrab();
    this.physics.endExternalInteraction();
    this.clearReplayRecording();
    this.hideOpponentCar();
    this.activeEntry.deformer.reset();
    this.activeEntry.rigidAnchors.reset();
    this.activeEntry.rig.airbags.setDeploy(0, 0);
    this.autoHazardsTriggered = false;
    this.autoHazardsDismissed = false;
    this.autoSlowMoTriggered = false;
    this.autoSlowMoElapsed = 0;
    this.chaseDirX = Math.sin(yawRad);
    this.chaseDirZ = Math.cos(yawRad);
    this.activeEntry.rig.hazardLights.setState(this.state.hazardsOn);
    this.crashEffects.reset();
    this.materials.applyCrashDamage(0, 0, 0, 0);
    this.materials.setDrivingLights(false, false);
    this.gpuSkin.setActive(false);
    this.resetWheelPosesFor(this.activeEntry);

    this.currentDoorAngle = 0;
    this.currentTrunkAngle = 0;
    this.state.trunkOpen = false;
    this.applyDoorPose(0);
    this.applyHoodPose(0);
    this.applyTrunkPose(0);
    this.currentSteerRad = 0;
    this.applySteerPose(0);

    this.crashAudio.unlock();
    this.clearCameraShakeOffset();
    this.physics.setImpactType(this.impactType);
    placeCar();
    this.dummySim.reset();
    this.dummyPrevCabin = null;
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
      this.currentTrunkAngle = 0;
      this.state.trunkOpen = false;
      this.applyDoorPose(0);
      this.applyHoodPose(0);
      this.applyTrunkPose(0);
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
    // Only the idle->driving wake resets the frame clock. The drft_realism
    // input ramp calls this every animation frame while driving; resetting
    // lastTickMs there would shrink the next frame dt and slow-mo the sim.
    if (wasIdle) {
      this.lastTickMs = performance.now();
    }
    this.requestRender();
  }

  public resetCrash(): void {
    this.releaseGrab();
    this.clearReplayRecording();
    // Repair returns a clean car: snow cover + slush dirt wiped (they
    // re-accumulate over ~35 s if it is still snowing).
    this.snowCarAmount = 0;
    this.snowDirtAmount = 0;
    this.appliedSnowCar = 0;
    this.appliedSnowDirt = 0;
    this.snowTracks.clear();
    this.trafficSnowTracks.clear();
    this.snowSpray.clear();
    this.applyWetCarState();
    // Force factory-new transient controls (doors closed, wheels straight, no residual spin)
    this.state.doorsOpen = false;
    this.state.hoodOpen = false;
    this.state.trunkOpen = false;
    this.hoodPoseFrozen = false;
    this.currentDoorAngle = 0;
    this.currentHoodAngle = 0;
        this.hoodAngVel = 0;
    this.currentTrunkAngle = 0;
    this.state.steerDeg = 0;
    this.currentSteerRad = 0;
    this.state.wheelSpin = false;

    if (this.mapMode === 'forest' || this.mapMode === 'forest-mist') {
      this.physics.startFreeDrive();
    } else {
      this.physics.reset();
    }
    this.dummySim.reset();
    this.dummyPrevCabin = null;
    this.shadowDirty = true;
    this.gpuSkin.reset();
    this.hideOpponentCar();
    this.crashEffects.reset();

    // Reset damage AND re-apply the exact selected paint/caliper/lights (single source of truth)
    this.materials.applyCrashDamage(0, 0, 0, 0);
    const paintFinish = getPaintFinish(this.state.paint);
    this.materials.applyPaint(paintFinish);
    this.materials.applyCaliper(getCaliperFinish(this.state.caliper));
    this.materials.applyLightMode(this.state.lightMode);
    this.materials.setDrivingLights(false, false);
    this.crashEffects.setPaintTint(paintFinish.hex);

    if (this.activeEntry) {
      this.activeEntry.rig.root.visible = true;
      this.activeEntry.rig.bodyAssembly.visible = true;
      this.activeEntry.deformer.reset();
      this.activeEntry.rigidAnchors.reset();
      this.activeEntry.rig.airbags.setDeploy(0, 0);
      this.activeEntry.rig.hazardLights.setState(this.state.hazardsOn);
      this.activeEntry.rig.dashboard.update(0, 820, 'N', 0, true);
      this.resetWheelPosesFor(this.activeEntry);
      this.applyDoorPose(0);
      this.applyHoodPose(0);
      this.applyTrunkPose(0);
      this.applySteerPose(0);
    }

    this.autoHazardsTriggered = false;
    this.autoHazardsDismissed = false;
    this.autoSlowMoTriggered = false;
    this.autoSlowMoElapsed = 0;
    const resetYaw = this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? forestSpawnFor(this.mapMode === 'forest-mist' ? 'mist' : 'golden').yaw : 0;
    this.chaseDirX = Math.sin(resetYaw);
    this.chaseDirZ = Math.cos(resetYaw);
    this.updateVehicleLighting();
    this.crashAudio.updateEngineSound(820, 0, false);
    this.clearCameraShakeOffset();
    this.studio.setImpactType(this.impactType);
    const sx =
      this.mapMode === 'forest' || this.mapMode === 'forest-mist'
        ? forestSpawnFor(this.mapMode === 'forest-mist' ? 'mist' : 'golden').x
        : 0;
    const sz =
      this.mapMode === 'forest' || this.mapMode === 'forest-mist'
        ? forestSpawnFor(this.mapMode === 'forest-mist' ? 'mist' : 'golden').z
        : 0;
    this.studio.updateCarShadow(sx, sz, 1, 0, resetYaw);

    if (this.activeEntry) {
      // Snap bodyAssembly, rigid anchors, wheel hubs, and GPU state immediately to the clean rest pose
      this.syncSingleCarVisuals(
        this.activeEntry,
        this.physics,
        this.materials,
        false,
        0.001,
        true,
        true
      );
      this.applyDoorPose(0);
      this.applyHoodPose(0);
      this.applyTrunkPose(0);
      this.applySteerPose(0);
    }

    if (this.trafficManager && this.trafficRenderer) {
      this.trafficManager.reset();
      this.trafficCollisionCooldown = 0;
      this.trafficPoseFrozen = false;
      this.trafficRenderer.sync(this.trafficManager.agents, this.trafficClockSec, this.camera.position.x, this.camera.position.z, 520);
    }
    if (this.showJBeam) {
      this.jbeamVisualizer.update(this.physics);
    }
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;

    // Return camera cleanly to BeamNG Chase follow behind the car
    if (
      this.state.camera === 'chase' ||
      this.state.camera === 'wall-side' ||
      this.state.camera === 'wall-34'
    ) {
      this.state.camera = 'chase';
      this.updateCrashChaseCamera(1.0);
    } else if (this.state.camera === 'cockpit' || this.state.camera === 'hood') {
      this.updateOnboardCamera(this.state.camera, 1.0);
    }

    this.emitTelemetry(true);
    this.lastTickMs = performance.now();
    this.renderFrame();
    this.requestRender();
  }


  /** Seconds of replay currently recorded (0 when nothing to replay). */
  public replayAvailableSec(): number {
    if (!this.replayBuffer || this.replayBuffer.frameCount < 2) return 0;
    return Math.max(
      0,
      this.replayBuffer.endTimeSec() - this.replayBuffer.replayStartTimeSec(6)
    );
  }

  public isReplayActive(): boolean {
    return this.replayActive;
  }

  /**
   * Replay the last recorded seconds (approach + impact + deformation).
   * Live physics is paused and restored exactly on exit — no respawn,
   * the wreck stays where it was.
   */
  public startReplay(): boolean {
    // Grabber is disabled during replay: playback rewrites node positions
    // from the recording, a live tether would fight it. Objects/grab state
    // are restored untouched when replay ends (mode must be re-enabled).
    this.setGrabberMode(false);
    if (this.throwableGroup) this.throwableGroup.visible = false;
    if (this.replayActive) {
      this.stopReplay();
      return false;
    }
    if (!this.replayBuffer || this.replayBuffer.frameCount < 2 || !this.activeEntry) {
      return false;
    }
    const nodeCount = this.physics.nodes.length;
    if (!this.liveNodeSnapshot || this.liveNodeSnapshot.length !== nodeCount * 3) {
      this.liveNodeSnapshot = new Float32Array(nodeCount * 3);
    }
    this.physics.copyNodePositions(this.liveNodeSnapshot);
    this.liveTrafficSnapshot.clear();
    if (this.trafficManager) {
      for (const a of this.trafficManager.agents) {
        this.liveTrafficSnapshot.set(a.id, {
          x: a.x, y: a.y, z: a.z, yaw: a.yaw,
          pitchRad: a.pitchRad, rollRad: a.rollRad, hazardsOn: a.hazardsOn,
        });
      }
    }
    this.captureReplayVisual(this.liveVisualSnapshot);
    this.liveDebrisSnapshot = this.crashEffects.snapshotReplayDebris();
    // Default framing until Hugo grabs the camera during playback.
    this.liveUserOrbitedSnapshot = this.userOrbitedDuringCrash;
    this.liveCameraSnapshot = this.state.camera;
    this.replayCamUserControlled = false;
    this.replayCamHasPrev = false;
    this.replayActive = true;
    this.resetDriftCameraBank(); // replay camera never inherits drift banking
    this.crashEffects.hideTireSmokeForReplay();
    this.replayTimeSec = this.replayBuffer.replayStartTimeSec(6);
    this.replayEndTimeSec = this.replayBuffer.endTimeSec();
    this.onReplayStateChange?.(true, this.replayAvailableSec());
    // Readable EXTERNAL default framing, always (Mac playtest: replay
    // opened in cockpit masked by hood/airbag). Even from cockpit/hood
    // the replay starts in chase behind the car; grabbing the camera
    // or picking a preset (incl. cockpit) during playback then takes
    // over with the chosen angle preserved (replayCamera.ts), and an
    // untouched playback restores the pre-replay onboard view on exit.
    this.state.camera = 'chase';
    this.cameraAnimating = false;
    this.userOrbitedDuringCrash = false;
    this.hasPrevFollow = false;
    // Show the first recorded frame immediately (intact approach pose),
    // not one frame of live wreck before the next animation tick.
    this.stepReplayPlayback(0);
    this.updateCrashChaseCamera(1.0);
    this.requestRender();
    return true;
  }

  /** Exit replay and restore the exact live state. */
  public stopReplay(): void {
    if (!this.replayActive) return;
    this.replayActive = false;
    if (this.throwableGroup) this.throwableGroup.visible = true;
    if (this.liveNodeSnapshot) {
      this.physics.applyNodePositions(this.liveNodeSnapshot);
    }
    if (this.trafficManager && this.trafficRenderer) {
      for (const a of this.trafficManager.agents) {
        const snap = this.liveTrafficSnapshot.get(a.id);
        if (!snap) continue;
        a.x = snap.x; a.y = snap.y; a.z = snap.z; a.yaw = snap.yaw;
        a.pitchRad = snap.pitchRad; a.rollRad = snap.rollRad;
        a.hazardsOn = snap.hazardsOn;
      }
      this.trafficRenderer.sync(this.trafficManager.agents, this.trafficClockSec, this.camera.position.x, this.camera.position.z, 520);
    }
    this.activeEntry?.rig.hazardLights.setState(this.state.hazardsOn);
    // Drop recorded damage/detached overrides and restore live debris,
    // wheels and anchors exactly as they were before playback.
    this.activeEntry?.deformer.clearReplayVisual();
    if (this.liveDebrisSnapshot) {
      this.crashEffects.restoreReplayDebris(this.liveDebrisSnapshot);
      this.liveDebrisSnapshot = null;
    }
    this.applyReplayWheels(this.liveVisualSnapshot);
    this.activeEntry?.rigidAnchors.applyReplayAnchors(this.liveVisualSnapshot);
    // Force the body upload: playback rewrote the skinning state with
    // recorded frames, the settled early-out must not keep them on screen.
    const telemetry = this.syncVisualsFromPhysics(0.001, true, true, true);
    // sync repositions attached wheels; detached ones keep snapshot pose.
    this.applyReplayWheels(this.liveVisualSnapshot, true);
    this.activeEntry?.rig.spoiler?.setPose(
      this.liveVisualSnapshot[REPLAY_DAMAGE_OFFSET + 24],
      this.liveVisualSnapshot[REPLAY_DAMAGE_OFFSET + 25]
    );
    if (this.activeEntry?.rig.steeringWheel) {
      this.activeEntry.rig.steeringWheel.rotation.z =
        -this.liveVisualSnapshot[REPLAY_DAMAGE_OFFSET + 9] * 4.5;
    }
    // Camera hand-back, no jump and no residual offset: a chase angle
    // chosen during playback keeps orbiting the live wreck (same as
    // orbiting during the crash itself); onboard snaps back onto the
    // live eye point so driving away is never left with a frozen
    // world-space camera; untouched playback restores the pre-replay
    // orbit state and the live loop lerps to its default framing.
    if (
      !this.replayCamUserControlled &&
      this.state.camera === 'chase' &&
      (this.liveCameraSnapshot === 'cockpit' ||
        this.liveCameraSnapshot === 'hood')
    ) {
      // Untouched playback: hand back the onboard view Hugo was in
      // before replay forced the external default.
      this.state.camera = this.liveCameraSnapshot;
      this.userOrbitedDuringCrash = false;
      this.updateOnboardCamera(this.state.camera, 1.0);
    } else if (this.state.camera === 'cockpit' || this.state.camera === 'hood') {
      this.userOrbitedDuringCrash = false;
      this.updateOnboardCamera(this.state.camera, 1.0);
    } else if (this.state.camera === 'chase') {
      this.userOrbitedDuringCrash =
        this.replayCamUserControlled || this.liveUserOrbitedSnapshot;
      this.prevFollowX = this.physics.cabinCenterX;
      this.prevFollowY = this.physics.cabinCenterY;
      this.prevFollowZ = this.physics.cabinCenterZ;
      this.hasPrevFollow = true;
    } else {
      this.userOrbitedDuringCrash = this.liveUserOrbitedSnapshot;
    }
    this.replayCamUserControlled = false;
    this.replayCamHasPrev = false;
    this.shadowDirty = true;
    this.emitTelemetry(true, telemetry);
    this.onReplayStateChange?.(false, this.replayAvailableSec());
    this.requestRender();
  }

  private clearReplayRecording(): void {
    if (this.replayActive) this.stopReplay();
    this.dummyReplay = [];
    this.replayBuffer?.clear();
    this.replayRecordClockSec = 0;
    this.replayRecordAccSec = 0;
    this.replayFrozen = false;
    this.replaySettleSec = 0;
  }

  /** Capture wheels + driven damage state + anchors/panels/debris. */
  private captureReplayVisual(out: Float32Array): void {
    out.fill(0);
    const entry = this.activeEntry;
    if (entry) {
      for (let i = 0; i < Math.min(4, entry.rig.wheels.length); i++) {
        const w = entry.rig.wheels[i];
        const o = REPLAY_WHEEL_OFFSET + i * REPLAY_WHEEL_STRIDE;
        out[o] = w.pivot.position.x;
        out[o + 1] = w.pivot.position.y;
        out[o + 2] = w.pivot.position.z;
        out[o + 3] = w.pivot.quaternion.x;
        out[o + 4] = w.pivot.quaternion.y;
        out[o + 5] = w.pivot.quaternion.z;
        out[o + 6] = w.pivot.quaternion.w;
        out[o + 7] = w.spinGroup.rotation.x;
        out[o + 8] = w.pivot.visible ? 1 : 0;
        out[o + 9] = w.detached ? 1 : 0;
      }
      entry.rigidAnchors.captureReplayAnchors(out);
      entry.deformer.captureReplayDetached(out);
    }
    const phys = this.physics;
    const t = phys.getTelemetry();
    const d = REPLAY_DAMAGE_OFFSET;
    out[d] = t.windshieldDamage;
    out[d + 1] = t.headlightDamage;
    out[d + 2] = Math.min(1, Math.max(t.frontalCrushCm, t.sideCrushCm) / 95);
    out[d + 3] = phys.engineFireIntensity;
    out[d + 4] = phys.engineSmokeIntensity;
    out[d + 5] = t.airbagFront;
    out[d + 6] = t.airbagSide;
    out[d + 7] = t.isBraking ? 1 : 0;
    out[d + 8] = t.isReversing ? 1 : 0;
    out[d + 9] = phys.driveSteerRad;
    out[d + 10] =
      (phys.glassBroken.windshield ? 1 : 0) |
      (phys.glassBroken.doorGlassL ? 2 : 0) |
      (phys.glassBroken.doorGlassR ? 4 : 0) |
      (phys.glassBroken.rearGlass ? 8 : 0);
    out[d + 11] = phys.getHingedPanelAngle('hood');
    out[d + 12] = phys.getHingedPanelAngle('doorL');
    out[d + 13] = phys.getHingedPanelAngle('doorR');
    out[d + 14] = phys.getHingedPanelAngle('trunk');
    const cs = phys.chassisSplit;
    out[d + 15] = cs.active ? 1 : 0;
    out[d + 16] = cs.splitZRest;
    out[d + 17] = cs.rearOffsetX;
    out[d + 18] = cs.rearOffsetY;
    out[d + 19] = cs.rearOffsetZ;
    out[d + 20] = cs.rearPitch;
    out[d + 21] = cs.rearYaw;
    out[d + 22] = cs.rearRoll;
    out[d + 23] = phys.hasImpacted ? 1 : 0;
    out[d + 24] = this.spoiler.state.lift01;
    out[d + 25] = this.spoiler.state.angleDeg;
    // Low-obstacle trio (Hugo 2027-01-01): trolley/wall poses replay
    // with the car — approach intact, crush only at impact.
    const sideTrolley = phys.getSideLowTrolleyState();
    out[d + 26] = sideTrolley.x;
    out[d + 27] = sideTrolley.z;
    out[d + 28] = sideTrolley.crushM;
    out[d + 29] = sideTrolley.wheelSpinRad;
    const offsetTrolley = phys.getOffsetLowTrolleyState();
    out[d + 30] = offsetTrolley.offsetZ;
    out[d + 31] = offsetTrolley.crushM;
    out[d + 32] = offsetTrolley.wheelSpinRad;
    out[d + 33] = offsetTrolley.frameBendRad;
    out[d + 34] = phys.getOffsetLowWallState().crushM;
    this.crashEffects.captureReplayDebris(out);
  }

  /** Pose wheel pivots/spin from a recorded visual frame. */
  private applyReplayWheels(visual: Float32Array, detachedOnly = false): void {
    const entry = this.activeEntry;
    if (!entry) return;
    for (let i = 0; i < Math.min(4, entry.rig.wheels.length); i++) {
      const w = entry.rig.wheels[i];
      const o = REPLAY_WHEEL_OFFSET + i * REPLAY_WHEEL_STRIDE;
      if (detachedOnly && visual[o + 9] < 0.5 && !w.detached) continue;
      w.pivot.position.set(visual[o], visual[o + 1], visual[o + 2]);
      w.pivot.quaternion.set(visual[o + 3], visual[o + 4], visual[o + 5], visual[o + 6]);
      w.spinGroup.rotation.x = visual[o + 7];
      w.pivot.visible = visual[o + 8] > 0.5;
      w.spinGroup.visible = visual[o + 8] > 0.5;
    }
  }

  private recordReplayFrame(simDt: number): void {
    if (this.replayActive || this.physics.phase === 'idle') return;
    // Freeze the recording shortly after a crash settles so the intact
    // approach cannot scroll out of the 15 s ring while Hugo waits.
    // Driving away again (limp/respawn speed) starts a fresh segment.
    const speedKmhNow =
      this.physics.phase === 'driving'
        ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
        : Math.abs(this.physics.carForwardSpeedMs) * 3.6;
    if (this.replayFrozen) {
      if (
        this.physics.phase === 'impact' ||
        (this.physics.phase === 'driving' && speedKmhNow > 15)
      ) {
        this.clearReplayRecording();
      } else {
        return;
      }
    } else if (
      this.physics.hasImpacted &&
      (this.physics.phase === 'settled' || speedKmhNow < 3)
    ) {
      this.replaySettleSec += simDt;
      if (this.replaySettleSec > 2.0) {
        this.replayFrozen = true;
        return;
      }
    } else {
      this.replaySettleSec = 0;
    }
    const nodeCount = this.physics.nodes.length;
    if (!this.replayBuffer || this.replayBuffer.nodeCount !== nodeCount) {
      this.replayBuffer = new ReplayRingBuffer(nodeCount);
      this.replayNodeScratch = new Float32Array(nodeCount * 3);
      this.replayNodeStateScratch = new Float32Array(nodeCount * 3);
      this.replayRecordNodeStateScratch = new Float32Array(nodeCount * 3);
    }
    this.replayRecordClockSec += simDt;
    this.replayRecordAccSec += simDt;
    if (this.replayRecordAccSec < 1 / REPLAY_SAMPLE_HZ) return;
    this.replayRecordAccSec = 0;
    if (!this.replayNodeScratch) this.replayNodeScratch = new Float32Array(nodeCount * 3);
    this.physics.copyNodePositions(this.replayNodeScratch);
    const speedKmh =
      this.physics.phase === 'driving'
        ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
        : Math.abs(this.physics.carForwardSpeedMs) * 3.6;
    if (!this.replayRecordNodeStateScratch) {
      this.replayRecordNodeStateScratch = new Float32Array(nodeCount * 3);
    }
    const ns = this.replayRecordNodeStateScratch;
    const nodes = this.physics.nodes;
    for (let i = 0; i < nodeCount; i++) {
      ns[i * 3] = nodes[i].damage;
      ns[i * 3 + 1] = nodes[i].bendPlasticRad;
      ns[i * 3 + 2] = nodes[i].abrasion;
    }
    this.captureReplayVisual(this.replayRecordVisualScratch);
    let trafficCount = 0;
    if (this.trafficEnabled && this.trafficManager) {
      const agents = this.trafficManager.agents;
      trafficCount = Math.min(REPLAY_MAX_TRAFFIC, agents.length);
      for (let c = 0; c < trafficCount; c++) {
        const a = agents[c];
        const b = c * REPLAY_TRAFFIC_STRIDE;
        this.replayRecordTrafficScratch[b] = a.id;
        this.replayRecordTrafficScratch[b + 1] = a.x;
        this.replayRecordTrafficScratch[b + 2] = a.y;
        this.replayRecordTrafficScratch[b + 3] = a.z;
        this.replayRecordTrafficScratch[b + 4] = a.yaw;
        this.replayRecordTrafficScratch[b + 5] = a.pitchRad;
        this.replayRecordTrafficScratch[b + 6] = a.rollRad;
        this.replayRecordTrafficScratch[b + 7] = a.hazardsOn ? 1 : 0;
      }
    }
    this.dummyReplay.push({ t: this.replayRecordClockSec, joints: this.dummySim.snapshot() });
    while (this.dummyReplay.length > 0 && this.replayRecordClockSec - this.dummyReplay[0].t > 16) {
      this.dummyReplay.shift();
    }
    this.replayBuffer.push(
      this.replayRecordClockSec,
      this.replayNodeScratch,
      this.replayRecordTrafficScratch,
      trafficCount,
      this.autoHazardsTriggered || this.state.hazardsOn,
      speedKmh,
      this.physics.driveRpm,
      this.replayRecordVisualScratch,
      ns,
      this.physics.hasImpacted
    );
  }

  private stepReplayPlayback(dt: number): void {
    if (!this.replayBuffer || !this.replayNodeScratch) {
      this.stopReplay();
      return;
    }
    this.replayTimeSec += dt;
    if (this.replayTimeSec >= this.replayEndTimeSec) {
      this.stopReplay();
      return;
    }
    if (!this.replayNodeStateScratch) {
      this.replayNodeStateScratch = new Float32Array(this.physics.nodes.length * 3);
    }
    const meta = this.replayBuffer.sample(
      this.replayTimeSec,
      this.replayNodeScratch,
      this.replayTrafficScratch,
      this.replayVisualScratch,
      this.replayNodeStateScratch
    );
    if (!meta) {
      this.stopReplay();
      return;
    }
    if (this.trafficManager && this.trafficRenderer) {
      for (let c = 0; c < meta.trafficCount; c++) {
        const b = c * REPLAY_TRAFFIC_STRIDE;
        const id = this.replayTrafficScratch[b];
        const agent = this.trafficManager.agents.find((a) => a.id === id);
        if (!agent) continue;
        agent.x = this.replayTrafficScratch[b + 1];
        agent.y = this.replayTrafficScratch[b + 2];
        agent.z = this.replayTrafficScratch[b + 3];
        agent.yaw = this.replayTrafficScratch[b + 4];
        agent.pitchRad = this.replayTrafficScratch[b + 5];
        agent.rollRad = this.replayTrafficScratch[b + 6];
        agent.hazardsOn = this.replayTrafficScratch[b + 7] > 0.5;
      }
      this.trafficRenderer.sync(this.trafficManager.agents, this.replayTimeSec, this.camera.position.x, this.camera.position.z, 520);
    }
    this.physics.applyNodePositions(this.replayNodeScratch);
    const blinkOn = Math.floor(this.replayTimeSec * 2.6) % 2 === 0;
    this.activeEntry?.rig.hazardLights.setState(meta.hazardsOn && blinkOn);
    // Recorded visual state first (damage override + detached panels
    // re-attached/posed), then forced body upload. Live phase is usually
    // 'settled' with the deformer finalized, which used to freeze the
    // body as the wreck while only the wheels replayed.
    const visual = this.replayVisualScratch;
    this.activeEntry?.deformer.applyReplayVisual(visual, this.replayNodeStateScratch);
    const telemetry = this.syncVisualsFromPhysics(dt, false, false, true);
    // Wheels/anchors/debris from the recording, after the live sync that
    // would otherwise freeze spin (live speed ~0) and skip detached wheels.
    this.applyReplayWheels(visual);
    this.activeEntry?.rigidAnchors.applyReplayAnchors(visual);
    this.crashEffects.applyReplayDebris(visual);
    if (this.dummyMesh && this.dummyReplay.length > 0) {
      let best = this.dummyReplay[0];
      for (const f of this.dummyReplay) {
        if (Math.abs(f.t - this.replayTimeSec) < Math.abs(best.t - this.replayTimeSec)) best = f;
      }
      this.dummySim.restore(best.joints);
      this.dummyMesh.update(this.dummySim, this.state.camera === 'cockpit');
    }
    const d = REPLAY_DAMAGE_OFFSET;
    this.materials.applyCrashDamage(visual[d], visual[d + 1], visual[d + 2], visual[d + 3]);
    this.materials.setDrivingLights(visual[d + 7] > 0.5, visual[d + 8] > 0.5);
    this.activeEntry?.rig.airbags.setDeploy(visual[d + 5], visual[d + 6]);
    this.studio.updateSideLowTrolley({
      ...this.physics.getSideLowTrolleyState(),
      x: visual[d + 26],
      z: visual[d + 27],
      crushM: visual[d + 28],
      wheelSpinRad: visual[d + 29],
    });
    this.studio.updateOffsetLowTrolley({
      ...this.physics.getOffsetLowTrolleyState(),
      offsetZ: visual[d + 30],
      crushM: visual[d + 31],
      wheelSpinRad: visual[d + 32],
      frameBendRad: visual[d + 33],
    });
    this.studio.updateOffsetLowWall({ crushM: visual[d + 34] });
    this.activeEntry?.rig.spoiler?.setPose(visual[d + 24], visual[d + 25]);
    if (this.activeEntry?.rig.steeringWheel) {
      this.activeEntry.rig.steeringWheel.rotation.z = -visual[d + 9] * 4.5;
    }
    this.activeEntry?.rig.dashboard.update(
      meta.speedKmh,
      meta.rpm,
      visual[d + 8] > 0.5 ? 'R' : meta.speedKmh > 1 ? 'D' : 'N',
      performance.now()
    );
    this.shadowDirty = true;
    telemetry.speedKmh = meta.speedKmh;
    telemetry.rpm = meta.rpm;
    this.emitTelemetry(false, telemetry);
    // Camera: default framing until Hugo grabs it, then his chosen
    // offset follows the replayed car with no snap-back. This used to
    // rewrite the default chase/onboard pose every frame regardless of
    // input, so dragging during a replay visibly fought the playback
    // and forced the camera back to normal.
    const camAnchor = this.replayCamAnchor;
    camAnchor.x = this.physics.cabinCenterX;
    camAnchor.y = this.physics.cabinCenterY;
    camAnchor.z = this.physics.cabinCenterZ;
    if (
      !this.replayCamUserControlled &&
      (this.state.camera === 'chase' ||
        this.state.camera === 'cockpit' ||
        this.state.camera === 'hood')
    ) {
      // dt = 0 is the first replay frame: snap (alpha 1), a zero lerp
      // left the camera at the live wreck while the car replayed its
      // approach tens of metres away.
      if (this.state.camera === 'chase') {
        this.updateCrashChaseCamera(dt <= 0 ? 1.0 : 1 - Math.exp(-5.5 * dt));
      } else {
        this.updateOnboardCamera(
          this.state.camera,
          dt <= 0 ? 1.0 : 1 - Math.exp(-18.0 * dt)
        );
      }
    } else if (this.replayCamHasPrev) {
      // User-grabbed chase/onboard, plus car-relative presets
      // (hero/front/side/rear/wheel) even untouched: keep the offset,
      // follow the replayed car. World-fixed presets
      // (grid100/overview/wall) stay put, as live.
      if (this.state.camera === 'cockpit' || this.state.camera === 'hood') {
        // Look-around: eye + gaze carried rigidly with the cabin.
        rigidReplayOnboardCamera(
          this.camera.position,
          this.controls.target,
          this.replayCamPrevAnchor,
          this.replayCamPrevBasis,
          camAnchor,
          this.physics.livePose
        );
        this.controls.update();
      } else if (
        this.state.camera === 'chase' ||
        this.state.camera === 'hero' ||
        this.state.camera === 'front' ||
        this.state.camera === 'side' ||
        this.state.camera === 'rear' ||
        this.state.camera === 'wheel'
      ) {
        // Orbit: keep the exact angle/distance/pan, track the car.
        translateReplayOrbitCamera(
          this.camera.position,
          this.controls.target,
          this.replayCamPrevAnchor,
          camAnchor
        );
        this.controls.update();
      }
      // grid100/overview/wall-side/wall-34: free orbit around a fixed
      // lab viewpoint, nothing to follow.
    }
    this.replayCamPrevAnchor.x = camAnchor.x;
    this.replayCamPrevAnchor.y = camAnchor.y;
    this.replayCamPrevAnchor.z = camAnchor.z;
    const pose = this.physics.livePose;
    this.replayCamPrevBasis.rx = pose.rx;
    this.replayCamPrevBasis.ry = pose.ry;
    this.replayCamPrevBasis.rz = pose.rz;
    this.replayCamPrevBasis.ux = pose.ux;
    this.replayCamPrevBasis.uy = pose.uy;
    this.replayCamPrevBasis.uz = pose.uz;
    this.replayCamPrevBasis.fx = pose.fx;
    this.replayCamPrevBasis.fy = pose.fy;
    this.replayCamPrevBasis.fz = pose.fz;
    this.replayCamHasPrev = true;
    this.crashAudio.updateContinuousAudio({
      rpm: Math.max(820, meta.rpm),
      throttle: 0,
      speedKmh: meta.speedKmh,
      boostBar: -0.55,
      tireSlip: 0,
      engineSmoke: 0,
      slowMoScale: 1,
      active: !this.isSoftwareGl,
    });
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


  // ------------------------------------------------------------------
  // Node grabber: BeamNG-style mouse tether on the soft-body cage.
  // G / HUD button toggles; hover highlights a node, drag on a node pulls
  // it with a capped spring inside the physics substep, drag elsewhere
  // orbits, release lets the physics settle. Disabled during Replay.
  // ------------------------------------------------------------------

  private installExternalForceHook(phys: SoftBodyCarPhysics): void {
    phys.externalForceHook = (h) => {
      if (phys !== this.physics) return;
      if (this.grabberNodeId >= 0) {
        const node = phys.nodes[this.grabberNodeId];
        if (node) applyGrabberForce(node, this.grabberTarget);
      }
      // Props step inside the 1000 Hz solver substep while external
      // interaction is live, so car contact and cage deformation are one
      // coupled integrator. Otherwise they step at frame rate (below).
      if (this.throwableEntries.length > 0 && phys.externalInteractionActive) {
        stepThrowables(
          this.throwableEntries.map((e) => e.body),
          h,
          this.throwableEnv()
        );
      }
    };
  }

  private throwableGroundY(x: number, z: number): number {
    if (this.mapMode === 'forest' || this.mapMode === 'forest-mist') return forestGroundHeightAt(x, z);
    if (this.mapMode === 'grid') return sampleWorldGroundHeight(x, z);
    return 0;
  }

  private throwableEnv() {
    const launching =
      this.physics.phase === 'accelerating' || this.physics.phase === 'cruising';
    return {
      groundY: (x: number, z: number) => this.throwableGroundY(x, z),
      // No prop interference with a crash launch approach.
      carNodes: launching ? null : this.physics.nodes,
      onCarContact: (_body: ThrowableBody, intensity01: number) => {
        this.physics.wakeForExternalInteraction();
        if (this.throwableSoundCooldownSec <= 0 && intensity01 > 0.14) {
          this.throwableSoundCooldownSec = 0.14;
          this.crashAudio.playImpact(
            Math.min(1.2, 0.25 + intensity01),
            false,
            this.getEffectiveSlowMoScale()
          );
        }
      },
    };
  }

  /** Throw a prop from the camera along its view direction. Power 0..1. */
  public throwObject(kind: ThrowableKind, power01: number): boolean {
    if (this.replayActive) return false;
    const power = Math.max(0, Math.min(1, power01));
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const cabin = new THREE.Vector3(
      this.physics.cabinCenterX,
      this.physics.cabinCenterY,
      this.physics.cabinCenterZ
    );
    const camDist = this.camera.position.distanceTo(cabin);
    let origin: THREE.Vector3;
    if (camDist > 3) {
      origin = this.camera.position.clone().addScaledVector(dir, 1.3);
    } else {
      // Cockpit/hood camera: spawn ahead of the car, not inside it.
      const pose = this.physics.livePose;
      const fl = Math.hypot(pose.fx, pose.fz) || 1;
      origin = new THREE.Vector3(
        cabin.x + (pose.fx / fl) * 3.4,
        cabin.y + 0.7,
        cabin.z + (pose.fz / fl) * 3.4
      );
    }
    const speed = throwSpeedForPower(power);
    const vel = dir.clone().multiplyScalar(speed);
    vel.y += 1.4 + 2.6 * power;
    this.spawnThrowable(kind, origin, vel, power);
    return true;
  }

  /** Drop a prop just in front of the car (spawn/place without throwing). */
  public dropObject(kind: ThrowableKind): boolean {
    if (this.replayActive) return false;
    const pose = this.physics.livePose;
    const fl = Math.hypot(pose.fx, pose.fz) || 1;
    const fx = pose.fx / fl;
    const fz = pose.fz / fl;
    const x = this.physics.cabinCenterX + fx * 3.4;
    const z = this.physics.cabinCenterZ + fz * 3.4;
    const origin = new THREE.Vector3(x, this.throwableGroundY(x, z) + 1.15, z);
    this.spawnThrowable(kind, origin, new THREE.Vector3(fx * 0.4, 0, fz * 0.4), 0.15);
    return true;
  }

  private spawnThrowable(
    kind: ThrowableKind,
    origin: THREE.Vector3,
    vel: THREE.Vector3,
    power: number
  ): void {
    // Perf-safe cap: oldest prop is removed first.
    while (this.throwableEntries.length >= MAX_THROWABLES) {
      const old = this.throwableEntries.shift();
      if (old) this.throwableGroup?.remove(old.mesh);
    }
    this.throwableSpawnCount++;
    const spin = this.throwableSpawnCount % 2 === 0 ? 1 : -1;
    let angVel = { x: spin * (1.5 + 3 * power), y: spin * 1.2, z: -spin * (1 + 2.5 * power) };
    if (kind === 'wheel') {
      // Backspin around the axle perpendicular to travel: rolls on landing.
      const speed = Math.hypot(vel.x, vel.z);
      if (speed > 0.5) {
        angVel = { x: (vel.z / speed) * speed * 1.6, y: 0, z: (-vel.x / speed) * speed * 1.6 };
      }
    }
    const body = createThrowable(
      kind,
      { x: origin.x, y: origin.y, z: origin.z },
      { x: vel.x, y: vel.y, z: vel.z },
      angVel
    );
    const mesh = this.throwableFactory.build(kind);
    mesh.position.set(body.x, body.y, body.z);
    this.throwableGroup?.add(mesh);
    this.throwableEntries.push({ body, mesh });
    this.shadowDirty = true;
    this.requestRender();
  }

  public clearThrowables(): void {
    for (const e of this.throwableEntries) this.throwableGroup?.remove(e.mesh);
    this.throwableEntries = [];
    if (this.grabberNodeId < 0) this.physics.endExternalInteraction();
    this.requestRender();
  }

  public throwableCount(): number {
    return this.throwableEntries.length;
  }

  /**
   * Frame-rate prop stepping + lifecycle. While external interaction is
   * live the solver hook steps props at 1000 Hz instead; here we only
   * sync meshes, expire far-away props and end external interaction once
   * nothing awake is near the car (so the wreck can settle again).
   */
  private stepThrowablesFrame(dt: number): boolean {
    if (this.throwableEntries.length === 0) return false;
    this.throwableSoundCooldownSec = Math.max(0, this.throwableSoundCooldownSec - dt);
    if (!this.physics.externalInteractionActive) {
      stepThrowables(
        this.throwableEntries.map((e) => e.body),
        dt * this.getEffectiveSlowMoScale(),
        this.throwableEnv()
      );
    }
    const cx = this.physics.cabinCenterX;
    const cz = this.physics.cabinCenterZ;
    let anyAwake = false;
    let anyAwakeNearCar = false;
    this.throwableEntries = this.throwableEntries.filter((e) => {
      const far = Math.hypot(e.body.x - cx, e.body.z - cz) > 90 || e.body.y < -10;
      if (far) {
        this.throwableGroup?.remove(e.mesh);
        return false;
      }
      e.mesh.position.set(e.body.x, e.body.y, e.body.z);
      e.mesh.quaternion.set(e.body.qx, e.body.qy, e.body.qz, e.body.qw);
      if (!e.body.sleeping) {
        anyAwake = true;
        if (Math.hypot(e.body.x - cx, e.body.z - cz) < 9) anyAwakeNearCar = true;
      }
      return true;
    });
    if (anyAwake) this.shadowDirty = true;
    if (
      this.physics.externalInteractionActive &&
      this.grabberNodeId < 0 &&
      !anyAwakeNearCar
    ) {
      this.physics.endExternalInteraction();
    }
    return anyAwake;
  }

  private initGrabberVisuals(): void {
    const group = new THREE.Group();
    group.name = 'NodeGrabber';
    group.visible = false;
    const count = this.physics.nodes.length;
    this.grabberNodePositions = new Float32Array(count * 3);
    this.grabberNodeColors = new Float32Array(count * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.grabberNodePositions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.grabberNodeColors, 3));
    this.grabberPointsGeo = geo;
    const dotCanvas = document.createElement('canvas');
    dotCanvas.width = 64;
    dotCanvas.height = 64;
    const dotCtx = dotCanvas.getContext('2d');
    if (dotCtx) {
      const dotGrad = dotCtx.createRadialGradient(32, 32, 4, 32, 32, 30);
      dotGrad.addColorStop(0, 'rgba(255,255,255,1)');
      dotGrad.addColorStop(0.55, 'rgba(255,255,255,0.9)');
      dotGrad.addColorStop(1, 'rgba(255,255,255,0)');
      dotCtx.fillStyle = dotGrad;
      dotCtx.fillRect(0, 0, 64, 64);
    }
    const dotTex = new THREE.CanvasTexture(dotCanvas);
    const points = new THREE.Points(
      geo,
      new THREE.PointsMaterial({
        map: dotTex,
        alphaTest: 0.05,
        size: 0.085,
        sizeAttenuation: true,
        vertexColors: true,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      })
    );
    points.frustumCulled = false;
    points.renderOrder = 30;
    group.add(points);

    const highlight = new THREE.Mesh(
      new THREE.SphereGeometry(0.07, 20, 14),
      new THREE.MeshBasicMaterial({
        color: 0xffb020,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
        depthWrite: false,
      })
    );
    highlight.renderOrder = 31;
    highlight.visible = false;
    highlight.frustumCulled = false;
    this.grabberHighlight = highlight;
    group.add(highlight);

    const targetMarker = new THREE.Mesh(
      new THREE.SphereGeometry(0.035, 14, 10),
      new THREE.MeshBasicMaterial({
        color: 0xff5030,
        transparent: true,
        opacity: 0.95,
        depthTest: false,
        depthWrite: false,
      })
    );
    targetMarker.renderOrder = 31;
    targetMarker.visible = false;
    targetMarker.frustumCulled = false;
    this.grabberTargetMarker = targetMarker;
    group.add(targetMarker);

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.BufferAttribute(this.grabberLinePositions, 3));
    this.grabberLineGeo = lineGeo;
    const line = new THREE.Line(
      lineGeo,
      new THREE.LineBasicMaterial({
        color: 0xffb020,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
        depthWrite: false,
      })
    );
    line.renderOrder = 31;
    line.frustumCulled = false;
    line.visible = false;
    line.name = 'grabber-tether';
    group.add(line);

    this.grabberGroup = group;
    this.scene.add(group);
    this.updateGrabberVisuals();
  }

  private updateGrabberVisuals(): void {
    if (!this.grabberNodePositions || !this.grabberNodeColors || !this.grabberPointsGeo) return;
    const nodes = this.physics.nodes;
    const pos = this.grabberNodePositions;
    const col = this.grabberNodeColors;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      pos[i * 3] = n.x;
      pos[i * 3 + 1] = n.y;
      pos[i * 3 + 2] = n.z;
      if (i === this.grabberNodeId) {
        col[i * 3] = 1.0; col[i * 3 + 1] = 0.32; col[i * 3 + 2] = 0.12;
      } else if (i === this.grabberHoverNodeId) {
        col[i * 3] = 1.0; col[i * 3 + 1] = 0.85; col[i * 3 + 2] = 0.15;
      } else {
        col[i * 3] = 0.15; col[i * 3 + 1] = 0.85; col[i * 3 + 2] = 0.9;
      }
    }
    this.grabberPointsGeo.attributes.position.needsUpdate = true;
    this.grabberPointsGeo.attributes.color.needsUpdate = true;

    const focusId = this.grabberNodeId >= 0 ? this.grabberNodeId : this.grabberHoverNodeId;
    const focus = focusId >= 0 ? nodes[focusId] : null;
    if (this.grabberHighlight) {
      this.grabberHighlight.visible = !!focus;
      if (focus) {
        this.grabberHighlight.position.set(focus.x, focus.y, focus.z);
        const mat = this.grabberHighlight.material as THREE.MeshBasicMaterial;
        mat.color.setHex(this.grabberNodeId >= 0 ? 0xff5030 : 0xffb020);
      }
    }
    const dragging = this.grabberNodeId >= 0 && focus;
    if (this.grabberTargetMarker) {
      this.grabberTargetMarker.visible = !!dragging;
      if (dragging) {
        this.grabberTargetMarker.position.set(
          this.grabberTarget.x,
          this.grabberTarget.y,
          this.grabberTarget.z
        );
      }
    }
    const line = this.grabberGroup?.getObjectByName('grabber-tether');
    if (line) line.visible = !!dragging;
    if (dragging && this.grabberLineGeo) {
      this.grabberLinePositions[0] = focus.x;
      this.grabberLinePositions[1] = focus.y;
      this.grabberLinePositions[2] = focus.z;
      this.grabberLinePositions[3] = this.grabberTarget.x;
      this.grabberLinePositions[4] = this.grabberTarget.y;
      this.grabberLinePositions[5] = this.grabberTarget.z;
      this.grabberLineGeo.attributes.position.needsUpdate = true;
    }
  }

  public isGrabberMode(): boolean {
    return this.grabberMode;
  }

  /** Toggle grabber mode. Refused during Replay. Returns the actual mode. */
  public setGrabberMode(on: boolean): boolean {
    if (on && this.replayActive) return false;
    if (this.grabberMode === on) return this.grabberMode;
    this.grabberMode = on;
    if (!on) {
      this.releaseGrab();
      this.grabberHoverNodeId = -1;
      this.renderer.domElement.style.cursor = '';
    }
    if (this.grabberGroup) this.grabberGroup.visible = on;
    if (on) this.updateGrabberVisuals();
    this.onGrabberModeChange?.(on);
    this.requestRender();
    return this.grabberMode;
  }

  private releaseGrab(): void {
    if (this.grabberNodeId >= 0) {
      this.grabberNodeId = -1;
      this.controls.enabled = true;
      const propAwakeNearCar = this.throwableEntries.some(
        (e) =>
          !e.body.sleeping &&
          Math.hypot(
            e.body.x - this.physics.cabinCenterX,
            e.body.z - this.physics.cabinCenterZ
          ) < 9
      );
      if (!propAwakeNearCar) this.physics.endExternalInteraction();
      this.renderer.domElement.style.cursor = this.grabberMode ? 'grab' : '';
      this.updateGrabberVisuals();
      this.requestRender();
    }
  }

  private grabberRay(e: PointerEvent): { origin: GrabVec3; dir: GrabVec3 } | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return null;
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(ndc, this.camera);
    return {
      origin: {
        x: raycaster.ray.origin.x,
        y: raycaster.ray.origin.y,
        z: raycaster.ray.origin.z,
      },
      dir: { x: raycaster.ray.direction.x, y: raycaster.ray.direction.y, z: raycaster.ray.direction.z },
    };
  }

  private handleGrabberPointerDown(e: PointerEvent): void {
    if (!this.grabberMode || this.replayActive) return;
    if (e.target !== this.renderer.domElement) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const ray = this.grabberRay(e);
    if (!ray) return;
    const pick = pickNodeAlongRay(this.physics.nodes, ray.origin, ray.dir);
    if (!pick) return; // miss: OrbitControls gets the drag, camera orbits
    if (!this.physics.wakeForExternalInteraction()) return; // crash launch running
    e.preventDefault();
    e.stopPropagation();
    const node = this.physics.nodes[pick.nodeId];
    this.grabberNodeId = pick.nodeId;
    this.grabberHoverNodeId = pick.nodeId;
    this.grabberStart = { x: node.x, y: node.y, z: node.z };
    this.grabberTarget = { x: node.x, y: node.y, z: node.z };
    this.grabberPlanePoint.set(node.x, node.y, node.z);
    this.camera.getWorldDirection(this.grabberPlaneNormal);
    this.controls.enabled = false;
    this.renderer.domElement.style.cursor = 'grabbing';
    this.updateGrabberVisuals();
    this.requestRender();
  }

  private handleGrabberPointerMove(e: PointerEvent): void {
    if (!this.grabberMode || this.replayActive) return;
    if (this.grabberNodeId >= 0) {
      const ray = this.grabberRay(e);
      if (!ray) return;
      const n = this.grabberPlaneNormal;
      const denom = ray.dir.x * n.x + ray.dir.y * n.y + ray.dir.z * n.z;
      if (Math.abs(denom) < 1e-6) return;
      const t =
        ((this.grabberPlanePoint.x - ray.origin.x) * n.x +
          (this.grabberPlanePoint.y - ray.origin.y) * n.y +
          (this.grabberPlanePoint.z - ray.origin.z) * n.z) /
        denom;
      if (t < 0) return;
      const raw = {
        x: ray.origin.x + ray.dir.x * t,
        y: ray.origin.y + ray.dir.y * t,
        z: ray.origin.z + ray.dir.z * t,
      };
      const groundY =
        this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? forestGroundHeightAt(raw.x, raw.z) + 0.06 : 0.06;
      this.grabberTarget = clampGrabTarget(raw, this.grabberStart, groundY);
      this.updateGrabberVisuals();
      this.requestRender();
      return;
    }
    if (e.target !== this.renderer.domElement) return;
    const ray = this.grabberRay(e);
    if (!ray) return;
    const pick = pickNodeAlongRay(this.physics.nodes, ray.origin, ray.dir);
    const hover = pick ? pick.nodeId : -1;
    if (hover !== this.grabberHoverNodeId) {
      this.grabberHoverNodeId = hover;
      this.renderer.domElement.style.cursor = hover >= 0 ? 'grab' : '';
      this.updateGrabberVisuals();
      this.requestRender();
    }
  }

  private handleGrabberPointerUp(_e: PointerEvent): void {
    if (this.grabberNodeId >= 0) this.releaseGrab();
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
    const suspThump = phys.drainSuspensionThump();
    if (playAudio && suspThump > 0.08) {
      this.crashAudio.playSuspensionThump(suspThump);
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
      // Deterministic stepping also advances the dummy (ejection /
      // sprawl verification without real-time time dilation).
      this.updateDummy(dt, true);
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
    this.replayCamUserControlled = false;
    this.replayCamHasPrev = false;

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
      const active = this.getActiveFleetVehicle();
      if (active) active.paintId = next.paint;
      this.emitVehiclesList();
    }
    if (prev.caliper !== next.caliper) {
      this.materials.applyCaliper(getCaliperFinish(next.caliper));
      const active = this.getActiveFleetVehicle();
      if (active) active.caliperId = next.caliper;
    }
    if (prev.lightMode !== next.lightMode) {
      for (const fv of this.fleet) {
        fv.materials.applyLightMode(next.lightMode);
      }
      this.opponentMaterials.applyLightMode(next.lightMode);
      this.updateVehicleLighting();
    }
    if (prev.hazardsOn !== next.hazardsOn) {
      if (this.autoHazardsTriggered && !this.autoHazardsDismissed) {
        this.autoHazardsDismissed = true;
        this.autoHazardsTriggered = false;
        this.opponentAutoHazards = false;
        this.suppressManualHazards = next.hazardsOn;
        this.activeEntry?.rig.hazardLights.setState(false);
        this.opponentEntry?.rig.hazardLights.setState(false);
        this.requestRender();
      } else {
        this.suppressManualHazards = false;
        this.activeEntry?.rig.hazardLights.setState(next.hazardsOn);
      }
    }
    if (prev.studio !== next.studio) {
      // Animated day/night transition. The env TEXTURE still swaps
      // instantly (PMREM per theme); the animated environmentIntensity
      // softens it. Rig applyTheme begins its transition, then
      // setWeather re-begins from the same displayed state toward the
      // same target (same tick: no jump, no double fade).
      this.beginAtmosphereTransition(() => {
        const envVariant = this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 'forest' : 'grid';
        let cachedEnv = this.envRenderTargetCache.get(`${envVariant}:${next.studio}`);
        if (!cachedEnv) {
          cachedEnv = createAutomotiveStudioEnvironment(
            this.renderer,
            next.studio,
            this.cloudRenderTarget.texture,
            envVariant
          );
          this.envRenderTargetCache.set(`${envVariant}:${next.studio}`, cachedEnv);
        }
        this.envRenderTarget = cachedEnv;
        this.scene.environment = this.envRenderTarget.texture;
        this.studio.applyTheme(getStudioTheme(next.studio), this.scene, this.renderer);
        this.applyQualityAndResolution();
        this.applyAtmosphereTargets(next.studio, this.weather);
        this.trafficRenderer?.setNightMode(next.studio !== 'daylight');
            this.studio.setWeather?.(this.weather);
        this.updateVehicleLighting();
        this.shadowDirty = true;
      });
    }

    if (cameraPresetTriggered) {
      this.userOrbitedDuringCrash = false;
      // C cycle / HUD camera buttons work during playback too: the new
      // preset's default framing takes over until Hugo grabs it again.
      this.replayCamUserControlled = false;
      this.replayCamHasPrev = false;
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

        // During replay the preset transition animation never runs
        // (stepAnimations returns early for playback), so snap instead
        // of leaving the camera frozen at the previous preset.
        if (this.isSoftwareGl || this.replayActive) {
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

    if (prev.hoodOpen !== next.hoodOpen) {
      this.hoodPoseFrozen = false;
      // Latch release pop: the hood jumps off its striker before
      // the struts take over (hoodPanel dynamics).
      if (next.hoodOpen && this.currentHoodAngle < 0.02) this.hoodAngVel = 0.35;
      if (this.isSoftwareGl && this.physics.phase === 'idle') {
        this.currentHoodAngle = next.hoodOpen ? HOOD_OPEN_ANGLE_RAD : 0;
        this.applyHoodPose(this.currentHoodAngle);
      }
    }

    if (prev.trunkOpen !== next.trunkOpen) {
      if (this.isSoftwareGl && this.physics.phase === 'idle') {
        this.currentTrunkAngle = next.trunkOpen ? this.trunkOpenAngleRad() : 0;
        this.applyTrunkPose(this.currentTrunkAngle);
      }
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
    const modelId = isPrimary ? this.activeModelId : this.getModelIdForEntry(entry);
    for (const w of entry.rig.wheels) {
      w.detached = false;
      w.vel.set(0, 0, 0);
      w.angVel.set(0, 0, 0);
      w.pivot.visible = true;
      w.spinGroup.visible = true;
      const archPose = computeArchSafeWheelPose({
        modelId,
        isFront: w.isFront,
        side: w.side,
        radius: w.radius,
        rawSteerRad: w.isFront && isPrimary ? this.currentSteerRad : 0,
        rawCamberRad: 0,
        bumpCompressionM: 0,
        isDeformed: false,
        suspensionCollapsed: false,
      });
      w.pivot.position.set(
        w.baseX + archPose.localOffsetX,
        w.baseY,
        w.baseZ + archPose.localOffsetZ
      );
      w.pivot.quaternion.identity();
      w.pivot.rotation.order = 'YXZ';
      w.pivot.rotation.set(0, archPose.steerRad, archPose.camberRad);
      w.spinGroup.rotation.set(0, 0, 0);
    }
  }

  private getModelIdForEntry(entry: MountedCarEntry): CarModelId {
    if (entry === this.activeEntry) return this.activeModelId;
    for (const fv of this.fleet) {
      if (fv.activeEntry === entry) return fv.modelId;
    }
    if (entry === this.opponentEntry) {
      return this.getDesiredOpponentModelId();
    }
    return this.activeModelId;
  }

  private getActiveBackstopWallZ(): number {
    const type = this.physics.impactType;
    const offset = isCrashExtensionType(type)
      ? CRASH_EXTENSION_SPEC[type].backstopOffset
      : type === 'ramp'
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
                  : type === 'side-mdb' || type === 'side-impact-low' || type === 'c2c-headon' || type === 'c2c-tbone'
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
      this.crashEffects.triggerPartDebrisBurst(ev);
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

  private stepDetachedWheelsFor(
    entry: MountedCarEntry,
    dt: number,
    ownerPhysics?: SoftBodyCarPhysics
  ): boolean {
    const clampedDt = Math.min(0.04, Math.max(0.0005, dt));
    const phys = ownerPhysics ?? this.physics;
    const wallLimitZ = phys.enableWorldObstacles
      ? 1e6
      : this.getActiveBackstopWallZ() - 0.36;
    let anyMoving = false;

    const hasPole =
      !phys.enableWorldObstacles &&
      !phys.forestMapMode &&
      (phys.impactType === 'pole' || phys.impactType === 'side-pole');
    const poleX = phys.laneOffsetX;
    const poleZ = GRID_MAP_SPEC.wallFrontZ + 0.20;
    const poleBuf = { x: 0, z: 0, vx: 0, vz: 0 };
    const lp = phys.livePose;
    const hullObb: CarHullObb = {
      cx: lp.x,
      cy: Math.max(0.54, lp.y),
      cz: lp.z,
      rx: lp.rx,
      ry: lp.ry,
      rz: lp.rz,
      ux: lp.ux,
      uy: lp.uy,
      uz: lp.uz,
      fx: lp.fx,
      fy: lp.fy,
      fz: lp.fz,
      halfW: BMW_DIMS.halfWidth * 0.88,
      halfH: 0.56,
      halfL: BMW_DIMS.halfLength * 0.86,
    };
    const hullBuf = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 };
    const fricBuf = { vx: 0, vz: 0 };

    for (const w of entry.rig.wheels) {
      if (!w.detached) continue;

      w.vel.y -= 9.81 * clampedDt;
      w.pivot.position.x += w.vel.x * clampedDt;
      w.pivot.position.y += w.vel.y * clampedDt;
      w.pivot.position.z += w.vel.z * clampedDt;

      // Keep detached wheels outside the car's crushed hull OBB (zero clipping through fenders/doors!)
      hullBuf.x = w.pivot.position.x;
      hullBuf.y = w.pivot.position.y;
      hullBuf.z = w.pivot.position.z;
      hullBuf.vx = w.vel.x;
      hullBuf.vy = w.vel.y;
      hullBuf.vz = w.vel.z;
      if (resolveCarHullPushOut(hullBuf, hullObb, w.radius * 0.62, 0.30)) {
        w.pivot.position.set(hullBuf.x, hullBuf.y, hullBuf.z);
        w.vel.set(hullBuf.vx, hullBuf.vy, hullBuf.vz);
      }

      if (hasPole) {
        poleBuf.x = w.pivot.position.x;
        poleBuf.z = w.pivot.position.z;
        poleBuf.vx = w.vel.x;
        poleBuf.vz = w.vel.z;
        if (resolvePoleCylinderBounce(poleBuf, poleX, poleZ, 0.22 + w.radius * 0.72, 0.38)) {
          w.pivot.position.x = poleBuf.x;
          w.pivot.position.z = poleBuf.z;
          w.vel.x = poleBuf.vx;
          w.vel.z = poleBuf.vz;
        }
      }

      // Bounce off concrete barrier face
      if (w.pivot.position.z > wallLimitZ) {
        w.pivot.position.z = wallLimitZ;
        if (w.vel.z > 0) {
          w.vel.z = -w.vel.z * 0.40;
          w.vel.x *= 0.82;
          w.angVel.y += w.side * 3.0;
        }
      }

      // Dynamic floor height: full tire radius when upright, settling down to sidewall thickness (~0.155m) when tipped flat!
      const tiltMag = Math.min(1, Math.abs(Math.sin(w.pivot.rotation.z)));
      const terrainY = phys.forestMapMode
          ? forestGroundHeightAt(w.pivot.position.x, w.pivot.position.z)
          : 0;
      const groundY = terrainY + THREE.MathUtils.lerp(w.radius, 0.155, tiltMag);

      if (w.pivot.position.y < groundY) {
        w.pivot.position.y = groundY;
        if (Math.abs(w.vel.y) > 0.65) {
          w.vel.y = -w.vel.y * 0.34;
          w.vel.x *= 0.72;
          w.vel.z *= 0.72;
          w.angVel.multiplyScalar(0.78);
        } else {
          w.vel.y = 0;
          fricBuf.vx = w.vel.x;
          fricBuf.vz = w.vel.z;
          // Higher Coulomb drag once tipped flat on its sidewall; lighter rolling friction while still upright
          applyGroundCoulombFriction(fricBuf, tiltMag > 0.45 ? 7.8 : 2.6, clampedDt);
          w.vel.x = fricBuf.vx;
          w.vel.z = fricBuf.vz;
          w.angVel.y *= Math.exp(-3.8 * clampedDt);
          const horizSpeed = Math.hypot(w.vel.x, w.vel.z);
          if (horizSpeed < 2.6) {
            const targetTip = w.side * (Math.PI * 0.49);
            w.pivot.rotation.z = THREE.MathUtils.lerp(
              w.pivot.rotation.z,
              targetTip,
              1 - Math.exp(-4.8 * clampedDt)
            );
            w.angVel.z *= Math.exp(-5.2 * clampedDt);
          }
        }
      }

      w.pivot.rotation.order = 'YXZ';
      w.pivot.rotation.y += w.angVel.y * clampedDt;
      w.pivot.rotation.z += w.angVel.z * clampedDt;
      const rollRate = w.vel.z / Math.max(0.2, w.radius) + w.angVel.x * 0.35;
      w.spinGroup.rotation.x += rollRate * clampedDt;

      const isAirborne = w.pivot.position.y > groundY + 0.015;
      const energy = w.vel.lengthSq() + w.angVel.lengthSq() * 0.04;
      if (isAirborne || energy > 0.015) {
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
    if (this.isSoftwareGl) return;

    // 1. High-energy crash impact camera shake
    const intensity = Math.max(
      this.physics.impactShakeIntensity,
      this.isCarToCarMode(this.physics.impactType) ? this.opponentPhysics.impactShakeIntensity : 0
    );
    if (intensity > 0.01 && this.physics.phase === 'impact') {
      const t = performance.now() * 0.065;
      const amp = Math.min(0.11, intensity * 0.095);
      this.lastShakeOffset.set(
        Math.sin(t * 1.9) * amp * 0.65,
        Math.cos(t * 2.7) * amp,
        Math.sin(t * 2.3) * amp * 0.45
      );
      this.camera.position.add(this.lastShakeOffset);
      return;
    }

    // 2. Subtle visceral road-surface micro-rumble + bent-wheel shudder during post-crash driving
    if (
      (this.physics.phase === 'driving' || this.physics.phase === 'impact') &&
      (this.state.camera === 'chase' ||
        this.state.camera === 'cockpit' ||
        this.state.camera === 'hood')
    ) {
      const speedKmh =
        this.physics.phase === 'driving'
          ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
          : Math.abs(this.physics.carForwardSpeedMs) * 3.6;
      const nowS = performance.now() * 0.001;
      const shake =
        this.physics.phase === 'driving'
          ? computeHighSpeedRoadShake(speedKmh, nowS, this.getEffectiveSlowMoScale())
          : { x: 0, y: 0, z: 0 };
      const mech = this.physics.getMechanicalDamageState();
      const maxWobble = Math.max(
        mech.wheelWobble[0],
        mech.wheelWobble[1],
        mech.wheelWobble[2],
        mech.wheelWobble[3]
      );
      if (maxWobble > 0.015 && speedKmh > 4) {
        const wobScale = Math.min(1, speedKmh / 40) * maxWobble;
        const wobAmp = Math.min(0.022, wobScale * 0.14);
        const freq = 10 + Math.min(28, speedKmh * 0.45);
        shake.x += Math.sin(nowS * freq) * wobAmp;
        shake.y += Math.cos(nowS * freq * 1.9) * wobAmp * 0.65;
      }
      // drft_realism: faint tire-scrub shake while sliding (chase only).
      if (this.physics.phase === 'driving' && this.state.camera === 'chase') {
        const scrub = chaseDriftCamera(
          this.physics.driveDriftAngleDeg,
          this.physics.driveTireSlip,
          speedKmh
        ).scrubShakeM;
        if (scrub > 0.0005) {
          shake.x += Math.sin(nowS * 47.0) * scrub;
          shake.y += Math.cos(nowS * 61.0) * scrub * 0.7;
        }
      }
      if (shake.x !== 0 || shake.y !== 0 || shake.z !== 0) {
        this.lastShakeOffset.set(shake.x, shake.y, shake.z);
        this.camera.position.add(this.lastShakeOffset);
      }
    }
  }

  private applyDoorPose(angle: number): void {
    if (!this.activeEntry) return;
    const mech = this.physics.getMechanicalDamageState();
    const effAngleL = mech.doorJammedL ? 0 : angle;
    const effAngleR = mech.doorJammedR ? 0 : angle;
    for (const p of this.activeEntry.rig.leftDoorPivots) {
      p.rotation.y = -effAngleL;
    }
    for (const p of this.activeEntry.rig.rightDoorPivots) {
      p.rotation.y = effAngleR;
    }
    this.shadowDirty = true;
  }

  /**
   * Rotate the hood panel meshes around the measured hinge line
   * (rear edge of the hood). Geometry is baked in car-local coords
   * with identity mesh transforms, so position = hinge - R * hinge.
   * Idle/showcase only: crash, drive and repair reset it to 0 and
   * the deformer/detach system owns the panel from there.
   */
  private applyHoodPose(angle: number): void {
    if (!this.activeEntry) return;
    const hinge = this.activeEntry.rig.hoodHinge;
    if (!hinge) return;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const py = hinge.y - (hinge.y * cos + hinge.z * sin);
    const pz = hinge.z - (-hinge.y * sin + hinge.z * cos);
    for (const dm of this.activeEntry.rig.deformableMeshes) {
      if (dm.panel !== 'hood') continue;
      dm.mesh.rotation.set(-angle, 0, 0);
      dm.mesh.position.set(0, py, pz);
    }
    this.shadowDirty = true;
  }

  /** Tailgate (pickup) opens to horizontal; trunk lids to 0.85 rad. */
  private trunkOpenAngleRad(): number {
    return this.activeEntry?.rig.trunkHingeMode === 'tailgate' ? 1.45 : TRUNK_OPEN_ANGLE_RAD;
  }

  private applyTrunkPose(angleIn: number): void {
    if (!this.activeEntry) return;
    const hinge = this.activeEntry.rig.trunkHinge;
    if (!hinge) return;
    // Lid: rear edge swings up (+angle). Tailgate: top edge swings
    // rearward/down around the low hinge (-angle), ending horizontal.
    const angle = this.activeEntry.rig.trunkHingeMode === 'tailgate' ? -angleIn : angleIn;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const py = hinge.y - (hinge.y * cos - hinge.z * sin);
    const pz = hinge.z - (hinge.y * sin + hinge.z * cos);
    for (const dm of this.activeEntry.rig.deformableMeshes) {
      if (dm.panel !== 'trunk') continue;
      dm.mesh.rotation.set(angle, 0, 0);
      dm.mesh.position.set(0, py, pz);
    }
    this.shadowDirty = true;
  }

  private applySteerPose(rad: number): void {
    if (!this.activeEntry) return;
    const modelId = this.activeModelId;
    for (const w of this.activeEntry.rig.wheels) {
      if (w.detached) continue;
      const archPose = computeArchSafeWheelPose({
        modelId,
        isFront: w.isFront,
        side: w.side,
        radius: w.radius,
        rawSteerRad: w.isFront ? rad : 0,
        rawCamberRad: 0,
        bumpCompressionM: 0,
        isDeformed: false,
        suspensionCollapsed: false,
      });
      if (this.physics.phase === 'idle') {
        w.pivot.position.set(
          w.baseX + archPose.localOffsetX,
          w.baseY,
          w.baseZ + archPose.localOffsetZ
        );
      }
      w.pivot.rotation.order = 'YXZ';
      w.pivot.rotation.set(0, archPose.steerRad, archPose.camberRad);
    }
    if (this.activeEntry.rig.steeringWheel) {
      this.activeEntry.rig.steeringWheel.rotation.z = -rad * 4.5;
    }
  }

  private updateOnboardCamera(mode: 'cockpit' | 'hood', lerpAlpha: number): void {
    this.resetDriftCameraBank();
    const p = this.physics.livePose;
    // Per-model measured anchors (tall SUV != coupe offsets), car-local
    // meters converted to offsets from the cabin center (y ~0.65).
    const anchors = this.activeEntry?.rig.cameraAnchors;
    const eye = anchors?.eye ?? { x: 0.34, y: 1.06, z: -0.34 };
    const hood = anchors?.hood ?? { x: 0.0, y: 1.38, z: 0.35 };
    const ex = mode === 'cockpit' ? eye.x : hood.x;
    const ey = (mode === 'cockpit' ? eye.y : hood.y) - 0.65;
    const ez = mode === 'cockpit' ? eye.z : hood.z;

    let tx = mode === 'cockpit' ? eye.x - 0.1 : 0.0;
    const ty = (mode === 'cockpit' ? eye.y - 0.14 : hood.y - 0.66) - 0.65;
    const tz = mode === 'cockpit' ? 2.8 : 6.2;

    // Look into the turn like a real driver: gaze shifts toward the steering
    // direction, proportional to steer angle and fading in with speed.
    if (mode === 'cockpit' && this.physics.phase === 'driving') {
      const speedKmh = Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6;
      const speedGate = THREE.MathUtils.clamp((speedKmh - 15) / 60, 0, 1);
      const steer = THREE.MathUtils.clamp(this.physics.driveSteerRad, -0.5, 0.5);
      tx += steer * 0.55 * speedGate;
    }

    // Partial roll compensation (cockpit only): a real driver's head
    // counter-rolls ~30-50% of body roll, so the horizon tilts less than the
    // cabin. Fades out beyond ~20 deg roll so rollovers still track fully.
    // Hood cam stays bolted to the body, like a real hood mount.
    let rx = p.rx, ry = p.ry, rz = p.rz;
    let ux = p.ux, uy = p.uy, uz = p.uz;
    if (mode === 'cockpit') {
      const roll = Math.atan2(p.ry, p.uy);
      const comp =
        0.4 * THREE.MathUtils.clamp(1 - (Math.abs(roll) - 0.35) / 0.35, 0, 1);
      if (comp > 0.001 && Math.abs(roll) > 0.001) {
        const a = comp * roll;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        rx = p.rx * ca - p.ux * sa;
        ry = p.ry * ca - p.uy * sa;
        rz = p.rz * ca - p.uz * sa;
        ux = p.ux * ca + p.rx * sa;
        uy = p.uy * ca + p.ry * sa;
        uz = p.uz * ca + p.rz * sa;
      }
    }

    const cx = this.physics.cabinCenterX;
    const cy = this.physics.cabinCenterY;
    const cz = this.physics.cabinCenterZ;
    _targetCamPos.set(
      cx + rx * ex + ux * ey + p.fx * ez,
      cy + ry * ex + uy * ey + p.fy * ez,
      cz + rz * ex + uz * ey + p.fz * ez
    );
    _targetLookAt.set(
      cx + rx * tx + ux * ty + p.fx * tz,
      cy + ry * tx + uy * ty + p.fy * tz,
      cz + rz * tx + uz * ty + p.fz * tz
    );

    // Rigidly anchored to the car: exponential position smoothing lags
    // behind by ~v * dt * (1-a)/a (about 1.3 m at 100 km/h, 2.6 m at
    // 200), which pushed the cockpit camera back into the seat and the
    // hood camera into the windshield at speed. Only the FOV is damped.
    this.camera.position.copy(_targetCamPos);
    this.controls.target.copy(_targetLookAt);
    const onboardSpeedKmh =
      this.physics.phase === 'driving'
        ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
        : Math.abs(this.physics.carForwardSpeedMs) * 3.6;
    const baseOnboardFov = computeOnboardSpeedFov(mode, onboardSpeedKmh);
    const desiredFov = this.computeResponsiveFov(baseOnboardFov, this.camera.aspect);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, lerpAlpha);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  /** drft_realism banking lives only in driving chase; everywhere else
   *  (lab NCAP cams, replay, onboard, presets) the horizon is level. */
  private resetDriftCameraBank(): void {
    this.driftCamBankDeg = 0;
    this.driftCamOffsetM = 0;
    this.driftCamFovKick = 0;
    this.camera.up.set(0, 1, 0);
  }

  private updateCrashChaseCamera(lerpAlpha: number): void {
    const cz = this.physics.cabinCenterZ;
    const cx = this.physics.cabinCenterX;
    const cy = this.physics.cabinCenterY;
    const wallZ = GRID_MAP_SPEC.wallFrontZ;
    const type = this.physics.impactType;

    // Interactive BeamNG Chase Follow Camera:
    // Active in Idle, Free-Drive, AND open-world Highway/Lago di Sera/Free-Drive impacts so hitting traffic
    // NEVER yanks the camera away to the Grid Map's wallZ (102.397 m)!
    const stayInChaseCamera =
      this.physics.phase === 'idle' ||
      this.physics.phase === 'driving' ||
      this.mapMode === 'forest' ||
      this.mapMode === 'forest-mist' ||
      this.physics.isFreeDriveActive;
    if (stayInChaseCamera) {
      const p = this.physics.livePose;
      const fwdLen = Math.hypot(p.fx, p.fz) || 1;
      const hx = p.fx / fwdLen;
      const hz = p.fz / fwdLen;
      const vMag =
        this.physics.phase === 'driving'
          ? Math.hypot(this.physics.driveVx, this.physics.driveVz)
          : Math.abs(this.physics.carForwardSpeedMs);
      const speedKmh = vMag * 3.6;

      // drft_realism: banking / lateral offset / FOV+distance kick /
      // look-at velocity blend, driving chase only (never lab/replay).
      const driftCam =
        this.physics.phase === 'driving' && !this.replayActive
          ? chaseDriftCamera(
              this.physics.driveDriftAngleDeg,
              this.physics.driveTireSlip,
              speedKmh
            )
          : { bankingDeg: 0, lateralOffsetM: 0, fovKickDeg: 0, distKickM: 0, lookVelBlend: 0, scrubShakeM: 0 };

      // Blend car heading with actual velocity direction: DRFT chase
      // follows the trajectory, car sideways in frame. In a slide the
      // velocity weight rises to ~0.8 (was 0.52 cap).
      let targetDirX = hx;
      let targetDirZ = hz;
      if (vMag > 3.5 && this.physics.carForwardSpeedMs > 1.5) {
        const vxUnit = this.physics.driveVx / vMag;
        const vzUnit = this.physics.driveVz / vMag;
        const velWeight = THREE.MathUtils.clamp(
          (vMag - 3.5) / 14 + driftCam.lookVelBlend * 0.45,
          0,
          0.8
        );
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

      const rig = computeChaseCameraRig(
        speedKmh,
        this.physics.driveLongG,
        this.physics.phase === 'driving'
      );

      const driftSmooth = lerpAlpha >= 0.99 ? 1 : Math.min(1, lerpAlpha * 0.85);
      this.driftCamBankDeg += (driftCam.bankingDeg - this.driftCamBankDeg) * driftSmooth;
      this.driftCamOffsetM += (driftCam.lateralOffsetM - this.driftCamOffsetM) * driftSmooth;
      this.driftCamFovKick += (driftCam.fovKickDeg - this.driftCamFovKick) * driftSmooth;

      // Frame taller/longer vehicles (V8 SUV) from their measured size:
      // coupe rig would sit below the SUV roofline at speed.
      const anchors = this.activeEntry?.rig.cameraAnchors;
      const bodyH = Number.isFinite(anchors?.bodyHeight) ? anchors!.bodyHeight : 1.393;
      const bodyL = Number.isFinite(anchors?.bodyLength) ? anchors!.bodyLength : 4.794;
      const extraH = Math.max(0, bodyH - 1.393);
      const extraL = Math.max(0, bodyL - 4.794);
      // Hard clearance from the measured body box: nose is aligned at
      // +2.397 m, so the rear overhang behind the cabin origin is
      // bodyLength - 2.397 (Demon 2.62 m). The chase eye must stay
      // well behind it and above the roofline for ANY model, never
      // inside the shell / near plane.
      const rearExtent = Math.max(2.397, bodyL - 2.397);
      const distBack = Math.max(
        rig.distBack + extraL * 0.85 + driftCam.distKickM,
        rearExtent + 2.4
      );
      // Lateral offset toward the velocity side (left vector of chase dir).
      const latX = cdz * this.driftCamOffsetM;
      const latZ = -cdx * this.driftCamOffsetM;
      _targetCamPos.set(
        cx - cdx * distBack + latX,
        Math.max(
          cy + 0.72 + extraH * 0.9,
          cy + rig.camH - 0.65 + extraH * 0.9,
          cy - 0.65 + bodyH + 0.42
        ),
        cz - cdz * distBack + latZ
      );
      // Look-at blends from heading toward velocity direction in a slide.
      let lookDirX = hx;
      let lookDirZ = hz;
      if (driftCam.lookVelBlend > 0.01 && vMag > 3.5) {
        const w = driftCam.lookVelBlend;
        lookDirX = hx * (1 - w) + (this.physics.driveVx / vMag) * w;
        lookDirZ = hz * (1 - w) + (this.physics.driveVz / vMag) * w;
        const lLen = Math.hypot(lookDirX, lookDirZ) || 1;
        lookDirX /= lLen;
        lookDirZ /= lLen;
      }
      _targetLookAt.set(
        cx + lookDirX * rig.lookAheadZ,
        Math.max(cy - 0.25, cy + rig.lookAtYOffset + extraH * 0.4),
        cz + lookDirZ * rig.lookAheadZ
      );

      if (lerpAlpha >= 0.99) {
        this.camera.position.copy(_targetCamPos);
        this.controls.target.copy(_targetLookAt);
      } else {
        this.camera.position.lerp(_targetCamPos, lerpAlpha);
        this.controls.target.lerp(_targetLookAt, lerpAlpha);
      }
      const desiredFov = this.computeResponsiveFov(
        rig.fov + this.driftCamFovKick,
        this.camera.aspect
      );
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, lerpAlpha);
      this.camera.updateProjectionMatrix();
      // Banking: tilt camera up around the view axis (OrbitControls
      // honours object.up). Smoothed state decays to level off-drift.
      if (Math.abs(this.driftCamBankDeg) > 0.01) {
        const bankRad = THREE.MathUtils.degToRad(this.driftCamBankDeg);
        const viewX = _targetLookAt.x - this.camera.position.x;
        const viewZ = _targetLookAt.z - this.camera.position.z;
        const viewLen = Math.hypot(viewX, viewZ) || 1;
        const rightX = -viewZ / viewLen;
        const rightZ = viewX / viewLen;
        this.camera.up.set(
          rightX * Math.sin(bankRad),
          Math.cos(bankRad),
          rightZ * Math.sin(bankRad)
        );
      } else {
        this.camera.up.set(0, 1, 0);
      }
      this.controls.update();
      return;
    }

    // Lab / NCAP / obstacle cameras: horizon always level.
    this.resetDriftCameraBank();

    const isBeamObstacle =
      type === 'ramp' ||
      type === 'pillars' ||
      type === 'blocks' ||
      type === 'wedge' ||
      type === 'bumps';

    let desiredBaseFov = isBeamObstacle ? 40 : 36;

    if (type === 'side-mdb' || type === 'side-impact-low') {
      // Side barrier camera: elevated 3/4 lab view framing BOTH the
      // driver side and the incoming trolley (arena or low lane).
      const mdb =
        type === 'side-impact-low'
          ? this.physics.getSideLowTrolleyState()
          : this.physics.getMdbState();
      const midX = 0.5 * (cx + Math.min(cx + 5.5, mdb.x));
      _targetCamPos.set(midX + 4.4, 3.05, cz - 7.4);
      _targetLookAt.set(midX + 0.35, 0.78, cz + 0.15);
      desiredBaseFov = 38;
    } else if (type === 'side-pole') {
      // Euro NCAP 75° Oblique Pole camera in the permanent pole lane!
      const laneX = this.physics.laneOffsetX;
      const nearPoleT = THREE.MathUtils.smoothstep(cz, wallZ - 14, wallZ - 1.5);
      _targetCamPos.set(
        THREE.MathUtils.lerp(cx + 4.6, laneX + 5.1, nearPoleT),
        THREE.MathUtils.lerp(2.3, 2.55, nearPoleT),
        THREE.MathUtils.lerp(cz - 6.8, wallZ - 5.2, nearPoleT)
      );
      _targetLookAt.set(
        THREE.MathUtils.lerp(cx, laneX + (cx - laneX) * 0.45, nearPoleT),
        0.82,
        THREE.MathUtils.lerp(cz + 1.4, wallZ - 0.25, nearPoleT)
      );
      desiredBaseFov = 38;
    } else if (type === 'c2c-headon' || type === 'c2c-tbone') {
      // Wide dynamic Dual-Car camera centered cleanly on the midpoint between BOTH cars!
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
      // Dynamic proving-ground camera: starts rear-3/4, swings wide front-side 3/4 as car hits obstacle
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
      // Smoothly transition from rear-3/4 chase camera to dramatic front-3/4 impact camera in the permanent obstacle lane!
      const laneX = this.physics.laneOffsetX;
      const nearWallT = THREE.MathUtils.smoothstep(cz, wallZ - 18, wallZ - 3.5);
      const chaseX = cx - 4.4;
      const chaseY = 1.95;
      const chaseZ = cz - 6.8;

      const wallX = laneX + 5.95;
      const wallY = 2.05;
      const wallCamZ = wallZ - 4.8;

      _targetCamPos.set(
        THREE.MathUtils.lerp(chaseX, wallX, nearWallT),
        THREE.MathUtils.lerp(chaseY, wallY, nearWallT),
        THREE.MathUtils.lerp(chaseZ, wallCamZ, nearWallT)
      );
      _targetLookAt.set(
        THREE.MathUtils.lerp(cx, laneX + (cx - laneX) * 0.45 + 0.15, nearWallT),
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
    const nextFov = THREE.MathUtils.lerp(this.camera.fov, desiredFov, lerpAlpha);
    if (Math.abs(nextFov - this.camera.fov) > 0.01) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }
    this.controls.update();
  }

  private syncSingleCarVisuals(
    entry: MountedCarEntry,
    phys: SoftBodyCarPhysics,
    mats: ReturnType<typeof createCarMaterials>,
    isOpponent: boolean,
    simDt: number,
    forceNormals: boolean,
    updateAnchors: boolean,
    forceDeformer = false
  ): CrashTelemetry {
    entry.deformer.update(phys, forceNormals || true, forceDeformer);
    if (updateAnchors) {
      entry.rigidAnchors.update(phys, simDt);
    }

    const rollSpeed = phys.carForwardSpeedMs;
    const cabinPose = phys.livePose;
    if (phys.phase === 'driving') {
      // Keep tires aligned upright on asphalt (yaw-only base) while sprung body rolls & pitches independently above them!
      const fwdLen = Math.sqrt(cabinPose.fx * cabinPose.fx + cabinPose.fz * cabinPose.fz) || 1;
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

    const modelId = this.getModelIdForEntry(entry);
    // phys.hasImpacted is the same flag telemetry reports, without
    // building a whole CrashTelemetry (beams loop + allocation) here;
    // the real telemetry is built once below.
    const isDeformed =
      phys.phase === 'impact' || phys.phase === 'settled' || phys.hasImpacted;

    const mechState = phys.getMechanicalDamageState();
    for (const w of entry.rig.wheels) {
      if (w.detached) continue;
      const hub = phys.getWheelHubState(w.isFront, w.side, w.baseX, w.baseY, w.baseZ);
      const cornerIdx = w.isFront ? (w.side > 0 ? 0 : 1) : (w.side > 0 ? 2 : 3);
      const wobbleVal = mechState.wheelWobble[cornerIdx];
      const wobbleSin = wobbleVal > 0.01 ? Math.sin(w.spinGroup.rotation.x) * wobbleVal * 0.55 : 0;
      const wobbleCos = wobbleVal > 0.01 ? Math.cos(w.spinGroup.rotation.x) * wobbleVal * 0.45 : 0;

      // Compute live sprung body arch height above this wheel corner so bump/roll/pitch never clip tire into fender!
      const sprungArchDeltaY =
        (cabinPose.y - 0.65) +
        cabinPose.ry * w.baseX +
        cabinPose.fy * w.baseZ;
      const rawBumpM = (hub.worldY - w.baseY) - sprungArchDeltaY;
      const archPose = computeArchSafeWheelPose({
        modelId,
        isFront: w.isFront,
        side: w.side,
        radius: w.radius,
        rawSteerRad: w.isFront ? hub.toeRad + wobbleSin : 0,
        rawCamberRad: hub.camberRad + wobbleCos,
        bumpCompressionM: rawBumpM,
        isDeformed,
        suspensionCollapsed: hub.suspensionHealth === 'collapsed',
      });

      // Ground-aware hub floor: while driving, wheelGroundY is the
      // contact-patch effective ground, and the tire may never sink
      // below it (minus 1 cm squash) even when the arch cap would
      // hold it inside a suspension-lane element. The bump-stop
      // projection lifts the body so the two agree; this covers the
      // transient. Post-crash the arch cap alone governs, as before.
      const drivingGroundY = phys.phase === 'driving' ? phys.wheelGroundY[cornerIdx] : 0;
      // Airborne wheel (past full droop): no ground floor — it hangs
      // at the droop cap under the arch instead of stretching to the
      // ground (Hugo 2026-12-28: wheels never left the ground).
      const wheelAirborne =
        phys.phase === 'driving' && isUpright && !phys.wheelGrounded[cornerIdx];
      const minY = wheelAirborne
        ? // Hang at droop under the arch (never stretch to ground).
          w.baseY + sprungArchDeltaY - 0.18
        : isUpright
          ? drivingGroundY +
            (hub.suspensionHealth === 'collapsed' ? w.radius * 0.66 : w.radius * 0.88)
          : 0.16;
      const maxArchSafeY = isUpright
        ? w.baseY + sprungArchDeltaY + archPose.clampedBumpM
        : hub.worldY;
      const wheelY = computeVisualWheelY({
        hubY: hub.worldY,
        archCapY: isUpright ? maxArchSafeY : hub.worldY,
        groundY: drivingGroundY,
        radius: w.radius,
        minY,
        // Ground floor only when the ground is within suspension
        // travel of the arch; otherwise the wheel hangs at droop
        // instead of stretching to a ground metres below (Downhill).
        applyGroundFloor:
          isUpright &&
          phys.phase === 'driving' &&
          !wheelAirborne &&
          drivingGroundY > w.baseY + sprungArchDeltaY - 0.3,
      });

      const worldX =
        hub.worldX +
        _wheelBasisX.x * archPose.localOffsetX +
        _wheelBasisZ.x * archPose.localOffsetZ;
      const worldZ =
        hub.worldZ +
        _wheelBasisX.z * archPose.localOffsetX +
        _wheelBasisZ.z * archPose.localOffsetZ;
      w.pivot.position.set(worldX, wheelY, worldZ);

      const finalToe = w.isFront ? archPose.steerRad : hub.toeRad + wobbleSin;
      _wheelLocalEuler.set(0, finalToe, archPose.camberRad, 'YXZ');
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

    if (!isOpponent && entry.rig.steeringWheel && (phys.phase === 'driving' || phys.phase === 'impact')) {
      const frontWobble = Math.max(mechState.wheelWobble[0], mechState.wheelWobble[1]);
      const frontWheelPhase = entry.rig.wheels[0]?.spinGroup.rotation.x ?? 0;
      const steerShimmy =
        frontWobble > 0.015 && Math.abs(rollSpeed) > 0.8
          ? Math.sin(frontWheelPhase) * frontWobble * 0.55
          : 0;
      entry.rig.steeringWheel.rotation.z = -(phys.driveSteerRad + mechState.steeringPullRad + steerShimmy) * 4.5;
      // Column follows the firewall/dashboard nodes into the cabin.
      const sw = entry.rig.steeringWheel;
      if (!sw.userData.restPos) sw.userData.restPos = sw.position.clone();
      const colOff = phys.getSteeringColumnOffset();
      sw.position.set(
        sw.userData.restPos.x + colOff.x,
        sw.userData.restPos.y + colOff.y,
        sw.userData.restPos.z + colOff.z
      );
    }

    const telemetry = phys.getTelemetry();
    if (!isOpponent) {
      const gearLabel = telemetry.isReversing
        ? 'R'
        : telemetry.gear > 0
          ? String(telemetry.gear)
          : 'N';
      entry.rig.dashboard.update(telemetry.speedKmh, telemetry.rpm, gearLabel, performance.now());
    }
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
      } else if (!this.autoHazardsTriggered && !this.autoHazardsDismissed) {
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
      if (this.studio.updateCarWheelShadows) {
        const wheels = entry.rig.wheels;
        const isX7 = this.activeModelId === 'bmw-x7-m60i';
        const isF82 = this.activeModelId === 'bmw-m4-f82';
        for (let i = 0; i < 4; i++) {
          const slot = this.wheelShadowScratch[i];
          const w = wheels[i];
          if (!w) {
            slot.grounded = false;
            continue;
          }
          slot.x = w.baseX;
          slot.z = w.baseZ;
          slot.yaw = w.isFront ? w.pivot.rotation.y : 0;
          slot.radius = w.radius;
          slot.grounded = !w.detached && w.pivot.visible;
        }
        this.studio.updateCarWheelShadows(
          this.wheelShadowScratch,
          isX7 ? 1.07 : isF82 ? 0.99 : 1.0,
          isX7 ? 1.07 : isF82 ? 0.98 : 1.0
        );
      }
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
    if (!isOpponent) {
      this.updateVehicleLighting(telemetry);
    }

    return telemetry;
  }

  private updateVehicleLighting(telemetry?: CrashTelemetry): void {
    const mode = this.state.lightMode;
    // Animated with the day/night transition (targets: Lago frank
    // day 0.06, other day 0.45, dusk 0.95, midnight 1.25).
    const nightBoost = this.atmoHeadlightBoost;

    const dmgL = telemetry?.leftHeadlightDamage ?? 0;
    const dmgR = telemetry?.rightHeadlightDamage ?? 0;
    const healthL = Math.max(0, 1 - dmgL * 1.15);
    const healthR = Math.max(0, 1 - dmgR * 1.15);

    // +18% folds in the removed foreground fill spot (see rig build).
    const beamBase = mode === 'full' ? 165 : mode === 'drl' ? 28 : 0;

    this.headlightSpotL.intensity = beamBase * nightBoost * healthL;
    this.headlightSpotR.intensity = beamBase * nightBoost * healthR;

    const anyHeadlightOn =
      this.headlightSpotL.intensity > 0.05 ||
      this.headlightSpotR.intensity > 0.05;

    // CRITICAL: NEVER toggle SpotLight.visible at runtime! Changing light.visible changes NUM_SPOT_LIGHTS in GLSL
    // and synchronously recompiles EVERY lit material shader in the scene (causing 1-4s freezes).
    // Keep all lights visible=true permanently and modulate solely via intensity.
    // NOTE: intensity 0 is NOT free — the BRDF/attenuation math still
    // runs per fragment; that is why the fill spot was removed
    // outright instead of merely dimmed (iteration 4).
    this.headlightSpotL.visible = true;
    this.headlightSpotR.visible = true;

    // Vivid crimson rear LED spill light & tight signature glow halos (brighter at dusk/night and when braking!)
    const isBrakingNow = this.physics.phase === 'driving' && this.physics.driveIsBraking;
    const tailBase = mode === 'full' ? 15 : mode === 'drl' ? 9 : isBrakingNow ? 20 : 0;
    const tailBoost = isBrakingNow ? 1.45 : 1.0;
    const tailNight = this.atmoTailLightBoost;
    const tailIntensity = tailBase * tailBoost * tailNight;
    this.taillightGlowLight.intensity = tailIntensity > 0.2 ? tailIntensity : 0;
    this.taillightGlowLight.visible = true;

    // Cheap fake-bloom coronas: the 4 additive sprites already existed but
    // were disabled. Lights are the brightest points in the dusk reference,
    // so head/tail halos scale with the animated night boost (faint by
    // day, saturated red + warm white at night). 4 sprites, zero passes;
    // real bloom (half-res, threshold 1.35) stays as-is.
    // Rain/night bokeh: wet lens + droplets fatten the coronas.
    const bokeh = this.atmoWetAmount * Math.min(1, nightBoost);
    // Halo floor scales with the boost too: the old fixed +0.03 kept a
    // visible corona even at the Lago frank-day boost (0.06). Cap keeps
    // Grid day / dusk / night exactly as before.
    const hlHalo =
      anyHeadlightOn && this.activeEntry
        ? Math.min(0.03 + nightBoost * 0.17, nightBoost * 0.24) + bokeh * 0.10
        : 0;
    const tlHalo =
      tailIntensity > 0.2 && this.activeEntry
        ? (0.02 + tailNight * 0.12 + bokeh * 0.06) * (isBrakingNow ? 1.4 : 1)
        : 0;
    const bokehScale = 1 + bokeh * 0.85;
    // Luxury/Demon: whole-lens emissives already read large; their
    // fake-bloom coronas are scaled down too (bloom threshold 1.35
    // untouched, soft optics in materials.ts do the emissive side).
    const haloScale =
      this.activeModelId === 'apex-luxury-sedan' ||
      this.activeModelId === 'apex-muscle-demon' ||
      this.activeModelId === 'apex-classic-sedan' ||
      this.activeModelId === 'apex-classic-hatch' ||
      this.activeModelId === 'apex-offroad-pickup'
        ? 0.55
        : 1;
    setHaloSprite(this.headlightSpriteL, hlHalo * healthL * haloScale, 0.42 * bokehScale * haloScale);
    setHaloSprite(this.headlightSpriteR, hlHalo * healthR * haloScale, 0.42 * bokehScale * haloScale);
    setHaloSprite(this.taillightSpriteL, tlHalo * haloScale, (isBrakingNow ? 0.56 : 0.44) * bokehScale * haloScale);
    setHaloSprite(this.taillightSpriteR, tlHalo * haloScale, (isBrakingNow ? 0.56 : 0.44) * bokehScale * haloScale);
    // Wet-road light streaks (additive ground planes, wet x night).
    const streakBase = this.atmoWetAmount * Math.min(1, nightBoost + 0.25);
    setStreakMesh(this.headlightStreak, anyHeadlightOn ? streakBase * 0.34 : 0, !!this.activeEntry);
    setStreakMesh(
      this.taillightStreak,
      tailIntensity > 0.2 ? streakBase * (isBrakingNow ? 0.30 : 0.20) : 0,
      !!this.activeEntry
    );

    if (!anyHeadlightOn && tailIntensity <= 0.2) return;

    const isSuv = this.activeModelId === 'bmw-x7-m60i';
    const isPickup = this.activeModelId === 'apex-offroad-pickup';
    const yLift = isSuv ? 0.24 : isPickup ? 0.38 : 0;

    // Position the vehicle lighting rig onto the active vehicle's live chassis pose
    const pose = this.physics.livePose;
    this.vehicleLightGroup.position.set(
      this.physics.cabinCenterX,
      this.physics.cabinCenterY - 0.65,
      this.physics.cabinCenterZ
    );
    _wheelBasisX.set(pose.rx, pose.ry, pose.rz);
    _wheelBasisY.set(pose.ux, pose.uy, pose.uz);
    _wheelBasisZ.set(pose.fx, pose.fy, pose.fz);
    _wheelRotMat.makeBasis(_wheelBasisX, _wheelBasisY, _wheelBasisZ);
    this.vehicleLightGroup.quaternion.setFromRotationMatrix(_wheelRotMat);

    const hlY = 0.72 + yLift;
    const hlX = isPickup ? 0.8 : 0.68;
    this.headlightSpotL.position.set(hlX, hlY, 2.24);
    this.headlightSpotR.position.set(-hlX, hlY, 2.24);
    this.headlightSpriteL.position.set(hlX, hlY, 2.3);
    this.headlightSpriteR.position.set(-hlX, hlY, 2.3);

    const tlY = isPickup ? 1.13 : isSuv ? 1.08 : 0.85;
    const tlZ = isPickup ? -3.45 : isSuv ? -2.36 : -2.26;
    const tlX = isPickup ? 0.9 : isSuv ? 0.68 : 0.62;
    this.taillightGlowLight.position.set(0, tlY - 0.06, tlZ - 0.14);
    this.taillightSpriteL.position.set(tlX, tlY, tlZ);
    this.taillightSpriteR.position.set(-tlX, tlY, tlZ);
  }

  private syncVisualsFromPhysics(
    simDt: number,
    forceNormals = false,
    updateAnchors = true,
    forceDeformer = false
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
      updateAnchors,
      forceDeformer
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
    this.studio.updateOffsetLowTrolley(this.physics.getOffsetLowTrolleyState());
    this.studio.updateSideLowTrolley(this.physics.getSideLowTrolleyState());
    this.studio.updateOffsetLowWall(this.physics.getOffsetLowWallState());

    if (this.showJBeam) {
      this.jbeamVisualizer.update(this.physics);
    }
    this.updateDummy(simDt);

    return telemetry;
  }

  /** Seatbelt toggle (touche B). Default: not worn. */
  public setSeatbelt(on: boolean): void {
    this.dummySim.setBelt(on);
    if (this.dummyMesh) this.dummyMesh.update(this.dummySim, this.state.camera === 'cockpit');
    this.requestRender();
  }
  public seatbeltOn(): boolean {
    return this.dummySim.beltOn;
  }

  private dummyAnchors(): DummyAnchors {
    const anchors = this.activeEntry?.rig.cameraAnchors;
    const eye = anchors?.eye ?? { x: 0.34, y: 1.06, z: -0.34 };
    const steer = { x: eye.x, y: eye.y - 0.27, z: eye.z + 0.58 };
    return {
      seat: { x: eye.x, y: steer.y - 0.28, z: steer.z - 0.41 },
      steer,
      steerRadius: 0.185,
      dashZ: steer.z + 0.30,
      roofY: (anchors?.bodyHeight ?? 1.42) - 0.06,
      doorX: eye.x + 0.46,
      tunnelX: eye.x - 0.52,
    };
  }

  private updateDummy(dt: number, force = false): void {
    if (!this.dummyMesh || this.replayActive) return;
    const nowMs = performance.now();
    if (!force && nowMs - this.dummyLastUpdateMs < 8) return;
    this.dummyLastUpdateMs = nowMs;
    const p = this.physics.livePose;
    const cabin = { x: p.x, y: p.y, z: p.z };
    let vel = { x: 0, y: 0, z: 0 };
    // Teleport guard: crash launch / respawn jumps the cabin tens of
    // metres in one frame; that is not a velocity (it ejected the
    // dummy at 95 m/s). Reset seated instead.
    if (this.dummyPrevCabin &&
        Math.hypot(cabin.x - this.dummyPrevCabin.x, cabin.y - this.dummyPrevCabin.y,
                   cabin.z - this.dummyPrevCabin.z) > 2.5) {
      this.dummySim.reset();
      this.dummyPrevCabin = cabin;
    } else if (this.dummyPrevCabin && dt > 0.0005) {
      vel = {
        x: (cabin.x - this.dummyPrevCabin.x) / dt,
        y: (cabin.y - this.dummyPrevCabin.y) / dt,
        z: (cabin.z - this.dummyPrevCabin.z) / dt,
      };
      const sp = Math.hypot(vel.x, vel.y, vel.z);
      if (sp > 95) { const k = 95 / sp; vel.x *= k; vel.y *= k; vel.z *= k; }
    }
    this.dummyPrevCabin = cabin;
    const pose = {
      origin: { x: p.x - p.ux * 0.65, y: p.y - p.uy * 0.65, z: p.z - p.uz * 0.65 },
      right: { x: p.rx, y: p.ry, z: p.rz },
      up: { x: p.ux, y: p.uy, z: p.uz },
      fwd: { x: p.fx, y: p.fy, z: p.fz },
    };
    const steer = this.physics.phase === 'driving' || this.physics.phase === 'impact'
      ? this.physics.driveSteerRad
      : this.currentSteerRad;
    this.dummySim.update(
      Math.max(dt, 0.001), pose, vel, steer, this.dummyAnchors(),
      (x, z) => this.throwableGroundY(x, z),
      this.physics.drivingControls.throttle,
      this.physics.drivingControls.brake
    );
    if (this.dummySim.windshieldBreakNow) {
      this.physics.glassBroken.windshield = true;
    }
    this.dummyMesh.update(this.dummySim, this.state.camera === 'cockpit');
  }

  public setHudVisible(visible: boolean): void {
    this.hudVisible = visible;
    if (visible) {
      this.emitTelemetry(true);
    }
  }

  public setGraphicsQuality(quality: GraphicsQualityId): void {
    this.graphicsQuality = quality;
    if (quality !== 'auto') this.autoTier = 0;
    this.applyQualityAndResolution();
  }

  public setResolutionScale(scale: ResolutionScaleId): void {
    this.resolutionScale = scale;
    this.applyQualityAndResolution();
  }

  private applyQualityAndResolution(preserveAdaptive = false): void {
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const q = this.graphicsQuality;

    // 1. Shadow quality & PBR environment intensity per Graphics Quality tier.
    // Environment intensity = per-map base x quality factor. The base comes
    // from the map rig when it defines one (Lago day 1.05 / night 0.26);
    // previously the Grid theme value (1.72) overwrote Lago on any quality
    // change, a +64% jump Hugo never asked for.
    const theme = getStudioTheme(this.state.studio);
    const envBase =
      this.studio.environmentIntensityBase?.(theme) ?? theme.envIntensity;
    // Photoreal contact shadows: PCFSoft on high/ultra only (extra
    // shadow taps), plain PCF elsewhere so 150% perf is protected.
    const desiredShadowType =
      (q === 'high' || q === 'ultra') && !this.isSoftwareGl
        ? THREE.PCFSoftShadowMap
        : THREE.PCFShadowMap;
    if (this.renderer.shadowMap.type !== desiredShadowType) {
      this.renderer.shadowMap.type = desiredShadowType;
      // Shadow type is baked into programs: refresh materials once on
      // the quality change (not per frame).
      this.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : mesh.material
            ? [mesh.material]
            : [];
        for (const m of mats) m.needsUpdate = true;
      });
    }
    // Env intensity = animated per-map base x quality factor. The rig
    // owns the displayed base (it animates during weather/day-night
    // transitions) and writes base*factor; overwriting
    // scene.environmentIntensity here would snap the transition.
    const envQualityFactor =
      q === 'low' ? 0.78 : q === 'medium' ? 0.92 : q === 'ultra' ? 1.06 : 1.0;
    if (q === 'low') {
      this.renderer.shadowMap.enabled = false;
      this.studio.setShadowQuality(false, 512);
    } else if (q === 'medium') {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.studio.setShadowQuality(true, 1024);
    } else if (q === 'ultra') {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      // 1536 over the ~15 m shadow frustum is ~1 cm/texel; 2048 cost
      // 78% more shadow pixels for no visible gain at 150% resolution.
      this.studio.setShadowQuality(true, 1536);
    } else if (q === 'high') {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.studio.setShadowQuality(true, 1536);
    } else if (this.autoTier >= 2) {
      // Auto tier 2 (EMA > 42 ms sustained, iteration 4): shadow map
      // stays ON at 512 (the old tier killed shadows + bloom — a
      // visible cliff Hugo rejected); the savings come from MSAA 0,
      // anisotropy 4, clarity/speed-blur off and 1-in-3 shadow
      // refresh while driving (renderFrame).
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.studio.setShadowQuality(true, 512);
    } else if (this.autoTier === 1) {
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.studio.setShadowQuality(true, 512);
    } else {
      // 'auto': balanced 1024 shadow map + 4-tap PCF for smooth 60 FPS even during screen recording
      this.renderer.shadowMap.enabled = !this.isSoftwareGl;
      this.studio.setShadowQuality(true, 1024);
    }
    if (this.studio.setEnvironmentQualityFactor) {
      this.studio.setEnvironmentQualityFactor(envQualityFactor);
    } else {
      this.scene.environmentIntensity = envBase * envQualityFactor;
    }

    // 1b. Anisotropic filtering per tier (road grain/markings at grazing
    // angles are where AF reads as "real"): low 2, medium 4, auto/high 8,
    // ultra 16. Retunes textures already in the scene; future loads use
    // this.maxAniso. Guarded so resolution-only changes skip the traverse.
    const targetAniso = Math.min(
      q === 'low'
        ? 2
        : q === 'medium' || (q === 'auto' && this.autoTier >= 2)
          ? 4
          : q === 'ultra'
            ? 16
            : 8,
      this.renderer.capabilities.getMaxAnisotropy()
    );
    this.maxAniso = targetAniso;
    if (targetAniso !== this.appliedAnisotropy) {
      this.appliedAnisotropy = targetAniso;
      const seen = new Set<THREE.Texture>();
      this.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        const mats = Array.isArray(mesh.material)
          ? mesh.material
          : mesh.material
            ? [mesh.material]
            : [];
        for (const mat of mats) {
          const m = mat as THREE.MeshStandardMaterial;
          for (const tex of [m.map, m.roughnessMap, m.bumpMap, m.normalMap]) {
            if (tex && !seen.has(tex)) {
              seen.add(tex);
              if (tex.anisotropy !== targetAniso) {
                tex.anisotropy = targetAniso;
                tex.needsUpdate = true;
              }
            }
          }
        }
      });
    }

    // 2. Resolution / Pixel Ratio (manual override or quality-based auto cap)
    if (this.resolutionScale !== 'auto') {
      const manualDpr = parseFloat(this.resolutionScale);
      this.maxPixelRatio = manualDpr;
      this.currentPixelRatio = preserveAdaptive
        ? Math.min(this.currentPixelRatio, manualDpr)
        : manualDpr;
    } else {
      const targetCap =
        q === 'low'
          ? 0.75
          : q === 'medium'
            ? Math.min(dpr, 0.95)
            : q === 'high'
              ? Math.min(dpr, 1.0)
              : q === 'ultra'
                ? Math.min(dpr, 1.5)
                : Math.min(dpr, 1.0);
      this.maxPixelRatio = this.isSoftwareGl ? 1 : targetCap;
      // Tier changes preserve the adapted ratio (iteration 4 bugfix:
      // resetting to the 100% target + EMA 16.6 on every tier step
      // made Auto bounce 50% -> 100% -> 50% and re-trigger tiers).
      this.currentPixelRatio = preserveAdaptive
        ? Math.min(this.currentPixelRatio, this.maxPixelRatio)
        : this.maxPixelRatio;
    }
    this.renderer.setPixelRatio(this.currentPixelRatio);
    this.snowSystem?.setPixelRatio(this.currentPixelRatio);
    this.snowSpray?.setPixelRatio(this.currentPixelRatio);

    // 3. STRADA grade / bloom gating per quality tier: 'low' skips the
    // composer entirely, medium + software GL keep the cheap grade pass
    // only, auto/high/ultra get bloom + grade.
    this.postEnabled = q !== 'low';
    // drft_realism tire-smoke budget: off on low/software GL, halved on medium.
    this.crashEffects.driftFxQualityScale =
      q === 'low' || this.isSoftwareGl ? 0 : q === 'medium' ? 0.55 : 1;
    if (this.gradePipeline) {
      // Bloom threshold 1.35 stays in every Auto tier (iteration 4).
      this.gradePipeline.setBloomEnabled(
        !this.isSoftwareGl && q !== 'low' && q !== 'medium'
      );
      // The composer bypasses the canvas' native AA: give its render
      // targets MSAA per tier ('low' renders direct and keeps native
      // AA), capped at high pixel ratios where supersampling already
      // antialiases (150% + MSAA 2 reads like 100% + MSAA 8, far cheaper).
      this.gradePipeline.setSamples(
        q === 'auto' && this.autoTier >= 1
          ? 0
          : msaaSamplesForQuality(q, this.currentPixelRatio, this.isSoftwareGl)
      );
      this.gradePipeline.setClarity(
        q === 'auto' && this.autoTier >= 2
          ? 0
          : clarityForQuality(q, this.isSoftwareGl)
      );
      this.gradePipeline.setPixelRatio(this.currentPixelRatio);
      this.gradePipeline.setSize(
        Math.max(1, this.container.clientWidth),
        Math.max(1, this.container.clientHeight)
      );
    }
    this.shadowDirty = true;
    // Fresh EMA + adjustment clock: a newly selected scale (e.g.
    // switching to 150%) is tried at its true target first, and the
    // fast down-path reacts within ~250 ms if the GPU cannot hold it.
    if (!preserveAdaptive) {
      this.emaFrameMs = 16.6;
      this.lastDprAdjustMs = performance.now();
    }
    this.requestRender();
  }

  private emitTelemetry(force = false, cachedTelemetry?: CrashTelemetry): void {
    if (!this.onTelemetry) return;
    // Zero React HUD re-renders while GUI is hidden (ideal for smooth video recording!)
    if (!this.hudVisible && !force) return;
    const now = performance.now();
    // 15 Hz HUD refresh keeps gauges crisp while slashing React main-thread reconciliation load
    if (!force && now - this.lastTelemetryEmitMs < 66) return;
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
    this.gradePipeline?.setSize(width, height);
    this.shadowDirty = true;
    this.requestRender();
  }

  private renderFrame(): void {
    // Pose the dummy when the physics loop is idle/settled (showroom,
    // ejection settling after the wreck stops); guarded against
    // double-stepping with syncVisualsFromPhysics.
    if (this.physics.phase === 'idle' || this.physics.phase === 'settled' ||
        (this.dummySim.joints.pelvis.x === 0 && this.dummySim.joints.pelvis.y === 0)) {
      this.updateDummy(1 / 60);
    }
    if (this.renderer.shadowMap.enabled) {
      const phase = this.physics.phase;
      // Update shadow map EVERY frame while moving/crashing so shadows never lag or flicker behind the car,
      // and skip completely when parked/settled.
      // Half-rate shadow refresh while driving (iteration 3): the
      // shadow frustum follows the car texel-snapped, so a one-frame
      // lag is invisible at speed and halves shadow-pass GPU cost.
      // Impact keeps every frame (debris/panels move fast).
      this.shadowFrameParity = !this.shadowFrameParity;
      this.shadowFrameCounter++;
      // Auto tier 2: 1-in-3 shadow refresh while driving (the frustum
      // is texel-snapped to the car; at 512 the one/two-frame lag is
      // under the texel size). Impact always refreshes.
      const drivingShadowDue =
        this.graphicsQuality === 'auto' && this.autoTier >= 2
          ? this.shadowFrameCounter % 3 === 0
          : this.shadowFrameParity;
      const needShadow =
        this.shadowDirty ||
        phase === 'impact' ||
        ((phase === 'driving' || phase === 'accelerating' || phase === 'cruising') &&
          drivingShadowDue);
      if (needShadow) {
        this.renderer.shadowMap.needsUpdate = true;
        this.shadowDirty = false;
      }
    }
    if (this.postEnabled && this.gradePipeline) {
      // drft_realism uDrift: smoothed slide amount for vignette/saturation.
      const driftTarget =
        this.physics.phase === 'driving' && !this.replayActive
          ? gradeDriftAmount(this.physics.driveDriftAngleDeg, this.physics.driveTireSlip)
          : 0;
      this.driftGradeAmount += (driftTarget - this.driftGradeAmount) * 0.08;
      this.gradePipeline.setDrift(this.driftGradeAmount);
      // Peripheral speed blur: chase/hood only, never cockpit/replay.
      const blurQuality =
        this.isSoftwareGl ||
        this.graphicsQuality === 'low' ||
        (this.graphicsQuality === 'auto' && this.autoTier >= 2)
          ? 0
          : this.graphicsQuality === 'medium'
            ? 0.45
            : 1;
      const blurSpeedKmh =
        this.physics.phase === 'driving'
          ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
          : 0;
      this.gradePipeline.setSpeedBlur(
        !this.replayActive &&
          (this.state.camera === 'chase' || this.state.camera === 'hood')
          ? speedBlurAmount(blurSpeedKmh, this.driftGradeAmount, blurQuality)
          : 0
      );
      this.gradePipeline.render(performance.now() / 1000);
    } else {
      this.renderer.render(this.scene, this.camera);
    }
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

  /**
   * Logical atmosphere targets for (studio, weather). Always writes the
   * FULL set so an interrupted transition re-targets every value, never
   * settling at a mid-fade saturation/density. Called inside
   * atmosphere.begin's capture; displayed values are restored after.
   */
  private applyAtmosphereTargets(studio: StudioId, weather: WeatherId): void {
    const isRain = weather === 'rain';
    const isSnow = weather === 'snow';
    // Decor saturation contained at 0.944 clear (reference footage is
    // desaturated except the car, which the grade pass protects by
    // chroma), -0.091 under rain grey, cold desat under snow.
    const photoParams = photorealGradeParams(studio, weather, this.mapMode);
    this.atmoSaturation = photoParams.saturation;
    this.gradePipeline?.setSaturation(this.atmoSaturation);
    this.atmoGradeStrength = studio === 'daylight' ? 1.0 : 0.8;
    this.gradePipeline?.setStrength(this.atmoGradeStrength);
    this.atmoRainDensity = isRain ? 1 : 0;
    this.rainSystem.setDensity(this.atmoRainDensity);
    this.atmoSnowDensity = isSnow ? 1 : 0;
    this.snowSystem.setDensity(this.atmoSnowDensity);
    this.atmoWetAmount = isRain ? 1 : 0;
    this.atmoPhotoAmount = photoParams.photo;
    this.atmoWarmAmount = photoParams.warm;
    this.atmoNightAmount = photoParams.night;
    this.atmoGrainAmount = photoParams.grain;
    this.gradePipeline?.setPhoto(this.atmoPhotoAmount);
    this.gradePipeline?.setPhotoreal(this.atmoWarmAmount, this.atmoNightAmount, this.atmoGrainAmount);
    // Snow day: headlights/tail lights on for visibility in the white.
    // Lago clear day: near-zero boost (see constructor note).
    this.atmoHeadlightBoost =
      studio === 'midnight' ? 1.25 : studio === 'dark' ? 0.95 : isSnow ? 0.75 : this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 0.06 : 0.45;
    this.atmoTailLightBoost =
      studio === 'midnight' ? 1.4 : studio === 'dark' ? 1.05 : isSnow ? 0.5 : this.mapMode === 'forest' || this.mapMode === 'forest-mist' ? 0.12 : 0.35;
    this.rainSystem.applyTheme(studio);
    this.snowSystem.applyTheme(studio);
  }

  private applyWetCarState(): void {
    for (const fv of this.fleet) {
      fv.gpuSkin.setRainState(
        this.atmoWetAmount,
        this.rainElapsedSec,
        Math.abs(fv.physics.carForwardSpeedMs)
      );
      fv.gpuSkin.setSnowState(this.snowCarAmount, this.snowDirtAmount);
      const rig = fv.activeEntry?.rig;
      fv.gpuSkin.setWiperState(
        this.wiperAngle, this.wiperPrevAngle, this.wiperClearAmount,
        rig?.wipers.bounds ?? null, rig?.wipers.pivotXs ?? [0.26, -0.16], rig?.wipers.tipRadii ?? [0.66, 0.5]
      );
      fv.materials.setSnowAmount(this.snowCarAmount, this.snowDirtAmount);
    }
    this.opponentGpuSkin.setRainState(
      this.atmoWetAmount,
      this.rainElapsedSec,
      Math.abs(this.opponentPhysics.carForwardSpeedMs)
    );
    this.opponentGpuSkin.setSnowState(this.snowCarAmount, this.snowDirtAmount);
    const oppRig = this.opponentEntry?.rig;
    this.opponentGpuSkin.setWiperState(
      this.wiperAngle, this.wiperPrevAngle, this.wiperClearAmount,
      oppRig?.wipers.bounds ?? null, oppRig?.wipers.pivotXs ?? [0.26, -0.16], oppRig?.wipers.tipRadii ?? [0.66, 0.5]
    );
    this.opponentMaterials.setSnowAmount(this.snowCarAmount, this.snowDirtAmount);
  }

  /** Y key: cycle wipers auto -> on -> off. Returns the new mode. */
  public toggleWipers(): WiperMode {
    this.wiperPoseFrozen = false;
    this.wiperMode = nextWiperMode(this.wiperMode);
    this.requestRender();
    return this.wiperMode;
  }

  public get wipersMode(): WiperMode {
    return this.wiperMode;
  }

  /**
   * Wiper phase integrator beside the rain/snow step. Frequency and
   * dwell follow rain density (intermittent low, ~0.9 Hz full), snow
   * sweeps slower/shorter; clear weather parks the blades. A broken
   * or damaged windshield (>0.08) jams the wipers where they are.
   * Returns true while animating (keeps the render loop alive).
   */
  private stepWipers(dt: number): boolean {
    if (this.wiperPoseFrozen) return false;
    const drive = wiperDrive(this.wiperMode, this.atmoRainDensity, this.atmoSnowDensity);
    const broken =
      (drive.running || this.wiperAngle > 0.001) &&
      (this.physics.glassBroken.windshield ||
        this.physics.getTelemetry().windshieldDamage > 0.08);
    const wasAngle = this.wiperAngle;
    if (broken) {
      // Jammed: angle frozen, clearing fades as drops refill.
      this.wiperClearAmount = Math.max(0, this.wiperClearAmount - dt / 1.5);
    } else if (drive.running) {
      this.wiperPhase += dt * drive.freqHz;
      this.wiperLastDwell = drive.dwell;
      this.wiperLastArc = drive.arcScale;
      this.wiperAngle = wiperAngle01(this.wiperPhase, drive.dwell, drive.arcScale);
      this.wiperClearAmount = Math.min(1, this.wiperClearAmount + dt / 0.6);
    } else if (this.wiperAngle > 0.001 || this.wiperPhase % 1 > 0.001) {
      // Park: finish the current cycle at the last drive's dwell/arc
      // (switching the mapping mid-sweep would snap the blades), then
      // stop at the cowl.
      const prevPhase = this.wiperPhase;
      this.wiperPhase += dt * 0.9;
      if (Math.floor(this.wiperPhase) > Math.floor(prevPhase)) {
        this.wiperPhase = Math.ceil(prevPhase);
        this.wiperAngle = 0;
      } else {
        this.wiperAngle = wiperAngle01(this.wiperPhase, this.wiperLastDwell, this.wiperLastArc);
      }
      this.wiperClearAmount = Math.max(0, this.wiperClearAmount - dt / 1.5);
    } else {
      this.wiperClearAmount = Math.max(0, this.wiperClearAmount - dt / 1.5);
    }
    // Previous-angle sample ~0.14 s back for the just-swept sector
    // (0.35 s covered most of the arc, so the whole sector read as
    // just-swept and never refilled behind the blade).
    this.wiperPrevTimer += dt;
    if (this.wiperPrevTimer > 0.14) {
      this.wiperPrevTimer = 0;
      this.wiperPrevAngle = wasAngle;
    }
    if (this.wiperAngle !== wasAngle || this.wiperClearAmount > 0.001) {
      for (const fv of this.fleet) fv.activeEntry?.rig.wipers.setAngle(this.wiperAngle);
      this.opponentEntry?.rig.wipers.setAngle(this.wiperAngle);
      this.applyWetCarState();
    }
    return drive.running || this.wiperAngle > 0.001 || this.wiperClearAmount > 0.001;
  }

  /** Pose every mounted Hyper GT wing from the state machine. */
  private applySpoilerPose(): void {
    const { lift01, angleDeg } = this.spoiler.state;
    this.activeEntry?.rig.spoiler?.setPose(lift01, angleDeg);
    this.opponentEntry?.rig.spoiler?.setPose(0, 4);
  }

  /**
   * Active wing step (Hyper GT): speed/brake/decel drive the state
   * machine, the rig follows, and measured downforce/drag feed the
   * free-drive VF sim. Other cars: aero forced to zero, wing absent.
   * Returns true while the wing is moving (keeps the loop alive).
   */
  private stepSpoiler(dt: number): boolean {
    if (this.spoilerPoseFrozen || this.replayActive) return false;
    if (this.physics.hasImpacted) {
      // Wreck keeps its wing pose until Repair (resetCrash).
      this.physics.setActiveSpoilerAero(0, 0);
      return false;
    }
    const isHyper = this.activeModelId === 'apex-hyper-gt';
    const speedKmh = this.physics.carForwardSpeedMs * 3.6;
    const decelMs2 =
      dt > 0.001
        ? Math.min(12, Math.max(0, (this.spoilerPrevSpeedKmh - speedKmh) / 3.6 / dt))
        : 0;
    this.spoilerPrevSpeedKmh = speedKmh;
    const prevLift = this.spoiler.state.lift01;
    const prevAngle = this.spoiler.state.angleDeg;
    if (isHyper) {
      this.spoiler.step(dt, {
        speedKmh,
        brake: this.physics.drivingControls.brake,
        decelMs2,
      });
    } else if (this.spoiler.state.lift01 > 0 || this.spoiler.state.mode !== 'retracted') {
      this.spoiler.reset();
    }
    const aero = isHyper
      ? spoilerAero(speedKmh, this.spoiler.state.lift01, this.spoiler.state.angleDeg)
      : { downforceN: 0, dragN: 0 };
    this.spoilerAeroNow = { downforceN: aero.downforceN, dragN: aero.dragN };
    this.physics.setActiveSpoilerAero(aero.downforceN, aero.dragN);
    if (
      Math.abs(this.spoiler.state.lift01 - prevLift) > 1e-5 ||
      Math.abs(this.spoiler.state.angleDeg - prevAngle) > 1e-4
    ) {
      this.applySpoilerPose();
      return true;
    }
    return false;
  }

  /**
   * Snow accumulation + grip + spray/tracks, stepped with real dt.
   * Ground cover drives the rig ground shader and the tire grip
   * (dry 1.0 -> packed snow 0.38 + ploughing resistance); car cover
   * and slush dirt drive the body shader / wheel materials. Returns
   * true while anything is still animating (keeps the loop alive).
   */
  private stepSnow(dt: number): boolean {
    const snowing = this.weather === 'snow';
    // Slow build (Hugo 2026-12-27): ground blanket + depth over
    // ~52 s, bodywork over ~35 s, melt slower still. Was 22/14 s.
    this.snowGroundAmount = stepAccumulation(
      this.snowGroundAmount, snowing ? 1 : 0, dt,
      1 / SNOW_GROUND_RISE_SEC, 1 / SNOW_GROUND_MELT_SEC
    );
    this.snowCarAmount = stepAccumulation(
      this.snowCarAmount, snowing ? 1 : 0, dt,
      1 / SNOW_CAR_RISE_SEC, 1 / SNOW_CAR_MELT_SEC
    );
    const speed = Math.abs(this.physics.carForwardSpeedMs);
    if (snowing && this.snowGroundAmount > 0.2 && speed > 2) {
      // Slush spray builds with road speed, saturating ~25 m/s.
      this.snowDirtAmount = Math.min(
        1,
        this.snowDirtAmount + (Math.min(speed, 25) / 25 / 16) * dt
      );
    } else if (!snowing) {
      this.snowDirtAmount = stepAccumulation(this.snowDirtAmount, 0, dt, 0, 1 / 45);
    }

    // Push to shaders/grip whenever the integrated amount has moved
    // enough since the last push (~every 0.1 s of build), at any fps.
    // Giant Downhill ice chute: per-position grip factor (x0.32 on the
    // polished ice section, 1 elsewhere) multiplied into snow grip.
    const iceFactor =
      this.mapMode === 'forest' || this.mapMode === 'forest-mist'
        ? forestSurfaceGripAt(this.physics.livePose.x, this.physics.livePose.z)
        : 1;
    const targetGrip = snowGripForAmount(this.snowGroundAmount) * iceFactor;
    if (Math.abs(this.snowGroundAmount - this.appliedSnowGround) > 0.002) {
      this.appliedSnowGround = this.snowGroundAmount;
      this.studio.setSnowAmount?.(this.snowGroundAmount);
    }
    if (Math.abs(targetGrip - this.appliedSnowGrip) > 0.002) {
      this.appliedSnowGrip = targetGrip;
      const rolling = snowRollingForAmount(this.snowGroundAmount);
      for (const fv of this.fleet) fv.physics.setSurfaceGrip(targetGrip, rolling);
      this.opponentPhysics.setSurfaceGrip(targetGrip, rolling);
    }
    if (
      Math.abs(this.snowCarAmount - this.appliedSnowCar) > 0.002 ||
      Math.abs(this.snowDirtAmount - this.appliedSnowDirt) > 0.002
    ) {
      this.appliedSnowCar = this.snowCarAmount;
      this.appliedSnowDirt = this.snowDirtAmount;
      this.applyWetCarState();
    }

    const pose = this.physics.livePose;
    const groundYAt = (x: number, z: number) => this.throwableGroundY(x, z);
    if (this.weather === 'snow' || this.atmoSnowDensity > 0.001) {
      this.snowSystem.update(
        dt,
        this.physics.cabinCenterX,
        groundYAt(this.physics.cabinCenterX, this.physics.cabinCenterZ),
        this.physics.cabinCenterZ
      );
    }
    // Four contact patches from the physics hubs (travel direction,
    // terrain/lane ground height per wheel), gated on hub height so
    // airborne/detached wheels lay no track and throw no spray.
    const fwdLen = Math.hypot(pose.fx, pose.fz) || 1;
    const dirX = pose.fx / fwdLen;
    const dirZ = pose.fz / fwdLen;
    const rigWheels = this.activeEntry?.rig.wheels;
    const corners = rigWheels && rigWheels.length === 4
      ? rigWheels.map((w) => {
          const hub = this.physics.getWheelHubState(w.isFront, w.side, w.baseX, w.baseY, w.baseZ);
          const gy = groundYAt(hub.worldX, hub.worldZ);
          return {
            x: hub.worldX, y: gy, z: hub.worldZ, dirX, dirZ,
            width: w.isFront ? 0.27 : 0.29,
            grounded: !w.detached && !hub.detached && hub.worldY - gy < w.radius + 0.18,
            rateScale: w.isFront ? 0.45 : 1,
          };
        })
      : [1.53, -1.33].flatMap((axleZ, ai) =>
          [0.8, -0.8].map((lat) => {
            const x = this.physics.cabinCenterX + dirX * axleZ + pose.rx * lat;
            const z = this.physics.cabinCenterZ + dirZ * axleZ + pose.rz * lat;
            return {
              x, y: groundYAt(x, z), z, dirX, dirZ,
              width: ai === 0 ? 0.27 : 0.29, grounded: true,
              rateScale: ai === 0 ? 0.45 : 1,
            };
          })
        );
    this.snowSpray.update(
      dt, corners, -dirX, -dirZ,
      this.physics.carForwardSpeedMs, this.snowGroundAmount
    );
    this.snowTracks.update(dt, corners, this.snowGroundAmount, groundYAt);
    // AI traffic leaves the same sunken ruts (6 nearest agents; slot
    // order follows the stable agents array, teleports restart strips).
    if (this.trafficEnabled && this.trafficManager && this.snowGroundAmount > 0.001) {
      const px = this.physics.cabinCenterX;
      const pz = this.physics.cabinCenterZ;
      const trafficWheels = this.trafficManager.agents.slice(0, 6).flatMap((a) => {
        const near = Math.hypot(a.x - px, a.z - pz) < 110 && !a.crashed;
        const fx = Math.sin(a.yaw);
        const fz = Math.cos(a.yaw);
        const rx = Math.cos(a.yaw);
        const rz = -Math.sin(a.yaw);
        return [1.45, -1.35].flatMap((lon, ai) =>
          [0.8, -0.8].map((lat) => ({
            x: a.x + fx * lon + rx * lat,
            z: a.z + fz * lon + rz * lat,
            dirX: fx,
            dirZ: fz,
            width: ai === 0 ? 0.27 : 0.29,
            grounded: near,
          }))
        );
      });
      this.trafficSnowTracks.update(dt, trafficWheels, this.snowGroundAmount, groundYAt);
    } else if (this.snowGroundAmount <= 0.001) {
      this.trafficSnowTracks.update(dt, [], 0, groundYAt);
    }
    return (
      this.atmoSnowDensity > 0.001 ||
      this.snowGroundAmount > 0.001 ||
      this.snowCarAmount > 0.001 ||
      this.snowDirtAmount > 0.001
    );
  }

  /** Begin a synced controller+rig transition around an instant apply. */
  private beginAtmosphereTransition(applyTarget: () => void): void {
    this.atmosphere.begin(applyTarget, ATMOSPHERE_TRANSITION_SEC);
    // Derived state was synced to targets during capture; re-apply the
    // restored displayed values so the click frame does not jump.
    this.updateVehicleLighting();
    this.applyWetCarState();
    this.requestRender();
  }

  public setTrafficEnabled(enabled: boolean): void {
    this.trafficEnabled = enabled;
    this.trafficRenderer?.setVisible(enabled);
    if (enabled && this.trafficManager && this.trafficRenderer) {
      this.trafficRenderer.sync(this.trafficManager.agents, this.trafficClockSec, this.camera.position.x, this.camera.position.z, 520);
    }
    this.requestRender();
  }

  public setWeather(weather: WeatherId): void {
    this.weather = weather;
    this.beginAtmosphereTransition(() => {
      this.applyAtmosphereTargets(this.state.studio, weather);
      this.studio.setWeather?.(weather);
      // Env base is weather-aware per map; quality factor is handed to
      // the rig, which writes animatedBase*factor (exact when settled).
      this.applyQualityAndResolution();
    });
  }

  private stepAnimations(dt: number): boolean {
    let stillActive = false;
    // Rig blender steps inside updateSky; controller blender steps here,
    // same duration/easing. Both run before the replay early-return, so
    // a transition started during playback still animates.
    this.studio.updateSky(dt);
    const controllerWasActive = this.atmosphere.active;
    const controllerTransitionActive = this.atmosphere.step(dt);
    if (controllerTransitionActive || controllerWasActive) {
      this.updateVehicleLighting();
      this.applyWetCarState();
    }
    if (controllerTransitionActive || this.studio.atmosphereActive?.()) {
      stillActive = true;
      this.shadowDirty = true;
    }

    if (this.replayActive) {
      this.stepReplayPlayback(dt);
      return true;
    }

    if (this.stepThrowablesFrame(dt)) {
      stillActive = true;
    }

    // Live generic-cars traffic (Forest Highway / Forest Mist only)
    if (this.trafficEnabled && this.trafficManager && this.trafficRenderer && !this.trafficPoseFrozen) {
      const effSlowMo = this.getEffectiveSlowMoScale();
      const trafficDt = dt * effSlowMo;
      this.trafficClockSec += trafficDt;
      if (this.trafficCollisionCooldown > 0) {
        this.trafficCollisionCooldown = Math.max(0, this.trafficCollisionCooldown - trafficDt);
      }

      const pPose = this.physics.livePose;
      const pFwdSpd = this.physics.carForwardSpeedMs;
      const playerSpec = getCarModel(this.activeModelId);
      const playerObs = this.trafficPlayerObstacle;
      playerObs.x = this.physics.cabinCenterX;
      playerObs.z = this.physics.cabinCenterZ;
      playerObs.vx = pPose.fx * pFwdSpd;
      playerObs.vz = pPose.fz * pFwdSpd;
      playerObs.length = playerSpec.lengthM;
      playerObs.width = playerSpec.widthM;

      // Extra spawned fleet cars are obstacles too (scratch pool).
      this.trafficExtraObstacles.length = 0;
      for (const fv of this.fleet) {
        if (fv.id === this.activeVehicleId) continue;
        const fPose = fv.physics.livePose;
        const fSpd = fv.physics.carForwardSpeedMs;
        const slot = this.trafficExtraObstacles.length;
        let obs = this.trafficObstaclePool[slot];
        if (!obs) {
          obs = { x: 0, z: 0, vx: 0, vz: 0, length: 0, width: 0 };
          this.trafficObstaclePool[slot] = obs;
        }
        const fSpec = getCarModel(fv.modelId);
        obs.x = fv.physics.cabinCenterX;
        obs.z = fv.physics.cabinCenterZ;
        obs.vx = fPose.fx * fSpd;
        obs.vz = fPose.fz * fSpd;
        obs.length = fSpec.lengthM;
        obs.width = fSpec.widthM;
        this.trafficExtraObstacles.push(obs);
      }

      const hit = this.trafficManager.step(trafficDt, playerObs, this.trafficExtraObstacles);
      if (hit && this.trafficCollisionCooldown <= 0) {
        this.trafficCollisionCooldown = 0.28;
        // Knock the struck traffic car into a post-crash slide with
        // progressive 3D crumpling & hazard flashers
        this.trafficManager.applyCollisionImpact(
          hit.agent,
          -hit.normalX * hit.relSpeedMs * 0.55 + playerObs.vx * 0.35,
          -hit.normalZ * hit.relSpeedMs * 0.55 + playerObs.vz * 0.35,
          (playerObs.x >= hit.agent.x ? -1 : 1) * Math.min(2.6, hit.relSpeedMs * 0.08),
          hit.contactX,
          hit.contactZ,
          hit.normalX,
          hit.normalZ,
          hit.relSpeedMs
        );
        hit.agent.x -= hit.normalX * 0.14;
        hit.agent.z -= hit.normalZ * 0.14;
        // Soft-body deformation, sparks & crash sound on the player's car
        this.physics.triggerTrafficCollision(
          hit.normalX,
          hit.normalZ,
          hit.relSpeedMs,
          hit.contactX,
          hit.contactZ
        );
        this.drainEventsFor(this.physics, this.activeEntry, true);
      }

      this.trafficRenderer.sync(this.trafficManager.agents, this.trafficClockSec, this.camera.position.x, this.camera.position.z, 520);
      stillActive = true;
    }

    if (this.weather === 'rain' || this.atmoRainDensity > 0.001) {
      this.rainElapsedSec += dt;
      const p = this.physics.livePose;
      const spd = this.physics.carForwardSpeedMs;
      this.rainSystem.update(
        dt,
        this.physics.cabinCenterX,
        this.physics.cabinCenterZ,
        p.fx * spd,
        p.fz * spd
      );
      this.applyWetCarState();
      stillActive = true;
    }

    if (this.stepSnow(dt)) {
      stillActive = true;
    }
    if (this.stepWipers(dt)) {
      stillActive = true;
    }
    if (this.stepSpoiler(dt)) {
      stillActive = true;
    }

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
          this.timedSolver(() => SoftBodyCarPhysics.stepCarToCar(this.physics, this.opponentPhysics, simDt));
          if (
            this.autoSlowMo &&
            (this.physics.hasImpacted || this.opponentPhysics.hasImpacted) &&
            !this.autoSlowMoTriggered
          ) {
            this.autoSlowMoTriggered = true;
            this.autoSlowMoElapsed = 0;
          }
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
          this.timedSolver(() => this.physics.step(simDt));
          this.drainEventsFor(this.physics, this.activeEntry, true);
          if (this.activeEntry) {
            this.activeEntry.deformer.stepDetachedParts(simDt, this.physics);
            this.stepDetachedWheelsFor(this.activeEntry, simDt);
          }

          // Live mutual Car-to-Car soft-body collisions with ANY other spawned fleet vehicles (exact OBB contact check!)
          const aPose = this.physics.livePose;
          const aLenF = Math.sqrt(aPose.fx * aPose.fx + aPose.fz * aPose.fz) || 1;
          const afx = aPose.fx / aLenF;
          const afz = aPose.fz / aLenF;
          const alx = afz;
          const alz = -afx;
          const halfW = BMW_DIMS.halfWidth + 0.04;
          const halfL = BMW_DIMS.halfLength + 0.04;
          let extraSlot = 0;
          for (const fv of this.fleet) {
            if (fv.id === this.activeVehicleId || !fv.activeEntry) continue;
            const dxC = this.physics.cabinCenterX - fv.physics.cabinCenterX;
            const dzC = this.physics.cabinCenterZ - fv.physics.cabinCenterZ;
            let colliding = false;
            if (dxC * dxC + dzC * dzC < 26.5) {
              const bPose = fv.physics.livePose;
              const bLenF = Math.sqrt(bPose.fx * bPose.fx + bPose.fz * bPose.fz) || 1;
              const bfx = bPose.fx / bLenF;
              const bfz = bPose.fz / bLenF;
              const blx = bfz;
              const blz = -bfx;
              for (let si = 0; si < 2 && !colliding; si++) {
                const sx = si === 0 ? -1 : 1;
                for (let sj = 0; sj < 2; sj++) {
                  const sz = sj === 0 ? -1 : 1;
                  const ax = this.physics.cabinCenterX + alx * sx * halfW + afx * sz * halfL - fv.physics.cabinCenterX;
                  const az = this.physics.cabinCenterZ + alz * sx * halfW + afz * sz * halfL - fv.physics.cabinCenterZ;
                  if (Math.abs(ax * blx + az * blz) < halfW && Math.abs(ax * bfx + az * bfz) < halfL) {
                    colliding = true;
                    break;
                  }
                  const bx = fv.physics.cabinCenterX + blx * sx * halfW + bfx * sz * halfL - this.physics.cabinCenterX;
                  const bz = fv.physics.cabinCenterZ + blz * sx * halfW + bfz * sz * halfL - this.physics.cabinCenterZ;
                  if (Math.abs(bx * alx + bz * alz) < halfW && Math.abs(bx * afx + bz * afz) < halfL) {
                    colliding = true;
                    break;
                  }
                }
              }
            }
            let fvMoved = colliding;
            if (colliding) {
              if (this.physics.phase === 'driving') {
                this.physics.impactType = 'c2c-headon';
                this.physics.phase = 'impact';
              }
              if (fv.physics.phase === 'idle' || fv.physics.phase === 'driving' || fv.physics.phase === 'settled') {
                fv.physics.impactType = 'c2c-headon';
                fv.physics.phase = 'impact';
              }
              this.timedSolver(() => SoftBodyCarPhysics.stepCarToCar(this.physics, fv.physics, simDt));
              this.drainEventsFor(this.physics, this.activeEntry, true);
              this.drainEventsFor(fv.physics, fv.activeEntry, true);
              this.syncSingleCarVisuals(fv.activeEntry, fv.physics, fv.materials, true, simDt, false, true);
            } else if (fv.physics.phase !== 'idle' && fv.physics.phase !== 'settled') {
              fvMoved = true;
              this.timedSolver(() => fv.physics.step(simDt));
              this.drainEventsFor(fv.physics, fv.activeEntry, true);
              fv.activeEntry.deformer.stepDetachedParts(simDt, fv.physics);
              this.stepDetachedWheelsFor(fv.activeEntry, simDt);
              this.syncSingleCarVisuals(fv.activeEntry, fv.physics, fv.materials, true, simDt, false, true);
            } else if (fv.physics.phase === 'settled') {
              const mParts = fv.activeEntry.deformer.stepDetachedParts(simDt, fv.physics);
              const mWheels = this.stepDetachedWheelsFor(fv.activeEntry, simDt);
              const mAnchors = fv.activeEntry.rigidAnchors.update(fv.physics, simDt);
              if (mParts || mWheels || mAnchors) {
                fvMoved = true;
              }
            }
            let cached = this.extraShadowCache.get(fv);
            const posChanged =
              !cached ||
              cached.x !== fv.physics.cabinCenterX ||
              cached.z !== fv.physics.cabinCenterZ ||
              cached.yaw !== fv.physics.cabinYawRad;
            if (!cached || fvMoved || posChanged || cached.slot !== extraSlot) {
              const needsTel = fvMoved || posChanged;
              const ft = needsTel ? fv.physics.getTelemetry() : null;
              const fCrush = ft ? Math.max(0.65, 1 - ft.frontalCrushCm / 100 / BMW_DIMS.length) : cached!.crush;
              const fLift = ft ? Math.min(1, Math.max(ft.rearLiftCm / 75, Math.max(0, (fv.physics.cabinCenterY - 0.72) / 2.2))) : cached!.lift;
              cached = {
                slot: extraSlot,
                x: fv.physics.cabinCenterX,
                z: fv.physics.cabinCenterZ,
                crush: fCrush,
                lift: fLift,
                yaw: fv.physics.cabinYawRad,
              };
              this.extraShadowCache.set(fv, cached);
              this.studio.updateExtraVehicleShadow(
                extraSlot,
                true,
                cached.x,
                cached.z,
                cached.crush,
                cached.lift,
                cached.yaw
              );
            }
            extraSlot++;
          }
          for (let s = extraSlot; s < 4; s++) {
            this.studio.updateExtraVehicleShadow(s, false, 0, 0, 1, 0, 0);
          }
        }
        stepTelemetry = this.syncVisualsFromPhysics(simDt);
        this.emitTelemetry(false, stepTelemetry);
        stillActive = true;
      } else {
        // Continue tumbling ALL detached panels, wheels, mirrors, and lenses in realistic real-time once chassis settles!
        const debrisDt = Math.max(simDt, Math.min(0.033, dt));
        let moving = false;
        if (this.activeEntry) {
          const mParts = this.activeEntry.deformer.stepDetachedParts(debrisDt, this.physics);
          const mWheels = this.stepDetachedWheelsFor(this.activeEntry, debrisDt, this.physics);
          const mAnchors = this.activeEntry.rigidAnchors.update(this.physics, debrisDt);
          moving = mParts || mWheels || mAnchors || moving;
        }
        if (isC2C && this.opponentEntry) {
          const mParts = this.opponentEntry.deformer.stepDetachedParts(debrisDt, this.opponentPhysics);
          const mWheels = this.stepDetachedWheelsFor(this.opponentEntry, debrisDt, this.opponentPhysics);
          const mAnchors = this.opponentEntry.rigidAnchors.update(this.opponentPhysics, debrisDt);
          moving = mParts || mWheels || mAnchors || moving;
        }
        if (moving) stillActive = true;
      }

      const fxDt =
        this.physics.phase === 'settled' ? Math.max(simDt, Math.min(0.033, dt)) : simDt;
      this.crashEffects.driftFxSnowAmount = this.snowGroundAmount;
      this.crashEffects.driftFxWetAmount = this.atmoWetAmount;
      const fxActive = this.crashEffects.step(fxDt, this.physics, stepTelemetry);
      const shardsStillFalling = this.crashEffects.hasAirborneShards();
      if (shardsStillFalling || (fxActive && (!this.isSoftwareGl || this.physics.phase !== 'settled'))) {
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
    } else if (this.fleet.length > 1) {
      // Keep extra spawned parked vehicles' shadows positioned cleanly while active car is idle
      let extraSlot = 0;
      for (const fv of this.fleet) {
        if (fv.id === this.activeVehicleId || !fv.activeEntry) continue;
        this.studio.updateExtraVehicleShadow(
          extraSlot++,
          true,
          fv.physics.cabinCenterX,
          fv.physics.cabinCenterZ,
          1,
          0,
          fv.physics.cabinYawRad
        );
      }
      for (let s = extraSlot; s < 4; s++) {
        this.studio.updateExtraVehicleShadow(s, false, 0, 0, 1, 0, 0);
      }
    }

    // 0A. Continuous Procedural BMW S58 Inline-6 Twin-Turbo + Tire Screech + Wind + Steam Audio
    const effSlowMoAudio = this.getEffectiveSlowMoScale();
    // Engine sound survives the crash: idling on the wreck, revving with
    // the pedal while limping. Only fire/extreme damage silences it.
    const engineAudioActive =
      !this.isSoftwareGl &&
      this.physics.engineFireIntensity < 0.35 &&
      (this.physics.phase === 'driving' ||
        this.physics.phase === 'accelerating' ||
        this.physics.phase === 'cruising' ||
        ((this.physics.phase === 'impact' || this.physics.phase === 'settled') &&
          this.physics.driveRpm > 100));
    const audioThrottle =
      this.physics.phase === 'accelerating' || this.physics.phase === 'cruising'
        ? 1.0
        : this.physics.drivingControls.throttle;
    const liveSpeedKmh =
      this.physics.phase === 'driving'
        ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
        : Math.abs(this.physics.carForwardSpeedMs) * 3.6;
    const audioState = this.engineAudioScratch;
    audioState.rpm = this.physics.driveRpm;
    audioState.throttle = audioThrottle;
    audioState.speedKmh = liveSpeedKmh;
    audioState.boostBar =
      this.physics.phase === 'accelerating' || this.physics.phase === 'cruising'
        ? Math.max(0.45, this.physics.driveBoostBar)
        : this.physics.driveBoostBar;
    audioState.tireSlip =
      this.physics.phase === 'driving' ? this.physics.driveTireSlip : 0;
    audioState.driftAngleDeg =
      this.physics.phase === 'driving' ? this.physics.driveDriftAngleDeg : 0;
    audioState.snowAmount = this.snowGroundAmount;
    audioState.engineSmoke = this.physics.engineSmokeIntensity;
    audioState.slowMoScale = effSlowMoAudio;
    audioState.active = engineAudioActive;
    this.crashAudio.updateContinuousAudio(audioState);

    // 0B. Automatic Post-Crash & Manual Hazard Warning Lights (~1.3 Hz authentic automotive flasher)
    const hazardsActive =
      this.autoHazardsTriggered || (this.state.hazardsOn && !this.suppressManualHazards);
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
        const blinkOn = Math.floor(this.hazardClock * 2.6) % 2 === 0;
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

    // Hood hinge kinematics (engine showcase): idle, or intact free
    // drive stopped / crawling. Selecting a car leaves physics in
    // 'driving' even parked, which used to freeze the hood shut while
    // the HUD toggled. Never after an impact / while frozen: crash
    // deformation and replay own the panel from there.
    if (!this.hoodPoseFrozen && !this.physics.hasImpacted) {
      const hoodSpeedKmh =
        this.physics.phase === 'driving'
          ? Math.hypot(this.physics.driveVx, this.physics.driveVz) * 3.6
          : 0;
      if (this.physics.phase === 'idle' || this.physics.phase === 'driving') {
        // Real hinge dynamics (Hugo 2026-12-31): latch pop, strut
        // spring, gravity fall-shut, aero lift + flutter at speed,
        // windshield stop. Closed hood at speed stays shut (latch).
        const targetHood = this.state.hoodOpen ? HOOD_OPEN_ANGLE_RAD : 0;
        this.hoodDynamicsTime += dt;
        const hoodState = {
          angleRad: this.currentHoodAngle,
          angVel: this.hoodAngVel,
        };
        stepHoodDynamics(
          hoodState,
          dt,
          targetHood,
          hoodSpeedKmh / 3.6,
          this.hoodDynamicsTime
        );
        if (
          Math.abs(hoodState.angleRad - this.currentHoodAngle) > 0.00005 ||
          Math.abs(hoodState.angVel) > 0.002
        ) {
          this.currentHoodAngle = hoodState.angleRad;
          this.hoodAngVel = hoodState.angVel;
          this.applyHoodPose(this.currentHoodAngle);
          stillActive = true;
        } else {
          this.hoodAngVel = hoodState.angVel;
        }
        if (hoodSpeedKmh < 15) {
        const targetTrunk = this.state.trunkOpen ? this.trunkOpenAngleRad() : 0;
        if (Math.abs(this.currentTrunkAngle - targetTrunk) > 0.0015) {
          this.currentTrunkAngle = dampValue(this.currentTrunkAngle, targetTrunk, 6.5, dt);
          this.applyTrunkPose(this.currentTrunkAngle);
          stillActive = true;
        } else if (this.currentTrunkAngle !== targetTrunk) {
          this.currentTrunkAngle = targetTrunk;
          this.applyTrunkPose(this.currentTrunkAngle);
        }
        }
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

    if (this.grabberMode) {
      this.updateGrabberVisuals();
      if (this.grabberNodeId >= 0) stillActive = true;
    }
    this.recordReplayFrame(dt * this.getEffectiveSlowMoScale());
    return stillActive;
  }

  /** Solver timing for the perf decomposition (overlay only reads EMAs). */
  private timedSolver(fn: () => void): void {
    const t0 = performance.now();
    fn();
    this.physicsMsThisFrame += performance.now() - t0;
  }

  /**
   * GPU frame time via EXT_disjoint_timer_query_webgl2, only while the
   * perf overlay is visible (zero cost in normal play). Queries are
   * polled a few frames later; disjoint results are discarded.
   */
  private beginGpuTimer(): WebGLQuery | null {
    if (!this.perfOverlay.isVisible || this.isSoftwareGl) return null;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (this.gpuTimerExt === undefined) {
      this.gpuTimerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    }
    if (!this.gpuTimerExt) return null;
    // Poll finished queries from earlier frames.
    while (this.gpuTimerQueries.length > 0) {
      const q = this.gpuTimerQueries[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.gpuTimerQueries.shift();
      const disjoint = gl.getParameter(this.gpuTimerExt.GPU_DISJOINT_EXT);
      if (!disjoint) {
        const ns = gl.getQueryParameter(q, gl.QUERY_RESULT) as number;
        const ms = ns / 1e6;
        this.emaGpuMs = this.emaGpuMs < 0 ? ms : this.emaGpuMs * 0.9 + ms * 0.1;
      }
      gl.deleteQuery(q);
    }
    if (this.gpuTimerQueries.length > 8) return null;
    const query = gl.createQuery();
    if (!query) return null;
    gl.beginQuery(this.gpuTimerExt.TIME_ELAPSED_EXT, query);
    return query;
  }

  private endGpuTimer(query: WebGLQuery | null): void {
    if (!query || !this.gpuTimerExt) return;
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    gl.endQuery(this.gpuTimerExt.TIME_ELAPSED_EXT);
    this.gpuTimerQueries.push(query);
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
      const continuous = this.rafChainContinuous;
      this.rafChainContinuous = false;
      if (document.hidden) {
        this.lastTickMs = now;
        this.renderBusy = false;
        this.requestRender();
        return;
      }
      const rawFrameMs = this.lastTickMs > 0 ? now - this.lastTickMs : 16.6;
      // Preserve true 1:1 real-time driving speed even at 15–35 FPS (prevents silent slow-motion!)
      // NOTE (dilation cause, 2026-12-28 playtest): dt is capped at
      // 66 ms (50 ms in impact), so any frame longer than that runs
      // the simulation slower than wall-clock by rawFrameMs/66. The
      // fix is making frames shorter (adaptive resolution below +
      // allocation/upload work), never raising the cap: physics
      // substeps and crash thresholds stay exactly as tuned.
      const dt = computeRealTimeFrameDt(rawFrameMs, this.physics.phase === 'impact');
      this.lastTickMs = now;
      this.lastRawFrameMs = rawFrameMs;
      this.lastSimDtMs = dt * 1000;
      // Stats cover rendered animation, not idle showroom gaps
      // between on-demand renders (a parked minute is not a frame).
      if (continuous || rawFrameMs < 250) {
        this.perfOverlay.record(rawFrameMs, now);
      }

      // Feed the EMA on continuous animation frames only. The old
      // `rawFrameMs < 120` guard also dropped the worst frames: at
      // ~235 ms/frame (dilated playtest) the EMA never rose, so the
      // resolution never stepped down. Continuous severe frames now
      // count (clamped to 100 ms inside nextFrameEmaMs); an idle
      // showroom gap still cannot poison the EMA.
      const emaSampleValid = rawFrameMs > 2 && (rawFrameMs < 120 || continuous);
      if (!this.isSoftwareGl && emaSampleValid) {
        this.emaFrameMs = nextFrameEmaMs(this.emaFrameMs, rawFrameMs);
      }

      // Adaptive resolution: Auto/Auto as before, plus manual scales
      // >= 125% (Hugo: 150% without lag, and no visible quality drop:
      // the floor for a 150% target stays 125%, never 100%). Honest
      // dynamic resolution — the selected scale is the target and is
      // rendered truly while the GPU keeps up; under sustained load
      // it steps down inside the band (250 ms between down-steps,
      // 0.25 at once when the EMA is very long) and climbs back
      // progressively (1000 ms between up-steps, 0.125 each).
      // Physics timestep/substeps are never touched by this. MSAA
      // samples are deliberately NOT retuned per step: changing them
      // reallocates the composer targets (a visible hitch), and the
      // samples chosen for the target remain correct at the floor.
      const manualScale =
        this.resolutionScale === 'auto' ? 0 : parseFloat(this.resolutionScale);
      const adaptiveActive =
        !this.isSoftwareGl &&
        emaSampleValid &&
        ((this.resolutionScale === 'auto' && this.graphicsQuality === 'auto') ||
          manualScale >= 1.25);
      if (
        adaptiveActive &&
        now - this.lastDprAdjustMs >= adaptiveAdjustIntervalMs(this.emaFrameMs)
      ) {
        const isAutoMode = this.resolutionScale === 'auto' && this.graphicsQuality === 'auto';
        const floor =
          manualScale >= 1.25
            ? Math.max(1.0, manualScale - 0.25)
            : AUTO_RESOLUTION_FLOOR;
        const nextDpr = nextAdaptivePixelRatio(
          this.currentPixelRatio,
          this.maxPixelRatio,
          floor,
          this.emaFrameMs,
          isAutoMode ? 30 : 19.5
        );
        // Auto quality tiers: defend 30 FPS when resolution alone is
        // not enough (Hugo: try Auto). Sustained EMA only, 2 s dwell.
        if (isAutoMode && now - this.autoTierSinceMs > 2000) {
          const tier = nextAutoTier(this.autoTier, this.emaFrameMs);
          if (tier !== this.autoTier) {
            this.autoTier = tier;
            this.autoTierSinceMs = now;
            this.applyQualityAndResolution(true);
          }
        }
        if (nextDpr !== this.currentPixelRatio) {
          this.currentPixelRatio = nextDpr;
          this.renderer.setPixelRatio(nextDpr);
          this.gradePipeline?.setPixelRatio(nextDpr);
          this.snowSystem?.setPixelRatio(nextDpr);
          this.snowSpray?.setPixelRatio(nextDpr);
          this.lastDprAdjustMs = now;
        }
      }

      this.physicsMsThisFrame = 0;
      const cpuT0 = performance.now();
      const animActive = this.stepAnimations(dt);
      const cpuStepMs = performance.now() - cpuT0;
      const dampingChanged = this.controls.update();
      this.applyCameraShakeOffset();
      // Sum draw calls/triangles across shadow + composer passes for
      // the perf overlay (autoReset would keep only the grade pass).
      this.renderer.info.autoReset = false;
      this.renderer.info.reset();
      const gpuQuery = this.beginGpuTimer();
      const submitT0 = performance.now();
      this.renderFrame();
      const renderSubmitMs = performance.now() - submitT0;
      this.endGpuTimer(gpuQuery);
      const emaK = 0.1;
      this.emaCpuStepMs += (cpuStepMs - this.emaCpuStepMs) * emaK;
      this.emaPhysicsMs += (this.physicsMsThisFrame - this.emaPhysicsMs) * emaK;
      this.emaRenderSubmitMs += (renderSubmitMs - this.emaRenderSubmitMs) * emaK;
      this.lastDrawCalls = this.renderer.info.render.calls;
      this.lastTriangles = this.renderer.info.render.triangles;
      this.renderer.info.autoReset = true;
      this.clearCameraShakeOffset();

      const done = () => {
        this.renderBusy = false;
        if (this.disposed) return;
        if (this.renderDirty || animActive || (!this.isSoftwareGl && dampingChanged)) {
          this.rafChainContinuous = true;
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
    this.preloadAbort?.abort();
    this.preloadAbort = null;
    this.perfOverlay.dispose();
    if (window.__perf) delete window.__perf;
    delete window.__bmwCrashTest;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.resizeObserver.disconnect();
    this.controls.dispose();

    this.renderer.domElement.removeEventListener('webglcontextlost', this.onContextLostHandler);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onContextRestoredHandler);

    this.container.removeEventListener('pointerdown', this.onGrabberPointerDown, true);
    window.removeEventListener('pointermove', this.onGrabberPointerMove);
    window.removeEventListener('pointerup', this.onGrabberPointerUp);
    window.removeEventListener('pointercancel', this.onGrabberPointerUp);
    this.throwableFactory.dispose();
    this.grabberPointsGeo?.dispose();
    this.grabberLineGeo?.dispose();
    this.jbeamVisualizer.dispose();
    this.crashEffects.dispose();
    this.rainSystem.dispose();
    this.snowSystem.dispose();
    this.snowSpray.dispose();
    this.snowTracks.dispose();
    this.trafficSnowTracks.dispose();
    this.trafficRenderer?.dispose();
    this.trafficRenderer = null;
    this.trafficManager = null;
    this.crashAudio.dispose();
    this.opponentGpuSkin.dispose();

    const disposedMats = new Set<object>();
    const disposedSkins = new Set<object>();
    for (const fv of this.fleet) {
      for (const entry of fv.entries.values()) {
        entry.rig.dispose();
      }
      fv.entries.clear();
      if (!disposedMats.has(fv.materials)) {
        fv.materials.dispose();
        disposedMats.add(fv.materials);
      }
      if (!disposedSkins.has(fv.gpuSkin)) {
        fv.gpuSkin.dispose();
        disposedSkins.add(fv.gpuSkin);
      }
    }
    this.fleet = [];
    for (const entry of this.opponentEntries.values()) {
      entry.rig.dispose();
    }
    this.opponentEntries.clear();

    for (const tex of this.vehicleLightTextures) tex.dispose();
    for (const mat of this.vehicleLightMaterials) mat.dispose();
    this.headlightStreak.geometry.dispose();
    this.taillightStreak.geometry.dispose();
    this.dummyMesh?.dispose();
    this.studio.dispose();
    this.opponentMaterials.dispose();
    this.textures.dispose();
    for (const rt of this.envRenderTargetCache.values()) {
      rt.dispose();
    }
    this.envRenderTargetCache.clear();
    this.cloudRenderTarget.dispose();
    this.gradePipeline?.dispose();
    this.gradePipeline = null;
    this.renderer.dispose();

    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

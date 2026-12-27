import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CameraPresetId,
  CaliperId,
  CarModelId,
  DEFAULT_SHOWROOM_STATE,
  GRID_MAP_SPEC,
  GraphicsQualityId,
  ImpactType,
  LightMode,
  PaintId,
  ResolutionScaleId,
  ShowroomState,
  StudioId,
  WeatherId,
  ZoneId,
} from './scene/carConfig';
import { BMWSceneController, SpawnedVehicleInfo } from './scene/BMWSceneController';
import {
  DEFAULT_REALISTIC_GRAPHICS,
  type RealisticEffectId,
  type RealisticGraphicsConfig,
  getPresetRealisticGraphics,
  normalizeRealisticGraphics,
} from './scene/realisticGraphics';
import {
  DEFAULT_FINAL_GRADE,
  FINAL_GRADE_TOGGLE_KEY,
  type FinalGradeConfig,
  normalizeFinalGrade,
} from './scene/finalGrade';
import { AirportCameraMode, AirportSceneController } from './scene/AirportSceneController';
import { A320_SPEC, FlapSetting, FlightControls, FlightTelemetry } from './scene/flightPhysics';
import { CrashTelemetry, DrivingControls } from './scene/softBodyPhysics';
import { rampSteerInput, rampThrottleInput } from './scene/driftRealism';
import { ThrowableKind } from './scene/throwables';
import {
  buildMapSwitchShowroomState,
  buildRepairShowroomState,
  buildVehicleSwitchShowroomState,
} from './scene/vehicleStateRules';
import { ShowroomHUD } from './components/ShowroomHUD';
import { AirportHUD } from './components/AirportHUD';

type ActiveMapId = 'grid' | 'lago' | 'highway' | 'airport';

const INITIAL_FLIGHT_TELEMETRY: FlightTelemetry = {
  airspeedKt: 0,
  airspeedKmh: 0,
  groundSpeedKt: 0,
  altitudeM: 0,
  altitudeFt: 0,
  vsFpm: 0,
  headingDeg: 0,
  pitchDeg: 0,
  rollDeg: 0,
  aoaDeg: 0,
  sideslipDeg: 0,
  throttlePct: 0,
  n1Pct: 21,
  gLoad: 1.0,
  flaps: 1,
  gearDown: true,
  gearProgress: 1,
  brakesOn: false,
  spoilersOn: false,
  reverseActive: false,
  onGround: true,
  stallWarning: false,
  stalled: false,
  crashed: false,
  crashReason: '',
  detachedCount: 0,
  engineFire: false,
  fireIntensity: 0,
  maxDeformM: 0,
  crushedNodes: 0,
  airframeDamagePct: 0,
  touchdownFpm: null,
  touchdownG: 1,
  runwayOffsetM: 0,
  gear: [
    { id: 'nose', bodyX: 0, bodyY: -4.09, bodyZ: 10.78, maxStroke: 0.52, compressionM: 0.18, compressionFrac: 0.34, compressionVel: 0, forceN: 0, onGround: true, worldY: 0 },
    { id: 'mainL', bodyX: 3.86, bodyY: -4.09, bodyZ: -1.67, maxStroke: 0.58, compressionM: 0.2, compressionFrac: 0.34, compressionVel: 0, forceN: 0, onGround: true, worldY: 0 },
    { id: 'mainR', bodyX: -3.86, bodyY: -4.09, bodyZ: -1.67, maxStroke: 0.58, compressionM: 0.2, compressionFrac: 0.34, compressionVel: 0, forceN: 0, onGround: true, worldY: 0 },
  ],
  worldX: 0,
  worldY: A320_SPEC.cgHeightRestM,
  worldZ: 0,
  onRunway: true,
};

const INITIAL_TELEMETRY: CrashTelemetry = {
  phase: 'idle',
  impactType: 'full',
  hasImpacted: false,
  speedKmh: 0,
  targetSpeedKmh: 64,
  distanceToWallM: GRID_MAP_SPEC.wallClearDistanceM,
  frontalCrushCm: 0,
  sideCrushCm: 0,
  hoodPeakLiftCm: 0,
  fenderFlareCm: 0,
  cabinIntrusionCm: 0,
  rearLiftCm: 0,
  yawDeg: 0,
  rollDeg: 0,
  maxRollDeg: 0,
  rollFlips: 0,
  roofCrushCm: 0,
  peakG: 0,
  currentG: 0,
  impactDurationMs: 0,
  reboundM: 0,
  windshieldDamage: 0,
  headlightDamage: 0,
  leftHeadlightDamage: 0,
  rightHeadlightDamage: 0,
  airbagFront: 0,
  airbagSide: 0,
  brokenBeams: 0,
  deformedBeams: 0,
  maxBeamStressMPa: 0,
  avgFrontStressMPa: 0,
  bentHinges: 0,
  maxNodeBendDeg: 0,
  engineBayCrushCm: 0,
  chassisBendDeg: 0,
  detachedParts: 0,
  brokenSuspensions: 0,
  shatteredWindows: 0,
  engineSmoke: 0,
  engineFire: 0,
  fireActive: false,
  rpm: 820,
  gear: 0,
  throttle: 0,
  brake: 0,
  steerRad: 0,
  isReversing: false,
  isBraking: false,
  boostBar: -0.55,
  tireSlip: 0,
  rearWheelSpin: 0,
  driftAngleDeg: 0,
  latG: 0,
  longG: 0,
  handbrake: false,
  absActive: false,
  tcsActive: false,
  worldX: 0,
  worldZ: 0,
  worldYaw: 0,
  steeringPullDeg: 0,
  drivetrainHealth: 1,
  maxCornerSagCm: 0,
  doorJammedL: false,
  doorJammedR: false,
};

const PREFS_STORAGE_KEY = 'flexweb-crash-prefs-v2';

interface SavedPrefs {
  state?: Partial<ShowroomState>;
  dockOpen?: boolean;
  crashSpeedKmh?: number;
  impactType?: ImpactType;
  slowMo?: number;
  autoSlowMo?: boolean;
  audioMuted?: boolean;
  graphicsQuality?: GraphicsQualityId;
  resolutionScale?: ResolutionScaleId;
  realisticGraphics?: Partial<RealisticGraphicsConfig>;
  finalGrade?: Partial<FinalGradeConfig>;
  activeMap?: ActiveMapId;
  weather?: WeatherId;
  trafficEnabled?: boolean;
}

const VALID_MAPS = new Set<ActiveMapId>(['grid', 'lago', 'highway', 'airport']);
const VALID_WEATHERS = new Set<WeatherId>(['clear', 'rain', 'snow']);

function loadSavedPrefs(): SavedPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      if (parsed.activeMap === 'city') {
        parsed.activeMap = 'lago';
      }
      if (typeof parsed.activeMap === 'string' && !VALID_MAPS.has(parsed.activeMap as ActiveMapId)) {
        delete parsed.activeMap;
      }
      if (typeof parsed.weather === 'string' && !VALID_WEATHERS.has(parsed.weather as WeatherId)) {
        delete parsed.weather;
      }
      return parsed as SavedPrefs;
    }
    return {};
  } catch {
    return {};
  }
}

export default function App() {
  const initialPrefsRef = useRef<SavedPrefs | null>(null);
  if (initialPrefsRef.current === null) {
    initialPrefsRef.current = loadSavedPrefs();
  }
  const saved = initialPrefsRef.current;

  const initialShowroomState: ShowroomState = {
    ...DEFAULT_SHOWROOM_STATE,
    ...(saved.state ?? {}),
    doorsOpen: false,
    wheelSpin: false,
    steerDeg: 0,
  };

  const canvasMountRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<BMWSceneController | null>(null);
  const airportRef = useRef<AirportSceneController | null>(null);

  const [activeMap, setActiveMap] = useState<ActiveMapId>(saved.activeMap ?? 'grid');
  const [weather, setWeather] = useState<WeatherId>(saved.weather ?? 'clear');
  const [trafficEnabled, setTrafficEnabled] = useState<boolean>(saved.trafficEnabled ?? true);
  const [flightTelemetry, setFlightTelemetry] = useState<FlightTelemetry>(INITIAL_FLIGHT_TELEMETRY);
  const [flightLoading, setFlightLoading] = useState<boolean>(false);
  const [flightLoadingPct, setFlightLoadingPct] = useState<number>(0);
  const [flightError, setFlightError] = useState<string | null>(null);
  const [airportCamMode, setAirportCamMode] = useState<AirportCameraMode>('chase');

  const [state, setState] = useState<ShowroomState>(initialShowroomState);
  const [dockOpen, setDockOpen] = useState<boolean>(saved.dockOpen ?? true);
  const [guiHidden, setGuiHidden] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [graphicsQuality, setGraphicsQuality] = useState<GraphicsQualityId>(
    saved.graphicsQuality ?? 'auto'
  );
  const [resolutionScale, setResolutionScale] = useState<ResolutionScaleId>(
    saved.resolutionScale ?? 'auto'
  );
  const [realisticGraphics, setRealisticGraphics] = useState<RealisticGraphicsConfig>(() =>
    normalizeRealisticGraphics(saved.realisticGraphics)
  );
  const [finalGrade, setFinalGrade] = useState<FinalGradeConfig>(() =>
    normalizeFinalGrade(saved.finalGrade)
  );
  const [gradeToast, setGradeToast] = useState<string | null>(null);
  const gradeToastTimerRef = useRef<number | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const [modelLoading, setModelLoading] = useState<boolean>(true);

  const [crashSpeedKmh, setCrashSpeedKmh] = useState<number>(saved.crashSpeedKmh ?? 64);
  const [impactType, setImpactType] = useState<ImpactType>(saved.impactType ?? 'full');
  const [slowMo, setSlowMo] = useState<number>(saved.slowMo ?? 1);
  const [replayActive, setReplayActive] = useState<boolean>(false);
  const [autoSlowMo, setAutoSlowMo] = useState<boolean>(saved.autoSlowMo ?? false);
  const [audioMuted, setAudioMuted] = useState<boolean>(saved.audioMuted ?? false);
  const [showJBeam, setShowJBeam] = useState<boolean>(false);
  const [grabberOn, setGrabberOn] = useState<boolean>(false);
  const [throwKind, setThrowKind] = useState<ThrowableKind>('wheel');
  const [throwPower, setThrowPower] = useState<number>(0.65);
  const [throwCharge, setThrowCharge] = useState<number | null>(null);
  const throwChargeRef = useRef<{ startMs: number; raf: number } | null>(null);
  const [telemetry, setTelemetry] = useState<CrashTelemetry>(INITIAL_TELEMETRY);
  const [vehicles, setVehicles] = useState<SpawnedVehicleInfo[]>([]);
  const [activeDrivingControls, setActiveDrivingControls] = useState<DrivingControls>({
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  });

  // Always hold the live user configuration in a ref so map switches initialize from the
  // current state (e.g. selected paint color) rather than stale initial mount defaults.
  const latestConfigRef = useRef({
    state,
    impactType,
    slowMo,
    autoSlowMo,
    audioMuted,
    graphicsQuality,
    resolutionScale,
    realisticGraphics,
    finalGrade,
    weather,
    trafficEnabled,
  });
  latestConfigRef.current = {
    state,
    impactType,
    slowMo,
    autoSlowMo,
    audioMuted,
    graphicsQuality,
    resolutionScale,
    realisticGraphics,
    finalGrade,
    weather,
    trafficEnabled,
  };
  const lastActiveVehicleKeyRef = useRef<string>('');

  // Persist user settings in localStorage so refreshing never loses setup
  useEffect(() => {
    try {
      const payload: SavedPrefs = {
        state: {
          carModel: state.carModel,
          paint: state.paint,
          caliper: state.caliper,
          studio: state.studio,
          camera: state.camera,
          lightMode: state.lightMode,
          hazardsOn: state.hazardsOn,
        },
        dockOpen,
        crashSpeedKmh,
        impactType,
        slowMo,
        autoSlowMo,
        audioMuted,
        graphicsQuality,
        resolutionScale,
        realisticGraphics,
        finalGrade,
        activeMap,
        weather,
        trafficEnabled,
      };
      window.localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private-mode errors
    }
  }, [
    state.carModel,
    state.paint,
    state.caliper,
    state.studio,
    state.camera,
    state.lightMode,
    state.hazardsOn,
    dockOpen,
    crashSpeedKmh,
    impactType,
    slowMo,
    autoSlowMo,
    audioMuted,
    graphicsQuality,
    resolutionScale,
    realisticGraphics,
    finalGrade,
    activeMap,
    weather,
    trafficEnabled,
  ]);

  // Mount ONLY the active 3D controller (Grid Map OR Lago/Highway OR Airport) — zero double WebGL contexts!
  useEffect(() => {
    const mount = canvasMountRef.current;
    if (!mount) return;
    const cfg = latestConfigRef.current;

    if (activeMap === 'airport') {
      setFlightError(null);
      setFlightLoading(true);
      setFlightLoadingPct(0);
      const airportCtrl = new AirportSceneController({
        container: mount,
        studio: cfg.state.studio,
        graphicsQuality: cfg.graphicsQuality,
        resolutionScale: cfg.resolutionScale,
        muted: cfg.audioMuted,
        onTelemetry: (t) => setFlightTelemetry(t),
        onLoading: (loading, pct) => {
          setFlightLoading(loading);
          if (pct !== undefined) setFlightLoadingPct(pct);
        },
        onError: (msg) => setFlightError(msg),
      });
      airportRef.current = airportCtrl;
      setAirportCamMode('chase');
      return () => {
        airportCtrl.dispose();
        airportRef.current = null;
      };
    }

    const mountState = buildMapSwitchShowroomState(cfg.state);
    lastActiveVehicleKeyRef.current = '';
    setState((prev) =>
      !prev.doorsOpen && !prev.wheelSpin && prev.steerDeg === 0
        ? prev
        : buildMapSwitchShowroomState(prev)
    );

    try {
      const controller = new BMWSceneController(
        mount,
        mountState,
        (msg) => setWebglError(msg),
        (t) => setTelemetry(t),
        (loading) => setModelLoading(loading),
        (list) => {
          setVehicles(list);
          const active = list.find((v) => v.isActive);
          if (active) {
            const activeKey = `${active.id}:${active.modelId}`;
            const switchedVehicle =
              lastActiveVehicleKeyRef.current !== '' &&
              lastActiveVehicleKeyRef.current !== activeKey;
            lastActiveVehicleKeyRef.current = activeKey;
            setState((prev) => {
              const needsModelSync = prev.carModel !== active.modelId;
              const needsDoorReset =
                switchedVehicle && (prev.doorsOpen || prev.wheelSpin || prev.steerDeg !== 0);
              if (!needsModelSync && !needsDoorReset) return prev;
              return switchedVehicle
                ? buildVehicleSwitchShowroomState(prev, active.modelId)
                : { ...prev, carModel: active.modelId };
            });
          }
        },
        undefined,
        activeMap === 'lago' ? 'lago' : activeMap === 'highway' ? 'highway' : 'grid'
      );
      controller.onReplayStateChange = (active) => setReplayActive(active);
      controller.onGrabberModeChange = (on) => setGrabberOn(on);
      controllerRef.current = controller;
      if (!cfg.trafficEnabled) {
        controller.setTrafficEnabled(false);
      }
      if (cfg.impactType && cfg.impactType !== 'full') {
        controller.setImpactType(cfg.impactType);
      }
      if (cfg.slowMo && cfg.slowMo !== 1) {
        controller.setSlowMo(cfg.slowMo);
      }
      if (cfg.autoSlowMo) {
        controller.setAutoSlowMo(true);
      }
      if (cfg.audioMuted) {
        controller.setAudioMuted(true);
      }
      if (cfg.graphicsQuality && cfg.graphicsQuality !== 'auto') {
        controller.setGraphicsQuality(cfg.graphicsQuality);
      }
      if (cfg.resolutionScale && cfg.resolutionScale !== 'auto') {
        controller.setResolutionScale(cfg.resolutionScale);
      }
      controller.setRealisticGraphics(cfg.realisticGraphics);
      controller.setFinalGrade(cfg.finalGrade);
      if (cfg.weather && cfg.weather !== 'clear') {
        controller.setWeather(cfg.weather);
      }
    } catch (err) {
      setWebglError(
        err instanceof Error
          ? err.message
          : 'Unable to initialize 3D WebGL viewport on this device.'
      );
    }

    return () => {
      controllerRef.current?.dispose();
      controllerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeMap]);

  const handleLaunchCrash = useCallback(
    (speedOverride?: number) => {
      const speed = speedOverride ?? crashSpeedKmh;
      const isDynamicObstacle =
        impactType === 'ramp' ||
        impactType === 'pillars' ||
        impactType === 'blocks' ||
        impactType === 'wedge' ||
        impactType === 'bumps' ||
        impactType === 'guardrail' ||
        impactType === 'corner45' ||
        impactType === 'truck-underride' ||
        impactType === 'foam-wall' ||
        impactType === 'side-mdb' ||
        impactType === 'side-pole' ||
        impactType === 'c2c-headon' ||
        impactType === 'c2c-tbone';
      setState((prev) => {
        const isOnboard = prev.camera === 'cockpit' || prev.camera === 'hood';
        const keepWallCam =
          isOnboard ||
          (!isDynamicObstacle && (prev.camera === 'wall-side' || prev.camera === 'wall-34'));
        return {
          ...prev,
          doorsOpen: false,
          steerDeg: 0,
          wheelSpin: false,
          camera: keepWallCam ? prev.camera : 'chase',
        };
      });
      controllerRef.current?.launchCrash(speed, undefined, impactType);
    },
    [crashSpeedKmh, impactType]
  );

  const handleImpactType = useCallback((nextType: ImpactType) => {
    setImpactType(nextType);
    controllerRef.current?.setImpactType(nextType);
  }, []);

  const handleResetCrash = useCallback(() => {
    controllerRef.current?.resetCrash();
    setState((prev) => buildRepairShowroomState(prev));
  }, []);

  const handleToggleReplay = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    if (controller.isReplayActive()) {
      controller.stopReplay();
    } else {
      controller.startReplay();
    }
  }, []);

  const handleSpawnVehicle = useCallback((modelId: CarModelId) => {
    setState((prev) => buildVehicleSwitchShowroomState(prev, modelId));
    void controllerRef.current?.spawnVehicle(modelId);
  }, []);

  const handleSelectVehicle = useCallback((id: string) => {
    setState((prev) => buildVehicleSwitchShowroomState(prev));
    controllerRef.current?.selectVehicle(id);
  }, []);

  const handleRemoveVehicle = useCallback((id: string) => {
    controllerRef.current?.removeVehicle(id);
  }, []);

  const handleSlowMo = useCallback((scale: number) => {
    setSlowMo(scale);
    controllerRef.current?.setSlowMo(scale);
  }, []);

  const handleToggleAutoSlowMo = useCallback(() => {
    setAutoSlowMo((prev) => {
      const next = !prev;
      controllerRef.current?.setAutoSlowMo(next);
      return next;
    });
  }, []);

  const handleToggleAudioMuted = useCallback(() => {
    setAudioMuted((prev) => {
      const next = !prev;
      controllerRef.current?.setAudioMuted(next);
      return next;
    });
  }, []);

  const handleStartFreeDrive = useCallback(() => {
    setState((prev) => {
      const isOnboard = prev.camera === 'cockpit' || prev.camera === 'hood';
      return {
        ...prev,
        doorsOpen: false,
        steerDeg: 0,
        wheelSpin: false,
        camera: isOnboard ? prev.camera : 'chase',
      };
    });
    controllerRef.current?.startFreeDrive();
  }, []);

  const handleTeleportToZone = useCallback((zone: ZoneId) => {
    // Drop any held driving input so the car does not lurch on arrival.
    pressedKeysRef.current.clear();
    touchControlsRef.current = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    // Zero the input ramp too, so a held key cannot re-apply after arrival.
    rampTargetRef.current = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    rampCurrentRef.current = { throttle: 0, brake: 0, steer: 0, handbrake: false };
    setActiveDrivingControls(touchControlsRef.current);
    setState((prev) => {
      const isOnboard = prev.camera === 'cockpit' || prev.camera === 'hood';
      return {
        ...prev,
        doorsOpen: false,
        steerDeg: 0,
        wheelSpin: false,
        camera: isOnboard ? prev.camera : 'chase',
      };
    });
    controllerRef.current?.teleportToZone(zone);
  }, []);

  const handleToggleGrabber = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    // Controller refuses during Replay and reports the real mode back
    // through onGrabberModeChange.
    controller.setGrabberMode(!controller.isGrabberMode());
  }, []);

  const handleThrowObject = useCallback(
    (power01?: number) => {
      controllerRef.current?.throwObject(throwKind, power01 ?? throwPower);
    },
    [throwKind, throwPower]
  );

  const handleDropObject = useCallback(() => {
    controllerRef.current?.dropObject(throwKind);
  }, [throwKind]);

  const handleClearThrowables = useCallback(() => {
    controllerRef.current?.clearThrowables();
  }, []);

  const handleToggleJBeam = useCallback(() => {
    setShowJBeam((prev) => {
      const next = !prev;
      controllerRef.current?.setShowJBeam(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const syncFs = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      setIsFullscreen(Boolean(document.fullscreenElement || doc.webkitFullscreenElement));
    };
    document.addEventListener('fullscreenchange', syncFs);
    document.addEventListener('webkitfullscreenchange', syncFs);
    syncFs();
    return () => {
      document.removeEventListener('fullscreenchange', syncFs);
      document.removeEventListener('webkitfullscreenchange', syncFs);
    };
  }, []);

  const handleToggleFullscreen = useCallback(() => {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const root = document.documentElement as HTMLElement & {
      webkitRequestFullscreen?: () => Promise<void> | void;
    };
    try {
      let result: Promise<void> | void | undefined;
      if (document.fullscreenElement || doc.webkitFullscreenElement) {
        if (document.exitFullscreen) {
          result = document.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          result = doc.webkitExitFullscreen();
        }
      } else if (root.requestFullscreen) {
        result = root.requestFullscreen();
      } else if (root.webkitRequestFullscreen) {
        result = root.webkitRequestFullscreen();
      }
      if (result && typeof (result as Promise<void>).catch === 'function') {
        void (result as Promise<void>).catch(() => {
          // Fullscreen may be disallowed in sandboxed iframes or without user gesture
        });
      }
    } catch {
      // Ignore if fullscreen is blocked by browser policy
    }
  }, []);

  const handleToggleGuiHidden = useCallback(() => {
    setGuiHidden((prev) => !prev);
  }, []);

  const handleChangeGraphicsQuality = useCallback((quality: GraphicsQualityId) => {
    setGraphicsQuality(quality);
    controllerRef.current?.setGraphicsQuality(quality);
  }, []);

  const handleChangeResolutionScale = useCallback((scale: ResolutionScaleId) => {
    setResolutionScale(scale);
    controllerRef.current?.setResolutionScale(scale);
  }, []);

  const handleToggleRealisticEffect = useCallback((id: RealisticEffectId) => {
    setRealisticGraphics((prev) => {
      const nextVal = !prev[id];
      controllerRef.current?.setRealisticEffect(id, nextVal);
      return { ...prev, [id]: nextVal };
    });
  }, []);

  const handleApplyRealisticPreset = useCallback((mode: 'all' | 'perf') => {
    const nextCfg =
      mode === 'all'
        ? { ...DEFAULT_REALISTIC_GRAPHICS }
        : getPresetRealisticGraphics('low', false);
    setRealisticGraphics(nextCfg);
    controllerRef.current?.setRealisticGraphics(nextCfg);
  }, []);

  const showGradeToast = useCallback((label: string) => {
    setGradeToast(label);
    if (gradeToastTimerRef.current !== null) {
      window.clearTimeout(gradeToastTimerRef.current);
    }
    gradeToastTimerRef.current = window.setTimeout(() => {
      setGradeToast(null);
      gradeToastTimerRef.current = null;
    }, 1400);
  }, []);

  const handleChangeFinalGrade = useCallback((patch: Partial<FinalGradeConfig>) => {
    setFinalGrade((prev) => {
      const next = normalizeFinalGrade({ ...prev, ...patch });
      latestConfigRef.current.finalGrade = next;
      controllerRef.current?.setFinalGrade(next);
      return next;
    });
  }, []);

  const handleResetFinalGrade = useCallback(() => {
    const next = { ...DEFAULT_FINAL_GRADE };
    latestConfigRef.current.finalGrade = next;
    setFinalGrade(next);
    controllerRef.current?.setFinalGrade(next);
    showGradeToast('Final Grade: Reset');
  }, [showGradeToast]);

  const handleToggleFinalGrade = useCallback(() => {
    setFinalGrade((prev) => {
      const next = { ...prev, enabled: !prev.enabled };
      latestConfigRef.current.finalGrade = next;
      controllerRef.current?.setFinalGrade(next);
      showGradeToast(
        next.enabled
          ? `Final Grade: ON (${next.toneMapping.toUpperCase()})`
          : `Final Grade: OFF (Raw ${next.toneMapping.toUpperCase()} + Bloom)`
      );
      return next;
    });
  }, [showGradeToast]);

  useEffect(() => {
    return () => {
      if (gradeToastTimerRef.current !== null) {
        window.clearTimeout(gradeToastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.setHudVisible(!guiHidden);
  }, [guiHidden]);

  // Unified Keyboard + On-Screen Pedals/Arrows Driving Controls (WASD/ZQSD/Arrows + Space + Tab vehicle switch)
  const pressedKeysRef = useRef<Set<string>>(new Set());
  const touchControlsRef = useRef<DrivingControls>({
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  });
  // drft_realism input shaping: digital steer/throttle are ramped toward
  // their target (steer attack ~3/s, return ~5/s, throttle smoothed) so
  // keyboard/touch inputs read like hands+rack instead of a step function.
  // Brake and handbrake stay instant. VF input format is unchanged.
  const rampTargetRef = useRef<DrivingControls>({
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  });
  const rampCurrentRef = useRef<DrivingControls>({
    throttle: 0,
    brake: 0,
    steer: 0,
    handbrake: false,
  });
  const rampRafRef = useRef<number | null>(null);
  const rampLastMsRef = useRef(0);

  const syncMergedDrivingControls = useCallback(() => {
    const keys = pressedKeysRef.current;
    const touch = touchControlsRef.current;
    const kbThrottle = keys.has('w') || keys.has('z') || keys.has('arrowup') ? 1 : 0;
    const kbBrake = keys.has('s') || keys.has('arrowdown') ? 1 : 0;
    const kbLeft = keys.has('a') || keys.has('q') || keys.has('arrowleft') ? 1 : 0;
    const kbRight = keys.has('d') || keys.has('arrowright') ? 1 : 0;
    const kbSteer = kbLeft - kbRight;
    const kbHandbrake = keys.has(' ');

    const target: DrivingControls = {
      throttle: Math.max(kbThrottle, touch.throttle),
      brake: Math.max(kbBrake, touch.brake),
      steer: kbSteer !== 0 ? kbSteer : touch.steer,
      handbrake: kbHandbrake || touch.handbrake,
    };
    rampTargetRef.current = target;
    // Brake/handbrake apply this instant; steer/throttle keep their
    // current ramped value and travel toward the target in the loop.
    const immediate: DrivingControls = {
      throttle: rampCurrentRef.current.throttle,
      brake: target.brake,
      steer: rampCurrentRef.current.steer,
      handbrake: target.handbrake,
    };
    rampCurrentRef.current = immediate;
    setActiveDrivingControls(immediate);
    controllerRef.current?.setDrivingControls(immediate);

    if (rampRafRef.current !== null) return;
    rampLastMsRef.current = performance.now();
    const stepRamp = (nowMs: number) => {
      const dt = Math.min(0.05, Math.max(0, (nowMs - rampLastMsRef.current) / 1000));
      rampLastMsRef.current = nowMs;
      const tgt = rampTargetRef.current;
      const cur = rampCurrentRef.current;
      const next: DrivingControls = {
        throttle: rampThrottleInput(cur.throttle, tgt.throttle, dt),
        brake: tgt.brake,
        steer: rampSteerInput(cur.steer, tgt.steer, dt),
        handbrake: tgt.handbrake,
      };
      rampCurrentRef.current = next;
      setActiveDrivingControls(next);
      controllerRef.current?.setDrivingControls(next);
      if (next.steer !== tgt.steer || next.throttle !== tgt.throttle) {
        rampRafRef.current = window.requestAnimationFrame(stepRamp);
      } else {
        rampRafRef.current = null;
      }
    };
    rampRafRef.current = window.requestAnimationFrame(stepRamp);
  }, []);

  const handleTouchControlChange = useCallback(
    (patch: Partial<DrivingControls>) => {
      touchControlsRef.current = { ...touchControlsRef.current, ...patch };
      syncMergedDrivingControls();
    },
    [syncMergedDrivingControls]
  );

  useEffect(
    () => () => {
      if (rampRafRef.current !== null) {
        window.cancelAnimationFrame(rampRafRef.current);
        rampRafRef.current = null;
      }
    },
    []
  );

  useEffect(() => {
    if (activeMap === 'airport') return;
    const syncDrivingInputs = () => syncMergedDrivingControls();

    const driveKeys = new Set([
      'w',
      'z',
      's',
      'a',
      'q',
      'd',
      'arrowup',
      'arrowdown',
      'arrowleft',
      'arrowright',
      ' ',
    ]);
    const camCycle: CameraPresetId[] = ['chase', 'cockpit', 'hood', 'hero', 'grid100'];
    const slowMoCycle = [1, 0.5, 0.25, 0.1];
    const lightCycle: LightMode[] = ['off', 'drl', 'full'];

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      const k = e.key.toLowerCase();
      if (driveKeys.has(k)) {
        if (k.startsWith('arrow') || k === ' ') {
          e.preventDefault();
        }
        if (!pressedKeysRef.current.has(k)) {
          pressedKeysRef.current.add(k);
          syncDrivingInputs();
        }
        return;
      }
      if (k === 'tab') {
        e.preventDefault();
        if (!e.repeat) {
          controllerRef.current?.cycleVehicle();
        }
        return;
      }
      if (e.repeat) return;

      if (k === 'h') {
        setDockOpen((prev) => !prev);
      } else if (k === 'o') {
        const next = { ...latestConfigRef.current.state, doorsOpen: !latestConfigRef.current.state.doorsOpen };
        latestConfigRef.current.state = next;
        setState(next);
        controllerRef.current?.updateState(next);
      } else if (k === 'r') {
        pressedKeysRef.current.clear();
        handleResetCrash();
      } else if (k === 'b') {
        handleToggleJBeam();
      } else if (k === 'g') {
        handleToggleGrabber();
      } else if (k === 'c') {
        const prev = latestConfigRef.current.state;
        const idx = camCycle.indexOf(prev.camera);
        const nextCam = camCycle[(idx + 1) % camCycle.length];
        const next = { ...prev, camera: nextCam };
        latestConfigRef.current.state = next;
        setState(next);
        controllerRef.current?.updateState(next, nextCam);
      } else if (k === 't') {
        setSlowMo((prev) => {
          const idx = slowMoCycle.indexOf(prev);
          const nextScale = slowMoCycle[(idx + 1) % slowMoCycle.length];
          controllerRef.current?.setSlowMo(nextScale);
          return nextScale;
        });
      } else if (k === 'f') {
        const next = { ...latestConfigRef.current.state, hazardsOn: !latestConfigRef.current.state.hazardsOn };
        latestConfigRef.current.state = next;
        setState(next);
        controllerRef.current?.updateState(next);
      } else if (k === 'l') {
        const prev = latestConfigRef.current.state;
        const idx = lightCycle.indexOf(prev.lightMode);
        const nextMode = lightCycle[(idx + 1) % lightCycle.length];
        const next = { ...prev, lightMode: nextMode };
        latestConfigRef.current.state = next;
        setState(next);
        controllerRef.current?.updateState(next);
      } else if (k === 'm') {
        handleToggleAudioMuted();
      } else if (k === 'y') {
        // Windshield wipers: auto -> on -> off (auto = rain/snow).
        controllerRef.current?.toggleWipers();
      } else if (k === 'u') {
        setGuiHidden((prev) => !prev);
      } else if (k === 'p') {
        handleToggleReplay();
      } else if (k === FINAL_GRADE_TOGGLE_KEY) {
        handleToggleFinalGrade();
      } else if (k >= '1' && k <= '5') {
        const kinds: ThrowableKind[] = ['wheel', 'rock', 'barrel', 'crate', 'cone'];
        setThrowKind(kinds[Number(k) - 1]);
      } else if (k === 'x') {
        handleClearThrowables();
      } else if (k === 'v') {
        // Hold V to charge the throw, release to launch.
        if (!throwChargeRef.current) {
          const startMs = performance.now();
          const tick = () => {
            const charge = Math.min(1, 0.15 + ((performance.now() - startMs) / 1200) * 0.85);
            setThrowCharge(charge);
            if (throwChargeRef.current) {
              throwChargeRef.current.raf = window.requestAnimationFrame(tick);
            }
          };
          throwChargeRef.current = { startMs, raf: window.requestAnimationFrame(tick) };
          setThrowCharge(0.15);
        }
      } else if (k === 'escape') {
        if (controllerRef.current?.isGrabberMode()) {
          controllerRef.current.setGrabberMode(false);
        } else {
          controllerRef.current?.stopReplay();
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (k === 'v' && throwChargeRef.current) {
        const charge = Math.min(
          1,
          0.15 + ((performance.now() - throwChargeRef.current.startMs) / 1200) * 0.85
        );
        window.cancelAnimationFrame(throwChargeRef.current.raf);
        throwChargeRef.current = null;
        setThrowCharge(null);
        handleThrowObject(charge);
      }
      if (pressedKeysRef.current.delete(k)) {
        syncDrivingInputs();
      }
    };

    const onBlur = () => {
      if (pressedKeysRef.current.size > 0) {
        pressedKeysRef.current.clear();
        syncDrivingInputs();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [activeMap, handleResetCrash, handleToggleJBeam, handleToggleGrabber, handleThrowObject, handleClearThrowables, handleToggleAudioMuted, handleToggleReplay, handleToggleFinalGrade, syncMergedDrivingControls]);

  useEffect(() => {
    airportRef.current?.setStudio(state.studio);
  }, [state.studio]);

  useEffect(() => {
    airportRef.current?.setMuted(audioMuted);
  }, [audioMuted]);

  useEffect(() => {
    airportRef.current?.setGraphicsQuality(graphicsQuality);
  }, [graphicsQuality]);

  useEffect(() => {
    airportRef.current?.setResolutionScale(resolutionScale);
  }, [resolutionScale]);

  const applyUpdate = useCallback(
    (updater: (prev: ShowroomState) => ShowroomState, cameraTrigger?: CameraPresetId) => {
      const next = updater(latestConfigRef.current.state);
      latestConfigRef.current.state = next;
      setState(next);
      controllerRef.current?.updateState(next, cameraTrigger);
    },
    []
  );

  const handleCarModel = useCallback(
    (carModel: CarModelId) =>
      applyUpdate((p) => buildVehicleSwitchShowroomState(p, carModel)),
    [applyUpdate]
  );

  const handlePaint = useCallback(
    (paint: PaintId) => applyUpdate((p) => ({ ...p, paint })),
    [applyUpdate]
  );

  const handleCaliper = useCallback(
    (caliper: CaliperId) => applyUpdate((p) => ({ ...p, caliper })),
    [applyUpdate]
  );

  const handleStudio = useCallback(
    (studio: StudioId) => applyUpdate((p) => ({ ...p, studio })),
    [applyUpdate]
  );

  const handleCamera = useCallback(
    (camera: CameraPresetId) => applyUpdate((p) => ({ ...p, camera }), camera),
    [applyUpdate]
  );

  const handleToggleDoors = useCallback(
    () => applyUpdate((p) => ({ ...p, doorsOpen: !p.doorsOpen })),
    [applyUpdate]
  );

  const handleLightMode = useCallback(
    (lightMode: LightMode) => applyUpdate((p) => ({ ...p, lightMode })),
    [applyUpdate]
  );

  const handleToggleHazards = useCallback(
    () => applyUpdate((p) => ({ ...p, hazardsOn: !p.hazardsOn })),
    [applyUpdate]
  );

  const handleToggleWheelSpin = useCallback(
    () => applyUpdate((p) => ({ ...p, wheelSpin: !p.wheelSpin })),
    [applyUpdate]
  );

  const handleSteer = useCallback(
    (steerDeg: number) => applyUpdate((p) => ({ ...p, steerDeg })),
    [applyUpdate]
  );

  return (
    <main
      className="relative h-full w-full overflow-hidden bg-[#0b0d12]"
      data-car-model={state.carModel}
      data-impact-type={impactType}
      data-paint={state.paint}
      data-caliper={state.caliper}
      data-studio={state.studio}
      data-camera={state.camera}
      data-doors={state.doorsOpen ? 'open' : 'closed'}
      data-lights={state.lightMode}
      data-crash-phase={telemetry.phase}
      data-jbeam={showJBeam ? 'on' : 'off'}
      data-grabber={grabberOn ? 'on' : 'off'}
      data-controls-open={dockOpen ? 'true' : 'false'}
    >
      {/* Dedicated empty mount div strictly separated from sibling React HUD overlays */}
      <div
        ref={canvasMountRef}
        className="h-full w-full cursor-grab active:cursor-grabbing"
        aria-label="Interactive 3D Soft-Body Vehicle Crash Simulator"
      />

      {webglError && activeMap !== 'airport' && (
        <div
          role="alert"
          className="fixed inset-0 z-20 flex items-center justify-center bg-[#0b0d12] p-6 text-center text-slate-200"
        >
          <div className="max-w-md rounded-2xl border border-white/10 bg-[#141821] p-6">
            <h2 className="font-display text-lg font-semibold">3D Viewport Unavailable</h2>
            <p className="mt-2 text-sm text-slate-400">{webglError}</p>
          </div>
        </div>
      )}

      {activeMap === 'airport' ? (
        <AirportHUD
          telemetry={flightTelemetry}
          studio={state.studio}
          loading={flightLoading}
          loadingPct={flightLoadingPct}
          errorMsg={flightError}
          muted={audioMuted}
          guiHidden={guiHidden}
          isFullscreen={isFullscreen}
          cameraMode={airportCamMode}
          onSwitchToGridMap={() => setActiveMap('grid')}
          onSwitchToLagoMap={() => setActiveMap('lago')}
          onSwitchToHighwayMap={() => setActiveMap('highway')}
          onChangeStudio={handleStudio}
          onToggleMuted={handleToggleAudioMuted}
          onToggleGuiHidden={handleToggleGuiHidden}
          onToggleFullscreen={handleToggleFullscreen}
          onSetCameraMode={(mode) => {
            setAirportCamMode(mode);
            airportRef.current?.setCameraMode(mode);
          }}
          onSetThrottle={(val) => airportRef.current?.setThrottle(val)}
          onSetFlaps={(f: FlapSetting) => airportRef.current?.setFlaps(f)}
          onToggleGear={() => airportRef.current?.toggleGear()}
          onToggleBrakes={() => airportRef.current?.toggleBrakes()}
          onToggleSpoilers={() => airportRef.current?.toggleSpoilers()}
          onToggleReverse={() => airportRef.current?.toggleReverse()}
          onResetRunway={() => airportRef.current?.resetToRunway()}
          onFinalApproach={() => airportRef.current?.startFinalApproach()}
          onTouchPatch={(patch: Partial<FlightControls>) => airportRef.current?.setTouchPatch(patch)}
        />
      ) : (
        <ShowroomHUD
          state={state}
          activeMap={activeMap}
          weather={weather}
          trafficEnabled={trafficEnabled}
          dockOpen={dockOpen}
          guiHidden={guiHidden}
          isFullscreen={isFullscreen}
          graphicsQuality={graphicsQuality}
          resolutionScale={resolutionScale}
          realisticGraphics={realisticGraphics}
          finalGrade={finalGrade}
          modelLoading={modelLoading}
          crashSpeedKmh={crashSpeedKmh}
          impactType={impactType}
          slowMo={slowMo}
          autoSlowMo={autoSlowMo}
          audioMuted={audioMuted}
          showJBeam={showJBeam}
          grabberOn={grabberOn}
          onToggleGrabber={handleToggleGrabber}
          throwKind={throwKind}
          onSelectThrowKind={setThrowKind}
          throwPower={throwPower}
          onChangeThrowPower={setThrowPower}
          throwCharge={throwCharge}
          onThrowObject={() => handleThrowObject()}
          onDropObject={handleDropObject}
          onClearThrowables={handleClearThrowables}
          telemetry={telemetry}
          vehicles={vehicles}
          activeDrivingControls={activeDrivingControls}
          onToggleDock={() => setDockOpen((v) => !v)}
          onToggleGuiHidden={handleToggleGuiHidden}
          onToggleFullscreen={handleToggleFullscreen}
          onChangeGraphicsQuality={handleChangeGraphicsQuality}
          onChangeResolutionScale={handleChangeResolutionScale}
          onToggleRealisticEffect={handleToggleRealisticEffect}
          onApplyRealisticPreset={handleApplyRealisticPreset}
          onChangeFinalGrade={handleChangeFinalGrade}
          onResetFinalGrade={handleResetFinalGrade}
          onChangeCarModel={handleCarModel}
          onSpawnVehicle={handleSpawnVehicle}
          onSelectVehicle={handleSelectVehicle}
          onRemoveVehicle={handleRemoveVehicle}
          onTouchControlChange={handleTouchControlChange}
          onChangePaint={handlePaint}
          onChangeCaliper={handleCaliper}
          onChangeStudio={handleStudio}
          onSelectCamera={handleCamera}
          onToggleDoors={handleToggleDoors}
          onChangeLightMode={handleLightMode}
          onToggleHazards={handleToggleHazards}
          onToggleWheelSpin={handleToggleWheelSpin}
          onChangeSteer={handleSteer}
          onChangeCrashSpeed={setCrashSpeedKmh}
          onChangeImpactType={handleImpactType}
          onLaunchCrash={() => handleLaunchCrash()}
          onStartFreeDrive={handleStartFreeDrive}
          onTeleportToZone={handleTeleportToZone}
          onResetCrash={handleResetCrash}
          replayActive={replayActive}
          onToggleReplay={handleToggleReplay}
          onChangeSlowMo={handleSlowMo}
          onToggleAutoSlowMo={handleToggleAutoSlowMo}
          onToggleAudioMuted={handleToggleAudioMuted}
          onToggleJBeam={handleToggleJBeam}
          onSwitchMap={(map) => setActiveMap(map)}
          onChangeWeather={(nextWeather) => {
            setWeather(nextWeather);
            controllerRef.current?.setWeather(nextWeather);
          }}
          onToggleTraffic={() => {
            setTrafficEnabled((prev) => {
              const next = !prev;
              controllerRef.current?.setTrafficEnabled(next);
              return next;
            });
          }}
        />
      )}
      {gradeToast && activeMap !== 'airport' && (
        <div
          role="status"
          aria-live="polite"
          data-testid="final-grade-toast"
          className="pointer-events-none fixed left-1/2 top-16 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-black/75 px-3.5 py-1.5 font-mono text-[11px] font-medium text-white shadow-lg backdrop-blur-md"
        >
          {gradeToast}
        </div>
      )}
    </main>
  );
}

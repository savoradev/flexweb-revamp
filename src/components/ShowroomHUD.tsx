import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUp,
  Binoculars,
  Box,
  Boxes,
  BrickWall,
  Camera,
  Car,
  CarFront,
  ChevronDown,
  ChevronUp,
  ChevronsUp,
  CircleDot,
  CircleGauge,
  CloudFog,
  CloudRain,
  Columns3,
  CornerUpRight,
  Disc3,
  DoorClosed,
  DoorOpen,
  Drum,
  Eraser,
  Eye,
  EyeOff,
  Fence,
  Flame,
  Funnel,
  Gamepad2,
  Gauge,
  Gem,
  Grid,
  GripVertical,
  HandGrab,
  History,
  Keyboard,
  Layers,
  Lightbulb,
  LightbulbOff,
  LoaderCircle,
  LucideIcon,
  Maximize2,
  Milestone,
  Minimize2,
  Monitor,
  Moon,
  Mountain,
  Package,
  Palette,
  PanelRight,
  PanelTopOpen,
  PanelBottomOpen,
  Plane,
  Plus,
  Puzzle,
  RefreshCw,
  Rocket,
  RotateCcw,
  RotateCw,
  Route,
  Scan,
  Send,
  Settings,
  ShieldAlert,
  Sliders,
  Snowflake,
  Sparkles,
  SquareParking,
  Sun,
  SunDim,
  Sunset,
  Timer,
  TrafficCone,
  TreePine,
  Trees,
  TrendingDown,
  TrendingUp,
  Triangle,
  Truck,
  Video,
  Volume2,
  VolumeX,
  Waves,
  Wind,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  BMW_DIMS,
  CALIPER_FINISHES,
  CAMERA_PRESETS,
  CAR_MODELS,
  CRASH_SPEED_PRESETS,
  CaliperId,
  CameraPresetId,
  CarModelId,
  GRAPHICS_QUALITY_PRESETS,
  GraphicsQualityId,
  IMPACT_TYPE_PRESETS,
  ImpactType,
  LightMode,
  PAINT_FINISHES,
  PaintId,
  RESOLUTION_SCALE_PRESETS,
  ResolutionScaleId,
  SLOW_MO_PRESETS,
  STUDIO_THEMES,
  ShowroomState,
  StudioId,
  WeatherId,
  ZONE_ENTRIES,
  ZoneId,
  getPaintFinish,
  getStudioTheme,
} from '../scene/carConfig';
import { CrashTelemetry, DrivingControls } from '../scene/softBodyPhysics';
import { SpawnedVehicleInfo } from '../scene/BMWSceneController';
import { THROWABLE_KINDS, THROWABLE_SPECS, ThrowableKind } from '../scene/throwables';
import { MotorsportCluster } from './MotorsportCluster';
import { DrivingControlsOverlay } from './DrivingControlsOverlay';
import { LagoMinimap } from './LagoMinimap';

type DockTab = 'crash' | 'exterior' | 'camera' | 'actions';

// Icon-first GUI (Hugo, 2026-12-28): labels live in title/aria-label, only
// numbers, units and ultra-short catalog codes stay visible.
const CAR_SHORT: Record<string, string> = {
  'bmw-m4-gltf': 'GT',
  'bmw-m4-f82': 'CS',
  'bmw-x7-m60i': 'SUV',
  'apex-luxury-sedan': 'Sedan',
  'apex-muscle-demon': 'Demon',
  'apex-hyper-gt': 'Hyper',
  'apex-classic-sedan': 'Classic',
};
const IMPACT_ICONS: Record<string, LucideIcon> = {
  full: BrickWall, offset40: BrickWall, small25: BrickWall, pole: Milestone,
  'side-mdb': PanelRight, 'side-pole': ArrowLeftRight, 'c2c-headon': CarFront,
  'c2c-tbone': CornerUpRight, ramp: TrendingUp, 'stunt-jump': Rocket,
  'half-ramp': Triangle, 'mega-ramp': Mountain, 'double-wedge': ChevronsUp,
  pillars: Columns3, blocks: Boxes, wedge: Triangle, bollard: GripVertical,
  'split-wall': Funnel, 'narrow-gate': DoorClosed, 'step-drop': TrendingDown,
  bumps: Waves, 'deformable-offset': Layers, 'truck-underride': Truck,
  guardrail: Fence, corner45: CornerUpRight, 'parked-car': SquareParking,
  'foam-wall': Box, barrels: Drum,
};
const IMPACT_BADGE: Record<string, string> = {
  full: '100%', offset40: '40%', small25: '25%',
  'deformable-offset': '40%', corner45: '45°', 'half-ramp': '½',
};
const CAMERA_ICONS: Record<string, LucideIcon> = {
  grid100: Grid, chase: Video, cockpit: CircleGauge, hood: PanelTopOpen,
  'wall-side': BrickWall, 'wall-34': Scan, hero: Sparkles, front: CarFront,
  side: Car, rear: Car, wheel: Disc3, overview: Binoculars,
};
const CAMERA_SHORT: Record<string, string> = {
  grid100: '100m', chase: 'Chase', cockpit: 'Cockpit', hood: 'Hood',
  'wall-side': 'Wall', 'wall-34': 'Wall ¾', hero: 'Hero', front: 'Front',
  side: 'Side', rear: 'Rear', wheel: 'Wheel', overview: 'Track',
};
const THROW_ICONS: Record<ThrowableKind, LucideIcon> = {
  wheel: Disc3, rock: Gem, barrel: Drum, crate: Package, cone: TrafficCone,
};

interface ShowroomHUDProps {
  state: ShowroomState;
  activeMap: 'grid' | 'lago' | 'highway' | 'downhill' | 'forest' | 'forest-mist';
  weather: WeatherId;
  trafficEnabled: boolean;
  dockOpen: boolean;
  guiHidden: boolean;
  isFullscreen: boolean;
  graphicsQuality: GraphicsQualityId;
  resolutionScale: ResolutionScaleId;
  modelLoading: boolean;
  crashSpeedKmh: number;
  impactType: ImpactType;
  slowMo: number;
  autoSlowMo: boolean;
  audioMuted: boolean;
  showJBeam: boolean;
  grabberOn: boolean;
  onToggleGrabber: () => void;
  throwKind: ThrowableKind;
  onSelectThrowKind: (kind: ThrowableKind) => void;
  throwPower: number;
  onChangeThrowPower: (power01: number) => void;
  throwCharge: number | null;
  onThrowObject: () => void;
  onDropObject: () => void;
  onClearThrowables: () => void;
  telemetry: CrashTelemetry;
  vehicles: SpawnedVehicleInfo[];
  activeDrivingControls: DrivingControls;
  onToggleDock: () => void;
  onToggleGuiHidden: () => void;
  onToggleFullscreen: () => void;
  onChangeGraphicsQuality: (quality: GraphicsQualityId) => void;
  onChangeResolutionScale: (scale: ResolutionScaleId) => void;
  onChangeCarModel: (carModel: CarModelId) => void;
  onSpawnVehicle: (carModel: CarModelId) => void;
  onSelectVehicle: (id: string) => void;
  onRemoveVehicle: (id: string) => void;
  onTouchControlChange: (patch: Partial<DrivingControls>) => void;
  onChangePaint: (paint: PaintId) => void;
  onChangeCaliper: (caliper: CaliperId) => void;
  onChangeStudio: (studio: StudioId) => void;
  onSelectCamera: (camera: CameraPresetId) => void;
  onToggleDoors: () => void;
  onToggleHood: () => void;
  onToggleTrunk: () => void;
  onChangeLightMode: (mode: LightMode) => void;
  onToggleHazards: () => void;
  onToggleWheelSpin: () => void;
  onChangeSteer: (deg: number) => void;
  onChangeCrashSpeed: (kmh: number) => void;
  onChangeImpactType: (type: ImpactType) => void;
  onLaunchCrash: () => void;
  onStartFreeDrive: () => void;
  onTeleportToZone: (zone: ZoneId) => void;
  onResetCrash: () => void;
  replayActive: boolean;
  onToggleReplay: () => void;
  onChangeSlowMo: (scale: number) => void;
  onToggleAutoSlowMo: () => void;
  onToggleAudioMuted: () => void;
  onToggleJBeam: () => void;
  onSwitchMap: (map: 'grid' | 'lago' | 'highway' | 'downhill' | 'forest' | 'forest-mist') => void;
  onChangeWeather: (weather: WeatherId) => void;
  onToggleTraffic: () => void;
}

export const ShowroomHUD: React.FC<ShowroomHUDProps> = React.memo(({
  state,
  activeMap,
  weather,
  trafficEnabled,
  dockOpen,
  guiHidden,
  isFullscreen,
  graphicsQuality,
  resolutionScale,
  modelLoading,
  crashSpeedKmh,
  impactType,
  slowMo,
  autoSlowMo,
  audioMuted,
  showJBeam,
  grabberOn,
  onToggleGrabber,
  throwKind,
  onSelectThrowKind,
  throwPower,
  onChangeThrowPower,
  throwCharge,
  onThrowObject,
  onDropObject,
  onClearThrowables,
  telemetry,
  vehicles,
  activeDrivingControls,
  onToggleDock,
  onToggleGuiHidden,
  onToggleFullscreen,
  onChangeGraphicsQuality,
  onChangeResolutionScale,
  onChangeCarModel,
  onSpawnVehicle,
  onSelectVehicle,
  onRemoveVehicle,
  onTouchControlChange,
  onChangePaint,
  onChangeCaliper,
  onChangeStudio,
  onSelectCamera,
  onToggleDoors,
  onToggleHood,
  onToggleTrunk,
  onChangeLightMode,
  onToggleHazards,
  onToggleWheelSpin,
  onChangeSteer,
  onChangeCrashSpeed,
  onChangeImpactType,
  onLaunchCrash,
  onStartFreeDrive,
  onTeleportToZone,
  onResetCrash,
  replayActive,
  onToggleReplay,
  onChangeSlowMo,
  onToggleAutoSlowMo,
  onToggleAudioMuted,
  onToggleJBeam,
  onSwitchMap,
  onChangeWeather,
  onToggleTraffic,
}) => {
  const [activeTab, setActiveTab] = useState<DockTab>('crash');
  const [spawnMenuOpen, setSpawnMenuOpen] = useState(false);
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false);

  const theme = getStudioTheme(state.studio);
  const paintInfo = getPaintFinish(state.paint);
  const isLight = theme.isLightUI;

  // High-contrast, non-blur solid/semi-opaque surfaces (no backdrop-filter over WebGL)
  const dockBg = isLight
    ? 'bg-[#f8fafc]/95 border-[#cbd5e1] text-[#0f172a]'
    : 'bg-[#10141c]/95 border-white/12 text-[#f1f5f9]';
  const mutedText = isLight ? 'text-[#475569]' : 'text-[#94a3b8]';
  const subtleBg = isLight ? 'bg-[#e2e8f0]/80' : 'bg-white/6';
  const activeTabBtn = isLight
    ? 'bg-[#0f172a] text-[#f8fafc]'
    : 'bg-[#f8fafc] text-[#0b0d12]';
  const inactiveTabBtn = isLight
    ? 'text-[#334155] hover:text-[#0f172a] hover:bg-black/5'
    : 'text-[#cbd5e1] hover:text-white hover:bg-white/8';
  const pillBtnActive = isLight
    ? 'bg-[#0f172a] text-white border-[#0f172a]'
    : 'bg-[#f8fafc] text-[#0b0d12] border-[#f8fafc]';
  const pillBtnIdle = isLight
    ? 'bg-white text-[#1e293b] border-[#cbd5e1] hover:border-[#64748b]'
    : 'bg-[#181e2a] text-[#e2e8f0] border-white/12 hover:border-white/30';
  // 40px tactile icon buttons (44px in the dock), active = filled accent
  const iconBtn =
    'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-500';
  const iconPill = `${iconBtn} border`;
  const dockIconBtn =
    'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-sky-500';

  const isRunning = telemetry.phase !== 'idle';
  const hazardsFlashing =
    state.hazardsOn ||
    ((telemetry.phase === 'impact' || telemetry.phase === 'settled') &&
      (telemetry.frontalCrushCm > 10 ||
        telemetry.sideCrushCm > 8 ||
        telemetry.maxRollDeg > 18 ||
        telemetry.peakG > 8));

  if (guiHidden) {
    return (
      <div className="pointer-events-none fixed inset-0 z-10 flex items-start justify-end p-4 sm:p-6">
        <div
          className={`pointer-events-auto flex items-center gap-1.5 rounded-xl border px-2 py-1.5 shadow-sm opacity-45 transition-opacity duration-200 hover:opacity-100 focus-within:opacity-100 ${dockBg}`}
          role="group"
          aria-label="GUI visibility and fullscreen controls"
        >
          <button
            type="button"
            onClick={onToggleGuiHidden}
            aria-label="Show GUI"
            title="Show GUI (U)"
            data-testid="gui-show-btn"
            className={`${iconPill} ${pillBtnIdle}`}
          >
            <Eye className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-pressed={isFullscreen}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            data-testid="fullscreen-btn"
            className={`${iconPill} ${
              isFullscreen ? pillBtnActive : pillBtnIdle
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 sm:p-6">
      {replayActive && (
        <div className="pointer-events-none absolute left-1/2 top-5 z-20 -translate-x-1/2">
          <span
            className="inline-flex items-center gap-2 rounded-full bg-[#7c3aed]/95 px-3 py-2 text-white shadow-lg"
            title="Replay (P)"
            aria-label="Replay"
            role="status"
          >
            <History className="h-4 w-4" aria-hidden="true" />
            <span className="h-2 w-2 animate-pulse rounded-full bg-white" aria-hidden="true" />
          </span>
        </div>
      )}
      {activeMap === 'lago' && (
        <LagoMinimap
          worldX={telemetry.worldX}
          worldZ={telemetry.worldZ}
          worldYaw={telemetry.worldYaw}
        />
      )}
      {/* Top Row: Clean Top-Right Vehicle Selector, Multi-Car Spawner & Control Switcher */}
      <header className="pointer-events-none flex flex-col items-end gap-2">
        <div className="pointer-events-none flex flex-wrap items-start justify-end gap-2">
          {/* Map Switcher (Grid | Lago | Highway | Downhill | Forest | Forest Mist) */}
          <div
            className={`pointer-events-auto flex items-center gap-1 rounded-xl border px-2 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
            role="group"
            aria-label="Map switcher"
          >
            <button
              type="button"
              data-testid="map-grid-btn"
              aria-label="Grid Map"
              aria-pressed={activeMap === 'grid'}
              onClick={() => onSwitchMap('grid')}
              title="Switch to Grid Map Proving Ground"
              className={`${iconBtn} ${
                activeMap === 'grid' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Grid className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-lago-btn"
              aria-label="Lago di Sera"
              aria-pressed={activeMap === 'lago'}
              onClick={() => onSwitchMap('lago')}
              title="Switch to Lago di Sera Alpine Forest & Lakefront Circuit"
              className={`${iconBtn} ${
                activeMap === 'lago' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Trees className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-highway-btn"
              aria-label="Highway"
              aria-pressed={activeMap === 'highway'}
              onClick={() => onSwitchMap('highway')}
              title="Switch to Endless Highway with Smart Traffic"
              className={`${iconBtn} ${
                activeMap === 'highway' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Route className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-downhill-btn"
              aria-label="Downhill"
              aria-pressed={activeMap === 'downhill'}
              onClick={() => onSwitchMap('downhill')}
              title="Switch to Downhill Cliff Map"
              className={`${iconBtn} ${
                activeMap === 'downhill' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Mountain className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-forest-btn"
              aria-label="Forest Highway"
              aria-pressed={activeMap === 'forest'}
              onClick={() => onSwitchMap('forest')}
              title="Switch to Forest Highway (golden hour forest loop)"
              className={`${iconBtn} ${
                activeMap === 'forest' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <TreePine className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-forest-mist-btn"
              aria-label="Forest Mist"
              aria-pressed={activeMap === 'forest-mist'}
              onClick={() => onSwitchMap('forest-mist')}
              title="Switch to Forest Mist (after rain, reverse direction)"
              className={`${iconBtn} ${
                activeMap === 'forest-mist' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <CloudFog className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {(activeMap === 'lago' || activeMap === 'highway') && (
            <div
              className={`pointer-events-auto flex items-center gap-1 rounded-xl border px-2 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
              role="group"
              aria-label="Traffic AI controls"
            >
              <button
                type="button"
                data-testid="traffic-toggle-btn"
              aria-label="Traffic"
                aria-pressed={trafficEnabled}
                onClick={onToggleTraffic}
                title="Toggle Smart AI Traffic"
                className={`${iconBtn} ${
                  trafficEnabled ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
                }`}
              >
                <TrafficCone className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
          )}

          {/* Time & Weather Quick Bar (Day | Night | Rain | Snow) */}
          <div
            className={`pointer-events-auto flex items-center gap-1 rounded-xl border px-2 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
            role="group"
            aria-label="Time of day and weather"
          >
            <button
              type="button"
              data-testid="weather-day-btn"
              aria-label="Day"
              aria-pressed={state.studio === 'daylight'}
              onClick={() => onChangeStudio('daylight')}
              title="Daylight"
              className={`${iconBtn} ${
                state.studio === 'daylight' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Sun className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="weather-night-btn"
              aria-label="Night"
              aria-pressed={state.studio === 'midnight'}
              onClick={() => {
                onChangeStudio('midnight');
                if (state.lightMode === 'off' || state.lightMode === 'drl') {
                  onChangeLightMode('full');
                }
              }}
              title="Night with City Lights & Headlights"
              className={`${iconBtn} ${
                state.studio === 'midnight' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Moon className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="weather-rain-btn"
              aria-label="Rain"
              aria-pressed={weather === 'rain'}
              onClick={() => onChangeWeather(weather === 'rain' ? 'clear' : 'rain')}
              title="Toggle HD Rain & Flowing Car Raindrops"
              className={`${iconBtn} ${
                weather === 'rain' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <CloudRain className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="weather-snow-btn"
              aria-label="Snow"
              aria-pressed={weather === 'snow'}
              onClick={() => onChangeWeather(weather === 'snow' ? 'clear' : 'snow')}
              title="Toggle Snow: falling snow, snow-covered car & wheels, slippery grip"
              className={`${iconBtn} ${
                weather === 'snow' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Snowflake className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <div
            className={`pointer-events-auto relative flex items-center gap-2 rounded-xl border px-2.5 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
            role="group"
            aria-label="Vehicle selector and spawner"
          >
            <span className={`inline-flex pl-0.5 ${mutedText}`} title="Vehicle" aria-hidden="true">
              <Car className="h-5 w-5" />
            </span>
            <div className={`inline-flex items-center gap-1 rounded-lg p-0.5 ${subtleBg}`}>
              {CAR_MODELS.map((model) => {
                const active = state.carModel === model.id;
                return (
                  <button
                    key={model.id}
                    type="button"
                    onClick={() => onChangeCarModel(model.id)}
                    aria-pressed={active}
                    aria-label={model.name}
                    title={`${model.name} — ${model.subtitle}`}
                    data-testid={`car-model-${model.id}`}
                    className={`inline-flex h-10 min-w-10 items-center justify-center rounded-md px-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active ? activeTabBtn : inactiveTabBtn
                    }`}
                  >
                    {CAR_SHORT[model.id] ?? model.shortLabel}
                  </button>
                );
              })}
            </div>

            {/* Spawn Additional Vehicle Button + Compact Popover */}
            <div className="relative">
              <button
                type="button"
                disabled={vehicles.length >= 4 || modelLoading}
                onClick={() => setSpawnMenuOpen((v) => !v)}
                aria-expanded={spawnMenuOpen}
                data-testid="spawn-vehicle-toggle"
                title={vehicles.length >= 4 ? 'Maximum 4 vehicles spawned' : 'Spawn another vehicle into the world'}
                aria-label="Spawn vehicle"
                className={`${iconPill} disabled:opacity-45 disabled:cursor-not-allowed ${
                  spawnMenuOpen ? pillBtnActive : pillBtnIdle
                }`}
              >
                <Plus className="h-5 w-5" aria-hidden="true" />
              </button>

              {spawnMenuOpen && (
                <div
                  data-testid="spawn-vehicle-menu"
                  className={`absolute right-0 top-full mt-2 z-30 flex min-w-[188px] flex-col gap-1 rounded-xl border p-2 shadow-xl ${dockBg}`}
                >
                  <div className={`flex items-center justify-between px-1.5 pb-1 text-[11px] font-medium ${mutedText}`} title="Spawn vehicle">
                    <Car className="h-4 w-4" aria-hidden="true" />
                    <span className="font-mono">{vehicles.length}/4</span>
                  </div>
                  {CAR_MODELS.map((model) => (
                    <button
                      key={model.id}
                      type="button"
                      data-testid={`spawn-model-${model.id}`}
                      onClick={() => {
                        setSpawnMenuOpen(false);
                        onSpawnVehicle(model.id);
                      }}
                      className={`flex h-10 items-center justify-between rounded-lg border px-2.5 text-left text-xs font-medium transition-colors cursor-pointer ${pillBtnIdle}`}
                    >
                      <span>+ {model.shortLabel}</span>
                      <span className={`text-[10px] ${mutedText}`}>
                        {model.engineLabel}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onToggleAudioMuted}
              aria-pressed={audioMuted}
              title={audioMuted ? 'Unmute sound (M)' : 'Mute sound (M)'}
              aria-label={audioMuted ? 'Unmute sound' : 'Mute sound'}
              data-testid="audio-mute-btn"
              className={`${iconPill} ${
                audioMuted
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-500'
                  : pillBtnIdle
              }`}
            >
              {audioMuted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
            </button>

            {/* Graphics & Resolution Settings Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setSpawnMenuOpen(false);
                  setSettingsMenuOpen((v) => !v);
                }}
                aria-expanded={settingsMenuOpen}
                title="Paramètres graphiques & résolution"
                aria-label="Settings"
                data-testid="settings-toggle-btn"
                className={`${iconPill} ${
                  settingsMenuOpen ? pillBtnActive : pillBtnIdle
                }`}
              >
                <Settings className="h-5 w-5" aria-hidden="true" />
              </button>

              {settingsMenuOpen && (
                <div
                  data-testid="settings-menu"
                  className={`absolute right-0 top-full mt-2 z-30 flex w-[268px] flex-col gap-3 rounded-xl border p-3 shadow-xl ${dockBg}`}
                >
                  <div className="flex items-center justify-between border-b border-current/10 pb-2">
                    <Settings className="h-4 w-4" aria-hidden="true" />
                    <button
                      type="button"
                      onClick={() => setSettingsMenuOpen(false)}
                      aria-label="Close settings"
                      className={`inline-flex h-8 w-8 items-center justify-center rounded-md cursor-pointer ${inactiveTabBtn}`}
                    >
                      <X className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Graphics Quality: Auto / Low / Medium / High / Ultra */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <Sparkles className={`h-4 w-4 ${mutedText}`} aria-hidden="true" />
                      <span className="font-mono text-[11px] font-semibold uppercase">
                        {graphicsQuality}
                      </span>
                    </div>
                    <div className={`grid grid-cols-5 gap-1 rounded-lg p-0.5 ${subtleBg}`}>
                      {GRAPHICS_QUALITY_PRESETS.map((preset) => {
                        const active = graphicsQuality === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`graphics-${preset.id}`}
                            aria-pressed={active}
                            aria-label={`Graphics ${preset.label}`}
                            title={preset.label}
                            onClick={() => onChangeGraphicsQuality(preset.id)}
                            className={`inline-flex h-10 items-center justify-center rounded-md px-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                              active ? activeTabBtn : inactiveTabBtn
                            }`}
                          >
                            {preset.id === 'medium' ? 'Med' : preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Resolution Scale: Auto / 50% / 75% / 100% / 125% / 150% / 200% */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <Monitor className={`h-4 w-4 ${mutedText}`} aria-hidden="true" />
                      <span className="font-mono text-[11px] font-semibold uppercase">
                        {RESOLUTION_SCALE_PRESETS.find((r) => r.id === resolutionScale)?.label ??
                          resolutionScale}
                      </span>
                    </div>
                    <div className={`grid grid-cols-4 gap-1 rounded-lg p-0.5 ${subtleBg}`}>
                      {RESOLUTION_SCALE_PRESETS.map((preset) => {
                        const active = resolutionScale === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            data-testid={`resolution-${preset.id}`}
                            aria-pressed={active}
                            aria-label={`Resolution ${preset.label}`}
                            title={preset.label}
                            onClick={() => onChangeResolutionScale(preset.id)}
                            className={`inline-flex h-10 items-center justify-center rounded-md px-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                              active ? activeTabBtn : inactiveTabBtn
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={onToggleGuiHidden}
              aria-pressed={guiHidden}
              title="Hide GUI (U)"
              aria-label="Hide GUI"
              data-testid="gui-hide-btn"
              className={`${iconPill} ${pillBtnIdle}`}
            >
              <EyeOff className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-pressed={isFullscreen}
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              data-testid="fullscreen-btn"
              className={`${iconPill} ${
                isFullscreen ? pillBtnActive : pillBtnIdle
              }`}
            >
              {isFullscreen ? (
                <Minimize2 className="h-5 w-5" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-5 w-5" aria-hidden="true" />
              )}
            </button>
            {modelLoading && (
              <span className={`pr-1 ${mutedText}`} title="Loading 3D…" role="status" aria-label="Loading 3D">
                <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
              </span>
            )}
          </div>
        </div>

        {/* Multi-Vehicle Control Switcher Row (shown when 2+ cars are spawned in the world!) */}
        {vehicles.length > 1 && (
          <div
            data-testid="vehicle-switcher"
            className={`pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border px-2.5 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
            role="group"
            aria-label="Switch controlled vehicle"
          >
            <span className={`pr-0.5 ${mutedText}`} title="Control (Tab)" aria-hidden="true"><Gamepad2 className="h-5 w-5" /></span>
            {vehicles.map((v) => (
              <div
                key={v.id}
                className={`inline-flex items-center rounded-lg border text-xs font-medium transition-colors ${
                  v.isActive ? pillBtnActive : pillBtnIdle
                }`}
              >
                <button
                  type="button"
                  data-testid={`select-vehicle-${v.id}`}
                  aria-pressed={v.isActive}
                  onClick={() => onSelectVehicle(v.id)}
                  className="inline-flex h-10 items-center gap-1.5 px-2.5 whitespace-nowrap cursor-pointer"
                >
                  <span
                    className="h-2.5 w-2.5 rounded-full border border-black/25 shrink-0"
                    style={{ backgroundColor: v.paintHex }}
                    aria-hidden="true"
                  />
                  <span>{v.label}</span>
                </button>
                <button
                  type="button"
                  data-testid={`remove-vehicle-${v.id}`}
                  aria-label={`Remove ${v.label}`}
                  onClick={() => onRemoveVehicle(v.id)}
                  className="mr-1 inline-flex h-8 w-8 items-center justify-center rounded-md opacity-65 hover:opacity-100 hover:bg-rose-500/20 hover:text-rose-500 cursor-pointer"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>
        )}
      </header>

      {/* Authentic Circular Tacho2 Speedometer + Gear + Lights/Hazards Indicators */}
      <MotorsportCluster
        telemetry={telemetry}
        lightMode={state.lightMode}
        hazardsOn={hazardsFlashing}
        dockOpen={dockOpen}
      />

      {/* White / Theme-Matched On-Screen Steering Arrows (Left) & Gas/Brake/Handbrake Pedals (Right) */}
      <DrivingControlsOverlay
        isLight={isLight}
        activeControls={activeDrivingControls}
        onTouchControlChange={onTouchControlChange}
      />

      {/* Collapsible Unified Bottom-Center Control Dock (cleanly centered between Steering Arrows & Pedals) */}
      <div className="pointer-events-none mx-auto flex w-full max-w-[min(960px,calc(100vw-400px))] max-lg:max-w-[min(960px,96vw)] flex-col items-center">
        {/* Collapse / Expand Handle */}
        <button
          type="button"
          onClick={onToggleDock}
          aria-expanded={dockOpen}
          aria-label={dockOpen ? 'Hide controls' : 'Show controls'}
          title={dockOpen ? 'Hide controls' : 'Controls'}
          className={`pointer-events-auto mb-2 inline-flex h-10 w-14 items-center justify-center rounded-lg border shadow-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 shrink-0 cursor-pointer ${dockBg}`}
        >
          {dockOpen ? (
            <ChevronDown className="h-5 w-5" aria-hidden="true" />
          ) : (
            <ChevronUp className="h-5 w-5" aria-hidden="true" />
          )}
        </button>

        {/* Main Dock Surface */}
        {dockOpen && (
          <section
            aria-label="Crash Test & Vehicle Controls"
            className={`pointer-events-auto w-full max-h-[48vh] overflow-y-auto overscroll-contain rounded-2xl border p-3.5 pr-[158px] sm:p-4 sm:pr-[158px] lg:pr-4 shadow-xl transition-colors duration-200 ${dockBg}`}
          >
            {/* Dock Header Row: Tabs + Live Compact Telemetry Summary */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 border-b border-current/10 pb-2.5">
              <div
                role="tablist"
                aria-label="Control sections"
                className={`inline-flex items-center gap-1 rounded-xl p-1 ${subtleBg}`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'crash'}
                  aria-label="Crash Test"
                  title="Crash Test"
                  onClick={() => setActiveTab('crash')}
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors shrink-0 cursor-pointer ${
                    activeTab === 'crash' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Flame className="h-5 w-5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'camera'}
                  aria-label="Cameras"
                  title="Cameras"
                  onClick={() => setActiveTab('camera')}
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors shrink-0 cursor-pointer ${
                    activeTab === 'camera' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Camera className="h-5 w-5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'exterior'}
                  aria-label="Exterior"
                  title="Exterior"
                  onClick={() => setActiveTab('exterior')}
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors shrink-0 cursor-pointer ${
                    activeTab === 'exterior' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Palette className="h-5 w-5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'actions'}
                  aria-label="Actions"
                  title="Actions"
                  onClick={() => setActiveTab('actions')}
                  className={`inline-flex h-11 w-11 items-center justify-center rounded-lg transition-colors shrink-0 cursor-pointer ${
                    activeTab === 'actions' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Sliders className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              {/* Compact telemetry: icon + value (labels in title) */}
              <div
                className={`flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-xs tabular-nums ${mutedText}`}
                data-testid="crash-telemetry"
              >
                <span className="inline-flex items-center gap-1" title="Speed">
                  <Gauge className="h-4 w-4" aria-hidden="true" />
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(telemetry.speedKmh)}
                  </strong>
                  km/h
                </span>
                <span className="inline-flex items-center gap-1" title={telemetry.sideCrushCm > telemetry.frontalCrushCm && telemetry.sideCrushCm > 4 ? 'Side crush' : 'Crush'}>
                  <CarFront className="h-4 w-4" aria-hidden="true" />
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(Math.max(telemetry.frontalCrushCm, telemetry.sideCrushCm))} cm
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1" title="Hood lift">
                  <ArrowUp className="h-4 w-4" aria-hidden="true" />
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    +{Math.round(telemetry.hoodPeakLiftCm)} cm
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1" title="Yaw">
                  <RotateCw className="h-4 w-4" aria-hidden="true" />
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.abs(telemetry.yawDeg).toFixed(0)}°
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1" title="Peak G">
                  <Zap className="h-4 w-4" aria-hidden="true" />
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {telemetry.peakG.toFixed(0)} G
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1" title="Beam stress">
                  <Activity className="h-4 w-4" aria-hidden="true" />
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(telemetry.maxBeamStressMPa)} MPa
                  </strong>
                </span>
                {telemetry.maxRollDeg >= 12 && (
                  <span className="inline-flex items-center gap-1" title="Roll">
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                    <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                      {Math.round(telemetry.maxRollDeg)}°
                      {telemetry.rollFlips >= 1 ? ` (${telemetry.rollFlips}x)` : ''}
                    </strong>
                  </span>
                )}
                {telemetry.brokenSuspensions > 0 && (
                  <span className="inline-flex items-center gap-1" title="Broken suspensions">
                    <Wrench className="h-4 w-4" aria-hidden="true" />
                    <strong className={isLight ? 'text-[#d97706]' : 'text-[#fbbf24]'}>
                      {telemetry.brokenSuspensions}/4
                    </strong>
                  </span>
                )}
                {telemetry.shatteredWindows > 0 && (
                  <span className="inline-flex items-center gap-1" title="Shattered windows">
                    <Scan className="h-4 w-4" aria-hidden="true" />
                    <strong className={isLight ? 'text-[#0284c7]' : 'text-[#38bdf8]'}>
                      {telemetry.shatteredWindows}/4
                    </strong>
                  </span>
                )}
                {telemetry.detachedParts > 0 && (
                  <span className="inline-flex items-center gap-1" title="Detached parts">
                    <Puzzle className="h-4 w-4" aria-hidden="true" />
                    <strong className={isLight ? 'text-[#dc2626]' : 'text-[#f87171]'}>
                      {telemetry.detachedParts}
                    </strong>
                  </span>
                )}
                {telemetry.fireActive && (
                  <span className={isLight ? 'text-[#dc2626]' : 'text-[#fb923c]'} title="Engine fire" role="status" aria-label="Engine fire">
                    <Flame className="h-4 w-4 animate-pulse" aria-hidden="true" />
                  </span>
                )}
              </div>
            </div>

            {/* Tab 1: Crash Test Launcher, Impact Mode, Slow-Mo, Mesh Overlay & Quick Cameras */}
            {activeTab === 'crash' && (
              <div className="flex flex-col gap-2.5">
                {/* Row 1: Speed Selection (10–300 km/h Presets + Fine Slider) + Launch & Reset CTAs */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`inline-flex mr-0.5 ${mutedText}`} title="Crash speed" aria-hidden="true">
                      <Gauge className="h-5 w-5" />
                    </span>
                    {CRASH_SPEED_PRESETS.map((preset) => {
                      const active = crashSpeedKmh === preset.kmh;
                      return (
                        <button
                          key={preset.kmh}
                          type="button"
                          onClick={() => onChangeCrashSpeed(preset.kmh)}
                          aria-pressed={active}
                          title={`${preset.label} (${preset.tag})`}
                          data-testid={`speed-${preset.kmh}`}
                          aria-label={`${preset.kmh} km/h`}
                          className={`inline-flex h-10 min-w-10 items-center justify-center rounded-lg border px-1.5 text-xs font-semibold tabular-nums transition-colors shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {preset.kmh}
                        </button>
                      );
                    })}
                    <div className="ml-1 flex items-center gap-1.5">
                      <input
                        type="range"
                        min={10}
                        max={300}
                        step={1}
                        value={crashSpeedKmh}
                        onChange={(e) => onChangeCrashSpeed(Number(e.target.value))}
                        aria-label="Custom crash speed (10 to 300 km/h)"
                        className="h-1.5 w-20 cursor-pointer accent-[#dc2626]"
                      />
                      <span className="font-mono text-[11px] font-semibold tabular-nums whitespace-nowrap">
                        {crashSpeedKmh} km/h
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={onStartFreeDrive}
                      data-testid="free-drive-btn"
                      aria-pressed={telemetry.phase === 'driving'}
                      aria-label="Free Drive"
                      title="Free Drive"
                      className={`${dockIconBtn} shadow-sm ${
                        telemetry.phase === 'driving'
                          ? 'bg-[#059669] hover:bg-[#047857] text-white border-[#059669]'
                          : 'bg-[#0284c7] hover:bg-[#0369a1] text-white border-[#0284c7]'
                      }`}
                    >
                      <Gamepad2 className="h-5 w-5" aria-hidden="true" />
                    </button>

                    {activeMap === 'grid' &&
                      (['suspension', 'crash'] as const).map((zone) => (
                        <button
                          key={zone}
                          type="button"
                          onClick={() => onTeleportToZone(zone)}
                          data-testid={`zone-${zone}-btn`}
                          title={`${ZONE_ENTRIES[zone].label} — ${ZONE_ENTRIES[zone].tag}`}
                          aria-label={ZONE_ENTRIES[zone].label}
                          className={`${dockIconBtn} shadow-sm text-white ${
                            zone === 'suspension'
                              ? 'bg-[#ca8a04] hover:bg-[#a16207] border-[#ca8a04]'
                              : 'bg-[#ea580c] hover:bg-[#c2410c] border-[#ea580c]'
                          }`}
                        >
                          {zone === 'suspension' ? (
                            <Waves className="h-5 w-5" aria-hidden="true" />
                          ) : (
                            <TrafficCone className="h-5 w-5" aria-hidden="true" />
                          )}
                        </button>
                      ))}

                    <button
                      type="button"
                      onClick={onLaunchCrash}
                      data-testid="launch-crash-btn"
                      aria-label={`Launch Crash (${crashSpeedKmh} km/h)`}
                      title={`Launch Crash (${crashSpeedKmh} km/h)`}
                      className="inline-flex h-11 items-center gap-1.5 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] px-3.5 text-sm font-bold tabular-nums text-white shadow-sm transition-colors shrink-0 cursor-pointer"
                    >
                      <Flame className="h-5 w-5" aria-hidden="true" />
                      <span>{crashSpeedKmh}</span>
                    </button>

                    <button
                      type="button"
                      onClick={onResetCrash}
                      disabled={!isRunning}
                      data-testid="reset-crash-btn"
                      aria-label="Reset"
                      title="Reset (R)"
                      className={`${dockIconBtn} disabled:opacity-45 disabled:cursor-not-allowed ${pillBtnIdle}`}
                    >
                      <RotateCcw className="h-5 w-5" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={onToggleReplay}
                      aria-pressed={replayActive}
                      data-testid="replay-btn"
                      title="Replay the last seconds (P) — press again or Esc to return live"
                      aria-label={replayActive ? 'Exit Replay' : 'Replay'}
                      className={`${dockIconBtn} ${
                        replayActive
                          ? 'bg-[#7c3aed] hover:bg-[#6d28d9] text-white border-[#7c3aed]'
                          : pillBtnIdle
                      }`}
                    >
                      <History className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {/* Row 2: Impact Scenarios & Obstacles */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex mr-0.5 ${mutedText}`} title="Obstacles" aria-hidden="true">
                      <ShieldAlert className="h-5 w-5" />
                    </span>
                    {IMPACT_TYPE_PRESETS.filter((p) => p.category === 'barrier').map((preset) => {
                      const active = impactType === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onChangeImpactType(preset.id)}
                          aria-pressed={active}
                          aria-label={preset.label}
                          title={`${preset.label} — ${preset.tag}`}
                          data-testid={`impact-${preset.id}`}
                          className={`relative inline-flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0 rounded-lg border transition-colors cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {(() => { const I = IMPACT_ICONS[preset.id] ?? BrickWall; return <I className="h-5 w-5" aria-hidden="true" />; })()}
                          {IMPACT_BADGE[preset.id] && (
                            <span className="text-[8px] font-bold leading-none tabular-nums">{IMPACT_BADGE[preset.id]}</span>
                          )}
                        </button>
                      );
                    })}
                    <span
                      className={`mx-0.5 h-4 w-px ${isLight ? 'bg-[#cbd5e1]' : 'bg-white/15'}`}
                      aria-hidden="true"
                    />
                    {IMPACT_TYPE_PRESETS.filter(
                      (p) => p.category === 'side' || p.category === 'c2c'
                    ).map((preset) => {
                      const active = impactType === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onChangeImpactType(preset.id)}
                          aria-pressed={active}
                          aria-label={preset.label}
                          title={`${preset.label} — ${preset.tag}`}
                          data-testid={`impact-${preset.id}`}
                          className={`relative inline-flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0 rounded-lg border transition-colors cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {(() => { const I = IMPACT_ICONS[preset.id] ?? BrickWall; return <I className="h-5 w-5" aria-hidden="true" />; })()}
                          {IMPACT_BADGE[preset.id] && (
                            <span className="text-[8px] font-bold leading-none tabular-nums">{IMPACT_BADGE[preset.id]}</span>
                          )}
                        </button>
                      );
                    })}
                    <span
                      className={`mx-0.5 h-4 w-px ${isLight ? 'bg-[#cbd5e1]' : 'bg-white/15'}`}
                      aria-hidden="true"
                    />
                    {IMPACT_TYPE_PRESETS.filter((p) => p.category === 'beamng').map((preset) => {
                      const active = impactType === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onChangeImpactType(preset.id)}
                          aria-pressed={active}
                          aria-label={preset.label}
                          title={`${preset.label} — ${preset.tag}`}
                          data-testid={`impact-${preset.id}`}
                          className={`relative inline-flex h-11 w-11 shrink-0 flex-col items-center justify-center gap-0 rounded-lg border transition-colors cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {(() => { const I = IMPACT_ICONS[preset.id] ?? BrickWall; return <I className="h-5 w-5" aria-hidden="true" />; })()}
                          {IMPACT_BADGE[preset.id] && (
                            <span className="text-[8px] font-bold leading-none tabular-nums">{IMPACT_BADGE[preset.id]}</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 3: Slow-Motion, Cinematic Auto Slow-Mo, Skeleton View & Quick Cameras */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className={mutedText} title="Slow-Mo (Shift+T)" aria-hidden="true"><Timer className="h-5 w-5" /></span>
                      <div className={`inline-flex items-center gap-1 rounded-lg p-0.5 ${subtleBg}`}>
                        {SLOW_MO_PRESETS.map((sm) => (
                          <button
                            key={sm.value}
                            type="button"
                            onClick={() => onChangeSlowMo(sm.value)}
                            aria-pressed={slowMo === sm.value}
                            aria-label={`Slow-Mo ${sm.label}`}
                            title={`Slow-Mo ${sm.label}`}
                            className={`inline-flex h-10 min-w-11 items-center justify-center rounded-md px-1.5 text-xs font-semibold tabular-nums transition-colors shrink-0 cursor-pointer ${
                              slowMo === sm.value ? activeTabBtn : inactiveTabBtn
                            }`}
                          >
                            {sm.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={onToggleAutoSlowMo}
                      aria-pressed={autoSlowMo}
                      data-testid="auto-slowmo-btn"
                      title="Automatically trigger cinematic slow motion (0.14x) at impact"
                      aria-label="Impact Slow-Mo"
                      className={`${iconPill} ${
                        autoSlowMo
                          ? 'bg-[#7c3aed] text-white border-[#7c3aed]'
                          : pillBtnIdle
                      }`}
                    >
                      <Sparkles className="h-5 w-5" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={onToggleJBeam}
                      aria-pressed={showJBeam}
                      data-testid="jbeam-toggle-btn"
                      aria-label="Physics Mesh"
                      title="Physics Mesh (nodes/beams)"
                      className={`${iconPill} ${
                        showJBeam
                          ? 'bg-[#0284c7] text-white border-[#0284c7]'
                          : pillBtnIdle
                      }`}
                    >
                      <Grid className="h-5 w-5" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={onToggleGrabber}
                      aria-pressed={grabberOn}
                      data-testid="grabber-toggle-btn"
                      title="Node Grabber (G): hover a node, click-drag to pull it; drag elsewhere to orbit; Esc exits"
                      aria-label="Node Grabber"
                      className={`${iconPill} ${
                        grabberOn
                          ? 'bg-[#ea580c] text-white border-[#ea580c]'
                          : pillBtnIdle
                      }`}
                    >
                      <HandGrab className="h-5 w-5" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {telemetry.airbagFront > 0.05 && (
                      <span
                        className={`inline-flex items-center gap-1 font-mono text-[10px] font-bold whitespace-nowrap ${mutedText}`}
                        title={telemetry.airbagSide > 0.05 ? 'Airbags: Front + Curtain' : 'Airbags: Front'}
                      >
                        <ShieldAlert className="h-4 w-4" aria-hidden="true" />
                        {telemetry.airbagSide > 0.05 ? 'F+C' : 'F'}
                      </span>
                    )}

                    <div className="flex items-center gap-1">
                      <span className={`mr-0.5 ${mutedText}`} title="View (C)" aria-hidden="true"><Camera className="h-5 w-5" /></span>
                      {(
                        [
                          { id: 'chase', label: 'Chase', Icon: Video },
                          { id: 'cockpit', label: 'Cockpit', Icon: CircleGauge },
                          { id: 'wall-side', label: 'Wall Side', Icon: BrickWall },
                          { id: 'wall-34', label: 'Wall 3/4', Icon: Scan },
                        ] as const
                      ).map((cam) => (
                        <button
                          key={cam.id}
                          type="button"
                          onClick={() => onSelectCamera(cam.id)}
                          aria-pressed={state.camera === cam.id}
                          aria-label={cam.label}
                          title={cam.label}
                          className={`${iconPill} ${
                            state.camera === cam.id ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          <cam.Icon className="h-5 w-5" aria-hidden="true" />
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Row 4: Throwable PBR props */}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <span className={mutedText} title="Objets à lancer (1-5)" aria-hidden="true"><Package className="h-5 w-5" /></span>
                  <div className="flex flex-wrap items-center gap-1">
                    {THROWABLE_KINDS.map((kind, idx) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => onSelectThrowKind(kind)}
                        aria-pressed={throwKind === kind}
                        aria-label={THROWABLE_SPECS[kind].label}
                        data-testid={`throw-kind-${kind}`}
                        title={`${THROWABLE_SPECS[kind].label} (touche ${idx + 1}) — ${THROWABLE_SPECS[kind].massKg} kg`}
                        className={`${dockIconBtn} ${
                          throwKind === kind ? pillBtnActive : pillBtnIdle
                        }`}
                      >
                        {(() => { const I = THROW_ICONS[kind]; return <I className="h-5 w-5" aria-hidden="true" />; })()}
                      </button>
                    ))}
                  </div>
                  <label className={`flex items-center gap-1.5 text-xs font-medium ${mutedText}`} title="Force de lancer">
                    <Wind className="h-5 w-5" aria-hidden="true" />
                    <input
                      type="range"
                      min={5}
                      max={100}
                      value={Math.round(throwPower * 100)}
                      onChange={(e) => onChangeThrowPower(Number(e.target.value) / 100)}
                      data-testid="throw-power-slider"
                      className="w-24 accent-orange-600"
                      aria-label="Force de lancer"
                    />
                    <span className="font-mono">{Math.round(throwPower * 100)}%</span>
                  </label>
                  <button
                    type="button"
                    onClick={onThrowObject}
                    data-testid="throw-object-btn"
                    title="Lancer l'objet dans la direction de la caméra (ou maintenir V pour charger, relâcher pour lancer)"
                    aria-label="Lancer"
                    className="inline-flex h-11 w-11 items-center justify-center rounded-lg bg-[#ea580c] hover:bg-[#c2410c] text-white shadow-sm transition-colors shrink-0 cursor-pointer"
                  >
                    <Send className="h-5 w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={onDropObject}
                    data-testid="drop-object-btn"
                    title="Poser l'objet devant la voiture"
                    aria-label="Poser"
                    className={`${dockIconBtn} ${pillBtnIdle}`}
                  >
                    <ArrowDownToLine className="h-5 w-5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={onClearThrowables}
                    data-testid="clear-throwables-btn"
                    title="Effacer tous les objets (X)"
                    aria-label="Effacer"
                    className={`${dockIconBtn} ${pillBtnIdle}`}
                  >
                    <Eraser className="h-5 w-5" aria-hidden="true" />
                  </button>
                  {throwCharge !== null && (
                    <div
                      className="h-2 w-28 overflow-hidden rounded-full bg-black/25"
                      role="progressbar"
                      aria-valuenow={Math.round(throwCharge * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Charge du lancer"
                      data-testid="throw-charge-bar"
                    >
                      <div
                        className="h-full bg-[#ea580c] transition-[width] duration-75"
                        style={{ width: `${Math.round(throwCharge * 100)}%` }}
                      />
                    </div>
                  )}
                </div>

                {/* Controls help: written keys + actions, readable text
                    (Hugo 2026-12-28: icons are for the main GUI only,
                    NOT the controls panel — no icon-only help here). */}
                <div
                  className={`border-t border-current/8 pt-2 text-xs leading-relaxed ${mutedText}`}
                  data-testid="controls-help"
                >
                  <div className="mb-1 flex items-center gap-1.5 font-semibold">
                    <Keyboard className="h-4 w-4" aria-hidden="true" />
                    <span>Contrôles</span>
                  </div>
                  <ul className="grid grid-cols-1 gap-x-4 gap-y-0.5 sm:grid-cols-2 lg:grid-cols-3">
                    <li><strong>ZQSD / WASD / flèches</strong> : conduire</li>
                    <li><strong>Espace</strong> : frein à main</li>
                    <li><strong>Tab</strong> : changer de voiture</li>
                    <li><strong>C</strong> : caméra</li>
                    <li><strong>T</strong> : coffre</li>
                    <li><strong>Shift+T</strong> : ralenti</li>
                    <li><strong>L</strong> : phares</li>
                    <li><strong>F</strong> : warnings</li>
                    <li><strong>O</strong> : portes</li>
                    <li><strong>N</strong> : capot</li>
                    <li><strong>Y</strong> : essuie-glaces</li>
                    <li><strong>R</strong> : réparer / reset</li>
                    <li><strong>P</strong> : replay</li>
                    <li><strong>G</strong> : node grabber (glisser un nœud, Échap pour sortir)</li>
                    <li><strong>1 à 5</strong> : choisir un objet</li>
                    <li><strong>V (maintenir)</strong> : charger puis lancer l’objet</li>
                    <li><strong>X</strong> : effacer les objets</li>
                    <li><strong>B</strong> : maillage physique</li>
                    <li><strong>M</strong> : son on/off</li>
                    <li><strong>H</strong> : ouvrir/fermer ce panneau</li>
                    <li><strong>U</strong> : masquer/afficher le GUI</li>
                    <li><strong>Échap</strong> : sortir du replay / grabber</li>
                  </ul>
                </div>
              </div>
            )}

            {/* Tab 2: Camera Presets */}
            {activeTab === 'camera' && (
              <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
                {CAMERA_PRESETS.map((preset) => {
                  const active = state.camera === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => onSelectCamera(preset.id)}
                      aria-pressed={active}
                      aria-label={preset.label}
                      title={preset.label}
                      className={`inline-flex h-11 min-w-11 shrink-0 flex-col items-center justify-center gap-0 rounded-lg border px-1.5 transition-colors cursor-pointer ${
                        active ? pillBtnActive : pillBtnIdle
                      }`}
                    >
                      {(() => { const I = CAMERA_ICONS[preset.id] ?? Camera; return <I className="h-5 w-5" aria-hidden="true" />; })()}
                      <span className="text-[8px] font-bold leading-none">{CAMERA_SHORT[preset.id] ?? preset.label}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Tab 3: Exterior Paint, Brake Calipers & Time of Day */}
            {activeTab === 'exterior' && (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1.5">
                  <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${mutedText}`} title="Paint">
                    <Palette className="h-4 w-4" aria-hidden="true" />
                    <span className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                      {paintInfo.name}
                    </span>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {PAINT_FINISHES.map((finish) => {
                      const active = state.paint === finish.id;
                      return (
                        <button
                          key={finish.id}
                          type="button"
                          onClick={() => onChangePaint(finish.id)}
                          aria-label={`Paint ${finish.name}`}
                          aria-pressed={active}
                          title={finish.name}
                          className={`relative h-10 w-10 rounded-full border-2 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 cursor-pointer ${
                            active
                              ? isLight
                                ? 'scale-110 border-[#0f172a] ring-2 ring-[#0f172a]/25'
                                : 'scale-110 border-white ring-2 ring-white/30'
                              : isLight
                                ? 'border-[#94a3b8] hover:scale-105'
                                : 'border-white/25 hover:scale-105'
                          }`}
                          style={{ backgroundColor: finish.hex }}
                        />
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className={mutedText} title="Calipers" aria-hidden="true"><Disc3 className="h-4 w-4" /></span>
                  <div className="flex items-center gap-2">
                    {CALIPER_FINISHES.map((cal) => {
                      const active = state.caliper === cal.id;
                      return (
                        <button
                          key={cal.id}
                          type="button"
                          onClick={() => onChangeCaliper(cal.id)}
                          aria-label={`Brake calipers ${cal.name}`}
                          title={cal.name}
                          aria-pressed={active}
                          className={`${iconPill} ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          <span
                            className="h-5 w-5 rounded-full border border-black/20"
                            style={{ backgroundColor: cal.hex }}
                            aria-hidden="true"
                          />
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className={mutedText} title="Time of Day" aria-hidden="true"><Sun className="h-4 w-4" /></span>
                  <div className="flex items-center gap-1.5">
                    {STUDIO_THEMES.map((s) => {
                      const active = state.studio === s.id;
                      const shortLabel =
                        s.id === 'daylight' ? 'Day' : s.id === 'dark' ? 'Dusk' : 'Night';
                      const StudioIcon = s.id === 'daylight' ? Sun : s.id === 'dark' ? Sunset : Moon;
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => onChangeStudio(s.id)}
                          aria-pressed={active}
                          aria-label={shortLabel}
                          title={shortLabel}
                          data-testid={`studio-${s.id}`}
                          className={`${iconPill} ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          <StudioIcon className="h-5 w-5" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* Tab 4: Doors, Headlights/Taillights, Hazards, Wheel Spin & Steering */}
            {activeTab === 'actions' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={onToggleDoors}
                  aria-pressed={state.doorsOpen}
                  aria-label={state.doorsOpen ? 'Close Doors' : 'Open Doors'}
                  title={state.doorsOpen ? 'Close Doors (O)' : 'Open Doors (O)'}
                  className={`${dockIconBtn} ${
                    state.doorsOpen ? pillBtnActive : pillBtnIdle
                  }`}
                >
                  {state.doorsOpen ? <DoorOpen className="h-5 w-5" aria-hidden="true" /> : <DoorClosed className="h-5 w-5" aria-hidden="true" />}
                </button>

                <button
                  type="button"
                  onClick={onToggleHood}
                  aria-pressed={state.hoodOpen}
                  aria-label={state.hoodOpen ? 'Close Hood' : 'Open Hood'}
                  title={state.hoodOpen ? 'Close Hood' : 'Open Hood'}
                  data-testid="toggle-hood-btn"
                  className={`${dockIconBtn} ${
                    state.hoodOpen ? pillBtnActive : pillBtnIdle
                  }`}
                >
                  <PanelTopOpen className="h-5 w-5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={onToggleTrunk}
                  aria-pressed={state.trunkOpen}
                  aria-label={state.trunkOpen ? 'Close Trunk' : 'Open Trunk'}
                  title={state.trunkOpen ? 'Close Trunk (T)' : 'Open Trunk (T)'}
                  data-testid="toggle-trunk-btn"
                  className={`${dockIconBtn} ${
                    state.trunkOpen ? pillBtnActive : pillBtnIdle
                  }`}
                >
                  <PanelBottomOpen className="h-5 w-5" aria-hidden="true" />
                </button>

                <div className="flex items-center gap-1.5">
                  <span className={mutedText} title="Lights (L)" aria-hidden="true"><Lightbulb className="h-5 w-5" /></span>
                  <div className={`inline-flex items-center gap-1 rounded-lg p-1 ${subtleBg}`}>
                    {(
                      [
                        { id: 'off', label: 'Lights Off', Icon: LightbulbOff },
                        { id: 'drl', label: 'DRL', Icon: SunDim },
                        { id: 'full', label: 'Headlights', Icon: Lightbulb },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onChangeLightMode(m.id)}
                        aria-pressed={state.lightMode === m.id}
                        aria-label={m.label}
                        title={m.label}
                        data-testid={`light-mode-${m.id}`}
                        className={`${iconBtn} ${
                          state.lightMode === m.id ? activeTabBtn : inactiveTabBtn
                        }`}
                      >
                        <m.Icon className="h-5 w-5" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onToggleHazards}
                  aria-pressed={state.hazardsOn}
                  data-testid="hazards-toggle-btn"
                  aria-label="Hazards"
                  title="Hazards (F)"
                  className={`${dockIconBtn} ${
                    state.hazardsOn
                      ? 'bg-[#ea580c] text-white border-[#ea580c]'
                      : pillBtnIdle
                  }`}
                >
                  <AlertTriangle className="h-5 w-5" aria-hidden="true" />
                </button>

                <button
                  type="button"
                  onClick={onToggleWheelSpin}
                  aria-pressed={state.wheelSpin}
                  aria-label={state.wheelSpin ? 'Stop Wheels' : 'Spin Wheels'}
                  title={state.wheelSpin ? 'Stop Wheels' : 'Spin Wheels'}
                  className={`${dockIconBtn} ${
                    state.wheelSpin ? pillBtnActive : pillBtnIdle
                  }`}
                >
                  <Disc3 className="h-5 w-5" aria-hidden="true" />
                </button>

                <div className="flex min-w-[175px] flex-1 items-center gap-2.5 sm:max-w-[230px]">
                  <label
                    htmlFor="steer-slider"
                    className={`shrink-0 ${mutedText}`}
                    title="Steering"
                  >
                    <CircleDot className="h-5 w-5" aria-hidden="true" />
                    <span className="sr-only">Steering</span>
                  </label>
                  <input
                    id="steer-slider"
                    type="range"
                    min={-BMW_DIMS.maxSteerDeg}
                    max={BMW_DIMS.maxSteerDeg}
                    step={1}
                    value={state.steerDeg}
                    onChange={(e) => onChangeSteer(Number(e.target.value))}
                    className={`studio-slider w-full ${isLight ? 'studio-slider-light' : ''}`}
                  />
                  <span className="w-9 text-right font-mono text-xs tabular-nums">
                    {state.steerDeg > 0 ? `+${state.steerDeg}°` : `${state.steerDeg}°`}
                  </span>
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
});

import React, { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Car,
  ChevronDown,
  ChevronUp,
  DoorOpen,
  Eye,
  EyeOff,
  Flame,
  Gamepad2,
  Gauge,
  Grid,
  Lightbulb,
  Maximize2,
  Minimize2,
  Palette,
  Plane,
  Plus,
  RotateCcw,
  History,
  RotateCw,
  Route,
  Settings,
  CloudRain,
  Snowflake,
  Moon,
  ShieldAlert,
  Sliders,
  Sparkles,
  Sun,
  TrafficCone,
  Trees,
  Volume2,
  VolumeX,
  X,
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
import {
  REALISTIC_EFFECTS,
  REALISTIC_EFFECT_STAGES,
  type RealisticEffectId,
  type RealisticGraphicsConfig,
} from '../scene/realisticGraphics';
import {
  FINAL_GRADE_SLIDERS,
  FINAL_GRADE_TOGGLE_KEY,
  type FinalGradeConfig,
} from '../scene/finalGrade';
import { CrashTelemetry, DrivingControls } from '../scene/softBodyPhysics';
import { SpawnedVehicleInfo } from '../scene/BMWSceneController';
import { THROWABLE_KINDS, THROWABLE_SPECS, ThrowableKind } from '../scene/throwables';
import { MotorsportCluster } from './MotorsportCluster';
import { DrivingControlsOverlay } from './DrivingControlsOverlay';
import { LagoMinimap } from './LagoMinimap';

type DockTab = 'crash' | 'exterior' | 'camera' | 'actions';

interface ShowroomHUDProps {
  state: ShowroomState;
  activeMap: 'grid' | 'lago' | 'highway';
  weather: WeatherId;
  trafficEnabled: boolean;
  dockOpen: boolean;
  guiHidden: boolean;
  isFullscreen: boolean;
  graphicsQuality: GraphicsQualityId;
  resolutionScale: ResolutionScaleId;
  realisticGraphics: RealisticGraphicsConfig;
  finalGrade: FinalGradeConfig;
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
  onToggleRealisticEffect: (id: RealisticEffectId) => void;
  onApplyRealisticPreset: (mode: 'all' | 'perf') => void;
  onChangeFinalGrade: (patch: Partial<FinalGradeConfig>) => void;
  onResetFinalGrade: () => void;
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
  onSwitchMap: (map: 'grid' | 'lago' | 'highway' | 'airport') => void;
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
  realisticGraphics,
  finalGrade,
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
  onToggleRealisticEffect,
  onApplyRealisticPreset,
  onChangeFinalGrade,
  onResetFinalGrade,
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
            className={`inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors cursor-pointer ${pillBtnIdle}`}
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>GUI</span>
          </button>
          <button
            type="button"
            onClick={onToggleFullscreen}
            aria-pressed={isFullscreen}
            aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            data-testid="fullscreen-btn"
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
              isFullscreen ? pillBtnActive : pillBtnIdle
            }`}
          >
            {isFullscreen ? (
              <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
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
          <span className="inline-flex items-center gap-2 rounded-full bg-[#7c3aed]/95 px-4 py-1.5 text-xs font-bold tracking-[0.2em] text-white shadow-lg">
            <span className="h-2 w-2 animate-pulse rounded-full bg-white" aria-hidden="true" />
            REPLAY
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
          {/* Map Switcher (Grid Map | Lago di Sera | Highway | Airport) */}
          <div
            className={`pointer-events-auto flex items-center gap-1 rounded-xl border px-2 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
            role="group"
            aria-label="Map switcher"
          >
            <button
              type="button"
              data-testid="map-grid-btn"
              aria-pressed={activeMap === 'grid'}
              onClick={() => onSwitchMap('grid')}
              title="Switch to Grid Map Proving Ground"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeMap === 'grid' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Grid className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Grid Map</span>
            </button>
            <button
              type="button"
              data-testid="map-lago-btn"
              aria-pressed={activeMap === 'lago'}
              onClick={() => onSwitchMap('lago')}
              title="Switch to Lago di Sera Alpine Forest & Lakefront Circuit"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeMap === 'lago' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Trees className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Lago di Sera</span>
            </button>
            <button
              type="button"
              data-testid="map-highway-btn"
              aria-pressed={activeMap === 'highway'}
              onClick={() => onSwitchMap('highway')}
              title="Switch to Endless Highway with Smart Traffic"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeMap === 'highway' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Route className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Highway</span>
            </button>
            <button
              type="button"
              data-testid="map-airport-btn"
              aria-pressed="false"
              onClick={() => onSwitchMap('airport')}
              title="Switch to Airport Map & Airbus A320 Flight Simulator"
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${inactiveTabBtn}`}
            >
              <Plane className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Airport</span>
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
                aria-pressed={trafficEnabled}
                onClick={onToggleTraffic}
                title="Toggle Smart AI Traffic"
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  trafficEnabled ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
                }`}
              >
                <TrafficCone className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Traffic</span>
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
              aria-pressed={state.studio === 'daylight'}
              onClick={() => onChangeStudio('daylight')}
              title="Daylight"
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                state.studio === 'daylight' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Sun className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Day</span>
            </button>
            <button
              type="button"
              data-testid="weather-night-btn"
              aria-pressed={state.studio === 'midnight'}
              onClick={() => {
                onChangeStudio('midnight');
                if (state.lightMode === 'off' || state.lightMode === 'drl') {
                  onChangeLightMode('full');
                }
              }}
              title="Night with City Lights & Headlights"
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                state.studio === 'midnight' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Moon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Night</span>
            </button>
            <button
              type="button"
              data-testid="weather-rain-btn"
              aria-pressed={weather === 'rain'}
              onClick={() => onChangeWeather(weather === 'rain' ? 'clear' : 'rain')}
              title="Toggle HD Rain & Flowing Car Raindrops"
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                weather === 'rain' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <CloudRain className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Rain</span>
            </button>
            <button
              type="button"
              data-testid="weather-snow-btn"
              aria-pressed={weather === 'snow'}
              onClick={() => onChangeWeather(weather === 'snow' ? 'clear' : 'snow')}
              title="Toggle Snow: falling snow, snow-covered car & wheels, slippery grip"
              className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                weather === 'snow' ? `font-semibold ${activeTabBtn}` : `font-medium ${inactiveTabBtn}`
              }`}
            >
              <Snowflake className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Snow</span>
            </button>
          </div>

          <div
            className={`pointer-events-auto relative flex items-center gap-2 rounded-xl border px-2.5 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
            role="group"
            aria-label="Vehicle selector and spawner"
          >
            <span
              className={`inline-flex items-center gap-1.5 pl-1 text-xs font-medium whitespace-nowrap ${mutedText}`}
            >
              <Car className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Vehicle</span>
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
                    title={model.subtitle}
                    data-testid={`car-model-${model.id}`}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active ? activeTabBtn : inactiveTabBtn
                    }`}
                  >
                    {model.shortLabel}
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
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${
                  spawnMenuOpen ? pillBtnActive : pillBtnIdle
                }`}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Spawn</span>
              </button>

              {spawnMenuOpen && (
                <div
                  data-testid="spawn-vehicle-menu"
                  className={`absolute right-0 top-full mt-2 z-30 flex min-w-[188px] flex-col gap-1 rounded-xl border p-2 shadow-xl ${dockBg}`}
                >
                  <div className={`flex items-center justify-between px-1.5 pb-1 text-[11px] font-medium ${mutedText}`}>
                    <span>Spawn New Vehicle</span>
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
                      className={`flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors cursor-pointer ${pillBtnIdle}`}
                    >
                      <span>+ {model.shortLabel}</span>
                      <span className={`text-[10px] ${mutedText}`}>
                        {model.id === 'bmw-x7-m60i' ? 'V8' : 'I6'}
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
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                audioMuted
                  ? 'border-rose-500/40 bg-rose-500/15 text-rose-500'
                  : pillBtnIdle
              }`}
            >
              {audioMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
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
                className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                  settingsMenuOpen ? pillBtnActive : pillBtnIdle
                }`}
              >
                <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              </button>

              {settingsMenuOpen && (
                <div
                  data-testid="settings-menu"
                  className={`absolute right-0 top-full mt-2 z-30 flex w-[304px] max-h-[76vh] overflow-y-auto flex-col gap-3 rounded-xl border p-3 shadow-xl ${dockBg}`}
                >
                  <div className="flex items-center justify-between border-b border-current/10 pb-2">
                    <span className="text-xs font-semibold tracking-tight">Settings</span>
                    <button
                      type="button"
                      onClick={() => setSettingsMenuOpen(false)}
                      aria-label="Close settings"
                      className={`inline-flex h-5 w-5 items-center justify-center rounded-md cursor-pointer ${inactiveTabBtn}`}
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>

                  {/* Graphics Quality: Auto / Low / Medium / High / Ultra */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] font-medium ${mutedText}`}>Graphics</span>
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
                            onClick={() => onChangeGraphicsQuality(preset.id)}
                            className={`rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                              active ? activeTabBtn : inactiveTabBtn
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Resolution Scale: Auto / 50% / 75% / 100% / 125% / 150% / 200% */}
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between">
                      <span className={`text-[11px] font-medium ${mutedText}`}>Resolution</span>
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
                            onClick={() => onChangeResolutionScale(preset.id)}
                            className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                              active ? activeTabBtn : inactiveTabBtn
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 12 Photorealistic Effects Toggles */}
                  <div className="flex flex-col gap-2 border-t border-current/10 pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[11px] font-semibold ${mutedText}`}>
                        Graphismes Réalistes ({REALISTIC_EFFECTS.filter((fx) => realisticGraphics[fx.id]).length}/12)
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          data-testid="fx-preset-all"
                          onClick={() => onApplyRealisticPreset('all')}
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${inactiveTabBtn}`}
                        >
                          Tout (Ultra)
                        </button>
                        <button
                          type="button"
                          data-testid="fx-preset-perf"
                          onClick={() => onApplyRealisticPreset('perf')}
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${inactiveTabBtn}`}
                        >
                          Perf
                        </button>
                      </div>
                    </div>

                    {REALISTIC_EFFECT_STAGES.map((stage) => {
                      const items = REALISTIC_EFFECTS.filter((fx) => fx.stage === stage.id);
                      return (
                        <div key={stage.id} className="flex flex-col gap-1">
                          <span className={`text-[10px] font-semibold uppercase tracking-wide opacity-75 ${mutedText}`}>
                            {stage.label}
                          </span>
                          <div className={`flex flex-col gap-0.5 rounded-lg p-1 ${subtleBg}`}>
                            {items.map((fx) => {
                              const on = realisticGraphics[fx.id];
                              const costLabel =
                                fx.cost === 'high' ? 'High' : fx.cost === 'medium' ? 'Med' : 'Low';
                              const costClass =
                                fx.cost === 'high'
                                  ? 'text-amber-500/90'
                                  : fx.cost === 'medium'
                                    ? 'text-sky-500/90'
                                    : 'text-emerald-500/90';
                              return (
                                <button
                                  key={fx.id}
                                  type="button"
                                  role="switch"
                                  aria-checked={on}
                                  data-testid={`fx-toggle-${fx.id}`}
                                  onClick={() => onToggleRealisticEffect(fx.id)}
                                  className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-left transition-colors hover:bg-current/5 cursor-pointer"
                                >
                                  <span className="truncate text-[11px] font-medium">
                                    {fx.label}
                                  </span>
                                  <span className="flex shrink-0 items-center gap-1.5">
                                    <span className={`font-mono text-[9px] uppercase ${costClass}`}>
                                      {costLabel}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className={`inline-flex h-3.5 w-6 items-center rounded-full p-0.5 transition-colors ${
                                        on ? 'bg-emerald-500' : 'bg-current/20'
                                      }`}
                                    >
                                      <span
                                        className={`h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                                          on ? 'translate-x-2.5' : 'translate-x-0'
                                        }`}
                                      />
                                    </span>
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Final Grade (single pass after bloom + ACES/AgX tone mapping) */}
                  <div className="flex flex-col gap-2 border-t border-current/10 pt-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className={`flex items-center gap-1.5 text-[11px] font-semibold ${mutedText}`}>
                        Final Grade
                        <kbd className={`rounded px-1 py-0.5 font-mono text-[9px] font-semibold uppercase ${subtleBg}`}>
                          {FINAL_GRADE_TOGGLE_KEY}
                        </kbd>
                      </span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="final-grade-reset"
                          onClick={onResetFinalGrade}
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${inactiveTabBtn}`}
                        >
                          Reset
                        </button>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={finalGrade.enabled}
                          aria-label="Toggle Final Grade"
                          data-testid="final-grade-toggle"
                          onClick={() => onChangeFinalGrade({ enabled: !finalGrade.enabled })}
                          className="inline-flex items-center cursor-pointer"
                        >
                          <span
                            aria-hidden="true"
                            className={`inline-flex h-3.5 w-6 items-center rounded-full p-0.5 transition-colors ${
                              finalGrade.enabled ? 'bg-emerald-500' : 'bg-current/20'
                            }`}
                          >
                            <span
                              className={`h-2.5 w-2.5 rounded-full bg-white shadow transition-transform ${
                                finalGrade.enabled ? 'translate-x-2.5' : 'translate-x-0'
                              }`}
                            />
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className={`grid grid-cols-2 gap-1 rounded-lg p-0.5 ${subtleBg}`}>
                      {(['aces', 'agx'] as const).map((tm) => {
                        const active = finalGrade.toneMapping === tm;
                        return (
                          <button
                            key={tm}
                            type="button"
                            data-testid={`final-grade-tm-${tm}`}
                            aria-pressed={active}
                            onClick={() => onChangeFinalGrade({ toneMapping: tm })}
                            className={`rounded-md px-2 py-1 text-[11px] font-medium uppercase transition-colors cursor-pointer ${
                              active ? activeTabBtn : inactiveTabBtn
                            }`}
                          >
                            {tm === 'aces' ? 'ACES' : 'AgX'}
                          </button>
                        );
                      })}
                    </div>

                    <div className={`flex flex-col gap-1.5 rounded-lg p-2 transition-opacity ${subtleBg} ${finalGrade.enabled ? 'opacity-100' : 'opacity-50'}`}>
                      {FINAL_GRADE_SLIDERS.map((s) => {
                        const value = finalGrade[s.key];
                        return (
                          <label key={s.key} className="flex flex-col gap-0.5">
                            <span className="flex items-center justify-between text-[10px] font-medium">
                              <span className={mutedText}>{s.label}</span>
                              <span className="font-mono tabular-nums">
                                {s.format(value)}
                              </span>
                            </span>
                            <input
                              type="range"
                              min={s.min}
                              max={s.max}
                              step={s.step}
                              value={value}
                              data-testid={`final-grade-slider-${s.key}`}
                              onChange={(e) =>
                                onChangeFinalGrade({ [s.key]: Number(e.target.value) })
                              }
                              className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-current/20 accent-emerald-500"
                            />
                          </label>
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
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${pillBtnIdle}`}
            >
              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onToggleFullscreen}
              aria-pressed={isFullscreen}
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              data-testid="fullscreen-btn"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border transition-colors cursor-pointer ${
                isFullscreen ? pillBtnActive : pillBtnIdle
              }`}
            >
              {isFullscreen ? (
                <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            {modelLoading && (
              <span className={`pr-1 text-[11px] font-mono whitespace-nowrap ${mutedText}`}>
                Loading 3D…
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
            <span className={`text-[11px] font-medium pr-0.5 ${mutedText}`}>Control (Tab)</span>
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
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 whitespace-nowrap cursor-pointer"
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
                  className="mr-1 inline-flex h-5 w-5 items-center justify-center rounded-md opacity-65 hover:opacity-100 hover:bg-rose-500/20 hover:text-rose-500 cursor-pointer"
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
          className={`pointer-events-auto mb-2 inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-medium shadow-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 whitespace-nowrap shrink-0 cursor-pointer ${dockBg}`}
        >
          {dockOpen ? (
            <>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Hide</span>
            </>
          ) : (
            <>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Controls</span>
            </>
          )}
        </button>

        {/* Main Dock Surface */}
        {dockOpen && (
          <section
            aria-label="Crash Test & Vehicle Controls"
            className={`pointer-events-auto w-full rounded-2xl border p-3.5 sm:p-4 shadow-xl transition-colors duration-200 ${dockBg}`}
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
                  onClick={() => setActiveTab('crash')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'crash' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Crash Test</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'camera'}
                  onClick={() => setActiveTab('camera')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'camera' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Cameras</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'exterior'}
                  onClick={() => setActiveTab('exterior')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'exterior' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Palette className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Exterior</span>
                </button>

                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'actions'}
                  onClick={() => setActiveTab('actions')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeTab === 'actions' ? activeTabBtn : inactiveTabBtn
                  }`}
                >
                  <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Actions</span>
                </button>
              </div>

              {/* Compact Monospace Telemetry Strip */}
              <div
                className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs tabular-nums ${mutedText}`}
                data-testid="crash-telemetry"
              >
                <span>
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(telemetry.speedKmh)}
                  </strong>{' '}
                  km/h
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {telemetry.sideCrushCm > telemetry.frontalCrushCm && telemetry.sideCrushCm > 4
                    ? 'Side '
                    : 'Crush '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(Math.max(telemetry.frontalCrushCm, telemetry.sideCrushCm))} cm
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Hood{' '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    +{Math.round(telemetry.hoodPeakLiftCm)} cm
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Yaw{' '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.abs(telemetry.yawDeg).toFixed(0)}°
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Peak{' '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {telemetry.peakG.toFixed(0)} G
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Stress{' '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(telemetry.maxBeamStressMPa)} MPa
                  </strong>
                </span>
                {telemetry.maxRollDeg >= 12 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Roll{' '}
                      <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                        {Math.round(telemetry.maxRollDeg)}°
                        {telemetry.rollFlips >= 1 ? ` (${telemetry.rollFlips}x)` : ''}
                      </strong>
                    </span>
                  </>
                )}
                {telemetry.brokenSuspensions > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Susp{' '}
                      <strong className={isLight ? 'text-[#d97706]' : 'text-[#fbbf24]'}>
                        {telemetry.brokenSuspensions}/4
                      </strong>
                    </span>
                  </>
                )}
                {telemetry.shatteredWindows > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Glass{' '}
                      <strong className={isLight ? 'text-[#0284c7]' : 'text-[#38bdf8]'}>
                        {telemetry.shatteredWindows}/4
                      </strong>
                    </span>
                  </>
                )}
                {telemetry.detachedParts > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      Parts{' '}
                      <strong className={isLight ? 'text-[#dc2626]' : 'text-[#f87171]'}>
                        {telemetry.detachedParts}
                      </strong>
                    </span>
                  </>
                )}
                {telemetry.fireActive && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className={isLight ? 'text-[#dc2626] font-semibold' : 'text-[#fb923c] font-semibold'}>
                      Engine Fire
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Tab 1: Crash Test Launcher, Impact Mode, Slow-Mo, Mesh Overlay & Quick Cameras */}
            {activeTab === 'crash' && (
              <div className="flex flex-col gap-2.5">
                {/* Row 1: Speed Selection (10–300 km/h Presets + Fine Slider) + Launch & Reset CTAs */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className={`inline-flex items-center gap-1 text-xs font-medium mr-1 ${mutedText}`}>
                      <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Speed</span>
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
                          className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        telemetry.phase === 'driving'
                          ? 'bg-[#059669] hover:bg-[#047857] text-white border-[#059669]'
                          : 'bg-[#0284c7] hover:bg-[#0369a1] text-white border-[#0284c7]'
                      }`}
                    >
                      <Gamepad2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Free Drive</span>
                    </button>

                    {activeMap === 'grid' &&
                      (['suspension', 'crash'] as const).map((zone) => (
                        <button
                          key={zone}
                          type="button"
                          onClick={() => onTeleportToZone(zone)}
                          data-testid={`zone-${zone}-btn`}
                          title={ZONE_ENTRIES[zone].tag}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer text-white ${
                            zone === 'suspension'
                              ? 'bg-[#ca8a04] hover:bg-[#a16207] border-[#ca8a04]'
                              : 'bg-[#ea580c] hover:bg-[#c2410c] border-[#ea580c]'
                          }`}
                        >
                          {zone === 'suspension' ? (
                            <Route className="h-3.5 w-3.5" aria-hidden="true" />
                          ) : (
                            <TrafficCone className="h-3.5 w-3.5" aria-hidden="true" />
                          )}
                          <span>{ZONE_ENTRIES[zone].label}</span>
                        </button>
                      ))}

                    <button
                      type="button"
                      onClick={onLaunchCrash}
                      data-testid="launch-crash-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Launch Crash ({crashSpeedKmh} km/h)</span>
                    </button>

                    <button
                      type="button"
                      onClick={onResetCrash}
                      disabled={!isRunning}
                      data-testid="reset-crash-btn"
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${pillBtnIdle}`}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Reset</span>
                    </button>

                    <button
                      type="button"
                      onClick={onToggleReplay}
                      aria-pressed={replayActive}
                      data-testid="replay-btn"
                      title="Replay the last seconds (P) — press again or Esc to return live"
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        replayActive
                          ? 'bg-[#7c3aed] hover:bg-[#6d28d9] text-white border-[#7c3aed]'
                          : pillBtnIdle
                      }`}
                    >
                      <History className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{replayActive ? 'Exit Replay' : 'Replay'}</span>
                    </button>
                  </div>
                </div>

                {/* Row 2: Impact Scenarios & Obstacles */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex items-center gap-1 text-xs font-medium mr-0.5 ${mutedText}`}>
                      <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Obstacles</span>
                    </span>
                    {IMPACT_TYPE_PRESETS.filter((p) => p.category === 'barrier').map((preset) => {
                      const active = impactType === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => onChangeImpactType(preset.id)}
                          aria-pressed={active}
                          title={preset.tag}
                          data-testid={`impact-${preset.id}`}
                          className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {preset.label}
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
                          title={preset.tag}
                          data-testid={`impact-${preset.id}`}
                          className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {preset.label}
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
                          title={preset.tag}
                          data-testid={`impact-${preset.id}`}
                          className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Row 3: Slow-Motion, Cinematic Auto Slow-Mo, Skeleton View & Quick Cameras */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className={`text-xs font-medium ${mutedText}`}>Slow-Mo</span>
                      <div className={`inline-flex items-center gap-1 rounded-lg p-0.5 ${subtleBg}`}>
                        {SLOW_MO_PRESETS.map((sm) => (
                          <button
                            key={sm.value}
                            type="button"
                            onClick={() => onChangeSlowMo(sm.value)}
                            aria-pressed={slowMo === sm.value}
                            className={`rounded-md px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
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
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        autoSlowMo
                          ? 'bg-[#7c3aed] text-white border-[#7c3aed]'
                          : pillBtnIdle
                      }`}
                    >
                      <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Impact Slow-Mo</span>
                    </button>

                    <button
                      type="button"
                      onClick={onToggleJBeam}
                      aria-pressed={showJBeam}
                      data-testid="jbeam-toggle-btn"
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        showJBeam
                          ? 'bg-[#0284c7] text-white border-[#0284c7]'
                          : pillBtnIdle
                      }`}
                    >
                      <Grid className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Physics Mesh</span>
                    </button>

                    <button
                      type="button"
                      onClick={onToggleGrabber}
                      aria-pressed={grabberOn}
                      data-testid="grabber-toggle-btn"
                      title="Node Grabber (G): hover a node, click-drag to pull it; drag elsewhere to orbit; Esc exits"
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        grabberOn
                          ? 'bg-[#ea580c] text-white border-[#ea580c]'
                          : pillBtnIdle
                      }`}
                    >
                      <span aria-hidden="true">✥</span>
                      <span>Node Grabber</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {telemetry.airbagFront > 0.05 && (
                      <span className={`font-mono text-xs whitespace-nowrap ${mutedText}`}>
                        SRS{' '}
                        <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                          {telemetry.airbagSide > 0.05 ? 'Front + Curtain' : 'Front'}
                        </strong>
                      </span>
                    )}

                    <div className="flex items-center gap-1">
                      <span className={`text-xs font-medium mr-0.5 ${mutedText}`}>View</span>
                      {(
                        [
                          { id: 'chase', label: 'Chase' },
                          { id: 'cockpit', label: 'Cockpit' },
                          { id: 'wall-side', label: 'Wall Side' },
                          { id: 'wall-34', label: 'Wall 3/4' },
                        ] as const
                      ).map((cam) => (
                        <button
                          key={cam.id}
                          type="button"
                          onClick={() => onSelectCamera(cam.id)}
                          aria-pressed={state.camera === cam.id}
                          className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            state.camera === cam.id ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {cam.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Row 4: Throwable PBR props */}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <span className={`text-xs font-medium ${mutedText}`}>Objets à lancer</span>
                  <div className="flex flex-wrap items-center gap-1">
                    {THROWABLE_KINDS.map((kind, idx) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => onSelectThrowKind(kind)}
                        aria-pressed={throwKind === kind}
                        data-testid={`throw-kind-${kind}`}
                        title={`${THROWABLE_SPECS[kind].label} (touche ${idx + 1}) — ${THROWABLE_SPECS[kind].massKg} kg`}
                        className={`rounded-lg border px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          throwKind === kind ? pillBtnActive : pillBtnIdle
                        }`}
                      >
                        {THROWABLE_SPECS[kind].label}
                      </button>
                    ))}
                  </div>
                  <label className={`flex items-center gap-1.5 text-xs font-medium ${mutedText}`}>
                    Force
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
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#ea580c] hover:bg-[#c2410c] px-3 py-1 text-xs font-semibold text-white shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Lancer
                  </button>
                  <button
                    type="button"
                    onClick={onDropObject}
                    data-testid="drop-object-btn"
                    title="Poser l'objet devant la voiture"
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${pillBtnIdle}`}
                  >
                    Poser
                  </button>
                  <button
                    type="button"
                    onClick={onClearThrowables}
                    data-testid="clear-throwables-btn"
                    title="Effacer tous les objets (X)"
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${pillBtnIdle}`}
                  >
                    Effacer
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

                {/* Compact 1-line Keyboard Controls Hint */}
                <p className={`border-t border-current/8 pt-1.5 text-[11px] leading-tight ${mutedText}`}>
                  WASD / Arrows: Drive · Space: Handbrake · Tab: Switch Car · C: Camera · T: Slow-Mo · M: Mute · L: Lights · F: Hazards · O: Doors · R: Reset · P: Replay · G: Node Grabber (drag a node, drag elsewhere to orbit, Esc exits) · 1-5: Objet · V (maintenir): Charger + lancer · X: Effacer objets
                </p>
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
                      className={`rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        active ? pillBtnActive : pillBtnIdle
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Tab 3: Exterior Paint, Brake Calipers & Time of Day */}
            {activeTab === 'exterior' && (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1.5">
                  <span className={`text-xs font-medium ${mutedText}`}>
                    Paint ·{' '}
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
                          className={`relative h-8 w-8 rounded-full border-2 transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 cursor-pointer ${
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
                  <span className={`text-xs font-medium ${mutedText}`}>Calipers</span>
                  <div className="flex items-center gap-2">
                    {CALIPER_FINISHES.map((cal) => {
                      const active = state.caliper === cal.id;
                      return (
                        <button
                          key={cal.id}
                          type="button"
                          onClick={() => onChangeCaliper(cal.id)}
                          aria-label={`Brake calipers ${cal.name}`}
                          aria-pressed={active}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          <span
                            className="h-2.5 w-2.5 rounded-full border border-black/20"
                            style={{ backgroundColor: cal.hex }}
                            aria-hidden="true"
                          />
                          <span>{cal.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className={`text-xs font-medium ${mutedText}`}>Time of Day</span>
                  <div className="flex items-center gap-1.5">
                    {STUDIO_THEMES.map((s) => {
                      const active = state.studio === s.id;
                      const shortLabel =
                        s.id === 'daylight' ? 'Day' : s.id === 'dark' ? 'Dusk' : 'Night';
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => onChangeStudio(s.id)}
                          aria-pressed={active}
                          data-testid={`studio-${s.id}`}
                          className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {shortLabel}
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
                  className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    state.doorsOpen ? pillBtnActive : pillBtnIdle
                  }`}
                >
                  <DoorOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{state.doorsOpen ? 'Close Doors' : 'Open Doors'}</span>
                </button>

                <div className="flex items-center gap-1.5">
                  <Lightbulb className={`h-3.5 w-3.5 shrink-0 ${mutedText}`} aria-hidden="true" />
                  <div className={`inline-flex items-center gap-1 rounded-lg p-1 ${subtleBg}`}>
                    {(
                      [
                        { id: 'off', label: 'Off' },
                        { id: 'drl', label: 'DRL' },
                        { id: 'full', label: 'Headlights' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onChangeLightMode(m.id)}
                        aria-pressed={state.lightMode === m.id}
                        data-testid={`light-mode-${m.id}`}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          state.lightMode === m.id ? activeTabBtn : inactiveTabBtn
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={onToggleHazards}
                  aria-pressed={state.hazardsOn}
                  data-testid="hazards-toggle-btn"
                  className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    state.hazardsOn
                      ? 'bg-[#ea580c] text-white border-[#ea580c]'
                      : pillBtnIdle
                  }`}
                >
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hazards</span>
                </button>

                <button
                  type="button"
                  onClick={onToggleWheelSpin}
                  aria-pressed={state.wheelSpin}
                  className={`inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    state.wheelSpin ? pillBtnActive : pillBtnIdle
                  }`}
                >
                  <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{state.wheelSpin ? 'Stop Wheels' : 'Spin Wheels'}</span>
                </button>

                <div className="flex min-w-[175px] flex-1 items-center gap-2.5 sm:max-w-[230px]">
                  <label
                    htmlFor="steer-slider"
                    className={`text-xs font-medium whitespace-nowrap ${mutedText}`}
                  >
                    Steering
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

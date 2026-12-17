import React, { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Car,
  ChevronDown,
  ChevronUp,
  DoorOpen,
  Flame,
  Gamepad2,
  Gauge,
  Grid,
  Lightbulb,
  Palette,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  Sliders,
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
  IMPACT_TYPE_PRESETS,
  ImpactType,
  LightMode,
  PAINT_FINISHES,
  PaintId,
  SLOW_MO_PRESETS,
  STUDIO_THEMES,
  ShowroomState,
  StudioId,
  getCarModel,
  getPaintFinish,
  getStudioTheme,
} from '../scene/carConfig';
import { CrashTelemetry } from '../scene/softBodyPhysics';

type DockTab = 'crash' | 'exterior' | 'camera' | 'actions';

interface ShowroomHUDProps {
  state: ShowroomState;
  dockOpen: boolean;
  modelLoading: boolean;
  crashSpeedKmh: number;
  impactType: ImpactType;
  slowMo: number;
  showJBeam: boolean;
  telemetry: CrashTelemetry;
  onToggleDock: () => void;
  onChangeCarModel: (carModel: CarModelId) => void;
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
  onResetCrash: () => void;
  onChangeSlowMo: (scale: number) => void;
  onToggleJBeam: () => void;
}

export const ShowroomHUD: React.FC<ShowroomHUDProps> = ({
  state,
  dockOpen,
  modelLoading,
  crashSpeedKmh,
  impactType,
  slowMo,
  showJBeam,
  telemetry,
  onToggleDock,
  onChangeCarModel,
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
  onResetCrash,
  onChangeSlowMo,
  onToggleJBeam,
}) => {
  const [activeTab, setActiveTab] = useState<DockTab>('crash');

  const theme = getStudioTheme(state.studio);
  const paintInfo = getPaintFinish(state.paint);
  const carInfo = getCarModel(state.carModel);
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
  const showTacho =
    telemetry.phase === 'driving' ||
    telemetry.phase === 'accelerating' ||
    telemetry.phase === 'cruising' ||
    (telemetry.phase === 'impact' && telemetry.speedKmh > 2);
  const rpmRatio = Math.max(0, Math.min(1, telemetry.rpm / 7500));
  const needleDeg = -125 + rpmRatio * 250;
  const gearLabel =
    telemetry.gear === -1 ? 'R' : telemetry.gear === 0 ? 'N' : String(telemetry.gear);

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-4 sm:p-6">
      {/* Top Row: Minimal Editorial Title Lockup + Compact Car Selector */}
      <header className="pointer-events-none flex flex-wrap items-start justify-between gap-3">
        <div
          className={`pointer-events-auto rounded-xl border px-4 py-2.5 shadow-sm transition-colors duration-200 ${dockBg}`}
        >
          <div className="flex items-center gap-3">
            {/* Authentic subtle M tri-color vertical mark */}
            <div className="flex h-6 shrink-0 items-stretch gap-[2px]" aria-hidden="true">
              <span className="w-[3px] -skew-x-12 bg-[#009ada]" />
              <span className="w-[3px] -skew-x-12 bg-[#003b8e]" />
              <span className="w-[3px] -skew-x-12 bg-[#e2231a]" />
            </div>
            <div>
              <h1 className="font-display text-base font-semibold tracking-tight sm:text-lg leading-tight whitespace-nowrap">
                {carInfo.name}
              </h1>
              <p className={`text-xs leading-snug whitespace-nowrap ${mutedText}`}>
                {carInfo.shortLabel} · JBeam 118 Nœuds · Piste 100 m
              </p>
            </div>
          </div>
        </div>

        {/* Compact Car Model Selector */}
        <div
          className={`pointer-events-auto flex items-center gap-2 rounded-xl border px-2.5 py-1.5 shadow-sm transition-colors duration-200 ${dockBg}`}
          role="group"
          aria-label="Sélecteur de voiture"
        >
          <span className={`inline-flex items-center gap-1.5 pl-1 text-xs font-medium whitespace-nowrap ${mutedText}`}>
            <Car className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Voiture</span>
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
          {modelLoading && (
            <span className={`pr-1 text-[11px] font-mono whitespace-nowrap ${mutedText}`}>
              Chargement 3D…
            </span>
          )}
        </div>
      </header>

      {/* Compact BeamNG SVG Tachometer + Gear + Speed + Pedal Cluster (visible ONLY while driving/running) */}
      {showTacho && (
        <aside
          data-testid="beamng-tacho"
          aria-label="Compteur moteur et vitesse"
          className="pointer-events-none fixed right-4 top-[74px] sm:right-6 z-10 flex w-[160px] flex-col items-center rounded-2xl border border-white/14 bg-[#0e121a]/92 px-3 py-2.5 text-[#f1f5f9] shadow-xl"
        >
          <div className="relative h-[108px] w-[136px]">
            <svg viewBox="0 0 140 112" className="h-full w-full overflow-visible" aria-hidden="true">
              {/* Background gauge track */}
              <path
                d="M 22 92 A 54 54 0 1 1 118 92"
                fill="none"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="7"
                strokeLinecap="round"
              />
              {/* BMW M Redline zone (6500..7500 RPM) */}
              <path
                d="M 114 42 A 54 54 0 0 1 118 92"
                fill="none"
                stroke="#ef4444"
                strokeWidth="7"
                strokeLinecap="round"
                opacity="0.88"
              />
              {/* RPM needle */}
              <g transform={`translate(70 68) rotate(${needleDeg})`}>
                <line
                  x1="0"
                  y1="6"
                  x2="0"
                  y2="-45"
                  stroke={telemetry.rpm > 6500 ? '#f87171' : '#38bdf8'}
                  strokeWidth="2.8"
                  strokeLinecap="round"
                />
                <circle cx="0" cy="0" r="4.5" fill="#e2e8f0" />
              </g>
            </svg>

            {/* Center Gear & Digital km/h */}
            <div className="absolute inset-x-0 bottom-0 flex flex-col items-center leading-none">
              <span
                data-testid="tacho-gear"
                className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                  telemetry.gear === -1
                    ? 'border-amber-400/50 bg-amber-500/20 text-amber-300'
                    : 'border-sky-400/40 bg-sky-500/15 text-sky-300'
                }`}
              >
                {gearLabel}
              </span>
              <span
                data-testid="tacho-speed"
                className="mt-1 font-mono text-2xl font-bold tracking-tight tabular-nums text-white"
              >
                {Math.round(telemetry.speedKmh)}
              </span>
              <span className="font-mono text-[10px] uppercase tracking-wider text-slate-400">
                km/h · {Math.round(telemetry.rpm)} tr
              </span>
            </div>
          </div>

          {/* Slim Throttle (green) & Brake (red) pedal bars */}
          <div className="mt-2 grid w-full grid-cols-2 gap-1.5">
            <div className="flex flex-col gap-0.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-emerald-400 transition-[width] duration-75"
                  style={{ width: `${Math.round(telemetry.throttle * 100)}%` }}
                />
              </div>
              <span className="font-mono text-[9px] uppercase text-slate-400">Gaz</span>
            </div>
            <div className="flex flex-col gap-0.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-rose-500 transition-[width] duration-75"
                  style={{ width: `${Math.round((telemetry.isBraking ? Math.max(0.7, telemetry.brake) : telemetry.brake) * 100)}%` }}
                />
              </div>
              <span className="font-mono text-[9px] uppercase text-slate-400 text-right">Frein</span>
            </div>
          </div>
        </aside>
      )}

      {/* Collapsible Unified Bottom-Center Control Dock */}
      <div className="pointer-events-none mx-auto flex w-full max-w-[min(1040px,96vw)] flex-col items-center">
        {/* Collapse / Expand Handle */}
        <button
          type="button"
          onClick={onToggleDock}
          aria-expanded={dockOpen}
          aria-label={dockOpen ? 'Masquer les contrôles' : 'Afficher les contrôles'}
          className={`pointer-events-auto mb-2 inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-1.5 text-xs font-medium shadow-sm transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500 whitespace-nowrap shrink-0 cursor-pointer ${dockBg}`}
        >
          {dockOpen ? (
            <>
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Masquer</span>
            </>
          ) : (
            <>
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Contrôles Crash</span>
            </>
          )}
        </button>

        {/* Main Dock Surface */}
        {dockOpen && (
          <section
            aria-label="BMW M4 Crash Test & Showroom Controls"
            className={`pointer-events-auto w-full rounded-2xl border p-3.5 sm:p-4 shadow-xl transition-colors duration-200 ${dockBg}`}
          >
            {/* Dock Header Row: Tabs + Live Compact Telemetry Summary */}
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5 border-b border-current/10 pb-2.5">
              <div
                role="tablist"
                aria-label="Sections de contrôle"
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
                  <span>Caméras</span>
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
                  <span>Extérieur</span>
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
                    ? 'Latéral '
                    : 'Crush '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.round(Math.max(telemetry.frontalCrushCm, telemetry.sideCrushCm))} cm
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Capot V{' '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    +{Math.round(telemetry.hoodPeakLiftCm)} cm
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Lacet{' '}
                  <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                    {Math.abs(telemetry.yawDeg).toFixed(0)}°
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Pic{' '}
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
                      Roulis{' '}
                      <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                        {Math.round(telemetry.maxRollDeg)}°
                        {telemetry.rollFlips >= 1 ? ` (${telemetry.rollFlips}t)` : ''}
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
                      Vitres{' '}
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
                      Pièces{' '}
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
                      Feu moteur
                    </span>
                  </>
                )}
              </div>
            </div>

            {/* Tab 1: Euro NCAP / IIHS Crash Test Launcher, Impact Mode, Slow-Mo, Nodes & Beams & Cameras */}
            {activeTab === 'crash' && (
              <div className="flex flex-col gap-2.5">
                {/* Row 1: Speed Selection + Primary Launch & Reset CTAs */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`inline-flex items-center gap-1 text-xs font-medium mr-1 ${mutedText}`}>
                      <Gauge className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Vitesse</span>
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
                          className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                            active ? pillBtnActive : pillBtnIdle
                          }`}
                        >
                          {preset.label}
                        </button>
                      );
                    })}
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
                      <span>Conduite libre</span>
                    </button>

                    <button
                      type="button"
                      onClick={onLaunchCrash}
                      data-testid="launch-crash-btn"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#dc2626] hover:bg-[#b91c1c] px-4 py-1.5 text-xs font-semibold text-white shadow-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Flame className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Lancer le crash ({crashSpeedKmh} km/h)</span>
                    </button>

                    <button
                      type="button"
                      onClick={onResetCrash}
                      disabled={!isRunning}
                      data-testid="reset-crash-btn"
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed ${pillBtnIdle}`}
                    >
                      <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Réinitialiser</span>
                    </button>
                  </div>
                </div>

                {/* Row 2: Impact Type (Euro NCAP / IIHS Barriers + BeamNG Obstacles) */}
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

                {/* Row 3: Slow-Motion, Nodes & Beams & Quick Impact Camera Angles */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className={`text-xs font-medium ${mutedText}`}>Ralenti</span>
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
                      <span>Nodes &amp; Beams</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {telemetry.airbagFront > 0.05 && (
                      <span className={`font-mono text-xs whitespace-nowrap ${mutedText}`}>
                        SRS{' '}
                        <strong className={isLight ? 'text-[#0f172a]' : 'text-white'}>
                          {telemetry.airbagSide > 0.05 ? 'Front + Rideau' : 'Frontaux'}
                        </strong>
                      </span>
                    )}

                    <div className="flex items-center gap-1">
                      <span className={`text-xs font-medium mr-0.5 ${mutedText}`}>Vue</span>
                      {(
                        [
                          { id: 'chase', label: 'Chase' },
                          { id: 'cockpit', label: 'Cockpit' },
                          { id: 'wall-side', label: 'Mur Profil' },
                          { id: 'wall-34', label: 'Mur 3/4' },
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

                {/* Compact 1-line BeamNG Keyboard Controls Hint */}
                <p className={`border-t border-current/8 pt-1.5 text-[11px] leading-tight ${mutedText}`}>
                  ZQSD / WASD / Flèches : Conduire · Espace : Frein à main · C : Caméra · T : Ralenti · L : Phares · F : Warning · O : Portes · B : JBeam · R : Reset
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

            {/* Tab 3: Exterior Paint, Brake Calipers & Grid Map Environment */}
            {activeTab === 'exterior' && (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1.5">
                  <span className={`text-xs font-medium ${mutedText}`}>
                    Peinture ·{' '}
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
                          title={`${finish.name} (${finish.code})`}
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
                  <span className={`text-xs font-medium ${mutedText}`}>Étriers</span>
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
                          <span>{cal.name.replace('M ', '')}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className={`text-xs font-medium ${mutedText}`}>Grid Map</span>
                  <div className="flex items-center gap-1.5">
                    {STUDIO_THEMES.map((s) => {
                      const active = state.studio === s.id;
                      const shortLabel =
                        s.id === 'daylight' ? 'Jour' : s.id === 'dark' ? 'Sombre' : 'Nuit';
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => onChangeStudio(s.id)}
                          aria-pressed={active}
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

            {/* Tab 4: Doors, Headlights/Taillights, Wheel Spin & Steering */}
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
                  <span>{state.doorsOpen ? 'Fermer portes' : 'Ouvrir portes'}</span>
                </button>

                <div className="flex items-center gap-1.5">
                  <Lightbulb className={`h-3.5 w-3.5 shrink-0 ${mutedText}`} aria-hidden="true" />
                  <div className={`inline-flex items-center gap-1 rounded-lg p-1 ${subtleBg}`}>
                    {(
                      [
                        { id: 'off', label: 'Off' },
                        { id: 'drl', label: 'DRL' },
                        { id: 'full', label: 'Phares' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onChangeLightMode(m.id)}
                        aria-pressed={state.lightMode === m.id}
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
                  <span>Warning</span>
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
                  <span>{state.wheelSpin ? 'Stop roues' : 'Tourner roues'}</span>
                </button>

                <div className="flex min-w-[175px] flex-1 items-center gap-2.5 sm:max-w-[230px]">
                  <label
                    htmlFor="steer-slider"
                    className={`text-xs font-medium whitespace-nowrap ${mutedText}`}
                  >
                    Direction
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
};

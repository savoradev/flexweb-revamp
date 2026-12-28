import React, { useRef } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleDot,
  CircleGauge,
  Eye,
  EyeOff,
  Gauge,
  Grid,
  Maximize2,
  Minimize2,
  Moon,
  Octagon,
  Plane,
  PlaneLanding,
  RotateCcw,
  Route,
  Sun,
  Sunset,
  TowerControl,
  Trees,
  Undo2,
  Video,
  Volume2,
  VolumeX,
  Wind,
} from 'lucide-react';
import { FlapSetting, FlightControls, FlightTelemetry } from '../scene/flightPhysics';
import { AirportCameraMode } from '../scene/AirportSceneController';
import { StudioId, getStudioTheme } from '../scene/carConfig';

interface AirportHUDProps {
  telemetry: FlightTelemetry;
  studio: StudioId;
  loading: boolean;
  loadingPct: number;
  errorMsg: string | null;
  muted: boolean;
  guiHidden: boolean;
  isFullscreen: boolean;
  cameraMode: AirportCameraMode;
  onSwitchToGridMap: () => void;
  onSwitchToLagoMap: () => void;
  onSwitchToHighwayMap: () => void;
  onChangeStudio: (studio: StudioId) => void;
  onToggleMuted: () => void;
  onToggleGuiHidden: () => void;
  onToggleFullscreen: () => void;
  onSetCameraMode: (mode: AirportCameraMode) => void;
  onSetThrottle: (val: number) => void;
  onSetFlaps: (f: FlapSetting) => void;
  onToggleGear: () => void;
  onToggleBrakes: () => void;
  onToggleSpoilers: () => void;
  onToggleReverse: () => void;
  onResetRunway: () => void;
  onFinalApproach: () => void;
  onTouchPatch: (patch: Partial<FlightControls>) => void;
}

const FLAP_LABELS: Record<FlapSetting, string> = {
  0: '0',
  1: '1+F',
  2: '2',
  3: 'FULL',
};

export const AirportHUD: React.FC<AirportHUDProps> = ({
  telemetry: t,
  studio,
  loading,
  loadingPct,
  errorMsg,
  muted,
  guiHidden,
  isFullscreen,
  cameraMode,
  onSwitchToGridMap,
  onSwitchToLagoMap,
  onSwitchToHighwayMap,
  onChangeStudio,
  onToggleMuted,
  onToggleGuiHidden,
  onToggleFullscreen,
  onSetCameraMode,
  onSetThrottle,
  onSetFlaps,
  onToggleGear,
  onToggleBrakes,
  onToggleSpoilers,
  onToggleReverse,
  onResetRunway,
  onFinalApproach,
  onTouchPatch,
}) => {
  const theme = getStudioTheme(studio);
  const isLight = theme.isLightUI;
  const dockBg = isLight
    ? 'bg-[#f8fafc]/92 border-[#cbd5e1] text-[#0f172a]'
    : 'bg-[#0f141e]/92 border-white/12 text-[#f1f5f9]';
  const mutedText = isLight ? 'text-[#475569]' : 'text-[#94a3b8]';
  const pillIdle = isLight
    ? 'bg-white text-[#1e293b] border-[#cbd5e1] hover:border-[#64748b]'
    : 'bg-[#181f2c] text-[#e2e8f0] border-white/15 hover:border-white/35';
  const pillActive = isLight
    ? 'bg-[#0f172a] text-white border-[#0f172a]'
    : 'bg-[#f8fafc] text-[#0b0d12] border-[#f8fafc]';

  // Isolated multi-touch pointer sets so flying + orbiting camera simultaneously never glitches
  const activePointers = useRef<Record<string, Set<number>>>({});
  const bindHold = (key: string, onDown: () => void, onUp: () => void) => {
    const getSet = () => {
      if (!activePointers.current[key]) activePointers.current[key] = new Set();
      return activePointers.current[key];
    };
    const rel = (pid: number) => {
      const s = getSet();
      if (s.delete(pid) && s.size === 0) onUp();
    };
    return {
      onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
        const s = getSet();
        const wasEmpty = s.size === 0;
        s.add(e.pointerId);
        if (wasEmpty) onDown();
      },
      onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
        e.preventDefault();
        e.stopPropagation();
        rel(e.pointerId);
      },
      onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        rel(e.pointerId);
      },
      onLostPointerCapture: (e: React.PointerEvent<HTMLButtonElement>) => {
        e.stopPropagation();
        rel(e.pointerId);
      },
      onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => e.preventDefault(),
    };
  };

  if (guiHidden) {
    return (
      <div className="pointer-events-none fixed inset-0 z-10 flex items-start justify-end p-4">
        <div className={`pointer-events-auto flex items-center gap-1.5 rounded-xl border px-2 py-1.5 opacity-55 hover:opacity-100 ${dockBg}`}>
          <button type="button" onClick={onToggleGuiHidden} aria-label="Show GUI" title="Show GUI (U)" className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${pillIdle}`}>
            <Eye className="h-5 w-5" aria-hidden="true" />
          </button>
          <button type="button" onClick={onToggleFullscreen} aria-label="Fullscreen" title="Fullscreen" className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${isFullscreen ? pillActive : pillIdle}`}>
            {isFullscreen ? <Minimize2 className="h-5 w-5" aria-hidden="true" /> : <Maximize2 className="h-5 w-5" aria-hidden="true" />}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed inset-0 z-10 flex flex-col justify-between p-3 sm:p-5">
      {/* Top Bar: Map Switcher, Camera, Lighting & Utilities */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        {/* Left: Compact Primary Flight Instruments + Oleo Gear Suspension Gauges */}
        <div className={`pointer-events-auto rounded-2xl border px-3 py-2.5 shadow-lg ${dockBg}`}>
          <div className="flex items-center gap-3">
            <div>
              <div className={`text-[9px] font-semibold uppercase tracking-wider ${mutedText}`}>IAS</div>
              <div className="font-mono text-lg font-bold leading-none tabular-nums">
                {Math.round(t.airspeedKt)} <span className={`text-[10px] font-normal ${mutedText}`}>kt</span>
              </div>
            </div>
            <div>
              <div className={`text-[9px] font-semibold uppercase tracking-wider ${mutedText}`}>ALT</div>
              <div className="font-mono text-lg font-bold leading-none tabular-nums">
                {Math.round(t.altitudeFt)} <span className={`text-[10px] font-normal ${mutedText}`}>ft</span>
              </div>
            </div>
            <div>
              <div className={`text-[9px] font-semibold uppercase tracking-wider ${mutedText}`}>VS</div>
              <div className="font-mono text-sm font-bold leading-none tabular-nums">
                {t.vsFpm >= 0 ? '+' : ''}
                {Math.round(t.vsFpm)}
              </div>
            </div>
            <div>
              <div className={`text-[9px] font-semibold uppercase tracking-wider ${mutedText}`}>HDG</div>
              <div className="font-mono text-sm font-bold leading-none tabular-nums">
                {String(Math.round(t.headingDeg) % 360).padStart(3, '0')}°
              </div>
            </div>
            <div>
              <div className={`text-[9px] font-semibold uppercase tracking-wider ${mutedText}`}>G</div>
              <div className="font-mono text-sm font-bold leading-none tabular-nums">{t.gLoad.toFixed(1)}</div>
            </div>
          </div>

          {/* 3-Strut Oleo-Pneumatic Landing Gear Suspension Compression Bars */}
          <div className="mt-2 flex items-center gap-2 border-t border-current/10 pt-2">
            <span className={`text-[9px] font-semibold uppercase tracking-wider ${mutedText}`}>Oleo</span>
            {t.gear.map((g) => {
              const pct = Math.round(g.compressionFrac * 100);
              const label = g.id === 'nose' ? 'N' : g.id === 'mainL' ? 'L' : 'R';
              return (
                <div key={g.id} className="flex items-center gap-1">
                  <span className={`font-mono text-[9px] font-bold ${mutedText}`}>{label}</span>
                  <div className="h-2 w-10 overflow-hidden rounded-full bg-current/15">
                    <div
                      className={`h-full transition-all duration-75 ${
                        pct > 85 ? 'bg-red-500' : pct > 55 ? 'bg-amber-400' : 'bg-emerald-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
            <span className={`ml-auto font-mono text-[9px] font-semibold ${t.onGround ? 'text-emerald-500' : 'text-sky-400'}`}>
              {t.onGround ? 'GND' : 'AIR'}
            </span>
          </div>

          {(t.stallWarning || t.crashed || t.engineFire || t.detachedCount > 0 || t.airframeDamagePct > 2 || t.touchdownFpm !== null) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] font-semibold">
              {t.crashed && <span className="rounded bg-red-600 px-1.5 py-0.5 text-white">CRASH: {t.crashReason}</span>}
              {t.engineFire && <span className="animate-pulse rounded bg-orange-500 px-1.5 py-0.5 text-black">FIRE</span>}
              {t.detachedCount > 0 && (
                <span className="rounded bg-slate-700/80 px-1.5 py-0.5 text-amber-300">
                  PARTS -{t.detachedCount}
                </span>
              )}
              {t.airframeDamagePct > 2 && (
                <span className="rounded bg-fuchsia-600/80 px-1.5 py-0.5 text-white">
                  DMG {t.airframeDamagePct}% ({t.maxDeformM.toFixed(1)}m)
                </span>
              )}
              {!t.crashed && t.stallWarning && (
                <span className="animate-pulse rounded bg-amber-500 px-1.5 py-0.5 text-black">
                  {t.stalled ? 'STALL' : 'STALL WARN'}
                </span>
              )}
              {!t.crashed && t.touchdownFpm !== null && t.onGround && (
                <span className="rounded bg-emerald-600/20 px-1.5 py-0.5 text-emerald-500">
                  TD {t.touchdownFpm} fpm ({t.touchdownG.toFixed(1)}G)
                </span>
              )}
            </div>
          )}
        </div>

        {/* Right: Map Switcher Button + Camera + Day/Dusk/Night + Utilities */}
        <div className={`pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border px-2 py-1.5 shadow-sm ${dockBg}`}>
          {/* Map Switcher */}
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-current/8 p-0.5" role="group" aria-label="Map switcher">
            <button
              type="button"
              data-testid="map-grid-btn"
              onClick={onSwitchToGridMap}
              aria-label="Grid Map"
              title="Grid Map"
              className="inline-flex h-10 w-10 items-center justify-center rounded-md opacity-70 hover:opacity-100 cursor-pointer"
            >
              <Grid className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-lago-btn"
              onClick={onSwitchToLagoMap}
              aria-label="Lago di Sera"
              title="Lago di Sera"
              className="inline-flex h-10 w-10 items-center justify-center rounded-md opacity-70 hover:opacity-100 cursor-pointer"
            >
              <Trees className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-highway-btn"
              onClick={onSwitchToHighwayMap}
              aria-label="Highway"
              title="Highway"
              className="inline-flex h-10 w-10 items-center justify-center rounded-md opacity-70 hover:opacity-100 cursor-pointer"
            >
              <Route className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              data-testid="map-airport-btn"
              aria-pressed="true"
              aria-label="Airport"
              title="Airport"
              className={`inline-flex h-10 w-10 items-center justify-center rounded-md cursor-pointer ${pillActive}`}
            >
              <Plane className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          {/* Camera Mode */}
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-current/8 p-0.5">
            {([
              { m: 'chase', Icon: Video },
              { m: 'cockpit', Icon: CircleGauge },
              { m: 'tower', Icon: TowerControl },
            ] as const).map(({ m, Icon }) => (
              <button
                key={m}
                type="button"
                onClick={() => onSetCameraMode(m)}
                data-testid={`cam-${m}-btn`}
                aria-label={`${m} camera`}
                aria-pressed={cameraMode === m}
                title={`${m} camera`}
                className={`inline-flex h-10 w-10 items-center justify-center rounded-md cursor-pointer ${
                  cameraMode === m ? pillActive : 'opacity-70 hover:opacity-100'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </button>
            ))}
          </div>

          {/* Lighting Mood */}
          <div className="inline-flex items-center gap-0.5 rounded-lg bg-current/8 p-0.5">
            {([
              ['daylight', 'Day', Sun],
              ['dark', 'Dusk', Sunset],
              ['midnight', 'Night', Moon],
            ] as const).map(([id, lbl, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => onChangeStudio(id)}
                aria-label={lbl}
                aria-pressed={studio === id}
                title={lbl}
                className={`inline-flex h-10 w-10 items-center justify-center rounded-md cursor-pointer ${
                  studio === id ? pillActive : 'opacity-70 hover:opacity-100'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
              </button>
            ))}
          </div>

          <button type="button" onClick={onToggleMuted} className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${pillIdle}`} title="Audio">
            {muted ? <VolumeX className="h-5 w-5" aria-hidden="true" /> : <Volume2 className="h-5 w-5" aria-hidden="true" />}
          </button>
          <button type="button" onClick={onToggleGuiHidden} className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${pillIdle}`} title="Hide GUI">
            <EyeOff className="h-5 w-5" aria-hidden="true" />
          </button>
          <button type="button" onClick={onToggleFullscreen} className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${isFullscreen ? pillActive : pillIdle}`} title="Fullscreen">
            {isFullscreen ? <Minimize2 className="h-5 w-5" aria-hidden="true" /> : <Maximize2 className="h-5 w-5" aria-hidden="true" />}
          </button>
        </div>
      </div>

      {/* Loading / Error Banner */}
      {(loading || errorMsg) && (
        <div className="pointer-events-auto self-center rounded-2xl border px-5 py-3 text-center shadow-xl bg-[#0f141e]/92 border-white/15 text-slate-100">
          {errorMsg ? (
            <div className="text-sm font-medium text-red-400">{errorMsg}</div>
          ) : (
            <div className="flex items-center gap-3 text-sm font-medium">
              <Plane className="h-5 w-5 animate-pulse text-sky-400" aria-hidden="true" />
              <span className="font-mono tabular-nums" title="Loading Airbus A320" aria-label={`Loading Airbus A320 ${loadingPct}%`}>{loadingPct}%</span>
            </div>
          )}
        </div>
      )}

      {/* Bottom Controls Row: Touch Stick + Center Flight Deck + Throttle/Brake */}
      <div className="flex items-end justify-between gap-2">
        {/* Left: Touch Pitch & Roll Pad */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto grid grid-cols-3 gap-1.5 rounded-2xl border p-2 shadow-xl touch-none select-none ${dockBg}`}
        >
          <div />
          <button
            type="button"
            aria-label="Nose Down"
            {...bindHold('pitchDown', () => onTouchPatch({ pitch: -1 }), () => onTouchPatch({ pitch: undefined }))}
            className={`flex h-11 w-11 flex-col items-center justify-center rounded-xl border cursor-pointer ${pillIdle}`}
          >
            <ChevronUp className="h-5 w-5" />
          </button>
          <div />
          <button
            type="button"
            aria-label="Roll Left"
            {...bindHold('rollL', () => onTouchPatch({ roll: 1 }), () => onTouchPatch({ roll: undefined }))}
            className={`flex h-11 w-11 items-center justify-center rounded-xl border cursor-pointer ${pillIdle}`}
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label="Nose Up"
            {...bindHold('pitchUp', () => onTouchPatch({ pitch: 1 }), () => onTouchPatch({ pitch: undefined }))}
            className={`flex h-11 w-11 items-center justify-center rounded-xl border cursor-pointer ${pillIdle}`}
          >
            <ChevronDown className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label="Roll Right"
            {...bindHold('rollR', () => onTouchPatch({ roll: -1 }), () => onTouchPatch({ roll: undefined }))}
            className={`flex h-11 w-11 items-center justify-center rounded-xl border cursor-pointer ${pillIdle}`}
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </div>

        {/* Center: Throttle, Flaps, Gear, Spoilers, Reverse, Reset & Final Approach */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-2 rounded-2xl border px-3 py-2 shadow-xl ${dockBg}`}
        >
          <div className="flex items-center gap-2">
            <span className={mutedText} title="Throttle" aria-hidden="true"><Gauge className="h-5 w-5" /></span>
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(t.throttlePct)}
              onChange={(e) => onSetThrottle(Number(e.target.value) / 100)}
              className="w-24 sm:w-32 accent-sky-500 cursor-pointer"
            />
            <span className="w-9 font-mono text-xs font-bold tabular-nums">{Math.round(t.throttlePct)}%</span>
          </div>

          <div className="flex items-center gap-1">
            {([0, 1, 2, 3] as FlapSetting[]).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => onSetFlaps(f)}
                className={`inline-flex h-10 min-w-10 items-center justify-center rounded-lg border px-1.5 text-[10px] font-semibold cursor-pointer ${
                  t.flaps === f ? pillActive : pillIdle
                }`}
              >
                F{FLAP_LABELS[f]}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onToggleGear}
            aria-label={`Landing gear ${t.gearDown ? 'down' : 'up'}`}
            aria-pressed={t.gearDown}
            title={`Gear ${t.gearDown ? 'DN' : 'UP'}`}
            className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${
              t.gearDown ? 'bg-emerald-600 text-white border-emerald-600' : pillIdle
            }`}
          >
            <CircleDot className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleBrakes}
            aria-label="Brakes (BRK)"
            aria-pressed={t.brakesOn}
            title="Brakes (BRK)"
            className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${
              t.brakesOn ? 'bg-red-600 text-white border-red-600' : pillIdle
            }`}
          >
            <Octagon className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleReverse}
            aria-label="Reverse thrust (REV)"
            aria-pressed={t.reverseActive}
            title="Reverse thrust (REV)"
            className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${
              t.reverseActive ? 'bg-amber-500 text-black border-amber-500' : pillIdle
            }`}
          >
            <Undo2 className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onToggleSpoilers}
            aria-label="Speed brake (SPD BRK)"
            aria-pressed={t.spoilersOn}
            title="Speed brake (SPD BRK)"
            className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${
              t.spoilersOn ? 'bg-sky-600 text-white border-sky-600' : pillIdle
            }`}
          >
            <Wind className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onFinalApproach}
            aria-label="Final approach"
            className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${pillIdle}`}
            title="Final approach — start on 3° final (L)"
          >
            <PlaneLanding className="h-5 w-5" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={onResetRunway}
            aria-label="Reset"
            className={`inline-flex h-10 w-10 items-center justify-center rounded-lg border cursor-pointer ${pillIdle}`}
            title="Reset to Runway 36 (R)"
          >
            <RotateCcw className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Right: Quick Full Throttle / Hold Brake Touch Buttons */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto hidden sm:flex items-center gap-1.5 rounded-2xl border p-2 shadow-xl touch-none select-none ${dockBg}`}
        >
          <button
            type="button"
            {...bindHold('brkHold', () => onTouchPatch({ brakes: true }), () => onTouchPatch({ brakes: false }))}
            className={`flex h-12 w-14 flex-col items-center justify-center rounded-xl border text-[10px] font-bold cursor-pointer ${
              t.brakesOn ? 'bg-red-600 text-white border-red-600' : pillIdle
            }`}
          >
            BRK
          </button>
          <button
            type="button"
            onClick={() => onSetThrottle(t.throttlePct > 90 ? 0 : 1)}
            className={`flex h-12 w-16 flex-col items-center justify-center rounded-xl border text-[10px] font-bold cursor-pointer ${
              t.throttlePct > 90 ? 'bg-emerald-600 text-white border-emerald-600' : pillIdle
            }`}
          >
            TO/GA
          </button>
        </div>
      </div>
    </div>
  );
};

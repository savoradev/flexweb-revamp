import React from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { CrashTelemetry } from '../scene/softBodyPhysics';

interface MotorsportClusterProps {
  telemetry: CrashTelemetry;
  audioMuted: boolean;
  onToggleAudioMuted: () => void;
}

const CX = 110;
const CY = 104;
const R_RPM = 74;
const R_SPEED = 86;
const START_DEG = -130;
const SWEEP_DEG = 260;

function polarToXY(cx: number, cy: number, r: number, angleDeg: number): [number, number] {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return [cx + r * Math.cos(rad), cy + r * Math.sin(rad)];
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const clampedEnd = Math.max(startDeg + 0.01, endDeg);
  const [x0, y0] = polarToXY(cx, cy, r, startDeg);
  const [x1, y1] = polarToXY(cx, cy, r, clampedEnd);
  const largeArc = clampedEnd - startDeg > 180 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

// Precompute static tick geometry once (zero per-frame allocations)
const RPM_TICKS = Array.from({ length: 33 }, (_, i) => {
  const rpmVal = i * 250; // 0..8000
  const frac = rpmVal / 8000;
  const deg = START_DEG + frac * SWEEP_DEG;
  const isMajor = i % 4 === 0;
  const isMid = i % 2 === 0 && !isMajor;
  const rOuter = R_RPM - 2;
  const rInner = isMajor ? R_RPM - 13 : isMid ? R_RPM - 9 : R_RPM - 6;
  const [x1, y1] = polarToXY(CX, CY, rOuter, deg);
  const [x2, y2] = polarToXY(CX, CY, rInner, deg);
  const [lx, ly] = polarToXY(CX, CY, R_RPM - 22, deg);
  const isRed = rpmVal >= 6800;
  const isWarn = rpmVal >= 6000 && rpmVal < 6800;
  return { i, rpmVal, isMajor, x1, y1, x2, y2, lx, ly, isRed, isWarn };
});

const TRACK_RPM_PATH = describeArc(CX, CY, R_RPM, START_DEG, START_DEG + SWEEP_DEG);
const WARN_RPM_PATH = describeArc(
  CX,
  CY,
  R_RPM,
  START_DEG + (6000 / 8000) * SWEEP_DEG,
  START_DEG + (6800 / 8000) * SWEEP_DEG
);
const RED_RPM_PATH = describeArc(
  CX,
  CY,
  R_RPM,
  START_DEG + (6800 / 8000) * SWEEP_DEG,
  START_DEG + SWEEP_DEG
);
const TRACK_SPEED_PATH = describeArc(CX, CY, R_SPEED, START_DEG, START_DEG + SWEEP_DEG);

const SHIFT_LEDS = [
  { threshold: 5200, color: '#38bdf8' },
  { threshold: 5600, color: '#38bdf8' },
  { threshold: 5950, color: '#22c55e' },
  { threshold: 6250, color: '#eab308' },
  { threshold: 6500, color: '#f97316' },
  { threshold: 6750, color: '#ef4444' },
  { threshold: 6950, color: '#ef4444' },
];

export const MotorsportCluster: React.FC<MotorsportClusterProps> = ({
  telemetry,
  audioMuted,
  onToggleAudioMuted,
}) => {
  const rpm = Math.max(0, Math.min(8000, telemetry.rpm));
  const rpmFrac = rpm / 8000;
  const rpmAngle = START_DEG + rpmFrac * SWEEP_DEG;
  const speedKmh = Math.max(0, Math.min(320, telemetry.speedKmh));
  const speedFrac = Math.min(1, speedKmh / 300);
  const speedAngle = START_DEG + speedFrac * SWEEP_DEG;

  const isRedline = rpm >= 6750;
  const isWarnZone = rpm >= 6000 && !isRedline;
  const rpmColor = isRedline ? '#ef4444' : isWarnZone ? '#f59e0b' : '#38bdf8';

  const gearLabel =
    telemetry.gear === -1 ? 'R' : telemetry.gear === 0 ? 'N' : String(telemetry.gear);

  // Boost bar (-0.6..1.85 bar -> 0..100%)
  const boostBar = telemetry.boostBar ?? -0.55;
  const posBoostFrac = Math.max(0, Math.min(1, boostBar / 1.8));
  const vacFrac = Math.max(0, Math.min(1, -boostBar / 0.65));

  // G-force friction circle coordinates (clamped to +/- 1.6 G inside r=16px)
  const gDotX = Math.max(-16, Math.min(16, (telemetry.latG / 1.5) * 16));
  const gDotY = Math.max(-16, Math.min(16, (telemetry.longG / 1.5) * 16));
  const totalG = Math.hypot(telemetry.latG, telemetry.longG);

  const absDrift = Math.abs(telemetry.driftAngleDeg);
  const isDrifting = telemetry.phase === 'driving' && absDrift > 6.5 && speedKmh > 14;
  const brakeBarPct = Math.round(
    (telemetry.isBraking ? Math.max(0.7, telemetry.brake) : telemetry.brake) * 100
  );

  const rpmActivePath = rpmFrac > 0.005 ? describeArc(CX, CY, R_RPM, START_DEG, rpmAngle) : '';
  const speedActivePath = speedFrac > 0.004 ? describeArc(CX, CY, R_SPEED, START_DEG, speedAngle) : '';

  return (
    <aside
      data-testid="beamng-tacho"
      aria-label="Combiné sport BMW M4 : compteur de vitesse, compte-tours, turbo et G-mètre"
      className="pointer-events-auto fixed right-4 top-[72px] sm:right-6 z-10 flex w-[236px] flex-col rounded-2xl border border-white/14 bg-[#0a0e16]/94 px-3 pt-2.5 pb-3 text-[#f1f5f9] shadow-2xl select-none"
    >
      {/* Top Bar: BMW M Badge + Progressive Shift-Light LEDs + Sound Toggle */}
      <div className="mb-1 flex items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5">
          <div className="flex h-3 items-stretch gap-[1.5px]" aria-hidden="true">
            <span className="w-[2.5px] -skew-x-12 bg-[#009ada]" />
            <span className="w-[2.5px] -skew-x-12 bg-[#003b8e]" />
            <span className="w-[2.5px] -skew-x-12 bg-[#e2231a]" />
          </div>
          <span className="font-mono text-[9px] font-semibold uppercase tracking-widest text-slate-400">
            M Live
          </span>
        </div>

        {/* BMW M Shift-Light LED Strip */}
        <div className="flex items-center gap-1" aria-hidden="true">
          {SHIFT_LEDS.map((led, idx) => {
            const lit = rpm >= led.threshold;
            return (
              <span
                key={idx}
                className="h-1.5 w-2.5 rounded-full transition-opacity duration-75"
                style={{
                  backgroundColor: lit ? led.color : 'rgba(255,255,255,0.10)',
                  boxShadow: lit ? `0 0 6px ${led.color}` : 'none',
                  opacity: lit ? 1 : 0.45,
                }}
              />
            );
          })}
        </div>

        <button
          type="button"
          onClick={onToggleAudioMuted}
          title={audioMuted ? 'Activer le son (M)' : 'Couper le son (M)'}
          aria-label={audioMuted ? 'Activer le son moteur et crash' : 'Couper le son moteur et crash'}
          data-testid="audio-mute-btn"
          className="inline-flex h-5 w-5 items-center justify-center rounded-md border border-white/12 bg-white/6 text-slate-300 hover:bg-white/14 hover:text-white transition-colors cursor-pointer"
        >
          {audioMuted ? <VolumeX className="h-3 w-3 text-rose-400" /> : <Volume2 className="h-3 w-3" />}
        </button>
      </div>

      {/* Main Precision Dual-Ring Speedometer + Tachometer Dial */}
      <div className="relative mx-auto h-[172px] w-[212px]">
        <svg viewBox="0 0 220 182" className="h-full w-full overflow-visible" aria-hidden="true">
          <defs>
            <linearGradient id="mRpmGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#0284c7" />
              <stop offset="65%" stopColor="#38bdf8" />
              <stop offset="86%" stopColor="#f59e0b" />
              <stop offset="100%" stopColor="#ef4444" />
            </linearGradient>
            <linearGradient id="mSpeedGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#34d399" />
              <stop offset="55%" stopColor="#38bdf8" />
              <stop offset="100%" stopColor="#f43f5e" />
            </linearGradient>
            <filter id="mNeedleGlow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="1.8" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Subtle dark metallic dial plate */}
          <circle
            cx={CX}
            cy={CY}
            r={92}
            fill="#070a10"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="1.2"
          />

          {/* Outer Speed Ring Track (0..300 km/h) */}
          <path
            d={TRACK_SPEED_PATH}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          {speedActivePath && (
            <path
              d={speedActivePath}
              fill="none"
              stroke="url(#mSpeedGrad)"
              strokeWidth="3.2"
              strokeLinecap="round"
            />
          )}

          {/* Main RPM Ring Track + Amber/Redline Zones */}
          <path
            d={TRACK_RPM_PATH}
            fill="none"
            stroke="rgba(255,255,255,0.12)"
            strokeWidth="7.5"
            strokeLinecap="round"
          />
          <path
            d={WARN_RPM_PATH}
            fill="none"
            stroke="#f59e0b"
            strokeWidth="7.5"
            opacity="0.38"
          />
          <path
            d={RED_RPM_PATH}
            fill="none"
            stroke="#ef4444"
            strokeWidth="7.5"
            strokeLinecap="round"
            opacity="0.72"
          />

          {/* Live Swept RPM Glow Arc */}
          {rpmActivePath && (
            <path
              d={rpmActivePath}
              fill="none"
              stroke="url(#mRpmGrad)"
              strokeWidth="7.5"
              strokeLinecap="round"
              opacity="0.92"
            />
          )}

          {/* Graduated RPM Ticks & Numerals (0..8 x1000) */}
          {RPM_TICKS.map((tk) => (
            <g key={tk.i}>
              <line
                x1={tk.x1}
                y1={tk.y1}
                x2={tk.x2}
                y2={tk.y2}
                stroke={
                  tk.isRed
                    ? '#f87171'
                    : tk.isWarn
                      ? '#fbbf24'
                      : tk.isMajor
                        ? 'rgba(241,245,249,0.88)'
                        : 'rgba(148,163,184,0.38)'
                }
                strokeWidth={tk.isMajor ? 1.8 : 1}
                strokeLinecap="round"
              />
              {tk.isMajor && (
                <text
                  x={tk.lx}
                  y={tk.ly + 3.2}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontFamily="JetBrains Mono, monospace"
                  fontWeight={tk.isRed ? '700' : '600'}
                  fill={tk.isRed ? '#f87171' : tk.isWarn ? '#fbbf24' : '#cbd5e1'}
                >
                  {tk.rpmVal / 1000}
                </text>
              )}
            </g>
          ))}

          {/* Tapered Motorsport RPM Needle */}
          <g transform={`translate(${CX} ${CY}) rotate(${rpmAngle})`} filter="url(#mNeedleGlow)">
            <polygon points="-2.1,9 2.1,9 0.85,-63 -0.85,-63" fill={rpmColor} />
            <circle cx="0" cy="0" r="5.5" fill="#1e293b" stroke="#e2e8f0" strokeWidth="1.4" />
            <circle cx="0" cy="0" r="2.0" fill={rpmColor} />
          </g>
        </svg>

        {/* Upper Center Gear & Drift Badge (clearly above needle pivot hub) */}
        <div className="pointer-events-none absolute inset-x-0 top-[53px] flex items-center justify-center gap-1.5 leading-none">
          <span
            data-testid="tacho-gear"
            className={`min-w-[22px] rounded border px-1.5 py-0.5 text-center font-mono text-[11px] font-bold shadow-sm ${
              telemetry.gear === -1
                ? 'border-amber-400/60 bg-amber-500/20 text-amber-300'
                : isRedline
                  ? 'border-rose-400/70 bg-rose-500/25 text-rose-200'
                  : 'border-sky-400/50 bg-[#0b1220]/90 text-sky-200'
            }`}
          >
            {gearLabel}
          </span>
          {isDrifting && (
            <span className="rounded border border-amber-400/55 bg-[#1c1305]/90 px-1.5 py-0.5 font-mono text-[9px] font-bold text-amber-300">
              DRIFT {Math.round(absDrift)}°
            </span>
          )}
        </div>

        {/* Lower Center Digital Speedometer + RPM (clearly below needle pivot hub) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[5px] flex flex-col items-center leading-none">
          <div className="flex items-baseline gap-1">
            <span
              data-testid="tacho-speed"
              className="font-mono text-[32px] font-bold tracking-tight tabular-nums text-white"
            >
              {Math.round(speedKmh)}
            </span>
            <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              km/h
            </span>
          </div>
          <span className="mt-0.5 font-mono text-[10px] tabular-nums text-slate-400">
            {Math.round(rpm)} tr/min
          </span>
        </div>
      </div>

      {/* Middle Telemetry Row: Twin-Turbo Boost Gauge + Mini 2D G-Force Circle */}
      <div className="mt-1.5 grid grid-cols-[1fr_54px] items-center gap-2 border-t border-white/8 pt-2">
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between font-mono text-[9.5px]">
            <span className="uppercase tracking-wider text-slate-400">Turbo S58</span>
            <span
              className={`font-semibold tabular-nums ${
                boostBar > 1.25
                  ? 'text-amber-300'
                  : boostBar > 0.05
                    ? 'text-sky-300'
                    : 'text-slate-400'
              }`}
            >
              {boostBar >= 0 ? `+${boostBar.toFixed(2)}` : boostBar.toFixed(2)} bar
            </span>
          </div>
          {/* Split Vac / Boost Meter */}
          <div className="relative h-2 w-full overflow-hidden rounded-full bg-white/10">
            <div className="absolute left-[26%] top-0 bottom-0 w-px bg-white/30" />
            {boostBar >= 0 ? (
              <div
                className="absolute top-0 bottom-0 left-[26%] rounded-r-full transition-[width] duration-75"
                style={{
                  width: `${Math.round(posBoostFrac * 74)}%`,
                  background:
                    boostBar > 1.25
                      ? 'linear-gradient(90deg, #38bdf8, #f59e0b)'
                      : 'linear-gradient(90deg, #0284c7, #38bdf8)',
                }}
              />
            ) : (
              <div
                className="absolute top-0 bottom-0 rounded-l-full bg-slate-400/60 transition-[width] duration-75"
                style={{
                  right: '74%',
                  width: `${Math.round(vacFrac * 26)}%`,
                }}
              />
            )}
          </div>

          {/* Driver Aid Status Indicators (ABS / MDM / Handbrake) */}
          <div className="mt-0.5 flex items-center gap-1 font-mono text-[8.5px] font-bold uppercase tracking-wider">
            <span
              className={`rounded px-1 py-[1px] ${
                telemetry.absActive
                  ? 'bg-amber-500/25 text-amber-300 border border-amber-400/50'
                  : 'bg-white/5 text-slate-500 border border-white/5'
              }`}
            >
              ABS
            </span>
            <span
              className={`rounded px-1 py-[1px] ${
                telemetry.tcsActive || isDrifting
                  ? 'bg-sky-500/25 text-sky-300 border border-sky-400/50'
                  : 'bg-white/5 text-slate-500 border border-white/5'
              }`}
            >
              MDM
            </span>
            <span
              className={`rounded px-1 py-[1px] ${
                telemetry.handbrake
                  ? 'bg-rose-500/30 text-rose-300 border border-rose-400/60'
                  : 'bg-white/5 text-slate-500 border border-white/5'
              }`}
            >
              P-BRK
            </span>
          </div>
        </div>

        {/* Live 2D G-Force Friction Circle */}
        <div className="flex flex-col items-center">
          <svg viewBox="0 0 46 46" className="h-[46px] w-[46px]" aria-hidden="true">
            <circle cx="23" cy="23" r="19" fill="#070a10" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
            <circle cx="23" cy="23" r="11" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="0.8" />
            <line x1="23" y1="5" x2="23" y2="41" stroke="rgba(255,255,255,0.09)" strokeWidth="0.8" />
            <line x1="5" y1="23" x2="41" y2="23" stroke="rgba(255,255,255,0.09)" strokeWidth="0.8" />
            <circle
              cx={23 + gDotX}
              cy={23 + gDotY}
              r="3.2"
              fill={totalG > 1.0 ? '#f59e0b' : '#38bdf8'}
            />
          </svg>
          <span className="font-mono text-[8.5px] tabular-nums text-slate-400">
            {totalG.toFixed(1)}G
          </span>
        </div>
      </div>

      {/* Bottom Pedal Bars: Throttle (Gaz) + Brake (Frein) + Tire Slip */}
      <div className="mt-2 grid grid-cols-3 gap-1.5">
        <div className="flex flex-col gap-0.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-emerald-400 transition-[width] duration-75"
              style={{ width: `${Math.round(telemetry.throttle * 100)}%` }}
            />
          </div>
          <span className="font-mono text-[8.5px] uppercase text-slate-400">Gaz</span>
        </div>
        <div className="flex flex-col gap-0.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-rose-500 transition-[width] duration-75"
              style={{ width: `${brakeBarPct}%` }}
            />
          </div>
          <span className="font-mono text-[8.5px] uppercase text-slate-400 text-center">Frein</span>
        </div>
        <div className="flex flex-col gap-0.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full bg-amber-400 transition-[width] duration-75"
              style={{ width: `${Math.round(telemetry.tireSlip * 100)}%` }}
            />
          </div>
          <span className="font-mono text-[8.5px] uppercase text-slate-400 text-right">Grip</span>
        </div>
      </div>
    </aside>
  );
};

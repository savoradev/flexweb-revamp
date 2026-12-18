import React, { useEffect, useState } from 'react';
import { LightMode } from '../scene/carConfig';
import { CrashTelemetry } from '../scene/softBodyPhysics';

interface MotorsportClusterProps {
  telemetry: CrashTelemetry;
  lightMode: LightMode;
  hazardsOn: boolean;
  dockOpen: boolean;
}

const CX = 100;
const CY = 100;
const R_OUTER = 88;
const R_ARC = 79;
const START_DEG = -132;
const SWEEP_DEG = 264;
const MAX_RPM = 8000;
const REDLINE_RPM = 6800;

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
  const frac = rpmVal / MAX_RPM;
  const deg = START_DEG + frac * SWEEP_DEG;
  const isMajor = i % 4 === 0;
  const isMid = i % 2 === 0 && !isMajor;
  const rOuter = R_OUTER - 2;
  const rInner = isMajor ? R_OUTER - 14 : isMid ? R_OUTER - 9.5 : R_OUTER - 6;
  const [x1, y1] = polarToXY(CX, CY, rOuter, deg);
  const [x2, y2] = polarToXY(CX, CY, rInner, deg);
  const [lx, ly] = polarToXY(CX, CY, R_OUTER - 25, deg);
  const isRed = rpmVal >= REDLINE_RPM;
  return { i, rpmVal, isMajor, x1, y1, x2, y2, lx, ly, isRed };
});

const TRACK_ARC_PATH = describeArc(CX, CY, R_ARC, START_DEG, START_DEG + SWEEP_DEG);
const REDLINE_ARC_PATH = describeArc(
  CX,
  CY,
  R_ARC,
  START_DEG + (REDLINE_RPM / MAX_RPM) * SWEEP_DEG,
  START_DEG + SWEEP_DEG
);

export const MotorsportCluster: React.FC<MotorsportClusterProps> = React.memo(({
  telemetry,
  lightMode,
  hazardsOn,
  dockOpen,
}) => {
  // Sync dashboard hazard turn arrows with the vehicle's ~1.3 Hz flasher
  const [blinkOn, setBlinkOn] = useState(true);
  useEffect(() => {
    if (!hazardsOn) {
      setBlinkOn(false);
      return;
    }
    setBlinkOn(true);
    const id = window.setInterval(() => {
      setBlinkOn((v) => !v);
    }, 385);
    return () => window.clearInterval(id);
  }, [hazardsOn]);

  const rpm = Math.max(0, Math.min(MAX_RPM, telemetry.rpm));
  const rpmFrac = rpm / MAX_RPM;
  const rpmAngle = START_DEG + rpmFrac * SWEEP_DEG;
  const isRedline = rpm >= REDLINE_RPM;

  const speedKmh = Math.max(0, Math.min(350, telemetry.speedKmh));
  const gearLabel =
    telemetry.gear === -1 ? 'R' : telemetry.gear === 0 ? 'N' : String(telemetry.gear);

  const throttlePct = Math.round(Math.max(0, Math.min(1, telemetry.throttle)) * 100);
  const brakePct = Math.round(
    Math.max(0, Math.min(1, telemetry.isBraking ? Math.max(0.65, telemetry.brake) : telemetry.brake)) *
      100
  );

  const activeArcPath =
    rpmFrac > 0.008 ? describeArc(CX, CY, R_ARC, START_DEG, rpmAngle) : '';

  const hazardsLit = hazardsOn && blinkOn;
  const headlightsFull = lightMode === 'full';
  const headlightsDrl = lightMode === 'drl';

  return (
    <aside
      data-testid="beamng-tacho"
      aria-label="Vehicle speedometer and tachometer"
      className={`pointer-events-none fixed right-4 sm:right-5 z-10 flex flex-col items-center select-none transition-[bottom] duration-200 ${
        dockOpen ? 'bottom-[260px] lg:bottom-[132px]' : 'bottom-[132px]'
      }`}
    >
      {/* Classic Circular Matte Dark Tachometer / Speedometer Dial (BeamNG Tacho2 Style) */}
      <div className="relative h-[184px] w-[184px] sm:h-[196px] sm:w-[196px] rounded-full bg-[#111419]/86 border border-white/15 shadow-[0_8px_28px_rgba(0,0,0,0.55)]">
        <svg viewBox="0 0 200 200" className="h-full w-full" aria-hidden="true">
          {/* Clean recessed inner matte dial face */}
          <circle cx={CX} cy={CY} r={93} fill="#101318" fillOpacity="0.92" />
          <circle
            cx={CX}
            cy={CY}
            r={91}
            fill="none"
            stroke="rgba(255,255,255,0.10)"
            strokeWidth="1"
          />

          {/* Base RPM Track */}
          <path
            d={TRACK_ARC_PATH}
            fill="none"
            stroke="rgba(255,255,255,0.11)"
            strokeWidth="5.5"
            strokeLinecap="butt"
          />

          {/* Solid Redline Sector (6.8k–8k RPM) */}
          <path
            d={REDLINE_ARC_PATH}
            fill="none"
            stroke="#dc2626"
            strokeWidth="5.5"
            strokeLinecap="butt"
            opacity="0.85"
          />

          {/* Clean Active RPM Sweep (crisp white below redline, red at redline — zero neon blur) */}
          {activeArcPath && (
            <path
              d={activeArcPath}
              fill="none"
              stroke={isRedline ? '#ef4444' : '#f1f5f9'}
              strokeWidth="5.5"
              strokeLinecap="butt"
              opacity="0.92"
            />
          )}

          {/* Graduated RPM Ticks & Clean Numerals (0..8) */}
          {RPM_TICKS.map((tk) => (
            <g key={tk.i}>
              <line
                x1={tk.x1}
                y1={tk.y1}
                x2={tk.x2}
                y2={tk.y2}
                stroke={
                  tk.isRed
                    ? '#ef4444'
                    : tk.isMajor
                      ? '#f8fafc'
                      : 'rgba(203,213,225,0.45)'
                }
                strokeWidth={tk.isMajor ? 2 : 1.1}
              />
              {tk.isMajor && (
                <text
                  x={tk.lx}
                  y={tk.ly + 3.8}
                  textAnchor="middle"
                  fontSize="11.5"
                  fontFamily="Plus Jakarta Sans, system-ui, sans-serif"
                  fontWeight="600"
                  fill={tk.isRed ? '#f87171' : '#e2e8f0'}
                >
                  {tk.rpmVal / 1000}
                </text>
              )}
            </g>
          ))}

          {/* Subtle x1000 RPM scale label */}
          <text
            x={CX}
            y={56}
            textAnchor="middle"
            fontSize="7.5"
            fontFamily="JetBrains Mono, monospace"
            fill="rgba(148,163,184,0.65)"
            letterSpacing="0.06em"
          >
            x1000 RPM
          </text>

          {/* Crisp Mechanical Orange-Red Needle (zero glow filter) */}
          <g transform={`translate(${CX} ${CY}) rotate(${rpmAngle})`}>
            <polygon points="-2.4,14 2.4,14 0.9,-76 -0.9,-76" fill="#ff541e" />
            <circle cx="0" cy="0" r="8.5" fill="#1b2028" stroke="#475569" strokeWidth="1.2" />
            <circle cx="0" cy="0" r="3.2" fill="#0f1217" />
          </g>
        </svg>

        {/* Center Lower Readout: Boxed Gear + Large Crisp Digital Speed (km/h) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[38px] flex flex-col items-center leading-none">
          <div className="flex items-center gap-2">
            <span
              data-testid="tacho-gear"
              className={`inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-[4px] border px-1 font-mono text-[12px] font-bold ${
                telemetry.gear === -1
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-300'
                  : isRedline
                    ? 'border-red-500 bg-red-600/30 text-red-200'
                    : 'border-white/25 bg-[#1b2028] text-[#ff7034]'
              }`}
            >
              {gearLabel}
            </span>
            <span
              data-testid="tacho-speed"
              className="font-mono text-[28px] sm:text-[31px] font-bold tracking-tight tabular-nums text-white"
            >
              {Math.round(speedKmh)}
            </span>
          </div>
          <span className="mt-0.5 font-mono text-[9.5px] font-medium tracking-wider text-slate-400">
            km/h
          </span>
        </div>

        {/* Authentic Lower-Dial Dashboard Indicator Strip (Turn Signals, Lights, Parking Brake, ABS, ESC) */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[14px] flex items-center justify-center gap-2">
          {/* Left Turn Signal Arrow */}
          <svg
            viewBox="0 0 12 10"
            className="h-2.5 w-3"
            aria-hidden="true"
            style={{ opacity: hazardsLit ? 1 : 0.2 }}
          >
            <polygon points="0,5 6,0.5 6,3.2 12,3.2 12,6.8 6,6.8 6,9.5" fill="#22c55e" />
          </svg>

          {/* Headlight Beam Indicator */}
          <svg
            viewBox="0 0 18 12"
            className="h-2.5 w-4"
            aria-hidden="true"
            style={{
              opacity: headlightsFull || headlightsDrl ? 1 : 0.22,
            }}
          >
            <path
              d="M9 2 C13.5 2 16 3.8 16 6 C16 8.2 13.5 10 9 10 Z"
              fill={headlightsFull ? '#3b82f6' : headlightsDrl ? '#22c55e' : '#94a3b8'}
            />
            <line
              x1="1.5"
              y1="3"
              x2="7"
              y2={headlightsFull ? '3' : '4.5'}
              stroke={headlightsFull ? '#3b82f6' : headlightsDrl ? '#22c55e' : '#94a3b8'}
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <line
              x1="1.5"
              y1="6"
              x2="7"
              y2={headlightsFull ? '6' : '7.2'}
              stroke={headlightsFull ? '#3b82f6' : headlightsDrl ? '#22c55e' : '#94a3b8'}
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            <line
              x1="1.5"
              y1="9"
              x2="7"
              y2={headlightsFull ? '9' : '10'}
              stroke={headlightsFull ? '#3b82f6' : headlightsDrl ? '#22c55e' : '#94a3b8'}
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>

          {/* Handbrake (P) */}
          <span
            className={`font-mono text-[8.5px] font-bold leading-none ${
              telemetry.handbrake ? 'text-red-500' : 'text-slate-600/60'
            }`}
          >
            (P)
          </span>

          {/* ABS */}
          <span
            className={`font-mono text-[8px] font-bold leading-none ${
              telemetry.absActive ? 'text-amber-400' : 'text-slate-600/60'
            }`}
          >
            ABS
          </span>

          {/* ESC */}
          <span
            className={`font-mono text-[8px] font-bold leading-none ${
              telemetry.tcsActive ? 'text-amber-400' : 'text-slate-600/60'
            }`}
          >
            ESC
          </span>

          {/* Right Turn Signal Arrow */}
          <svg
            viewBox="0 0 12 10"
            className="h-2.5 w-3"
            aria-hidden="true"
            style={{ opacity: hazardsLit ? 1 : 0.2 }}
          >
            <polygon points="12,5 6,0.5 6,3.2 0,3.2 0,6.8 6,6.8 6,9.5" fill="#22c55e" />
          </svg>
        </div>
      </div>

      {/* Subtle Utilitarian Throttle / Brake Input Bars Under Dial */}
      <div className="mt-1.5 flex w-[132px] items-center gap-1.5 rounded-md bg-[#111419]/82 px-2 py-1 border border-white/12">
        <div className="h-1.5 flex-1 overflow-hidden rounded-[2px] bg-white/10" title="Brake">
          <div
            className="ml-auto h-full bg-[#ef4444] transition-[width] duration-75"
            style={{ width: `${brakePct}%` }}
          />
        </div>
        <span className="h-2.5 w-px bg-white/15" aria-hidden="true" />
        <div className="h-1.5 flex-1 overflow-hidden rounded-[2px] bg-white/10" title="Throttle">
          <div
            className="h-full bg-[#22c55e] transition-[width] duration-75"
            style={{ width: `${throttlePct}%` }}
          />
        </div>
      </div>
    </aside>
  );
});

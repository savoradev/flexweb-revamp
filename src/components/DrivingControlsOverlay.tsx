import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { DrivingControls } from '../scene/softBodyPhysics';

interface DrivingControlsOverlayProps {
  isLight: boolean;
  activeControls: DrivingControls;
  onTouchControlChange: (patch: Partial<DrivingControls>) => void;
}

export const DrivingControlsOverlay: React.FC<DrivingControlsOverlayProps> = React.memo(
  ({ isLight, activeControls, onTouchControlChange }) => {
    const surfaceBg = isLight
      ? 'bg-[#f8fafc]/95 border-[#cbd5e1] text-[#0f172a]'
      : 'bg-[#10141c]/95 border-white/12 text-[#f1f5f9]';
    const btnIdle = isLight
      ? 'bg-white text-[#0f172a] border-[#cbd5e1] hover:border-[#64748b] shadow-xs'
      : 'bg-[#181e2a] text-[#f1f5f9] border-white/15 hover:border-white/35';
    const steerActive = isLight
      ? 'bg-[#0f172a] text-white border-[#0f172a] scale-[0.97]'
      : 'bg-[#f8fafc] text-[#0b0d12] border-[#f8fafc] scale-[0.97]';
    const gasActive = 'bg-[#059669] text-white border-[#059669] scale-[0.97]';
    const brakeActive = 'bg-[#dc2626] text-white border-[#dc2626] scale-[0.97]';
    const handbrakeActive = 'bg-[#ea580c] text-white border-[#ea580c] scale-[0.97]';
    const mutedLabel = isLight ? 'text-[#475569]' : 'text-[#94a3b8]';
    const gripLine = isLight ? 'bg-[#cbd5e1]' : 'bg-white/20';

    const activePointersRef = React.useRef<Record<string, Set<number>>>({});

    const bindHold = (key: string, onDown: () => void, onUp: () => void) => {
      const getSet = () => {
        let s = activePointersRef.current[key];
        if (!s) {
          s = new Set<number>();
          activePointersRef.current[key] = s;
        }
        return s;
      };
      const release = (pointerId: number) => {
        const s = getSet();
        if (s.delete(pointerId) && s.size === 0) {
          onUp();
        }
      };
      return {
        onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
          e.preventDefault();
          e.stopPropagation();
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // Ignore capture errors on synthetic/older touch browsers
          }
          const s = getSet();
          const wasEmpty = s.size === 0;
          s.add(e.pointerId);
          if (wasEmpty) onDown();
        },
        onPointerUp: (e: React.PointerEvent<HTMLButtonElement>) => {
          e.preventDefault();
          e.stopPropagation();
          release(e.pointerId);
        },
        onPointerCancel: (e: React.PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          release(e.pointerId);
        },
        onLostPointerCapture: (e: React.PointerEvent<HTMLButtonElement>) => {
          e.stopPropagation();
          release(e.pointerId);
        },
        onContextMenu: (e: React.MouseEvent<HTMLButtonElement>) => {
          e.preventDefault();
        },
      };
    };

    const steerLeftActive = activeControls.steer > 0.2;
    const steerRightActive = activeControls.steer < -0.2;
    const gasLit = activeControls.throttle > 0.1;
    const brakeLit = activeControls.brake > 0.1;
    const handbrakeLit = activeControls.handbrake;

    return (
      <>
        {/* Bottom-Left White/Theme-Matched Steering Arrows */}
        <div
          data-testid="driving-arrows"
          aria-label="On-screen steering arrows"
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto fixed bottom-4 left-4 sm:bottom-5 sm:left-5 z-10 flex items-center gap-2 rounded-2xl border p-2 shadow-xl select-none touch-none transition-colors duration-200 ${surfaceBg}`}
        >
          <button
            type="button"
            data-testid="btn-steer-left"
            aria-label="Steer Left"
            aria-pressed={steerLeftActive}
            {...bindHold(
              'left',
              () => onTouchControlChange({ steer: 1 }),
              () => onTouchControlChange({ steer: 0 })
            )}
            className={`flex h-14 w-16 flex-col items-center justify-center rounded-xl border transition-all duration-75 cursor-pointer touch-none ${
              steerLeftActive ? steerActive : btnIdle
            }`}
          >
            <ChevronLeft className="h-7 w-7 stroke-[2.5]" aria-hidden="true" />
            <span className={`text-[9px] font-semibold uppercase tracking-wider leading-none ${steerLeftActive ? 'opacity-80' : mutedLabel}`}>
              Left
            </span>
          </button>

          <button
            type="button"
            data-testid="btn-steer-right"
            aria-label="Steer Right"
            aria-pressed={steerRightActive}
            {...bindHold(
              'right',
              () => onTouchControlChange({ steer: -1 }),
              () => onTouchControlChange({ steer: 0 })
            )}
            className={`flex h-14 w-16 flex-col items-center justify-center rounded-xl border transition-all duration-75 cursor-pointer touch-none ${
              steerRightActive ? steerActive : btnIdle
            }`}
          >
            <ChevronRight className="h-7 w-7 stroke-[2.5]" aria-hidden="true" />
            <span className={`text-[9px] font-semibold uppercase tracking-wider leading-none ${steerRightActive ? 'opacity-80' : mutedLabel}`}>
              Right
            </span>
          </button>
        </div>

        {/* Bottom-Right White/Theme-Matched Handbrake, Brake & Gas Pedals */}
        <div
          data-testid="driving-pedals"
          aria-label="On-screen driving pedals"
          onPointerDown={(e) => e.stopPropagation()}
          className={`pointer-events-auto fixed bottom-4 right-4 sm:bottom-5 sm:right-5 z-10 flex items-end gap-2 rounded-2xl border p-2 shadow-xl select-none touch-none transition-colors duration-200 ${surfaceBg}`}
        >
          {/* Handbrake (P) */}
          <button
            type="button"
            data-testid="btn-handbrake"
            aria-label="Handbrake"
            aria-pressed={handbrakeLit}
            {...bindHold(
              'handbrake',
              () => onTouchControlChange({ handbrake: true }),
              () => onTouchControlChange({ handbrake: false })
            )}
            className={`flex h-14 w-11 flex-col items-center justify-center gap-0.5 rounded-xl border transition-all duration-75 cursor-pointer touch-none ${
              handbrakeLit ? handbrakeActive : btnIdle
            }`}
          >
            <span className="font-mono text-sm font-bold leading-none">P</span>
            <span className={`text-[8px] font-semibold uppercase tracking-wider leading-none ${handbrakeLit ? 'opacity-90' : mutedLabel}`}>
              Drift
            </span>
          </button>

          {/* Brake / Reverse Pedal */}
          <button
            type="button"
            data-testid="btn-brake"
            aria-label="Brake and Reverse Pedal"
            aria-pressed={brakeLit}
            {...bindHold(
              'brake',
              () => onTouchControlChange({ brake: 1 }),
              () => onTouchControlChange({ brake: 0 })
            )}
            className={`flex h-[68px] w-14 flex-col items-center justify-between rounded-xl border px-2 py-2 transition-all duration-75 cursor-pointer touch-none ${
              brakeLit ? brakeActive : btnIdle
            }`}
          >
            <div className="flex w-full flex-col gap-1">
              <span className={`h-[3px] w-full rounded-full ${brakeLit ? 'bg-white/60' : gripLine}`} />
              <span className={`h-[3px] w-full rounded-full ${brakeLit ? 'bg-white/60' : gripLine}`} />
              <span className={`h-[3px] w-full rounded-full ${brakeLit ? 'bg-white/60' : gripLine}`} />
            </div>
            <span className={`text-[9px] font-bold uppercase tracking-wider leading-none ${brakeLit ? 'text-white' : mutedLabel}`}>
              Brake
            </span>
          </button>

          {/* Gas / Accelerator Pedal */}
          <button
            type="button"
            data-testid="btn-gas"
            aria-label="Gas Accelerator Pedal"
            aria-pressed={gasLit}
            {...bindHold(
              'gas',
              () => onTouchControlChange({ throttle: 1 }),
              () => onTouchControlChange({ throttle: 0 })
            )}
            className={`flex h-[84px] w-14 flex-col items-center justify-between rounded-xl border px-2 py-2 transition-all duration-75 cursor-pointer touch-none ${
              gasLit ? gasActive : btnIdle
            }`}
          >
            <div className="flex w-full flex-col gap-1.5">
              <span className={`h-[3px] w-full rounded-full ${gasLit ? 'bg-white/60' : gripLine}`} />
              <span className={`h-[3px] w-full rounded-full ${gasLit ? 'bg-white/60' : gripLine}`} />
              <span className={`h-[3px] w-full rounded-full ${gasLit ? 'bg-white/60' : gripLine}`} />
              <span className={`h-[3px] w-full rounded-full ${gasLit ? 'bg-white/60' : gripLine}`} />
            </div>
            <span className={`text-[9px] font-bold uppercase tracking-wider leading-none ${gasLit ? 'text-white' : mutedLabel}`}>
              Gas
            </span>
          </button>
        </div>
      </>
    );
  }
);

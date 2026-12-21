import React, { useMemo } from 'react';
import { LAGO_SPEC, LAGO_TRACK, queryLagoRoad } from '../scene/lagoLayout';

interface LagoMinimapProps {
  worldX: number;
  worldZ: number;
  worldYaw: number;
}

const ZONE_SUBTITLE: Record<'bosco' | 'lakefront' | 'ridge', string> = {
  bosco: 'Bosco Verde',
  lakefront: 'Lakefront Corniche',
  ridge: 'Alpine Ridge',
};

/**
 * Minimal top-left Lago di Sera location badge & circular radar minimap
 * inspired by the alpine lakefront reference scene (zero backdrop-filter).
 */
export const LagoMinimap: React.FC<LagoMinimapProps> = React.memo(({ worldX, worldZ, worldYaw }) => {
  const roadPath = useMemo(() => {
    const pts: string[] = [];
    const step = 4;
    for (let i = 0; i < LAGO_TRACK.samples.length; i += step) {
      const s = LAGO_TRACK.samples[i];
      // SVG top-down map: +X left in Three.js -> invert X so driver-left is screen-left!
      pts.push(`${(-s.x).toFixed(1)},${(-s.z).toFixed(1)}`);
    }
    return `M ${pts.join(' L ')} Z`;
  }, []);

  const roadInfo = queryLagoRoad(worldX, worldZ);
  const subtitle = ZONE_SUBTITLE[roadInfo.zone];

  // Rotate radar world so player always points UP (heading-up GPS radar!)
  // In SVG (-x, -z), heading (+sin(yaw), +cos(yaw)) points toward (-sin(yaw), -cos(yaw)).
  // Wait: at yaw=0, forward is (0, -1) = UP! At yaw=+90deg (left), forward is (-1, 0) = LEFT.
  // Rotating the map by +yawDeg around the player brings forward cleanly to UP!
  const yawDeg = (worldYaw * 180) / Math.PI;
  const px = -worldX;
  const pz = -worldZ;

  return (
    <div
      data-testid="lago-minimap"
      className="pointer-events-none fixed left-4 top-4 z-10 flex flex-col items-start gap-1.5 select-none"
    >
      {/* Circular heading-up Alpine Radar */}
      <div className="relative h-[74px] w-[74px] overflow-hidden rounded-full border border-white/25 bg-[#121a19]/88 shadow-lg">
        <svg viewBox="-90 -90 180 180" className="h-full w-full" aria-hidden="true">
          <g transform={`rotate(${yawDeg.toFixed(1)}) translate(${(-px).toFixed(1)},${(-pz).toFixed(1)})`}>
            {/* Alpine Lake basin */}
            <ellipse
              cx={-LAGO_SPEC.lakeCenterX}
              cy={-LAGO_SPEC.lakeCenterZ}
              rx={LAGO_SPEC.lakeRadiusX * 0.92}
              ry={LAGO_SPEC.lakeRadiusZ * 0.92}
              fill="#1b4d4f"
              stroke="#3b8b87"
              strokeWidth="2.2"
              opacity="0.92"
            />
            {/* Closed Corniche Loop */}
            <path
              d={roadPath}
              fill="none"
              stroke="#0f1514"
              strokeWidth="12"
              strokeLinejoin="round"
            />
            <path
              d={roadPath}
              fill="none"
              stroke="#cbd5e1"
              strokeWidth="6.5"
              strokeLinejoin="round"
            />
          </g>
          {/* Player Heading Triangle (always pointing UP) */}
          <polygon points="0,-10 -7,8 0,4 7,8" fill="#ffffff" stroke="#0f172a" strokeWidth="1.5" />
        </svg>
      </div>

      {/* Location Title Badge cleanly below radar (zero overlap with top toolbar) */}
      <div className="flex flex-col pl-0.5 drop-shadow-[0_2px_6px_rgba(0,0,0,0.75)]">
        <span className="text-[10px] font-semibold tracking-[0.24em] text-white/95 uppercase leading-tight">
          LAGO DI SERA
        </span>
        <span className="text-[11px] font-medium tracking-wide text-amber-100/90 leading-tight">
          {subtitle}
        </span>
      </div>
    </div>
  );
});

LagoMinimap.displayName = 'LagoMinimap';

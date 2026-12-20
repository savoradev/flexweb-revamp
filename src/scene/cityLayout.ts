/**
 * Deterministic Downtown City Map Layout & Exact Physics Colliders ("Belasco Downtown")
 *
 * Pure TypeScript (zero DOM/Three.js dependencies) so both `buildCity.ts` (3D rendering)
 * and `softBodyPhysics.ts` (1000-1800 Hz node collisions + headless Node unit tests)
 * consume the EXACT same building footprints, streetlamp poles, trees, and curb heights.
 * Zero invisible walls and zero missing collisions by construction.
 */

export type BuildingStyleId =
  | 'glassBlue'
  | 'glassCharcoal'
  | 'brickWarm'
  | 'limestone'
  | 'concreteModern';

export interface CityBuildingSpec {
  id: string;
  /** Center X in meters */
  x: number;
  /** Center Z in meters */
  z: number;
  /** Width along X in meters */
  w: number;
  /** Depth along Z in meters */
  d: number;
  /** Total height in meters (above sidewalk y = CURB_HEIGHT) */
  h: number;
  style: BuildingStyleId;
  /** Optional ground-floor retail storefront plinth height (m) */
  plinthH: number;
  /** Optional upper setback tower fraction (0 = none) */
  setbackFrac: number;
  /** Optional rooftop penthouse / HVAC box */
  hasRooftopUnit: boolean;
  /** Optional rooftop spire/antenna for tall skyscrapers */
  hasAntenna: boolean;
  /** Subtle tint multiplier (hex) */
  tint: string;
}

export interface CityBlockSpec {
  bx: number;
  bz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  isPark: boolean;
}

export interface CityBoxCollider {
  kind: 'building' | 'barrier' | 'plaza';
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  height: number;
}

export interface CityPoleCollider {
  kind: 'lamp' | 'traffic' | 'tree' | 'bollard';
  x: number;
  z: number;
  r: number;
  height: number;
  /** Facing angle (radians) for visual lamp arm / traffic gantry orientation */
  yaw: number;
}

export interface CityRoadLine {
  axis: 'x' | 'z';
  coord: number;
  halfWidth: number;
  isGrandBoulevard: boolean;
}

export const CITY_SPEC = {
  /** Playable world half-extent (~600m × 600m realistic downtown center) */
  halfExtent: 296,
  /** Raised concrete sidewalk height (m) */
  curbHeight: 0.14,
  /** Width of concrete sidewalk border around each city block (m) */
  sidewalkWidth: 3.4,
  /** Road centerlines along X (7 North-South avenues) */
  avenueXs: [-240, -160, -80, 0, 80, 160, 240] as readonly number[],
  /** Road centerlines along Z (7 East-West cross streets) */
  streetZs: [-240, -160, -80, 0, 80, 160, 240] as readonly number[],
  /** Half-width of main Grand Boulevards (x = 0 and z = 0): 16m total (4 lanes) */
  grandBlvdHalfW: 8.0,
  /** Half-width of standard 2-lane city streets: 12m total */
  streetHalfW: 6.0,
  /** Default vehicle spawn on Grand Boulevard right-hand lane facing +Z (double-yellow line on left) */
  spawnX: -3.8,
  spawnZ: -12.0,
} as const;

export const CITY_ROADS: readonly CityRoadLine[] = [
  ...CITY_SPEC.avenueXs.map((x) => ({
    axis: 'z' as const,
    coord: x,
    halfWidth: x === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW,
    isGrandBoulevard: x === 0,
  })),
  ...CITY_SPEC.streetZs.map((z) => ({
    axis: 'x' as const,
    coord: z,
    halfWidth: z === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW,
    isGrandBoulevard: z === 0,
  })),
];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface CityLayoutData {
  blocks: CityBlockSpec[];
  buildings: CityBuildingSpec[];
  boxColliders: CityBoxCollider[];
  poleColliders: CityPoleCollider[];
}

function buildCityLayout(): CityLayoutData {
  const rand = mulberry32(20261220);
  const blocks: CityBlockSpec[] = [];
  const buildings: CityBuildingSpec[] = [];
  const boxColliders: CityBoxCollider[] = [];
  const poleColliders: CityPoleCollider[] = [];

  const avXs = CITY_SPEC.avenueXs;
  const stZs = CITY_SPEC.streetZs;
  const sw = CITY_SPEC.sidewalkWidth;

  const getRoadHalfW = (coord: number): number =>
    coord === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;

  // Build 6×6 = 36 downtown blocks between [-240, -160, -80, 0, 80, 160, 240]
  for (let bx = 0; bx < avXs.length - 1; bx++) {
    const minX = avXs[bx] + getRoadHalfW(avXs[bx]);
    const maxX = avXs[bx + 1] - getRoadHalfW(avXs[bx + 1]);

    for (let bz = 0; bz < stZs.length - 1; bz++) {
      const minZ = stZs[bz] + getRoadHalfW(stZs[bz]);
      const maxZ = stZs[bz + 1] - getRoadHalfW(stZs[bz + 1]);

      // Central Civic Park at (3, 3) beside the Grand Crossroads + Westside Plaza Park at (1, 2)
      const isPark = (bx === 3 && bz === 3) || (bx === 1 && bz === 2);
      blocks.push({ bx, bz, minX, maxX, minZ, maxZ, isPark });

      const innerMinX = minX + sw;
      const innerMaxX = maxX - sw;
      const innerMinZ = minZ + sw;
      const innerMaxZ = maxZ - sw;
      const innerW = innerMaxX - innerMinX;
      const innerD = innerMaxZ - innerMinZ;

      // Distance from the Grand Downtown Crossroads (0, 0) drives realistic skyline height hierarchy
      const blockCenterX = 0.5 * (minX + maxX);
      const blockCenterZ = 0.5 * (minZ + maxZ);
      const distFromCore = Math.hypot(blockCenterX, blockCenterZ);
      const isDowntownCore = distFromCore < 125;
      const isMidtown = distFromCore < 210;

      if (isPark) {
        // Central Civic Park: decorative stone fountain base in the middle + perimeter trees
        const fx = blockCenterX;
        const fz = blockCenterZ;
        boxColliders.push({
          kind: 'plaza',
          minX: fx - 4.5,
          maxX: fx + 4.5,
          minZ: fz - 4.5,
          maxZ: fz + 4.5,
          height: 1.05,
        });
        const treeCoords: [number, number][] = [
          [innerMinX + 6, innerMinZ + 6],
          [innerMaxX - 6, innerMinZ + 6],
          [innerMinX + 6, innerMaxZ - 6],
          [innerMaxX - 6, innerMaxZ - 6],
          [fx, innerMinZ + 7],
          [fx, innerMaxZ - 7],
          [innerMinX + 7, fz],
          [innerMaxX - 7, fz],
          [fx - 13, fz - 12],
          [fx + 13, fz - 12],
          [fx - 13, fz + 12],
          [fx + 13, fz + 12],
        ];
        for (const [tx, tz] of treeCoords) {
          poleColliders.push({
            kind: 'tree',
            x: tx,
            z: tz,
            r: 0.28,
            height: 7.5,
            yaw: rand() * Math.PI * 2,
          });
        }
      } else {
        // Subdivide each block into a clean 2×2 grid of distinct buildings with realistic 4.5m service alleys
        const alleyGap = 4.6;
        const splitX = innerMinX + innerW * (0.44 + rand() * 0.12);
        const splitZ = innerMinZ + innerD * (0.44 + rand() * 0.12);

        const plots: Array<{ x0: number; x1: number; z0: number; z1: number }> = [
          { x0: innerMinX, x1: splitX - alleyGap * 0.5, z0: innerMinZ, z1: splitZ - alleyGap * 0.5 },
          { x0: splitX + alleyGap * 0.5, x1: innerMaxX, z0: innerMinZ, z1: splitZ - alleyGap * 0.5 },
          { x0: innerMinX, x1: splitX - alleyGap * 0.5, z0: splitZ + alleyGap * 0.5, z1: innerMaxZ },
          { x0: splitX + alleyGap * 0.5, x1: innerMaxX, z0: splitZ + alleyGap * 0.5, z1: innerMaxZ },
        ];

        const coreStyles: BuildingStyleId[] = [
          'glassBlue',
          'glassCharcoal',
          'limestone',
          'concreteModern',
          'brickWarm',
        ];
        const midStyles: BuildingStyleId[] = [
          'brickWarm',
          'limestone',
          'concreteModern',
          'glassCharcoal',
          'glassBlue',
        ];

        const tintsByStyle: Record<BuildingStyleId, readonly string[]> = {
          glassBlue: ['#dcecff', '#c8e0f8', '#e6f1ff'],
          glassCharcoal: ['#e2e7ee', '#d4dbe4', '#ebeef2'],
          brickWarm: ['#ffffff', '#f4e6de', '#ebd8cc'],
          limestone: ['#ffffff', '#f5f0e6', '#ece6da'],
          concreteModern: ['#ffffff', '#eef1f5', '#e4e8ee'],
        };

        for (let p = 0; p < plots.length; p++) {
          const plot = plots[p];
          const margin = 0.35 + rand() * 0.65;
          const x0 = plot.x0 + margin;
          const x1 = plot.x1 - margin;
          const z0 = plot.z0 + margin;
          const z1 = plot.z1 - margin;
          const w = x1 - x0;
          const d = z1 - z0;
          if (w < 8 || d < 8) continue;

          const cx = 0.5 * (x0 + x1);
          const cz = 0.5 * (z0 + z1);
          const facesGrandBlvd = Math.abs(cx) < 46 || Math.abs(cz) < 46;
          const styles = isDowntownCore || facesGrandBlvd ? coreStyles : midStyles;
          const style = styles[Math.floor(rand() * styles.length)];

          let h: number;
          if (isDowntownCore && facesGrandBlvd && (style === 'glassBlue' || style === 'glassCharcoal')) {
            h = 46 + rand() * 42; // 46..88m iconic downtown financial skyscrapers
          } else if (isDowntownCore) {
            h = 30 + rand() * 32; // 30..62m core high-rises
          } else if (isMidtown) {
            h = 18 + rand() * 22; // 18..40m midtown commercial blocks
          } else {
            h = 11 + rand() * 16; // 11..27m outer urban ring
          }
          // Round height to 3.6m floor module so window rows align cleanly!
          const plinthH = 4.4;
          const upperFloors = Math.max(2, Math.round((h - plinthH) / 3.6));
          h = plinthH + upperFloors * 3.6;

          const palette = tintsByStyle[style];
          const tint = palette[Math.floor(rand() * palette.length)];
          const setbackFrac = h >= 36 && rand() > 0.32 ? 0.72 : 0;

          buildings.push({
            id: `b_${bx}_${bz}_${p}`,
            x: cx,
            z: cz,
            w,
            d,
            h,
            style,
            plinthH,
            setbackFrac,
            hasRooftopUnit: rand() > 0.22,
            hasAntenna: h >= 52 && rand() > 0.42,
            tint,
          });

          boxColliders.push({
            kind: 'building',
            minX: x0,
            maxX: x1,
            minZ: z0,
            maxZ: z1,
            height: h + CITY_SPEC.curbHeight,
          });
        }
      }

      // Streetlamps & street trees placed cleanly along the outer sidewalk edge (inset 0.78m from curb)
      const inset = 0.78;
      // North/South sidewalk edges (along avenues)
      for (const sideX of [minX + inset, maxX - inset]) {
        const faceYaw = sideX < blockCenterX ? -Math.PI * 0.5 : Math.PI * 0.5;
        const zMid1 = minZ + 18;
        const zMid2 = maxZ - 18;
        poleColliders.push({
          kind: 'lamp',
          x: sideX,
          z: zMid1,
          r: 0.16,
          height: 7.4,
          yaw: faceYaw,
        });
        poleColliders.push({
          kind: 'lamp',
          x: sideX,
          z: zMid2,
          r: 0.16,
          height: 7.4,
          yaw: faceYaw,
        });
        // One boulevard tree centered between the two streetlamps
        poleColliders.push({
          kind: 'tree',
          x: sideX + (sideX < blockCenterX ? 0.7 : -0.7),
          z: blockCenterZ,
          r: 0.24,
          height: 6.4,
          yaw: rand() * Math.PI * 2,
        });
      }
      // East/West sidewalk edges (along cross streets) — 1 centered lamp per edge
      for (const sideZ of [minZ + inset, maxZ - inset]) {
        const faceYaw = sideZ < blockCenterZ ? Math.PI : 0;
        poleColliders.push({
          kind: 'lamp',
          x: blockCenterX,
          z: sideZ,
          r: 0.16,
          height: 7.4,
          yaw: faceYaw,
        });
      }
    }
  }

  // Traffic light poles at the 25 main downtown intersections ([-160, -80, 0, 80, 160]^2)
  const mainCoords = [-160, -80, 0, 80, 160];
  for (const ix of mainCoords) {
    const hwX = ix === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
    for (const iz of mainCoords) {
      const hwZ = iz === 0 ? CITY_SPEC.grandBlvdHalfW : CITY_SPEC.streetHalfW;
      // Two diagonal traffic signal masts per intersection (clean, uncluttered, realistic!)
      poleColliders.push({
        kind: 'traffic',
        x: ix + hwX + 0.9,
        z: iz + hwZ + 0.9,
        r: 0.19,
        height: 6.8,
        yaw: Math.PI,
      });
      poleColliders.push({
        kind: 'traffic',
        x: ix - hwX - 0.9,
        z: iz - hwZ - 0.9,
        r: 0.19,
        height: 6.8,
        yaw: 0,
      });
    }
  }

  // Perimeter Concrete Highway Jersey Barriers around the 440m × 440m city boundary
  const H = CITY_SPEC.halfExtent;
  const barThick = 1.2;
  const barHeight = 1.35;
  boxColliders.push(
    { kind: 'barrier', minX: -H - barThick, maxX: H + barThick, minZ: H, maxZ: H + barThick, height: barHeight },
    { kind: 'barrier', minX: -H - barThick, maxX: H + barThick, minZ: -H - barThick, maxZ: -H, height: barHeight },
    { kind: 'barrier', minX: H, maxX: H + barThick, minZ: -H, maxZ: H, height: barHeight },
    { kind: 'barrier', minX: -H - barThick, maxX: -H, minZ: -H, maxZ: H, height: barHeight }
  );

  return { blocks, buildings, boxColliders, poleColliders };
}

export const CITY_LAYOUT: CityLayoutData = buildCityLayout();

/**
 * Exact drivable ground elevation on the City Map (0.0m on asphalt roads, smooth
 * 0.14m raised concrete curb ramp onto sidewalks).
 */
export function sampleCityGroundHeight(x: number, z: number): number {
  const blocks = CITY_LAYOUT.blocks;
  const ramp = 0.28;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ) {
      const edgeDist = Math.min(x - b.minX, b.maxX - x, z - b.minZ, b.maxZ - z);
      if (edgeDist >= ramp) return CITY_SPEC.curbHeight;
      const t = edgeDist / ramp;
      return CITY_SPEC.curbHeight * t * t * (3 - 2 * t);
    }
  }
  return 0;
}

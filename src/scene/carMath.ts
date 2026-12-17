import { BMW_DIMS } from './carConfig';

export interface SamplePoint {
  z: number;
  v: number;
}

export interface Vec3Pt {
  x: number;
  y: number;
  z: number;
}

export interface LoftGridData {
  positions: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Monotone-safe Fritsch-Carlson cubic Hermite spline sampler so automotive profiles stay taut
 * with zero overshoot or waviness between stations.
 */
export function sampleProfile(stations: readonly SamplePoint[], z: number): number {
  const n = stations.length;
  if (n === 0) return 0;
  if (n === 1) return stations[0].v;

  const asc = stations[0].z <= stations[n - 1].z;
  const get = (idx: number) => stations[asc ? idx : n - 1 - idx];

  if (z <= get(0).z) return get(0).v;
  if (z >= get(n - 1).z) return get(n - 1).v;

  let i = 0;
  while (i < n - 2 && z > get(i + 1).z) i++;

  const p0 = get(Math.max(0, i - 1));
  const p1 = get(i);
  const p2 = get(i + 1);
  const p3 = get(Math.min(n - 1, i + 2));

  const dz = p2.z - p1.z;
  if (Math.abs(dz) < 1e-6) return p1.v;

  const t = (z - p1.z) / dz;
  const sec = (p2.v - p1.v) / dz;

  let m1 =
    i === 0
      ? sec
      : 0.5 * (sec + (p1.v - p0.v) / Math.max(1e-6, p1.z - p0.z));
  let m2 =
    i + 1 === n - 1
      ? sec
      : 0.5 * ((p3.v - p2.v) / Math.max(1e-6, p3.z - p2.z) + sec);

  // Fritsch-Carlson monotonicity clamp prevents any bulge/oscillation on taut sheet metal
  if (Math.abs(sec) < 1e-6) {
    m1 = 0;
    m2 = 0;
  } else {
    const a = m1 / sec;
    const b = m2 / sec;
    if (a < 0) m1 = 0;
    if (b < 0) m2 = 0;
    const mag = a * a + b * b;
    if (mag > 9) {
      const tau = 3 / Math.sqrt(mag);
      m1 = tau * a * sec;
      m2 = tau * b * sec;
    }
  }

  const t2 = t * t;
  const t3 = t2 * t;
  return (
    (2 * t3 - 3 * t2 + 1) * p1.v +
    (t3 - 2 * t2 + t) * dz * m1 +
    (-2 * t3 + 3 * t2) * p2.v +
    (t3 - t2) * dz * m2
  );
}

// ============================================================================
// 2024 BMW M4 COMPETITION (G82) EXACT MASTER LONGITUDINAL PROFILES
// Length: 4.794m (-2.397 to +2.397) | Width: 1.887m (±0.9435) | Height: 1.393m
// ============================================================================

/** Lowered taut G82 beltline sweeping smoothly from headlights into muscular rear haunch and down into curved tail */
export const BELTLINE_Y_STATIONS: readonly SamplePoint[] = [
  { z: -2.397, v: 0.848 }, // lower, wider athletic rear deck corner (no high boxy slab!)
  { z: -2.14, v: 0.868 }, // smooth wrap around rear quarter corner
  { z: -1.78, v: 0.884 }, // muscular rear haunch crest behind rear wheel
  { z: -1.28, v: 0.880 }, // haunch shoulder over 20" rear wheel
  { z: -0.62, v: 0.838 }, // rear of coupe door (B-pillar belt)
  { z: 0.05, v: 0.816 }, // lowered deep-bodied mid-door beltline
  { z: 0.58, v: 0.806 }, // cab-backward A-pillar cowl base (long hood!)
  { z: 1.08, v: 0.804 }, // taut front fender peak behind front wheel
  { z: 1.527, v: 0.788 }, // front fender arch crown over 19" wheel
  { z: 1.98, v: 0.712 }, // swept fender toward LCI headlights
  { z: 2.26, v: 0.640 }, // headlight eyebrow
  { z: 2.397, v: 0.590 }, // low shark-nose leading tip
];

/** Centerline height of the long power-dome hood (front) and short green ducktail decklid (rear) */
export const DECK_CENTER_Y_STATIONS: readonly SamplePoint[] = [
  { z: -2.397, v: 0.878 }, // taut ducktail crown (lowered ~60mm so rear reads wide & planted!)
  { z: -2.26, v: 0.896 }, // integrated ducktail kick crest
  { z: -1.84, v: 0.876 }, // base of fastback rear glass
  { z: 0.56, v: 0.822 }, // cab-backward windshield cowl base
  { z: 1.18, v: 0.822 }, // long flat-topped hood power-dome
  { z: 1.76, v: 0.774 }, // hood slope ahead of front axle
  { z: 2.18, v: 0.676 }, // nose crest at BMW roundel
  { z: 2.397, v: 0.614 }, // kidney grille upper bridge
];

/** Bottom body rocker/bumper clearance (0.120m ground clearance, sweeping cleanly up into rear diffuser) */
export const ROCKER_BOTTOM_Y_STATIONS: readonly SamplePoint[] = [
  { z: -2.397, v: 0.268 }, // rear diffuser lower outlet
  { z: -2.14, v: 0.214 }, // clean curved upward rear bumper sweep (no vertical rear cliff!)
  { z: -1.78, v: 0.156 }, // behind rear wheel
  { z: -0.92, v: 0.122 }, // rear side sill
  { z: 0.0, v: 0.120 }, // exact 120mm ground clearance
  { z: 1.05, v: 0.122 }, // front side sill
  { z: 1.92, v: 0.130 }, // ahead of front wheel
  { z: 2.28, v: 0.136 }, // front bumper lower edge
  { z: 2.397, v: 0.158 }, // front splitter leading edge
];

/** Plan-view base half-width with muscular rear haunch swell & continuous curved rear wrap-around */
export const HALF_WIDTH_STATIONS: readonly SamplePoint[] = [
  { z: -2.397, v: 0.490 }, // gracefully curved rear center
  { z: -2.28, v: 0.740 }, // smooth continuous rear bumper corner wrap
  { z: -2.06, v: 0.846 }, // seamless rear quarter-to-bumper wrap transition
  { z: -1.76, v: 0.892 }, // convex rear haunch flowing cleanly into bumper
  { z: -1.33, v: 0.908 }, // muscular flared widebody rear haunch over 20" wheel
  { z: -0.78, v: 0.858 }, // aggressive Coke-bottle waist tuck behind door
  { z: -0.14, v: 0.838 }, // taut sculpted concave door waist
  { z: 0.48, v: 0.852 }, // front of door
  { z: 1.06, v: 0.884 }, // front fender swell
  { z: 1.527, v: 0.912 }, // flared widebody front fender flush with 275/35 R19 tire
  { z: 1.92, v: 0.838 }, // tapered sporty front bumper shoulder revealing wide 275mm front tires
  { z: 2.18, v: 0.764 }, // swept front bumper corner
  { z: 2.33, v: 0.628 }, // smooth rounded nose wrap
  { z: 2.397, v: 0.455 }, // front kidney nose center
];

/** Cab-backward, visually shorter G82 coupe roofline (long hood in front, compact greenhouse, short green deck behind!) */
export const ROOF_CENTER_Y_STATIONS: readonly SamplePoint[] = [
  { z: -1.84, v: 0.876 }, // base of fastback rear glass
  { z: -1.42, v: 1.102 }, // sleek fastback rear window slope
  { z: -1.04, v: 1.268 }, // compact rear carbon roof trailing edge
  { z: -0.62, v: 1.320 }, // low compact coupe roof apex shifted cab-backward!
  { z: -0.28, v: 1.278 }, // strongly raked windshield header shifted rearward
  { z: 0.56, v: 0.822 }, // cab-backward windshield cowl base
];

/** Narrow coupe greenhouse roof half-width (dramatic tumblehome: wide haunches vs compact cabin!) */
export const ROOF_HALF_WIDTH_STATIONS: readonly SamplePoint[] = [
  { z: -1.84, v: 0.650 },
  { z: -1.42, v: 0.588 },
  { z: -1.04, v: 0.542 },
  { z: -0.62, v: 0.538 },
  { z: -0.28, v: 0.556 },
  { z: 0.56, v: 0.712 },
];

/**
 * Exact plan-view front nose curve Z(u) for lateral u in [-1, 1].
 * Wraps smoothly from +2.397 nose tip back to +2.05 at front fender corner.
 */
export function frontNoseZ(u: number): number {
  const a = clamp(Math.abs(u), 0, 1);
  return 2.397 - Math.pow(a, 2.05) * 0.347;
}

/**
 * Smooth continuous wrap-around rear tail curve Z(u) for lateral u in [-1, 1].
 * Curves smoothly from center (-2.397) forward to rear quarter corner (-2.06) with zero vertical corner wall!
 */
export function rearTailZ(u: number): number {
  const a = clamp(Math.abs(u), 0, 1);
  return -2.397 + Math.pow(a, 2.15) * 0.337;
}

/**
 * Wheel arch cutout height along the car flank. Closely follows the exact 19" front / 20" rear tires
 * with a tight M-sport arch gap.
 */
export function wheelArchBottomY(z: number, baseBottomY: number): number {
  let y = baseBottomY;
  const arches = [
    { cz: BMW_DIMS.frontAxleZ, cy: BMW_DIMS.frontWheelRadius, r: BMW_DIMS.frontArchRadius },
    { cz: BMW_DIMS.rearAxleZ, cy: BMW_DIMS.rearWheelRadius, r: BMW_DIMS.rearArchRadius },
  ];
  for (const arch of arches) {
    const dz = Math.abs(z - arch.cz);
    if (dz < arch.r) {
      const archY = arch.cy + Math.sqrt(Math.max(0, arch.r * arch.r - dz * dz));
      y = Math.max(y, archY);
    }
  }
  return y;
}

/**
 * Muscular convex widebody wheel-arch flares & rear quarter haunch swell flowing cleanly into the rear bumper.
 */
export function fenderFlareBulge(z: number): number {
  const df = (z - BMW_DIMS.frontAxleZ) / 0.44;
  const dr = (z - (BMW_DIMS.rearAxleZ - 0.06)) / 0.56;
  return Math.exp(-df * df) * 0.032 + Math.exp(-dr * dr) * 0.056;
}

/**
 * Deep sculpted BMW G82 concave lower-door channel sweeping from front fender behind front wheel
 * cleanly into the muscular convex rear haunch (eliminates flat slab door completely!).
 */
export function doorScallopInset(z: number): number {
  const center = 0.02;
  const halfSpan = 0.88;
  const u = (z - center) / halfSpan;
  if (Math.abs(u) >= 1) return 0;
  const c = Math.cos(u * Math.PI * 0.5);
  return c * c * 0.082;
}

/**
 * Evaluates a point on one side flank of the G82 lower body (side = +1 left, -1 right),
 * v in [0, 1] from bottom sill/arch edge to upper beltline shoulder edge.
 */
export function sampleBodyFlankPoint(
  z: number,
  v: number,
  side: 1 | -1,
  withArchCutout = true
): Vec3Pt {
  const baseBottom = sampleProfile(ROCKER_BOTTOM_Y_STATIONS, z);
  const bottomY = withArchCutout ? wheelArchBottomY(z, baseBottom) : baseBottom;
  const beltY = sampleProfile(BELTLINE_Y_STATIONS, z);
  const maxW = sampleProfile(HALF_WIDTH_STATIONS, z);

  const flare = fenderFlareBulge(z);
  const scallop = doorScallopInset(z);

  const y = bottomY + (beltY - bottomY) * Math.pow(v, 0.94);

  // Evaluate ALL lateral body sculpting from UNWARPED height h in [0, 1]
  const h = clamp((y - baseBottom) / Math.max(0.05, beltY - baseBottom), 0, 1);

  // Crisp rising character line running continuously from headlight (h=0.70) through door handle (h=0.75) into taillight (h=0.79)!
  const tRear = clamp((1.95 - z) / (1.95 - -2.05), 0, 1);
  const charLineH = 0.70 + tRear * 0.085;

  // Lower rocker skirt kick-out right above the sill bottom tuck
  const bottomTuck = (1 - smoothstep(0.0, 0.13, h)) * 0.046;
  const rockerBlade = Math.exp(-Math.pow((h - 0.13) / 0.065, 2)) * 0.032;
  // Razor-crisp BMW upper character crease catching clean horizontal studio light break
  const creaseBump = Math.exp(-Math.pow((h - charLineH) / 0.048, 2)) * 0.032;
  // Taut concave shadow channel directly beneath the character line
  const upperShadowGroove = Math.exp(-Math.pow((h - (charLineH - 0.12)) / 0.085, 2)) * 0.022;
  // Muscular convex belly + widebody wheel-arch/rear-haunch flare
  const midCurve = Math.sin(h * Math.PI) * (0.018 + flare);
  // Deep sculpted concave lower-door undercut above the side skirt
  const scallopMask = smoothstep(0.16, 0.27, h) * (1 - smoothstep(0.46, 0.65, h));
  // Smooth top shoulder roll-in toward narrow coupe greenhouse tumblehome
  const topRollIn = smoothstep(0.80, 1.0, h) * 0.088;

  const halfW = Math.max(
    0.12,
    maxW -
      bottomTuck +
      rockerBlade +
      midCurve +
      creaseBump -
      upperShadowGroove -
      scallop * scallopMask -
      topRollIn
  );

  return { x: side * halfW, y, z };
}

/**
 * Computes exact analytical Class-A surface normal on the unwarped flank surface at (z, y),
 * eliminating triangle-stretching shading crimps around circular wheel-arch cutouts!
 */
export function sampleFlankNormal(z: number, y: number, side: 1 | -1): Vec3Pt {
  const evalX = (zz: number, yy: number): number => {
    const baseBottom = sampleProfile(ROCKER_BOTTOM_Y_STATIONS, zz);
    const beltY = sampleProfile(BELTLINE_Y_STATIONS, zz);
    const maxW = sampleProfile(HALF_WIDTH_STATIONS, zz);
    const flare = fenderFlareBulge(zz);
    const scallop = doorScallopInset(zz);
    const h = clamp((yy - baseBottom) / Math.max(0.05, beltY - baseBottom), 0, 1);

    const tRear = clamp((1.95 - zz) / (1.95 - -2.05), 0, 1);
    const charLineH = 0.70 + tRear * 0.085;

    const bottomTuck = (1 - smoothstep(0.0, 0.13, h)) * 0.046;
    const rockerBlade = Math.exp(-Math.pow((h - 0.13) / 0.065, 2)) * 0.032;
    const creaseBump = Math.exp(-Math.pow((h - charLineH) / 0.048, 2)) * 0.032;
    const upperShadowGroove = Math.exp(-Math.pow((h - (charLineH - 0.12)) / 0.085, 2)) * 0.022;
    const midCurve = Math.sin(h * Math.PI) * (0.018 + flare);
    const scallopMask = smoothstep(0.16, 0.27, h) * (1 - smoothstep(0.46, 0.65, h));
    const topRollIn = smoothstep(0.80, 1.0, h) * 0.088;

    const halfW = Math.max(
      0.12,
      maxW -
        bottomTuck +
        rockerBlade +
        midCurve +
        creaseBump -
        upperShadowGroove -
        scallop * scallopMask -
        topRollIn
    );
    return side * halfW;
  };

  const eps = 0.004;
  const dxdz = (evalX(z + eps, y) - evalX(z - eps, y)) / (2 * eps);
  const dxdy = (evalX(z, y + eps) - evalX(z, y - eps)) / (2 * eps);

  const nx = side;
  const ny = -side * dxdy;
  const nz = -side * dxdz;
  const len = Math.hypot(nx, ny, nz) || 1;
  return { x: nx / len, y: ny / len, z: nz / len };
}

/**
 * Evaluates a point on the long, taut BMW M4 G82 Power-Dome Hood (z from 0.56 to frontNoseZ(u)).
 * Tight, clean stamped aluminum surfacing: flatter central power dome, two crisp crease lines
 * running cleanly from the kidney grilles back toward the A-pillars, and clean fender peaks over headlights!
 */
export function sampleHoodPoint(z: number, u: number): Vec3Pt {
  const absU = Math.abs(u);
  const cz = Math.min(z, frontNoseZ(u));
  const edgePt = sampleBodyFlankPoint(cz, 1.0, 1, false);
  const centerY = sampleProfile(DECK_CENTER_Y_STATIONS, cz);

  // Taut low-curvature cross-section (flatter modern stamped hood, not bulbous/melted!)
  const crown = 1 - Math.pow(absU, 2.65);
  let y = edgePt.y + (centerY - edgePt.y) * crown;

  const longitudinalMask = smoothstep(0.60, 0.82, cz) * (1 - smoothstep(2.16, 2.36, cz));
  const tFront = clamp((cz - 0.56) / (2.34 - 0.56), 0, 1);

  // 1. Taut, flatter central power dome plateau (clean flat center crown, crisp beveled edges!)
  const domeEdgeU = 0.44 - tFront * 0.16;
  const domePlateau = (1 - smoothstep(domeEdgeU - 0.035, domeEdgeU + 0.035, absU)) * 0.018;

  // 2. Two crisp BMW M4 character crease lines running straight from kidney outer tops to A-pillar base!
  const creaseU = 0.47 - tFront * 0.19;
  const sharpCrease = Math.exp(-Math.pow((absU - creaseU) / 0.032, 2)) * 0.011;

  // 3. Clean taut fender shoulder peaks rising subtly over the headlights & front wheel arches
  const fenderPeakU = 0.84 - tFront * 0.04;
  const fenderPeak =
    Math.exp(-Math.pow((absU - fenderPeakU) / 0.095, 2)) *
    smoothstep(0.95, 1.38, cz) *
    (1 - smoothstep(2.08, 2.30, cz)) *
    0.012;

  // 4. Subtle, crisp stamped G82 twin kidney-flow scallops (restrained so hood never looks melted!)
  const indentZ = smoothstep(1.48, 1.72, cz) * (1 - smoothstep(2.14, 2.30, cz));
  const indentCenterU = 0.19 - tFront * 0.025;
  const twinIndent = Math.exp(-Math.pow((absU - indentCenterU) / 0.058, 2)) * 0.010;

  y += longitudinalMask * (domePlateau + sharpCrease) + fenderPeak - indentZ * twinIndent;

  return {
    x: u * edgePt.x,
    y,
    z: cz,
  };
}

/**
 * Evaluates a point on the short body-color green rear decklid with integrated sculpted ducktail kick
 * (z from rearTailZ(u) to -1.84).
 */
export function sampleTrunkPoint(z: number, u: number): Vec3Pt {
  const absU = Math.abs(u);
  const cz = Math.max(z, rearTailZ(u));
  const edgePt = sampleBodyFlankPoint(cz, 1.0, 1, false);
  const centerY = sampleProfile(DECK_CENTER_Y_STATIONS, cz);

  const crown = 1 - Math.pow(absU, 2.5);
  let y = edgePt.y + (centerY - edgePt.y) * crown;

  // Authentic integrated body-color sculpted G82 ducktail lip along the curved trailing edge
  const tailDist = cz - rearTailZ(u); // 0 at trailing edge
  const duckKick = Math.exp(-Math.pow(tailDist / 0.13, 2)) * (1 - Math.pow(absU, 2.6)) * 0.018;
  y += duckKick;

  return {
    x: u * edgePt.x,
    y,
    z: cz,
  };
}

/**
 * Evaluates a point on the curved, wrap-around Front Bumper Fascia (u in [-1, 1], v in [0, 1]).
 * Smoothly wraps from left front fender corner (u = +1, z = 2.05) around the nose (u = 0, z = 2.397)
 * to right front fender corner (u = -1, z = 2.05) with exact C¹ continuity to sampleBodyFlankPoint!
 */
export function sampleFrontBumperPoint(u: number, v: number): Vec3Pt {
  const absU = Math.abs(u);
  const side: 1 | -1 = u >= 0 ? 1 : -1;
  const zTop = frontNoseZ(u);

  const cornerFlank = sampleBodyFlankPoint(frontNoseZ(1.0), v, side, false);
  const topPt = sampleHoodPoint(zTop, u);
  const bottomY = sampleProfile(ROCKER_BOTTOM_Y_STATIONS, zTop);

  const flankWAtZTop = sampleBodyFlankPoint(zTop, v, 1, false).x;
  const x = u * flankWAtZTop * (1 - Math.pow(absU, 4)) + side * Math.abs(cornerFlank.x) * Math.pow(absU, 4) * absU;
  const y = bottomY + (topPt.y - bottomY) * Math.pow(v, 0.94);

  const centerFactor = 1 - Math.pow(absU, 2.3);
  const sharkProfile =
    (Math.sin(v * Math.PI) * 0.040 - (1 - smoothstep(0.0, 0.20, v)) * 0.036) * centerFactor;

  const kidneyRecess =
    (1 - smoothstep(0.34, 0.41, absU)) *
    smoothstep(0.02, 0.08, v) *
    (1 - smoothstep(0.92, 0.98, v)) *
    0.074;

  const hlVBot = 0.67 + clamp((absU - 0.36) / 0.50, 0, 1) * 0.07;
  const hlVTop = 0.82 + clamp((absU - 0.36) / 0.50, 0, 1) * 0.09;
  const headlightRecess =
    smoothstep(0.35, 0.41, absU) *
    (1 - smoothstep(0.84, 0.90, absU)) *
    smoothstep(hlVBot - 0.03, hlVBot + 0.03, v) *
    (1 - smoothstep(hlVTop - 0.03, hlVTop + 0.03, v)) *
    0.068;

  const intakeRecess =
    smoothstep(0.45, 0.51, absU) *
    (1 - smoothstep(0.76, 0.83, absU)) *
    smoothstep(0.10, 0.18, v) *
    (1 - smoothstep(0.42, 0.50, v)) *
    0.068;

  const fangBulge =
    Math.exp(-Math.pow((absU - 0.40) / 0.045, 2)) *
    smoothstep(0.06, 0.16, v) *
    (1 - smoothstep(0.54, 0.66, v)) *
    0.022;

  const z = zTop + sharkProfile + fangBulge - kidneyRecess - headlightRecess - intakeRecess;
  return { x, y, z };
}

/**
 * Evaluates a point on the curved, sculpted G82 Rear Bumper & Trunk Fascia (u in [-1, 1], v in [0, 1]).
 * Curves strongly in BOTH plan view AND vertical section (athletic S-curve!), with crisp horizontal
 * sculpture creases, chamfered dead-center license plate cove, recessed taillight pockets, and corner vents!
 */
export function sampleRearBumperPoint(u: number, v: number): Vec3Pt {
  const absU = Math.abs(u);
  const side: 1 | -1 = u >= 0 ? 1 : -1;
  const zTop = rearTailZ(u);

  const cornerFlank = sampleBodyFlankPoint(rearTailZ(1.0), v, side, false);
  const topPt = sampleTrunkPoint(zTop, u);
  const bottomY = sampleProfile(ROCKER_BOTTOM_Y_STATIONS, zTop);

  const flankWAtZTop = sampleBodyFlankPoint(zTop, v, 1, false).x;
  const x = u * flankWAtZTop * (1 - Math.pow(absU, 4)) + side * Math.abs(cornerFlank.x) * Math.pow(absU, 4) * absU;
  const y = bottomY + (topPt.y - bottomY) * Math.pow(v, 0.94);

  // Strong 3D S-curve vertical section + wrap-around plan curvature (zero flat vertical rear slab!)
  const centerFactor = 1 - Math.pow(absU, 2.2);
  // Crisp ducktail overhang at top (v -> 1) above sculpted concave upper trunk cove (v ~ 0.80)
  const upperCove = Math.exp(-Math.pow((v - 0.80) / 0.12, 2)) * 0.044;
  // Smooth horizontal bumper shoulder step & sculpture ledge wrapping all the way around corners!
  const shoulderShelf = -Math.exp(-Math.pow((v - 0.65) / 0.085, 2)) * 0.024 * (1 - Math.pow(absU, 3.0));
  // Lower horizontal bumper character ridge spanning under plate recess into corner vents
  const lowerCrease = -Math.exp(-Math.pow((v - 0.39) / 0.090, 2)) * 0.032 * (1 - Math.pow(absU, 2.8));
  // Deep sculptural inward undercut into the arched bladed M carbon rear diffuser
  const diffuserTuck = (1 - smoothstep(0.0, 0.34, v)) * 0.142;

  // 100% Symmetric 3D recessed pockets for the wrap-around L-shaped LED taillights (au = 0.34..0.98)
  const tlRecess =
    smoothstep(0.32, 0.37, absU) *
    (1 - smoothstep(0.95, 1.0, absU)) *
    smoothstep(0.71, 0.75, v) *
    (1 - smoothstep(0.84, 0.88, v)) *
    0.045;

  // Taut, crisp dead-center trapezoidal license-plate cove (strictly symmetric around x = 0!)
  const plateHalfU = 0.295 + (v - 0.54) * 0.13;
  const platePocket =
    (1 - smoothstep(plateHalfU - 0.035, plateHalfU + 0.03, absU)) *
    smoothstep(0.43, 0.48, v) *
    (1 - smoothstep(0.62, 0.67, v)) *
    0.052;

  // Sculpted vertical outer corner aero channels housing the vertical red reflectors
  const cornerVent =
    smoothstep(0.76, 0.82, absU) *
    (1 - smoothstep(0.91, 0.96, absU)) *
    smoothstep(0.28, 0.34, v) *
    (1 - smoothstep(0.55, 0.61, v)) *
    0.030;

  const z =
    zTop +
    (upperCove + diffuserTuck) * centerFactor +
    shoulderShelf +
    lowerCrease +
    tlRecess +
    platePocket +
    cornerVent;
  return { x, y, z };
}

/**
 * Evaluates a point on the low, sculpted BMW M4 Carbon Double-Bubble Roof panel.
 */
export function sampleRoofPoint(z: number, u: number): Vec3Pt {
  const absU = Math.abs(u);
  const centerY = sampleProfile(ROOF_CENTER_Y_STATIONS, z);
  const halfW = sampleProfile(ROOF_HALF_WIDTH_STATIONS, z);

  // Sleek lateral arch crown
  let y = centerY - Math.pow(absU, 2.2) * 0.042;

  // Authentic M4 longitudinal carbon roof aero channels (subtle double-bubble contour)
  const mask = smoothstep(-1.04, -0.80, z) * (1 - smoothstep(-0.36, -0.24, z));
  const centerDip = Math.exp(-Math.pow(absU / 0.24, 2)) * 0.010;
  const bubbleCrest = Math.exp(-Math.pow((absU - 0.52) / 0.18, 2)) * 0.005;
  y += mask * (bubbleCrest - centerDip);

  return { x: u * halfW, y, z };
}

/**
 * Builds an indexed triangle grid from an (rows x cols) parametric surface sampler.
 */
export function buildGridBuffers(
  rows: number,
  cols: number,
  sampleFn: (r: number, c: number) => Vec3Pt,
  flipWinding = false
): LoftGridData {
  const vertexCount = rows * cols;
  const positions = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);

  for (let r = 0; r < rows; r++) {
    const rv = rows > 1 ? r / (rows - 1) : 0;
    for (let c = 0; c < cols; c++) {
      const cv = cols > 1 ? c / (cols - 1) : 0;
      const pt = sampleFn(r, c);
      const idx = r * cols + c;
      positions[idx * 3] = pt.x;
      positions[idx * 3 + 1] = pt.y;
      positions[idx * 3 + 2] = pt.z;
      uvs[idx * 2] = rv;
      uvs[idx * 2 + 1] = cv;
    }
  }

  const quadCount = (rows - 1) * (cols - 1);
  const indices = new Uint32Array(quadCount * 6);
  let ptr = 0;

  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = (r + 1) * cols + c;
      const d = r * cols + (c + 1);
      const e = (r + 1) * cols + (c + 1);

      if (!flipWinding) {
        indices[ptr++] = a;
        indices[ptr++] = b;
        indices[ptr++] = d;
        indices[ptr++] = b;
        indices[ptr++] = e;
        indices[ptr++] = d;
      } else {
        indices[ptr++] = a;
        indices[ptr++] = d;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = d;
        indices[ptr++] = e;
      }
    }
  }

  return {
    positions,
    uvs,
    indices,
    vertexCount,
    triangleCount: quadCount * 2,
  };
}

export function dampValue(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * Math.max(0, dt)));
}

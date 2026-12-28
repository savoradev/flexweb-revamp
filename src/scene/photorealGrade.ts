/**
 * DRFT photoreal grade parameters (Hugo, 2026-12-26: the @drft_realism
 * channel is a GRAPHICS reference — Assetto Corsa + PP filter photo look,
 * not drift). Pure values consumed by the existing grade pass; no new
 * fullscreen pass, bloom threshold 1.35 untouched.
 *
 * Signature by condition:
 * - clear day: cold desaturated teal shadows, sky a touch hot, decor
 *   desaturated while saturated paint is protected in the shader.
 * - rain: strongest teal/photo, wet mirror does the rest in the road
 *   shaders.
 * - Lago daylight is frank daylight (same neutral day grade as Grid;
 *   the old permanent blue-hour amber read as dusk on Mac).
 * - dusk/night: lifted readable blue blacks + warm light halos.
 * - snow: gentlest, the white world must not grey out.
 */
export interface PhotorealGradeParams {
  /** 0..1 overall photo split-tone amount. */
  photo: number;
  /** Decor saturation (paint protected by chroma in shader). */
  saturation: number;
  /** 0..1 amber highlight / sunset warmth. */
  warm: number;
  /** 0..1 lifted readable night blacks. */
  night: number;
  /** Film grain amplitude (display space). */
  grain: number;
}

export function photorealGradeParams(
  studio: string,
  weather: string,
  mapMode: string
): PhotorealGradeParams {
  const isDay = studio === 'daylight';
  const isDusk = studio === 'dark';
  const isRain = weather === 'rain';
  const isSnow = weather === 'snow';
  void mapMode; // Lago day = normal daylight grade, no blue-hour special

  const photo = isRain
    ? isDay
      ? 0.92
      : 1.0
    : isSnow
      ? isDay
        ? 0.45
        : 0.6
      : isDay
        ? 0.68
        : 0.8;
  const saturation = isRain ? 0.8 : isSnow ? 0.85 : 0.9;
  const warm = isRain || isSnow
    ? 0.08
    : isDusk
        ? 0.78
        : isDay
          ? 0.22
          : 0.3;
  const night = isDay ? 0 : isDusk ? 0.55 : 1.0;
  const grain = isDay ? 0.0022 : 0.0034;
  return { photo, saturation, warm, night, grain };
}

/** Local-contrast (clarity) amount per quality tier; low = no composer. */
export function clarityForQuality(
  quality: string,
  isSoftwareGl: boolean
): number {
  if (quality === 'low') return 0;
  if (isSoftwareGl) return 0.1;
  if (quality === 'medium') return 0.07;
  if (quality === 'ultra') return 0.19;
  if (quality === 'high') return 0.16;
  return 0.12; // auto
}

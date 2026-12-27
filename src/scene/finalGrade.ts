import * as THREE from 'three';

export type GradeToneMapping = 'aces' | 'agx';

/**
 * User-tunable single-pass final grade applied AFTER bloom and tone mapping
 * (ACES Filmic or AgX over a linear HalfFloat HDR render target).
 */
export interface FinalGradeConfig {
  enabled: boolean;
  toneMapping: GradeToneMapping;
  /** Renderer tone-mapping exposure (0.60 .. 1.60). */
  exposure: number;
  /** Shadow push toward teal (0.0 .. 1.0). */
  shadowTeal: number;
  /** Highlight push toward warm orange (0.0 .. 1.0). */
  highlightWarm: number;
  /** Contrast multiplier around the 0.34 pivot (0.85 .. 1.35). */
  contrast: number;
  /** Light edge vignette amount (0.0 .. 1.0). */
  vignette: number;
  /** Very fine animated film grain amount (0.0 .. 1.0). */
  grain: number;
}

export type FinalGradeSliderKey =
  | 'exposure'
  | 'shadowTeal'
  | 'highlightWarm'
  | 'contrast'
  | 'vignette'
  | 'grain';

export interface FinalGradeSliderMeta {
  key: FinalGradeSliderKey;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
}

export const FINAL_GRADE_TOGGLE_KEY = 'k';

export const DEFAULT_FINAL_GRADE: FinalGradeConfig = {
  enabled: true,
  toneMapping: 'aces',
  exposure: 1.06,
  shadowTeal: 0.45,
  highlightWarm: 0.45,
  contrast: 1.12,
  vignette: 0.28,
  grain: 0.22,
};

export const FINAL_GRADE_SLIDERS: readonly FinalGradeSliderMeta[] = [
  {
    key: 'exposure',
    label: 'Exposure',
    min: 0.6,
    max: 1.6,
    step: 0.01,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'shadowTeal',
    label: 'Shadow Teal',
    min: 0,
    max: 1,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'highlightWarm',
    label: 'Highlight Warm',
    min: 0,
    max: 1,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'contrast',
    label: 'Contrast',
    min: 0.85,
    max: 1.35,
    step: 0.01,
    format: (v) => v.toFixed(2),
  },
  {
    key: 'vignette',
    label: 'Vignette',
    min: 0,
    max: 1,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  {
    key: 'grain',
    label: 'Film Grain',
    min: 0,
    max: 1,
    step: 0.01,
    format: (v) => `${Math.round(v * 100)}%`,
  },
];

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, val));
}

export function normalizeFinalGrade(
  partial?: Partial<FinalGradeConfig> | null
): FinalGradeConfig {
  if (!partial || typeof partial !== 'object') {
    return { ...DEFAULT_FINAL_GRADE };
  }
  const tm: GradeToneMapping = partial.toneMapping === 'agx' ? 'agx' : 'aces';
  return {
    enabled: typeof partial.enabled === 'boolean' ? partial.enabled : DEFAULT_FINAL_GRADE.enabled,
    toneMapping: tm,
    exposure: clampNum(partial.exposure, 0.6, 1.6, DEFAULT_FINAL_GRADE.exposure),
    shadowTeal: clampNum(partial.shadowTeal, 0, 1, DEFAULT_FINAL_GRADE.shadowTeal),
    highlightWarm: clampNum(partial.highlightWarm, 0, 1, DEFAULT_FINAL_GRADE.highlightWarm),
    contrast: clampNum(partial.contrast, 0.85, 1.35, DEFAULT_FINAL_GRADE.contrast),
    vignette: clampNum(partial.vignette, 0, 1, DEFAULT_FINAL_GRADE.vignette),
    grain: clampNum(partial.grain, 0, 1, DEFAULT_FINAL_GRADE.grain),
  };
}

export function getToneMappingConstant(
  mode: GradeToneMapping,
  toneMappingEnabled = true
): THREE.ToneMapping {
  if (!toneMappingEnabled) return THREE.NoToneMapping;
  return mode === 'agx' ? THREE.AgXToneMapping : THREE.ACESFilmicToneMapping;
}

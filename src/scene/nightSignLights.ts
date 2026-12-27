import * as THREE from 'three';

export interface SignLightSource {
  x: number;
  y: number;
  z: number;
  color: string;
  /** Optional range override (meters). */
  range?: number;
  /** Optional intensity multiplier relative to the map's base sign light intensity. */
  weight?: number;
}

/**
 * Pure helper selecting up to `maxCount` (typically 8–10) nearest sign light
 * sources in the XZ plane for real per-frame dynamic lighting of nearby walls
 * and road surfaces. Deterministic order (nearest first).
 */
export function selectNearestSignLights<T extends SignLightSource>(
  signs: ReadonlyArray<T>,
  targetX: number,
  targetZ: number,
  maxCount = 8
): T[] {
  if (maxCount <= 0 || signs.length === 0) return [];
  const scored: Array<{ sign: T; distSq: number }> = [];
  for (let i = 0; i < signs.length; i++) {
    const s = signs[i];
    const dx = s.x - targetX;
    const dz = s.z - targetZ;
    scored.push({ sign: s, distSq: dx * dx + dz * dz });
  }
  scored.sort((a, b) => a.distSq - b.distSq);
  const limit = Math.min(maxCount, scored.length);
  const out: T[] = new Array(limit);
  for (let i = 0; i < limit; i++) {
    out[i] = scored[i].sign;
  }
  return out;
}

/**
 * Builds a deterministic, zero-download architectural window-grid emissive map
 * where some windows glow warmly/coolly at night while the rest remain dark.
 * Safe to reuse across Grid, Highway, and Lago di Sera silhouettes.
 */
export function createNightWindowTextures(
  cols: number,
  rows: number,
  seed: number,
  anisotropy = 4
): { map: THREE.CanvasTexture; emissiveMap: THREE.CanvasTexture } {
  const cellW = 32;
  const cellH = 44;
  const w = cols * cellW;
  const h = rows * cellH;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const aCtx = albedoCanvas.getContext('2d')!;

  const emCanvas = document.createElement('canvas');
  emCanvas.width = w;
  emCanvas.height = h;
  const eCtx = emCanvas.getContext('2d')!;

  // Dark concrete/glass facade base
  aCtx.fillStyle = '#141923';
  aCtx.fillRect(0, 0, w, h);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  let s = seed >>> 0;
  const rnd = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967295;
  };

  const warmColors = ['#ffcf82', '#ffb864', '#ffe2b0', '#f7be72', '#ffd69a'];
  const coolColors = ['#8bd0ff', '#b8e0ff', '#9fc8ee', '#a9d5f4'];

  const hexToRgb = (hex: string): [number, number, number] => {
    const v = parseInt(hex.slice(1), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  };

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const px = c * cellW + 5;
      const py = r * cellH + 8;
      const ww = cellW - 10;
      const wh = cellH - 16;

      // Subtle architectural mullion frame
      aCtx.fillStyle = '#0c1017';
      aCtx.fillRect(px - 1, py - 1, ww + 2, wh + 2);

      const litRoll = rnd();
      if (litRoll < 0.36) {
        // Lit window: each room gets a subtly distinct brightness, tint & vertical falloff
        const palette = rnd() < 0.78 ? warmColors : coolColors;
        const [br, bg, bb] = hexToRgb(palette[Math.floor(rnd() * palette.length)]);
        // Natural bell-like distribution: mostly 0.55–0.92, occasional dimmer 0.34 or bright 1.0
        const u1 = rnd();
        const u2 = rnd();
        const dim = 0.34 + (u1 * 0.5 + u2 * 0.5) * 0.66;
        // Slight per-window color jitter so adjacent lit windows never look cloned
        const jR = Math.min(255, Math.max(0, Math.round(br * (0.94 + rnd() * 0.12))));
        const jG = Math.min(255, Math.max(0, Math.round(bg * (0.94 + rnd() * 0.12))));
        const jB = Math.min(255, Math.max(0, Math.round(bb * (0.94 + rnd() * 0.12))));

        // Subtle interior ceiling-to-floor brightness gradient
        const topFactor = 0.90 + rnd() * 0.12;
        const botFactor = 0.68 + rnd() * 0.22;
        const aGrad = aCtx.createLinearGradient(px, py, px, py + wh);
        aGrad.addColorStop(0, `rgba(${jR},${jG},${jB},${(dim * topFactor).toFixed(3)})`);
        aGrad.addColorStop(1, `rgba(${jR},${jG},${jB},${(dim * botFactor).toFixed(3)})`);
        aCtx.fillStyle = aGrad;
        aCtx.fillRect(px, py, ww, wh);

        const eGrad = eCtx.createLinearGradient(px, py, px, py + wh);
        eGrad.addColorStop(0, `rgba(${jR},${jG},${jB},${(dim * topFactor).toFixed(3)})`);
        eGrad.addColorStop(1, `rgba(${jR},${jG},${jB},${(dim * botFactor).toFixed(3)})`);
        eCtx.fillStyle = eGrad;
        eCtx.fillRect(px, py, ww, wh);

        // Occasional subtle half-drawn blind shade for natural facade variation
        if (rnd() < 0.32) {
          const blindH = Math.floor(wh * (0.20 + rnd() * 0.28));
          aCtx.fillStyle = 'rgba(10,14,22,0.28)';
          aCtx.fillRect(px, py, ww, blindH);
          eCtx.fillStyle = 'rgba(0,0,0,0.34)';
          eCtx.fillRect(px, py, ww, blindH);
        }

        // Crisp dark window bar so glowing windows read as architectural glass
        eCtx.fillStyle = '#000000';
        eCtx.fillRect(px, py + Math.floor(wh * 0.56), ww, 2);
      } else {
        // Dark reflective glass pane with subtle per-pane brightness/tint variation
        const shade = 0.72 + rnd() * 0.52;
        const gr = Math.round(28 * shade);
        const gg = Math.round(37 * shade);
        const gb = Math.round(52 * shade);
        aCtx.fillStyle = `rgb(${gr},${gg},${gb})`;
        aCtx.fillRect(px, py, ww, wh);
      }
    }
  }

  const configure = (canvas: HTMLCanvasElement, isSrgb: boolean) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = isSrgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = Math.max(1, anisotropy);
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: configure(albedoCanvas, true),
    emissiveMap: configure(emCanvas, true),
  };
}

/**
 * Allocates a fixed pool of `THREE.PointLight`s (default 8) that stay
 * permanently in the scene (`visible = true`, `intensity = 0` by day) so
 * Three.js never recompiles shaders when switching Day/Night.
 */
export function createSignLightPool(
  scene: THREE.Scene,
  count = 8,
  defaultRange = 18,
  decay = 1.8
): THREE.PointLight[] {
  const pool: THREE.PointLight[] = [];
  for (let i = 0; i < count; i++) {
    const pl = new THREE.PointLight('#ffd699', 0, defaultRange, decay);
    pl.position.set(0, 3, 0);
    scene.add(pl);
    pool.push(pl);
  }
  return pool;
}

/**
 * Positions and updates the pooled real sign PointLights onto the nearest
 * `pool.length` signs each frame.
 */
export function updateSignLightPool(
  pool: ReadonlyArray<THREE.PointLight>,
  signs: ReadonlyArray<SignLightSource>,
  targetX: number,
  targetZ: number,
  baseIntensity: number
): void {
  if (pool.length === 0) return;
  if (baseIntensity <= 0.01 || signs.length === 0) {
    for (let i = 0; i < pool.length; i++) {
      pool[i].intensity = 0;
    }
    return;
  }
  const nearest = selectNearestSignLights(signs, targetX, targetZ, pool.length);
  for (let i = 0; i < pool.length; i++) {
    const pl = pool[i];
    const src = nearest[i];
    if (!src) {
      pl.intensity = 0;
      continue;
    }
    pl.position.set(src.x, src.y, src.z);
    pl.color.set(src.color);
    if (src.range !== undefined) pl.distance = src.range;
    pl.intensity = baseIntensity * (src.weight ?? 1.0);
  }
}

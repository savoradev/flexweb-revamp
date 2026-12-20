import * as THREE from 'three';
import { BuildingStyleId } from './cityLayout';

export interface FacadePbrSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
  /** Real-world width (m) represented by one UV tile [0..1] */
  tileWidthM: number;
  /** Real-world height (m) represented by one UV tile [0..1] */
  tileHeightM: number;
}

export interface CityTextureAtlas {
  facades: Record<BuildingStyleId, FacadePbrSet>;
  storefront: FacadePbrSet;
  asphaltMap: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  sidewalkMap: THREE.CanvasTexture;
  sidewalkBump: THREE.CanvasTexture;
  roofMap: THREE.CanvasTexture;
  parkGrassMap: THREE.CanvasTexture;
  dispose: () => void;
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function toTexture(
  canvas: HTMLCanvasElement,
  aniso: number,
  isColor: boolean
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = Math.min(8, Math.max(1, aniso));
  tex.needsUpdate = true;
  return tex;
}

/**
 * Draws a realistic skyscraper glass curtain wall (4 bays wide × 4 floors tall per 512×512 tile).
 */
function buildGlassCurtainTexture(
  variant: 'blue' | 'charcoal',
  aniso: number
): FacadePbrSet {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);
  const rand = seededRand(variant === 'blue' ? 101 : 202);

  // Base mullion / spandrel frame
  gCol.fillStyle = variant === 'blue' ? '#2c3a4a' : '#23272e';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#8c8c8c'; // brushed anodized aluminum frame
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#dcdcdc'; // raised mullions
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  const cols = 4;
  const rows = 4;
  const cellW = S / cols;
  const cellH = S / rows;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    // Spandrel / floor slab band at bottom of each floor
    const spandrelH = 30;
    const spGrad = gCol.createLinearGradient(0, y0 + cellH - spandrelH, 0, y0 + cellH);
    if (variant === 'blue') {
      spGrad.addColorStop(0, '#4a5f75');
      spGrad.addColorStop(0.5, '#3b4e63');
      spGrad.addColorStop(1, '#263342');
    } else {
      spGrad.addColorStop(0, '#5a6069');
      spGrad.addColorStop(0.5, '#3f444c');
      spGrad.addColorStop(1, '#24272c');
    }
    gCol.fillStyle = spGrad;
    gCol.fillRect(0, y0 + cellH - spandrelH, S, spandrelH);

    // Crisp horizontal aluminum transom highlight
    gCol.fillStyle = variant === 'blue' ? '#7b93ab' : '#858d99';
    gCol.fillRect(0, y0 + cellH - spandrelH, S, 3);
    gBmp.fillStyle = '#ffffff';
    gBmp.fillRect(0, y0 + cellH - spandrelH, S, 5);

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const padX = 7;
      const padTop = 6;
      const gx = x0 + padX;
      const gy = y0 + padTop;
      const gw = cellW - padX * 2;
      const gh = cellH - spandrelH - padTop - 4;

      // Subtle architectural interior depth & sky reflection gradient per pane
      const shade = rand();
      const glassGrad = gCol.createLinearGradient(gx, gy, gx + gw * 0.4, gy + gh);
      if (variant === 'blue') {
        const bShift = Math.round(shade * 26);
        glassGrad.addColorStop(0, `rgb(${78 + bShift}, ${118 + bShift}, ${156 + bShift})`);
        glassGrad.addColorStop(0.55, `rgb(${44 + bShift}, ${76 + bShift}, ${108 + bShift})`);
        glassGrad.addColorStop(1, `rgb(${26 + Math.round(bShift * 0.5)}, ${44 + Math.round(bShift * 0.5)}, ${66 + Math.round(bShift * 0.5)})`);
      } else {
        const gShift = Math.round(shade * 24);
        glassGrad.addColorStop(0, `rgb(${86 + gShift}, ${96 + gShift}, ${108 + gShift})`);
        glassGrad.addColorStop(0.55, `rgb(${46 + gShift}, ${53 + gShift}, ${62 + gShift})`);
        glassGrad.addColorStop(1, `rgb(${24 + Math.round(gShift * 0.5)}, ${28 + Math.round(gShift * 0.5)}, ${34 + Math.round(gShift * 0.5)})`);
      }
      gCol.fillStyle = glassGrad;
      gCol.fillRect(gx, gy, gw, gh);

      // Subtle interior Venetian blinds / ceiling lights
      const blindDrop = rand();
      if (blindDrop > 0.45) {
        const bh = Math.round(gh * (0.2 + rand() * 0.45));
        gCol.fillStyle = variant === 'blue' ? 'rgba(185,205,222,0.22)' : 'rgba(205,208,214,0.20)';
        gCol.fillRect(gx + 2, gy + 2, gw - 4, bh);
        gCol.fillStyle = 'rgba(0,0,0,0.12)';
        for (let by = gy + 6; by < gy + bh; by += 6) {
          gCol.fillRect(gx + 2, by, gw - 4, 1);
        }
      }

      // Diagonal crisp specular reflection streak on glass
      gCol.fillStyle = 'rgba(255,255,255,0.09)';
      gCol.beginPath();
      gCol.moveTo(gx, gy);
      gCol.lineTo(gx + gw * 0.62, gy);
      gCol.lineTo(gx + gw * 0.18, gy + gh);
      gCol.lineTo(gx, gy + gh);
      gCol.closePath();
      gCol.fill();

      // Secondary inner mullion bar
      gCol.fillStyle = variant === 'blue' ? '#2c3c4e' : '#252930';
      gCol.fillRect(gx + gw * 0.5 - 1.5, gy, 3, gh);

      // Glossy mirror-like glass roughness (very low roughness = crisp reflections!)
      gRgh.fillStyle = '#181818';
      gRgh.fillRect(gx, gy, gw, gh);

      // Recessed glass in bump map
      gBmp.fillStyle = '#404040';
      gBmp.fillRect(gx, gy, gw, gh);

      // Night office lighting emissive (varied warm/cool office floors)
      if (rand() > 0.42) {
        const warm = rand() > 0.35;
        const lum = 0.55 + rand() * 0.45;
        const er = Math.round((warm ? 255 : 210) * lum);
        const eg = Math.round((warm ? 214 : 228) * lum);
        const eb = Math.round((warm ? 148 : 255) * lum);
        const eGrad = gEmi.createLinearGradient(gx, gy, gx, gy + gh);
        eGrad.addColorStop(0, `rgb(${er},${eg},${eb})`);
        eGrad.addColorStop(1, `rgb(${Math.round(er * 0.45)},${Math.round(eg * 0.45)},${Math.round(eb * 0.45)})`);
        gEmi.fillStyle = eGrad;
        gEmi.fillRect(gx + 2, gy + 2, gw - 4, gh - 4);
      }
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.0,
    tileHeightM: 14.4, // 4 floors × 3.6m
  };
}

/**
 * Warm red-brick & stone urban mid-rise facade with mortar courses, limestone sills/lintels & recessed windows.
 */
function buildBrickFacadeTexture(aniso: number): FacadePbrSet {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);
  const rand = seededRand(303);

  // Mortar background
  gCol.fillStyle = '#b6aa9d';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#e4e4e4';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#606060';
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  // Staggered brick courses
  const brickH = 8;
  const brickW = 24;
  for (let row = 0; row < S / brickH; row++) {
    const y = row * brickH;
    const offset = (row & 1) === 0 ? 0 : brickW * 0.5;
    for (let x = -brickW; x < S + brickW; x += brickW) {
      const v = rand();
      const r = Math.round(138 + v * 36);
      const g = Math.round(64 + v * 22);
      const b = Math.round(48 + v * 16);
      gCol.fillStyle = `rgb(${r},${g},${b})`;
      gCol.fillRect(x + offset + 1, y + 1, brickW - 2, brickH - 1.5);
      const bv = Math.round(165 + v * 45);
      gBmp.fillStyle = `rgb(${bv},${bv},${bv})`;
      gBmp.fillRect(x + offset + 1, y + 1, brickW - 2, brickH - 1.5);
    }
  }

  // Subtle vertical grime streaks
  for (let i = 0; i < 18; i++) {
    const gx = rand() * S;
    gCol.fillStyle = 'rgba(28,22,18,0.06)';
    gCol.fillRect(gx, 0, 10 + rand() * 24, S);
  }

  // 4 windows wide × 4 floors tall + decorative stone belt courses
  const cols = 4;
  const rows = 4;
  const cellW = S / cols;
  const cellH = S / rows;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    // Limestone floor belt course
    gCol.fillStyle = '#cfc6b8';
    gCol.fillRect(0, y0 + cellH - 11, S, 11);
    gCol.fillStyle = '#8e8476';
    gCol.fillRect(0, y0 + cellH - 2, S, 2);
    gBmp.fillStyle = '#f2f2f2';
    gBmp.fillRect(0, y0 + cellH - 11, S, 11);

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const wx = x0 + 26;
      const wy = y0 + 20;
      const ww = cellW - 52;
      const wh = cellH - 46;

      // Stone lintel & projecting sill
      gCol.fillStyle = '#d6cebf';
      gCol.fillRect(wx - 6, wy - 9, ww + 12, 9);
      gCol.fillRect(wx - 7, wy + wh, ww + 14, 8);
      gCol.fillStyle = 'rgba(0,0,0,0.28)';
      gCol.fillRect(wx - 6, wy + wh + 8, ww + 12, 4);
      gBmp.fillStyle = '#ffffff';
      gBmp.fillRect(wx - 6, wy - 9, ww + 12, 9);
      gBmp.fillRect(wx - 7, wy + wh, ww + 14, 8);

      // Deep dark recessed window casing
      gCol.fillStyle = '#24272c';
      gCol.fillRect(wx, wy, ww, wh);
      gBmp.fillStyle = '#262626';
      gBmp.fillRect(wx, wy, ww, wh);

      // Glass pane with sky-tinted reflection
      const gGrad = gCol.createLinearGradient(wx + 4, wy + 4, wx + ww - 4, wy + wh - 4);
      gGrad.addColorStop(0, '#5a6e82');
      gGrad.addColorStop(0.5, '#313d4a');
      gGrad.addColorStop(1, '#1b222a');
      gCol.fillStyle = gGrad;
      gCol.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
      gRgh.fillStyle = '#202020';
      gRgh.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);

      // Sash window crossbars
      gCol.fillStyle = '#dfd9ce';
      gCol.fillRect(wx + 4, wy + wh * 0.5 - 2, ww - 8, 4);
      gCol.fillRect(wx + ww * 0.5 - 1.5, wy + 4, 3, wh - 8);

      if (rand() > 0.48) {
        const lum = 0.6 + rand() * 0.4;
        gEmi.fillStyle = `rgb(${Math.round(255 * lum)},${Math.round(196 * lum)},${Math.round(118 * lum)})`;
        gEmi.fillRect(wx + 5, wy + 5, ww - 10, wh - 10);
      }
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.8,
    tileHeightM: 14.4,
  };
}

/**
 * Limestone / Beaux-Arts stone & Modern Concrete architectural facades.
 */
function buildStoneOrConcreteFacade(
  kind: 'limestone' | 'concreteModern',
  aniso: number
): FacadePbrSet {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);
  const rand = seededRand(kind === 'limestone' ? 404 : 505);

  const isLime = kind === 'limestone';
  gCol.fillStyle = isLime ? '#d8d0c2' : '#bcc2c9';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = isLime ? '#d2d2d2' : '#c6c6c6';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#b4b4b4';
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  // Subtle stone block / precast concrete panel seams
  const panelH = isLime ? 32 : 64;
  const panelW = isLime ? 64 : 128;
  for (let y = 0; y < S; y += panelH) {
    for (let x = 0; x < S; x += panelW) {
      const delta = (rand() - 0.5) * 14;
      const baseR = (isLime ? 216 : 186) + delta;
      const baseG = (isLime ? 208 : 192) + delta;
      const baseB = (isLime ? 193 : 199) + delta;
      gCol.fillStyle = `rgb(${Math.round(baseR)},${Math.round(baseG)},${Math.round(baseB)})`;
      gCol.fillRect(x + 1, y + 1, panelW - 2, panelH - 2);
    }
    gCol.fillStyle = 'rgba(50,46,42,0.18)';
    gCol.fillRect(0, y, S, 1.5);
    gBmp.fillStyle = '#6e6e6e';
    gBmp.fillRect(0, y, S, 2);
  }
  for (let x = 0; x < S; x += panelW) {
    gCol.fillStyle = 'rgba(50,46,42,0.14)';
    gCol.fillRect(x, 0, 1.5, S);
    gBmp.fillStyle = '#787878';
    gBmp.fillRect(x, 0, 2, S);
  }

  const cols = isLime ? 4 : 3;
  const rows = 4;
  const cellW = S / cols;
  const cellH = S / rows;

  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    // Floor cornice / balcony slab
    gCol.fillStyle = isLime ? '#c2b9a8' : '#8d949d';
    gCol.fillRect(0, y0 + cellH - 12, S, 12);
    gCol.fillStyle = 'rgba(0,0,0,0.22)';
    gCol.fillRect(0, y0 + cellH - 2, S, 2);
    gBmp.fillStyle = '#ececec';
    gBmp.fillRect(0, y0 + cellH - 12, S, 12);

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      const padX = isLime ? 24 : 14;
      const wx = x0 + padX;
      const wy = y0 + 16;
      const ww = cellW - padX * 2;
      const wh = cellH - 36;

      // Recessed dark window frame (or balcony loggia for concreteModern)
      gCol.fillStyle = isLime ? '#32363c' : '#262b31';
      gCol.fillRect(wx, wy, ww, wh);
      gBmp.fillStyle = '#2a2a2a';
      gBmp.fillRect(wx, wy, ww, wh);

      const gGrad = gCol.createLinearGradient(wx + 4, wy + 4, wx + ww, wy + wh);
      gGrad.addColorStop(0, isLime ? '#6b7e91' : '#5f768c');
      gGrad.addColorStop(0.55, isLime ? '#384452' : '#324252');
      gGrad.addColorStop(1, '#1d242c');
      gCol.fillStyle = gGrad;
      gCol.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);
      gRgh.fillStyle = '#1c1c1c';
      gRgh.fillRect(wx + 4, wy + 4, ww - 8, wh - 8);

      // Warm wood soffit accent on concreteModern balconies
      if (!isLime) {
        gCol.fillStyle = '#8b5e3c';
        gCol.fillRect(wx + 4, wy + 4, ww - 8, 8);
        // Glass balcony balustrade across lower 32%
        gCol.fillStyle = 'rgba(185, 215, 238, 0.25)';
        gCol.fillRect(wx + 4, wy + wh - 28, ww - 8, 24);
        gCol.fillStyle = '#c8d0d8';
        gCol.fillRect(wx + 4, wy + wh - 29, ww - 8, 2.5);
      } else {
        // Classic French mullion bars
        gCol.fillStyle = '#40454d';
        gCol.fillRect(wx + ww * 0.5 - 1.5, wy + 4, 3, wh - 8);
        gCol.fillRect(wx + 4, wy + wh * 0.36, ww - 8, 2.5);
      }

      if (rand() > 0.46) {
        const lum = 0.55 + rand() * 0.45;
        gEmi.fillStyle = `rgb(${Math.round(255 * lum)},${Math.round(212 * lum)},${Math.round(145 * lum)})`;
        gEmi.fillRect(wx + 5, wy + 6, ww - 10, wh - 12);
      }
    }
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.8,
    tileHeightM: 14.4,
  };
}

/**
 * Ground-floor downtown retail storefront (granite pilasters, wide display windows, café awnings & signage).
 */
function buildStorefrontTexture(aniso: number): FacadePbrSet {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const [cEmi, gEmi] = makeCanvas(S, S);

  // Dark granite base facade
  gCol.fillStyle = '#363a42';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#9e9e9e';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#d4d4d4';
  gBmp.fillRect(0, 0, S, S);
  gEmi.fillStyle = '#000000';
  gEmi.fillRect(0, 0, S, S);

  // Top stone cornice band
  gCol.fillStyle = '#5c616b';
  gCol.fillRect(0, 0, S, 42);
  gCol.fillStyle = '#25282e';
  gCol.fillRect(0, 42, S, 10);

  // 2 wide retail bays across 512px
  const bays = 2;
  const bayW = S / bays;
  const awningColors = ['#1f4e78', '#7d2828'];
  for (let b = 0; b < bays; b++) {
    const x0 = b * bayW;
    // Signboard fascia
    gCol.fillStyle = '#1b1f26';
    gCol.fillRect(x0 + 18, 58, bayW - 36, 46);
    gCol.fillStyle = b === 0 ? '#e8c47a' : '#7ec8f2';
    gCol.fillRect(x0 + 46, 74, bayW - 92, 12);
    gEmi.fillStyle = b === 0 ? '#ffd88a' : '#8fd4ff';
    gEmi.fillRect(x0 + 46, 74, bayW - 92, 12);

    // Striped retail awning
    gCol.fillStyle = awningColors[b];
    gCol.fillRect(x0 + 16, 110, bayW - 32, 34);
    gCol.fillStyle = 'rgba(255,255,255,0.16)';
    for (let sx = x0 + 20; sx < x0 + bayW - 22; sx += 24) {
      gCol.fillRect(sx, 110, 10, 34);
    }

    // Large illuminated shopfront glass window
    const wx = x0 + 20;
    const wy = 152;
    const ww = bayW - 40;
    const wh = 290;
    const wGrad = gCol.createLinearGradient(wx, wy, wx, wy + wh);
    wGrad.addColorStop(0, '#4f5d6b');
    wGrad.addColorStop(0.55, '#3b3730');
    wGrad.addColorStop(1, '#24201c');
    gCol.fillStyle = wGrad;
    gCol.fillRect(wx, wy, ww, wh);
    gRgh.fillStyle = '#141414';
    gRgh.fillRect(wx, wy, ww, wh);
    gBmp.fillStyle = '#383838';
    gBmp.fillRect(wx, wy, ww, wh);

    // Warm glowing interior display shelves
    gEmi.fillStyle = b === 0 ? '#ffcf86' : '#ffe3b3';
    gEmi.fillRect(wx + 8, wy + 18, ww - 16, wh - 40);

    // Metal mullions & glass door
    gCol.fillStyle = '#22262c';
    gCol.fillRect(wx + ww * 0.65, wy, 6, wh);
    gCol.fillStyle = '#b4bcc4';
    gCol.fillRect(wx + ww * 0.65 + 14, wy + wh * 0.48, 4, 34); // door handle

    // Granite kickplate at bottom
    gCol.fillStyle = '#474c54';
    gCol.fillRect(x0 + 16, 444, bayW - 32, 68);
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughnessMap: toTexture(cRgh, aniso, false),
    bumpMap: toTexture(cBmp, aniso, false),
    emissiveMap: toTexture(cEmi, aniso, true),
    tileWidthM: 12.0,
    tileHeightM: 4.4,
  };
}

function buildCityAsphaltTextures(aniso: number): {
  map: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cRgh, gRgh] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const rand = seededRand(606);

  gCol.fillStyle = '#2f3237';
  gCol.fillRect(0, 0, S, S);
  gRgh.fillStyle = '#c8c8c8';
  gRgh.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#808080';
  gBmp.fillRect(0, 0, S, S);

  // Fine mineral aggregate speckle
  for (let i = 0; i < 14000; i++) {
    const x = rand() * S;
    const y = rand() * S;
    const v = 34 + Math.round(rand() * 34);
    const sz = 1 + (rand() > 0.8 ? 1.5 : 0);
    gCol.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    gCol.fillRect(x, y, sz, sz);
    const bv = 90 + Math.round(rand() * 80);
    gBmp.fillStyle = `rgb(${bv},${bv},${bv})`;
    gBmp.fillRect(x, y, sz, sz);
  }

  // Subtle dark tar cracks
  gCol.strokeStyle = 'rgba(18,20,24,0.35)';
  gCol.lineWidth = 1.2;
  for (let k = 0; k < 7; k++) {
    gCol.beginPath();
    let cx = rand() * S;
    let cy = rand() * S;
    gCol.moveTo(cx, cy);
    for (let s = 0; s < 5; s++) {
      cx += (rand() - 0.5) * 44;
      cy += (rand() - 0.5) * 44;
      gCol.lineTo(cx, cy);
    }
    gCol.stroke();
  }

  return {
    map: toTexture(cCol, aniso, true),
    roughness: toTexture(cRgh, aniso, false),
    bump: toTexture(cBmp, aniso, false),
  };
}

function buildSidewalkTextures(aniso: number): {
  map: THREE.CanvasTexture;
  bump: THREE.CanvasTexture;
} {
  const S = 512;
  const [cCol, gCol] = makeCanvas(S, S);
  const [cBmp, gBmp] = makeCanvas(S, S);
  const rand = seededRand(707);

  gCol.fillStyle = '#b4b2ac';
  gCol.fillRect(0, 0, S, S);
  gBmp.fillStyle = '#b8b8b8';
  gBmp.fillRect(0, 0, S, S);

  // 4×4 concrete paving slabs with subtle tone variation & expansion joints
  const cells = 4;
  const step = S / cells;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      const shade = 166 + Math.round((rand() - 0.5) * 18);
      gCol.fillStyle = `rgb(${shade},${shade - 1},${shade - 4})`;
      gCol.fillRect(c * step + 2, r * step + 2, step - 4, step - 4);
    }
  }
  // Fine brushed concrete grain
  for (let i = 0; i < 6000; i++) {
    const v = 148 + Math.round(rand() * 44);
    gCol.fillStyle = `rgba(${v},${v},${v},0.35)`;
    gCol.fillRect(rand() * S, rand() * S, 2, 2);
  }
  // Expansion joints
  gCol.strokeStyle = 'rgba(65,63,58,0.55)';
  gCol.lineWidth = 3;
  gBmp.strokeStyle = '#3c3c3c';
  gBmp.lineWidth = 4;
  for (let i = 0; i <= cells; i++) {
    const p = i * step;
    gCol.beginPath(); gCol.moveTo(p, 0); gCol.lineTo(p, S); gCol.stroke();
    gCol.beginPath(); gCol.moveTo(0, p); gCol.lineTo(S, p); gCol.stroke();
    gBmp.beginPath(); gBmp.moveTo(p, 0); gBmp.lineTo(p, S); gBmp.stroke();
    gBmp.beginPath(); gBmp.moveTo(0, p); gBmp.lineTo(S, p); gBmp.stroke();
  }

  return {
    map: toTexture(cCol, aniso, true),
    bump: toTexture(cBmp, aniso, false),
  };
}

function buildRoofAndGrassTextures(aniso: number): {
  roofMap: THREE.CanvasTexture;
  parkGrassMap: THREE.CanvasTexture;
} {
  const S = 256;
  const [cRoof, gRoof] = makeCanvas(S, S);
  const randR = seededRand(808);
  gRoof.fillStyle = '#5d6066';
  gRoof.fillRect(0, 0, S, S);
  for (let i = 0; i < 4000; i++) {
    const v = 76 + Math.round(randR() * 34);
    gRoof.fillStyle = `rgb(${v},${v},${v + 2})`;
    gRoof.fillRect(randR() * S, randR() * S, 2, 2);
  }
  gRoof.fillStyle = 'rgba(30,32,36,0.28)';
  for (let y = 0; y < S; y += 32) gRoof.fillRect(0, y, S, 2);

  const [cGrass, gGrass] = makeCanvas(S, S);
  const randG = seededRand(909);
  gGrass.fillStyle = '#4f7a3d';
  gGrass.fillRect(0, 0, S, S);
  for (let i = 0; i < 5000; i++) {
    const r = 60 + Math.round(randG() * 32);
    const g = 104 + Math.round(randG() * 44);
    const b = 46 + Math.round(randG() * 24);
    gGrass.fillStyle = `rgb(${r},${g},${b})`;
    gGrass.fillRect(randG() * S, randG() * S, 2, 3);
  }

  return {
    roofMap: toTexture(cRoof, aniso, true),
    parkGrassMap: toTexture(cGrass, aniso, true),
  };
}

export function createCityTextureAtlas(maxAnisotropy = 4): CityTextureAtlas {
  const facades: Record<BuildingStyleId, FacadePbrSet> = {
    glassBlue: buildGlassCurtainTexture('blue', maxAnisotropy),
    glassCharcoal: buildGlassCurtainTexture('charcoal', maxAnisotropy),
    brickWarm: buildBrickFacadeTexture(maxAnisotropy),
    limestone: buildStoneOrConcreteFacade('limestone', maxAnisotropy),
    concreteModern: buildStoneOrConcreteFacade('concreteModern', maxAnisotropy),
  };
  const storefront = buildStorefrontTexture(maxAnisotropy);
  const asphalt = buildCityAsphaltTextures(maxAnisotropy);
  const sidewalk = buildSidewalkTextures(maxAnisotropy);
  const { roofMap, parkGrassMap } = buildRoofAndGrassTextures(maxAnisotropy);

  const allTex: THREE.Texture[] = [
    ...Object.values(facades).flatMap((f) => [f.map, f.roughnessMap, f.bumpMap, f.emissiveMap]),
    storefront.map,
    storefront.roughnessMap,
    storefront.bumpMap,
    storefront.emissiveMap,
    asphalt.map,
    asphalt.roughness,
    asphalt.bump,
    sidewalk.map,
    sidewalk.bump,
    roofMap,
    parkGrassMap,
  ];

  return {
    facades,
    storefront,
    asphaltMap: asphalt.map,
    asphaltRoughness: asphalt.roughness,
    asphaltBump: asphalt.bump,
    sidewalkMap: sidewalk.map,
    sidewalkBump: sidewalk.bump,
    roofMap,
    parkGrassMap,
    dispose() {
      for (const t of allTex) t.dispose();
    },
  };
}

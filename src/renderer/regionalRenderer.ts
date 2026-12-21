import {
  BIOME_OCEAN,
  generateCulturePlaceName,
  REALM_NONE,
  WATER_BODY_FRESHWATER_LAKE,
  WATER_BODY_NONE,
  WATER_BODY_SALT_LAKE,
  type CultureId,
  type PlateInfo,
  type RealmInfo,
  type WorldTectonicsData,
} from "../simulation";
import { SimplexNoise3D } from "../simulation/noise";
import { SeededRng } from "../simulation/rng";
import {
  atlasLandColor,
  atlasOceanColor,
  boundaryOverlayColor,
  discreteBiomeColor,
  oceanCurrentAnomalyColor,
  precipitationLandColor,
  satelliteLandColor,
  satelliteOceanColor,
  scientificElevationColor,
  temperatureColor,
  terrainHypsometricColor,
  type BakedMapGrid,
  type MapLayer,
} from "./mapRenderer";
import {
  computeMercatorViewWidthKm,
  EARTH_CIRCUMFERENCE_KM,
  lonLatToMercatorNorm,
  mercatorNormToLonLat,
  wrapUnit,
  type MercatorViewport,
} from "./projections";

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const MM_KM2_PER_YEAR_TO_M3S = 1000 / 31557600;

export interface RegionalBaseContext {
  seed: string;
  baseGrid: BakedMapGrid;
  plates: PlateInfo[];
  realms: RealmInfo[];
  riverSegments: Float32Array;
  coastNoise: SimplexNoise3D;
  ridgeNoise: SimplexNoise3D;
  warpNoise: SimplexNoise3D;
  roughNoise: SimplexNoise3D;
}

export interface RegionalRiverPolyline {
  /** フラット配列 [nx0, ny0, flux0, nx1, ny1, flux1, ...] (ビューポート正規化座標 0..1) */
  points: Float32Array;
  maxFlux: number;
}

export interface RegionalRenderResult {
  width: number;
  height: number;
  viewport: MercatorViewport;
  viewWidthKm: number;
  layer: MapLayer;
  showHydrology: boolean;
  showGraticule: boolean;
  showBorders: boolean;
  showHumanGeo: boolean;
  rgba: Uint8ClampedArray;
  /** ホバー地点インスペクタと完全に一致させるための詳細標高バッファ */
  elevation: Float32Array;
  /** ホバー地点インスペクタ用の水域種別 (0=なし, 1=淡水湖, 2=塩湖) */
  waterBodyType: Uint8Array;
  /** ローカル詳細河川（広域ズーム時）または整理済み全球河川（俯瞰時） */
  riverPolylines: RegionalRiverPolyline[];
  usedLocalHydrology: boolean;
  renderTimeMs: number;
}

export function createRegionalBaseContext(
  world: WorldTectonicsData,
  smoothBaseGrid: BakedMapGrid
): RegionalBaseContext {
  const seed = world.params.seed;
  return {
    seed,
    baseGrid: smoothBaseGrid,
    plates: world.plates,
    realms: world.realms,
    riverSegments: new Float32Array(world.riverSegments),
    coastNoise: new SimplexNoise3D(`${seed}:lod-coast`),
    ridgeNoise: new SimplexNoise3D(`${seed}:lod-ridge`),
    warpNoise: new SimplexNoise3D(`${seed}:lod-warp`),
    roughNoise: new SimplexNoise3D(`${seed}:lod-rough`),
  };
}

/** 球面 3D マルチオクターブ詳細標高の評価周波数テーブル（最大約 300 m 波長まで） */
const OCTAVE_FREQS = [26, 56, 120, 250, 520, 1080, 2250, 4700, 9800, 20400];
const OCTAVE_WAVELENGTH_KM = OCTAVE_FREQS.map((f) => EARTH_CIRCUMFERENCE_KM / (f * 2.2));

function sampleBilinearScalar(
  arr: Float32Array,
  w: number,
  h: number,
  fx: number,
  fy: number
): number {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const ix0 = ((x0 % w) + w) % w;
  const ix1 = (ix0 + 1) % w;
  const iy0 = Math.max(0, Math.min(h - 1, y0));
  const iy1 = Math.max(0, Math.min(h - 1, y0 + 1));

  const row0 = iy0 * w;
  const row1 = iy1 * w;
  const v00 = arr[row0 + ix0];
  const v10 = arr[row0 + ix1];
  const v01 = arr[row1 + ix0];
  const v11 = arr[row1 + ix1];
  const top = v00 + (v10 - v00) * tx;
  const bot = v01 + (v11 - v01) * tx;
  return top + (bot - top) * ty;
}

function evalDetailedElevation(
  ctx: RegionalBaseContext,
  hBase: number,
  macroSlopeM: number,
  sx: number,
  sy: number,
  sz: number,
  kmPerPx: number
): number {
  // 深海平原は計算量を節約しつつ滑らかな海底起伏のみ付与
  if (hBase < -750) {
    const n0 = ctx.coastNoise.noise3D(sx * 26, sy * 26, sz * 26);
    const n1 = ctx.coastNoise.noise3D(sx * 56 + 4.1, sy * 56, sz * 56);
    return hBase + (n0 * 0.65 + n1 * 0.35) * 95;
  }

  // 表示ピクセル幅に応じてナイキスト限界手前までのオクターブ数を自動決定
  const minWavelengthKm = Math.max(0.32, kmPerPx * 2.4);
  let activeOctaves = 2;
  for (let o = 2; o < OCTAVE_FREQS.length; o++) {
    if (OCTAVE_WAVELENGTH_KM[o] >= minWavelengthKm) {
      activeOctaves = o + 1;
    } else {
      break;
    }
  }

  // 海岸の険しさマスク（急峻な山地沿岸＝リアス・岬・小島、平野沿岸＝石狩湾型の滑らかな弧）
  const slopeFactor = Math.max(0, Math.min(1, macroSlopeM / 520));
  const regionalRough = 0.5 + 0.5 * ctx.roughNoise.noise3D(sx * 9.5, sy * 9.5, sz * 9.5);
  const coastRoughness = 0.34 + 0.66 * (0.55 * slopeFactor + 0.45 * regionalRough);

  // ドメインワーピング（中域以上で自然な湾曲・半島・谷筋を作る）
  const warpAmt = 0.0085;
  const wx = sx + warpAmt * ctx.warpNoise.noise3D(sx * 18 + 3.1, sy * 18, sz * 18);
  const wy = sy + warpAmt * ctx.warpNoise.noise3D(sx * 18, sy * 18 + 5.7, sz * 18);
  const wz = sz + warpAmt * ctx.warpNoise.noise3D(sx * 18, sy * 18, sz * 18 + 9.2);

  let h = hBase;

  // 1. 海岸線帯・沿岸低地 (-750m .. +650m): 滑らかな多段階 fBm でリアス海岸・湾・小島を生成
  if (hBase > -750 && hBase < 650) {
    const coastEnv =
      hBase >= 0
        ? Math.max(0, 1 - hBase / 650)
        : Math.max(0, 1 + hBase / 750);

    let sum = 0;
    let norm = 0;
    let amp = 1.0;
    for (let o = 0; o < activeOctaves; o++) {
      const f = OCTAVE_FREQS[o];
      // 最細オクターブはズーム変化時のポップを防ぐため滑らかにフェードイン
      let fade = 1.0;
      if (o === activeOctaves - 1 && o >= 2) {
        const ratio = OCTAVE_WAVELENGTH_KM[o] / minWavelengthKm;
        fade = Math.max(0, Math.min(1, (ratio - 1.0) * 1.4));
      }
      const n = ctx.coastNoise.noise3D(
        wx * f + o * 7.13,
        wy * f + o * 3.71,
        wz * f + o * 11.29
      );
      sum += n * amp * fade;
      norm += amp;
      amp *= 0.52;
    }
    const fbm = norm > 0 ? sum / norm : 0;
    // 平野の内陸側では起伏を抑え、海岸線付近と急峻な半島部で豊かな凹凸を作る
    const plainCalm = hBase > 25 && hBase < 220 ? 0.45 + 0.55 * slopeFactor : 1.0;
    const coastAmp = (115 + 155 * coastRoughness) * (0.24 + 0.76 * coastEnv) * plainCalm;
    h += fbm * coastAmp;
  }

  // 2. 丘陵・山岳帯 (hBase > 50m): Ridged Multifractal で尾根と浸食谷を刻む
  if (hBase > 50) {
    const mountT = Math.min(1, Math.max(0, (hBase - 50) / 1450));
    const hillWeight = 0.14 * slopeFactor + 0.86 * Math.pow(mountT, 0.85);
    if (hillWeight > 0.03) {
      let rSum = 0;
      let rNorm = 0;
      let amp = 1.0;
      let weight = 1.0;
      const ridgeOcts = Math.min(activeOctaves, 8);
      for (let o = 0; o < ridgeOcts; o++) {
        const f = OCTAVE_FREQS[o] * 1.12;
        let fade = 1.0;
        if (o === ridgeOcts - 1 && o >= 2) {
          const ratio = OCTAVE_WAVELENGTH_KM[o] / minWavelengthKm;
          fade = Math.max(0, Math.min(1, (ratio - 1.0) * 1.4));
        }
        let sig = 1 - Math.abs(
          ctx.ridgeNoise.noise3D(
            wx * f + o * 5.37,
            wy * f + o * 9.11,
            wz * f + o * 2.83
          )
        );
        sig = sig * sig * weight;
        weight = Math.max(0.25, Math.min(1.0, sig * 1.55));
        rSum += sig * amp * fade;
        rNorm += amp;
        amp *= 0.54;
      }
      const ridge = (rNorm > 0 ? rSum / rNorm : 0) - 0.34;
      h += ridge * (180 + 520 * hillWeight);
    }
  }

  return h;
}

class LocalMinHeap {
  private keys: Float32Array;
  private values: Int32Array;
  public size = 0;

  constructor(cap: number) {
    this.keys = new Float32Array(cap);
    this.values = new Int32Array(cap);
  }

  push(k: number, v: number): void {
    if (this.size >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float32Array(nextCap);
      const nv = new Int32Array(nextCap);
      nk.set(this.keys);
      nv.set(this.values);
      this.keys = nk;
      this.values = nv;
    }
    let i = this.size++;
    this.keys[i] = k;
    this.values[i] = v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      const tk = this.keys[p];
      const tv = this.values[p];
      this.keys[p] = this.keys[i];
      this.values[p] = this.values[i];
      this.keys[i] = tk;
      this.values[i] = tv;
      i = p;
    }
  }

  pop(): number {
    const top = this.values[0];
    const last = --this.size;
    if (last > 0) {
      this.keys[0] = this.keys[last];
      this.values[0] = this.values[last];
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < last && this.keys[l] < this.keys[s]) s = l;
        if (r < last && this.keys[r] < this.keys[s]) s = r;
        if (s === i) break;
        const tk = this.keys[i];
        const tv = this.values[i];
        this.keys[i] = this.keys[s];
        this.values[i] = this.values[s];
        this.keys[s] = tk;
        this.values[s] = tv;
        i = s;
      }
    }
    return top;
  }
}

interface LocalHydrologyGrid {
  gridW: number;
  gridH: number;
  padRatio: number;
  /** 0..1 の滑らか湖沼マスク（ピクセルへ双線形アップサンプルして輪郭を滑らかにする） */
  lakeMask: Float32Array;
  /** 1=淡水湖, 2=塩湖 */
  lakeKind: Uint8Array;
  /** ローカル流路の谷彫り込み標高差分（表示標高にもわずかに反映して谷と川を一致させる） */
  valleyCarve: Float32Array;
  polylines: RegionalRiverPolyline[];
}

const DX8 = [-1, 0, 1, -1, 1, -1, 0, 1];
const DY8 = [-1, -1, -1, 0, 0, 1, 1, 1];
const DIST8 = [Math.SQRT2, 1, Math.SQRT2, 1, 1, Math.SQRT2, 1, Math.SQRT2];

/** 3パスの Chaikin スムージングで D8 折れ線河川を滑らかな自然曲線へ変換 */
function smoothRiverPolyline(raw: number[]): Float32Array {
  const count = raw.length / 3;
  if (count <= 2) return new Float32Array(raw);

  let pts = raw;
  for (let pass = 0; pass < 3; pass++) {
    const n = pts.length / 3;
    const out: number[] = [];
    out.push(pts[0], pts[1], pts[2]);
    for (let i = 0; i < n - 1; i++) {
      const x0 = pts[i * 3];
      const y0 = pts[i * 3 + 1];
      const f0 = pts[i * 3 + 2];
      const x1 = pts[(i + 1) * 3];
      const y1 = pts[(i + 1) * 3 + 1];
      const f1 = pts[(i + 1) * 3 + 2];
      out.push(
        x0 * 0.75 + x1 * 0.25,
        y0 * 0.75 + y1 * 0.25,
        f0 * 0.75 + f1 * 0.25
      );
      out.push(
        x0 * 0.25 + x1 * 0.75,
        y0 * 0.25 + y1 * 0.75,
        f0 * 0.25 + f1 * 0.75
      );
    }
    const last = (n - 1) * 3;
    out.push(pts[last], pts[last + 1], pts[last + 2]);
    pts = out;
  }
  return new Float32Array(pts);
}

/**
 * 広域・地方ズーム時（表示幅 < 2600 km）に表示領域＋周辺マージンの高精細グリッド上で
 * D8 Priority-Flood 水文解析を実行し、自然な本流・樹枝状支流・滑らかな湖沼をオンデマンド生成する。
 */
function computeLocalHydrology(
  ctx: RegionalBaseContext,
  viewport: MercatorViewport,
  viewWidthKm: number,
  aspect: number
): LocalHydrologyGrid {
  const safeAspect = Math.max(0.4, Math.min(2.6, aspect));
  const gridW = Math.max(144, Math.min(320, Math.round(224 * Math.sqrt(safeAspect))));
  const gridH = Math.max(144, Math.min(320, Math.round(224 / Math.sqrt(safeAspect))));
  const totalCells = gridW * gridH;
  const padRatio = 0.24;
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * safeAspect;
  const totalSpanX = spanX * (1 + padRatio * 2);
  const totalSpanY = spanY * (1 + padRatio * 2);
  const minMx = viewport.centerX - totalSpanX * 0.5;
  const minMy = viewport.centerY - totalSpanY * 0.5;
  const cellKm = (viewWidthKm * (1 + padRatio * 2)) / gridW;
  const cellAreaKm2 = cellKm * cellKm;

  const { baseGrid } = ctx;
  const bw = baseGrid.width;
  const bh = baseGrid.height;

  const elev = new Float32Array(totalCells);
  const valleyCarve = new Float32Array(totalCells);
  const runoff = new Float32Array(totalCells);
  const localPrecip = new Float32Array(totalCells);
  const localTemp = new Float32Array(totalCells);
  const globalLakeHint = new Uint8Array(totalCells);

  for (let gy = 0; gy < gridH; gy++) {
    const my = minMy + ((gy + 0.5) / gridH) * totalSpanY;
    const clampedMy = Math.max(0.0005, Math.min(0.9995, my));
    const lat = 2 * Math.atan(Math.exp((0.5 - clampedMy) * TWO_PI)) - HALF_PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const fy = ((HALF_PI - lat) / Math.PI) * bh - 0.5;
    const nyNearest = Math.max(0, Math.min(bh - 1, Math.round(fy)));
    const row = gy * gridW;

    for (let gx = 0; gx < gridW; gx++) {
      const mx = wrapUnit(minMx + ((gx + 0.5) / gridW) * totalSpanX);
      const lon = mx * TWO_PI - Math.PI;
      const fx = mx * bw - 0.5;
      const nxNearest = ((Math.round(fx) % bw) + bw) % bw;

      const hBase = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx, fy);
      const hL = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx - 1.5, fy);
      const hR = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx + 1.5, fy);
      const hU = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx, fy - 1.5);
      const hD = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx, fy + 1.5);
      const macroSlope = Math.hypot(hR - hL, hD - hU) * 0.5;

      const sx = cosLat * Math.cos(lon);
      const sy = sinLat;
      const sz = cosLat * Math.sin(lon);
      const h = evalDetailedElevation(ctx, hBase, macroSlope, sx, sy, sz, cellKm * 0.7);
      const idx = row + gx;
      elev[idx] = h;

      const p = sampleBilinearScalar(baseGrid.precipitationMm, bw, bh, fx, fy);
      const t = sampleBilinearScalar(baseGrid.temperatureC, bw, bh, fx, fy);
      localPrecip[idx] = p;
      localTemp[idx] = t;
      globalLakeHint[idx] = baseGrid.waterBodyType[nyNearest * bw + nxNearest];

      if (h >= 0) {
        const pet = 180 + 48 * Math.max(0, t + 3);
        const invArid = p / Math.max(80, pet);
        const rRatio = Math.max(0.02, 1 - 1 / (1 + Math.pow(invArid, 1.75)));
        runoff[idx] = p * rRatio * cellAreaKm2 * MM_KM2_PER_YEAR_TO_M3S;
      }
    }
  }

  const segs = ctx.riverSegments;
  const centerX = viewport.centerX;
  const halfCheckX = totalSpanX * 0.58;
  const halfCheckY = totalSpanY * 0.58;
  for (let i = 0; i < segs.length; i += 5) {
    const lon0 = segs[i];
    const lat0 = segs[i + 1];
    const lon1 = segs[i + 2];
    const lat1 = segs[i + 3];
    const flux = segs[i + 4];

    const [mx0Raw, my0] = lonLatToMercatorNorm(lon0, lat0);
    const [mx1Raw, my1] = lonLatToMercatorNorm(lon1, lat1);
    let dx0 = mx0Raw - centerX;
    if (dx0 > 0.5) dx0 -= 1;
    if (dx0 < -0.5) dx0 += 1;
    let dx1 = mx1Raw - centerX;
    if (dx1 > 0.5) dx1 -= 1;
    if (dx1 < -0.5) dx1 += 1;
    const mx0 = centerX + dx0;
    const mx1 = centerX + dx1;

    if (
      Math.max(mx0, mx1) < centerX - halfCheckX ||
      Math.min(mx0, mx1) > centerX + halfCheckX ||
      Math.max(my0, my1) < viewport.centerY - halfCheckY ||
      Math.min(my0, my1) > viewport.centerY + halfCheckY
    ) {
      continue;
    }

    const gx0 = ((mx0 - minMx) / totalSpanX) * gridW;
    const gy0 = ((my0 - minMy) / totalSpanY) * gridH;
    const gx1 = ((mx1 - minMx) / totalSpanX) * gridW;
    const gy1 = ((my1 - minMy) / totalSpanY) * gridH;

    const steps = Math.max(2, Math.min(180, Math.ceil(Math.hypot(gx1 - gx0, gy1 - gy0) * 1.4)));
    const carveDepth = Math.min(110, 26 + Math.log10(Math.max(500, flux) / 400) * 34);
    const radius = 3;

    const u0x = Math.round(gx0);
    const u0y = Math.round(gy0);
    if (u0x >= 1 && u0x < gridW - 1 && u0y >= 1 && u0y < gridH - 1) {
      const uidx = u0y * gridW + u0x;
      if (elev[uidx] >= 0) {
        runoff[uidx] = Math.max(runoff[uidx], flux * 0.25);
      }
    }

    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const cx = gx0 + (gx1 - gx0) * t;
      const cy = gy0 + (gy1 - gy0) * t;
      const ix = Math.round(cx);
      const iy = Math.round(cy);
      if (ix < -radius || ix >= gridW + radius || iy < -radius || iy >= gridH + radius) continue;
      for (let oy = -radius; oy <= radius; oy++) {
        const py = iy + oy;
        if (py < 0 || py >= gridH) continue;
        for (let ox = -radius; ox <= radius; ox++) {
          const px = ix + ox;
          if (px < 0 || px >= gridW) continue;
          const d = Math.hypot(px - cx, py - cy);
          if (d >= radius) continue;
          const w = Math.pow(1 - d / radius, 1.6);
          const idx = py * gridW + px;
          const cut = carveDepth * w;
          if (cut > valleyCarve[idx] && elev[idx] > 4) {
            valleyCarve[idx] = cut;
          }
        }
      }
    }
  }

  for (let i = 0; i < totalCells; i++) {
    if (valleyCarve[i] > 0 && elev[i] > 2) {
      elev[i] = Math.max(2, elev[i] - valleyCarve[i]);
    }
  }

  const visited = new Uint8Array(totalCells);
  const flowTarget = new Int32Array(totalCells);
  flowTarget.fill(-1);
  const waterSurf = new Float32Array(totalCells);
  const pitDepth = new Float32Array(totalCells);
  const visitOrder = new Int32Array(totalCells);
  let visitCount = 0;
  const heap = new LocalMinHeap(totalCells);

  for (let gy = 0; gy < gridH; gy++) {
    const row = gy * gridW;
    const isBorderY = gy === 0 || gy === gridH - 1;
    for (let gx = 0; gx < gridW; gx++) {
      const idx = row + gx;
      const h = elev[idx];
      if (h < 0 || isBorderY || gx === 0 || gx === gridW - 1) {
        visited[idx] = 1;
        waterSurf[idx] = h;
        heap.push(h, idx);
      }
    }
  }

  while (heap.size > 0) {
    const u = heap.pop();
    visitOrder[visitCount++] = u;
    const ux = u % gridW;
    const uy = (u - ux) / gridW;
    const uSurf = waterSurf[u];

    for (let dir = 0; dir < 8; dir++) {
      const vx = ux + DX8[dir];
      const vy = uy + DY8[dir];
      if (vx < 0 || vx >= gridW || vy < 0 || vy >= gridH) continue;
      const v = vy * gridW + vx;
      if (visited[v]) continue;
      visited[v] = 1;
      flowTarget[v] = u;
      const hv = elev[v];
      const minSurf = uSurf + 0.015 * DIST8[dir];
      if (hv < minSurf) {
        const fill = Math.max(0.02, minSurf);
        waterSurf[v] = fill;
        pitDepth[v] = Math.max(0, fill - hv);
      } else {
        waterSurf[v] = hv;
        pitDepth[v] = 0;
      }
      heap.push(waterSurf[v], v);
    }
  }

  for (let gy = 1; gy < gridH - 1; gy++) {
    const row = gy * gridW;
    for (let gx = 1; gx < gridW - 1; gx++) {
      const idx = row + gx;
      if (elev[idx] < 0 || pitDepth[idx] > 0) continue;
      const selfS = waterSurf[idx];
      let bestTarget = flowTarget[idx];
      let bestSlope = -1;
      for (let dir = 0; dir < 8; dir++) {
        const nb = (gy + DY8[dir]) * gridW + (gx + DX8[dir]);
        const drop = selfS - waterSurf[nb];
        if (drop > 0) {
          const sl = drop / DIST8[dir];
          if (sl > bestSlope) {
            bestSlope = sl;
            bestTarget = nb;
          }
        }
      }
      flowTarget[idx] = bestTarget;
    }
  }

  const orderDesc = new Int32Array(visitCount);
  for (let k = 0; k < visitCount; k++) {
    orderDesc[k] = visitOrder[visitCount - 1 - k];
  }
  orderDesc.sort((a, b) => waterSurf[b] - waterSurf[a]);

  const flux = new Float32Array(totalCells);
  const upCells = new Uint32Array(totalCells);
  for (let i = 0; i < totalCells; i++) {
    if (elev[i] >= 0) {
      flux[i] = runoff[i];
      upCells[i] = 1;
    }
  }
  for (let k = 0; k < visitCount; k++) {
    const u = orderDesc[k];
    if (elev[u] < 0) continue;
    const v = flowTarget[u];
    if (v >= 0 && elev[v] >= 0) {
      flux[v] += flux[u];
      upCells[v] += upCells[u];
    }
  }

  const rawLake = new Float32Array(totalCells);
  const lakeKind = new Uint8Array(totalCells);
  const minPitDepth = Math.max(8.5, Math.min(24, cellKm * 2.2));

  for (let i = 0; i < totalCells; i++) {
    if (elev[i] < 0) continue;
    const isPitLake = pitDepth[i] >= minPitDepth && (upCells[i] >= 16 || flux[i] >= 24);
    const isGlobalLake = globalLakeHint[i] !== WATER_BODY_NONE && pitDepth[i] >= 2.5;
    if (isPitLake || isGlobalLake) {
      rawLake[i] = 1;
      const p = localPrecip[i];
      const t = localTemp[i];
      const pet = 180 + 48 * Math.max(0, t + 3);
      lakeKind[i] =
        globalLakeHint[i] === WATER_BODY_SALT_LAKE || (p < pet * 0.42 && flux[i] < 400)
          ? WATER_BODY_SALT_LAKE
          : WATER_BODY_FRESHWATER_LAKE;
    }
  }

  const cleanLake = new Float32Array(totalCells);
  for (let gy = 1; gy < gridH - 1; gy++) {
    const row = gy * gridW;
    for (let gx = 1; gx < gridW - 1; gx++) {
      const i = row + gx;
      if (rawLake[i] < 0.5) continue;
      let nbCnt = 0;
      for (let d = 0; d < 8; d++) {
        if (rawLake[(gy + DY8[d]) * gridW + (gx + DX8[d])] >= 0.5) nbCnt++;
      }
      if (nbCnt >= 3) {
        cleanLake[i] = 1;
      }
    }
  }

  let blurA = cleanLake;
  let blurB = new Float32Array(totalCells);
  for (let pass = 0; pass < 2; pass++) {
    for (let gy = 1; gy < gridH - 1; gy++) {
      const row = gy * gridW;
      for (let gx = 1; gx < gridW - 1; gx++) {
        const i = row + gx;
        blurB[i] =
          blurA[i] * 0.36 +
          (blurA[i - 1] + blurA[i + 1] + blurA[i - gridW] + blurA[i + gridW]) * 0.11 +
          (blurA[i - gridW - 1] + blurA[i - gridW + 1] + blurA[i + gridW - 1] + blurA[i + gridW + 1]) * 0.05;
      }
    }
    const tmp = blurA;
    blurA = blurB;
    blurB = tmp;
  }
  const lakeMask = blurA;
  for (let i = 0; i < totalCells; i++) {
    if (lakeKind[i] === WATER_BODY_NONE && lakeMask[i] > 0.35) {
      lakeKind[i] = WATER_BODY_FRESHWATER_LAKE;
    }
  }

  const minUpCells = Math.max(16, Math.round(Math.min(gridW, gridH) * 0.11));
  const minFlux = Math.max(1.2, cellAreaKm2 * 0.09);
  const isStream = new Uint8Array(totalCells);
  const inDegree = new Uint8Array(totalCells);

  for (let i = 0; i < totalCells; i++) {
    if (elev[i] >= 0 && rawLake[i] < 0.5 && upCells[i] >= minUpCells && flux[i] >= minFlux) {
      isStream[i] = 1;
    }
  }
  for (let i = 0; i < totalCells; i++) {
    if (!isStream[i]) continue;
    const t = flowTarget[i];
    if (t >= 0 && isStream[t]) {
      inDegree[t]++;
    }
  }

  const heads: number[] = [];
  for (let i = 0; i < totalCells; i++) {
    if (isStream[i] && inDegree[i] === 0) {
      heads.push(i);
    }
  }
  heads.sort((a, b) => upCells[b] - upCells[a]);

  const traced = new Uint8Array(totalCells);
  const polylines: RegionalRiverPolyline[] = [];

  const gridToViewNorm = (gx: number, gy: number): [number, number] => {
    const u = (gx + 0.5) / gridW;
    const v = (gy + 0.5) / gridH;
    const nx = u * (1 + padRatio * 2) - padRatio;
    const ny = v * (1 + padRatio * 2) - padRatio;
    return [nx, ny];
  };

  const maxWalk = (gridW + gridH) * 2;
  for (let hIdx = 0; hIdx < heads.length; hIdx++) {
    let cur = heads[hIdx];
    const pts: number[] = [];
    let maxF = 0;
    let inViewAny = false;
    let guard = 0;

    while (cur >= 0 && guard++ < maxWalk) {
      const gx = cur % gridW;
      const gy = (cur - gx) / gridW;
      const [nx, ny] = gridToViewNorm(gx, gy);
      const f = flux[cur];
      if (f > maxF) maxF = f;
      if (nx >= -0.05 && nx <= 1.05 && ny >= -0.05 && ny <= 1.05) {
        inViewAny = true;
      }
      pts.push(nx, ny, f);

      if (traced[cur]) break;
      traced[cur] = 1;

      const nxt = flowTarget[cur];
      if (nxt < 0) break;
      if (elev[nxt] < 0) {
        const ngx = nxt % gridW;
        const ngy = (nxt - ngx) / gridW;
        const [nnx, nny] = gridToViewNorm(ngx, ngy);
        pts.push(nx * 0.35 + nnx * 0.65, ny * 0.35 + nny * 0.65, f);
        break;
      }
      if (rawLake[nxt] >= 0.5) {
        const ngx = nxt % gridW;
        const ngy = (nxt - ngx) / gridW;
        const [nnx, nny] = gridToViewNorm(ngx, ngy);
        pts.push(nnx, nny, f);
        break;
      }
      cur = nxt;
    }

    if (inViewAny && pts.length >= 9) {
      polylines.push({
        points: smoothRiverPolyline(pts),
        maxFlux: maxF,
      });
    }
  }

  return {
    gridW,
    gridH,
    padRatio,
    lakeMask,
    lakeKind,
    valleyCarve,
    polylines,
  };
}

/** 俯瞰ズーム時（>= 2600 km）用の整理済み全球河川ポリラインを任意アスペクト比ビューポートへ変換 */
function extractGlobalRiverPolylinesForViewport(
  ctx: RegionalBaseContext,
  viewport: MercatorViewport,
  aspect: number
): RegionalRiverPolyline[] {
  const segs = ctx.riverSegments;
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const minMy = viewport.centerY - spanY * 0.5;
  const maxWrap = Math.ceil(spanX * 0.5 + 0.55);
  const out: RegionalRiverPolyline[] = [];

  for (let i = 0; i < segs.length; i += 5) {
    const lon0 = segs[i];
    const lat0 = segs[i + 1];
    const lon1 = segs[i + 2];
    const lat1 = segs[i + 3];
    const flux = segs[i + 4];
    if (Math.abs(lon1 - lon0) > Math.PI) continue;

    const [mx0Raw, my0] = lonLatToMercatorNorm(lon0, lat0);
    const [mx1Raw, my1] = lonLatToMercatorNorm(lon1, lat1);
    if (
      Math.max(my0, my1) < minMy - spanY * 0.1 ||
      Math.min(my0, my1) > minMy + spanY * 1.1
    ) {
      continue;
    }
    if (Math.abs(mx1Raw - mx0Raw) > 0.45) continue;

    const y0 = (my0 - minMy) / spanY;
    const y1 = (my1 - minMy) / spanY;

    for (let shift = -maxWrap; shift <= maxWrap; shift++) {
      const mx0 = mx0Raw + shift;
      const mx1 = mx1Raw + shift;
      if (Math.max(mx0, mx1) < minMx - spanX * 0.08 || Math.min(mx0, mx1) > minMx + spanX * 1.08) {
        continue;
      }
      const x0 = (mx0 - minMx) / spanX;
      const x1 = (mx1 - minMx) / spanX;
      const dx = x1 - x0;
      const dy = y1 - y0;
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;
      const nx = -dy / len;
      const ny = dx / len;
      const sv = lon0 * 17.3 + lat0 * 31.7 + lon1 * 11.1 + lat1 * 23.9;
      const r1 = (Math.sin(sv * 127.1 + 311.7) * 43758.5453) % 1;
      const r2 = (Math.sin(sv * 269.5 + 183.3) * 43758.5453) % 1;
      const o1 = (r1 * 2 - 1) * len * 0.16;
      const o2 = (r2 * 2 - 1) * len * 0.16;

      out.push({
        points: new Float32Array([
          x0, y0, flux,
          x0 + dx * 0.33 + nx * o1, y0 + dy * 0.33 + ny * o1, flux,
          x0 + dx * 0.67 + nx * o2, y0 + dy * 0.67 + ny * o2, flux,
          x1, y1, flux,
        ]),
        maxFlux: flux,
      });
    }
  }
  return out;
}

/**
 * Web メルカトル動的 LOD ビューポートを Web Worker 内でネイティブ解像度レンダリングする。
 */
export function renderRegionalViewport(
  ctx: RegionalBaseContext,
  viewport: MercatorViewport,
  width: number,
  height: number,
  layer: MapLayer,
  showHydrology: boolean,
  showGraticule: boolean,
  showBorders = true,
  showHumanGeo = true
): RegionalRenderResult {
  const t0 = performance.now();
  const aspect = width / Math.max(1, height);
  const viewWidthKm = computeMercatorViewWidthKm(viewport, aspect);
  const kmPerPx = viewWidthKm / width;
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const minMy = viewport.centerY - spanY * 0.5;

  const useLocalHydrology =
    viewWidthKm / Math.max(1, aspect) < 2800 &&
    (layer === "hydrology" ||
      ((layer === "atlas" ||
        layer === "political" ||
        layer === "satellite" ||
        layer === "terrain" ||
        layer === "biome") &&
        showHydrology));

  const localHydro = useLocalHydrology
    ? computeLocalHydrology(ctx, viewport, viewWidthKm, aspect)
    : null;

  const { baseGrid } = ctx;
  const bw = baseGrid.width;
  const bh = baseGrid.height;
  const total = width * height;

  const elevation = new Float32Array(total);
  const waterBodyType = new Uint8Array(total);
  const lakeCov = new Float32Array(total);
  const pixelRealmId = new Uint8Array(total);
  pixelRealmId.fill(REALM_NONE);
  const rgba = new Uint8ClampedArray(total * 4);

  // 各列の経度・sin/cos を事前計算
  const lonTable = new Float32Array(width);
  const cosLonTable = new Float32Array(width);
  const sinLonTable = new Float32Array(width);
  const fxTable = new Float32Array(width);
  const nxNearestTable = new Int32Array(width);

  for (let px = 0; px < width; px++) {
    const mx = wrapUnit(minMx + ((px + 0.5) / width) * spanX);
    const lon = mx * TWO_PI - Math.PI;
    lonTable[px] = lon;
    cosLonTable[px] = Math.cos(lon);
    sinLonTable[px] = Math.sin(lon);
    const fx = mx * bw - 0.5;
    fxTable[px] = fx;
    nxNearestTable[px] = ((Math.round(fx) % bw) + bw) % bw;
  }

  // Pass 1: ネイティブピクセル解像度の詳細標高場 & 滑らか湖沼カバレッジを評価
  for (let py = 0; py < height; py++) {
    const my = Math.max(0.0005, Math.min(0.9995, minMy + ((py + 0.5) / height) * spanY));
    const lat = 2 * Math.atan(Math.exp((0.5 - my) * TWO_PI)) - HALF_PI;
    const cosLat = Math.cos(lat);
    const sinLat = Math.sin(lat);
    const fy = ((HALF_PI - lat) / Math.PI) * bh - 0.5;
    const nyNearest = Math.max(0, Math.min(bh - 1, Math.round(fy)));
    const baseRow = nyNearest * bw;
    const row = py * width;

    // ローカル水文グリッドへのマッピング Y
    let hyF = 0;
    if (localHydro) {
      const v = (py + 0.5) / height;
      hyF = ((v + localHydro.padRatio) / (1 + localHydro.padRatio * 2)) * localHydro.gridH - 0.5;
    }

    for (let px = 0; px < width; px++) {
      const fx = fxTable[px];
      const hBase = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx, fy);
      const hL = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx - 1.5, fy);
      const hR = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx + 1.5, fy);
      const hU = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx, fy - 1.5);
      const hD = sampleBilinearScalar(baseGrid.elevation, bw, bh, fx, fy + 1.5);
      const macroSlope = Math.hypot(hR - hL, hD - hU) * 0.5;

      const sx = cosLat * cosLonTable[px];
      const sy = sinLat;
      const sz = cosLat * sinLonTable[px];

      let h = evalDetailedElevation(ctx, hBase, macroSlope, sx, sy, sz, kmPerPx);
      const idx = row + px;

      if (localHydro) {
        const u = (px + 0.5) / width;
        const hxF = ((u + localHydro.padRatio) / (1 + localHydro.padRatio * 2)) * localHydro.gridW - 0.5;
        const carve = sampleBilinearScalar(localHydro.valleyCarve, localHydro.gridW, localHydro.gridH, hxF, hyF);
        if (carve > 0 && h > 2) {
          h = Math.max(2, h - carve * 0.7);
        }
        const lm = sampleBilinearScalar(localHydro.lakeMask, localHydro.gridW, localHydro.gridH, hxF, hyF);
        if (h >= 0 && lm > 0.36) {
          lakeCov[idx] = Math.max(0, Math.min(1, (lm - 0.38) / 0.16));
          if (lm >= 0.46) {
            const hxN = Math.max(0, Math.min(localHydro.gridW - 1, Math.round(hxF)));
            const hyN = Math.max(0, Math.min(localHydro.gridH - 1, Math.round(hyF)));
            waterBodyType[idx] =
              localHydro.lakeKind[hyN * localHydro.gridW + hxN] || WATER_BODY_FRESHWATER_LAKE;
          }
        }
      } else {
        const wb = baseGrid.waterBodyType[baseRow + nxNearestTable[px]];
        if (h >= 0 && wb !== WATER_BODY_NONE) {
          waterBodyType[idx] = wb;
          lakeCov[idx] = 1;
        }
      }

      elevation[idx] = h;
      if (h >= 0) {
        // ベース格子の矩形階段を消すため球面3Dドメインワープで滑らかな自然国境線としてサンプリング
        const bwx = fx + 1.35 * ctx.warpNoise.noise3D(sx * 22 + 1.7, sy * 22, sz * 22);
        const bwy = fy + 1.35 * ctx.warpNoise.noise3D(sx * 22, sy * 22 + 6.3, sz * 22);
        const rnx = ((Math.round(bwx) % bw) + bw) % bw;
        const rny = Math.max(0, Math.min(bh - 1, Math.round(bwy)));
        let rid = baseGrid.realmId[rny * bw + rnx];
        if (rid === REALM_NONE) {
          // 沿岸の微細陸地でも近傍セルの国家帰属を拾って海際で無主地化しないようにする
          const nxL = (rnx - 1 + bw) % bw;
          const nxR = (rnx + 1) % bw;
          const nyU = Math.max(0, rny - 1) * bw;
          const nyD = Math.min(bh - 1, rny + 1) * bw;
          const cands = [
            baseGrid.realmId[rny * bw + nxL],
            baseGrid.realmId[rny * bw + nxR],
            baseGrid.realmId[nyU + rnx],
            baseGrid.realmId[nyD + rnx],
          ];
          for (let c = 0; c < 4; c++) {
            if (cands[c] !== REALM_NONE) {
              rid = cands[c];
              break;
            }
          }
        }
        pixelRealmId[idx] = rid;
      }
    }
  }

  // Pass 2: 陰影起伏・サブピクセルアンチエイリアス海岸線・等高線・全レイヤー彩色
  // 1px の物理距離 (m) に応じた自然で立体感のある陰影勾配スケール
  const pixelMeters = Math.max(50, kmPerPx * 1000);
  const landExaggeration = viewWidthKm < 250 ? 3.4 : viewWidthKm < 1200 ? 4.2 : 5.2;
  const seaExaggeration = 0.7;

  // 地図アプリ風の淡い等高線間隔（ズームに応じて自動変化）
  const contourIntervalM =
    viewWidthKm < 140 ? 100 : viewWidthKm < 450 ? 200 : viewWidthKm < 1400 ? 500 : 0;

  for (let py = 0; py < height; py++) {
    const my = Math.max(0.0005, Math.min(0.9995, minMy + ((py + 0.5) / height) * spanY));
    const lat = 2 * Math.atan(Math.exp((0.5 - my) * TWO_PI)) - HALF_PI;
    const absLatDeg = Math.abs((lat * 180) / Math.PI);
    const fy = ((HALF_PI - lat) / Math.PI) * bh - 0.5;
    const nyNearest = Math.max(0, Math.min(bh - 1, Math.round(fy)));
    const baseRow = nyNearest * bw;

    const row = py * width;
    const rowUp = Math.max(0, py - 1) * width;
    const rowDown = Math.min(height - 1, py + 1) * width;

    for (let px = 0; px < width; px++) {
      const idx = row + px;
      const h = elevation[idx];
      const pxL = Math.max(0, px - 1);
      const pxR = Math.min(width - 1, px + 1);
      const dzdx = (elevation[row + pxR] - elevation[row + pxL]) * 0.5;
      const dzdy = (elevation[rowDown + px] - elevation[rowUp + px]) * 0.5;
      const gradPx = Math.hypot(dzdx, dzdy);

      const scale = (h >= 0 ? landExaggeration : seaExaggeration) / pixelMeters;
      const nx = -dzdx * scale;
      const ny = -dzdy * scale;
      const invN = 1 / Math.hypot(nx, ny, 1);
      const light = Math.max(0, Math.min(1, (-0.58 * nx - 0.56 * ny + 0.59) * invN));
      const shade = h >= 0 ? 0.76 + 0.36 * light : 0.94 + 0.09 * light;

      // サブピクセル海岸線カバレッジ (0=完全海, 1=完全陸): 常に約 1.3px 幅の鮮明なアンチエイリアス輪郭を保つ
      const signedPx = h / Math.max(0.85, gradPx);
      const landCov = smoothstep(-0.65, 0.65, signedPx);
      const coastEdge = Math.exp(-signedPx * signedPx * 2.8);

      const fx = fxTable[px];
      const bIdx = baseRow + nxNearestTable[px];
      const tempC = sampleBilinearScalar(baseGrid.temperatureC, bw, bh, fx, fy);
      const tempRangeC = sampleBilinearScalar(baseGrid.tempRangeC, bw, bh, fx, fy);
      const precipMm = sampleBilinearScalar(baseGrid.precipitationMm, bw, bh, fx, fy);
      const oceanAnom = sampleBilinearScalar(baseGrid.oceanTempAnomalyC, bw, bh, fx, fy);
      const rFlux = sampleBilinearScalar(baseGrid.riverFluxM3s, bw, bh, fx, fy);

      const rid = pixelRealmId[idx];
      const checkBorder = (showBorders || layer === "political") && h >= 0 && rid !== REALM_NONE;
      let isRealmBorder = false;
      if (checkBorder) {
        const rL = pixelRealmId[row + pxL];
        const rR = pixelRealmId[row + pxR];
        const rU = pixelRealmId[rowUp + px];
        const rD = pixelRealmId[rowDown + px];
        isRealmBorder =
          (elevation[row + pxL] >= 0 && rL !== rid) ||
          (elevation[row + pxR] >= 0 && rR !== rid) ||
          (elevation[rowUp + px] >= 0 && rU !== rid) ||
          (elevation[rowDown + px] >= 0 && rD !== rid);
      }

      let r = 0;
      let g = 0;
      let b = 0;

      if (layer === "political") {
        const [sr, sg, sb] = atlasOceanColor(Math.min(-1, h));
        const seaMod = 0.97 + 0.05 * light;
        const oR = sr * seaMod;
        const oG = sg * seaMod;
        const oB = sb * seaMod;

        const realm = rid !== REALM_NONE ? ctx.realms[rid] : undefined;
        const baseCol: [number, number, number] = realm ? realm.color : [224, 226, 220];
        const reliefMod = 0.84 + 0.22 * light;
        let lR = baseCol[0] * reliefMod;
        let lG = baseCol[1] * reliefMod;
        let lB = baseCol[2] * reliefMod;

        const lc = showHydrology ? lakeCov[idx] : 0;
        if (lc > 0) {
          lR = lR + (146 - lR) * lc;
          lG = lG + (206 - lG) * lc;
          lB = lB + (238 - lB) * lc;
        }

        if (isRealmBorder) {
          lR = lR * 0.36 + 76 * 0.64;
          lG = lG * 0.36 + 44 * 0.64;
          lB = lB * 0.36 + 56 * 0.64;
        }

        r = oR + (lR - oR) * landCov;
        g = oG + (lG - oG) * landCov;
        b = oB + (lB - oB) * landCov;

        if (coastEdge > 0.04) {
          const a = coastEdge * 0.56;
          r = r * (1 - a) + 84 * a;
          g = g * (1 - a) + 144 * a;
          b = b * (1 - a) + 186 * a;
        }
      } else if (layer === "atlas") {
        const [sr, sg, sb] = atlasOceanColor(Math.min(-1, h));
        const seaMod = 0.97 + 0.05 * light;
        const oR = sr * seaMod;
        const oG = sg * seaMod;
        const oB = sb * seaMod;

        const [lr0, lg0, lb0] = atlasLandColor(
          Math.max(0, h),
          absLatDeg,
          tempC,
          tempRangeC,
          precipMm
        );
        // 地図アプリ風の鮮明で立体感のあるレリーフ陰影
        const reliefMod = 0.83 + 0.23 * light;
        let lR = lr0 * reliefMod;
        let lG = lg0 * reliefMod;
        let lB = lb0 * reliefMod;

        // ズーム時は極淡い等高線アクセントで地形の段差を直感的に読めるようにする
        if (contourIntervalM > 0 && h > 40) {
          const mod = h % contourIntervalM;
          const distToLine = Math.min(mod, contourIntervalM - mod);
          const linePx = distToLine / Math.max(2, gradPx);
          if (linePx < 0.85) {
            const cAlpha = (1 - linePx / 0.85) * 0.14;
            lR = lR * (1 - cAlpha) + 126 * cAlpha;
            lG = lG * (1 - cAlpha) + 148 * cAlpha;
            lB = lB * (1 - cAlpha) + 126 * cAlpha;
          }
        }

        // 滑らか湖沼ブレンド
        const lc = showHydrology ? lakeCov[idx] : 0;
        if (lc > 0) {
          const isSalt = waterBodyType[idx] === WATER_BODY_SALT_LAKE;
          const lkR = isSalt ? 162 : 146;
          const lkG = isSalt ? 218 : 206;
          const lkB = isSalt ? 228 : 238;
          lR = lR + (lkR - lR) * lc;
          lG = lG + (lkG - lG) * lc;
          lB = lB + (lkB - lB) * lc;
        }

        // 繊細な国境ライン（地図アプリ上で自然地形を邪魔しない上品な深紅グレー）
        if (isRealmBorder) {
          lR = lR * 0.42 + 136 * 0.58;
          lG = lG * 0.42 + 68 * 0.58;
          lB = lB * 0.42 + 84 * 0.58;
        }

        r = oR + (lR - oR) * landCov;
        g = oG + (lG - oG) * landCov;
        b = oB + (lB - oB) * landCov;

        // くっきり滑らかな海岸線ライン（Google マップ風の淡いシアン境界）
        if (coastEdge > 0.04) {
          const a = coastEdge * 0.58;
          r = r * (1 - a) + 88 * a;
          g = g * (1 - a) + 154 * a;
          b = b * (1 - a) + 196 * a;
        }
      } else if (layer === "satellite") {
        const [sr, sg, sb] = satelliteOceanColor(
          Math.min(-1, h),
          absLatDeg,
          lonTable[px],
          tempC,
          oceanAnom
        );
        const oR = sr * (0.94 + 0.09 * light);
        const oG = sg * (0.94 + 0.09 * light);
        const oB = sb * (0.94 + 0.09 * light);

        const [lr0, lg0, lb0] = satelliteLandColor(
          Math.max(0, h),
          absLatDeg,
          tempC,
          tempRangeC,
          precipMm,
          rFlux
        );
        let lR = lr0 * (0.74 + 0.42 * light);
        let lG = lg0 * (0.74 + 0.42 * light);
        let lB = lb0 * (0.74 + 0.42 * light);

        const lc = showHydrology ? lakeCov[idx] : 0;
        if (lc > 0) {
          const isSalt = waterBodyType[idx] === WATER_BODY_SALT_LAKE;
          const lkR = isSalt ? 104 : 38;
          const lkG = isSalt ? 176 : 116;
          const lkB = isSalt ? 184 : 178;
          lR = lR + (lkR - lR) * lc;
          lG = lG + (lkG - lG) * lc;
          lB = lB + (lkB - lB) * lc;
        }

        if (isRealmBorder) {
          lR = lR * 0.45 + 236 * 0.55;
          lG = lG * 0.45 + 198 * 0.55;
          lB = lB * 0.45 + 132 * 0.55;
        }

        r = oR + (lR - oR) * landCov;
        g = oG + (lG - oG) * landCov;
        b = oB + (lB - oB) * landCov;
      } else if (layer === "terrain") {
        const [sr, sg, sb] = terrainHypsometricColor(Math.min(-1, h));
        const oR = sr * (0.94 + 0.09 * light);
        const oG = sg * (0.94 + 0.09 * light);
        const oB = sb * (0.94 + 0.09 * light);

        const [lr0, lg0, lb0] = terrainHypsometricColor(Math.max(0, h));
        let lR = lr0 * shade;
        let lG = lg0 * shade;
        let lB = lb0 * shade;
        const lc = showHydrology ? lakeCov[idx] : 0;
        if (lc > 0) {
          lR = lR + (46 - lR) * lc;
          lG = lG + (128 - lG) * lc;
          lB = lB + (186 - lB) * lc;
        }
        r = oR + (lR - oR) * landCov;
        g = oG + (lG - oG) * landCov;
        b = oB + (lB - oB) * landCov;
      } else if (layer === "biome") {
        const [lr0, lg0, lb0] = discreteBiomeColor(
          h >= 0 ? baseGrid.biomeId[bIdx] : BIOME_OCEAN
        );
        const mod = 0.84 + 0.24 * light;
        let lR = lr0 * mod;
        let lG = lg0 * mod;
        let lB = lb0 * mod;
        const lc = showHydrology ? lakeCov[idx] : 0;
        if (lc > 0) {
          lR = lR + (46 - lR) * lc;
          lG = lG + (136 - lG) * lc;
          lB = lB + (204 - lB) * lc;
        }
        r = 16 + (lR - 16) * landCov;
        g = 36 + (lG - 36) * landCov;
        b = 68 + (lB - 68) * landCov;
      } else if (layer === "hydrology") {
        const fluxT = Math.max(0, Math.min(1, Math.log10(1 + rFlux) / 4.2));
        let lR = (36 + 2 * fluxT) * (0.78 + 0.32 * light);
        let lG = (44 + 64 * fluxT) * (0.78 + 0.32 * light);
        let lB = (54 + 98 * fluxT) * (0.78 + 0.32 * light);
        const lc = lakeCov[idx];
        if (lc > 0) {
          lR = lR + (56 - lR) * lc;
          lG = lG + (174 - lG) * lc;
          lB = lB + (242 - lB) * lc;
        }
        r = 11 + (lR - 11) * landCov;
        g = 22 + (lG - 22) * landCov;
        b = 44 + (lB - 44) * landCov;
      } else if (layer === "elevation") {
        [r, g, b] = scientificElevationColor(h);
        const mod = 0.82 + 0.28 * light;
        r *= mod;
        g *= mod;
        b *= mod;
      } else if (layer === "plates") {
        const pid = baseGrid.plateId[bIdx];
        const base = ctx.plates[pid]?.color ?? [140, 140, 140];
        const landBoost = 0.58 + 0.47 * landCov;
        r = base[0] * landBoost * (0.86 + 0.2 * shade);
        g = base[1] * landBoost * (0.86 + 0.2 * shade);
        b = base[2] * landBoost * (0.86 + 0.2 * shade);
        const bType = baseGrid.boundaryType[bIdx];
        if (bType !== 0 && baseGrid.plateId[baseRow + ((nxNearestTable[px] + 1) % bw)] !== pid) {
          [r, g, b] = boundaryOverlayColor(bType);
        }
      } else if (layer === "crust") {
        const isCont = baseGrid.crustType[bIdx] === 1;
        if (isCont) {
          const lR = 216 * shade;
          const lG = 176 * shade;
          const lB = 114 * shade;
          const sR = 92 * shade;
          const sG = 166 * shade;
          const sB = 186 * shade;
          r = sR + (lR - sR) * landCov;
          g = sG + (lG - sG) * landCov;
          b = sB + (lB - sB) * landCov;
        } else {
          const depthT = Math.max(0, Math.min(1, (-h - 2000) / 5500));
          r = (42 - 26 * depthT) * shade;
          g = (72 - 38 * depthT) * shade;
          b = (118 - 44 * depthT) * shade;
        }
      } else if (layer === "temperature") {
        const [tr, tg, tb] = temperatureColor(tempC);
        const mod = 0.72 + (0.12 + 0.26 * light) * landCov;
        r = tr * mod;
        g = tg * mod;
        b = tb * mod;
        if (coastEdge > 0.08) {
          r *= 1 - coastEdge * 0.42;
          g *= 1 - coastEdge * 0.42;
          b *= 1 - coastEdge * 0.42;
        }
      } else if (layer === "precipitation") {
        const [pr, pg, pb] = precipitationLandColor(precipMm);
        const lR = pr * (0.82 + 0.3 * light);
        const lG = pg * (0.82 + 0.3 * light);
        const lB = pb * (0.82 + 0.3 * light);
        const pt = Math.max(0, Math.min(1, precipMm / 2600));
        const sR = 14 + 14 * pt;
        const sG = 28 + 34 * pt;
        const sB = 54 + 54 * pt;
        r = sR + (lR - sR) * landCov;
        g = sG + (lG - sG) * landCov;
        b = sB + (lB - sB) * landCov;
      } else if (layer === "currents") {
        const elevT = Math.max(0, Math.min(1, h / 5500));
        const lR = (48 + 78 * elevT) * shade;
        const lG = (56 + 68 * elevT) * shade;
        const lB = (64 + 62 * elevT) * shade;
        const [cr, cg, cb] = oceanCurrentAnomalyColor(oceanAnom);
        const sR = cr * (0.88 + 0.16 * shade);
        const sG = cg * (0.88 + 0.16 * shade);
        const sB = cb * (0.88 + 0.16 * shade);
        r = sR + (lR - sR) * landCov;
        g = sG + (lG - sG) * landCov;
        b = sB + (lB - sB) * landCov;
      }

      const o = idx * 4;
      rgba[o] = clampByte(r);
      rgba[o + 1] = clampByte(g);
      rgba[o + 2] = clampByte(b);
      rgba[o + 3] = 255;
    }
  }

  const shouldDrawRivers =
    layer === "hydrology" ||
    ((layer === "atlas" ||
      layer === "political" ||
      layer === "satellite" ||
      layer === "terrain" ||
      layer === "biome") &&
      showHydrology);

  const riverPolylines = shouldDrawRivers
    ? localHydro
      ? localHydro.polylines
      : extractGlobalRiverPolylinesForViewport(ctx, viewport, aspect)
    : [];

  return {
    width,
    height,
    viewport,
    viewWidthKm,
    layer,
    showHydrology,
    showGraticule,
    showBorders,
    showHumanGeo,
    rgba,
    elevation,
    waterBodyType,
    riverPolylines,
    usedLocalHydrology: Boolean(localHydro),
    renderTimeMs: Math.round(performance.now() - t0),
  };
}

/**
 * Worker から返された RegionalRenderResult をキャンバスへ合成描画する
 * （ピクセル転写 + 滑らかな河川ベクター + ナポレオン時代人文オーバーレイ + 適応グリッド + 縮尺バー）。
 */
export function compositeRegionalCanvas(
  canvas: HTMLCanvasElement,
  result: RegionalRenderResult,
  world: WorldTectonicsData,
  grid: BakedMapGrid
): void {
  const { width, height, viewport, viewWidthKm, layer, showGraticule, showHumanGeo } = result;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const img = ctx.createImageData(width, height);
  img.data.set(result.rgba);
  ctx.putImageData(img, 0, 0);

  const scaleFactor = Math.min(width, height) / 960;
  const isLightTheme = layer === "atlas" || layer === "political";

  // 1. 滑らか河川ベクター描画
  if (result.riverPolylines.length > 0) {
    drawRegionalRivers(ctx, result, scaleFactor);
  }

  // 2. ズーム適応型 緯線・経線グリッド
  if (showGraticule) {
    drawAdaptiveMercatorGraticule(ctx, viewport, width, height, isLightTheme, scaleFactor);
  }

  // 3. ナポレオン戦争時代の人文オーバーレイ（帝国街道・地方街道・帆船航路・都市・局所集落・カタカナ地名）
  if (
    showHumanGeo &&
    (layer === "atlas" || layer === "political" || layer === "satellite" || layer === "terrain")
  ) {
    drawRegionalHumanOverlay(ctx, result, world, grid, isLightTheme, scaleFactor);
  }

  // 4. プレート運動矢印 / 風・海流矢印
  if (layer === "plates") {
    drawMercatorPlateArrows(ctx, world, viewport, width, height, scaleFactor);
  } else if (layer === "currents") {
    drawMercatorCurrentArrows(ctx, grid, viewport, width, height, scaleFactor);
  }

  // 5. 地図左下の縮尺スケールバー
  drawScaleBar(ctx, viewWidthKm, width, height, isLightTheme, scaleFactor);
}

function drawRegionalRivers(
  ctx: CanvasRenderingContext2D,
  result: RegionalRenderResult,
  scaleFactor: number
): void {
  const { width, height, layer, riverPolylines, usedLocalHydrology } = result;
  const isAtlas = layer === "atlas" || layer === "political";
  const isHydro = layer === "hydrology";

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // 参照流量スケール（ローカル詳細水系は小支流まで描くため基準を自動調整）
  const refFlux = usedLocalHydrology ? 12 : 450;

  for (let p = 0; p < riverPolylines.length; p++) {
    const pts = riverPolylines[p].points;
    const count = pts.length / 3;
    if (count < 2) continue;

    // 流量に応じた太さを滑らかに変えるため短い区間ごとに描画
    for (let i = 0; i < count - 1; i++) {
      const x0 = pts[i * 3] * width;
      const y0 = pts[i * 3 + 1] * height;
      const f0 = pts[i * 3 + 2];
      const x1 = pts[(i + 1) * 3] * width;
      const y1 = pts[(i + 1) * 3 + 1] * height;
      const f1 = pts[(i + 1) * 3 + 2];
      const fAvg = (f0 + f1) * 0.5;

      const logF = Math.max(0, Math.log10(Math.max(refFlux, fAvg) / refFlux));
      const baseW = (isHydro ? 1.05 : isAtlas ? 0.95 : 0.8) + logF * (usedLocalHydrology ? 1.55 : 1.05);
      const lineW = Math.min(7.5, baseW) * scaleFactor;

      if (isAtlas) {
        // 地図アプリ風: 淡い水色本流に繊細な濃い水色の外縁を添える
        ctx.strokeStyle = "rgba(104, 174, 218, 0.72)";
        ctx.lineWidth = lineW + 0.9 * scaleFactor;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();

        ctx.strokeStyle = "rgba(154, 212, 244, 0.96)";
        ctx.lineWidth = Math.max(0.75 * scaleFactor, lineW - 0.15 * scaleFactor);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      } else {
        const alpha = Math.min(0.94, (isHydro ? 0.65 : 0.56) + logF * 0.22);
        ctx.strokeStyle = isHydro
          ? `rgba(88, 210, 255, ${alpha.toFixed(2)})`
          : `rgba(38, 126, 204, ${alpha.toFixed(2)})`;
        ctx.lineWidth = lineW;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function pickGraticuleStepDeg(spanDeg: number): number {
  const candidates = [30, 15, 10, 5, 2, 1, 0.5, 0.2, 0.1];
  for (const c of candidates) {
    if (spanDeg / c >= 3.2) return c;
  }
  return 0.1;
}

function drawAdaptiveMercatorGraticule(
  ctx: CanvasRenderingContext2D,
  viewport: MercatorViewport,
  width: number,
  height: number,
  isLightTheme: boolean,
  scaleFactor: number
): void {
  const aspect = width / Math.max(1, height);
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const maxMx = viewport.centerX + spanX * 0.5;
  const minMy = Math.max(0.001, viewport.centerY - spanY * 0.5);
  const maxMy = Math.min(0.999, viewport.centerY + spanY * 0.5);

  const spanLonDeg = spanX * 360;
  const stepDeg = pickGraticuleStepDeg(spanLonDeg);
  const minLonDeg = minMx * 360 - 180;
  const maxLonDeg = maxMx * 360 - 180;
  const topLatDeg = (mercatorNormToLonLat(0.5, minMy).lat * 180) / Math.PI;
  const botLatDeg = (mercatorNormToLonLat(0.5, maxMy).lat * 180) / Math.PI;

  ctx.save();
  ctx.lineWidth = Math.max(0.8, 0.9 * scaleFactor);
  ctx.font = `500 ${Math.round(11 * scaleFactor)}px system-ui, sans-serif`;

  const lineCol = isLightTheme ? "rgba(44, 82, 114, 0.18)" : "rgba(255, 255, 255, 0.16)";
  const eqCol = isLightTheme ? "rgba(218, 68, 68, 0.42)" : "rgba(255, 232, 160, 0.38)";
  const labelCol = isLightTheme ? "rgba(32, 62, 88, 0.72)" : "rgba(220, 234, 252, 0.68)";

  // 経線
  const startLon = Math.ceil(minLonDeg / stepDeg) * stepDeg;
  for (let lonDeg = startLon; lonDeg <= maxLonDeg + 1e-6; lonDeg += stepDeg) {
    const mx = (lonDeg + 180) / 360;
    const x = ((mx - minMx) / spanX) * width;
    if (x < 0 || x > width) continue;
    ctx.strokeStyle = lineCol;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();

    const wrapped = ((((lonDeg + 180) % 360) + 360) % 360) - 180;
    const label = `${Math.abs(wrapped).toFixed(stepDeg < 1 ? 1 : 0)}°${wrapped >= 0 ? "E" : "W"}`;
    ctx.fillStyle = labelCol;
    ctx.fillText(label, x + 4 * scaleFactor, 15 * scaleFactor);
  }

  // 緯線
  const startLat = Math.ceil(botLatDeg / stepDeg) * stepDeg;
  for (let latDeg = startLat; latDeg <= topLatDeg + 1e-6; latDeg += stepDeg) {
    if (Math.abs(latDeg) > 84) continue;
    const [, my] = lonLatToMercatorNorm(0, (latDeg * Math.PI) / 180);
    const y = ((my - minMy) / spanY) * height;
    if (y < 0 || y > height) continue;
    ctx.strokeStyle = Math.abs(latDeg) < 1e-4 ? eqCol : lineCol;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();

    const label =
      Math.abs(latDeg) < 1e-4
        ? "赤道 0°"
        : `${Math.abs(latDeg).toFixed(stepDeg < 1 ? 1 : 0)}°${latDeg >= 0 ? "N" : "S"}`;
    ctx.fillStyle = labelCol;
    ctx.fillText(label, 6 * scaleFactor, y - 4 * scaleFactor);
  }

  ctx.restore();
}

interface LabelRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface LocalVillage {
  nx: number;
  ny: number;
  name: string;
  isPort: boolean;
}

/** 2D ポリラインの Chaikin 1 パス平滑化（街道・航路を自然な曲線にする） */
function smooth2DPath(coords: number[]): number[] {
  const count = coords.length / 2;
  if (count <= 2) return coords;
  const out: number[] = [coords[0], coords[1]];
  for (let i = 0; i < count - 1; i++) {
    const x0 = coords[i * 2];
    const y0 = coords[i * 2 + 1];
    const x1 = coords[(i + 1) * 2];
    const y1 = coords[(i + 1) * 2 + 1];
    out.push(x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25);
    out.push(x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75);
  }
  out.push(coords[(count - 1) * 2], coords[(count - 1) * 2 + 1]);
  return out;
}

/**
 * 広域・都道府県スケール（幅 < 650 km）で決定論的に小規模な宿場・村落・漁村をオンデマンド生成する。
 * 空間セル座標で固定シード化するため、パンしても集落の位置・名前が一切ブレない。
 */
function generateLocalVillagesForViewport(
  result: RegionalRenderResult,
  world: WorldTectonicsData,
  grid: BakedMapGrid
): LocalVillage[] {
  const { width, height, viewport, viewWidthKm, elevation, waterBodyType } = result;
  if (viewWidthKm > 650) return [];

  const aspect = width / Math.max(1, height);
  const cellDiv = viewWidthKm < 190 ? 1536 : 512;
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const minMy = viewport.centerY - spanY * 0.5;

  const gxMin = Math.floor(minMx * cellDiv);
  const gxMax = Math.floor((minMx + spanX) * cellDiv);
  const gyMin = Math.max(0, Math.floor(minMy * cellDiv));
  const gyMax = Math.min(cellDiv - 1, Math.floor((minMy + spanY) * cellDiv));

  const villages: LocalVillage[] = [];
  const used = new Set<string>();

  for (let cy = gyMin; cy <= gyMax; cy++) {
    for (let cx = gxMin; cx <= gxMax; cx++) {
      const wrappedCx = ((cx % cellDiv) + cellDiv) % cellDiv;
      const cellRng = new SeededRng(`${world.params.seed}:v:${cellDiv}:${wrappedCx}:${cy}`);
      const mx = (cx + 0.18 + cellRng.next() * 0.64) / cellDiv;
      const my = (cy + 0.18 + cellRng.next() * 0.64) / cellDiv;
      const nx = (mx - minMx) / spanX;
      const ny = (my - minMy) / spanY;
      if (nx < 0.03 || nx > 0.97 || ny < 0.03 || ny > 0.97) continue;

      const px = Math.max(2, Math.min(width - 3, Math.floor(nx * width)));
      const py = Math.max(2, Math.min(height - 3, Math.floor(ny * height)));
      const idx = py * width + px;
      const h = elevation[idx];
      if (h < 3 || h > 950 || waterBodyType[idx] !== WATER_BODY_NONE) continue;

      // 急峻な崖は除外し、平野・緩斜面・湾奥にのみ集落を置く
      const slope =
        Math.hypot(
          elevation[idx + 2] - elevation[idx - 2],
          elevation[(py + 2) * width + px] - elevation[(py - 2) * width + px]
        ) * 0.25;
      if (slope > 95) continue;

      // 海岸近く（半径 12px 以内に海）なら漁村・小港湾ボーナス
      let nearSea = false;
      const rCheck = Math.max(6, Math.round(width * 0.012));
      for (let d = 0; d < 8; d++) {
        const sx = Math.max(0, Math.min(width - 1, px + DX8[d] * rCheck));
        const sy = Math.max(0, Math.min(height - 1, py + DY8[d] * rCheck));
        if (elevation[sy * width + sx] < 0) {
          nearSea = true;
          break;
        }
      }

      const { lon, lat } = mercatorNormToLonLat(wrapUnit(mx), my);
      const bx = Math.max(0, Math.min(grid.width - 1, Math.floor(((lon + Math.PI) / TWO_PI) * grid.width)));
      const by = Math.max(0, Math.min(grid.height - 1, Math.floor(((HALF_PI - lat) / Math.PI) * grid.height)));
      const bIdx = by * grid.width + bx;
      const rid = grid.realmId[bIdx];
      // 寒冷極地や極乾燥無主地には乱立させない
      if (rid === REALM_NONE && grid.precipitationMm[bIdx] < 240) continue;
      if (grid.temperatureC[bIdx] < -3) continue;

      // 出現確率（沿岸・低地ほど高密度）
      const prob = nearSea ? 0.72 : h < 240 ? 0.48 : 0.25;
      if (cellRng.next() > prob) continue;

      const culture: CultureId =
        rid !== REALM_NONE && world.realms[rid]
          ? world.realms[rid].culture
          : "imperial";
      const name = generateCulturePlaceName(culture, nearSea ? "port" : "village", cellRng, used);
      villages.push({ nx, ny, name, isPort: nearSea });
      if (villages.length >= 28) return villages;
    }
  }

  return villages;
}

/**
 * ナポレオン戦争時代の人文オーバーレイ（帝国街道・地方街道・帆船航路・都市記号・局所集落・衝突回避カタカナ地名）
 */
function drawRegionalHumanOverlay(
  ctx: CanvasRenderingContext2D,
  result: RegionalRenderResult,
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  isLightTheme: boolean,
  scaleFactor: number
): void {
  const { width, height, viewport, viewWidthKm } = result;
  const aspect = width / Math.max(1, height);
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const minMy = viewport.centerY - spanY * 0.5;
  const maxWrap = Math.ceil(spanX * 0.5 + 0.55);

  const projectWithShift = (lon: number, lat: number, shift: number): [number, number] => {
    const [mxRaw, my] = lonLatToMercatorNorm(lon, lat);
    return [((mxRaw + shift - minMx) / spanX) * width, ((my - minMy) / spanY) * height];
  };

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // 1. 帆船航路・地方街道・帝国街道の描画（ワイド画面の東西折り返しコピーにも対応）
  const showPostRoads = viewWidthKm < 7500;
  for (let i = 0; i < world.routes.length; i++) {
    const route = world.routes[i];
    if (route.kind === "post_road" && !showPostRoads) continue;
    const pts = route.points;
    const count = pts.length / 2;
    if (count < 2) continue;

    for (let shift = -maxWrap; shift <= maxWrap; shift++) {
      const chunks: number[][] = [];
      let cur: number[] = [];
      let prevX = 0;
      let prevY = 0;
      let touchesView = false;

      for (let k = 0; k < count; k++) {
        const lon = pts[k * 2];
        const lat = pts[k * 2 + 1];
        const [x, y] = projectWithShift(lon, lat, shift);
        if (
          cur.length > 0 &&
          (Math.abs(x - prevX) > width * 0.35 || Math.abs(y - prevY) > height * 0.42)
        ) {
          if (cur.length >= 4) chunks.push(cur);
          cur = [];
        }
        if (x >= -width * 0.15 && x <= width * 1.15 && y >= -height * 0.15 && y <= height * 1.15) {
          touchesView = true;
        }
        cur.push(x, y);
        prevX = x;
        prevY = y;
      }
      if (cur.length >= 4) chunks.push(cur);
      if (!touchesView || chunks.length === 0) continue;

      for (let c = 0; c < chunks.length; c++) {
        const smooth = smooth2DPath(chunks[c]);
        const sc = smooth.length / 2;

        if (route.kind === "sea_lane") {
          ctx.setLineDash([6 * scaleFactor, 5 * scaleFactor]);
          ctx.strokeStyle = isLightTheme
            ? "rgba(44, 106, 158, 0.48)"
            : "rgba(164, 220, 255, 0.44)";
          ctx.lineWidth = (viewWidthKm < 2000 ? 1.5 : 1.15) * scaleFactor;
          ctx.beginPath();
          ctx.moveTo(smooth[0], smooth[1]);
          for (let k = 1; k < sc; k++) ctx.lineTo(smooth[k * 2], smooth[k * 2 + 1]);
          ctx.stroke();
        } else if (route.kind === "imperial_road") {
          ctx.setLineDash([]);
          const roadW = (viewWidthKm < 600 ? 2.8 : viewWidthKm < 3000 ? 2.1 : 1.4) * scaleFactor;
          ctx.strokeStyle = isLightTheme
            ? "rgba(255, 252, 244, 0.88)"
            : "rgba(18, 22, 30, 0.72)";
          ctx.lineWidth = roadW + 1.5 * scaleFactor;
          ctx.beginPath();
          ctx.moveTo(smooth[0], smooth[1]);
          for (let k = 1; k < sc; k++) ctx.lineTo(smooth[k * 2], smooth[k * 2 + 1]);
          ctx.stroke();

          ctx.strokeStyle = isLightTheme
            ? "rgba(196, 108, 62, 0.88)"
            : "rgba(244, 186, 106, 0.86)";
          ctx.lineWidth = roadW;
          ctx.beginPath();
          ctx.moveTo(smooth[0], smooth[1]);
          for (let k = 1; k < sc; k++) ctx.lineTo(smooth[k * 2], smooth[k * 2 + 1]);
          ctx.stroke();
        } else {
          ctx.setLineDash([]);
          const roadW = (viewWidthKm < 600 ? 1.7 : 1.15) * scaleFactor;
          ctx.strokeStyle = isLightTheme
            ? "rgba(255, 255, 255, 0.75)"
            : "rgba(16, 20, 28, 0.55)";
          ctx.lineWidth = roadW + 1.1 * scaleFactor;
          ctx.beginPath();
          ctx.moveTo(smooth[0], smooth[1]);
          for (let k = 1; k < sc; k++) ctx.lineTo(smooth[k * 2], smooth[k * 2 + 1]);
          ctx.stroke();

          ctx.strokeStyle = isLightTheme
            ? "rgba(162, 132, 92, 0.76)"
            : "rgba(222, 206, 162, 0.72)";
          ctx.lineWidth = roadW;
          ctx.beginPath();
          ctx.moveTo(smooth[0], smooth[1]);
          for (let k = 1; k < sc; k++) ctx.lineTo(smooth[k * 2], smooth[k * 2 + 1]);
          ctx.stroke();
        }
      }
    }
  }
  ctx.setLineDash([]);

  // 2. 広域・都道府県スケール時の局所村落・漁村＆細街路
  const localVillages = generateLocalVillagesForViewport(result, world, grid);
  if (localVillages.length >= 2) {
    ctx.strokeStyle = isLightTheme
      ? "rgba(154, 134, 104, 0.54)"
      : "rgba(226, 214, 178, 0.45)";
    ctx.lineWidth = 1.05 * scaleFactor;
    for (let i = 0; i < localVillages.length; i++) {
      const a = localVillages[i];
      let bestJ = -1;
      let bestD = 0.28;
      for (let j = i + 1; j < localVillages.length; j++) {
        const b = localVillages[j];
        const d = Math.hypot(a.nx - b.nx, a.ny - b.ny);
        if (d < bestD) {
          // 中点が海（水域）を横断する場合は陸上支線道路を引かない
          const mxPx = Math.max(0, Math.min(width - 1, Math.floor(((a.nx + b.nx) * 0.5) * width)));
          const myPx = Math.max(0, Math.min(height - 1, Math.floor(((a.ny + b.ny) * 0.5) * height)));
          if (result.elevation[myPx * width + mxPx] >= 0) {
            bestD = d;
            bestJ = j;
          }
        }
      }
      if (bestJ >= 0) {
        const b = localVillages[bestJ];
        const x0 = a.nx * width;
        const y0 = a.ny * height;
        const x1 = b.nx * width;
        const y1 = b.ny * height;
        const cx = (x0 + x1) * 0.5 + (y0 - y1) * 0.08;
        const cy = (y0 + y1) * 0.5 + (x1 - x0) * 0.08;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.quadraticCurveTo(cx, cy, x1, y1);
        ctx.stroke();
      }
    }
  }

  // 3. ラベル衝突回避レジストリ
  const placedLabels: LabelRect[] = [];
  const tryPlaceLabel = (
    text: string,
    x: number,
    y: number,
    font: string,
    fillColor: string,
    haloColor: string,
    haloWidth: number,
    align: CanvasTextAlign = "center",
    pad = 3
  ): boolean => {
    ctx.font = font;
    const metrics = ctx.measureText(text);
    const w = metrics.width;
    const h = parseInt(font.match(/(\d+)px/)?.[1] || "12", 10) * 1.18;
    const x0 = align === "center" ? x - w * 0.5 - pad : x - pad;
    const x1 = align === "center" ? x + w * 0.5 + pad : x + w + pad;
    const y0 = y - h * 0.5 - pad;
    const y1 = y + h * 0.5 + pad;

    if (x0 < 6 || x1 > width - 6 || y0 < 22 * scaleFactor || y1 > height - 48 * scaleFactor) {
      return false;
    }
    for (let i = 0; i < placedLabels.length; i++) {
      const r = placedLabels[i];
      if (!(x1 < r.x0 || x0 > r.x1 || y1 < r.y0 || y0 > r.y1)) {
        return false;
      }
    }
    placedLabels.push({ x0, y0, x1, y1 });
    ctx.textAlign = align;
    ctx.textBaseline = "middle";
    ctx.lineWidth = haloWidth;
    ctx.strokeStyle = haloColor;
    ctx.strokeText(text, x, y);
    ctx.fillStyle = fillColor;
    ctx.fillText(text, x, y);
    return true;
  };

  const labelHalo = isLightTheme ? "rgba(255, 255, 255, 0.9)" : "rgba(8, 14, 24, 0.88)";
  const primaryText = isLightTheme ? "#1d2c3c" : "#f2f6fc";
  const secondaryText = isLightTheme ? "#35495e" : "#d6e4f8";

  // 4. 国家名ラベル（全球〜広域ズームで大きく品格ある表示・ワイド折り返し対応）
  if (viewWidthKm > 300) {
    const realmFontPx = Math.round((viewWidthKm > 8000 ? 13 : 16) * scaleFactor);
    const realmFont = `700 ${realmFontPx}px "Yu Gothic UI", "Hiragino Sans", system-ui, sans-serif`;
    for (let i = 0; i < world.realms.length; i++) {
      const realm = world.realms[i];
      if (realm.landVertices < 80) continue;
      for (let shift = -maxWrap; shift <= maxWrap; shift++) {
        const [rx, ry] = projectWithShift(realm.centerLon, realm.centerLat, shift);
        if (rx < 0 || rx > width || ry < 0 || ry > height) continue;
        tryPlaceLabel(
          realm.name,
          rx,
          ry,
          realmFont,
          isLightTheme ? "#2c2233" : "#fff5dc",
          labelHalo,
          3.8 * scaleFactor,
          "center",
          5 * scaleFactor
        );
      }
    }
  }

  // 5. 都市・要塞・港湾・宿場町マーカーとズーム階層別ラベル
  const showMajorCities = viewWidthKm < 9000;
  const showTowns = viewWidthKm < 3200;

  const priorityOrder: Record<string, number> = {
    capital: 0,
    port: 1,
    fortress: 2,
    city: 3,
    town: 4,
  };
  const sortedSettlements = [...world.settlements].sort(
    (a, b) => (priorityOrder[a.kind] ?? 9) - (priorityOrder[b.kind] ?? 9)
  );

  for (let i = 0; i < sortedSettlements.length; i++) {
    const s = sortedSettlements[i];
    if (s.kind === "town" && !showTowns) continue;
    if (s.kind !== "capital" && s.kind !== "town" && !showMajorCities) continue;

    for (let shift = -maxWrap; shift <= maxWrap; shift++) {
      const [x, y] = projectWithShift(s.lon, s.lat, shift);
      if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;

      if (s.kind === "capital") {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#b82e2e";
        ctx.lineWidth = 1.8 * scaleFactor;
        ctx.beginPath();
        ctx.arc(x, y, 4.8 * scaleFactor, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = "#c83232";
        ctx.beginPath();
        ctx.arc(x, y, 2.4 * scaleFactor, 0, TWO_PI);
        ctx.fill();

        const font = `700 ${Math.round(12.5 * scaleFactor)}px "Yu Gothic UI", system-ui, sans-serif`;
        tryPlaceLabel(
          s.name,
          x + 8 * scaleFactor,
          y,
          font,
          isLightTheme ? "#7a1b1b" : "#ffd6d6",
          labelHalo,
          3.2 * scaleFactor,
          "left"
        );
      } else if (s.kind === "fortress") {
        const sz = 4.2 * scaleFactor;
        ctx.fillStyle = "#5a4838";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 1.4 * scaleFactor;
        ctx.beginPath();
        ctx.moveTo(x, y - sz);
        ctx.lineTo(x + sz, y);
        ctx.lineTo(x, y + sz);
        ctx.lineTo(x - sz, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();

        const font = `600 ${Math.round(11 * scaleFactor)}px "Yu Gothic UI", system-ui, sans-serif`;
        tryPlaceLabel(
          `${s.name}要塞`,
          x + 7 * scaleFactor,
          y,
          font,
          primaryText,
          labelHalo,
          2.8 * scaleFactor,
          "left"
        );
      } else if (s.kind === "port") {
        ctx.fillStyle = "#e8f4fc";
        ctx.strokeStyle = "#1d5b8c";
        ctx.lineWidth = 1.8 * scaleFactor;
        ctx.beginPath();
        ctx.arc(x, y, 3.8 * scaleFactor, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();

        const font = `600 ${Math.round(11.5 * scaleFactor)}px "Yu Gothic UI", system-ui, sans-serif`;
        tryPlaceLabel(
          s.name,
          x + 7 * scaleFactor,
          y,
          font,
          isLightTheme ? "#16466c" : "#cfeaff",
          labelHalo,
          2.8 * scaleFactor,
          "left"
        );
      } else if (s.kind === "city") {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#334155";
        ctx.lineWidth = 1.6 * scaleFactor;
        ctx.beginPath();
        ctx.arc(x, y, 3.5 * scaleFactor, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();

        const font = `600 ${Math.round(11 * scaleFactor)}px "Yu Gothic UI", system-ui, sans-serif`;
        tryPlaceLabel(
          s.name,
          x + 7 * scaleFactor,
          y,
          font,
          primaryText,
          labelHalo,
          2.8 * scaleFactor,
          "left"
        );
      } else {
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = "#5b697a";
        ctx.lineWidth = 1.2 * scaleFactor;
        ctx.beginPath();
        ctx.arc(x, y, 2.6 * scaleFactor, 0, TWO_PI);
        ctx.fill();
        ctx.stroke();

        const font = `500 ${Math.round(10.5 * scaleFactor)}px "Yu Gothic UI", system-ui, sans-serif`;
        tryPlaceLabel(
          s.name,
          x + 6 * scaleFactor,
          y,
          font,
          secondaryText,
          labelHalo,
          2.5 * scaleFactor,
          "left"
        );
      }
    }
  }

  // 6. 局所村落・漁港マーカー＆ラベル（都道府県スケールでGoogleマップ風の密度を実現）
  if (localVillages.length > 0) {
    const vFont = `500 ${Math.round(10.5 * scaleFactor)}px "Yu Gothic UI", system-ui, sans-serif`;
    for (let i = 0; i < localVillages.length; i++) {
      const v = localVillages[i];
      const x = v.nx * width;
      const y = v.ny * height;

      ctx.fillStyle = v.isPort ? "#dff0fc" : "#fffcf5";
      ctx.strokeStyle = v.isPort ? "#2c6b96" : "#64748b";
      ctx.lineWidth = 1.15 * scaleFactor;
      ctx.beginPath();
      ctx.arc(x, y, 2.3 * scaleFactor, 0, TWO_PI);
      ctx.fill();
      ctx.stroke();

      tryPlaceLabel(
        v.name,
        x + 5.5 * scaleFactor,
        y,
        vFont,
        secondaryText,
        labelHalo,
        2.4 * scaleFactor,
        "left"
      );
    }
  }

  ctx.restore();
}

function drawMercatorPlateArrows(
  ctx: CanvasRenderingContext2D,
  world: WorldTectonicsData,
  viewport: MercatorViewport,
  width: number,
  height: number,
  scaleFactor: number
): void {
  const aspect = width / Math.max(1, height);
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const minMy = viewport.centerY - spanY * 0.5;
  const maxWrap = Math.ceil(spanX * 0.5 + 0.55);
  ctx.save();

  for (const plate of world.plates) {
    if (plate.vertexCount === 0) continue;
    const isMicro = plate.scale === "micro";
    if (isMicro && plate.vertexCount < world.vertexCount * 0.0022) continue;

    const [rx, ry, rz] = plate.center;
    const lat = Math.asin(Math.max(-1, Math.min(1, ry)));
    const lon = Math.atan2(rz, rx);
    if (Math.abs(lat) > 1.38) continue;

    const [mxRaw, my] = lonLatToMercatorNorm(lon, lat);
    const y = ((my - minMy) / spanY) * height;
    if (y < -40 || y > height + 40) continue;

    const wx = plate.eulerAxis[0] * plate.angularSpeed;
    const wy = plate.eulerAxis[1] * plate.angularSpeed;
    const wz = plate.eulerAxis[2] * plate.angularSpeed;
    const vx = wy * rz - wz * ry;
    const vy = wz * rx - wx * rz;
    const vz = wx * ry - wy * rx;
    const vEast = -Math.sin(lon) * vx + Math.cos(lon) * vz;
    const vNorth = -Math.sin(lat) * Math.cos(lon) * vx + Math.cos(lat) * vy - Math.sin(lat) * Math.sin(lon) * vz;
    if (Math.hypot(vEast, vNorth) < 0.05) continue;

    for (let shift = -maxWrap; shift <= maxWrap; shift++) {
      const x = ((mxRaw + shift - minMx) / spanX) * width;
      if (x < -40 || x > width + 40) continue;
      ctx.strokeStyle = isMicro ? "rgba(255,255,255,0.62)" : "rgba(255,255,255,0.94)";
      ctx.fillStyle = ctx.strokeStyle;
      ctx.lineWidth = (isMicro ? 1.4 : 2.1) * scaleFactor;
      const len = (isMicro ? 22 : 38) * scaleFactor;
      drawSimpleArrow(ctx, x, y, vEast * len, -vNorth * len, (isMicro ? 5 : 7.5) * scaleFactor);
      if (!isMicro) {
        ctx.font = `600 ${Math.round(12 * scaleFactor)}px system-ui, sans-serif`;
        ctx.fillText(`P${plate.id + 1}`, x + 6 * scaleFactor, y - 6 * scaleFactor);
      }
    }
  }
  ctx.restore();
}

function drawMercatorCurrentArrows(
  ctx: CanvasRenderingContext2D,
  grid: BakedMapGrid,
  viewport: MercatorViewport,
  width: number,
  height: number,
  scaleFactor: number
): void {
  const aspect = width / Math.max(1, height);
  const spanY = 1 / viewport.zoom;
  const spanX = spanY * aspect;
  const minMx = viewport.centerX - spanX * 0.5;
  const minMy = viewport.centerY - spanY * 0.5;
  ctx.save();

  const rows = 14;
  const cols = Math.max(12, Math.round(rows * aspect));
  for (let r = 0; r < rows; r++) {
    const py = ((r + 0.5) / rows) * height;
    const my = minMy + ((r + 0.5) / rows) * spanY;
    if (my < 0.02 || my > 0.98) continue;
    for (let c = 0; c < cols; c++) {
      const px = ((c + 0.5) / cols) * width;
      const mx = wrapUnit(minMx + ((c + 0.5) / cols) * spanX);
      const { lon, lat } = mercatorNormToLonLat(mx, my);
      const gx = Math.max(0, Math.min(grid.width - 1, Math.floor(((lon + Math.PI) / TWO_PI) * grid.width)));
      const gy = Math.max(0, Math.min(grid.height - 1, Math.floor(((HALF_PI - lat) / Math.PI) * grid.height)));
      const idx = gy * grid.width + gx;

      if (grid.elevation[idx] < 0) {
        const ce = grid.currentEast[idx];
        const cn = grid.currentNorth[idx];
        const mag = Math.hypot(ce, cn);
        if (mag < 0.08) continue;
        const anom = grid.oceanTempAnomalyC[idx];
        const color =
          anom > 1.1 ? "rgba(255,162,112,0.92)" : anom < -1.1 ? "rgba(130,224,255,0.92)" : "rgba(232,242,255,0.78)";
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.6 * scaleFactor;
        const len = Math.min(26, 10 + mag * 14) * scaleFactor;
        drawSimpleArrow(ctx, px, py, (ce / mag) * len, (-cn / mag) * len, 5 * scaleFactor);
      } else {
        const we = grid.windEast[idx];
        const wn = grid.windNorth[idx];
        const mag = Math.hypot(we, wn);
        if (mag < 0.12) continue;
        ctx.strokeStyle = "rgba(255,242,178,0.8)";
        ctx.fillStyle = "rgba(255,242,178,0.8)";
        ctx.lineWidth = 1.3 * scaleFactor;
        const len = Math.min(22, 8 + mag * 10) * scaleFactor;
        drawSimpleArrow(ctx, px, py, (we / mag) * len, (-wn / mag) * len, 4.5 * scaleFactor);
      }
    }
  }
  ctx.restore();
}

function drawSimpleArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dx: number,
  dy: number,
  head: number
): void {
  const ex = x + dx;
  const ey = y + dy;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  const ang = Math.atan2(dy, dx);
  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(ex - head * Math.cos(ang - 0.52), ey - head * Math.sin(ang - 0.52));
  ctx.lineTo(ex - head * Math.cos(ang + 0.52), ey - head * Math.sin(ang + 0.52));
  ctx.closePath();
  ctx.fill();
}

function drawScaleBar(
  ctx: CanvasRenderingContext2D,
  viewWidthKm: number,
  width: number,
  height: number,
  isLightTheme: boolean,
  scaleFactor: number
): void {
  const targetBarPx = width * 0.18;
  const targetKm = (targetBarPx / width) * viewWidthKm;
  const pow10 = Math.pow(10, Math.floor(Math.log10(Math.max(0.5, targetKm))));
  const norm = targetKm / pow10;
  const nice = norm >= 5 ? 5 : norm >= 2 ? 2 : 1;
  const barKm = nice * pow10;
  const barPx = (barKm / viewWidthKm) * width;

  const padX = 16 * scaleFactor;
  const padY = 16 * scaleFactor;
  const boxW = barPx + 24 * scaleFactor;
  const boxH = 34 * scaleFactor;
  const bx = padX;
  const by = height - padY - boxH;

  ctx.save();
  ctx.fillStyle = isLightTheme ? "rgba(255, 255, 255, 0.84)" : "rgba(9, 15, 28, 0.78)";
  ctx.strokeStyle = isLightTheme ? "rgba(42, 74, 102, 0.35)" : "rgba(110, 148, 204, 0.45)";
  ctx.lineWidth = 1 * scaleFactor;
  ctx.beginPath();
  ctx.roundRect(bx, by, boxW, boxH, 5 * scaleFactor);
  ctx.fill();
  ctx.stroke();

  const lx = bx + 12 * scaleFactor;
  const ly = by + boxH - 10 * scaleFactor;
  ctx.strokeStyle = isLightTheme ? "#1f3c56" : "#e2ecfc";
  ctx.lineWidth = 2.2 * scaleFactor;
  ctx.beginPath();
  ctx.moveTo(lx, ly - 4 * scaleFactor);
  ctx.lineTo(lx, ly);
  ctx.lineTo(lx + barPx, ly);
  ctx.lineTo(lx + barPx, ly - 4 * scaleFactor);
  ctx.stroke();

  const label = barKm >= 1 ? `${Math.round(barKm).toLocaleString()} km` : `${Math.round(barKm * 1000)} m`;
  ctx.fillStyle = isLightTheme ? "#183046" : "#eaf1fd";
  ctx.font = `600 ${Math.round(12 * scaleFactor)}px system-ui, sans-serif`;
  ctx.fillText(label, lx, ly - 8 * scaleFactor);
  ctx.restore();
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

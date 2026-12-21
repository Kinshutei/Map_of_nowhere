/**
 * 2D 世界地図の投影法（Web メルカトル / ナチュラルアース / モルワイデ / 正距円筒）の
 * 順変換 (lon, lat) -> (x, y) と 逆変換 (normX, normY) -> (lon, lat) を提供する。
 */

export type MapProjection =
  | "mercator"
  | "natural-earth"
  | "mollweide"
  | "equirectangular";

export const EARTH_CIRCUMFERENCE_KM = 40075.017;
export const MAX_MERCATOR_LAT = (85.05112878 * Math.PI) / 180;

export interface MercatorViewport {
  /** 中心の正規化メルカトル X (0..1, 経度 -PI..+PI) */
  centerX: number;
  /** 中心の正規化メルカトル Y (0..1, 緯度 +85.05°..-85.05°) */
  centerY: number;
  /** ズーム倍率 (1.0 = 全球, 300.0 = 幅約 100 km, 最大 600.0 = 幅約 50 km) */
  zoom: number;
}

export const DEFAULT_MERCATOR_VIEW: MercatorViewport = {
  centerX: 0.5,
  centerY: 0.5,
  zoom: 1.0,
};

export function wrapUnit(v: number): number {
  const m = v % 1;
  return m < 0 ? m + 1 : m;
}

export function clampMercatorCenterY(y: number, zoom: number): number {
  const halfSpan = 0.5 / Math.max(1, zoom);
  if (halfSpan >= 0.5) return 0.5;
  return Math.max(halfSpan, Math.min(1 - halfSpan, y));
}

export function lonLatToMercatorNorm(lon: number, lat: number): [number, number] {
  const clampedLat = Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
  const mx = wrapUnit((lon + Math.PI) / (Math.PI * 2));
  const my =
    0.5 - Math.log(Math.tan(Math.PI * 0.25 + clampedLat * 0.5)) / (Math.PI * 2);
  return [mx, Math.max(0, Math.min(1, my))];
}

export function mercatorNormToLonLat(
  mx: number,
  my: number
): { lon: number; lat: number } {
  const wx = wrapUnit(mx);
  const cy = Math.max(0, Math.min(1, my));
  const lon = wx * Math.PI * 2 - Math.PI;
  const lat = 2 * Math.atan(Math.exp((0.5 - cy) * Math.PI * 2)) - Math.PI * 0.5;
  return { lon, lat };
}

/** メルカトルビューポートの現在の実距離表示幅 (km) を返す（aspect = width / height） */
export function computeMercatorViewWidthKm(
  view: MercatorViewport,
  aspect = 1
): number {
  const { lat } = mercatorNormToLonLat(view.centerX, view.centerY);
  const safeAspect = Math.max(0.25, aspect);
  return (
    (EARTH_CIRCUMFERENCE_KM * Math.max(0.08, Math.cos(lat)) * safeAspect) /
    Math.max(1, view.zoom)
  );
}

const PI = Math.PI;
const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;
const SQRT2 = Math.SQRT2;

// Natural Earth 図法係数 (Šavrič et al., 2011)
const NE_A0 = 0.8707;
const NE_A1 = -0.131979;
const NE_A2 = -0.013791;
const NE_A3 = 0.003971;
const NE_A4 = -0.001529;

const NE_B0 = 1.007226;
const NE_B1 = 0.015085;
const NE_B2 = -0.044475;
const NE_B3 = 0.028874;
const NE_B4 = -0.005916;

const NE_MAX_X = NE_A0 * PI; // ≈ 2.73538
const NE_MAX_Y = neY(HALF_PI); // ≈ 1.42230

function neL(phi: number): number {
  const p2 = phi * phi;
  const p4 = p2 * p2;
  const p6 = p4 * p2;
  return NE_A0 + p2 * (NE_A1 + p2 * (NE_A2 + p6 * (NE_A3 + p2 * NE_A4)));
}

function neY(phi: number): number {
  const p2 = phi * phi;
  const p4 = p2 * p2;
  return phi * (NE_B0 + p2 * (NE_B1 + p4 * (NE_B2 + p2 * (NE_B3 + p2 * NE_B4))));
}

function neDyDphi(phi: number): number {
  const p2 = phi * phi;
  const p4 = p2 * p2;
  return (
    NE_B0 +
    p2 * (3 * NE_B1 + p4 * (7 * NE_B2 + p2 * (9 * NE_B3 + p2 * 11 * NE_B4)))
  );
}

/** モルワイデ補助角 theta: 2*theta + sin(2*theta) = PI * sin(lat) */
function solveMollweideTheta(lat: number): number {
  if (Math.abs(lat) >= HALF_PI - 1e-6) {
    return lat >= 0 ? HALF_PI : -HALF_PI;
  }
  const target = PI * Math.sin(lat);
  let theta = lat;
  for (let iter = 0; iter < 8; iter++) {
    const f = 2 * theta + Math.sin(2 * theta) - target;
    const df = 2 + 2 * Math.cos(2 * theta);
    if (Math.abs(df) < 1e-9) break;
    const step = f / df;
    theta -= step;
    if (Math.abs(step) < 1e-7) break;
  }
  return Math.max(-HALF_PI, Math.min(HALF_PI, theta));
}

/**
 * 球面座標 (lon in [-PI, PI], lat in [-PI/2, PI/2]) を
 * キャンバス座標 [x, y] (0..width, 0..height) へ順投影する。
 */
export function projectLonLat(
  lon: number,
  lat: number,
  projection: MapProjection,
  width: number,
  height: number
): [number, number] {
  if (projection === "mercator") {
    const [mx, my] = lonLatToMercatorNorm(lon, lat);
    return [mx * width, my * height];
  }

  if (projection === "equirectangular") {
    return [
      ((lon + PI) / TWO_PI) * width,
      ((HALF_PI - lat) / PI) * height,
    ];
  }

  // 上下左右にごくわずかな余白 (2%) を設けて楕円・擬円筒の輪郭が欠けないようにする
  const padX = width * 0.02;
  const padY = height * 0.02;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  if (projection === "mollweide") {
    const theta = solveMollweideTheta(lat);
    const nx = (lon * Math.cos(theta)) / PI; // -1..+1
    const ny = Math.sin(theta); // -1..+1
    return [
      padX + (nx * 0.5 + 0.5) * innerW,
      padY + (0.5 - ny * 0.5) * innerH,
    ];
  }

  // natural-earth
  const x = lon * neL(lat);
  const y = neY(lat);
  const nx = x / NE_MAX_X; // -1..+1
  const ny = y / NE_MAX_Y; // -1..+1
  return [
    padX + (nx * 0.5 + 0.5) * innerW,
    padY + (0.5 - ny * 0.5) * innerH,
  ];
}

/**
 * キャンバス上の正規化座標 (normX, normY in [0, 1]) を
 * 球面座標 { lon, lat } (rad) へ逆投影する。地図領域外は null を返す。
 */
export function unprojectNormalized(
  normX: number,
  normY: number,
  projection: MapProjection
): { lon: number; lat: number } | null {
  if (normX < 0 || normX > 1 || normY < 0 || normY > 1) return null;

  if (projection === "mercator") {
    return mercatorNormToLonLat(normX, normY);
  }

  if (projection === "equirectangular") {
    return {
      lon: normX * TWO_PI - PI,
      lat: HALF_PI - normY * PI,
    };
  }

  const nx = ((normX - 0.02) / 0.96) * 2 - 1;
  const ny = 1 - ((normY - 0.02) / 0.96) * 2;
  if (Math.abs(nx) > 1 || Math.abs(ny) > 1) return null;

  if (projection === "mollweide") {
    const y = ny * SQRT2;
    const sinTheta = y / SQRT2;
    if (Math.abs(sinTheta) > 1) return null;
    const theta = Math.asin(sinTheta);
    const cosTheta = Math.cos(theta);
    if (cosTheta < 1e-6) {
      return Math.abs(nx) < 1e-3 ? { lon: 0, lat: ny >= 0 ? HALF_PI : -HALF_PI } : null;
    }
    const lon = (nx * PI) / cosTheta;
    if (Math.abs(lon) > PI) return null;
    const sinLat = (2 * theta + Math.sin(2 * theta)) / PI;
    if (Math.abs(sinLat) > 1) return null;
    return { lon, lat: Math.asin(sinLat) };
  }

  // natural-earth 逆変換 (ニュートン法で lat を求める)
  const y = ny * NE_MAX_Y;
  let phi = (y / NE_MAX_Y) * HALF_PI;
  for (let iter = 0; iter < 6; iter++) {
    const f = neY(phi) - y;
    const df = neDyDphi(phi);
    const step = f / df;
    phi -= step;
    if (Math.abs(step) < 1e-7) break;
  }
  if (Math.abs(phi) > HALF_PI + 1e-5) return null;
  phi = Math.max(-HALF_PI, Math.min(HALF_PI, phi));
  const lVal = neL(phi);
  const lon = (nx * NE_MAX_X) / lVal;
  if (Math.abs(lon) > PI) return null;
  return { lon, lat: phi };
}

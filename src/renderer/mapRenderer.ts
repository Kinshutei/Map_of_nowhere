import {
  BOUNDARY_CONVERGENT_COLLISION,
  BOUNDARY_CONVERGENT_SUBDUCTION_UPPER,
  BOUNDARY_CONVERGENT_TRENCH,
  BOUNDARY_DIVERGENT_RIDGE,
  BOUNDARY_DIVERGENT_RIFT,
  BOUNDARY_NONE,
  BOUNDARY_TRANSFORM,
  type WorldTectonicsData,
} from "../simulation";

export type MapLayer = "terrain" | "elevation" | "plates" | "crust";

export interface BakedMapGrid {
  width: number;
  height: number;
  elevation: Float32Array;
  plateId: Uint8Array;
  crustType: Uint8Array;
  boundaryType: Uint8Array;
  boundaryStress: Float32Array;
}

export interface PointInspection {
  latDeg: number;
  lonDeg: number;
  elevationMeters: number;
  plateId: number;
  plateCrustLabel: string;
  localCrustLabel: string;
  boundaryLabel: string;
  landformLabel: string;
}

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

/**
 * 球面メッシュ上のデータを正距円筒図法 (Equirectangular) の 2D ピクセル格子へ重心補間ベイクする。
 * 日付変更線 (±180°) を跨ぐ三角形もシームレスにラスタライズする。
 */
export function bakeEquirectangularGrid(
  world: WorldTectonicsData,
  width: number,
  height: number
): BakedMapGrid {
  const total = width * height;
  const elevation = new Float32Array(total);
  const plateId = new Uint8Array(total);
  const crustType = new Uint8Array(total);
  const boundaryType = new Uint8Array(total);
  const boundaryStress = new Float32Array(total);
  const filled = new Uint8Array(total);

  const {
    triangleCount,
    triangles,
    latitudes,
    longitudes,
    elevation: vElev,
    plateIds: vPlate,
    crustType: vCrust,
    boundaryType: vBound,
    boundaryStress: vStress,
  } = world;

  const lonToX = (lon: number) => ((lon + Math.PI) / TWO_PI) * width;
  const latToY = (lat: number) => ((HALF_PI - lat) / Math.PI) * height;

  const rasterizeTri = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    i0: number,
    i1: number,
    i2: number
  ) => {
    const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));

    if (minX > maxX || minY > maxY) return;

    const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    if (Math.abs(denom) < 1e-8) return;
    const invDenom = 1 / denom;

    const e0 = vElev[i0];
    const e1 = vElev[i1];
    const e2 = vElev[i2];
    const s0 = vStress[i0];
    const s1 = vStress[i1];
    const s2 = vStress[i2];

    for (let py = minY; py <= maxY; py++) {
      const cy = py + 0.5;
      const rowOffset = py * width;
      for (let px = minX; px <= maxX; px++) {
        const cx = px + 0.5;
        const w0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) * invDenom;
        const w1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) * invDenom;
        const w2 = 1 - w0 - w1;

        if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
          const idx = rowOffset + px;
          filled[idx] = 1;
          elevation[idx] = w0 * e0 + w1 * e1 + w2 * e2;
          boundaryStress[idx] = w0 * s0 + w1 * s1 + w2 * s2;

          // 離散属性（プレートID・地殻・境界）は重心重みが最大の頂点を採用
          const dom = w0 >= w1 && w0 >= w2 ? i0 : w1 >= w2 ? i1 : i2;
          plateId[idx] = vPlate[dom];
          crustType[idx] = vCrust[dom];
          boundaryType[idx] = vBound[dom];
        }
      }
    }
  };

  for (let t = 0; t < triangleCount; t++) {
    const i0 = triangles[t * 3];
    const i1 = triangles[t * 3 + 1];
    const i2 = triangles[t * 3 + 2];

    let lon0 = longitudes[i0];
    let lon1 = longitudes[i1];
    let lon2 = longitudes[i2];

    const lat0 = latitudes[i0];
    const lat1 = latitudes[i1];
    const lat2 = latitudes[i2];

    // 極点直近の三角形による経度ワープを安定化
    const maxAbsLat = Math.max(Math.abs(lat0), Math.abs(lat1), Math.abs(lat2));
    if (maxAbsLat > HALF_PI - 0.002) {
      if (Math.abs(lat0) > HALF_PI - 0.002) lon0 = (lon1 + lon2) * 0.5;
      if (Math.abs(lat1) > HALF_PI - 0.002) lon1 = (lon0 + lon2) * 0.5;
      if (Math.abs(lat2) > HALF_PI - 0.002) lon2 = (lon0 + lon1) * 0.5;
    }

    // 日付変更線 (±PI) 跨ぎの unwrap
    const minLon = Math.min(lon0, lon1, lon2);
    const maxLon = Math.max(lon0, lon1, lon2);
    const wrapsSeam = maxLon - minLon > Math.PI;
    if (wrapsSeam) {
      if (lon0 < 0) lon0 += TWO_PI;
      if (lon1 < 0) lon1 += TWO_PI;
      if (lon2 < 0) lon2 += TWO_PI;
    }

    const x0 = lonToX(lon0);
    const x1 = lonToX(lon1);
    const x2 = lonToX(lon2);
    const y0 = latToY(lat0);
    const y1 = latToY(lat1);
    const y2 = latToY(lat2);

    rasterizeTri(x0, y0, x1, y1, x2, y2, i0, i1, i2);
    if (wrapsSeam) {
      rasterizeTri(x0 - width, y0, x1 - width, y1, x2 - width, y2, i0, i1, i2);
    }
  }

  // 極・シーム境界でごく稀に残る未塗りピクセルを隣接ピクセルで補完
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idx = py * width + px;
      if (filled[idx]) continue;
      const srcIdx =
        px > 0 && filled[idx - 1]
          ? idx - 1
          : py > 0 && filled[idx - width]
            ? idx - width
            : py < height - 1 && filled[idx + width]
              ? idx + width
              : idx;
      if (srcIdx !== idx) {
        elevation[idx] = elevation[srcIdx];
        plateId[idx] = plateId[srcIdx];
        crustType[idx] = crustType[srcIdx];
        boundaryType[idx] = boundaryType[srcIdx];
        boundaryStress[idx] = boundaryStress[srcIdx];
        filled[idx] = 1;
      }
    }
  }

  return {
    width,
    height,
    elevation,
    plateId,
    crustType,
    boundaryType,
    boundaryStress,
  };
}

/**
 * ベイク済みグリッドを指定レイヤーで Canvas に描画する
 */
export function renderMapToCanvas(
  canvas: HTMLCanvasElement,
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  layer: MapLayer,
  showGraticule: boolean
): void {
  const { width, height, elevation, plateId, crustType, boundaryType } = grid;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const img = ctx.createImageData(width, height);
  const data = img.data;

  for (let py = 0; py < height; py++) {
    const row = py * width;
    const pyUp = Math.max(0, py - 1) * width;
    const pyDown = Math.min(height - 1, py + 1) * width;

    for (let px = 0; px < width; px++) {
      const idx = row + px;
      const h = elevation[idx];

      // 北西光源の簡易陰影起伏 (Hillshade)
      const pxL = (px - 1 + width) % width;
      const pxR = (px + 1) % width;
      const dzdx = (elevation[row + pxR] - elevation[row + pxL]) * 0.5;
      const dzdy = (elevation[pyDown + px] - elevation[pyUp + px]) * 0.5;
      const slopeScale = h >= 0 ? 1 / 420 : 1 / 900;
      const nx = -dzdx * slopeScale;
      const ny = -dzdy * slopeScale;
      const nz = 1;
      const invN = 1 / Math.hypot(nx, ny, nz);
      // 光源方向: 北西・仰角約 45°
      const light = (-0.56 * nx - 0.56 * ny + 0.61 * nz) * invN;
      const shade = h >= 0
        ? 0.72 + 0.44 * Math.max(0, Math.min(1, light))
        : 0.84 + 0.24 * Math.max(0, Math.min(1, light));

      let r = 0;
      let g = 0;
      let b = 0;

      if (layer === "terrain") {
        [r, g, b] = terrainHypsometricColor(h);
        r *= shade;
        g *= shade;
        b *= shade;

        // 海岸線エッジを繊細に強調
        const isCoast =
          (h >= 0 &&
            (elevation[row + pxL] < 0 ||
              elevation[row + pxR] < 0 ||
              elevation[pyUp + px] < 0 ||
              elevation[pyDown + px] < 0));
        if (isCoast) {
          r = r * 0.68 + 18;
          g = g * 0.68 + 26;
          b = b * 0.68 + 34;
        }
      } else if (layer === "elevation") {
        [r, g, b] = scientificElevationColor(h);
        // 1000m 刻みの薄い等高線バンド
        const band = Math.abs(h % 1000);
        if (band < 45) {
          r *= 0.86;
          g *= 0.86;
          b *= 0.86;
        }
        r *= 0.82 + 0.28 * Math.max(0, Math.min(1, light));
        g *= 0.82 + 0.28 * Math.max(0, Math.min(1, light));
        b *= 0.82 + 0.28 * Math.max(0, Math.min(1, light));
      } else if (layer === "plates") {
        const pid = plateId[idx];
        const base = world.plates[pid]?.color ?? [140, 140, 140];
        const landBoost = h >= 0 ? 1.05 : 0.58;
        r = base[0] * landBoost * (0.85 + 0.2 * shade);
        g = base[1] * landBoost * (0.85 + 0.2 * shade);
        b = base[2] * landBoost * (0.85 + 0.2 * shade);

        // プレート境界を種別ごとの色で強調
        const isPlateEdge =
          plateId[row + pxL] !== pid ||
          plateId[row + pxR] !== pid ||
          plateId[pyUp + px] !== pid ||
          plateId[pyDown + px] !== pid;

        if (isPlateEdge) {
          const bType = boundaryType[idx];
          [r, g, b] = boundaryOverlayColor(bType);
        }
      } else if (layer === "crust") {
        const isCont = crustType[idx] === 1;
        if (isCont) {
          if (h >= 0) {
            r = 216 * shade;
            g = 176 * shade;
            b = 114 * shade;
          } else {
            // 沈水した大陸棚
            r = 92 * shade;
            g = 166 * shade;
            b = 186 * shade;
          }
        } else {
          // 海洋地殻
          const depthT = Math.max(0, Math.min(1, (-h - 2000) / 5500));
          r = (42 - 26 * depthT) * shade;
          g = (72 - 38 * depthT) * shade;
          b = (118 - 44 * depthT) * shade;
        }
      }

      const o = idx * 4;
      data[o] = clampByte(r);
      data[o + 1] = clampByte(g);
      data[o + 2] = clampByte(b);
      data[o + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  if (showGraticule) {
    drawGraticule(ctx, width, height);
  }

  if (layer === "plates") {
    drawPlateVelocityArrows(ctx, world, width, height);
  }
}

export function inspectMapPoint(
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  normX: number,
  normY: number
): PointInspection {
  const px = Math.max(0, Math.min(grid.width - 1, Math.floor(normX * grid.width)));
  const py = Math.max(0, Math.min(grid.height - 1, Math.floor(normY * grid.height)));
  const idx = py * grid.width + px;

  const lonDeg = normX * 360 - 180;
  const latDeg = 90 - normY * 180;
  const elevationMeters = Math.round(grid.elevation[idx]);
  const pid = grid.plateId[idx];
  const plate = world.plates[pid];
  const isCont = grid.crustType[idx] === 1;
  const bType = grid.boundaryType[idx];

  return {
    latDeg,
    lonDeg,
    elevationMeters,
    plateId: pid,
    plateCrustLabel: plate?.crustType === "continental" ? "大陸性プレート" : "海洋性プレート",
    localCrustLabel: isCont ? "大陸地殻" : "海洋地殻",
    boundaryLabel: formatBoundaryLabel(bType),
    landformLabel: classifyLandform(elevationMeters, isCont, bType),
  };
}

function drawGraticule(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;

  // 経線 (30°刻み)
  for (let lon = -150; lon <= 150; lon += 30) {
    const x = ((lon + 180) / 360) * width;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

  // 緯線 (30°刻み、赤道はやや明確に)
  for (let lat = -60; lat <= 60; lat += 30) {
    const y = ((90 - lat) / 180) * height;
    ctx.strokeStyle = lat === 0 ? "rgba(255, 232, 160, 0.35)" : "rgba(255, 255, 255, 0.16)";
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }

  ctx.restore();
}

/** プレートの移動方向を重心位置に矢印で表示 */
function drawPlateVelocityArrows(
  ctx: CanvasRenderingContext2D,
  world: WorldTectonicsData,
  width: number,
  height: number
): void {
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
  ctx.fillStyle = "rgba(255, 255, 255, 0.92)";
  ctx.lineWidth = 2;

  for (const plate of world.plates) {
    const [rx, ry, rz] = plate.center;
    const lat = Math.asin(Math.max(-1, Math.min(1, ry)));
    const lon = Math.atan2(rz, rx);
    // 極付近は正距円筒図法での矢印投影が大きく歪むためスキップ
    if (Math.abs(lat) > 1.35) continue;

    // 速度ベクトル v = ω × r
    const wx = plate.eulerAxis[0] * plate.angularSpeed;
    const wy = plate.eulerAxis[1] * plate.angularSpeed;
    const wz = plate.eulerAxis[2] * plate.angularSpeed;
    const vx = wy * rz - wz * ry;
    const vy = wz * rx - wx * rz;
    const vz = wx * ry - wy * rx;

    // 東向き単位ベクトル e_lon, 北向き単位ベクトル e_lat
    const sinLon = Math.sin(lon);
    const cosLon = Math.cos(lon);
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);

    // x = cos(lat)cos(lon), y = sin(lat), z = cos(lat)sin(lon)
    // d/dlon = (-sin(lon), 0, cos(lon))
    // d/dlat = (-sin(lat)cos(lon), cos(lat), -sin(lat)sin(lon))
    const vEast = -sinLon * vx + cosLon * vz;
    const vNorth = -sinLat * cosLon * vx + cosLat * vy - sinLat * sinLon * vz;
    const mag = Math.hypot(vEast, vNorth);
    if (mag < 0.05) continue;

    const x = ((lon + Math.PI) / TWO_PI) * width;
    const y = ((HALF_PI - lat) / Math.PI) * height;
    const scale = 34;
    const dx = vEast * scale;
    const dy = -vNorth * scale;
    const ex = x + dx;
    const ey = y + dy;

    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(ex, ey);
    ctx.stroke();

    // 矢じり
    const angle = Math.atan2(dy, dx);
    const head = 7;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - head * Math.cos(angle - 0.5), ey - head * Math.sin(angle - 0.5));
    ctx.lineTo(ex - head * Math.cos(angle + 0.5), ey - head * Math.sin(angle + 0.5));
    ctx.closePath();
    ctx.fill();

    // プレート番号ラベル
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillStyle = "rgba(10, 14, 24, 0.78)";
    ctx.fillText(`P${plate.id + 1}`, x + 5, y - 5);
    ctx.fillStyle = "rgba(255, 255, 255, 0.95)";
    ctx.fillText(`P${plate.id + 1}`, x + 4, y - 6);
  }

  ctx.restore();
}

function terrainHypsometricColor(h: number): [number, number, number] {
  if (h < 0) {
    if (h < -6500) return lerpRgb([8, 20, 52], [14, 34, 78], (h + 10500) / 4000);
    if (h < -3500) return lerpRgb([14, 34, 78], [24, 62, 118], (h + 6500) / 3000);
    if (h < -800) return lerpRgb([24, 62, 118], [44, 108, 162], (h + 3500) / 2700);
    if (h < -200) return lerpRgb([44, 108, 162], [74, 148, 192], (h + 800) / 600);
    return lerpRgb([74, 148, 192], [122, 192, 214], (h + 200) / 200);
  }
  if (h < 180) return lerpRgb([72, 128, 82], [108, 154, 92], h / 180);
  if (h < 650) return lerpRgb([108, 154, 92], [164, 174, 104], (h - 180) / 470);
  if (h < 1600) return lerpRgb([164, 174, 104], [182, 146, 94], (h - 650) / 950);
  if (h < 3200) return lerpRgb([182, 146, 94], [148, 108, 78], (h - 1600) / 1600);
  if (h < 4800) return lerpRgb([148, 108, 78], [162, 154, 150], (h - 3200) / 1600);
  return lerpRgb([162, 154, 150], [244, 246, 250], (h - 4800) / 2600);
}

function scientificElevationColor(h: number): [number, number, number] {
  if (h < 0) {
    const t = Math.max(0, Math.min(1, (h + 9000) / 9000));
    return lerpRgb([10, 18, 68], [134, 214, 242], t);
  }
  if (h < 1500) return lerpRgb([42, 152, 92], [234, 218, 104], h / 1500);
  if (h < 4000) return lerpRgb([234, 218, 104], [212, 92, 52], (h - 1500) / 2500);
  return lerpRgb([212, 92, 52], [250, 244, 252], (h - 4000) / 3800);
}

function boundaryOverlayColor(bType: number): [number, number, number] {
  switch (bType) {
    case BOUNDARY_CONVERGENT_COLLISION:
      return [255, 56, 138]; // 衝突造山帯: マゼンタ
    case BOUNDARY_CONVERGENT_SUBDUCTION_UPPER:
      return [255, 138, 42]; // 沈み込み上盤: オレンジ
    case BOUNDARY_CONVERGENT_TRENCH:
      return [62, 94, 255]; // 海溝: 青
    case BOUNDARY_DIVERGENT_RIDGE:
      return [56, 232, 232]; // 中央海嶺: シアン
    case BOUNDARY_DIVERGENT_RIFT:
      return [255, 224, 68]; // 大陸リフト: 黄
    case BOUNDARY_TRANSFORM:
      return [226, 232, 242]; // トランスフォーム: 白灰
    default:
      return [20, 24, 34];
  }
}

function formatBoundaryLabel(bType: number): string {
  switch (bType) {
    case BOUNDARY_CONVERGENT_COLLISION:
      return "衝突境界（大陸×大陸・造山帯）";
    case BOUNDARY_CONVERGENT_SUBDUCTION_UPPER:
      return "沈み込み境界（上盤・弧状山脈／島弧）";
    case BOUNDARY_CONVERGENT_TRENCH:
      return "沈み込み境界（下盤・海溝）";
    case BOUNDARY_DIVERGENT_RIDGE:
      return "発散境界（中央海嶺）";
    case BOUNDARY_DIVERGENT_RIFT:
      return "発散境界（大陸リフト帯）";
    case BOUNDARY_TRANSFORM:
      return "トランスフォーム断層";
    case BOUNDARY_NONE:
    default:
      return "プレート内部";
  }
}

function classifyLandform(h: number, isCont: boolean, bType: number): string {
  if (h >= 4500) return "高山帯・造山ピーク";
  if (h >= 2200) return "大山脈・高地";
  if (h >= 800) return "山地・高原";
  if (h >= 200) return "丘陵・台地";
  if (h >= 0) return "沿岸低地・平野";
  if (h >= -250 && isCont) return "大陸棚";
  if (h >= -2800 && isCont) return "大陸斜面";
  if (bType === BOUNDARY_CONVERGENT_TRENCH || h < -6500) return "海溝";
  if (bType === BOUNDARY_DIVERGENT_RIDGE || h > -3100) return "海嶺・海山";
  return "深海平原";
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number
): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  return [
    a[0] + (b[0] - a[0]) * c,
    a[1] + (b[1] - a[1]) * c,
    a[2] + (b[2] - a[2]) * c,
  ];
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

import {
  BOUNDARY_CONVERGENT_COLLISION,
  BOUNDARY_CONVERGENT_SUBDUCTION_UPPER,
  BOUNDARY_CONVERGENT_TRENCH,
  BOUNDARY_DIVERGENT_RIDGE,
  BOUNDARY_DIVERGENT_RIFT,
  BOUNDARY_NONE,
  BOUNDARY_TRANSFORM,
  WATER_BODY_FRESHWATER_LAKE,
  WATER_BODY_NONE,
  WATER_BODY_SALT_LAKE,
  type WorldTectonicsData,
} from "../simulation";

export type MapLayer =
  | "terrain"
  | "elevation"
  | "plates"
  | "crust"
  | "temperature"
  | "precipitation"
  | "currents"
  | "hydrology";

export interface BakedMapGrid {
  width: number;
  height: number;
  elevation: Float32Array;
  plateId: Uint8Array;
  crustType: Uint8Array;
  boundaryType: Uint8Array;
  boundaryStress: Float32Array;
  temperatureC: Float32Array;
  tempRangeC: Float32Array;
  precipitationMm: Float32Array;
  windEast: Float32Array;
  windNorth: Float32Array;
  currentEast: Float32Array;
  currentNorth: Float32Array;
  oceanTempAnomalyC: Float32Array;
  riverFluxM3s: Float32Array;
  waterBodyType: Uint8Array;
}

export interface PointInspection {
  latDeg: number;
  lonDeg: number;
  elevationMeters: number;
  plateId: number;
  plateCode: string;
  plateScaleLabel: string;
  plateCrustLabel: string;
  localCrustLabel: string;
  boundaryLabel: string;
  landformLabel: string;
  temperatureC: number;
  tempRangeC: number;
  precipitationMm: number;
  windLabel: string;
  currentLabel: string | null;
  riverFluxM3s: number;
  waterBodyLabel: string;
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
  const temperatureC = new Float32Array(total);
  const tempRangeC = new Float32Array(total);
  const precipitationMm = new Float32Array(total);
  const windEast = new Float32Array(total);
  const windNorth = new Float32Array(total);
  const currentEast = new Float32Array(total);
  const currentNorth = new Float32Array(total);
  const oceanTempAnomalyC = new Float32Array(total);
  const riverFluxM3s = new Float32Array(total);
  const waterBodyType = new Uint8Array(total);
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
    temperatureC: vTemp,
    tempRangeC: vTempRange,
    precipitationMm: vPrecip,
    windEast: vWindE,
    windNorth: vWindN,
    currentEast: vCurE,
    currentNorth: vCurN,
    oceanTempAnomalyC: vOceanAnom,
    riverFluxM3s: vFlux,
    waterBodyType: vWaterBody,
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

    const e0 = vElev[i0], e1 = vElev[i1], e2 = vElev[i2];
    const s0 = vStress[i0], s1 = vStress[i1], s2 = vStress[i2];
    const t0 = vTemp[i0], t1 = vTemp[i1], t2 = vTemp[i2];
    const tr0 = vTempRange[i0], tr1 = vTempRange[i1], tr2 = vTempRange[i2];
    const p0 = vPrecip[i0], p1 = vPrecip[i1], p2 = vPrecip[i2];
    const we0 = vWindE[i0], we1 = vWindE[i1], we2 = vWindE[i2];
    const wn0 = vWindN[i0], wn1 = vWindN[i1], wn2 = vWindN[i2];
    const ce0 = vCurE[i0], ce1 = vCurE[i1], ce2 = vCurE[i2];
    const cn0 = vCurN[i0], cn1 = vCurN[i1], cn2 = vCurN[i2];
    const oa0 = vOceanAnom[i0], oa1 = vOceanAnom[i1], oa2 = vOceanAnom[i2];
    const rf0 = vFlux[i0], rf1 = vFlux[i1], rf2 = vFlux[i2];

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
          temperatureC[idx] = w0 * t0 + w1 * t1 + w2 * t2;
          tempRangeC[idx] = w0 * tr0 + w1 * tr1 + w2 * tr2;
          precipitationMm[idx] = w0 * p0 + w1 * p1 + w2 * p2;
          windEast[idx] = w0 * we0 + w1 * we1 + w2 * we2;
          windNorth[idx] = w0 * wn0 + w1 * wn1 + w2 * wn2;
          currentEast[idx] = w0 * ce0 + w1 * ce1 + w2 * ce2;
          currentNorth[idx] = w0 * cn0 + w1 * cn1 + w2 * cn2;
          oceanTempAnomalyC[idx] = w0 * oa0 + w1 * oa1 + w2 * oa2;
          riverFluxM3s[idx] = w0 * rf0 + w1 * rf1 + w2 * rf2;

          // 離散属性（プレートID・地殻・境界・水域）は重心重みが最大の頂点を採用
          const dom = w0 >= w1 && w0 >= w2 ? i0 : w1 >= w2 ? i1 : i2;
          plateId[idx] = vPlate[dom];
          crustType[idx] = vCrust[dom];
          boundaryType[idx] = vBound[dom];
          waterBodyType[idx] = vWaterBody[dom];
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
        temperatureC[idx] = temperatureC[srcIdx];
        tempRangeC[idx] = tempRangeC[srcIdx];
        precipitationMm[idx] = precipitationMm[srcIdx];
        windEast[idx] = windEast[srcIdx];
        windNorth[idx] = windNorth[srcIdx];
        currentEast[idx] = currentEast[srcIdx];
        currentNorth[idx] = currentNorth[srcIdx];
        oceanTempAnomalyC[idx] = oceanTempAnomalyC[srcIdx];
        riverFluxM3s[idx] = riverFluxM3s[srcIdx];
        waterBodyType[idx] = waterBodyType[srcIdx];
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
    temperatureC,
    tempRangeC,
    precipitationMm,
    windEast,
    windNorth,
    currentEast,
    currentNorth,
    oceanTempAnomalyC,
    riverFluxM3s,
    waterBodyType,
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
  showGraticule: boolean,
  showHydrology = true
): void {
  const {
    width,
    height,
    elevation,
    plateId,
    crustType,
    boundaryType,
    temperatureC,
    precipitationMm,
    oceanTempAnomalyC,
    riverFluxM3s,
    waterBodyType,
  } = grid;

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

      const pxL = (px - 1 + width) % width;
      const pxR = (px + 1) % width;
      const dzdx = (elevation[row + pxR] - elevation[row + pxL]) * 0.5;
      const dzdy = (elevation[pyDown + px] - elevation[pyUp + px]) * 0.5;
      const slopeScale = h >= 0 ? 1 / 420 : 1 / 2800;
      const nx = -dzdx * slopeScale;
      const ny = -dzdy * slopeScale;
      const nz = 1;
      const invN = 1 / Math.hypot(nx, ny, nz);
      const light = (-0.56 * nx - 0.56 * ny + 0.61 * nz) * invN;
      const shade = h >= 0
        ? 0.72 + 0.44 * Math.max(0, Math.min(1, light))
        : 0.93 + 0.11 * Math.max(0, Math.min(1, light));

      const isCoast =
        h >= 0 &&
        (elevation[row + pxL] < 0 ||
          elevation[row + pxR] < 0 ||
          elevation[pyUp + px] < 0 ||
          elevation[pyDown + px] < 0);

      let r = 0;
      let g = 0;
      let b = 0;

      if (layer === "terrain") {
        const wb = h >= 0 && showHydrology ? waterBodyType[idx] : WATER_BODY_NONE;
        if (wb === WATER_BODY_FRESHWATER_LAKE) {
          r = 46;
          g = 128;
          b = 186;
        } else if (wb === WATER_BODY_SALT_LAKE) {
          r = 104;
          g = 176;
          b = 184;
        } else {
          [r, g, b] = terrainHypsometricColor(h);
          r *= shade;
          g *= shade;
          b *= shade;
          if (isCoast) {
            r = r * 0.68 + 18;
            g = g * 0.68 + 26;
            b = b * 0.68 + 34;
          }
        }
      } else if (layer === "hydrology") {
        if (h < 0) {
          r = 11;
          g = 22;
          b = 44;
        } else {
          const wb = waterBodyType[idx];
          if (wb === WATER_BODY_FRESHWATER_LAKE) {
            r = 56;
            g = 174;
            b = 242;
          } else if (wb === WATER_BODY_SALT_LAKE) {
            r = 132;
            g = 214;
            b = 208;
          } else {
            // 陸地は流域流量の対数ヒートマップ + 暗め地形陰影
            const fluxT = Math.max(0, Math.min(1, Math.log10(1 + riverFluxM3s[idx]) / 4.2));
            const base = lerpRgb([36, 44, 54], [38, 108, 152], fluxT);
            r = base[0] * (0.76 + 0.34 * Math.max(0, Math.min(1, light)));
            g = base[1] * (0.76 + 0.34 * Math.max(0, Math.min(1, light)));
            b = base[2] * (0.76 + 0.34 * Math.max(0, Math.min(1, light)));
            if (isCoast) {
              r = 96;
              g = 122;
              b = 148;
            }
          }
        }
      } else if (layer === "elevation") {
        [r, g, b] = scientificElevationColor(h);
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

        const isPlateEdge =
          plateId[row + pxL] !== pid ||
          plateId[row + pxR] !== pid ||
          plateId[pyUp + px] !== pid ||
          plateId[pyDown + px] !== pid;

        if (isPlateEdge) {
          [r, g, b] = boundaryOverlayColor(boundaryType[idx]);
        }
      } else if (layer === "crust") {
        const isCont = crustType[idx] === 1;
        if (isCont) {
          if (h >= 0) {
            r = 216 * shade;
            g = 176 * shade;
            b = 114 * shade;
          } else {
            r = 92 * shade;
            g = 166 * shade;
            b = 186 * shade;
          }
        } else {
          const depthT = Math.max(0, Math.min(1, (-h - 2000) / 5500));
          r = (42 - 26 * depthT) * shade;
          g = (72 - 38 * depthT) * shade;
          b = (118 - 44 * depthT) * shade;
        }
      } else if (layer === "temperature") {
        const temp = temperatureC[idx];
        [r, g, b] = temperatureColor(temp);
        const mod = h >= 0 ? 0.84 + 0.26 * Math.max(0, Math.min(1, light)) : 0.72;
        r *= mod;
        g *= mod;
        b *= mod;
        // 0°C 等温線を薄く強調
        if (Math.abs(temp) < 0.45) {
          r = r * 0.55 + 115;
          g = g * 0.55 + 115;
          b = b * 0.55 + 115;
        }
        if (isCoast) {
          r *= 0.48;
          g *= 0.48;
          b *= 0.48;
        }
      } else if (layer === "precipitation") {
        const mm = precipitationMm[idx];
        if (h >= 0) {
          [r, g, b] = precipitationLandColor(mm);
          r *= 0.82 + 0.30 * Math.max(0, Math.min(1, light));
          g *= 0.82 + 0.30 * Math.max(0, Math.min(1, light));
          b *= 0.82 + 0.30 * Math.max(0, Math.min(1, light));
          if (isCoast) {
            r *= 0.55;
            g *= 0.55;
            b *= 0.55;
          }
        } else {
          const t = Math.max(0, Math.min(1, mm / 2600));
          r = 14 + 14 * t;
          g = 28 + 34 * t;
          b = 54 + 54 * t;
        }
      } else if (layer === "currents") {
        if (h >= 0) {
          // 陸地は風矢印が見やすい落ち着いたダーク地形陰影
          const elevT = Math.max(0, Math.min(1, h / 5500));
          r = (48 + 78 * elevT) * shade;
          g = (56 + 68 * elevT) * shade;
          b = (64 + 62 * elevT) * shade;
          if (isCoast) {
            r = 128;
            g = 146;
            b = 168;
          }
        } else {
          // 海洋は暖流(+)を赤橙、寒流(-)を青シアンで可視化
          [r, g, b] = oceanCurrentAnomalyColor(oceanTempAnomalyC[idx]);
          r *= 0.88 + 0.16 * shade;
          g *= 0.88 + 0.16 * shade;
          b *= 0.88 + 0.16 * shade;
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

  if (layer === "hydrology" || (layer === "terrain" && showHydrology)) {
    drawRiverNetwork(ctx, world, width, height, layer === "hydrology");
  }

  if (showGraticule) {
    drawGraticule(ctx, width, height);
  }

  if (layer === "plates") {
    drawPlateVelocityArrows(ctx, world, width, height);
  } else if (layer === "currents") {
    drawWindAndCurrentArrows(ctx, grid, width, height);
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

  const temperatureC = Math.round(grid.temperatureC[idx] * 10) / 10;
  const tempRangeC = Math.round(grid.tempRangeC[idx]);
  const precipitationMm = Math.round(grid.precipitationMm[idx]);
  const windLabel = formatWindLabel(grid.windEast[idx], grid.windNorth[idx]);
  const currentLabel =
    elevationMeters < 0
      ? formatCurrentLabel(
          grid.currentEast[idx],
          grid.currentNorth[idx],
          grid.oceanTempAnomalyC[idx]
        )
      : null;

  const riverFluxM3s = elevationMeters >= 0 ? Math.round(grid.riverFluxM3s[idx]) : 0;
  const wb = elevationMeters >= 0 ? grid.waterBodyType[idx] : WATER_BODY_NONE;
  const waterBodyLabel = formatWaterBodyLabel(elevationMeters, wb, riverFluxM3s);

  return {
    latDeg,
    lonDeg,
    elevationMeters,
    plateId: pid,
    plateCode: plate?.scale === "micro" ? `M${pid + 1}` : `P${pid + 1}`,
    plateScaleLabel: plate?.scale === "micro" ? "小規模" : "主要",
    plateCrustLabel: plate?.crustType === "continental" ? "大陸性プレート" : "海洋性プレート",
    localCrustLabel: isCont ? "大陸地殻" : "海洋地殻",
    boundaryLabel: formatBoundaryLabel(bType),
    landformLabel: classifyLandform(elevationMeters, isCont, bType),
    temperatureC,
    tempRangeC,
    precipitationMm,
    windLabel,
    currentLabel,
    riverFluxM3s,
    waterBodyLabel,
  };
}

/** 河川セグメントを流量に応じた太さで描画（日付変更線跨ぎ対応） */
function drawRiverNetwork(
  ctx: CanvasRenderingContext2D,
  world: WorldTectonicsData,
  width: number,
  height: number,
  highlightMode: boolean
): void {
  const segs = world.riverSegments;
  if (!segs || segs.length === 0) return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const lonToX = (lon: number) => ((lon + Math.PI) / TWO_PI) * width;
  const latToY = (lat: number) => ((HALF_PI - lat) / Math.PI) * height;

  for (let i = 0; i < segs.length; i += 5) {
    let lon0 = segs[i];
    const lat0 = segs[i + 1];
    let lon1 = segs[i + 2];
    const lat1 = segs[i + 3];
    const flux = segs[i + 4];

    const logFactor = Math.max(0, Math.log10(Math.max(400, flux) / 400));
    const lineWidth = Math.min(3.8, (highlightMode ? 1.0 : 0.75) + logFactor * 0.95);
    const alpha = Math.min(0.95, (highlightMode ? 0.65 : 0.55) + logFactor * 0.22);

    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = highlightMode
      ? `rgba(88, 206, 255, ${alpha.toFixed(2)})`
      : `rgba(38, 122, 198, ${alpha.toFixed(2)})`;

    const wraps = Math.abs(lon1 - lon0) > Math.PI;
    if (wraps) {
      if (lon0 < 0) lon0 += TWO_PI;
      if (lon1 < 0) lon1 += TWO_PI;
    }

    const x0 = lonToX(lon0);
    const y0 = latToY(lat0);
    const x1 = lonToX(lon1);
    const y1 = latToY(lat1);

    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();

    if (wraps) {
      ctx.beginPath();
      ctx.moveTo(x0 - width, y0);
      ctx.lineTo(x1 - width, y1);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function formatWaterBodyLabel(
  elevationMeters: number,
  waterBodyType: number,
  riverFluxM3s: number
): string {
  if (elevationMeters < 0) return "海洋";
  if (waterBodyType === WATER_BODY_FRESHWATER_LAKE) return "淡水湖";
  if (waterBodyType === WATER_BODY_SALT_LAKE) return "塩湖・内陸湖";
  if (riverFluxM3s >= 10000) return "大河流域";
  if (riverFluxM3s >= 1500) return "主要河川流域";
  if (riverFluxM3s >= 450) return "支流・小河川";
  return "一般陸地（分水嶺・斜面）";
}

function drawGraticule(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): void {
  ctx.save();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;

  for (let lon = -150; lon <= 150; lon += 30) {
    const x = ((lon + 180) / 360) * width;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }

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
    if (plate.vertexCount === 0) continue;
    const isMicro = plate.scale === "micro";
    // 極小マイクロプレートは矢印の過密を避けてスキップ
    if (isMicro && plate.vertexCount < 90) continue;

    const [rx, ry, rz] = plate.center;
    const lat = Math.asin(Math.max(-1, Math.min(1, ry)));
    const lon = Math.atan2(rz, rx);
    if (Math.abs(lat) > 1.35) continue;

    const wx = plate.eulerAxis[0] * plate.angularSpeed;
    const wy = plate.eulerAxis[1] * plate.angularSpeed;
    const wz = plate.eulerAxis[2] * plate.angularSpeed;
    const vx = wy * rz - wz * ry;
    const vy = wz * rx - wx * rz;
    const vz = wx * ry - wy * rx;

    const sinLon = Math.sin(lon);
    const cosLon = Math.cos(lon);
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);

    const vEast = -sinLon * vx + cosLon * vz;
    const vNorth = -sinLat * cosLon * vx + cosLat * vy - sinLat * sinLon * vz;
    const mag = Math.hypot(vEast, vNorth);
    if (mag < 0.05) continue;

    const x = ((lon + Math.PI) / TWO_PI) * width;
    const y = ((HALF_PI - lat) / Math.PI) * height;

    if (isMicro) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.58)";
      ctx.fillStyle = "rgba(255, 255, 255, 0.58)";
      ctx.lineWidth = 1.25;
      drawArrow(ctx, x, y, vEast * 18, -vNorth * 18, 4.5);
    } else {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      ctx.lineWidth = 2;
      drawArrow(ctx, x, y, vEast * 34, -vNorth * 34, 7);

      ctx.font = "600 11px system-ui, sans-serif";
      ctx.fillStyle = "rgba(10, 14, 24, 0.8)";
      ctx.fillText(`P${plate.id + 1}`, x + 5, y - 5);
      ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
      ctx.fillText(`P${plate.id + 1}`, x + 4, y - 6);
    }
  }

  ctx.restore();
}

/** 海洋上に海流ベクトル、陸地上に卓越風ベクトルを等間隔で描画 */
function drawWindAndCurrentArrows(
  ctx: CanvasRenderingContext2D,
  grid: BakedMapGrid,
  width: number,
  height: number
): void {
  const stepX = 36;
  const stepY = 30;
  ctx.save();

  for (let py = Math.floor(stepY * 0.6); py < height - 12; py += stepY) {
    // 極直近は横方向の矢印が密集するため少し間引く
    const latNorm = Math.abs((py / height) * 2 - 1);
    if (latNorm > 0.88) continue;

    for (let px = Math.floor(stepX * 0.5); px < width - 10; px += stepX) {
      const idx = py * width + px;
      const isOcean = grid.elevation[idx] < 0;

      if (isOcean) {
        const ce = grid.currentEast[idx];
        const cn = grid.currentNorth[idx];
        const mag = Math.hypot(ce, cn);
        if (mag < 0.08) continue;
        const anom = grid.oceanTempAnomalyC[idx];
        const color =
          anom > 1.1
            ? "rgba(255, 162, 112, 0.92)"
            : anom < -1.1
              ? "rgba(130, 224, 255, 0.92)"
              : "rgba(232, 242, 255, 0.78)";
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.6;
        const len = Math.min(22, 8 + mag * 14);
        drawArrow(ctx, px, py, (ce / mag) * len, (-cn / mag) * len, 4.5);
      } else {
        const we = grid.windEast[idx];
        const wn = grid.windNorth[idx];
        const mag = Math.hypot(we, wn);
        if (mag < 0.12) continue;
        ctx.strokeStyle = "rgba(255, 242, 178, 0.78)";
        ctx.fillStyle = "rgba(255, 242, 178, 0.78)";
        ctx.lineWidth = 1.25;
        const len = Math.min(18, 7 + mag * 10);
        drawArrow(ctx, px, py, (we / mag) * len, (-wn / mag) * len, 4);
      }
    }
  }

  ctx.restore();
}

function drawArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dx: number,
  dy: number,
  headSize: number
): void {
  const ex = x + dx;
  const ey = y + dy;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ex, ey);
  ctx.stroke();

  const angle = Math.atan2(dy, dx);
  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(ex - headSize * Math.cos(angle - 0.52), ey - headSize * Math.sin(angle - 0.52));
  ctx.lineTo(ex - headSize * Math.cos(angle + 0.52), ey - headSize * Math.sin(angle + 0.52));
  ctx.closePath();
  ctx.fill();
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

function temperatureColor(t: number): [number, number, number] {
  if (t < -20) return lerpRgb([22, 24, 92], [44, 68, 168], (t + 38) / 18);
  if (t < -5) return lerpRgb([44, 68, 168], [76, 156, 224], (t + 20) / 15);
  if (t < 5) return lerpRgb([76, 156, 224], [108, 210, 184], (t + 5) / 10);
  if (t < 15) return lerpRgb([108, 210, 184], [198, 222, 102], (t - 5) / 10);
  if (t < 24) return lerpRgb([198, 222, 102], [244, 146, 58], (t - 15) / 9);
  return lerpRgb([244, 146, 58], [198, 36, 48], (t - 24) / 10);
}

function precipitationLandColor(mm: number): [number, number, number] {
  if (mm < 150) return lerpRgb([164, 118, 64], [214, 182, 108], mm / 150);
  if (mm < 350) return lerpRgb([214, 182, 108], [214, 212, 128], (mm - 150) / 200);
  if (mm < 800) return lerpRgb([214, 212, 128], [106, 178, 104], (mm - 350) / 450);
  if (mm < 1600) return lerpRgb([106, 178, 104], [46, 148, 148], (mm - 800) / 800);
  return lerpRgb([46, 148, 148], [26, 78, 172], (mm - 1600) / 1800);
}

function oceanCurrentAnomalyColor(anom: number): [number, number, number] {
  if (anom < 0) {
    const t = Math.min(1, -anom / 5.5);
    return lerpRgb([18, 40, 82], [26, 134, 198], t);
  }
  const t = Math.min(1, anom / 5.5);
  return lerpRgb([18, 40, 82], [212, 74, 48], t);
}

function boundaryOverlayColor(bType: number): [number, number, number] {
  switch (bType) {
    case BOUNDARY_CONVERGENT_COLLISION:
      return [255, 56, 138];
    case BOUNDARY_CONVERGENT_SUBDUCTION_UPPER:
      return [255, 138, 42];
    case BOUNDARY_CONVERGENT_TRENCH:
      return [62, 94, 255];
    case BOUNDARY_DIVERGENT_RIDGE:
      return [56, 232, 232];
    case BOUNDARY_DIVERGENT_RIFT:
      return [255, 224, 68];
    case BOUNDARY_TRANSFORM:
      return [226, 232, 242];
    default:
      return [20, 24, 34];
  }
}

function formatWindLabel(east: number, north: number): string {
  const speed = Math.hypot(east, north);
  if (speed < 0.14) return "弱風・無風帯";
  // 風向は「吹いてくる方向」（気象学の標準表記）
  const fromEast = -east;
  const fromNorth = -north;
  const deg = ((Math.atan2(fromEast, fromNorth) * 180) / Math.PI + 360) % 360;
  const dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
  const dirLabel = dirs[Math.round(deg / 45) % 8];
  return `${dirLabel}の風`;
}

function formatCurrentLabel(east: number, north: number, anom: number): string {
  const speed = Math.hypot(east, north);
  const thermal =
    anom > 1.0 ? `暖流 (+${anom.toFixed(1)}°C)` : anom < -1.0 ? `寒流 (${anom.toFixed(1)}°C)` : "中立海流";
  if (speed < 0.08) return `${thermal}・弱流`;
  // 海流は「流れていく方向」（海洋学の標準表記）
  const deg = ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
  const dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
  const dirLabel = dirs[Math.round(deg / 45) % 8];
  return `${thermal}・${dirLabel}向き`;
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

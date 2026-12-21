import {
  BIOME_ALPINE,
  BIOME_COLD_DESERT,
  BIOME_HOT_DESERT,
  BIOME_ICE_SHEET,
  BIOME_LABELS,
  BIOME_MEDITERRANEAN,
  BIOME_OCEAN,
  BIOME_SAVANNA,
  BIOME_STEPPE,
  BIOME_TAIGA,
  BIOME_TEMPERATE_FOREST,
  BIOME_TEMPERATE_RAINFOREST,
  BIOME_TROPICAL_RAINFOREST,
  BIOME_TROPICAL_SEASONAL,
  BIOME_TUNDRA,
  BOUNDARY_CONVERGENT_COLLISION,
  BOUNDARY_CONVERGENT_SUBDUCTION_UPPER,
  BOUNDARY_CONVERGENT_TRENCH,
  BOUNDARY_DIVERGENT_RIDGE,
  BOUNDARY_DIVERGENT_RIFT,
  BOUNDARY_NONE,
  BOUNDARY_TRANSFORM,
  classifyPointBiome,
  KOPPEN_LABELS,
  REALM_NONE,
  WATER_BODY_FRESHWATER_LAKE,
  WATER_BODY_NONE,
  WATER_BODY_SALT_LAKE,
  type WorldTectonicsData,
} from "../simulation";
import { SimplexNoise3D } from "../simulation/noise";
import {
  projectLonLat,
  unprojectNormalized,
  type MapProjection,
} from "./projections";

export type { MapProjection } from "./projections";

export type MapLayer =
  | "atlas"
  | "political"
  | "satellite"
  | "biome"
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
  biomeId: Uint8Array;
  koppenId: Uint8Array;
  realmId: Uint8Array;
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
  biomeLabel: string;
  koppenLabel: string;
  realmLabel: string;
  cultureLabel: string;
  nearestSettlementLabel: string;
}

const TWO_PI = Math.PI * 2;
const HALF_PI = Math.PI * 0.5;

/**
 * 球面メッシュ上のデータを正距円筒図法 (Equirectangular) の 2D ピクセル格子へ重心補間ベイクする。
 */
export function bakeEquirectangularGrid(
  world: WorldTectonicsData,
  width: number,
  height: number,
  applyMicroDetail = true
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
  const biomeId = new Uint8Array(total);
  const koppenId = new Uint8Array(total);
  const realmId = new Uint8Array(total);
  realmId.fill(REALM_NONE);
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
    biomeId: vBiome,
    koppenId: vKoppen,
    realmIds: vRealm,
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

          const dom = w0 >= w1 && w0 >= w2 ? i0 : w1 >= w2 ? i1 : i2;
          plateId[idx] = vPlate[dom];
          crustType[idx] = vCrust[dom];
          boundaryType[idx] = vBound[dom];
          waterBodyType[idx] = vWaterBody[dom];
          biomeId[idx] = vBiome[dom];
          koppenId[idx] = vKoppen[dom];
          realmId[idx] = vRealm[dom];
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

    const maxAbsLat = Math.max(Math.abs(lat0), Math.abs(lat1), Math.abs(lat2));
    if (maxAbsLat > HALF_PI - 0.002) {
      if (Math.abs(lat0) > HALF_PI - 0.002) lon0 = (lon1 + lon2) * 0.5;
      if (Math.abs(lat1) > HALF_PI - 0.002) lon1 = (lon0 + lon2) * 0.5;
      if (Math.abs(lat2) > HALF_PI - 0.002) lon2 = (lon0 + lon1) * 0.5;
    }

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
        biomeId[idx] = biomeId[srcIdx];
        koppenId[idx] = koppenId[srcIdx];
        realmId[idx] = realmId[srcIdx];
        filled[idx] = 1;
      }
    }
  }

  // 球面 3D 高周波ノイズによる海岸線（入り江・岬・小島）と山岳尾根のサブメッシュ微細化
  if (applyMicroDetail) {
    const microNoise = new SimplexNoise3D(`${world.params.seed}:micro-coast`);
    const cosLonTable = new Float32Array(width);
    const sinLonTable = new Float32Array(width);
    for (let px = 0; px < width; px++) {
      const lon = ((px + 0.5) / width) * TWO_PI - Math.PI;
      cosLonTable[px] = Math.cos(lon);
      sinLonTable[px] = Math.sin(lon);
    }

    for (let py = 0; py < height; py++) {
      const lat = HALF_PI - ((py + 0.5) / height) * Math.PI;
      const cosLat = Math.cos(lat);
      const sinLat = Math.sin(lat);
      const row = py * width;
      for (let px = 0; px < width; px++) {
        const idx = row + px;
        if (waterBodyType[idx] !== WATER_BODY_NONE) continue;
        const h = elevation[idx];

        if (h > -420 && h < 540) {
          // 海岸線帯: リアス海岸・フィヨルド・小島・入り江を 3 オクターブの球面 3D fBm で刻む
          const sx = cosLat * cosLonTable[px];
          const sy = sinLat;
          const sz = cosLat * sinLonTable[px];
          const n1 = microNoise.noise3D(sx * 26, sy * 26, sz * 26);
          const n2 = microNoise.noise3D(sx * 58 + 7.3, sy * 58, sz * 58);
          const n3 = microNoise.noise3D(sx * 124, sy * 124 + 4.1, sz * 124);
          const fbm = n1 * 0.54 + n2 * 0.30 + n3 * 0.16;
          // 海岸線 (h=0) 付近で最大振幅、離れるほど滑らかに減衰
          const coastEnvelope =
            h >= 0
              ? Math.max(0, 1 - h / 540)
              : Math.max(0, 1 + h / 420);
          elevation[idx] = h + fbm * 155 * (0.28 + 0.72 * coastEnvelope);
        } else if (h >= 540) {
          // 内陸・山岳帯: 細かな尾根と谷筋を追加
          const sx = cosLat * cosLonTable[px];
          const sy = sinLat;
          const sz = cosLat * sinLonTable[px];
          const r1 = 1 - Math.abs(microNoise.noise3D(sx * 30 + 3.1, sy * 30, sz * 30));
          const r2 = 1 - Math.abs(microNoise.noise3D(sx * 68, sy * 68 + 9.4, sz * 68));
          const ridge = (r1 * r1 * 0.65 + r2 * r2 * 0.35) - 0.38;
          const mountainWeight = Math.min(1, (h - 400) / 2200);
          elevation[idx] = h + ridge * 320 * (0.18 + 0.82 * mountainWeight);
        }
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
    biomeId,
    koppenId,
    realmId,
  };
}

/**
 * 指定レイヤー・指定図法で Canvas に描画する。
 * 3D 地球儀テクスチャ用には常に projection = "equirectangular" で描画する。
 */
export function renderMapToCanvas(
  canvas: HTMLCanvasElement,
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  layer: MapLayer,
  showGraticule: boolean,
  showHydrology = true,
  projection: MapProjection = "equirectangular",
  showBorders = true,
  showHumanGeo = true
): void {
  const { width, height } = grid;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  // 1. まず正距円筒のベースピクセル RGBA バッファを生成
  const equirectRgba = renderBaseEquirectPixels(
    world,
    grid,
    layer,
    showHydrology,
    showBorders
  );

  // 2. 選択された 2D 図法へピクセルを投影
  const outImg = ctx.createImageData(width, height);
  if (projection === "equirectangular") {
    outImg.data.set(equirectRgba);
  } else {
    const out = outImg.data;
    for (let py = 0; py < height; py++) {
      const normY = (py + 0.5) / height;
      const rowOff = py * width;
      for (let px = 0; px < width; px++) {
        const normX = (px + 0.5) / width;
        const pos = unprojectNormalized(normX, normY, projection);
        const o = (rowOff + px) * 4;
        if (!pos) {
          out[o] = 4;
          out[o + 1] = 8;
          out[o + 2] = 17;
          out[o + 3] = 255;
          continue;
        }
        const fx = ((pos.lon + Math.PI) / TWO_PI) * (width - 1);
        const fy = ((HALF_PI - pos.lat) / Math.PI) * (height - 1);
        const sx = Math.max(0, Math.min(width - 1, Math.round(fx)));
        const sy = Math.max(0, Math.min(height - 1, Math.round(fy)));
        const srcO = (sy * width + sx) * 4;
        out[o] = equirectRgba[srcO];
        out[o + 1] = equirectRgba[srcO + 1];
        out[o + 2] = equirectRgba[srcO + 2];
        out[o + 3] = 255;
      }
    }
  }

  ctx.putImageData(outImg, 0, 0);

  // 3. 擬円筒・楕円図法の美しい外周枠線
  if (projection !== "equirectangular") {
    drawProjectionOutline(ctx, projection, width, height);
  }

  // 4. ベクター重ね描き（河川・グリッド・人文・矢印を図法の曲線に沿って鮮明描画）
  if (
    layer === "hydrology" ||
    ((layer === "atlas" ||
      layer === "political" ||
      layer === "terrain" ||
      layer === "satellite" ||
      layer === "biome") &&
      showHydrology)
  ) {
    drawRiverNetwork(
      ctx,
      world,
      width,
      height,
      layer === "hydrology",
      projection,
      layer === "atlas" || layer === "political"
    );
  }

  if (showGraticule) {
    drawGraticule(ctx, width, height, projection);
  }

  if (
    (layer === "political" || layer === "atlas" || layer === "satellite") &&
    showHumanGeo
  ) {
    drawGlobalHumanOverlay(
      ctx,
      world,
      width,
      height,
      projection,
      layer === "atlas" || layer === "political"
    );
  }

  if (layer === "plates") {
    drawPlateVelocityArrows(ctx, world, width, height, projection);
  } else if (layer === "currents") {
    drawWindAndCurrentArrows(ctx, grid, width, height, projection);
  }
}

/**
 * 任意の 2D 図法キャンバス上の正規化座標から地点インスペクタ情報を返す。
 * 楕円・擬円筒の外側をクリック／ホバーした場合は null を返す。
 */
export function inspectGeoPoint(
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  lon: number,
  lat: number,
  overrides?: {
    elevationMeters?: number;
    waterBodyType?: number;
    riverFluxM3s?: number;
  }
): PointInspection {
  const eqNormX = (lon + Math.PI) / TWO_PI;
  const eqNormY = (HALF_PI - lat) / Math.PI;
  const px = Math.max(0, Math.min(grid.width - 1, Math.floor(eqNormX * grid.width)));
  const py = Math.max(0, Math.min(grid.height - 1, Math.floor(eqNormY * grid.height)));
  const idx = py * grid.width + px;

  const lonDeg = (lon * 180) / Math.PI;
  const latDeg = (lat * 180) / Math.PI;
  const elevationMeters =
    overrides?.elevationMeters !== undefined
      ? Math.round(overrides.elevationMeters)
      : Math.round(grid.elevation[idx]);
  const pid = grid.plateId[idx];
  const plate = world.plates[pid];
  const isCont = grid.crustType[idx] === 1;
  const bType = grid.boundaryType[idx];

  // 詳細ズーム時の標高差に合わせて気温減率 (-6.5°C/km) も整合補正
  const elevDiffM = elevationMeters - grid.elevation[idx];
  const temperatureC =
    Math.round((grid.temperatureC[idx] - (elevationMeters >= 0 ? (elevDiffM / 1000) * 6.5 : 0)) * 10) /
    10;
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

  const riverFluxM3s =
    elevationMeters >= 0
      ? Math.round(overrides?.riverFluxM3s ?? grid.riverFluxM3s[idx])
      : 0;
  const wb =
    elevationMeters >= 0
      ? (overrides?.waterBodyType ?? grid.waterBodyType[idx])
      : WATER_BODY_NONE;
  const waterBodyLabel = formatWaterBodyLabel(elevationMeters, wb, riverFluxM3s);
  let bId = elevationMeters >= 0 ? grid.biomeId[idx] : BIOME_OCEAN;
  let kId = elevationMeters >= 0 ? grid.koppenId[idx] : 0;
  // 高精細ズーム時に沿岸の微細陸地とベース格子の海陸がずれた場合も正しい陸地バイオームを算出
  if (elevationMeters >= 0 && (bId === BIOME_OCEAN || kId === 0)) {
    const classified = classifyPointBiome(
      elevationMeters,
      lat,
      temperatureC,
      grid.tempRangeC[idx],
      grid.precipitationMm[idx],
      riverFluxM3s,
      grid.windEast[idx]
    );
    bId = classified.biomeId;
    kId = classified.koppenId;
  }

  let rId = elevationMeters >= 0 ? grid.realmId[idx] : REALM_NONE;
  if (elevationMeters >= 0 && rId === REALM_NONE) {
    const pxL = (px - 1 + grid.width) % grid.width;
    const pxR = (px + 1) % grid.width;
    const pyU = Math.max(0, py - 1) * grid.width;
    const pyD = Math.min(grid.height - 1, py + 1) * grid.width;
    const cands = [
      grid.realmId[py * grid.width + pxL],
      grid.realmId[py * grid.width + pxR],
      grid.realmId[pyU + px],
      grid.realmId[pyD + px],
    ];
    for (let c = 0; c < 4; c++) {
      if (cands[c] !== REALM_NONE) {
        rId = cands[c];
        break;
      }
    }
  }
  const realm = rId !== REALM_NONE ? world.realms[rId] : undefined;
  const realmLabel =
    elevationMeters < 0
      ? "公海"
      : realm
        ? realm.name
        : "無主地・未開地";
  const cultureLabel = realm ? realm.cultureLabel : "—";

  // 最寄り都市・要塞・港湾を大円距離で検索
  let nearestSettlementLabel = "—";
  if (world.settlements.length > 0) {
    const cosLat = Math.cos(lat);
    const px3 = cosLat * Math.cos(lon);
    const py3 = Math.sin(lat);
    const pz3 = cosLat * Math.sin(lon);
    let bestDistKm = Infinity;
    let bestS = world.settlements[0];
    for (let i = 0; i < world.settlements.length; i++) {
      const s = world.settlements[i];
      const sc = Math.cos(s.lat);
      const dot =
        px3 * (sc * Math.cos(s.lon)) +
        py3 * Math.sin(s.lat) +
        pz3 * (sc * Math.sin(s.lon));
      const dKm = Math.acos(Math.max(-1, Math.min(1, dot))) * 6371;
      if (dKm < bestDistKm) {
        bestDistKm = dKm;
        bestS = s;
      }
    }
    const kindJp = formatSettlementKindLabel(bestS.kind);
    nearestSettlementLabel = `${bestS.name}（${kindJp}・約 ${Math.round(bestDistKm).toLocaleString()} km）`;
  }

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
    biomeLabel: BIOME_LABELS[bId] ?? "不明",
    koppenLabel: KOPPEN_LABELS[kId] ?? "不明",
    realmLabel,
    cultureLabel,
    nearestSettlementLabel,
  };
}

export function inspectMapPoint(
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  normX: number,
  normY: number,
  projection: MapProjection = "equirectangular"
): PointInspection | null {
  const geo = unprojectNormalized(normX, normY, projection);
  if (!geo) return null;
  return inspectGeoPoint(world, grid, geo.lon, geo.lat);
}

function renderBaseEquirectPixels(
  world: WorldTectonicsData,
  grid: BakedMapGrid,
  layer: MapLayer,
  showHydrology: boolean,
  showBorders = true
): Uint8ClampedArray {
  const {
    width,
    height,
    elevation,
    plateId,
    crustType,
    boundaryType,
    temperatureC,
    tempRangeC,
    precipitationMm,
    oceanTempAnomalyC,
    riverFluxM3s,
    waterBodyType,
    biomeId,
    realmId,
  } = grid;

  const data = new Uint8ClampedArray(width * height * 4);

  for (let py = 0; py < height; py++) {
    const row = py * width;
    const pyUp = Math.max(0, py - 1) * width;
    const pyDown = Math.min(height - 1, py + 1) * width;
    const absLatDeg = Math.abs(90 - ((py + 0.5) / height) * 180);

    for (let px = 0; px < width; px++) {
      const idx = row + px;
      const h = elevation[idx];

      const pxL = (px - 1 + width) % width;
      const pxR = (px + 1) % width;
      const dzdx = (elevation[row + pxR] - elevation[row + pxL]) * 0.5;
      const dzdy = (elevation[pyDown + px] - elevation[pyUp + px]) * 0.5;
      // 解像度が上がると 1px あたりの水平距離が短くなるため解像度比で勾配スケールを補正
      const resFactor = width / 1200;
      const slopeScale = (h >= 0 ? 1 / 420 : 1 / 2800) * resFactor;
      const nx = -dzdx * slopeScale;
      const ny = -dzdy * slopeScale;
      const nz = 1;
      const invN = 1 / Math.hypot(nx, ny, nz);
      const light = (-0.56 * nx - 0.56 * ny + 0.61 * nz) * invN;
      const shade =
        h >= 0
          ? 0.72 + 0.44 * Math.max(0, Math.min(1, light))
          : 0.93 + 0.11 * Math.max(0, Math.min(1, light));

      const isCoast =
        h >= 0 &&
        (elevation[row + pxL] < 0 ||
          elevation[row + pxR] < 0 ||
          elevation[pyUp + px] < 0 ||
          elevation[pyDown + px] < 0);

      const rid = h >= 0 ? realmId[idx] : REALM_NONE;
      const isRealmBorder =
        h >= 0 &&
        rid !== REALM_NONE &&
        ((elevation[row + pxL] >= 0 && realmId[row + pxL] !== rid) ||
          (elevation[row + pxR] >= 0 && realmId[row + pxR] !== rid) ||
          (elevation[pyUp + px] >= 0 && realmId[pyUp + px] !== rid) ||
          (elevation[pyDown + px] >= 0 && realmId[pyDown + px] !== rid));

      let r = 0;
      let g = 0;
      let b = 0;

      if (layer === "political") {
        if (h < 0) {
          [r, g, b] = atlasOceanColor(h);
          const seaMod = 0.96 + 0.06 * Math.max(0, Math.min(1, light));
          r *= seaMod;
          g *= seaMod;
          b *= seaMod;
        } else {
          const wb = showHydrology ? waterBodyType[idx] : WATER_BODY_NONE;
          if (wb === WATER_BODY_FRESHWATER_LAKE) {
            r = 140;
            g = 204;
            b = 238;
          } else if (wb === WATER_BODY_SALT_LAKE) {
            r = 160;
            g = 216;
            b = 228;
          } else {
            const realm = rid !== REALM_NONE ? world.realms[rid] : undefined;
            const baseCol: [number, number, number] = realm ? realm.color : [224, 226, 220];
            const reliefMod = 0.85 + 0.22 * Math.max(0, Math.min(1, light));
            r = baseCol[0] * reliefMod;
            g = baseCol[1] * reliefMod;
            b = baseCol[2] * reliefMod;
            if (isRealmBorder) {
              r = r * 0.42 + 68 * 0.58;
              g = g * 0.42 + 44 * 0.58;
              b = b * 0.42 + 52 * 0.58;
            } else if (isCoast) {
              r = r * 0.62 + 86 * 0.38;
              g = g * 0.62 + 132 * 0.38;
              b = b * 0.62 + 168 * 0.38;
            }
          }
        }
      } else if (layer === "atlas") {
        if (h < 0) {
          [r, g, b] = atlasOceanColor(h);
          const seaMod = 0.96 + 0.06 * Math.max(0, Math.min(1, light));
          r *= seaMod;
          g *= seaMod;
          b *= seaMod;
        } else {
          const wb = showHydrology ? waterBodyType[idx] : WATER_BODY_NONE;
          if (wb === WATER_BODY_FRESHWATER_LAKE) {
            r = 140;
            g = 204;
            b = 238;
          } else if (wb === WATER_BODY_SALT_LAKE) {
            r = 160;
            g = 216;
            b = 228;
          } else {
            [r, g, b] = atlasLandColor(
              h,
              absLatDeg,
              temperatureC[idx],
              tempRangeC[idx],
              precipitationMm[idx]
            );
            const reliefMod = 0.85 + 0.21 * Math.max(0, Math.min(1, light));
            r *= reliefMod;
            g *= reliefMod;
            b *= reliefMod;
            if (showBorders && isRealmBorder) {
              r = r * 0.48 + 132 * 0.52;
              g = g * 0.48 + 72 * 0.52;
              b = b * 0.48 + 86 * 0.52;
            } else if (isCoast) {
              r = r * 0.62 + 108 * 0.38;
              g = g * 0.62 + 166 * 0.38;
              b = b * 0.62 + 202 * 0.38;
            }
          }
        }
      } else if (layer === "satellite") {
        if (h < 0) {
          const lonRad = ((px + 0.5) / width) * TWO_PI - Math.PI;
          [r, g, b] = satelliteOceanColor(
            h,
            absLatDeg,
            lonRad,
            temperatureC[idx],
            oceanTempAnomalyC[idx]
          );
          r *= shade;
          g *= shade;
          b *= shade;
        } else {
          const wb = showHydrology ? waterBodyType[idx] : WATER_BODY_NONE;
          if (wb === WATER_BODY_FRESHWATER_LAKE) {
            r = 38;
            g = 116;
            b = 178;
          } else if (wb === WATER_BODY_SALT_LAKE) {
            r = 104;
            g = 176;
            b = 184;
          } else {
            [r, g, b] = satelliteLandColor(
              h,
              absLatDeg,
              temperatureC[idx],
              tempRangeC[idx],
              precipitationMm[idx],
              riverFluxM3s[idx]
            );
            r *= shade;
            g *= shade;
            b *= shade;
            if (isCoast) {
              r = r * 0.78 + 14;
              g = g * 0.78 + 20;
              b = b * 0.78 + 28;
            }
          }
        }
      } else if (layer === "biome") {
        if (h < 0) {
          [r, g, b] = [16, 36, 68];
        } else {
          const wb = showHydrology ? waterBodyType[idx] : WATER_BODY_NONE;
          if (wb === WATER_BODY_FRESHWATER_LAKE) {
            r = 46;
            g = 136;
            b = 204;
          } else if (wb === WATER_BODY_SALT_LAKE) {
            r = 114;
            g = 188;
            b = 194;
          } else {
            [r, g, b] = discreteBiomeColor(biomeId[idx]);
            const mod = 0.84 + 0.24 * Math.max(0, Math.min(1, light));
            r *= mod;
            g *= mod;
            b *= mod;
            if (isCoast) {
              r *= 0.62;
              g *= 0.62;
              b *= 0.62;
            }
          }
        }
      } else if (layer === "terrain") {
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
          r *= 0.82 + 0.3 * Math.max(0, Math.min(1, light));
          g *= 0.82 + 0.3 * Math.max(0, Math.min(1, light));
          b *= 0.82 + 0.3 * Math.max(0, Math.min(1, light));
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

  return data;
}

/** 擬円筒・楕円図法の外周輪郭を滑らかに描く */
function drawProjectionOutline(
  ctx: CanvasRenderingContext2D,
  projection: MapProjection,
  width: number,
  height: number
): void {
  ctx.save();
  ctx.strokeStyle = "rgba(130, 166, 218, 0.42)";
  ctx.lineWidth = 1.4;
  ctx.beginPath();

  const steps = 90;
  // 左縁 (lon = -PI, lat = +PI/2 -> -PI/2)
  for (let s = 0; s <= steps; s++) {
    const lat = HALF_PI - (s / steps) * Math.PI;
    const [x, y] = projectLonLat(-Math.PI, lat, projection, width, height);
    if (s === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  // 右縁 (lon = +PI, lat = -PI/2 -> +PI/2)
  for (let s = 0; s <= steps; s++) {
    const lat = -HALF_PI + (s / steps) * Math.PI;
    const [x, y] = projectLonLat(Math.PI, lat, projection, width, height);
    ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();
  ctx.restore();
}

function drawRiverNetwork(
  ctx: CanvasRenderingContext2D,
  world: WorldTectonicsData,
  width: number,
  height: number,
  highlightMode: boolean,
  projection: MapProjection,
  atlasMode = false
): void {
  const segs = world.riverSegments;
  if (!segs || segs.length === 0) return;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const resScale = width / 1200;

  const strokeMeanderingSegment = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    seedVal: number
  ) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy);
    if (len < 0.8) {
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      return;
    }

    // 決定論的な法線オフセットで両端を固定したまま自然な S 字／C 字蛇行を描く
    const nx = -dy / len;
    const ny = dx / len;
    const h1 = Math.sin(seedVal * 127.1 + 311.7) * 43758.5453;
    const h2 = Math.sin(seedVal * 269.5 + 183.3) * 43758.5453;
    const r1 = (h1 - Math.floor(h1)) * 2 - 1; // [-1, 1]
    const r2 = (h2 - Math.floor(h2)) * 2 - 1; // [-1, 1]
    const amp = len * 0.24;

    const c1x = x0 + dx * 0.33 + nx * amp * r1;
    const c1y = y0 + dy * 0.33 + ny * amp * r1;
    const c2x = x0 + dx * 0.67 + nx * amp * r2;
    const c2y = y0 + dy * 0.67 + ny * amp * r2;

    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.bezierCurveTo(c1x, c1y, c2x, c2y, x1, y1);
    ctx.stroke();
  };

  for (let i = 0; i < segs.length; i += 5) {
    const lon0 = segs[i];
    const lat0 = segs[i + 1];
    const lon1 = segs[i + 2];
    const lat1 = segs[i + 3];
    const flux = segs[i + 4];

    const wraps = Math.abs(lon1 - lon0) > Math.PI;
    if (wraps && projection !== "equirectangular") continue;

    const logFactor = Math.max(0, Math.log10(Math.max(400, flux) / 400));
    const lineWidth = Math.min(
      4.4 * resScale,
      ((highlightMode ? 0.85 : 0.65) + logFactor * 0.88) * resScale
    );
    const alpha = Math.min(0.95, (highlightMode ? 0.68 : 0.58) + logFactor * 0.22);

    ctx.lineWidth = lineWidth;
    ctx.strokeStyle = highlightMode
      ? `rgba(88, 206, 255, ${alpha.toFixed(2)})`
      : atlasMode
        ? `rgba(116, 186, 232, ${Math.min(0.95, alpha + 0.12).toFixed(2)})`
        : `rgba(34, 114, 192, ${alpha.toFixed(2)})`;

    const seedVal = lon0 * 17.3 + lat0 * 31.7 + lon1 * 11.1 + lat1 * 23.9;

    if (wraps && projection === "equirectangular") {
      const l0 = lon0 < 0 ? lon0 + TWO_PI : lon0;
      const l1 = lon1 < 0 ? lon1 + TWO_PI : lon1;
      const x0 = ((l0 + Math.PI) / TWO_PI) * width;
      const y0 = ((HALF_PI - lat0) / Math.PI) * height;
      const x1 = ((l1 + Math.PI) / TWO_PI) * width;
      const y1 = ((HALF_PI - lat1) / Math.PI) * height;
      strokeMeanderingSegment(x0, y0, x1, y1, seedVal);
      strokeMeanderingSegment(x0 - width, y0, x1 - width, y1, seedVal);
      continue;
    }

    const [x0, y0] = projectLonLat(lon0, lat0, projection, width, height);
    const [x1, y1] = projectLonLat(lon1, lat1, projection, width, height);
    strokeMeanderingSegment(x0, y0, x1, y1, seedVal);
  }

  ctx.restore();
}

function drawGraticule(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  projection: MapProjection
): void {
  ctx.save();
  ctx.lineWidth = Math.max(1, width / 1200);

  // 経線 (30°刻み、曲線で投影)
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  for (let lonDeg = -150; lonDeg <= 150; lonDeg += 30) {
    const lon = (lonDeg * Math.PI) / 180;
    ctx.beginPath();
    for (let latDeg = -90; latDeg <= 90; latDeg += 5) {
      const [x, y] = projectLonLat(lon, (latDeg * Math.PI) / 180, projection, width, height);
      if (latDeg === -90) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // 緯線 (30°刻み、赤道はやや明確に)
  for (let latDeg = -60; latDeg <= 60; latDeg += 30) {
    const lat = (latDeg * Math.PI) / 180;
    ctx.strokeStyle = latDeg === 0 ? "rgba(255, 232, 160, 0.35)" : "rgba(255, 255, 255, 0.16)";
    ctx.beginPath();
    for (let lonDeg = -180; lonDeg <= 180; lonDeg += 6) {
      const [x, y] = projectLonLat((lonDeg * Math.PI) / 180, lat, projection, width, height);
      if (lonDeg === -180) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.restore();
}

function drawPlateVelocityArrows(
  ctx: CanvasRenderingContext2D,
  world: WorldTectonicsData,
  width: number,
  height: number,
  projection: MapProjection
): void {
  ctx.save();
  const resScale = width / 1200;

  for (const plate of world.plates) {
    if (plate.vertexCount === 0) continue;
    const isMicro = plate.scale === "micro";
    if (isMicro && plate.vertexCount < world.vertexCount * 0.0022) continue;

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

    const [x, y] = projectLonLat(lon, lat, projection, width, height);

    if (isMicro) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.58)";
      ctx.fillStyle = "rgba(255, 255, 255, 0.58)";
      ctx.lineWidth = 1.25 * resScale;
      drawArrow(ctx, x, y, vEast * 18 * resScale, -vNorth * 18 * resScale, 4.5 * resScale);
    } else {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
      ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
      ctx.lineWidth = 2 * resScale;
      drawArrow(ctx, x, y, vEast * 34 * resScale, -vNorth * 34 * resScale, 7 * resScale);

      ctx.font = `600 ${Math.round(11 * resScale)}px system-ui, sans-serif`;
      ctx.fillStyle = "rgba(10, 14, 24, 0.8)";
      ctx.fillText(`P${plate.id + 1}`, x + 5 * resScale, y - 5 * resScale);
      ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
      ctx.fillText(`P${plate.id + 1}`, x + 4 * resScale, y - 6 * resScale);
    }
  }

  ctx.restore();
}

function drawWindAndCurrentArrows(
  ctx: CanvasRenderingContext2D,
  grid: BakedMapGrid,
  width: number,
  height: number,
  projection: MapProjection
): void {
  ctx.save();
  const resScale = width / 1200;

  for (let latDeg = -75; latDeg <= 75; latDeg += 10) {
    const lat = (latDeg * Math.PI) / 180;
    const lonStep = Math.abs(latDeg) >= 65 ? 20 : 12;
    for (let lonDeg = -174; lonDeg <= 174; lonDeg += lonStep) {
      const lon = (lonDeg * Math.PI) / 180;
      const gx = Math.max(0, Math.min(width - 1, Math.floor(((lon + Math.PI) / TWO_PI) * width)));
      const gy = Math.max(0, Math.min(height - 1, Math.floor(((HALF_PI - lat) / Math.PI) * height)));
      const idx = gy * width + gx;
      const [px, py] = projectLonLat(lon, lat, projection, width, height);

      if (grid.elevation[idx] < 0) {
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
        ctx.lineWidth = 1.6 * resScale;
        const len = Math.min(22, 8 + mag * 14) * resScale;
        drawArrow(ctx, px, py, (ce / mag) * len, (-cn / mag) * len, 4.5 * resScale);
      } else {
        const we = grid.windEast[idx];
        const wn = grid.windNorth[idx];
        const mag = Math.hypot(we, wn);
        if (mag < 0.12) continue;
        ctx.strokeStyle = "rgba(255, 242, 178, 0.78)";
        ctx.fillStyle = "rgba(255, 242, 178, 0.78)";
        ctx.lineWidth = 1.25 * resScale;
        const len = Math.min(18, 7 + mag * 10) * resScale;
        drawArrow(ctx, px, py, (we / mag) * len, (-wn / mag) * len, 4 * resScale);
      }
    }
  }

  ctx.restore();
}

export function formatSettlementKindLabel(kind: string): string {
  switch (kind) {
    case "capital":
      return "首都";
    case "port":
      return "主要港湾";
    case "fortress":
      return "要塞都市";
    case "city":
      return "主要都市";
    case "town":
      return "宿場町・地方都市";
    default:
      return "集落";
  }
}

/** 全球図法・3D地球儀テクスチャ用のナポレオン時代人文オーバーレイ（帝国街道・航路・首都・国名） */
function drawGlobalHumanOverlay(
  ctx: CanvasRenderingContext2D,
  world: WorldTectonicsData,
  width: number,
  height: number,
  projection: MapProjection,
  isLightTheme: boolean
): void {
  const resScale = width / 1200;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // 1. 帆船航路 & 帝国街道
  for (let i = 0; i < world.routes.length; i++) {
    const route = world.routes[i];
    if (route.kind === "post_road") continue; // 全球俯瞰では主要街道と航路のみ表示
    const pts = route.points;
    const count = pts.length / 2;
    if (count < 2) continue;

    if (route.kind === "sea_lane") {
      ctx.setLineDash([4 * resScale, 4 * resScale]);
      ctx.strokeStyle = isLightTheme
        ? "rgba(42, 102, 152, 0.42)"
        : "rgba(156, 214, 255, 0.38)";
      ctx.lineWidth = 1.0 * resScale;
    } else {
      ctx.setLineDash([]);
      ctx.strokeStyle = isLightTheme
        ? "rgba(166, 86, 54, 0.58)"
        : "rgba(246, 198, 124, 0.62)";
      ctx.lineWidth = 1.2 * resScale;
    }

    ctx.beginPath();
    let started = false;
    let prevX = 0;
    for (let k = 0; k < count; k++) {
      const lon = pts[k * 2];
      const lat = pts[k * 2 + 1];
      const [x, y] = projectLonLat(lon, lat, projection, width, height);
      if (started && Math.abs(x - prevX) > width * 0.42) {
        ctx.stroke();
        ctx.beginPath();
        started = false;
      }
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
      prevX = x;
    }
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // 2. 首都マーカー
  for (let i = 0; i < world.settlements.length; i++) {
    const s = world.settlements[i];
    if (s.kind !== "capital") continue;
    const [x, y] = projectLonLat(s.lon, s.lat, projection, width, height);
    ctx.fillStyle = "#c83838";
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 1.4 * resScale;
    ctx.beginPath();
    ctx.arc(x, y, 3.2 * resScale, 0, TWO_PI);
    ctx.fill();
    ctx.stroke();
  }

  // 3. 国家名ラベル
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${Math.round(11.5 * resScale)}px "Yu Gothic UI", "Hiragino Sans", system-ui, sans-serif`;
  for (let i = 0; i < world.realms.length; i++) {
    const r = world.realms[i];
    if (r.landVertices < 120) continue;
    const [x, y] = projectLonLat(r.centerLon, r.centerLat, projection, width, height);
    ctx.lineWidth = 3.2 * resScale;
    ctx.strokeStyle = isLightTheme ? "rgba(255, 255, 255, 0.86)" : "rgba(10, 16, 28, 0.85)";
    ctx.strokeText(r.name, x, y);
    ctx.fillStyle = isLightTheme ? "#223042" : "#f2f6fc";
    ctx.fillText(r.name, x, y);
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

/** 地図アプリ風（Google マップ地形図テイスト）の海洋色 */
export function atlasOceanColor(h: number): [number, number, number] {
  if (h < -4000) return lerpRgb([124, 188, 224], [136, 198, 230], (h + 9000) / 5000);
  if (h < -500) return lerpRgb([136, 198, 230], [150, 208, 236], (h + 4000) / 3500);
  return lerpRgb([150, 208, 236], [168, 220, 242], (h + 500) / 500);
}

/** 地図アプリ風（淡いミント・緑の起伏・砂漠・雪山）の陸地色 */
export function atlasLandColor(
  h: number,
  absLatDeg: number,
  tMean: number,
  tRange: number,
  precipMm: number
): [number, number, number] {
  const tWarm = tMean + tRange * 0.5;
  const aridRef = Math.max(120, 20 * Math.max(0, tMean) + 140);
  const moisture = Math.max(0, Math.min(1, precipMm / (aridRef * 2.2)));

  // 平野の明るい淡緑〜クリーム、湿潤な山地はやや深いミントグリーン、乾燥地は柔らかなベージュ
  const aridCol: [number, number, number] = [242, 236, 214];
  const plainCol: [number, number, number] = [226, 246, 226];
  const lushCol: [number, number, number] = [198, 234, 198];

  let col: [number, number, number];
  if (moisture < 0.35) {
    col = lerpRgb(aridCol, plainCol, moisture / 0.35);
  } else {
    col = lerpRgb(plainCol, lushCol, (moisture - 0.35) / 0.65);
  }

  // 標高が上がると山地・丘陵の落ち着いた若草〜灰緑へ緩やかに遷移
  if (h > 180) {
    const hillT = Math.min(1, (h - 180) / 1400);
    const hillTarget: [number, number, number] =
      moisture < 0.25 ? [228, 216, 192] : [182, 220, 184];
    col = lerpRgb(col, hillTarget, hillT * 0.72);
  }
  if (h > 1900) {
    const alpineT = Math.min(1, (h - 1900) / 2600);
    col = lerpRgb(col, [216, 214, 210], alpineT * 0.65);
  }

  // ツンドラ・雪線以上の氷雪は上品な淡い白〜アイスグレー
  const snowlineM = 5100 - 4300 * Math.pow(Math.sin((absLatDeg * Math.PI) / 180), 1.45);
  const iceFromTemp = Math.max(0, Math.min(1, (1.0 - tWarm) / 4.2));
  const iceFromAlt = Math.max(0, Math.min(1, (h - (snowlineM - 200)) / 950));
  const snowT = Math.max(iceFromTemp, iceFromAlt);
  if (snowT > 0) {
    col = lerpRgb(col, [242, 246, 250], snowT * 0.88);
  }

  return col;
}

/** 衛星ビューの海洋色（深海〜大陸棚 + 極域の自然な通年海氷） */
export function satelliteOceanColor(
  h: number,
  absLatDeg: number,
  lonRad: number,
  tempC: number,
  oceanAnomC: number
): [number, number, number] {
  let base: [number, number, number];
  if (h < -4000) base = lerpRgb([9, 24, 58], [16, 44, 92], (h + 9000) / 5000);
  else if (h < -600) base = lerpRgb([16, 44, 92], [28, 78, 134], (h + 4000) / 3400);
  else base = lerpRgb([28, 78, 134], [62, 146, 178], (h + 600) / 600);

  // 極域の通年海氷（暖流の影響や経度方向の自然な揺らぎを織り込んで水平一直線を防ぐ）
  if (tempC < -1.45 && absLatDeg > 70) {
    const wave =
      Math.sin(lonRad * 3 + 0.7) * 1.9 +
      Math.cos(lonRad * 7 - 1.1) * 1.1 +
      Math.sin(lonRad * 13) * 0.6;
    const iceEdgeLat = 78.5 + oceanAnomC * 1.4 + wave;
    const iceT = Math.max(0, Math.min(0.86, (absLatDeg - iceEdgeLat) / 5.5));
    if (iceT > 0) {
      base = lerpRgb(base, [218, 232, 244], iceT);
    }
  }
  return base;
}

/**
 * 衛星ビューの連続植生カラー（砂漠 -> ステップ/サバンナ -> 森林 -> タイガ -> ツンドラ -> 雪氷）
 */
export function satelliteLandColor(
  h: number,
  absLatDeg: number,
  tMean: number,
  tRange: number,
  precipMm: number,
  riverFlux: number
): [number, number, number] {
  const tWarm = tMean + tRange * 0.5;
  const riverBonus =
    riverFlux > 1800 ? Math.min(260, Math.log10(riverFlux / 1200) * 190) : 0;
  const effP = precipMm + riverBonus;

  // 1. 乾燥指数 (0=極乾燥砂漠, 1=極湿潤雨林)
  const aridRef = Math.max(120, 20 * Math.max(0, tMean) + 140);
  const moisture = Math.max(0, Math.min(1, effP / (aridRef * 2.4)));

  // 2. 温暖度に応じた乾燥色・湿潤色
  const warmT = Math.max(0, Math.min(1, (tMean + 6) / 30));
  const desertCol = lerpRgb([166, 152, 128], [212, 184, 132], warmT);
  const steppeCol = lerpRgb([138, 148, 98], [164, 168, 88], warmT);
  const forestCol = lerpRgb([46, 82, 62], [32, 86, 44], warmT);
  const rainCol = lerpRgb([36, 92, 68], [22, 74, 38], warmT);

  let col: [number, number, number];
  if (moisture < 0.28) {
    col = lerpRgb(desertCol, steppeCol, moisture / 0.28);
  } else if (moisture < 0.65) {
    col = lerpRgb(steppeCol, forestCol, (moisture - 0.28) / 0.37);
  } else {
    col = lerpRgb(forestCol, rainCol, (moisture - 0.65) / 0.35);
  }

  // 3. 高山帯の岩肌・疎植生（標高 2200m 以上）
  if (h > 2100) {
    const rockT = Math.max(0, Math.min(0.75, (h - 2100) / 2400));
    col = lerpRgb(col, [132, 122, 112], rockT);
  }

  // 4. ツンドラ遷移 (最暖月 1°C〜10°C)
  if (tWarm < 10.5) {
    const tundraT = Math.max(0, Math.min(1, (10.5 - tWarm) / 8.5));
    col = lerpRgb(col, [122, 128, 108], tundraT * 0.85);
  }

  // 5. 極氷床・高山雪線以上の万年雪
  const snowlineM = 5100 - 4300 * Math.pow(Math.sin((absLatDeg * Math.PI) / 180), 1.45);
  const iceFromTemp = Math.max(0, Math.min(1, (1.2 - tWarm) / 3.8));
  const iceFromAlt = Math.max(0, Math.min(1, (h - (snowlineM - 250)) / 900));
  const snowT = Math.max(iceFromTemp, iceFromAlt);
  if (snowT > 0) {
    col = lerpRgb(col, [238, 244, 250], snowT);
  }

  return col;
}

export function discreteBiomeColor(b: number): [number, number, number] {
  switch (b) {
    case BIOME_ICE_SHEET:
      return [234, 242, 250];
    case BIOME_TUNDRA:
      return [148, 164, 152];
    case BIOME_ALPINE:
      return [148, 138, 146];
    case BIOME_TAIGA:
      return [52, 104, 86];
    case BIOME_COLD_DESERT:
      return [196, 178, 146];
    case BIOME_HOT_DESERT:
      return [230, 194, 118];
    case BIOME_STEPPE:
      return [184, 192, 108];
    case BIOME_SAVANNA:
      return [154, 186, 86];
    case BIOME_TEMPERATE_FOREST:
      return [76, 148, 84];
    case BIOME_MEDITERRANEAN:
      return [128, 158, 76];
    case BIOME_TEMPERATE_RAINFOREST:
      return [38, 132, 112];
    case BIOME_TROPICAL_SEASONAL:
      return [54, 142, 62];
    case BIOME_TROPICAL_RAINFOREST:
      return [22, 102, 48];
    case BIOME_OCEAN:
    default:
      return [16, 36, 68];
  }
}

export function terrainHypsometricColor(h: number): [number, number, number] {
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

export function scientificElevationColor(h: number): [number, number, number] {
  if (h < 0) {
    const t = Math.max(0, Math.min(1, (h + 9000) / 9000));
    return lerpRgb([10, 18, 68], [134, 214, 242], t);
  }
  if (h < 1500) return lerpRgb([42, 152, 92], [234, 218, 104], h / 1500);
  if (h < 4000) return lerpRgb([234, 218, 104], [212, 92, 52], (h - 1500) / 2500);
  return lerpRgb([212, 92, 52], [250, 244, 252], (h - 4000) / 3800);
}

export function temperatureColor(t: number): [number, number, number] {
  if (t < -20) return lerpRgb([22, 24, 92], [44, 68, 168], (t + 38) / 18);
  if (t < -5) return lerpRgb([44, 68, 168], [76, 156, 224], (t + 20) / 15);
  if (t < 5) return lerpRgb([76, 156, 224], [108, 210, 184], (t + 5) / 10);
  if (t < 15) return lerpRgb([108, 210, 184], [198, 222, 102], (t - 5) / 10);
  if (t < 24) return lerpRgb([198, 222, 102], [244, 146, 58], (t - 15) / 9);
  return lerpRgb([244, 146, 58], [198, 36, 48], (t - 24) / 10);
}

export function precipitationLandColor(mm: number): [number, number, number] {
  if (mm < 150) return lerpRgb([164, 118, 64], [214, 182, 108], mm / 150);
  if (mm < 350) return lerpRgb([214, 182, 108], [214, 212, 128], (mm - 150) / 200);
  if (mm < 800) return lerpRgb([214, 212, 128], [106, 178, 104], (mm - 350) / 450);
  if (mm < 1600) return lerpRgb([106, 178, 104], [46, 148, 148], (mm - 800) / 800);
  return lerpRgb([46, 148, 148], [26, 78, 172], (mm - 1600) / 1800);
}

export function oceanCurrentAnomalyColor(anom: number): [number, number, number] {
  if (anom < 0) {
    const t = Math.min(1, -anom / 5.5);
    return lerpRgb([18, 40, 82], [26, 134, 198], t);
  }
  const t = Math.min(1, anom / 5.5);
  return lerpRgb([18, 40, 82], [212, 74, 48], t);
}

export function boundaryOverlayColor(bType: number): [number, number, number] {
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
  const fromEast = -east;
  const fromNorth = -north;
  const deg = ((Math.atan2(fromEast, fromNorth) * 180) / Math.PI + 360) % 360;
  const dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
  return `${dirs[Math.round(deg / 45) % 8]}の風`;
}

function formatCurrentLabel(east: number, north: number, anom: number): string {
  const speed = Math.hypot(east, north);
  const thermal =
    anom > 1.0 ? `暖流 (+${anom.toFixed(1)}°C)` : anom < -1.0 ? `寒流 (${anom.toFixed(1)}°C)` : "中立海流";
  if (speed < 0.08) return `${thermal}・弱流`;
  const deg = ((Math.atan2(east, north) * 180) / Math.PI + 360) % 360;
  const dirs = ["北", "北東", "東", "南東", "南", "南西", "西", "北西"];
  return `${thermal}・${dirs[Math.round(deg / 45) % 8]}向き`;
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

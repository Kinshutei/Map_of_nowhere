import { generateClimate } from "./climate";
import { simulateHydrologyAndErosion } from "./hydrology";
import { createIcosphereMesh } from "./icosphere";
import { generateTectonics, type ProgressCallback } from "./tectonics";
import type { SphericalMesh, TectonicsParams, WorldTectonicsData } from "./types";

export * from "./types";
export { createIcosphereMesh } from "./icosphere";
export { generateTectonics } from "./tectonics";
export { generateClimate } from "./climate";
export { simulateHydrologyAndErosion } from "./hydrology";

const meshCache = new Map<number, SphericalMesh>();

function getOrCreateMesh(subdivision: number): SphericalMesh {
  let mesh = meshCache.get(subdivision);
  if (!mesh) {
    mesh = createIcosphereMesh(subdivision);
    meshCache.set(subdivision, mesh);
  }
  return mesh;
}

/**
 * 指定パラメータで球面メッシュ上の地殻・標高・気候・水系ワールドを生成する。
 * 同一 subdivision のメッシュトポロジはキャッシュして再生成を高速化する。
 */
export function generateWorld(
  params: TectonicsParams,
  onProgress?: ProgressCallback
): WorldTectonicsData {
  const startTime = performance.now();
  onProgress?.("球面メッシュを準備中", 0.05);
  const mesh = getOrCreateMesh(params.subdivision);

  const tectonics = generateTectonics(mesh, params, onProgress);
  const climate = generateClimate(mesh, tectonics.elevation, onProgress);
  const hydrology = simulateHydrologyAndErosion(
    mesh,
    tectonics.elevation,
    climate.temperatureC,
    climate.precipitationMm,
    params.erosionIntensity,
    onProgress
  );

  // 侵食後の陸地標高統計（最高標高・平均陸高）を再集計して整合させる
  let maxElev = -Infinity;
  let landSum = 0;
  let landCount = 0;
  for (let i = 0; i < tectonics.vertexCount; i++) {
    const h = tectonics.elevation[i];
    if (h > maxElev) maxElev = h;
    if (h >= 0) {
      landCount++;
      landSum += h;
    }
  }

  onProgress?.("シミュレーション完了", 1.0);

  return {
    params: tectonics.params,
    vertexCount: tectonics.vertexCount,
    triangleCount: tectonics.triangleCount,
    positions: tectonics.positions,
    latitudes: tectonics.latitudes,
    longitudes: tectonics.longitudes,
    triangles: tectonics.triangles,
    elevation: tectonics.elevation,
    plateIds: tectonics.plateIds,
    crustType: tectonics.crustType,
    boundaryType: tectonics.boundaryType,
    boundaryStress: tectonics.boundaryStress,
    plateVelocity: tectonics.plateVelocity,
    temperatureC: climate.temperatureC,
    tempRangeC: climate.tempRangeC,
    precipitationMm: climate.precipitationMm,
    windEast: climate.windEast,
    windNorth: climate.windNorth,
    currentEast: climate.currentEast,
    currentNorth: climate.currentNorth,
    oceanTempAnomalyC: climate.oceanTempAnomalyC,
    riverFluxM3s: hydrology.riverFluxM3s,
    waterBodyType: hydrology.waterBodyType,
    riverSegments: hydrology.riverSegments,
    plates: tectonics.plates,
    stats: {
      ...tectonics.baseStats,
      maxElevationMeters: Math.round(maxElev),
      meanLandElevationMeters: landCount > 0 ? Math.round(landSum / landCount) : 0,
      meanGlobalTempC: climate.meanGlobalTempC,
      meanLandTempC: climate.meanLandTempC,
      meanLandPrecipMm: climate.meanLandPrecipMm,
      aridLandRatio: climate.aridLandRatio,
      lakeLandRatio: hydrology.lakeLandRatio,
      majorRiverSegments: hydrology.majorRiverSegments,
      maxRiverFluxM3s: hydrology.maxRiverFluxM3s,
      generationTimeMs: Math.round(performance.now() - startTime),
    },
  };
}

import { generateClimate } from "./climate";
import { createIcosphereMesh } from "./icosphere";
import { generateTectonics, type ProgressCallback } from "./tectonics";
import type { SphericalMesh, TectonicsParams, WorldTectonicsData } from "./types";

export * from "./types";
export { createIcosphereMesh } from "./icosphere";
export { generateTectonics } from "./tectonics";
export { generateClimate } from "./climate";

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
 * 指定パラメータで球面メッシュ上の地殻・標高・気候ワールドを生成する。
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
    plates: tectonics.plates,
    stats: {
      ...tectonics.baseStats,
      meanGlobalTempC: climate.meanGlobalTempC,
      meanLandTempC: climate.meanLandTempC,
      meanLandPrecipMm: climate.meanLandPrecipMm,
      aridLandRatio: climate.aridLandRatio,
      generationTimeMs: Math.round(performance.now() - startTime),
    },
  };
}

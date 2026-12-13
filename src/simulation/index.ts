import { createIcosphereMesh } from "./icosphere";
import { generateTectonics, type ProgressCallback } from "./tectonics";
import type { SphericalMesh, TectonicsParams, WorldTectonicsData } from "./types";

export * from "./types";
export { createIcosphereMesh } from "./icosphere";
export { generateTectonics } from "./tectonics";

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
 * 指定パラメータで球面メッシュ上の地殻・標高ワールドを生成する。
 * 同一 subdivision のメッシュトポロジはキャッシュして再生成を高速化する。
 */
export function generateWorld(
  params: TectonicsParams,
  onProgress?: ProgressCallback
): WorldTectonicsData {
  onProgress?.("球面メッシュを準備中", 0.05);
  const mesh = getOrCreateMesh(params.subdivision);
  return generateTectonics(mesh, params, onProgress);
}

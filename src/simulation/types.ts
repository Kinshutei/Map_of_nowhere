export type PlateCrustType = "continental" | "oceanic";

export const BOUNDARY_NONE = 0;
export const BOUNDARY_CONVERGENT_COLLISION = 1; // 大陸×大陸（ヒマラヤ型造山帯）
export const BOUNDARY_CONVERGENT_SUBDUCTION_UPPER = 2; // 沈み込み上盤（アンデス・島弧側）
export const BOUNDARY_CONVERGENT_TRENCH = 3; // 沈み込み下盤（海溝側）
export const BOUNDARY_DIVERGENT_RIDGE = 4; // 海洋発散（中央海嶺）
export const BOUNDARY_DIVERGENT_RIFT = 5; // 大陸発散（大地溝帯・リフト）
export const BOUNDARY_TRANSFORM = 6; // トランスフォーム断層

export interface TectonicsParams {
  seed: string;
  /** 正二十面体の細分割レベル (5=10,242頂点, 6=40,962頂点) */
  subdivision: number;
  /** プレート総数 (地球は主要7 + 小多数 = 14〜16程度) */
  plateCount: number;
  /** 目標とする陸地比率 (0.15〜0.55, 地球は約0.29) */
  targetLandRatio: number;
  /** 造山活動の強さ (0.5〜1.6, 地球標準=1.0) */
  tectonicIntensity: number;
}

export const DEFAULT_TECTONICS_PARAMS: TectonicsParams = {
  seed: "earth-alt-001",
  subdivision: 6,
  plateCount: 14,
  targetLandRatio: 0.29,
  tectonicIntensity: 1.0,
};

export interface PlateInfo {
  id: number;
  crustType: PlateCrustType;
  /** オイラー回転ベクトル (角速度 rad/単位時間) */
  eulerAxis: [number, number, number];
  angularSpeed: number;
  /** プレートの代表中心（単位球面上） */
  center: [number, number, number];
  /** 頂点数 */
  vertexCount: number;
  /** 表示用カラー (RGB 0-255) */
  color: [number, number, number];
}

export interface WorldStats {
  vertexCount: number;
  triangleCount: number;
  landRatio: number;
  oceanRatio: number;
  shelfRatio: number;
  minElevationMeters: number;
  maxElevationMeters: number;
  meanLandElevationMeters: number;
  meanOceanDepthMeters: number;
  continentalPlateCount: number;
  oceanicPlateCount: number;
  generationTimeMs: number;
}

export interface SphericalMesh {
  vertexCount: number;
  triangleCount: number;
  /** 長さ vertexCount * 3: [x, y, z, ...] (単位球面) */
  positions: Float32Array;
  /** 長さ vertexCount: 緯度 (rad, -PI/2..PI/2) */
  latitudes: Float32Array;
  /** 長さ vertexCount: 経度 (rad, -PI..PI) */
  longitudes: Float32Array;
  /** 長さ triangleCount * 3: 三角形の頂点インデックス */
  triangles: Uint32Array;
  /** CSR形式の隣接頂点リスト */
  neighborOffsets: Uint32Array;
  neighbors: Uint32Array;
  /** 各頂点から隣接頂点までの平均大円距離 (rad) */
  meanEdgeLengthRad: number;
}

export interface WorldTectonicsData {
  params: TectonicsParams;
  vertexCount: number;
  triangleCount: number;
  positions: Float32Array;
  latitudes: Float32Array;
  longitudes: Float32Array;
  triangles: Uint32Array;
  /** 標高 (メートル, 約 -10500m 〜 +8800m, 海面 = 0m) */
  elevation: Float32Array;
  /** 各頂点の所属プレートID */
  plateIds: Uint8Array;
  /** 各頂点の地殻種別 (0 = 海洋性地殻, 1 = 大陸性地殻) */
  crustType: Uint8Array;
  /** プレート境界タイプ (BOUNDARY_* 定数) */
  boundaryType: Uint8Array;
  /** 境界の収束(+)/発散(-)強度 (-1..+1 相当) */
  boundaryStress: Float32Array;
  /** 各頂点のプレート移動速度ベクトル [vx, vy, vz, ...] */
  plateVelocity: Float32Array;
  /** プレート一覧 */
  plates: PlateInfo[];
  /** 生成結果の統計情報 */
  stats: WorldStats;
}

export type PlateCrustType = "continental" | "oceanic";
export type PlateScale = "major" | "micro";

export type CultureId =
  | "imperial"
  | "mediterranean"
  | "nordic"
  | "steppe"
  | "desert"
  | "maritime";

export type SettlementKind = "capital" | "city" | "port" | "fortress" | "town";

export type RouteKind = "imperial_road" | "post_road" | "sea_lane";

export const REALM_NONE = 255;

export interface RealmInfo {
  id: number;
  /** 正式国名（例: ヴァルモン帝国） */
  name: string;
  /** 短縮名（例: ヴァルモン） */
  shortName: string;
  /** 政体（例: 帝国 / 王国 / 共和国 / 大公国 / 首長国） */
  government: string;
  culture: CultureId;
  cultureLabel: string;
  color: [number, number, number];
  capitalCityId: number;
  center: [number, number, number];
  centerLon: number;
  centerLat: number;
  landVertices: number;
  populationEst: number;
}

export interface SettlementInfo {
  id: number;
  name: string;
  kind: SettlementKind;
  realmId: number;
  culture: CultureId;
  lon: number;
  lat: number;
  elevationMeters: number;
  population: number;
  isCoastal: boolean;
}

export interface TradeRoute {
  id: number;
  kind: RouteKind;
  fromCityId: number;
  toCityId: number;
  /** 2要素1組 [lon0, lat0, lon1, lat1, ...] */
  points: Float32Array;
}

export const BOUNDARY_NONE = 0;
export const BOUNDARY_CONVERGENT_COLLISION = 1; // 大陸×大陸（ヒマラヤ型造山帯）
export const BOUNDARY_CONVERGENT_SUBDUCTION_UPPER = 2; // 沈み込み上盤（アンデス・島弧側）
export const BOUNDARY_CONVERGENT_TRENCH = 3; // 沈み込み下盤（海溝側）
export const BOUNDARY_DIVERGENT_RIDGE = 4; // 海洋発散（中央海嶺）
export const BOUNDARY_DIVERGENT_RIFT = 5; // 大陸発散（大地溝帯・リフト）
export const BOUNDARY_TRANSFORM = 6; // トランスフォーム断層

export const WATER_BODY_NONE = 0;
export const WATER_BODY_FRESHWATER_LAKE = 1; // 淡水湖（湿潤盆地・地溝湖など）
export const WATER_BODY_SALT_LAKE = 2; // 塩湖・内陸湖（乾燥盆地）

export const BIOME_OCEAN = 0;
export const BIOME_ICE_SHEET = 1; // 氷床・万年雪
export const BIOME_TUNDRA = 2; // ツンドラ
export const BIOME_ALPINE = 3; // 高山帯・高山荒原
export const BIOME_TAIGA = 4; // 亜寒帯針葉樹林（タイガ）
export const BIOME_COLD_DESERT = 5; // 寒冷砂漠（ゴビ・パタゴニア型）
export const BIOME_HOT_DESERT = 6; // 亜熱帯・熱帯砂漠（サハラ・アラビア型）
export const BIOME_STEPPE = 7; // 温帯草原・ステップ
export const BIOME_SAVANNA = 8; // サバンナ・熱帯疎林
export const BIOME_TEMPERATE_FOREST = 9; // 温帯落葉・混合林
export const BIOME_MEDITERRANEAN = 10; // 地中海性・常緑硬葉樹林
export const BIOME_TEMPERATE_RAINFOREST = 11; // 温帯雨林
export const BIOME_TROPICAL_SEASONAL = 12; // 熱帯季節林（モンスーン林）
export const BIOME_TROPICAL_RAINFOREST = 13; // 熱帯雨林

export const KOPPEN_OCEAN = 0;
export const KOPPEN_AF = 1;
export const KOPPEN_AM = 2;
export const KOPPEN_AW = 3;
export const KOPPEN_BWH = 4;
export const KOPPEN_BWK = 5;
export const KOPPEN_BSH = 6;
export const KOPPEN_BSK = 7;
export const KOPPEN_CFA = 8;
export const KOPPEN_CFB = 9;
export const KOPPEN_CS = 10;
export const KOPPEN_DFB = 11;
export const KOPPEN_DFC = 12;
export const KOPPEN_ET = 13;
export const KOPPEN_EF = 14;

export interface TectonicsParams {
  seed: string;
  /** 正二十面体の細分割レベル (5=10,242頂点, 6=40,962頂点, 7=163,842頂点) */
  subdivision: number;
  /** 主要プレート数 (地球は約 14 枚) */
  plateCount: number;
  /** 小規模（マイクロ）プレート数 (地球は大プレートの合間に約 40 枚) */
  microPlateCount: number;
  /** 目標とする陸地比率 (0.15〜0.55, 地球は約0.29) */
  targetLandRatio: number;
  /** 造山活動の強さ (0.5〜1.6, 地球標準=1.0) */
  tectonicIntensity: number;
  /** 水力侵食の強さ (0.0〜1.5, 地球標準=1.0) */
  erosionIntensity: number;
}

export const DEFAULT_TECTONICS_PARAMS: TectonicsParams = {
  seed: "earth-alt-001",
  subdivision: 7,
  plateCount: 14,
  microPlateCount: 40,
  targetLandRatio: 0.29,
  tectonicIntensity: 1.0,
  erosionIntensity: 1.0,
};

export interface PlateInfo {
  id: number;
  scale: PlateScale;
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
  majorPlateCount: number;
  microPlateCount: number;
  continentalPlateCount: number;
  oceanicPlateCount: number;
  meanGlobalTempC: number;
  meanLandTempC: number;
  meanLandPrecipMm: number;
  aridLandRatio: number;
  lakeLandRatio: number;
  majorRiverSegments: number;
  maxRiverFluxM3s: number;
  forestLandRatio: number;
  grasslandLandRatio: number;
  desertLandRatio: number;
  iceTundraLandRatio: number;
  realmCount: number;
  settlementCount: number;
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
  /** 年平均気温 (°C) */
  temperatureC: Float32Array;
  /** 季節気温較差 (最暖月 - 最寒月, °C) */
  tempRangeC: Float32Array;
  /** 年降水量 (mm/年) */
  precipitationMm: Float32Array;
  /** 卓越風の東向き成分 (正=西風, 負=東風) */
  windEast: Float32Array;
  /** 卓越風の北向き成分 (正=南風/北向き, 負=北風/南向き) */
  windNorth: Float32Array;
  /** 表層海流の東向き成分 (陸地は 0) */
  currentEast: Float32Array;
  /** 表層海流の北向き成分 (陸地は 0) */
  currentNorth: Float32Array;
  /** 海流温度異常 (°C, 正=暖流, 負=寒流, 沿岸陸地にも影響値が入る) */
  oceanTempAnomalyC: Float32Array;
  /** 河川流量 (m³/s 相当、海洋は 0) */
  riverFluxM3s: Float32Array;
  /** 水域区分 (WATER_BODY_* 定数: 0=なし, 1=淡水湖, 2=塩湖) */
  waterBodyType: Uint8Array;
  /** 河川セグメント配列: 5要素1組 [lon0, lat0, lon1, lat1, fluxM3s] */
  riverSegments: Float32Array;
  /** 植生バイオーム ID (BIOME_* 定数) */
  biomeId: Uint8Array;
  /** ケッペン気候区分 ID (KOPPEN_* 定数) */
  koppenId: Uint8Array;
  /** 所属国家 ID (0..N-1, 255=海洋・無主地) */
  realmIds: Uint8Array;
  /** 国家一覧（ナポレオン戦争時代想定） */
  realms: RealmInfo[];
  /** 都市・要塞・港湾・宿場町一覧 */
  settlements: SettlementInfo[];
  /** 帝国街道・地方街道・主要帆船航路 */
  routes: TradeRoute[];
  /** プレート一覧 */
  plates: PlateInfo[];
  /** 生成結果の統計情報 */
  stats: WorldStats;
}

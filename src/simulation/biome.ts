import {
  BIOME_ALPINE,
  BIOME_COLD_DESERT,
  BIOME_HOT_DESERT,
  BIOME_ICE_SHEET,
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
  KOPPEN_AF,
  KOPPEN_AM,
  KOPPEN_AW,
  KOPPEN_BSH,
  KOPPEN_BSK,
  KOPPEN_BWH,
  KOPPEN_BWK,
  KOPPEN_CFA,
  KOPPEN_CFB,
  KOPPEN_CS,
  KOPPEN_DFB,
  KOPPEN_DFC,
  KOPPEN_EF,
  KOPPEN_ET,
  KOPPEN_OCEAN,
} from "./types";

export interface BiomeResult {
  biomeId: Uint8Array;
  koppenId: Uint8Array;
  forestLandRatio: number;
  grasslandLandRatio: number;
  desertLandRatio: number;
  iceTundraLandRatio: number;
}

export const BIOME_LABELS: Readonly<Record<number, string>> = {
  [BIOME_OCEAN]: "海洋",
  [BIOME_ICE_SHEET]: "氷床・万年雪",
  [BIOME_TUNDRA]: "ツンドラ",
  [BIOME_ALPINE]: "高山帯・高山荒原",
  [BIOME_TAIGA]: "亜寒帯針葉樹林（タイガ）",
  [BIOME_COLD_DESERT]: "寒冷砂漠",
  [BIOME_HOT_DESERT]: "熱帯・亜熱帯砂漠",
  [BIOME_STEPPE]: "温帯草原・ステップ",
  [BIOME_SAVANNA]: "サバンナ・熱帯疎林",
  [BIOME_TEMPERATE_FOREST]: "温帯落葉・混合林",
  [BIOME_MEDITERRANEAN]: "地中海性・常緑硬葉樹林",
  [BIOME_TEMPERATE_RAINFOREST]: "温帯雨林",
  [BIOME_TROPICAL_SEASONAL]: "熱帯季節林（モンスーン林）",
  [BIOME_TROPICAL_RAINFOREST]: "熱帯雨林",
};

export const KOPPEN_LABELS: Readonly<Record<number, string>> = {
  [KOPPEN_OCEAN]: "海洋",
  [KOPPEN_AF]: "Af（熱帯雨林気候）",
  [KOPPEN_AM]: "Am（熱帯モンスーン気候）",
  [KOPPEN_AW]: "Aw（サバナ気候）",
  [KOPPEN_BWH]: "BWh（高温砂漠気候）",
  [KOPPEN_BWK]: "BWk（低温砂漠気候）",
  [KOPPEN_BSH]: "BSh（高温ステップ気候）",
  [KOPPEN_BSK]: "BSk（低温ステップ気候）",
  [KOPPEN_CFA]: "Cfa（温暖湿潤気候）",
  [KOPPEN_CFB]: "Cfb（西岸海洋性気候）",
  [KOPPEN_CS]: "Cs（地中海性気候）",
  [KOPPEN_DFB]: "Dfb（亜寒帯湿潤気候）",
  [KOPPEN_DFC]: "Dfc（亜寒帯寒冷・タイガ気候）",
  [KOPPEN_ET]: "ET（ツンドラ気候）",
  [KOPPEN_EF]: "EF（氷雪気候）",
};

/**
 * 単一地点の標高・緯度・気候値からバイオーム ID とケッペン気候区分 ID を返す。
 */
export function classifyPointBiome(
  h: number,
  latRad: number,
  tMean: number,
  tRange: number,
  rawPrecip: number,
  riverFlux: number,
  windEastVal: number
): { biomeId: number; koppenId: number } {
  if (h < 0) {
    return { biomeId: BIOME_OCEAN, koppenId: KOPPEN_OCEAN };
  }
  const tWarm = tMean + tRange * 0.5;
  const tCold = tMean - tRange * 0.5;
  const absLatDeg = Math.abs((latRad * 180) / Math.PI);
  const riverBonus =
    riverFlux > 1800 ? Math.min(260, Math.log10(riverFlux / 1200) * 190) : 0;
  const effPrecip = rawPrecip + riverBonus;
  const snowlineM = 5100 - 4300 * Math.pow(Math.sin((absLatDeg * Math.PI) / 180), 1.45);
  const aridThreshold = Math.max(120, 20 * Math.max(0, tMean) + 140);
  const desertLimit = aridThreshold * 0.52;
  const steppeLimit = aridThreshold * 1.02;

  let k: number;
  if (tWarm < 0 || h >= snowlineM + 350) {
    k = KOPPEN_EF;
  } else if (tWarm < 10) {
    k = KOPPEN_ET;
  } else if (effPrecip < desertLimit) {
    k = tMean >= 18 ? KOPPEN_BWH : KOPPEN_BWK;
  } else if (effPrecip < steppeLimit) {
    k = tMean >= 18 ? KOPPEN_BSH : KOPPEN_BSK;
  } else if (tCold >= 17.5 || tMean >= 22.5) {
    if (effPrecip >= 1850) k = KOPPEN_AF;
    else if (effPrecip >= 1150) k = KOPPEN_AM;
    else k = KOPPEN_AW;
  } else if (tCold >= -3) {
    if (absLatDeg >= 26 && absLatDeg <= 43 && effPrecip < 820 && windEastVal > -0.15) {
      k = KOPPEN_CS;
    } else if (tWarm >= 22) {
      k = KOPPEN_CFA;
    } else {
      k = KOPPEN_CFB;
    }
  } else {
    k = tWarm >= 15 && tMean > 1.5 ? KOPPEN_DFB : KOPPEN_DFC;
  }

  let b: number;
  if (k === KOPPEN_EF) {
    b = BIOME_ICE_SHEET;
  } else if (h >= 3100 && tWarm < 13) {
    b = BIOME_ALPINE;
  } else if (k === KOPPEN_ET) {
    b = BIOME_TUNDRA;
  } else if (k === KOPPEN_BWH) {
    b = BIOME_HOT_DESERT;
  } else if (k === KOPPEN_BWK) {
    b = tMean >= 11 ? BIOME_HOT_DESERT : BIOME_COLD_DESERT;
  } else if (k === KOPPEN_BSH || k === KOPPEN_AW) {
    b = BIOME_SAVANNA;
  } else if (k === KOPPEN_BSK) {
    b = BIOME_STEPPE;
  } else if (k === KOPPEN_AF) {
    b = BIOME_TROPICAL_RAINFOREST;
  } else if (k === KOPPEN_AM) {
    b = BIOME_TROPICAL_SEASONAL;
  } else if (k === KOPPEN_CS) {
    b = BIOME_MEDITERRANEAN;
  } else if (k === KOPPEN_CFA || k === KOPPEN_CFB) {
    b = effPrecip >= 1650 ? BIOME_TEMPERATE_RAINFOREST : BIOME_TEMPERATE_FOREST;
  } else if (k === KOPPEN_DFB) {
    b = effPrecip < 450 ? BIOME_STEPPE : BIOME_TEMPERATE_FOREST;
  } else {
    b = effPrecip < 260 ? BIOME_TUNDRA : BIOME_TAIGA;
  }

  return { biomeId: b, koppenId: k };
}

/**
 * 気温（年平均・季節較差）・降水量・標高・河川流量（オアシス／大河補正）から
 * ウィッタカー系バイオームとケッペン気候区分を分類する。
 */
export function classifyBiomes(
  elevation: Float32Array,
  latitudes: Float32Array,
  temperatureC: Float32Array,
  tempRangeC: Float32Array,
  precipitationMm: Float32Array,
  riverFluxM3s: Float32Array,
  windEast: Float32Array
): BiomeResult {
  const n = elevation.length;
  const biomeId = new Uint8Array(n);
  const koppenId = new Uint8Array(n);

  let landCount = 0;
  let forestCount = 0;
  let grasslandCount = 0;
  let desertCount = 0;
  let iceTundraCount = 0;

  for (let i = 0; i < n; i++) {
    const h = elevation[i];
    if (h < 0) {
      biomeId[i] = BIOME_OCEAN;
      koppenId[i] = KOPPEN_OCEAN;
      continue;
    }

    landCount++;
    const tMean = temperatureC[i];
    const tRange = tempRangeC[i];
    const tWarm = tMean + tRange * 0.5;
    const tCold = tMean - tRange * 0.5;
    const rawPrecip = precipitationMm[i];
    const absLatDeg = Math.abs((latitudes[i] * 180) / Math.PI);

    // 乾燥帯を貫く大河（ナイル型）では河畔の土壌水分をわずかに補強
    const riverBonus =
      riverFluxM3s[i] > 1800
        ? Math.min(260, Math.log10(riverFluxM3s[i] / 1200) * 190)
        : 0;
    const effPrecip = rawPrecip + riverBonus;

    // 緯度に応じた高山雪線高度（赤道 ≈ 5000m, 中緯度 ≈ 3100m, 高緯度 ≈ 900m）
    const snowlineM = 5100 - 4300 * Math.pow(Math.sin((absLatDeg * Math.PI) / 180), 1.45);

    // ケッペン乾燥限界の簡易指標 (P_th ≈ 20 * T + 140)
    const aridThreshold = Math.max(120, 20 * Math.max(0, tMean) + 140);
    const desertLimit = aridThreshold * 0.52;
    const steppeLimit = aridThreshold * 1.02;

    // 1. ケッペン気候区分
    let k: number;
    if (tWarm < 0 || h >= snowlineM + 350) {
      k = KOPPEN_EF;
    } else if (tWarm < 10) {
      k = KOPPEN_ET;
    } else if (effPrecip < desertLimit) {
      k = tMean >= 18 ? KOPPEN_BWH : KOPPEN_BWK;
    } else if (effPrecip < steppeLimit) {
      k = tMean >= 18 ? KOPPEN_BSH : KOPPEN_BSK;
    } else if (tCold >= 17.5 || tMean >= 22.5) {
      if (effPrecip >= 1850) k = KOPPEN_AF;
      else if (effPrecip >= 1150) k = KOPPEN_AM;
      else k = KOPPEN_AW;
    } else if (tCold >= -3) {
      // 温帯 (C): 亜熱帯縁辺の西風帯・中程度乾燥域は地中海性 (Cs)
      if (absLatDeg >= 26 && absLatDeg <= 43 && effPrecip < 820 && windEast[i] > -0.15) {
        k = KOPPEN_CS;
      } else if (tWarm >= 22) {
        k = KOPPEN_CFA;
      } else {
        k = KOPPEN_CFB;
      }
    } else {
      k = tWarm >= 15 && tMean > 1.5 ? KOPPEN_DFB : KOPPEN_DFC;
    }
    koppenId[i] = k;

    // 2. 植生バイオーム分類（砂漠 → ステップ/サバンナ → 森林の自然な遷移を保証）
    let b: number;
    if (k === KOPPEN_EF) {
      b = BIOME_ICE_SHEET;
      iceTundraCount++;
    } else if (h >= 3100 && tWarm < 13) {
      b = BIOME_ALPINE;
      iceTundraCount++;
    } else if (k === KOPPEN_ET) {
      b = BIOME_TUNDRA;
      iceTundraCount++;
    } else if (k === KOPPEN_BWH) {
      b = BIOME_HOT_DESERT;
      desertCount++;
    } else if (k === KOPPEN_BWK) {
      b = tMean >= 11 ? BIOME_HOT_DESERT : BIOME_COLD_DESERT;
      desertCount++;
    } else if (k === KOPPEN_BSH || k === KOPPEN_AW) {
      b = BIOME_SAVANNA;
      grasslandCount++;
    } else if (k === KOPPEN_BSK) {
      b = BIOME_STEPPE;
      grasslandCount++;
    } else if (k === KOPPEN_AF) {
      b = BIOME_TROPICAL_RAINFOREST;
      forestCount++;
    } else if (k === KOPPEN_AM) {
      b = BIOME_TROPICAL_SEASONAL;
      forestCount++;
    } else if (k === KOPPEN_CS) {
      b = BIOME_MEDITERRANEAN;
      forestCount++;
    } else if (k === KOPPEN_CFA || k === KOPPEN_CFB) {
      b = effPrecip >= 1650 ? BIOME_TEMPERATE_RAINFOREST : BIOME_TEMPERATE_FOREST;
      forestCount++;
    } else if (k === KOPPEN_DFB) {
      b = effPrecip < 450 ? BIOME_STEPPE : BIOME_TEMPERATE_FOREST;
      if (b === BIOME_STEPPE) grasslandCount++;
      else forestCount++;
    } else {
      b = effPrecip < 260 ? BIOME_TUNDRA : BIOME_TAIGA;
      if (b === BIOME_TUNDRA) iceTundraCount++;
      else forestCount++;
    }

    biomeId[i] = b;
  }

  return {
    biomeId,
    koppenId,
    forestLandRatio: landCount > 0 ? forestCount / landCount : 0,
    grasslandLandRatio: landCount > 0 ? grasslandCount / landCount : 0,
    desertLandRatio: landCount > 0 ? desertCount / landCount : 0,
    iceTundraLandRatio: landCount > 0 ? iceTundraCount / landCount : 0,
  };
}

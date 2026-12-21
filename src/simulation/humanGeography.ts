import { SeededRng } from "./rng";
import type { ProgressCallback } from "./tectonics";
import {
  BIOME_ALPINE,
  BIOME_COLD_DESERT,
  BIOME_HOT_DESERT,
  BIOME_ICE_SHEET,
  BIOME_MEDITERRANEAN,
  BIOME_STEPPE,
  BIOME_TUNDRA,
  REALM_NONE,
  WATER_BODY_NONE,
  type CultureId,
  type RealmInfo,
  type RouteKind,
  type SettlementInfo,
  type SettlementKind,
  type SphericalMesh,
  type TradeRoute,
} from "./types";

const EARTH_RADIUS_KM = 6371;

export interface HumanGeographyResult {
  realmIds: Uint8Array;
  realms: RealmInfo[];
  settlements: SettlementInfo[];
  routes: TradeRoute[];
}

export const CULTURE_LABELS: Readonly<Record<CultureId, string>> = {
  imperial: "大陸帝国圏",
  mediterranean: "地中海・海洋圏",
  nordic: "北欧・寒帯圏",
  steppe: "東方草原・内陸圏",
  desert: "乾燥・隊商交易圏",
  maritime: "南方海洋・交易圏",
};

interface CulturePhonology {
  starts: ReadonlyArray<string>;
  mids: ReadonlyArray<string>;
  ends: ReadonlyArray<string>;
  realmSuffixes: ReadonlyArray<string>;
  portSuffixes: ReadonlyArray<string>;
  fortSuffixes: ReadonlyArray<string>;
  townSuffixes: ReadonlyArray<string>;
  governmentsLarge: ReadonlyArray<string>;
  governmentsMid: ReadonlyArray<string>;
  governmentsSmall: ReadonlyArray<string>;
}

const CULTURE_PHONOLOGY: Readonly<Record<CultureId, CulturePhonology>> = {
  imperial: {
    starts: [
      "ヴァル", "リュク", "シュト", "ボレ", "サン", "ロワ", "フラン", "メル", "グラン",
      "シャル", "アウ", "ベル", "ノワ", "クレ", "デュ", "フォン", "オル", "ラン", "モント",
    ],
    mids: ["ラ", "ロ", "リ", "ル", "ネ", "テ", "ヴェ", "ザ", "ド", "レ", "マ", "ノ"],
    ends: ["モン", "サン", "ール", "ブルク", "ヴィル", "ニュ", "ン", "ル", "リエ", "ス", "トン", "ダン"],
    realmSuffixes: ["ヴァル", "ラン", "リア", "シア", "ニア", "マルク", "ディア"],
    portSuffixes: ["ポール", "ハーフェン", "ル", "ミュール", "ヴェン"],
    fortSuffixes: ["ブルク", "フォール", "シュタイン", "ガルド", "ベルク"],
    townSuffixes: ["ヴィル", "ドルフ", "ベル", "フェルト", "ハイム", "ブリュック"],
    governmentsLarge: ["帝国", "王国", "帝国"],
    governmentsMid: ["王国", "大公国", "連邦"],
    governmentsSmall: ["大公国", "公国", "自由市連盟"],
  },
  mediterranean: {
    starts: [
      "カステ", "ヴェリ", "マレ", "ソラ", "パレ", "ナポ", "セヴィ", "コル", "タラ",
      "フェラ", "ジェノ", "リヴォ", "アルカ", "サント", "モデ", "アマル", "トス", "ロマ",
    ],
    mids: ["ラ", "レ", "リ", "ロ", "ナ", "タ", "ザ", "ネ", "ヴェ", "セ"],
    ends: ["ッラ", "ノ", "スタ", "リア", "ナ", "ント", "ラ", "ツァ", "ゴ", "ルナ", "ニ"],
    realmSuffixes: ["ニア", "リア", "ッラ", "ティカ", "ナ", "スカ"],
    portSuffixes: ["ポルト", "マーレ", "ノ", "ッツァ", "ベイ"],
    fortSuffixes: ["カステル", "ロッカ", "トーレ", "フォルテ"],
    townSuffixes: ["ノ", "ラ", "ッラ", "ナ", "ータ"],
    governmentsLarge: ["王国", "海洋帝国", "共和国"],
    governmentsMid: ["共和国", "王国", "大公国"],
    governmentsSmall: ["都市共和国", "公国", "侯国"],
  },
  nordic: {
    starts: [
      "ノル", "スカー", "フョル", "ヴァイ", "カル", "ホル", "グス", "ウル", "トロン",
      "スト", "ベル", "リュ", "オース", "ヴィン", "ヘル", "ダー", "クヌ", "ソル",
    ],
    mids: ["ヴ", "ル", "ン", "ゲ", "デ", "ト", "ス", "ラ", "キ"],
    ends: ["ヴェン", "ホルム", "ビィ", "ガルド", "フィヨルド", "ン", "スン", "ヴィク", "ハイム"],
    realmSuffixes: ["ランド", "マルク", "リア", "ヴェン", "ガルド"],
    portSuffixes: ["ヴィク", "ハヴン", "スン", "フィヨルド"],
    fortSuffixes: ["ボリ", "フス", "ガルド", "フェステ"],
    townSuffixes: ["ビィ", "ホルム", "タル", "ネス"],
    governmentsLarge: ["王国", "北方帝国", "連合王国"],
    governmentsMid: ["王国", "大公国", "連合"],
    governmentsSmall: ["公国", "領邦", "自由都市"],
  },
  steppe: {
    starts: [
      "カル", "サマ", "アルタ", "タラ", "カザ", "オレン", "ボル", "ノヴ", "トゥラ",
      "ヤル", "バル", "コサ", "アスト", "クバン", "ウル", "ダリ", "セヴ", "ヴラ",
    ],
    mids: ["ガ", "ラ", "マ", "ル", "サ", "タ", "バ", "ダ", "カ"],
    ends: ["ガン", "ル", "スク", "グラード", "ハン", "カン", "ゴル", "スタ", "ク", "タウ"],
    realmSuffixes: ["スタン", "リア", "ハン国", "ガルド", "ル"],
    portSuffixes: ["ポル", "スク", "カ", "リマン"],
    fortSuffixes: ["グラード", "クレム", "カレ", "ザスタ"],
    townSuffixes: ["スク", "カ", "ヴォ", "ゴル"],
    governmentsLarge: ["帝国", "大汗国", "ツァーリ国"],
    governmentsMid: ["汗国", "王国", "公国"],
    governmentsSmall: ["公国", "自治領", "連盟"],
  },
  desert: {
    starts: [
      "アルザ", "カディ", "ミズ", "サハ", "マル", "タジ", "バス", "ファル", "ザヒ",
      "オマ", "シャム", "ダマ", "ハル", "ナジ", "カイ", "モロ", "ラバ", "トリ",
    ],
    mids: ["ラ", "リ", "ザ", "マ", "ハ", "ナ", "バ", "サ", "ダ"],
    ends: ["ール", "ド", "ン", "ラ", "バード", "ク", "ス", "ヤ", "ム", "ト"],
    realmSuffixes: ["スタン", "リア", "ード", "ール", "ン"],
    portSuffixes: ["バンダル", "ミナ", "ス", "ラ"],
    fortSuffixes: ["カラ", "カスバ", "ヒスン", "バード"],
    townSuffixes: ["アバド", "ール", "ヤ", "ク"],
    governmentsLarge: ["スルタン国", "帝国", "カリフ領"],
    governmentsMid: ["首長国", "スルタン国", "王国"],
    governmentsSmall: ["首長国", "オアシス連盟", "太守領"],
  },
  maritime: {
    starts: [
      "マハ", "スン", "カラ", "パレ", "マラ", "ジャヤ", "バタ", "セイ", "ランカ",
      "タマ", "ナガ", "サラ", "コチ", "ベン", "アユ", "ルソ", "ミンダ", "サバ",
    ],
    mids: ["ラ", "カ", "ナ", "タ", "マ", "ヤ", "サ", "ダ", "バ"],
    ends: ["ラン", "ダラ", "ンガ", "プラ", "ナ", "リ", "タ", "ヤ", "ン", "ラ"],
    realmSuffixes: ["プラ", "ラ", "ンガ", "ダラ", "マハ"],
    portSuffixes: ["バンダル", "パタン", "バン", "ラ", "ナ"],
    fortSuffixes: ["コタ", "プラ", "ガル", "ク"],
    townSuffixes: ["プラ", "ン", "タ", "リ"],
    governmentsLarge: ["海洋帝国", "王国", "大王国"],
    governmentsMid: ["王国", "スルタン国", "海洋連盟"],
    governmentsSmall: ["王侯領", "港市連盟", "公国"],
  },
};

/** 19世紀初頭の地図帳（ナポレオン時代のアトラス）風の落ち着いた国家カラーパレット */
const REALM_PALETTE: ReadonlyArray<[number, number, number]> = [
  [124, 158, 214], // 帝国ブルー
  [214, 134, 132], // ロイヤルクリムゾン
  [224, 194, 118], // ハプスブルクゴールド
  [136, 188, 146], // 大陸グリーン
  [178, 144, 202], // パープル
  [222, 158, 116], // テラコッタ
  [118, 190, 192], // 海洋ティール
  [208, 150, 178], // ローズ
  [164, 188, 118], // オリーブ
  [148, 166, 204], // スレートブルー
  [216, 176, 132], // サンドオーカー
  [132, 178, 164], // セージ
  [196, 140, 152], // ワインローズ
  [184, 174, 128], // カーキゴールド
  [142, 150, 196], // インディゴ
  [204, 162, 142], // コーラルベージュ
  [128, 182, 208], // セリアン
  [186, 194, 136], // ライムセージ
  [206, 146, 122], // バーントシェンナ
  [162, 146, 188], // ラベンダー
];

class MinHeap {
  private keys: Float32Array;
  private values: Int32Array;
  public size = 0;

  constructor(cap = 4096) {
    this.keys = new Float32Array(cap);
    this.values = new Int32Array(cap);
  }

  push(k: number, v: number): void {
    if (this.size >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float32Array(nextCap);
      const nv = new Int32Array(nextCap);
      nk.set(this.keys);
      nv.set(this.values);
      this.keys = nk;
      this.values = nv;
    }
    let i = this.size++;
    this.keys[i] = k;
    this.values[i] = v;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= this.keys[i]) break;
      const tk = this.keys[p];
      const tv = this.values[p];
      this.keys[p] = this.keys[i];
      this.values[p] = this.values[i];
      this.keys[i] = tk;
      this.values[i] = tv;
      i = p;
    }
  }

  pop(): number {
    const top = this.values[0];
    const last = --this.size;
    if (last > 0) {
      this.keys[0] = this.keys[last];
      this.values[0] = this.values[last];
      let i = 0;
      while (true) {
        const l = i * 2 + 1;
        const r = l + 1;
        let s = i;
        if (l < last && this.keys[l] < this.keys[s]) s = l;
        if (r < last && this.keys[r] < this.keys[s]) s = r;
        if (s === i) break;
        const tk = this.keys[i];
        const tv = this.values[i];
        this.keys[i] = this.keys[s];
        this.values[i] = this.values[s];
        this.keys[s] = tk;
        this.values[s] = tv;
        i = s;
      }
    }
    return top;
  }
}

/** 文化圏に応じた決定論的カタカナ地名を生成（重複回避付き） */
export function generateCulturePlaceName(
  culture: CultureId,
  kind: "realm" | SettlementKind | "village",
  rng: SeededRng,
  used?: Set<string>
): string {
  const ph = CULTURE_PHONOLOGY[culture];
  for (let attempt = 0; attempt < 24; attempt++) {
    const s = ph.starts[rng.int(0, ph.starts.length - 1)];
    const useMid = rng.next() < (kind === "village" ? 0.25 : 0.45);
    const m = useMid ? ph.mids[rng.int(0, ph.mids.length - 1)] : "";
    let e: string;
    if (kind === "realm") {
      e = ph.realmSuffixes[rng.int(0, ph.realmSuffixes.length - 1)];
    } else if (kind === "port" && rng.next() < 0.55) {
      e = ph.portSuffixes[rng.int(0, ph.portSuffixes.length - 1)];
    } else if (kind === "fortress" && rng.next() < 0.65) {
      e = ph.fortSuffixes[rng.int(0, ph.fortSuffixes.length - 1)];
    } else if ((kind === "town" || kind === "village") && rng.next() < 0.45) {
      e = ph.townSuffixes[rng.int(0, ph.townSuffixes.length - 1)];
    } else {
      e = ph.ends[rng.int(0, ph.ends.length - 1)];
    }
    // 同じ文字の連続（「ルル」等）を避けて自然な響きに整える
    let raw = s + m + e;
    raw = raw.replace(/(.)\1\1+/g, "$1$1").replace(/ーー+/g, "ー");
    if (raw.length > 8) {
      raw = (s + e).slice(0, 7);
    }
    if (!used || !used.has(raw)) {
      used?.add(raw);
      return raw;
    }
  }
  const fallback = ph.starts[rng.int(0, ph.starts.length - 1)] + ph.ends[rng.int(0, ph.ends.length - 1)];
  used?.add(fallback);
  return fallback;
}

function classifyCultureForPoint(
  latRad: number,
  tempC: number,
  tempRangeC: number,
  precipMm: number,
  biomeId: number,
  isCoastal: boolean
): CultureId {
  const absLatDeg = Math.abs((latRad * 180) / Math.PI);
  if (tempC < 6.5 || absLatDeg > 52) return "nordic";
  if (biomeId === BIOME_HOT_DESERT || (precipMm < 300 && tempC > 14)) return "desert";
  if (biomeId === BIOME_STEPPE || biomeId === BIOME_COLD_DESERT || (precipMm < 540 && tempRangeC > 22)) {
    return "steppe";
  }
  if (tempC > 21.5 || absLatDeg < 22) return "maritime";
  if (biomeId === BIOME_MEDITERRANEAN || (isCoastal && tempC > 13.5 && absLatDeg < 42)) {
    return "mediterranean";
  }
  return "imperial";
}

/**
 * 球面メッシュ上の自然地形・気候・水系・バイオームから
 * ナポレオン戦争時代（19世紀初頭）の国家・自然国境・都市階層・帝国街道・帆船航路を生成する。
 */
export function generateHumanGeography(
  mesh: SphericalMesh,
  seed: string,
  elevation: Float32Array,
  temperatureC: Float32Array,
  tempRangeC: Float32Array,
  precipitationMm: Float32Array,
  riverFluxM3s: Float32Array,
  waterBodyType: Uint8Array,
  biomeId: Uint8Array,
  onProgress?: ProgressCallback
): HumanGeographyResult {
  const rng = new SeededRng(`${seed}:human-napoleonic`);
  const n = mesh.vertexCount;
  const { positions, latitudes, longitudes, neighborOffsets, neighbors } = mesh;
  const edgeKm = mesh.meanEdgeLengthRad * EARTH_RADIUS_KM;

  onProgress?.("居住適性と自然国境・国家を形成中", 0.96);

  // 1. 沿岸判定・良港スコア・居住適性スコアを算出
  const isCoastal = new Uint8Array(n);
  const oceanNbCount = new Uint8Array(n);
  const habitability = new Float32Array(n);
  const portScore = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const h = elevation[i];
    if (h < 0 || waterBodyType[i] !== WATER_BODY_NONE) continue;

    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let seaNbs = 0;
    let maxSlope = 0;
    for (let e = start; e < end; e++) {
      const nb = neighbors[e];
      if (elevation[nb] < 0) {
        seaNbs++;
      } else {
        const sl = Math.abs(elevation[nb] - h);
        if (sl > maxSlope) maxSlope = sl;
      }
    }
    if (seaNbs > 0) {
      isCoastal[i] = 1;
      oceanNbCount[i] = seaNbs;
    }

    const b = biomeId[i];
    if (b === BIOME_ICE_SHEET || b === BIOME_ALPINE || h > 3200) continue;

    const t = temperatureC[i];
    const tWarm = t + tempRangeC[i] * 0.5;
    if (tWarm < 6.5) continue;

    // 気温適性 (10〜21°C が最高、極寒・酷暑で低下)
    const tempFit = Math.exp(-Math.pow((t - 15.0) / 11.5, 2));
    // 降水適性 + 大河オアシス補正
    const riverBonus = riverFluxM3s[i] > 500 ? Math.min(480, Math.log10(riverFluxM3s[i] / 350) * 260) : 0;
    const effP = precipitationMm[i] + riverBonus;
    const precipFit =
      effP < 120
        ? (effP / 120) * 0.12
        : Math.exp(-Math.pow((Math.log10(Math.max(120, effP)) - 2.98) / 0.52, 2));
    // 標高・平坦さ適性（低地・平野が農耕・都市に最適）
    const elevFit = Math.exp(-Math.pow(Math.max(0, h) / 920, 1.45));
    const flatFit = Math.max(0.25, 1 - maxSlope / 1600);
    // 河川・沿岸ボーナス
    const waterAccess =
      1.0 +
      (isCoastal[i] ? 0.34 : 0) +
      (riverFluxM3s[i] > 450 ? Math.min(0.62, Math.log10(riverFluxM3s[i] / 300) * 0.32) : 0);

    const score = tempFit * precipFit * elevFit * flatFit * waterAccess;
    habitability[i] = score;

    if (isCoastal[i] && h < 260 && b !== BIOME_TUNDRA) {
      // 湾や入り江（隣接海洋 1〜3）＋河口は天然の良港になりやすい
      const shelter = seaNbs >= 1 && seaNbs <= 3 ? 1.25 : 0.8;
      const estuary = riverFluxM3s[i] > 400 ? 1.55 : 1.0;
      portScore[i] = score * shelter * estuary;
    }
  }

  // 2. 国家首都シード選定（14〜20 国家: 高居住適性ハブから一定距離以上離して配置）
  const landCandidates: number[] = [];
  for (let i = 0; i < n; i++) {
    if (habitability[i] > 0.22) {
      landCandidates.push(i);
    }
  }
  landCandidates.sort((a, b) => habitability[b] - habitability[a]);

  const targetRealms = 18;
  const minCapitalRad = 1850 / EARTH_RADIUS_KM;
  const capitalVerts: number[] = [];

  for (let pass = 0; pass < 2 && capitalVerts.length < targetRealms; pass++) {
    const reqDist = pass === 0 ? minCapitalRad : minCapitalRad * 0.68;
    const minScore = pass === 0 ? 0.34 : 0.16;
    for (let k = 0; k < landCandidates.length && capitalVerts.length < targetRealms; k++) {
      const idx = landCandidates[k];
      if (habitability[idx] < minScore) break;
      const x = positions[idx * 3];
      const y = positions[idx * 3 + 1];
      const z = positions[idx * 3 + 2];
      let ok = true;
      for (let c = 0; c < capitalVerts.length; c++) {
        const ci = capitalVerts[c];
        const dot =
          x * positions[ci * 3] +
          y * positions[ci * 3 + 1] +
          z * positions[ci * 3 + 2];
        if (Math.acos(Math.max(-1, Math.min(1, dot))) < reqDist) {
          ok = false;
          break;
        }
      }
      if (ok) {
        capitalVerts.push(idx);
      }
    }
  }

  const realmCount = capitalVerts.length;
  const realmIds = new Uint8Array(n);
  realmIds.fill(REALM_NONE);

  if (realmCount === 0) {
    return { realmIds, realms: [], settlements: [], routes: [] };
  }

  // 3. 自然国境ダイクストラ展開（山脈・大河・砂漠・海峡に高い移動コストを課して領土を形成）
  const bestCost = new Float32Array(n);
  bestCost.fill(Infinity);
  const seaHops = new Uint8Array(n);
  const heap = new MinHeap(n);

  const realmPower = new Float32Array(realmCount);
  for (let r = 0; r < realmCount; r++) {
    // 帝国級の大国と中堅王国・公国が自然に入り混じる行政到達力比
    realmPower[r] = r < 5 ? rng.range(0.76, 0.94) : rng.range(0.98, 1.38);
    const v = capitalVerts[r];
    realmIds[v] = r;
    bestCost[v] = 0;
    seaHops[v] = 0;
    heap.push(0, v);
  }

  // 行政到達上限（極氷床や広大な不毛砂漠の奥地まで無理に塗りつぶさない）
  const maxAdminCost = (3400 / edgeKm) * 1.35;

  while (heap.size > 0) {
    const u = heap.pop();
    const r = realmIds[u];
    const baseC = bestCost[u];
    if (baseC > maxAdminCost) continue;
    const powerScale = realmPower[r];
    const uSea = seaHops[u];
    const hu = elevation[u];

    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      const hv = elevation[v];
      let stepCost = 1.0;
      let nextSea = 0;

      if (hv < 0) {
        // 狭い海峡・内海のみ最大 3 ステップまで渡海可能（外洋は渡らない）
        if (uSea >= 3) continue;
        nextSea = uSea + 1;
        stepCost = 4.6;
      } else {
        const b = biomeId[v];
        if (b === BIOME_ICE_SHEET || hv > 4200) continue;
        // 山脈・急斜面は自然国境になりやすい
        const climb = Math.abs(hv - Math.max(0, hu));
        stepCost = 1.0 + (climb / 280) * 1.65;
        if (hv > 1200) stepCost += ((hv - 1200) / 700) * 2.4;
        // 大河の渡河は国境線になりやすい（ライン川・ドナウ川効果）
        if (riverFluxM3s[v] > 2600) stepCost += 2.3;
        else if (riverFluxM3s[v] > 1200) stepCost += 0.9;
        // 砂漠・ツンドラは支配コスト高
        if (b === BIOME_HOT_DESERT || b === BIOME_COLD_DESERT) stepCost += 3.6;
        else if (b === BIOME_TUNDRA || b === BIOME_ALPINE) stepCost += 4.8;
        else if (habitability[v] < 0.08) stepCost += 2.4;
      }

      const nextCost = baseC + stepCost * powerScale;
      if (nextCost < bestCost[v] && nextCost <= maxAdminCost) {
        bestCost[v] = nextCost;
        realmIds[v] = r;
        seaHops[v] = nextSea;
        heap.push(nextCost, v);
      }
    }
  }

  // 海洋頂点は領土塗りを外す（陸地と湖沼のみ国家帰属）
  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) {
      realmIds[i] = REALM_NONE;
    }
  }

  // 孤立 1 頂点飛び地を 1 パス滑らか化
  const smoothRealm = new Uint8Array(realmIds);
  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) continue;
    const self = realmIds[i];
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let same = 0;
    let bestNb = self;
    let bestCnt = 0;
    for (let e = start; e < end; e++) {
      const nr = realmIds[neighbors[e]];
      if (nr === self) {
        same++;
      } else if (nr !== REALM_NONE) {
        let cnt = 0;
        for (let k = start; k < end; k++) {
          if (realmIds[neighbors[k]] === nr) cnt++;
        }
        if (cnt > bestCnt) {
          bestCnt = cnt;
          bestNb = nr;
        }
      }
    }
    if (same <= 1 && bestCnt >= 4) {
      smoothRealm[i] = bestNb;
    }
  }
  realmIds.set(smoothRealm);

  // 国家ごとの面積・重心・総居住適性を集計
  const realmLandCnt = new Uint32Array(realmCount);
  const realmHabSum = new Float64Array(realmCount);
  const realmCenterSum = new Float64Array(realmCount * 3);
  for (let i = 0; i < n; i++) {
    const r = realmIds[i];
    if (r === REALM_NONE) continue;
    realmLandCnt[r]++;
    realmHabSum[r] += habitability[i];
    realmCenterSum[r * 3] += positions[i * 3];
    realmCenterSum[r * 3 + 1] += positions[i * 3 + 1];
    realmCenterSum[r * 3 + 2] += positions[i * 3 + 2];
  }

  const usedNames = new Set<string>();
  const realms: RealmInfo[] = [];
  const settlements: SettlementInfo[] = [];
  const settlementVerts: number[] = [];

  for (let r = 0; r < realmCount; r++) {
    const capV = capitalVerts[r];
    const culture = classifyCultureForPoint(
      latitudes[capV],
      temperatureC[capV],
      tempRangeC[capV],
      precipitationMm[capV],
      biomeId[capV],
      isCoastal[capV] === 1
    );
    const ph = CULTURE_PHONOLOGY[culture];
    const landCnt = realmLandCnt[r];
    const govPool =
      landCnt > 2600
        ? ph.governmentsLarge
        : landCnt > 1100
          ? ph.governmentsMid
          : ph.governmentsSmall;
    const government = govPool[rng.int(0, govPool.length - 1)];
    const shortName = generateCulturePlaceName(culture, "realm", rng, usedNames);
    const fullName = shortName.endsWith("国") ? shortName : `${shortName}${government}`;

    const cx = realmCenterSum[r * 3] || positions[capV * 3];
    const cy = realmCenterSum[r * 3 + 1] || positions[capV * 3 + 1];
    const cz = realmCenterSum[r * 3 + 2] || positions[capV * 3 + 2];
    const cLen = Math.hypot(cx, cy, cz) || 1;
    const nx = cx / cLen;
    const ny = cy / cLen;
    const nz = cz / cLen;

    // 1800年代初頭規模の推定人口（大国で数百万〜三千万人規模）
    const popEst = Math.round(Math.max(120000, realmHabSum[r] * 14500));
    const capPop = Math.round(Math.max(45000, Math.min(950000, popEst * 0.048 + rng.range(15000, 95000))));
    const capName = generateCulturePlaceName(culture, "capital", rng, usedNames);
    const capId = settlements.length;

    settlements.push({
      id: capId,
      name: capName,
      kind: "capital",
      realmId: r,
      culture,
      lon: longitudes[capV],
      lat: latitudes[capV],
      elevationMeters: Math.round(elevation[capV]),
      population: capPop,
      isCoastal: isCoastal[capV] === 1,
    });
    settlementVerts.push(capV);

    realms.push({
      id: r,
      name: fullName,
      shortName,
      government,
      culture,
      cultureLabel: CULTURE_LABELS[culture],
      color: REALM_PALETTE[r % REALM_PALETTE.length],
      capitalCityId: capId,
      center: [nx, ny, nz],
      centerLon: Math.atan2(nz, nx),
      centerLat: Math.asin(Math.max(-1, Math.min(1, ny))),
      landVertices: landCnt,
      populationEst: popEst,
    });
  }

  // 4. 都市階層の配置（大港湾・国境要塞・主要都市・地方の宿場町）
  onProgress?.("港湾・要塞都市・宿場町と街道網を構築中", 0.975);

  const isTooClose = (idx: number, minRad: number): boolean => {
    const x = positions[idx * 3];
    const y = positions[idx * 3 + 1];
    const z = positions[idx * 3 + 2];
    for (let s = 0; s < settlementVerts.length; s++) {
      const sv = settlementVerts[s];
      const dot =
        x * positions[sv * 3] +
        y * positions[sv * 3 + 1] +
        z * positions[sv * 3 + 2];
      if (Math.acos(Math.max(-1, Math.min(1, dot))) < minRad) return true;
    }
    return false;
  };

  const addSettlement = (idx: number, kind: SettlementKind, popMin: number, popMax: number) => {
    const rid = realmIds[idx];
    const culture: CultureId =
      rid !== REALM_NONE
        ? realms[rid].culture
        : classifyCultureForPoint(
            latitudes[idx],
            temperatureC[idx],
            tempRangeC[idx],
            precipitationMm[idx],
            biomeId[idx],
            isCoastal[idx] === 1
          );
    const name = generateCulturePlaceName(culture, kind, rng, usedNames);
    settlements.push({
      id: settlements.length,
      name,
      kind,
      realmId: rid,
      culture,
      lon: longitudes[idx],
      lat: latitudes[idx],
      elevationMeters: Math.round(elevation[idx]),
      population: Math.round(rng.range(popMin, popMax) * (0.65 + habitability[idx] * 0.7)),
      isCoastal: isCoastal[idx] === 1,
    });
    settlementVerts.push(idx);
  };

  // 4-1. 主要港湾都市 (35〜55)
  const portCands: number[] = [];
  for (let i = 0; i < n; i++) {
    if (portScore[i] > 0.28 && realmIds[i] !== REALM_NONE) portCands.push(i);
  }
  portCands.sort((a, b) => portScore[b] - portScore[a]);
  const portMinRad = 520 / EARTH_RADIUS_KM;
  let portAdded = 0;
  for (let k = 0; k < portCands.length && portAdded < 48; k++) {
    const idx = portCands[k];
    if (!isTooClose(idx, portMinRad)) {
      addSettlement(idx, "port", 24000, 140000);
      portAdded++;
    }
  }

  // 4-2. 国境・峠・渡河点の要塞都市 (22〜36)
  const fortCands: number[] = [];
  for (let i = 0; i < n; i++) {
    const rid = realmIds[i];
    if (rid === REALM_NONE || habitability[i] < 0.16) continue;
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let nearForeign = false;
    for (let e = start; e < end; e++) {
      const nr = realmIds[neighbors[e]];
      if (nr !== REALM_NONE && nr !== rid) {
        nearForeign = true;
        break;
      }
    }
    if (nearForeign) {
      fortCands.push(i);
    }
  }
  fortCands.sort(
    (a, b) =>
      (habitability[b] + (riverFluxM3s[b] > 800 ? 0.35 : 0)) -
      (habitability[a] + (riverFluxM3s[a] > 800 ? 0.35 : 0))
  );
  const fortMinRad = 480 / EARTH_RADIUS_KM;
  let fortAdded = 0;
  for (let k = 0; k < fortCands.length && fortAdded < 32; k++) {
    const idx = fortCands[k];
    if (!isTooClose(idx, fortMinRad)) {
      addSettlement(idx, "fortress", 14000, 68000);
      fortAdded++;
    }
  }

  // 4-3. 主要内陸都市 (40〜55)
  const cityMinRad = 460 / EARTH_RADIUS_KM;
  let cityAdded = 0;
  for (let k = 0; k < landCandidates.length && cityAdded < 48; k++) {
    const idx = landCandidates[k];
    if (realmIds[idx] === REALM_NONE || habitability[idx] < 0.32) continue;
    if (!isTooClose(idx, cityMinRad)) {
      addSettlement(idx, "city", 22000, 125000);
      cityAdded++;
    }
  }

  // 4-4. 地方都市・宿場町 (120〜170)
  const townMinRad = 240 / EARTH_RADIUS_KM;
  let townAdded = 0;
  for (let k = 0; k < landCandidates.length && townAdded < 155; k++) {
    const idx = landCandidates[k];
    if (realmIds[idx] === REALM_NONE || habitability[idx] < 0.2) continue;
    if (!isTooClose(idx, townMinRad)) {
      addSettlement(idx, "town", 3500, 22000);
      townAdded++;
    }
  }

  // 5. 帝国街道・地方街道・主要帆船航路の地形追従ルーティング
  const routes = buildNapoleonicRoutes(
    mesh,
    elevation,
    riverFluxM3s,
    waterBodyType,
    settlements,
    settlementVerts,
    edgeKm
  );

  return {
    realmIds,
    realms,
    settlements,
    routes,
  };
}

function buildNapoleonicRoutes(
  mesh: SphericalMesh,
  elevation: Float32Array,
  riverFluxM3s: Float32Array,
  waterBodyType: Uint8Array,
  settlements: SettlementInfo[],
  settlementVerts: number[],
  edgeKm: number
): TradeRoute[] {
  const n = mesh.vertexCount;
  const { positions, latitudes, longitudes, neighborOffsets, neighbors } = mesh;
  const routes: TradeRoute[] = [];
  const connectedPairs = new Set<string>();

  const pairKey = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);

  const distKmBetween = (a: number, b: number): number => {
    const va = settlementVerts[a];
    const vb = settlementVerts[b];
    const dot =
      positions[va * 3] * positions[vb * 3] +
      positions[va * 3 + 1] * positions[vb * 3 + 1] +
      positions[va * 3 + 2] * positions[vb * 3 + 2];
    return Math.acos(Math.max(-1, Math.min(1, dot))) * EARTH_RADIUS_KM;
  };

  // A* 地形追従ルーティング（陸上街道 / 海上帆船航路の両対応）
  const gScore = new Float32Array(n);
  const parent = new Int32Array(n);
  const visitedStamp = new Uint32Array(n);
  let stamp = 0;

  const routeAStar = (
    fromId: number,
    toId: number,
    mode: "land" | "sea",
    maxExpand: number
  ): Float32Array | null => {
    const startV = settlementVerts[fromId];
    const goalV = settlementVerts[toId];
    if (startV === goalV) return null;

    stamp++;
    const gx = positions[goalV * 3];
    const gy = positions[goalV * 3 + 1];
    const gz = positions[goalV * 3 + 2];

    const heap = new MinHeap(512);
    visitedStamp[startV] = stamp;
    gScore[startV] = 0;
    parent[startV] = -1;
    heap.push(0, startV);

    let expanded = 0;
    let found = false;

    while (heap.size > 0 && expanded < maxExpand) {
      const u = heap.pop();
      if (u === goalV) {
        found = true;
        break;
      }
      expanded++;
      const gu = gScore[u];
      const hu = elevation[u];
      const start = neighborOffsets[u];
      const end = neighborOffsets[u + 1];

      for (let e = start; e < end; e++) {
        const v = neighbors[e];
        const hv = elevation[v];

        let cost = 1.0;
        if (mode === "land") {
          if (hv < 0 && v !== goalV) continue;
          if (waterBodyType[v] !== WATER_BODY_NONE && v !== goalV) continue;
          const slope = Math.abs(hv - hu);
          cost = 1.0 + (slope / 260) * 1.45;
          if (hv > 1200) cost += ((hv - 1200) / 800) * 2.2;
          // 河川沿いの平坦な谷は街道が通りやすい
          if (riverFluxM3s[v] > 500 && hv < 600) cost *= 0.85;
        } else {
          // 海上航路: 終点・始点以外は海洋頂点のみ通行（沿岸の浅瀬〜中海を好む）
          if (hv >= 0 && v !== goalV) continue;
          cost = hv > -1800 ? 1.0 : 1.28;
        }

        const nextG = gu + cost;
        if (visitedStamp[v] !== stamp || nextG < gScore[v]) {
          visitedStamp[v] = stamp;
          gScore[v] = nextG;
          parent[v] = u;
          const dot =
            positions[v * 3] * gx +
            positions[v * 3 + 1] * gy +
            positions[v * 3 + 2] * gz;
          const remSteps = (Math.acos(Math.max(-1, Math.min(1, dot))) * EARTH_RADIUS_KM) / edgeKm;
          heap.push(nextG + remSteps * 1.05, v);
        }
      }
    }

    if (!found) return null;

    const pathVerts: number[] = [];
    let cur = goalV;
    while (cur >= 0) {
      pathVerts.push(cur);
      cur = parent[cur];
    }
    pathVerts.reverse();
    if (pathVerts.length < 2) return null;

    const pts = new Float32Array(pathVerts.length * 2);
    for (let i = 0; i < pathVerts.length; i++) {
      const vi = pathVerts[i];
      pts[i * 2] = longitudes[vi];
      pts[i * 2 + 1] = latitudes[vi];
    }
    return pts;
  };

  const tryAddRoute = (
    fromId: number,
    toId: number,
    kind: RouteKind,
    mode: "land" | "sea",
    maxExpand: number
  ) => {
    const key = pairKey(fromId, toId);
    if (connectedPairs.has(key)) return;
    const pts = routeAStar(fromId, toId, mode, maxExpand);
    if (!pts) return;
    connectedPairs.add(key);
    routes.push({
      id: routes.length,
      kind,
      fromCityId: fromId,
      toCityId: toId,
      points: pts,
    });
  };

  // 1. 主要ハブ（首都・主要都市・港湾・要塞）間の帝国街道
  const majorIds: number[] = [];
  const portIds: number[] = [];
  const townIds: number[] = [];
  for (let i = 0; i < settlements.length; i++) {
    const s = settlements[i];
    if (s.kind === "town") townIds.push(i);
    else majorIds.push(i);
    if (s.kind === "port" || (s.kind === "capital" && s.isCoastal)) {
      portIds.push(i);
    }
  }

  // 各主要拠点から最寄りの主要拠点 2〜3 箇所へ帝国街道を接続（同一大陸内 2,400 km 以内）
  for (let i = 0; i < majorIds.length; i++) {
    const a = majorIds[i];
    const cands: Array<{ id: number; d: number }> = [];
    for (let j = 0; j < majorIds.length; j++) {
      if (i === j) continue;
      const b = majorIds[j];
      const d = distKmBetween(a, b);
      if (d <= 2400) {
        cands.push({ id: b, d });
      }
    }
    cands.sort((x, y) => x.d - y.d);
    const maxLinks = settlements[a].kind === "capital" ? 4 : 2;
    let linked = 0;
    for (let c = 0; c < cands.length && linked < maxLinks; c++) {
      const target = cands[c].id;
      if (connectedPairs.has(pairKey(a, target))) {
        linked++;
        continue;
      }
      tryAddRoute(a, target, "imperial_road", "land", 3200);
      if (connectedPairs.has(pairKey(a, target))) linked++;
    }
  }

  // 2. 地方宿場町から最寄りの主要拠点 or 隣町 1〜2 箇所へ地方街道を接続
  for (let i = 0; i < townIds.length; i++) {
    const a = townIds[i];
    const cands: Array<{ id: number; d: number }> = [];
    for (let j = 0; j < settlements.length; j++) {
      if (a === j) continue;
      const d = distKmBetween(a, j);
      if (d <= 900) {
        // 主要拠点への接続をやや優先
        const bonus = settlements[j].kind === "town" ? 1.15 : 0.85;
        cands.push({ id: j, d: d * bonus });
      }
    }
    cands.sort((x, y) => x.d - y.d);
    let linked = 0;
    for (let c = 0; c < cands.length && linked < 2; c++) {
      const target = cands[c].id;
      if (connectedPairs.has(pairKey(a, target))) {
        linked++;
        continue;
      }
      tryAddRoute(a, target, "post_road", "land", 1400);
      if (connectedPairs.has(pairKey(a, target))) linked++;
    }
  }

  // 3. 主要港湾都市間の帆船航路（沿岸航路・海峡横断・外洋交易路）
  for (let i = 0; i < portIds.length; i++) {
    const a = portIds[i];
    const cands: Array<{ id: number; d: number }> = [];
    for (let j = 0; j < portIds.length; j++) {
      if (i === j) continue;
      const b = portIds[j];
      const d = distKmBetween(a, b);
      if (d >= 350 && d <= 4800) {
        cands.push({ id: b, d });
      }
    }
    cands.sort((x, y) => x.d - y.d);
    let linked = 0;
    for (let c = 0; c < cands.length && linked < 2; c++) {
      const target = cands[c].id;
      if (connectedPairs.has(pairKey(a, target))) {
        linked++;
        continue;
      }
      tryAddRoute(a, target, "sea_lane", "sea", 4800);
      if (connectedPairs.has(pairKey(a, target))) linked++;
    }
  }

  return routes;
}

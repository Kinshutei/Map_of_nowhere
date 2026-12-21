import {
  WATER_BODY_FRESHWATER_LAKE,
  WATER_BODY_NONE,
  WATER_BODY_SALT_LAKE,
  type SphericalMesh,
} from "./types";
import type { ProgressCallback } from "./tectonics";

const EARTH_RADIUS_KM = 6371;
const EARTH_SURFACE_AREA_KM2 = 4 * Math.PI * EARTH_RADIUS_KM * EARTH_RADIUS_KM;
const MM_KM2_PER_YEAR_TO_M3S = 1000 / 31557600; // ≈ 3.1688e-5

export interface HydrologyResult {
  riverFluxM3s: Float32Array;
  waterBodyType: Uint8Array;
  /** 5要素1組 [lon0, lat0, lon1, lat1, fluxM3s] */
  riverSegments: Float32Array;
  lakeLandRatio: number;
  majorRiverSegments: number;
  maxRiverFluxM3s: number;
}

class FloatMinHeap {
  private keys: Float32Array;
  private values: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float32Array(capacity);
    this.values = new Int32Array(capacity);
  }

  push(key: number, value: number): void {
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
    this.keys[i] = key;
    this.values[i] = value;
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
        let smallest = i;
        if (l < last && this.keys[l] < this.keys[smallest]) smallest = l;
        if (r < last && this.keys[r] < this.keys[smallest]) smallest = r;
        if (smallest === i) break;
        const tk = this.keys[i];
        const tv = this.values[i];
        this.keys[i] = this.keys[smallest];
        this.values[i] = this.values[smallest];
        this.keys[smallest] = tk;
        this.values[smallest] = tv;
        i = smallest;
      }
    }
    return top;
  }
}

/**
 * 球面メッシュ上で Priority-Flood 窪地処理・有効流出集積・Stream Power Law 水力侵食を行い、
 * 標高（侵食後・in-place 更新）、河川流量、湖沼、河川セグメントを生成する。
 */
export function simulateHydrologyAndErosion(
  mesh: SphericalMesh,
  elevation: Float32Array,
  temperatureC: Float32Array,
  precipitationMm: Float32Array,
  erosionIntensity: number,
  onProgress?: ProgressCallback
): HydrologyResult {
  const n = mesh.vertexCount;
  const edgeMeters = mesh.meanEdgeLengthRad * EARTH_RADIUS_KM * 1000;
  const cellAreaKm2 = EARTH_SURFACE_AREA_KM2 / n;

  // 各セルの有効流出量 (m³/s) と蒸発強度を降水量・気温から算出
  const cellRunoff = new Float32Array(n);
  const channelEvapLoss = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) continue;
    const p = precipitationMm[i];
    const t = temperatureC[i];
    const pet = 180 + 48 * Math.max(0, t + 3);
    const invAridity = p / Math.max(80, pet);
    // Budyko 型流出率（湿潤ほど高く、乾燥砂漠はほぼゼロ）
    const runoffRatio = Math.max(
      0.015,
      1 - 1 / (1 + Math.pow(invAridity, 1.75))
    );
    cellRunoff[i] = p * runoffRatio * cellAreaKm2 * MM_KM2_PER_YEAR_TO_M3S;

    // 高温乾燥域を流れる外来河川の蒸発損失率 (1ステップあたり最大 8%)
    const dryness = Math.max(0, 1 - invAridity);
    channelEvapLoss[i] = Math.min(0.085, dryness * Math.max(0, (t + 5) / 35) * 0.09);
  }

  // 水力侵食パス（Stream Power Law + 緩斜面堆積 + 軽微な斜面緩和）
  const erosionPasses = erosionIntensity > 0.02 ? 3 : 0;
  for (let pass = 0; pass < erosionPasses; pass++) {
    onProgress?.(`水力侵食と谷の形成を計算中 (${pass + 1}/${erosionPasses})`, 0.9 + pass * 0.02);
    const { flowTarget, waterSurface, orderDesc } = computePriorityFloodDrainage(
      mesh,
      elevation
    );
    const { flux } = accumulateFlow(
      elevation,
      flowTarget,
      orderDesc,
      cellRunoff,
      channelEvapLoss
    );
    applyStreamPowerErosion(
      mesh,
      elevation,
      flowTarget,
      waterSurface,
      flux,
      edgeMeters,
      erosionIntensity / erosionPasses
    );
  }

  // 最終パス: 侵食後の地形に対して完全に整合した流路・流量・湖沼を確定
  onProgress?.("最終河川網と湖沼を抽出中", 0.97);
  const { flowTarget, pitDepth, orderDesc } = computePriorityFloodDrainage(
    mesh,
    elevation
  );
  const { flux: riverFluxM3s, basinCells } = accumulateFlow(
    elevation,
    flowTarget,
    orderDesc,
    cellRunoff,
    channelEvapLoss
  );

  // 湖沼判定（窪地深さと集水流量から淡水湖・塩湖を分類）
  const waterBodyType = new Uint8Array(n);
  let landCount = 0;
  let lakeCount = 0;
  let maxRiverFluxM3s = 0;

  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) continue;
    landCount++;
    const flux = riverFluxM3s[i];
    if (flux > maxRiverFluxM3s) maxRiverFluxM3s = flux;

    // 窪地深さ >= 18m かつ十分な流入水がある場合のみ湖沼化（砂漠の空盆地は干上がったまま）
    if (pitDepth[i] >= 18 && flux >= 180) {
      const p = precipitationMm[i];
      const t = temperatureC[i];
      const pet = 180 + 48 * Math.max(0, t + 3);
      if (p >= pet * 0.42 || flux >= 1600) {
        waterBodyType[i] = WATER_BODY_FRESHWATER_LAKE;
      } else {
        waterBodyType[i] = WATER_BODY_SALT_LAKE;
      }
      lakeCount++;
    } else {
      waterBodyType[i] = WATER_BODY_NONE;
    }
  }

  // 河川セグメント抽出（主要河川・主要支流のみを抽出。短い沿岸単発流出による平行縞を除外）
  const fluxThreshold = Math.max(580, cellAreaKm2 * 0.14);
  const minBasinCells = cellAreaKm2 < 5000 ? 5 : 3;
  const segBuf: number[] = [];
  const { longitudes, latitudes } = mesh;

  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) continue;
    const flux = riverFluxM3s[i];
    if (flux < fluxThreshold) continue;
    // 上流流域が極端に小さい沿岸単発斜面は除外し、連続した水系のみ残す
    if (basinCells[i] < minBasinCells && flux < fluxThreshold * 2.6) continue;
    const target = flowTarget[i];
    if (target < 0) continue;
    // 湖内部から湖内部への内部エッジは湖面で塗られるため省略し、流入・流出河川だけ描く
    if (
      waterBodyType[i] !== WATER_BODY_NONE &&
      waterBodyType[target] !== WATER_BODY_NONE
    ) {
      continue;
    }

    segBuf.push(
      longitudes[i],
      latitudes[i],
      longitudes[target],
      latitudes[target],
      flux
    );
  }

  const riverSegments = new Float32Array(segBuf);

  return {
    riverFluxM3s,
    waterBodyType,
    riverSegments,
    lakeLandRatio: landCount > 0 ? lakeCount / landCount : 0,
    majorRiverSegments: riverSegments.length / 5,
    maxRiverFluxM3s: Math.round(maxRiverFluxM3s),
  };
}

/**
 * Priority-Flood によりすべての陸地頂点から海へ至る無閉路な排水網を構築する。
 * 非窪地の通常斜面は最急降下先へ再割り当てし、自然な谷筋を通るようにする。
 */
function computePriorityFloodDrainage(
  mesh: SphericalMesh,
  elevation: Float32Array
): {
  flowTarget: Int32Array;
  waterSurface: Float32Array;
  pitDepth: Float32Array;
  orderDesc: Int32Array;
} {
  const n = mesh.vertexCount;
  const { neighborOffsets, neighbors } = mesh;

  const visited = new Uint8Array(n);
  const flowTarget = new Int32Array(n);
  flowTarget.fill(-1);
  const waterSurface = new Float32Array(n);
  const pitDepth = new Float32Array(n);
  const visitOrder = new Int32Array(n);
  let visitCount = 0;

  const heap = new FloatMinHeap(n);

  // 海洋頂点をすべて初期境界としてヒープへ登録
  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) {
      visited[i] = 1;
      waterSurface[i] = elevation[i];
      heap.push(elevation[i], i);
    }
  }

  while (heap.size > 0) {
    const u = heap.pop();
    visitOrder[visitCount++] = u;
    const uSurf = waterSurface[u];
    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];

    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (visited[v]) continue;
      visited[v] = 1;
      flowTarget[v] = u;

      const hv = elevation[v];
      if (hv < uSurf + 0.02) {
        // 窪地内: 水位をわずかに上げて単調減少の排水経路を保証
        const fillLevel = Math.max(0.02, uSurf + 0.02);
        waterSurface[v] = fillLevel;
        pitDepth[v] = Math.max(0, fillLevel - hv);
      } else {
        waterSurface[v] = hv;
        pitDepth[v] = 0;
      }
      heap.push(waterSurface[v], v);
    }
  }

  // 非窪地の斜面では、waterSurface が自分より低い隣接頂点のうち最急降下先を選ぶ
  // (waterSurface の厳密降順性を保つため閉路は絶対に発生しない)
  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0 || pitDepth[i] > 0) continue;
    const selfSurf = waterSurface[i];
    let bestNb = flowTarget[i];
    let bestSurf = bestNb >= 0 ? waterSurface[bestNb] : selfSurf;
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    for (let e = start; e < end; e++) {
      const nb = neighbors[e];
      const nbSurf = waterSurface[nb];
      if (nbSurf < bestSurf) {
        bestSurf = nbSurf;
        bestNb = nb;
      }
    }
    flowTarget[i] = bestNb;
  }

  // 訪問順の逆順（概ね高標高 -> 低標高、かつトポロジカル順を厳密保証するため waterSurface 降順ソート）
  const orderDesc = new Int32Array(visitCount);
  for (let k = 0; k < visitCount; k++) {
    orderDesc[k] = visitOrder[visitCount - 1 - k];
  }
  orderDesc.sort((a, b) => waterSurface[b] - waterSurface[a]);

  return { flowTarget, waterSurface, pitDepth, orderDesc };
}

/** 高標高から低標高へ有効流出と上流セル数を集積し河川流量 (m³/s) を算出 */
function accumulateFlow(
  elevation: Float32Array,
  flowTarget: Int32Array,
  orderDesc: Int32Array,
  cellRunoff: Float32Array,
  channelEvapLoss: Float32Array
): { flux: Float32Array; basinCells: Uint32Array } {
  const n = elevation.length;
  const flux = new Float32Array(n);
  const basinCells = new Uint32Array(n);

  for (let i = 0; i < n; i++) {
    if (elevation[i] >= 0) {
      flux[i] = cellRunoff[i];
      basinCells[i] = 1;
    }
  }

  for (let k = 0; k < orderDesc.length; k++) {
    const u = orderDesc[k];
    if (elevation[u] < 0) continue;
    const v = flowTarget[u];
    if (v >= 0 && elevation[v] >= 0) {
      // 乾燥域を通過する間の蒸発損失を適用しつつ下流へ流す
      const passed = flux[u] * (1 - channelEvapLoss[u]);
      flux[v] += passed;
      basinCells[v] += basinCells[u];
    }
  }

  return { flux, basinCells };
}

/**
 * Stream Power Law (E = K * Q^m * S^n) に基づく水力侵食と下流緩斜面への堆積
 */
function applyStreamPowerErosion(
  mesh: SphericalMesh,
  elevation: Float32Array,
  flowTarget: Int32Array,
  waterSurface: Float32Array,
  flux: Float32Array,
  edgeMeters: number,
  passIntensity: number
): void {
  const n = mesh.vertexCount;
  const { neighborOffsets, neighbors } = mesh;
  const delta = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const hi = elevation[i];
    if (hi <= 5) continue;
    const target = flowTarget[i];
    if (target < 0) continue;

    const ht = Math.max(0, elevation[target]);
    const drop = hi - ht;
    if (drop <= 0) continue;

    const slope = drop / edgeMeters;
    const q = flux[i];
    if (q < 30) continue;

    // Stream Power による河谷侵食（急峻な山間大河ほど深くV字谷を刻む）
    const streamPower = Math.pow(q / 500, 0.46) * Math.pow(slope * 100, 1.12);
    const rawCut = 52 * passIntensity * streamPower;
    // 数値安定のため隣接落差の 38%・最大 240m/パスに制限
    const cut = Math.min(240 * passIntensity, drop * 0.38, rawCut);

    // 侵食で陸地が誤って海面下に沈まないよう最小 +2m で保持
    const safeCut = Math.min(cut, hi - 2);
    if (safeCut <= 0) continue;

    delta[i] -= safeCut;

    // 削った土砂の一部を、下流が緩斜面（平野・河口）なら堆積して沖積平野を形成
    if (elevation[target] > 0 && waterSurface[target] < 600 && slope < 0.008) {
      delta[target] += safeCut * 0.24;
    }
  }

  for (let i = 0; i < n; i++) {
    if (elevation[i] > 0) {
      elevation[i] = Math.max(1, elevation[i] + delta[i]);
    }
  }

  // 軽微な斜面拡散（Talus creep: 山腹の極端な段差を自然にならす）
  const diffused = new Float32Array(elevation);
  const creepRate = 0.06 * passIntensity;
  for (let i = 0; i < n; i++) {
    const hi = elevation[i];
    if (hi < 40) continue;
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let avg = 0;
    let cnt = 0;
    for (let e = start; e < end; e++) {
      const nb = neighbors[e];
      if (elevation[nb] >= 0) {
        avg += elevation[nb];
        cnt++;
      }
    }
    if (cnt > 0) {
      avg /= cnt;
      diffused[i] = hi + (avg - hi) * creepRate;
    }
  }
  elevation.set(diffused);
}

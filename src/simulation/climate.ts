import type { SphericalMesh } from "./types";
import type { ProgressCallback } from "./tectonics";

const EARTH_RADIUS_KM = 6371;

export interface ClimateFields {
  temperatureC: Float32Array;
  tempRangeC: Float32Array;
  precipitationMm: Float32Array;
  windEast: Float32Array;
  windNorth: Float32Array;
  currentEast: Float32Array;
  currentNorth: Float32Array;
  oceanTempAnomalyC: Float32Array;
  meanGlobalTempC: number;
  meanLandTempC: number;
  meanLandPrecipMm: number;
  aridLandRatio: number;
}

/**
 * 地球と同じ自然法則（自転方向・3セル大気循環・海洋還流・標高減率・水蒸気輸送と雨陰効果）で
 * 球面メッシュ上に風・海流・気温・降水量を生成する。
 */
export function generateClimate(
  mesh: SphericalMesh,
  elevation: Float32Array,
  onProgress?: ProgressCallback
): ClimateFields {
  const n = mesh.vertexCount;
  const { positions, latitudes, longitudes, neighborOffsets, neighbors } = mesh;
  const edgeKm = mesh.meanEdgeLengthRad * EARTH_RADIUS_KM;

  // 各頂点の局所東向き・北向き基底ベクトルを事前計算
  const eastX = new Float32Array(n);
  const eastZ = new Float32Array(n);
  const northX = new Float32Array(n);
  const northY = new Float32Array(n);
  const northZ = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const lat = latitudes[i];
    const lon = longitudes[i];
    const sinLat = Math.sin(lat);
    const cosLat = Math.cos(lat);
    const sinLon = Math.sin(lon);
    const cosLon = Math.cos(lon);

    eastX[i] = -sinLon;
    eastZ[i] = cosLon;
    northX[i] = -sinLat * cosLon;
    northY[i] = cosLat;
    northZ[i] = -sinLat * sinLon;
  }

  // 1. 海からの距離（内陸度）と陸からの距離（沿岸判定）
  onProgress?.("海岸距離と卓越風を計算中", 0.72);
  const distFromOceanKm = computeDistanceToConditionKm(
    mesh,
    elevation,
    false,
    edgeKm
  );
  const distFromLandKm = computeDistanceToConditionKm(
    mesh,
    elevation,
    true,
    edgeKm
  );

  // 2. 卓越風（3セル大気循環: 貿易風・偏西風・極東風 + 山脈による偏向）
  const windEast = new Float32Array(n);
  const windNorth = new Float32Array(n);
  const wind3D = new Float32Array(n * 3);

  for (let i = 0; i < n; i++) {
    const lat = latitudes[i];
    const absLat = Math.abs(lat);
    const hemi = lat >= 0 ? 1 : -1;

    // 0-30°: 貿易風(東風 u<0), 30-60°: 偏西風(西風 u>0), 60-90°: 極東風(u<0)
    const sin6 = Math.sin(6 * absLat);
    let u = -sin6;
    if (absLat < Math.PI / 6) {
      // 赤道付近でも緩やかな東風を維持しつつ、15°付近で最強の貿易風
      u = -0.28 - 0.76 * Math.max(0, sin6);
    } else if (absLat < Math.PI / 3) {
      // 中緯度偏西風はやや強い
      u = -1.12 * sin6;
    } else {
      // 極東風は中程度
      u = -0.62 * sin6;
    }

    // 南北成分: 貿易風は赤道向き、偏西風は極向き、極東風は60°向き
    const v = -hemi * 0.42 * sin6;

    // 標高勾配による山脈の風ブロック・迂回（特に 1500m 以上の大山脈）
    let vx = u * eastX[i] + v * northX[i];
    let vy = v * northY[i];
    let vz = u * eastZ[i] + v * northZ[i];

    if (elevation[i] > 1200) {
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];
      let gx = 0;
      let gy = 0;
      let gz = 0;
      const hi = elevation[i];
      const ix = positions[i * 3];
      const iy = positions[i * 3 + 1];
      const iz = positions[i * 3 + 2];
      for (let e = start; e < end; e++) {
        const nb = neighbors[e];
        const dh = (elevation[nb] - hi) / 3000;
        gx += (positions[nb * 3] - ix) * dh;
        gy += (positions[nb * 3 + 1] - iy) * dh;
        gz += (positions[nb * 3 + 2] - iz) * dh;
      }
      const gLen = Math.hypot(gx, gy, gz);
      if (gLen > 1e-4) {
        gx /= gLen;
        gy /= gLen;
        gz /= gLen;
        const dotUp = vx * gx + vy * gy + vz * gz;
        if (dotUp > 0) {
          const block = Math.min(0.45, ((hi - 1200) / 5000) * 0.45);
          vx -= gx * dotUp * block;
          vy -= gy * dotUp * block;
          vz -= gz * dotUp * block;
        }
      }
    }

    wind3D[i * 3] = vx;
    wind3D[i * 3 + 1] = vy;
    wind3D[i * 3 + 2] = vz;
    windEast[i] = vx * eastX[i] + vz * eastZ[i];
    windNorth[i] = vx * northX[i] + vy * northY[i] + vz * northZ[i];
  }

  // 3. 表層海流（風応力 + 大陸岸ブロッキングによる亜熱帯／亜寒帯還流 + 暖流/寒流）
  onProgress?.("表層海流と暖流・寒流を模擬中", 0.78);
  const resScale = Math.max(0.5, Math.min(2.2, 110 / edgeKm));
  const { currentEast, currentNorth, oceanTempAnomalyC } = simulateOceanCurrents(
    mesh,
    elevation,
    distFromLandKm,
    wind3D,
    eastX,
    eastZ,
    northX,
    northY,
    northZ,
    resScale
  );

  // 4. 気温（緯度日射 + 標高減率 -6.5°C/km + 海流移流 + 大陸度）
  onProgress?.("気温と季節較差を計算中", 0.84);
  const temperatureC = new Float32Array(n);
  const tempRangeC = new Float32Array(n);

  // 海流の温度異常を卓越風に沿って沿岸から内陸へ緩やかに移流させる（西ヨーロッパ型温暖化等）
  const landMarineEffect = advectMarineAnomalyToLand(
    mesh,
    elevation,
    oceanTempAnomalyC,
    wind3D,
    distFromOceanKm,
    resScale
  );

  for (let i = 0; i < n; i++) {
    const absLat = Math.abs(latitudes[i]);
    const h = elevation[i];

    // 地球の緯度別海面年平均気温 (0°=+27°C, 30°=+19.5°C, 45°=+10.9°C, 60°=+0.1°C, 90°=-22°C)
    const cosLat = Math.max(0, Math.cos(absLat));
    let temp = -22.0 + 49.0 * Math.pow(cosLat, 1.15);

    if (h >= 0) {
      // 対流圏の標準気温減率: -6.5°C / 1000m
      temp -= (h / 1000) * 6.5;
      // 沿岸〜内陸への海流温度影響
      temp += landMarineEffect[i];
      // 大陸度による年較差（海から離れ、中〜高緯度ほど夏冬差が激しい）
      const continentality = 1 - Math.exp(-distFromOceanKm[i] / 650);
      const latSeasonFactor = Math.sin(Math.min(Math.PI * 0.5, absLat * 1.15));
      tempRangeC[i] = 3.5 + (10.5 + 31.0 * continentality) * latSeasonFactor;
      // 高緯度内陸は冬季の放射冷却が強く年平均がやや下がる
      temp -= 3.2 * continentality * Math.pow(Math.sin(absLat), 2);
    } else {
      temp += oceanTempAnomalyC[i];
      // 海水は凍結点 -1.8°C 以下にはなりにくい
      temp = Math.max(-1.8, temp);
      tempRangeC[i] = 2.0 + 9.5 * Math.sin(absLat * 2);
    }

    temperatureC[i] = temp;
  }

  // 5. 降水量（海洋蒸発 + 卓越風による水蒸気移流 + 山脈の雨陰効果 + 亜熱帯高圧帯）
  onProgress?.("水蒸気輸送と雨陰効果を計算中", 0.92);
  const precipitationMm = simulatePrecipitation(
    mesh,
    elevation,
    temperatureC,
    oceanTempAnomalyC,
    distFromOceanKm,
    wind3D,
    edgeKm
  );

  // 6. 気候統計を集計
  let tempSum = 0;
  let landTempSum = 0;
  let landPrecipSum = 0;
  let landCount = 0;
  let aridLandCount = 0;

  for (let i = 0; i < n; i++) {
    tempSum += temperatureC[i];
    if (elevation[i] >= 0) {
      landCount++;
      landTempSum += temperatureC[i];
      landPrecipSum += precipitationMm[i];
      if (precipitationMm[i] < 250) {
        aridLandCount++;
      }
    }
  }

  return {
    temperatureC,
    tempRangeC,
    precipitationMm,
    windEast,
    windNorth,
    currentEast,
    currentNorth,
    oceanTempAnomalyC,
    meanGlobalTempC: Math.round((tempSum / n) * 10) / 10,
    meanLandTempC:
      landCount > 0 ? Math.round((landTempSum / landCount) * 10) / 10 : 0,
    meanLandPrecipMm: landCount > 0 ? Math.round(landPrecipSum / landCount) : 0,
    aridLandRatio: landCount > 0 ? aridLandCount / landCount : 0,
  };
}

/**
 * conditionIsLand=false のとき海(h<0)からの距離、true のとき陸(h>=0)からの距離を km で算出
 */
function computeDistanceToConditionKm(
  mesh: SphericalMesh,
  elevation: Float32Array,
  conditionIsLand: boolean,
  edgeKm: number
): Float32Array {
  const n = mesh.vertexCount;
  const { neighborOffsets, neighbors } = mesh;
  const steps = new Int32Array(n);
  steps.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < n; i++) {
    const isLand = elevation[i] >= 0;
    if (isLand === conditionIsLand) {
      steps[i] = 0;
      queue[tail++] = i;
    }
  }

  while (head < tail) {
    const u = queue[head++];
    const nextStep = steps[u] + 1;
    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (steps[v] === -1) {
        steps[v] = nextStep;
        queue[tail++] = v;
      }
    }
  }

  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = (steps[i] < 0 ? 0 : steps[i]) * edgeKm;
  }
  return out;
}

/**
 * 球面海洋メッシュ上で風応力＋大陸岸転向＋簡易非発散射影による表層海流と
 * 海水温移流（暖流／寒流異常）を計算する。
 */
function simulateOceanCurrents(
  mesh: SphericalMesh,
  elevation: Float32Array,
  distFromLandKm: Float32Array,
  wind3D: Float32Array,
  eastX: Float32Array,
  eastZ: Float32Array,
  northX: Float32Array,
  northY: Float32Array,
  northZ: Float32Array,
  resScale: number
): {
  currentEast: Float32Array;
  currentNorth: Float32Array;
  oceanTempAnomalyC: Float32Array;
} {
  const n = mesh.vertexCount;
  const { positions, latitudes, neighborOffsets, neighbors } = mesh;

  // 各海洋頂点の海岸法線（海 -> 最も近い陸方向）を計算
  const coastNormal = new Float32Array(n * 3);
  const isCoastalOcean = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (elevation[i] >= 0) continue;
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    const ix = positions[i * 3];
    const iy = positions[i * 3 + 1];
    const iz = positions[i * 3 + 2];
    let nx = 0;
    let ny = 0;
    let nz = 0;
    let landNb = 0;
    for (let e = start; e < end; e++) {
      const nb = neighbors[e];
      if (elevation[nb] >= 0) {
        nx += positions[nb * 3] - ix;
        ny += positions[nb * 3 + 1] - iy;
        nz += positions[nb * 3 + 2] - iz;
        landNb++;
      }
    }
    if (landNb > 0) {
      // 球面接平面へ射影して正規化
      const rad = nx * ix + ny * iy + nz * iz;
      nx -= rad * ix;
      ny -= rad * iy;
      nz -= rad * iz;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-6) {
        coastNormal[i * 3] = nx / len;
        coastNormal[i * 3 + 1] = ny / len;
        coastNormal[i * 3 + 2] = nz / len;
        isCoastalOcean[i] = 1;
      }
    }
  }

  // 風応力ベースの初期海流（エクマン輸送の偏向をわずかに加味）
  let cur = new Float32Array(n * 3);
  let nextCur = new Float32Array(n * 3);
  const forcing = new Float32Array(n * 3);

  for (let i = 0; i < n; i++) {
    if (elevation[i] >= 0) continue;
    const lat = latitudes[i];
    const absLat = Math.abs(lat);
    const hemi = lat >= 0 ? 1 : -1;

    // 貿易風・偏西風・極東風による東西駆動（表層海流は風向に対してコリオリで少し偏向）
    const wx = wind3D[i * 3];
    const wy = wind3D[i * 3 + 1];
    const wz = wind3D[i * 3 + 2];
    const wEast = wx * eastX[i] + wz * eastZ[i];
    const wNorth = wx * northX[i] + wy * northY[i] + wz * northZ[i];

    // 沿岸では大陸境界に沿って亜熱帯還流（東岸は極向き暖流、西岸は赤道向き寒流）へ転向させる
    let fx = wEast * 0.85;
    let fy = wNorth * 0.35;

    if (distFromLandKm[i] < 950) {
      // 陸の方向 (海 -> 陸) を東西成分に射影
      // 陸が西側にある (toLandEast < 0) = 大陸の東岸（黒潮・メキシコ湾流側）
      // 陸が東側にある (toLandEast > 0) = 大陸の西岸（ペルー海流・カリフォルニア海流側）
      let toLandX = 0;
      let toLandZ = 0;
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];
      const dSelf = distFromLandKm[i];
      for (let e = start; e < end; e++) {
        const nb = neighbors[e];
        const dd = dSelf - distFromLandKm[nb];
        if (dd > 0) {
          toLandX += (positions[nb * 3] - positions[i * 3]) * dd;
          toLandZ += (positions[nb * 3 + 2] - positions[i * 3 + 2]) * dd;
        }
      }
      const toLandEast = toLandX * eastX[i] + toLandZ * eastZ[i];
      const tLen = Math.hypot(toLandX, toLandZ);
      if (tLen > 1e-6) {
        const shoreSide = toLandEast / tLen; // <0: 大陸東岸, >0: 大陸西岸
        const coastalWeight = Math.exp(-distFromLandKm[i] / 520);
        if (absLat < Math.PI / 3) {
          // 亜熱帯還流 (0〜58°): 大陸東岸で極向き(+hemi)、大陸西岸で赤道向き(-hemi)
          const gyreStrength = Math.sin(Math.min(Math.PI, (absLat / (Math.PI / 3)) * Math.PI));
          fy += -shoreSide * hemi * 1.65 * coastalWeight * gyreStrength;
        } else {
          // 亜寒帯還流 (60〜85°): 大陸東岸で赤道向き寒流（親潮・ラブラドル海流型）、西岸で極向き暖流
          const subpolarStrength = Math.sin(
            Math.min(Math.PI, ((absLat - Math.PI / 3) / (Math.PI / 6)) * Math.PI)
          );
          fy += shoreSide * hemi * 1.25 * coastalWeight * subpolarStrength;
        }
      }
    }

    const vx = fx * eastX[i] + fy * northX[i];
    const vy = fy * northY[i];
    const vz = fx * eastZ[i] + fy * northZ[i];
    forcing[i * 3] = vx;
    forcing[i * 3 + 1] = vy;
    forcing[i * 3 + 2] = vz;
    cur[i * 3] = vx;
    cur[i * 3 + 1] = vy;
    cur[i * 3 + 2] = vz;
  }

  // 反復緩和: 海洋内の連続性（粘性拡散 + 海岸すべり境界条件）で滑らかな還流場を構築
  const iterations = Math.round(18 * Math.min(1.5, resScale));
  for (let iter = 0; iter < iterations; iter++) {
    for (let i = 0; i < n; i++) {
      if (elevation[i] >= 0) continue;
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];
      let sx = 0;
      let sy = 0;
      let sz = 0;
      let count = 0;
      for (let e = start; e < end; e++) {
        const nb = neighbors[e];
        if (elevation[nb] < 0) {
          sx += cur[nb * 3];
          sy += cur[nb * 3 + 1];
          sz += cur[nb * 3 + 2];
          count++;
        }
      }
      let vx = count > 0 ? (sx / count) * 0.82 + forcing[i * 3] * 0.18 : forcing[i * 3];
      let vy = count > 0 ? (sy / count) * 0.82 + forcing[i * 3 + 1] * 0.18 : forcing[i * 3 + 1];
      let vz = count > 0 ? (sz / count) * 0.82 + forcing[i * 3 + 2] * 0.18 : forcing[i * 3 + 2];

      // 球面接平面へ再射影
      const ix = positions[i * 3];
      const iy = positions[i * 3 + 1];
      const iz = positions[i * 3 + 2];
      const rad = vx * ix + vy * iy + vz * iz;
      vx -= rad * ix;
      vy -= rad * iy;
      vz -= rad * iz;

      // 海岸では陸へ向かう成分を除去し海岸線沿いに流す
      if (isCoastalOcean[i]) {
        const cnx = coastNormal[i * 3];
        const cny = coastNormal[i * 3 + 1];
        const cnz = coastNormal[i * 3 + 2];
        const intoLand = vx * cnx + vy * cny + vz * cnz;
        if (intoLand > 0) {
          vx -= cnx * intoLand;
          vy -= cny * intoLand;
          vz -= cnz * intoLand;
        }
      }

      nextCur[i * 3] = vx;
      nextCur[i * 3 + 1] = vy;
      nextCur[i * 3 + 2] = vz;
    }
    const tmp = cur;
    cur = nextCur;
    nextCur = tmp;
  }

  const currentEast = new Float32Array(n);
  const currentNorth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (elevation[i] >= 0) continue;
    const vx = cur[i * 3];
    const vy = cur[i * 3 + 1];
    const vz = cur[i * 3 + 2];
    currentEast[i] = vx * eastX[i] + vz * eastZ[i];
    currentNorth[i] = vx * northX[i] + vy * northY[i] + vz * northZ[i];
  }

  // 海水温の上流移流により暖流(+°C)・寒流(-°C)の温度異常を算出
  const baseSst = new Float32Array(n);
  let sst = new Float32Array(n);
  let nextSst = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const cosLat = Math.max(0, Math.cos(Math.abs(latitudes[i])));
    const t = Math.max(-1.8, -22.0 + 49.0 * Math.pow(cosLat, 1.15));
    baseSst[i] = t;
    sst[i] = t;
  }

  const advectSteps = Math.round(34 * Math.min(1.8, resScale));
  const relaxRate = 0.045 / Math.min(1.8, resScale);
  for (let step = 0; step < advectSteps; step++) {
    for (let i = 0; i < n; i++) {
      if (elevation[i] >= 0) continue;
      const vx = cur[i * 3];
      const vy = cur[i * 3 + 1];
      const vz = cur[i * 3 + 2];
      const speed = Math.hypot(vx, vy, vz);
      if (speed < 1e-4) {
        nextSst[i] = sst[i] * (1 - relaxRate * 1.2) + baseSst[i] * (relaxRate * 1.2);
        continue;
      }

      const ix = positions[i * 3];
      const iy = positions[i * 3 + 1];
      const iz = positions[i * 3 + 2];
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];

      let upSum = 0;
      let wSum = 0;
      for (let e = start; e < end; e++) {
        const nb = neighbors[e];
        if (elevation[nb] >= 0) continue;
        // nb -> i のベクトルが海流方向 cur と一致するほど上流
        const dx = ix - positions[nb * 3];
        const dy = iy - positions[nb * 3 + 1];
        const dz = iz - positions[nb * 3 + 2];
        const dLen = Math.hypot(dx, dy, dz) || 1;
        const align = (dx * vx + dy * vy + dz * vz) / (dLen * speed);
        if (align > 0) {
          const w = align * align;
          upSum += sst[nb] * w;
          wSum += w;
        }
      }

      const advected = wSum > 0 ? upSum / wSum : sst[i];
      const mixRate = Math.min(0.78, speed * 0.72);
      // 太陽放射への熱緩和との平衡で黒潮・メキシコ湾流・ペルー海流級の ±5〜6°C 異常を形成
      const moved = sst[i] * (1 - mixRate) + advected * mixRate;
      nextSst[i] = moved * (1 - relaxRate) + baseSst[i] * relaxRate;
    }
    const tmp = sst;
    sst = nextSst;
    nextSst = tmp;
  }

  const oceanTempAnomalyC = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (elevation[i] < 0) {
      oceanTempAnomalyC[i] = Math.max(-7.5, Math.min(7.5, (sst[i] - baseSst[i]) * 1.45));
    }
  }

  return { currentEast, currentNorth, oceanTempAnomalyC };
}

/**
 * 海洋の暖流／寒流異常を風下方向および沿岸距離減衰で陸地へ伝播させる
 */
function advectMarineAnomalyToLand(
  mesh: SphericalMesh,
  elevation: Float32Array,
  oceanTempAnomalyC: Float32Array,
  wind3D: Float32Array,
  distFromOceanKm: Float32Array,
  resScale: number
): Float32Array {
  const n = mesh.vertexCount;
  const { positions, neighborOffsets, neighbors } = mesh;
  let field = new Float32Array(oceanTempAnomalyC);
  let next = new Float32Array(n);

  const iters = Math.round(14 * Math.min(1.7, resScale));
  for (let iter = 0; iter < iters; iter++) {
    for (let i = 0; i < n; i++) {
      if (elevation[i] < 0) {
        next[i] = oceanTempAnomalyC[i];
        continue;
      }
      const vx = wind3D[i * 3];
      const vy = wind3D[i * 3 + 1];
      const vz = wind3D[i * 3 + 2];
      const speed = Math.hypot(vx, vy, vz) || 1;
      const ix = positions[i * 3];
      const iy = positions[i * 3 + 1];
      const iz = positions[i * 3 + 2];
      const start = neighborOffsets[i];
      const end = neighborOffsets[i + 1];

      let sum = 0;
      let wSum = 0;
      for (let e = start; e < end; e++) {
        const nb = neighbors[e];
        const dx = ix - positions[nb * 3];
        const dy = iy - positions[nb * 3 + 1];
        const dz = iz - positions[nb * 3 + 2];
        const dLen = Math.hypot(dx, dy, dz) || 1;
        const align = Math.max(0, (dx * vx + dy * vy + dz * vz) / (dLen * speed));
        const w = 0.2 + align * 1.4;
        sum += field[nb] * w;
        wSum += w;
      }
      const decay = Math.exp(-distFromOceanKm[i] / 1100);
      next[i] = wSum > 0 ? (sum / wSum) * (0.85 * decay + 0.12) : 0;
    }
    const tmp = field;
    field = next;
    next = tmp;
  }

  return field;
}

/**
 * 海洋蒸発 + 卓越風移流 + 緯度帯昇降気流 + 山脈による地形性降雨・雨陰効果で
 * 年降水量 (mm/年) を計算する。
 */
function simulatePrecipitation(
  mesh: SphericalMesh,
  elevation: Float32Array,
  temperatureC: Float32Array,
  oceanTempAnomalyC: Float32Array,
  distFromOceanKm: Float32Array,
  wind3D: Float32Array,
  edgeKm: number
): Float32Array {
  const n = mesh.vertexCount;
  const { positions, latitudes, neighborOffsets, neighbors } = mesh;

  // 各頂点の「風上にある隣接頂点」と重みを事前計算して移流ループを高速化
  const upwindIdx = new Int32Array(n * 3);
  const upwindW = new Float32Array(n * 3);
  upwindIdx.fill(-1);

  for (let i = 0; i < n; i++) {
    const vx = wind3D[i * 3];
    const vy = wind3D[i * 3 + 1];
    const vz = wind3D[i * 3 + 2];
    const speed = Math.hypot(vx, vy, vz);
    const ix = positions[i * 3];
    const iy = positions[i * 3 + 1];
    const iz = positions[i * 3 + 2];
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];

    // 上位3つの風上隣接頂点を記録
    const candIdx: number[] = [];
    const candW: number[] = [];
    for (let e = start; e < end; e++) {
      const nb = neighbors[e];
      const dx = ix - positions[nb * 3];
      const dy = iy - positions[nb * 3 + 1];
      const dz = iz - positions[nb * 3 + 2];
      const dLen = Math.hypot(dx, dy, dz) || 1;
      const align = speed > 1e-4 ? (dx * vx + dy * vy + dz * vz) / (dLen * speed) : 0.25;
      if (align > 0.05) {
        candIdx.push(nb);
        candW.push(align * align);
      }
    }

    // 重み降順ソートして上位3つを正規化格納
    let totalW = 0;
    const count = Math.min(3, candIdx.length);
    for (let k = 0; k < count; k++) {
      let best = k;
      for (let m = k + 1; m < candIdx.length; m++) {
        if (candW[m] > candW[best]) best = m;
      }
      if (best !== k) {
        const ti = candIdx[k]; candIdx[k] = candIdx[best]; candIdx[best] = ti;
        const tw = candW[k]; candW[k] = candW[best]; candW[best] = tw;
      }
      totalW += candW[k];
    }
    if (totalW > 0) {
      for (let k = 0; k < count; k++) {
        upwindIdx[i * 3 + k] = candIdx[k];
        upwindW[i * 3 + k] = candW[k] / totalW;
      }
    }
  }

  // 海洋上の飽和蒸発ポテンシャル (水温が高いほど飽和水蒸気圧が高い)
  const oceanMoistureCap = new Float32Array(n);
  // 緯度帯の降水しやすさ（ITCZ赤道・60°前線帯で高く、30°亜熱帯高圧帯と極域で低い）
  const zonalConvection = new Float32Array(n);

  for (let i = 0; i < n; i++) {
    const absLatDeg = Math.abs((latitudes[i] * 180) / Math.PI);
    const t = temperatureC[i];
    // 簡易クラウジウス・クラペイロン曲線 (0°C≈0.32, 15°C≈0.62, 28°C≈1.05)
    const clausius = Math.max(0.08, Math.min(1.25, 0.30 * Math.exp(0.046 * t)));
    if (elevation[i] < 0) {
      // 寒流海域は海面蒸発が抑えられ、暖流海域は蒸発が活発
      const currentFactor = Math.max(0.62, Math.min(1.32, 1 + oceanTempAnomalyC[i] * 0.055));
      oceanMoistureCap[i] = clausius * currentFactor;
    }

    // 緯度帯の昇降気流:
    // 赤道 ITCZ (0-12°): 強い上昇気流 (熱帯雨林帯)
    // 亜熱帯高圧帯 (20-34°): 下降気流 (サハラ・アラビア帯)
    // 温帯低気圧帯 (44-64°): 上昇気流 (温帯林・タイガ)
    // 極高圧帯 (76-90°): 寒冷・下降気流 (極砂漠)
    const itcz = 1.25 * Math.exp(-Math.pow(absLatDeg / 14.5, 2));
    const midLat = 0.95 * Math.exp(-Math.pow((absLatDeg - 52) / 15.5, 2));
    const subtropSuppress = 0.72 * Math.exp(-Math.pow((absLatDeg - 26.5) / 8.8, 2));
    const polarSuppress = 0.42 * Math.exp(-Math.pow((90 - absLatDeg) / 14, 2));
    zonalConvection[i] = Math.max(
      0.14,
      0.48 + itcz + midLat - subtropSuppress - polarSuppress
    );
  }

  // 沿岸の寒流・暖流による大気安定度（寒流沿岸は逆転層で雨が降りにくい）
  const coastalCurrentFactor = new Float32Array(n);
  coastalCurrentFactor.fill(1);
  for (let i = 0; i < n; i++) {
    if (elevation[i] >= 0 && distFromOceanKm[i] < 650) {
      // 隣接および風上の海流温度異常を簡易参照
      let sum = 0;
      let cnt = 0;
      for (let k = 0; k < 3; k++) {
        const u = upwindIdx[i * 3 + k];
        if (u >= 0 && elevation[u] < 0) {
          sum += oceanTempAnomalyC[u];
          cnt++;
        }
      }
      if (cnt > 0) {
        const anom = sum / cnt;
        const w = Math.exp(-distFromOceanKm[i] / 420);
        coastalCurrentFactor[i] = Math.max(0.45, Math.min(1.4, 1 + anom * 0.08 * w));
      }
    }
  }

  let moisture = new Float32Array(n);
  let nextMoisture = new Float32Array(n);
  const precipAccum = new Float32Array(n);

  // 初期水蒸気場
  for (let i = 0; i < n; i++) {
    moisture[i] = elevation[i] < 0 ? oceanMoistureCap[i] : 0.25;
  }

  // 解像度に応じたステップ数と1ステップ当たり降雨率（どの細分割でも同じ輸送距離・降水量になる）
  const stepDistScale = Math.max(0.35, Math.min(1.5, edgeKm / 115));
  const totalSteps = Math.round(42 / Math.max(0.5, stepDistScale));
  const measureStartStep = Math.round(totalSteps * 0.34);

  for (let step = 0; step < totalSteps; step++) {
    for (let i = 0; i < n; i++) {
      let incomingM = 0;
      let upwindElev = 0;
      let hasUpwind = false;
      for (let k = 0; k < 3; k++) {
        const u = upwindIdx[i * 3 + k];
        if (u < 0) break;
        const w = upwindW[i * 3 + k];
        incomingM += moisture[u] * w;
        upwindElev += Math.max(0, elevation[u]) * w;
        hasUpwind = true;
      }

      let m = hasUpwind ? moisture[i] * 0.22 + incomingM * 0.78 : moisture[i];
      const h = elevation[i];

      if (h < 0) {
        // 海上では蒸発で水蒸気が速やかに補給され、一部は海上で降雨
        const evap = (oceanMoistureCap[i] - m) * Math.min(0.55, 0.42 * stepDistScale);
        m = Math.max(0, m + evap);
        const rainRate = Math.min(0.45, 0.14 * zonalConvection[i] * stepDistScale);
        const rain = m * rainRate;
        m -= rain * 0.45;
        if (step >= measureStartStep) {
          precipAccum[i] += rain;
        }
      } else {
        // 陸地上: 気温による飽和水蒸気上限（寒冷な高地・極域では多量の水蒸気を保持できない）
        const localCap = Math.max(0.08, 0.38 * Math.exp(0.044 * temperatureC[i]));

        // 山脈の風上斜面による強制上昇（地形性降雨）
        const climbMeters = Math.max(0, h - upwindElev);
        const orographicRate = Math.min(0.62, (climbMeters / 1500) * 0.48);

        // 高標高そのものによる冷却凝結
        const altitudeCondense = h > 1800 ? Math.min(0.22, ((h - 1800) / 5000) * 0.22 * stepDistScale) : 0;

        // 過飽和分 + 対流/前線降雨 + 地形性降雨
        const excess = Math.max(0, m - localCap) * Math.min(0.55, 0.42 * stepDistScale);
        const baseRainRate =
          0.068 * zonalConvection[i] * coastalCurrentFactor[i] * stepDistScale;
        const totalRainFraction = Math.min(0.75, baseRainRate + orographicRate + altitudeCondense);

        const rain = Math.min(m, excess + (m - excess) * totalRainFraction);
        const recycleRatio =
          h < 1200 && temperatureC[i] > 4
            ? Math.max(0.18, 0.56 - orographicRate * 0.85)
            : 0.16;
        m = Math.max(0.015, m - rain * (1 - recycleRatio));

        if (step >= measureStartStep) {
          precipAccum[i] += rain;
        }
      }

      nextMoisture[i] = m;
    }

    const tmp = moisture;
    moisture = nextMoisture;
    nextMoisture = tmp;
  }

  // 積算降水量を現実地球の年降水量 (mm/年) スケールへ変換し、1パス軽く平滑化
  // stepDistScale で割り戻すことで解像度に依らず同じ mm/年 スケールを維持する
  const measureSteps = Math.max(1, totalSteps - measureStartStep);
  const rawPrecip = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const avgStepRain = precipAccum[i] / (measureSteps * stepDistScale);
    const mm = Math.pow(Math.max(0, avgStepRain), 0.94) * 29500;
    rawPrecip[i] = Math.max(20, Math.min(5200, mm));
  }

  const precipitationMm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let nbSum = 0;
    let cnt = 0;
    for (let e = start; e < end; e++) {
      nbSum += rawPrecip[neighbors[e]];
      cnt++;
    }
    precipitationMm[i] = rawPrecip[i] * 0.72 + (cnt > 0 ? (nbSum / cnt) * 0.28 : 0);
  }

  return precipitationMm;
}

import { SimplexNoise3D } from "./noise";
import { SeededRng } from "./rng";
import {
  BOUNDARY_CONVERGENT_COLLISION,
  BOUNDARY_CONVERGENT_SUBDUCTION_UPPER,
  BOUNDARY_CONVERGENT_TRENCH,
  BOUNDARY_DIVERGENT_RIDGE,
  BOUNDARY_DIVERGENT_RIFT,
  BOUNDARY_NONE,
  BOUNDARY_TRANSFORM,
  type PlateInfo,
  type SphericalMesh,
  type TectonicsParams,
} from "./types";

const EARTH_RADIUS_KM = 6371;

/** プレート可視化用の見分けやすいカラーパレット */
const PLATE_PALETTE: ReadonlyArray<[number, number, number]> = [
  [214, 98, 88],
  [78, 152, 211],
  [97, 178, 114],
  [222, 165, 72],
  [158, 114, 198],
  [68, 178, 178],
  [217, 118, 163],
  [148, 174, 78],
  [229, 134, 75],
  [96, 126, 204],
  [184, 108, 92],
  [84, 164, 142],
  [198, 146, 186],
  [172, 154, 92],
  [112, 164, 212],
  [208, 124, 114],
  [124, 178, 134],
  [192, 132, 86],
  [132, 122, 196],
  [92, 158, 168],
];

/** 軽量な優先度付きキュー (Min-Heap) */
class MinHeap {
  private keys: Float32Array;
  private values: Int32Array;
  public size = 0;

  constructor(initialCapacity = 4096) {
    this.keys = new Float32Array(initialCapacity);
    this.values = new Int32Array(initialCapacity);
  }

  push(key: number, value: number): void {
    if (this.size >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nextKeys = new Float32Array(nextCap);
      const nextValues = new Int32Array(nextCap);
      nextKeys.set(this.keys);
      nextValues.set(this.values);
      this.keys = nextKeys;
      this.values = nextValues;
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

export type ProgressCallback = (stage: string, progress: number) => void;

export interface TectonicsBaseStats {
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
}

export interface TectonicsLayerResult {
  params: TectonicsParams;
  vertexCount: number;
  triangleCount: number;
  positions: Float32Array;
  latitudes: Float32Array;
  longitudes: Float32Array;
  triangles: Uint32Array;
  elevation: Float32Array;
  plateIds: Uint8Array;
  crustType: Uint8Array;
  boundaryType: Uint8Array;
  boundaryStress: Float32Array;
  plateVelocity: Float32Array;
  plates: PlateInfo[];
  baseStats: TectonicsBaseStats;
}

export function generateTectonics(
  mesh: SphericalMesh,
  params: TectonicsParams,
  onProgress?: ProgressCallback
): TectonicsLayerResult {
  const rng = new SeededRng(params.seed);
  const plateNoise = new SimplexNoise3D(`${params.seed}:plate`);
  const crustNoise = new SimplexNoise3D(`${params.seed}:crust`);
  const mountainNoise = new SimplexNoise3D(`${params.seed}:mountain`);
  const detailNoise = new SimplexNoise3D(`${params.seed}:detail`);

  const n = mesh.vertexCount;
  const { positions, neighborOffsets, neighbors } = mesh;
  const edgeKm = mesh.meanEdgeLengthRad * EARTH_RADIUS_KM;

  // 1. 主要プレート分割と、その合間（境界沿い）への小規模（マイクロ）プレート切り出し
  onProgress?.("主要・小規模プレート分割を計算中", 0.15);
  const majorCount = Math.max(6, Math.min(24, Math.round(params.plateCount)));
  const requestedMicroCount = Math.max(0, Math.min(60, Math.round(params.microPlateCount)));
  const majorSeeds = pickPlateSeeds(mesh, majorCount, rng);
  const majorGrowthSpeed = new Float32Array(majorCount);
  for (let p = 0; p < majorCount; p++) {
    // 地球のように大プレート(太平洋・ユーラシア)と中規模プレート(ナスカ・フィリピン海等)が混在する速度比
    majorGrowthSpeed[p] = p < Math.ceil(majorCount * 0.45)
      ? rng.range(0.68, 0.92)
      : rng.range(1.05, 1.48);
  }

  const plateIds = growPlates(mesh, majorSeeds, majorGrowthSpeed, plateNoise);
  smoothPlateIslands(mesh, plateIds);

  // 主要プレート同士の境界沿い（合間）から小規模プレートを切り出す
  const microParentMajorIds = carveMicroPlates(
    mesh,
    plateIds,
    majorSeeds,
    majorCount,
    requestedMicroCount,
    edgeKm,
    plateNoise,
    rng
  );
  if (microParentMajorIds.length > 0) {
    smoothPlateIslands(mesh, plateIds);
  }

  const microCount = microParentMajorIds.length;
  const totalPlateCount = majorCount + microCount;

  // プレート面積（頂点数）と重心を算出
  const plateCounts = new Uint32Array(totalPlateCount);
  const plateCenterSum = new Float64Array(totalPlateCount * 3);
  for (let i = 0; i < n; i++) {
    const p = plateIds[i];
    plateCounts[p]++;
    plateCenterSum[p * 3] += positions[i * 3];
    plateCenterSum[p * 3 + 1] += positions[i * 3 + 1];
    plateCenterSum[p * 3 + 2] += positions[i * 3 + 2];
  }

  // 2. 各プレートの地殻属性・オイラー回転軸・角速度を設定
  onProgress?.("大陸地殻と海洋地殻を形成中", 0.3);
  const sortedMajorOrder = Array.from({ length: majorCount }, (_, i) => i).sort(
    (a, b) => plateCounts[b] - plateCounts[a]
  );

  // 主要プレートの最大級の1つは太平洋的な巨大海洋プレートにしやすくしつつ、
  // 主要プレートの約半分が大陸塊を持つプレートになるように配分
  const plateIsContinental = new Uint8Array(totalPlateCount);
  const targetContMajor = Math.max(3, Math.round(majorCount * 0.52));
  let assignedCont = 0;
  for (let rank = 0; rank < majorCount; rank++) {
    const pid = sortedMajorOrder[rank];
    if (rank === 0 && rng.next() < 0.65) {
      plateIsContinental[pid] = 0;
      continue;
    }
    const remaining = majorCount - rank;
    const needed = targetContMajor - assignedCont;
    if (needed > 0 && (needed >= remaining || rng.next() < needed / remaining + 0.12)) {
      plateIsContinental[pid] = 1;
      assignedCont++;
    }
  }

  // 小規模プレートは親主要プレートの地殻属性をベースに一部独立（大陸断片や背弧海盆）
  for (let m = 0; m < microCount; m++) {
    const pid = majorCount + m;
    const parent = microParentMajorIds[m];
    const parentIsCont = plateIsContinental[parent] === 1;
    plateIsContinental[pid] = rng.next() < 0.72 ? (parentIsCont ? 1 : 0) : parentIsCont ? 0 : 1;
  }

  const plates: PlateInfo[] = [];
  for (let p = 0; p < majorCount; p++) {
    const cx = plateCenterSum[p * 3];
    const cy = plateCenterSum[p * 3 + 1];
    const cz = plateCenterSum[p * 3 + 2];
    const cLen = Math.hypot(cx, cy, cz) || 1;
    const axis = rng.unitVector3();
    const speed = plateIsContinental[p]
      ? rng.range(0.32, 0.78)
      : rng.range(0.55, 1.05);
    plates.push({
      id: p,
      scale: "major",
      crustType: plateIsContinental[p] ? "continental" : "oceanic",
      eulerAxis: axis,
      angularSpeed: speed,
      center: [cx / cLen, cy / cLen, cz / cLen],
      vertexCount: plateCounts[p],
      color: PLATE_PALETTE[p % PLATE_PALETTE.length],
    });
  }

  // 小規模プレートは親主要プレートの回転運動に局所的な独自摂動を加える
  for (let m = 0; m < microCount; m++) {
    const pid = majorCount + m;
    const parent = plates[microParentMajorIds[m]];
    const cx = plateCenterSum[pid * 3];
    const cy = plateCenterSum[pid * 3 + 1];
    const cz = plateCenterSum[pid * 3 + 2];
    const cLen = Math.hypot(cx, cy, cz) || 1;

    const perturbDir = rng.unitVector3();
    const perturbMag = rng.range(0.18, 0.42);
    const wx = parent.eulerAxis[0] * parent.angularSpeed + perturbDir[0] * perturbMag;
    const wy = parent.eulerAxis[1] * parent.angularSpeed + perturbDir[1] * perturbMag;
    const wz = parent.eulerAxis[2] * parent.angularSpeed + perturbDir[2] * perturbMag;
    const wLen = Math.hypot(wx, wy, wz) || 0.25;

    plates.push({
      id: pid,
      scale: "micro",
      crustType: plateIsContinental[pid] ? "continental" : "oceanic",
      eulerAxis: [wx / wLen, wy / wLen, wz / wLen],
      angularSpeed: Math.min(1.15, wLen),
      center: [cx / cLen, cy / cLen, cz / cLen],
      vertexCount: plateCounts[pid],
      color: microPlateColor(m),
    });
  }

  // 3. 大陸地殻（クラトン＋縁海・受動的縁辺の自然分布）を生成
  // 大陸プレートであっても全面が陸地ではなく、一部に大西洋型の海洋縁辺を持つ
  const crustType = generateCrustDistribution(
    mesh,
    plateIds,
    plates,
    params.targetLandRatio,
    crustNoise,
    rng
  );

  // 4. 各頂点のプレート移動速度ベクトル v = ω × r を計算
  onProgress?.("プレート運動と境界応力を解析中", 0.45);
  const plateVelocity = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const plate = plates[plateIds[i]];
    const wx = plate.eulerAxis[0] * plate.angularSpeed;
    const wy = plate.eulerAxis[1] * plate.angularSpeed;
    const wz = plate.eulerAxis[2] * plate.angularSpeed;
    const rx = positions[i * 3];
    const ry = positions[i * 3 + 1];
    const rz = positions[i * 3 + 2];
    plateVelocity[i * 3] = wy * rz - wz * ry;
    plateVelocity[i * 3 + 1] = wz * rx - wx * rz;
    plateVelocity[i * 3 + 2] = wx * ry - wy * rx;
  }

  // 5. プレート境界の物理分類（収束・沈み込み・海溝・海嶺・リフト・トランスフォーム）
  const boundaryType = new Uint8Array(n);
  const boundaryStress = new Float32Array(n);

  const collisionSeeds: number[] = [];
  const collisionSeedStrength: number[] = [];
  const subductionUpperSeeds: number[] = [];
  const subductionUpperStrength: number[] = [];
  const trenchSeeds: number[] = [];
  const trenchStrength: number[] = [];
  const ridgeSeeds: number[] = [];
  const ridgeStrength: number[] = [];
  const riftSeeds: number[] = [];
  const riftStrength: number[] = [];

  for (let i = 0; i < n; i++) {
    const pi = plateIds[i];
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];

    let maxAbsNormal = 0;
    let bestType = BOUNDARY_NONE;
    let bestStress = 0;

    const ix = positions[i * 3];
    const iy = positions[i * 3 + 1];
    const iz = positions[i * 3 + 2];
    const vix = plateVelocity[i * 3];
    const viy = plateVelocity[i * 3 + 1];
    const viz = plateVelocity[i * 3 + 2];

    for (let e = start; e < end; e++) {
      const j = neighbors[e];
      const pj = plateIds[j];
      if (pi === pj) continue;

      // i -> j の接線単位ベクトル n_ij
      let dx = positions[j * 3] - ix;
      let dy = positions[j * 3 + 1] - iy;
      let dz = positions[j * 3 + 2] - iz;
      const radial = dx * ix + dy * iy + dz * iz;
      dx -= radial * ix;
      dy -= radial * iy;
      dz -= radial * iz;
      const dLen = Math.hypot(dx, dy, dz) || 1;
      dx /= dLen;
      dy /= dLen;
      dz /= dLen;

      // 相対速度 dv = v_i - v_j の法線成分 (正=収束, 負=発散)
      const dvx = vix - plateVelocity[j * 3];
      const dvy = viy - plateVelocity[j * 3 + 1];
      const dvz = viz - plateVelocity[j * 3 + 2];
      const conv = dvx * dx + dvy * dy + dvz * dz;
      const dvSq = dvx * dvx + dvy * dvy + dvz * dvz;
      const shear = Math.sqrt(Math.max(0, dvSq - conv * conv));

      const ci = crustType[i];
      const cj = crustType[j];
      let bType = BOUNDARY_TRANSFORM;
      let strength = Math.abs(conv);

      if (conv > 0.24) {
        if (ci === 1 && cj === 1) {
          bType = BOUNDARY_CONVERGENT_COLLISION;
        } else if (ci === 1 && cj === 0) {
          bType = BOUNDARY_CONVERGENT_SUBDUCTION_UPPER;
        } else if (ci === 0 && cj === 1) {
          bType = BOUNDARY_CONVERGENT_TRENCH;
        } else {
          // 海洋×海洋: 角速度が遅い/古い側（決定論的にプレートIDと速度差で判定）が沈み込む
          const iSubducts = plates[pi].angularSpeed < plates[pj].angularSpeed
            || (plates[pi].angularSpeed === plates[pj].angularSpeed && pi > pj);
          bType = iSubducts
            ? BOUNDARY_CONVERGENT_TRENCH
            : BOUNDARY_CONVERGENT_SUBDUCTION_UPPER;
        }
      } else if (conv < -0.22) {
        if (ci === 1 && cj === 1) {
          bType = BOUNDARY_DIVERGENT_RIFT;
        } else {
          bType = BOUNDARY_DIVERGENT_RIDGE;
        }
      } else if (shear > 0.14) {
        bType = BOUNDARY_TRANSFORM;
        strength = shear * 0.35;
      } else {
        bType = BOUNDARY_TRANSFORM;
        strength = 0.05;
      }

      if (strength > maxAbsNormal) {
        maxAbsNormal = strength;
        bestType = bType;
        bestStress = conv;
      }
    }

    if (bestType !== BOUNDARY_NONE) {
      boundaryType[i] = bestType;
      boundaryStress[i] = bestStress;
      // しきい値超過分だけを滑らかにスケーリングし、弱い斜め収束では過剰隆起させない
      const absStress = Math.abs(bestStress);
      const excessConv = Math.max(0, (absStress - 0.22) / 0.85);
      const mag = Math.min(1.35, Math.pow(excessConv, 1.15));
      switch (bestType) {
        case BOUNDARY_CONVERGENT_COLLISION:
          collisionSeeds.push(i);
          collisionSeedStrength.push(mag);
          break;
        case BOUNDARY_CONVERGENT_SUBDUCTION_UPPER:
          subductionUpperSeeds.push(i);
          subductionUpperStrength.push(mag);
          break;
        case BOUNDARY_CONVERGENT_TRENCH:
          trenchSeeds.push(i);
          trenchStrength.push(mag);
          break;
        case BOUNDARY_DIVERGENT_RIDGE:
          ridgeSeeds.push(i);
          ridgeStrength.push(Math.min(1.2, Math.max(0.25, absStress)));
          break;
        case BOUNDARY_DIVERGENT_RIFT:
          riftSeeds.push(i);
          riftStrength.push(mag);
          break;
      }
    }
  }

  // 6. 物理距離場（海岸・衝突帯・沈み込み帯・海溝・中央海嶺・リフト）を計算
  onProgress?.("造山帯・海溝・中央海嶺の距離場を構築中", 0.65);
  const coastSignedKm = computeSignedCrustDistanceKm(mesh, crustType, edgeKm);
  const collisionField = computeFeatureDistanceField(
    mesh,
    plateIds,
    collisionSeeds,
    collisionSeedStrength,
    edgeKm,
    1200,
    false
  );
  // 沈み込み上盤と海溝はそれぞれ所属プレート側のみへ伝播させ、境界反対側への漏れを防止
  const subductionField = computeFeatureDistanceField(
    mesh,
    plateIds,
    subductionUpperSeeds,
    subductionUpperStrength,
    edgeKm,
    850,
    true
  );
  const trenchField = computeFeatureDistanceField(
    mesh,
    plateIds,
    trenchSeeds,
    trenchStrength,
    edgeKm,
    360,
    true
  );
  const ridgeField = computeFeatureDistanceField(
    mesh,
    plateIds,
    ridgeSeeds,
    ridgeStrength,
    edgeKm,
    2400,
    false
  );
  const riftField = computeFeatureDistanceField(
    mesh,
    plateIds,
    riftSeeds,
    riftStrength,
    edgeKm,
    600,
    false
  );

  // 7. ホットスポット火山列（ハワイ型）を海洋地殻上に生成
  const hotspotBoost = computeHotspots(mesh, crustType, plateVelocity, rng);

  // 8. 標高を物理モデルの重ね合わせで合成
  onProgress?.("標高と海陸プロファイルを合成中", 0.85);
  const elevation = new Float32Array(n);
  const intensity = params.tectonicIntensity;

  for (let i = 0; i < n; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];

    // ドメインワーピングで地形の等方性を崩し自然な弧・湾曲を作る
    const wx = x + 0.14 * detailNoise.fbm(x * 2.4 + 3.1, y * 2.4, z * 2.4, 2);
    const wy = y + 0.14 * detailNoise.fbm(x * 2.4, y * 2.4 + 5.7, z * 2.4, 2);
    const wz = z + 0.14 * detailNoise.fbm(x * 2.4, y * 2.4, z * 2.4 + 9.2, 2);

    const broadFbm = detailNoise.fbm(wx * 2.2, wy * 2.2, wz * 2.2, 4);
    const fineFbm = detailNoise.fbm(x * 7.5, y * 7.5, z * 7.5, 4);
    const ridgedMajor = mountainNoise.ridged(wx * 4.5, wy * 4.5, wz * 4.5, 5);
    const ridgedAncient = mountainNoise.ridged(wx * 2.8 + 11.4, wy * 2.8, wz * 2.8, 4);

    // 8-1. アイソスタシー基準高度（地球の二峰性高度分布：大陸棚→大陸斜面→深海平原）
    const dCoast = coastSignedKm[i];
    let h: number;
    let deepOceanMask = 0;
    if (dCoast >= 0) {
      // 大陸地殻内: 海岸付近は低平な沿岸平野〜大陸棚、内陸で +250〜+650m の安定クラトン台地
      const inlandFactor = 1 - Math.exp(-dCoast / 320);
      h = -110 + 520 * inlandFactor + broadFbm * 260 + fineFbm * 110;
      // 古期造山帯（ウラル・アパラチア型：大陸内陸の穏やかな山並み）
      const ancientMask = Math.max(0, ridgedAncient - 0.48) / 0.52;
      h += ancientMask * ancientMask * 1850 * inlandFactor;
    } else {
      // 海洋地殻: 大陸棚 (-110m -> -220m) から急峻な大陸斜面を経て深海平原 (-4400m) へ
      const distOut = -dCoast;
      const slopeT = 1 / (1 + Math.exp(-(distOut - 190) / 55));
      deepOceanMask = slopeT;
      h = -110 - 4250 * slopeT + broadFbm * 340 + fineFbm * 140;
    }

    // 境界沿いに一様な壁ができないよう、山塊と鞍部の濃淡を与える変調マスク
    const segmentMask = Math.max(
      0.22,
      Math.min(1.25, 0.72 + 0.55 * detailNoise.fbm(wx * 3.1 + 17.3, wy * 3.1, wz * 3.1, 3))
    );

    // 8-2. 大陸×大陸 衝突造山帯（ヒマラヤ・チベット高原型）
    const dColl = collisionField.distKm[i];
    if (dColl < 1200 && crustType[i] === 1) {
      const s = collisionField.stress[i];
      if (s > 0.05) {
        const plateau = Math.exp(-Math.pow(dColl / 540, 1.7));
        const peakBand = Math.exp(-Math.pow((dColl - 130) / 250, 2));
        h +=
          intensity *
          s *
          (2300 * plateau + (1900 + 4200 * ridgedMajor) * peakBand * segmentMask);
      }
    }

    // 8-3. 沈み込み上盤（アンデス型弧状山脈 / マリアナ・アリューシャン型点在火山島弧）
    const dSub = subductionField.distKm[i];
    if (dSub < 820) {
      const s = subductionField.stress[i];
      if (s > 0.05) {
        if (crustType[i] === 1) {
          // 大陸縁辺のアンデス型山脈（海溝からやや内陸にピーク、セグメント変調あり）
          const cordillera = Math.exp(-Math.pow((dSub - 190) / 220, 2));
          const backArc = Math.exp(-Math.pow(dSub / 520, 2));
          h +=
            intensity *
            s *
            ((1550 + 3600 * ridgedMajor) * cordillera * segmentMask + 650 * backArc);
        } else if (deepOceanMask > 0.25) {
          // 海洋×海洋の島弧: 深海の緩やかな弧（海面下 -2,200m 上限）+ 局所的に点在する小火山島のみ
          const arcBand = Math.exp(-Math.pow((dSub - 160) / 105, 2));
          const deepArcTarget = Math.min(-2200, h + intensity * s * 1300 * arcBand * deepOceanMask);
          h = Math.max(h, deepArcTarget);
          const volcanoPeak = mountainNoise.ridged(x * 13.0 + 4.1, y * 13.0, z * 13.0, 3);
          const islandSpike = Math.pow(Math.max(0, (volcanoPeak - 0.68) / 0.32), 2.4);
          h += intensity * s * 3600 * islandSpike * arcBand * deepOceanMask;
        }
      }
    }

    // 8-4. 沈み込み海溝（下盤の海洋側のみに形成される深い海溝）
    const dTrench = trenchField.distKm[i];
    if (dTrench < 340 && crustType[i] === 0) {
      const s = trenchField.stress[i];
      if (s > 0.05) {
        const trenchProfile = Math.exp(-Math.pow(dTrench / 110, 1.6));
        h -= intensity * Math.min(1.3, s) * 3800 * trenchProfile;
      }
    }

    // 8-5. 中央海嶺（プレート冷却則に従う幅広くなだらかな深海の高まり・海面下 -2,400m 上限）
    const dRidge = ridgeField.distKm[i];
    if (dRidge < 2300 && crustType[i] === 0 && deepOceanMask > 0.15) {
      const coolingCurve = 1 / (1 + Math.sqrt(dRidge / 520));
      const gentleCrest = Math.exp(-Math.pow(dRidge / 260, 2)) * (0.35 + 0.65 * ridgedMajor);
      const ridgeLift = (1350 * coolingCurve + 220 * gentleCrest) * deepOceanMask;
      const ridgeTarget = Math.min(-2400, h + ridgeLift);
      h = Math.max(h, ridgeTarget);
    }

    // 8-6. 大陸リフト帯（東アフリカ大地溝帯・紅海型）
    const dRift = riftField.distKm[i];
    if (dRift < 580 && crustType[i] === 1) {
      const s = riftField.stress[i];
      if (s > 0.05) {
        const trough = Math.exp(-Math.pow(dRift / 110, 2));
        const shoulder = Math.exp(-Math.pow((dRift - 240) / 120, 2));
        h += intensity * s * (-1550 * trough + (480 + 380 * ridgedMajor) * shoulder * segmentMask);
      }
    }

    // 8-7. ホットスポット火山列
    if (hotspotBoost[i] > 0) {
      h += hotspotBoost[i] * (0.75 + 0.35 * ridgedMajor);
    }

    // 8-8. 高山のソフト上限（+8,850m へ一律に張り付かず自然な最高峰レンジへ漸近させる）
    if (h > 4200) {
      h = 4200 + 4450 * Math.tanh((h - 4200) / 4800);
    }

    elevation[i] = h;
  }

  // 9. 海面基準を目標陸地比に自然収束させる（二峰性分布を壊さない緩やかなキャリブレーション）
  calibrateSeaLevel(elevation, params.targetLandRatio);

  // 10. 最終クランプと地殻統計集計
  const baseStats = finalizeAndComputeStats(
    elevation,
    crustType,
    plates,
    mesh.vertexCount,
    mesh.triangleCount
  );

  onProgress?.("地殻・標高モデル完了", 0.68);

  return {
    params,
    vertexCount: mesh.vertexCount,
    triangleCount: mesh.triangleCount,
    positions: mesh.positions,
    latitudes: mesh.latitudes,
    longitudes: mesh.longitudes,
    triangles: mesh.triangles,
    elevation,
    plateIds,
    crustType,
    boundaryType,
    boundaryStress,
    plateVelocity,
    plates,
    baseStats,
  };
}

function pickPlateSeeds(
  mesh: SphericalMesh,
  plateCount: number,
  rng: SeededRng
): number[] {
  const n = mesh.vertexCount;
  const { positions } = mesh;
  const seeds: number[] = [];
  seeds.push(rng.int(0, n - 1));

  // Mitchell's best-candidate に近い球面散布（均等すぎず偏りすぎない自然なプレート間隔）
  const candidatesPerSeed = 28;
  while (seeds.length < plateCount) {
    let bestCandidate = 0;
    let bestScore = -1;
    for (let c = 0; c < candidatesPerSeed; c++) {
      const idx = rng.int(0, n - 1);
      const x = positions[idx * 3];
      const y = positions[idx * 3 + 1];
      const z = positions[idx * 3 + 2];
      let minDist = Infinity;
      for (let s = 0; s < seeds.length; s++) {
        const si = seeds[s];
        const dot =
          x * positions[si * 3] +
          y * positions[si * 3 + 1] +
          z * positions[si * 3 + 2];
        const dist = Math.acos(Math.max(-1, Math.min(1, dot)));
        if (dist < minDist) minDist = dist;
      }
      // 少しの揺らぎを入れて地球の大小プレート混在を許す
      const score = minDist * rng.range(0.82, 1.18);
      if (score > bestScore) {
        bestScore = score;
        bestCandidate = idx;
      }
    }
    seeds.push(bestCandidate);
  }
  return seeds;
}

function growPlates(
  mesh: SphericalMesh,
  seeds: number[],
  growthSpeed: Float32Array,
  noise: SimplexNoise3D
): Uint8Array {
  const n = mesh.vertexCount;
  const { positions, neighborOffsets, neighbors } = mesh;
  const plateIds = new Uint8Array(n);
  plateIds.fill(255);
  const bestCost = new Float32Array(n);
  bestCost.fill(Infinity);
  const heap = new MinHeap(n);

  for (let p = 0; p < seeds.length; p++) {
    const v = seeds[p];
    plateIds[v] = p;
    bestCost[v] = 0;
    heap.push(0, v);
  }

  while (heap.size > 0) {
    const u = heap.pop();
    const p = plateIds[u];
    const baseCost = bestCost[u];
    const speed = growthSpeed[p];

    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      // ノイズで辺コストを歪ませ、プレート境界に自然な弧・うねりを与える
      const vx = positions[v * 3];
      const vy = positions[v * 3 + 1];
      const vz = positions[v * 3 + 2];
      const warp = 1 + 0.55 * noise.fbm(vx * 3.2, vy * 3.2, vz * 3.2, 3);
      const nextCost = baseCost + speed * Math.max(0.25, warp);
      if (nextCost < bestCost[v]) {
        bestCost[v] = nextCost;
        plateIds[v] = p;
        heap.push(nextCost, v);
      }
    }
  }

  return plateIds;
}

function smoothPlateIslands(mesh: SphericalMesh, plateIds: Uint8Array): void {
  const n = mesh.vertexCount;
  const { neighborOffsets, neighbors } = mesh;
  const next = new Uint8Array(plateIds);
  for (let i = 0; i < n; i++) {
    const self = plateIds[i];
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let sameCount = 0;
    let majorPlate = self;
    let majorCount = 0;
    for (let e = start; e < end; e++) {
      const nb = plateIds[neighbors[e]];
      if (nb === self) {
        sameCount++;
      } else {
        let c = 0;
        for (let k = start; k < end; k++) {
          if (plateIds[neighbors[k]] === nb) c++;
        }
        if (c > majorCount) {
          majorCount = c;
          majorPlate = nb;
        }
      }
    }
    if (sameCount <= 1 && majorCount >= 4) {
      next[i] = majorPlate;
    }
  }
  plateIds.set(next);
}

/**
 * 大陸プレート内にクラトン（大陸塊）＋受動的縁辺（縁海・海洋部）を形成する
 */
function generateCrustDistribution(
  mesh: SphericalMesh,
  plateIds: Uint8Array,
  plates: PlateInfo[],
  targetLandRatio: number,
  noise: SimplexNoise3D,
  rng: SeededRng
): Uint8Array {
  const n = mesh.vertexCount;
  const { positions } = mesh;
  const score = new Float32Array(n);

  // 各大陸プレートに 1〜2 個のクラトン核を配置
  const cratonOffsets: Array<[number, number, number]> = plates.map((p) => {
    const jitter = rng.unitVector3();
    const ox = p.center[0] + jitter[0] * 0.25;
    const oy = p.center[1] + jitter[1] * 0.25;
    const oz = p.center[2] + jitter[2] * 0.25;
    const len = Math.hypot(ox, oy, oz) || 1;
    return [ox / len, oy / len, oz / len];
  });

  // プレートごとの陸塊サイズ多様性
  const plateBias = plates.map((p) => {
    if (p.scale === "micro") {
      return p.crustType === "continental" ? rng.range(0.08, 0.44) : rng.range(-0.88, -0.45);
    }
    return p.crustType === "continental" ? rng.range(0.18, 0.52) : rng.range(-0.95, -0.62);
  });

  for (let i = 0; i < n; i++) {
    const p = plateIds[i];
    const plate = plates[p];
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];

    const c = cratonOffsets[p];
    const dot = x * c[0] + y * c[1] + z * c[2];
    const angDist = Math.acos(Math.max(-1, Math.min(1, dot)));

    // ドメインワーピング付きノイズで自然な海岸線の入り組みを作る
    const wx = x + 0.22 * noise.fbm(x * 1.9 + 4.2, y * 1.9, z * 1.9, 3);
    const wy = y + 0.22 * noise.fbm(x * 1.9, y * 1.9 + 7.1, z * 1.9, 3);
    const wz = z + 0.22 * noise.fbm(x * 1.9, y * 1.9, z * 1.9 + 2.8, 3);
    const shape = noise.fbm(wx * 2.1, wy * 2.1, wz * 2.1, 4);

    if (plate.crustType === "continental") {
      const radius = plate.scale === "micro" ? 0.35 : 0.85;
      const radialFalloff = Math.exp(-Math.pow(angDist / radius, 2));
      score[i] = plateBias[p] + (plate.scale === "micro" ? 0.42 : 0.58) * radialFalloff + 0.52 * shape;
    } else {
      score[i] = plateBias[p] + 0.42 * shape;
    }
  }

  // 大陸地殻（陸地 + 大陸棚）の目標比率に合わせてしきい値を決定
  const targetCrustRatio = Math.min(0.68, Math.max(0.22, targetLandRatio + 0.08));
  const sorted = Float32Array.from(score).sort();
  const thresholdIndex = Math.min(
    n - 1,
    Math.max(0, Math.floor(n * (1 - targetCrustRatio)))
  );
  const threshold = sorted[thresholdIndex];

  const crustType = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    crustType[i] = score[i] >= threshold ? 1 : 0;
  }

  // 1頂点だけのノイズ孤立点を軽く除去して自然な地殻境界にする
  const { neighborOffsets, neighbors } = mesh;
  const cleaned = new Uint8Array(crustType);
  for (let i = 0; i < n; i++) {
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    let contNb = 0;
    const deg = end - start;
    for (let e = start; e < end; e++) {
      contNb += crustType[neighbors[e]];
    }
    if (crustType[i] === 1 && contNb <= 1) cleaned[i] = 0;
    if (crustType[i] === 0 && contNb >= deg - 1) cleaned[i] = 1;
  }

  return cleaned;
}

/** 大陸地殻と海洋地殻の境界からの符号付き距離 (km) を Multi-source BFS で計算 */
function computeSignedCrustDistanceKm(
  mesh: SphericalMesh,
  crustType: Uint8Array,
  edgeKm: number
): Float32Array {
  const n = mesh.vertexCount;
  const { neighborOffsets, neighbors } = mesh;
  const distSteps = new Int32Array(n);
  distSteps.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let i = 0; i < n; i++) {
    const self = crustType[i];
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    for (let e = start; e < end; e++) {
      if (crustType[neighbors[e]] !== self) {
        distSteps[i] = 0;
        queue[tail++] = i;
        break;
      }
    }
  }

  while (head < tail) {
    const u = queue[head++];
    const nextStep = distSteps[u] + 1;
    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (distSteps[v] === -1) {
        distSteps[v] = nextStep;
        queue[tail++] = v;
      }
    }
  }

  const signedKm = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const km = (distSteps[i] < 0 ? 50 : distSteps[i] + 0.5) * edgeKm;
    signedKm[i] = crustType[i] === 1 ? km : -km;
  }
  return signedKm;
}

/** 特定の境界シード群からの球面距離 (km) と伝播応力を計算 */
function computeFeatureDistanceField(
  mesh: SphericalMesh,
  plateIds: Uint8Array,
  seeds: number[],
  seedStrength: number[],
  edgeKm: number,
  maxDistanceKm: number,
  stayWithinPlate: boolean
): { distKm: Float32Array; stress: Float32Array } {
  const n = mesh.vertexCount;
  const distKm = new Float32Array(n);
  distKm.fill(maxDistanceKm + 1000);
  const stress = new Float32Array(n);

  if (seeds.length === 0) {
    return { distKm, stress };
  }

  const maxSteps = Math.ceil(maxDistanceKm / edgeKm);
  const { neighborOffsets, neighbors } = mesh;
  const visitedStep = new Int32Array(n);
  visitedStep.fill(-1);
  const queue = new Int32Array(n);
  let head = 0;
  let tail = 0;

  for (let s = 0; s < seeds.length; s++) {
    const v = seeds[s];
    if (visitedStep[v] === -1) {
      visitedStep[v] = 0;
      distKm[v] = 0;
      stress[v] = seedStrength[s];
      queue[tail++] = v;
    } else if (seedStrength[s] > stress[v]) {
      stress[v] = seedStrength[s];
    }
  }

  while (head < tail) {
    const u = queue[head++];
    const step = visitedStep[u];
    if (step >= maxSteps) continue;
    const nextStep = step + 1;
    const nextKm = nextStep * edgeKm;
    const uPlate = plateIds[u];
    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (stayWithinPlate && plateIds[v] !== uPlate) continue;
      if (visitedStep[v] === -1) {
        visitedStep[v] = nextStep;
        distKm[v] = nextKm;
        stress[v] = stress[u];
        queue[tail++] = v;
      }
    }
  }

  return { distKm, stress };
}

/** 海洋プレート上にホットスポット火山列（ハワイ諸島型）を生成 */
function computeHotspots(
  mesh: SphericalMesh,
  crustType: Uint8Array,
  plateVelocity: Float32Array,
  rng: SeededRng
): Float32Array {
  const n = mesh.vertexCount;
  const { positions } = mesh;
  const boost = new Float32Array(n);

  const hotspotCount = rng.int(4, 7);
  const plumes: Array<{ x: number; y: number; z: number; radiusRad: number; height: number }> = [];

  for (let h = 0; h < hotspotCount; h++) {
    // 海洋地殻上の頂点をランダムに選ぶ
    let seedIdx = -1;
    for (let tries = 0; tries < 40; tries++) {
      const idx = rng.int(0, n - 1);
      if (crustType[idx] === 0) {
        seedIdx = idx;
        break;
      }
    }
    if (seedIdx === -1) continue;

    let px = positions[seedIdx * 3];
    let py = positions[seedIdx * 3 + 1];
    let pz = positions[seedIdx * 3 + 2];
    let vx = plateVelocity[seedIdx * 3];
    let vy = plateVelocity[seedIdx * 3 + 1];
    let vz = plateVelocity[seedIdx * 3 + 2];
    const vLen = Math.hypot(vx, vy, vz);
    if (vLen < 0.05) continue;
    vx /= vLen;
    vy /= vLen;
    vz /= vLen;

    // プレート移動方向に沿って 5〜7 個の火山島〜海山列を配置
    const chainLen = rng.int(5, 7);
    const stepRad = rng.range(0.025, 0.042);
    for (let k = 0; k < chainLen; k++) {
      const ageFactor = Math.exp(-k * 0.28);
      plumes.push({
        x: px,
        y: py,
        z: pz,
        radiusRad: rng.range(0.022, 0.036) * (0.7 + 0.3 * ageFactor),
        height: rng.range(4300, 5800) * ageFactor,
      });
      // 球面上で速度方向へ一歩進める
      const nx = px + vx * stepRad;
      const ny = py + vy * stepRad;
      const nz = pz + vz * stepRad;
      const inv = 1 / Math.hypot(nx, ny, nz);
      px = nx * inv;
      py = ny * inv;
      pz = nz * inv;
    }
  }

  for (let i = 0; i < n; i++) {
    if (crustType[i] !== 0) continue;
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    let add = 0;
    for (let p = 0; p < plumes.length; p++) {
      const pl = plumes[p];
      const dot = x * pl.x + y * pl.y + z * pl.z;
      if (dot < 0.96) continue;
      const dist = Math.acos(Math.min(1, dot));
      if (dist < pl.radiusRad * 2.6) {
        const g = Math.exp(-Math.pow(dist / pl.radiusRad, 2));
        add = Math.max(add, pl.height * g);
      }
    }
    boost[i] = add;
  }

  return boost;
}

/**
 * 陸地比率を targetLandRatio 付近へ自然収束させる。
 * 大陸棚の自然な段差を壊さないようシフト幅に上限を設ける。
 */
function calibrateSeaLevel(elevation: Float32Array, targetLandRatio: number): void {
  const n = elevation.length;
  const sorted = Float32Array.from(elevation).sort();
  const targetIdx = Math.min(
    n - 1,
    Math.max(0, Math.floor(n * (1 - targetLandRatio)))
  );
  const rawShift = -sorted[targetIdx];
  // 過度に海面を動かしすぎないよう ±900m 以内に制限
  const clampedShift = Math.max(-900, Math.min(900, rawShift));
  for (let i = 0; i < n; i++) {
    elevation[i] += clampedShift;
  }
}

function finalizeAndComputeStats(
  elevation: Float32Array,
  _crustType: Uint8Array,
  plates: PlateInfo[],
  vertexCount: number,
  triangleCount: number
): TectonicsBaseStats {
  let landCount = 0;
  let shelfCount = 0;
  let minElev = Infinity;
  let maxElev = -Infinity;
  let landSum = 0;
  let oceanSum = 0;
  let oceanCount = 0;

  for (let i = 0; i < vertexCount; i++) {
    const h = Math.max(-11000, Math.min(8850, elevation[i]));
    elevation[i] = h;
    if (h < minElev) minElev = h;
    if (h > maxElev) maxElev = h;
    if (h >= 0) {
      landCount++;
      landSum += h;
    } else {
      oceanCount++;
      oceanSum += h;
      if (h >= -250) {
        shelfCount++;
      }
    }
  }

  let majorPlateCount = 0;
  let microPlateCount = 0;
  let continentalPlateCount = 0;
  let oceanicPlateCount = 0;
  for (const p of plates) {
    if (p.vertexCount === 0) continue;
    if (p.scale === "major") majorPlateCount++;
    else microPlateCount++;
    if (p.crustType === "continental") continentalPlateCount++;
    else oceanicPlateCount++;
  }

  return {
    vertexCount,
    triangleCount,
    landRatio: landCount / vertexCount,
    oceanRatio: oceanCount / vertexCount,
    shelfRatio: shelfCount / vertexCount,
    minElevationMeters: Math.round(minElev),
    maxElevationMeters: Math.round(maxElev),
    meanLandElevationMeters: landCount > 0 ? Math.round(landSum / landCount) : 0,
    meanOceanDepthMeters: oceanCount > 0 ? Math.round(oceanSum / oceanCount) : 0,
    majorPlateCount,
    microPlateCount,
    continentalPlateCount,
    oceanicPlateCount,
  };
}

/**
 * 主要プレート同士の境界沿い（合間）に、限定半径の小規模（マイクロ）プレートを切り出す。
 * 戻り値は各マイクロプレートの親主要プレート ID 配列。
 */
function carveMicroPlates(
  mesh: SphericalMesh,
  plateIds: Uint8Array,
  majorSeeds: number[],
  majorCount: number,
  microCount: number,
  edgeKm: number,
  noise: SimplexNoise3D,
  rng: SeededRng
): number[] {
  if (microCount <= 0) return [];
  const n = mesh.vertexCount;
  const { positions, neighborOffsets, neighbors } = mesh;

  // 主要プレートのシード近傍は保護して主要プレート消滅を防ぐ
  const protectedVertex = new Uint8Array(n);
  for (let s = 0; s < majorSeeds.length; s++) {
    const v = majorSeeds[s];
    protectedVertex[v] = 1;
    for (let e = neighborOffsets[v]; e < neighborOffsets[v + 1]; e++) {
      protectedVertex[neighbors[e]] = 1;
    }
  }

  // 主要プレート同士の境界頂点を収集
  const boundaryVertices: number[] = [];
  for (let i = 0; i < n; i++) {
    if (protectedVertex[i]) continue;
    const pi = plateIds[i];
    const start = neighborOffsets[i];
    const end = neighborOffsets[i + 1];
    for (let e = start; e < end; e++) {
      if (plateIds[neighbors[e]] !== pi) {
        boundaryVertices.push(i);
        break;
      }
    }
  }
  if (boundaryVertices.length === 0) return [];

  // 境界頂点群から適度な間隔を保ちながらマイクロプレートのシードを選定
  const microSeeds: number[] = [];
  const parentMajorIds: number[] = [];
  const maxSeeds = Math.min(microCount, boundaryVertices.length);

  const firstIdx = boundaryVertices[rng.int(0, boundaryVertices.length - 1)];
  microSeeds.push(firstIdx);
  parentMajorIds.push(plateIds[firstIdx]);

  const candidatesPerMicro = 36;
  while (microSeeds.length < maxSeeds) {
    let bestCand = -1;
    let bestScore = -1;
    for (let c = 0; c < candidatesPerMicro; c++) {
      const idx = boundaryVertices[rng.int(0, boundaryVertices.length - 1)];
      const x = positions[idx * 3];
      const y = positions[idx * 3 + 1];
      const z = positions[idx * 3 + 2];
      let minDist = Infinity;
      for (let s = 0; s < microSeeds.length; s++) {
        const si = microSeeds[s];
        const dot =
          x * positions[si * 3] +
          y * positions[si * 3 + 1] +
          z * positions[si * 3 + 2];
        const dist = Math.acos(Math.max(-1, Math.min(1, dot)));
        if (dist < minDist) minDist = dist;
      }
      const score = minDist * rng.range(0.84, 1.16);
      if (score > bestScore) {
        bestScore = score;
        bestCand = idx;
      }
    }
    if (bestCand < 0) break;
    microSeeds.push(bestCand);
    parentMajorIds.push(plateIds[bestCand]);
  }

  // 各マイクロプレートを実距離 300〜680km 程度の限定半径で同時成長させて切り出す
  const actualCount = microSeeds.length;
  const maxRadiusKm = new Float32Array(actualCount);
  for (let m = 0; m < actualCount; m++) {
    maxRadiusKm[m] = rng.range(280, 680);
  }

  const bestKm = new Float32Array(n);
  bestKm.fill(Infinity);
  const heap = new MinHeap(actualCount * 64);

  for (let m = 0; m < actualCount; m++) {
    const v = microSeeds[m];
    const pid = majorCount + m;
    plateIds[v] = pid;
    bestKm[v] = 0;
    heap.push(0, v);
  }

  while (heap.size > 0) {
    const u = heap.pop();
    const pid = plateIds[u];
    const mIdx = pid - majorCount;
    if (mIdx < 0 || mIdx >= actualCount) continue;
    const baseKm = bestKm[u];
    const limitKm = maxRadiusKm[mIdx];

    const start = neighborOffsets[u];
    const end = neighborOffsets[u + 1];
    for (let e = start; e < end; e++) {
      const v = neighbors[e];
      if (protectedVertex[v]) continue;
      const vx = positions[v * 3];
      const vy = positions[v * 3 + 1];
      const vz = positions[v * 3 + 2];
      const warp = 1 + 0.5 * noise.fbm(vx * 5.2, vy * 5.2, vz * 5.2, 2);
      const nextKm = baseKm + edgeKm * Math.max(0.35, warp);
      if (nextKm <= limitKm && nextKm < bestKm[v]) {
        bestKm[v] = nextKm;
        plateIds[v] = pid;
        heap.push(nextKm, v);
      }
    }
  }

  return parentMajorIds;
}

/** 黄金角ベースの多様な色生成（40〜60 枚の小規模プレートを識別しやすくする） */
function microPlateColor(index: number): [number, number, number] {
  const hue = (index * 137.508 + 23) % 360;
  const sat = 0.52 + ((index % 3) * 0.08);
  const light = 0.58 + (((index >> 1) % 3) - 1) * 0.06;
  return hslToRgb(hue / 360, sat, light);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue2rgb = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(hue2rgb(h + 1 / 3) * 255),
    Math.round(hue2rgb(h) * 255),
    Math.round(hue2rgb(h - 1 / 3) * 255),
  ];
}

import type { SphericalMesh } from "./types";

const PHI = (1 + Math.sqrt(5)) / 2;

const BASE_VERTICES: ReadonlyArray<[number, number, number]> = [
  [-1, PHI, 0],
  [1, PHI, 0],
  [-1, -PHI, 0],
  [1, -PHI, 0],
  [0, -1, PHI],
  [0, 1, PHI],
  [0, -1, -PHI],
  [0, 1, -PHI],
  [PHI, 0, -1],
  [PHI, 0, 1],
  [-PHI, 0, -1],
  [-PHI, 0, 1],
];

const BASE_FACES: ReadonlyArray<[number, number, number]> = [
  [0, 11, 5],
  [0, 5, 1],
  [0, 1, 7],
  [0, 7, 10],
  [0, 10, 11],
  [1, 5, 9],
  [5, 11, 4],
  [11, 10, 2],
  [10, 7, 6],
  [7, 1, 8],
  [3, 9, 4],
  [3, 4, 2],
  [3, 2, 6],
  [3, 6, 8],
  [3, 8, 9],
  [4, 9, 5],
  [2, 4, 11],
  [6, 2, 10],
  [8, 6, 7],
  [9, 8, 1],
];

/**
 * 正二十面体を再帰的に細分割した球面メッシュを生成する。
 * subdivision=5 -> 10,242 頂点 / 20,480 三角形
 * subdivision=6 -> 40,962 頂点 / 81,920 三角形
 */
export function createIcosphereMesh(subdivision: number): SphericalMesh {
  const verts: number[] = [];
  for (const [x, y, z] of BASE_VERTICES) {
    const invLen = 1 / Math.hypot(x, y, z);
    verts.push(x * invLen, y * invLen, z * invLen);
  }

  let faces = new Uint32Array(BASE_FACES.length * 3);
  for (let i = 0; i < BASE_FACES.length; i++) {
    faces[i * 3] = BASE_FACES[i][0];
    faces[i * 3 + 1] = BASE_FACES[i][1];
    faces[i * 3 + 2] = BASE_FACES[i][2];
  }

  for (let level = 0; level < subdivision; level++) {
    const midpointCache = new Map<number, number>();
    const faceCount = faces.length / 3;
    const nextFaces = new Uint32Array(faceCount * 4 * 3);
    let writeIdx = 0;

    const getMidpoint = (i1: number, i2: number): number => {
      const a = i1 < i2 ? i1 : i2;
      const b = i1 < i2 ? i2 : i1;
      // 頂点数は最大数十万程度なので a * 1048576 + b で安全に一意キー化 (53bit整数内)
      const key = a * 1048576 + b;
      const existing = midpointCache.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const x = (verts[a * 3] + verts[b * 3]) * 0.5;
      const y = (verts[a * 3 + 1] + verts[b * 3 + 1]) * 0.5;
      const z = (verts[a * 3 + 2] + verts[b * 3 + 2]) * 0.5;
      const invLen = 1 / Math.hypot(x, y, z);
      const newIndex = verts.length / 3;
      verts.push(x * invLen, y * invLen, z * invLen);
      midpointCache.set(key, newIndex);
      return newIndex;
    };

    for (let f = 0; f < faceCount; f++) {
      const a = faces[f * 3];
      const b = faces[f * 3 + 1];
      const c = faces[f * 3 + 2];

      const ab = getMidpoint(a, b);
      const bc = getMidpoint(b, c);
      const ca = getMidpoint(c, a);

      nextFaces[writeIdx++] = a;
      nextFaces[writeIdx++] = ab;
      nextFaces[writeIdx++] = ca;

      nextFaces[writeIdx++] = b;
      nextFaces[writeIdx++] = bc;
      nextFaces[writeIdx++] = ab;

      nextFaces[writeIdx++] = c;
      nextFaces[writeIdx++] = ca;
      nextFaces[writeIdx++] = bc;

      nextFaces[writeIdx++] = ab;
      nextFaces[writeIdx++] = bc;
      nextFaces[writeIdx++] = ca;
    }

    faces = nextFaces;
  }

  const vertexCount = verts.length / 3;
  const triangleCount = faces.length / 3;
  const positions = new Float32Array(verts);
  const latitudes = new Float32Array(vertexCount);
  const longitudes = new Float32Array(vertexCount);

  for (let i = 0; i < vertexCount; i++) {
    const x = positions[i * 3];
    const y = positions[i * 3 + 1];
    const z = positions[i * 3 + 2];
    latitudes[i] = Math.asin(Math.max(-1, Math.min(1, y)));
    longitudes[i] = Math.atan2(z, x);
  }

  // 各頂点の隣接頂点リストを CSR 形式で構築 (正二十面体細分割なので最大次数 6)
  const degree = new Uint8Array(vertexCount);
  const tempAdj = new Int32Array(vertexCount * 6);
  tempAdj.fill(-1);

  const addEdge = (u: number, v: number) => {
    const base = u * 6;
    const deg = degree[u];
    for (let k = 0; k < deg; k++) {
      if (tempAdj[base + k] === v) return;
    }
    tempAdj[base + deg] = v;
    degree[u] = deg + 1;
  };

  for (let f = 0; f < triangleCount; f++) {
    const a = faces[f * 3];
    const b = faces[f * 3 + 1];
    const c = faces[f * 3 + 2];
    addEdge(a, b);
    addEdge(b, a);
    addEdge(b, c);
    addEdge(c, b);
    addEdge(c, a);
    addEdge(a, c);
  }

  const neighborOffsets = new Uint32Array(vertexCount + 1);
  let totalEdges = 0;
  for (let i = 0; i < vertexCount; i++) {
    neighborOffsets[i] = totalEdges;
    totalEdges += degree[i];
  }
  neighborOffsets[vertexCount] = totalEdges;

  const neighbors = new Uint32Array(totalEdges);
  let edgeLengthSum = 0;
  for (let i = 0; i < vertexCount; i++) {
    const srcBase = i * 6;
    const dstBase = neighborOffsets[i];
    const deg = degree[i];
    const ix = positions[i * 3];
    const iy = positions[i * 3 + 1];
    const iz = positions[i * 3 + 2];
    for (let k = 0; k < deg; k++) {
      const nb = tempAdj[srcBase + k];
      neighbors[dstBase + k] = nb;
      const dot =
        ix * positions[nb * 3] +
        iy * positions[nb * 3 + 1] +
        iz * positions[nb * 3 + 2];
      edgeLengthSum += Math.acos(Math.max(-1, Math.min(1, dot)));
    }
  }

  const meanEdgeLengthRad = edgeLengthSum / totalEdges;

  return {
    vertexCount,
    triangleCount,
    positions,
    latitudes,
    longitudes,
    triangles: faces,
    neighborOffsets,
    neighbors,
    meanEdgeLengthRad,
  };
}

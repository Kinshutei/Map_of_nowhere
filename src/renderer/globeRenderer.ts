/**
 * 2D 正距円筒図法キャンバスをそのままテクスチャとして球体に投影する軽量 WebGL 3D 地球儀レンダラー。
 * 外部ライブラリ非依存で、輪郭の欠けや日付変更線シームのない滑らかな地球儀表示と
 * 画面座標 -> (緯度, 経度) の厳密な逆算（地点インスペクタ用）を提供する。
 */

export interface GlobeViewState {
  /** 正面に向けている経度 (rad, -PI..PI) */
  centerLon: number;
  /** 正面に向けている緯度 (rad, -PI/2..PI/2) */
  centerLat: number;
  /** ズーム倍率 (0.75..2.8, 既定 1.0) */
  zoom: number;
}

export const DEFAULT_GLOBE_VIEW: GlobeViewState = {
  centerLon: 0,
  centerLat: 0.32, // 北半球が少し見やすい約 18°N 起点
  zoom: 1.0,
};

const VERTEX_SHADER_SRC = `
attribute vec2 aPos;
varying vec2 vNdc;
void main() {
  vNdc = aPos;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `
precision highp float;

varying vec2 vNdc;

uniform sampler2D uMapTex;
uniform float uAspect;
uniform float uCenterLon;
uniform float uCenterLat;
uniform float uZoom;

const float PI = 3.14159265358979323846;
const float TWO_PI = 6.28318530717958647692;
const float HALF_PI = 1.57079632679489661923;

void main() {
  // 画面短辺を基準に半径 0.88 * uZoom の球体空間へマップ
  vec2 p = vec2(vNdc.x * uAspect, vNdc.y) / (0.88 * uZoom);
  float r2 = dot(p, p);

  // 背景の宇宙グラデーション + 大気ハロー
  float dist = sqrt(r2);
  vec3 spaceBg = mix(vec3(0.020, 0.036, 0.072), vec3(0.008, 0.014, 0.030), clamp(dist * 0.55, 0.0, 1.0));
  float outerHalo = exp(-max(0.0, dist - 1.0) * 14.0) * 0.38;
  vec3 haloColor = vec3(0.28, 0.58, 0.96) * outerHalo;

  if (r2 > 1.0) {
    gl_FragColor = vec4(spaceBg + haloColor, 1.0);
    return;
  }

  float pz = sqrt(max(0.0, 1.0 - r2));
  vec3 pCam = vec3(p.x, p.y, pz);

  // カメラ空間 -> 地球ローカル座標系への回転
  float cLat = cos(uCenterLat);
  float sLat = sin(uCenterLat);
  vec3 p1 = vec3(
    pCam.x,
    pCam.y * cLat + pCam.z * sLat,
    -pCam.y * sLat + pCam.z * cLat
  );

  float cLon = cos(uCenterLon);
  float sLon = sin(uCenterLon);
  vec3 pWorld = vec3(
    p1.x * cLon + p1.z * sLon,
    p1.y,
    -p1.x * sLon + p1.z * cLon
  );

  // 地球ローカル座標 -> (lat, lon) -> 正距円筒 UV
  float lat = asin(clamp(pWorld.y, -1.0, 1.0));
  float lon = atan(pWorld.x, pWorld.z);
  float u = (lon + PI) / TWO_PI;
  float v = (HALF_PI - lat) / PI;

  vec3 texColor = texture2D(uMapTex, vec2(u, v)).rgb;

  // どの角度でも地形が読みやすい柔らかな地球儀ライティング + 大気リムライト
  vec3 lightDir = normalize(vec3(-0.38, 0.34, 0.86));
  float ndl = max(0.0, dot(pCam, lightDir));
  float lighting = 0.44 + 0.62 * ndl;
  float rim = pow(1.0 - pz, 3.0);
  vec3 color = texColor * lighting + vec3(0.24, 0.54, 0.96) * rim * 0.32;

  // 赤道 (lat = 0, pWorld.y = 0) の赤い線
  float eqHalfWidth = 0.0042 / uZoom;
  float eqFeather = 0.0028 / uZoom;
  float eqAlpha = (1.0 - smoothstep(eqHalfWidth, eqHalfWidth + eqFeather, abs(pWorld.y))) * 0.88;
  color = mix(color, vec3(0.96, 0.24, 0.24), eqAlpha);

  // 球体エッジの滑らかなアンチエイリアス
  float edgeAlpha = smoothstep(1.0, 0.992, dist);
  vec3 finalColor = mix(spaceBg + haloColor, color, edgeAlpha);
  gl_FragColor = vec4(finalColor, 1.0);
}
`;

export class GlobeRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext | WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly texture: WebGLTexture;
  private readonly uAspect: WebGLUniformLocation;
  private readonly uCenterLon: WebGLUniformLocation;
  private readonly uCenterLat: WebGLUniformLocation;
  private readonly uZoom: WebGLUniformLocation;
  private readonly vertexBuffer: WebGLBuffer;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const contextOpts: WebGLContextAttributes = {
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true,
    };
    const gl2 = canvas.getContext("webgl2", contextOpts);
    const gl = gl2 ?? canvas.getContext("webgl", contextOpts);
    if (!gl) {
      throw new Error("WebGL が利用できないため 3D 地球儀を表示できません。");
    }
    const isWebGL2 = Boolean(gl2);
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    const program = gl.createProgram();
    if (!program) {
      throw new Error("WebGL プログラムの作成に失敗しました。");
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || "link error";
      throw new Error(`WebGL シェーダーリンクエラー: ${log}`);
    }
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    this.program = program;

    const buffer = gl.createBuffer();
    if (!buffer) throw new Error("WebGL バッファの作成に失敗しました。");
    this.vertexBuffer = buffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const aPos = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const texture = gl.createTexture();
    if (!texture) throw new Error("WebGL テクスチャの作成に失敗しました。");
    this.texture = texture;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    // WebGL 2 は NPOT テクスチャでも REPEAT 対応。WebGL 1 では NPOT 制約により CLAMP_TO_EDGE が必須
    gl.texParameteri(
      gl.TEXTURE_2D,
      gl.TEXTURE_WRAP_S,
      isWebGL2 ? gl.REPEAT : gl.CLAMP_TO_EDGE
    );
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.uAspect = mustUniform(gl, program, "uAspect");
    this.uCenterLon = mustUniform(gl, program, "uCenterLon");
    this.uCenterLat = mustUniform(gl, program, "uCenterLat");
    this.uZoom = mustUniform(gl, program, "uZoom");
    const uMapTex = mustUniform(gl, program, "uMapTex");
    gl.useProgram(program);
    gl.uniform1i(uMapTex, 0);
  }

  uploadTexture(sourceCanvas: HTMLCanvasElement): void {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      sourceCanvas
    );
  }

  render(view: GlobeViewState): void {
    const gl = this.gl;
    const width = this.canvas.width;
    const height = this.canvas.height;
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.program);
    gl.uniform1f(this.uAspect, width / height);
    gl.uniform1f(this.uCenterLon, view.centerLon);
    gl.uniform1f(this.uCenterLat, view.centerLat);
    gl.uniform1f(this.uZoom, view.zoom);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteBuffer(this.vertexBuffer);
    gl.deleteProgram(this.program);
  }
}

/**
 * 3D 地球儀キャンバス上の正規化座標 (normX, normY in [0,1]) から
 * 2D 正距円筒テクスチャ上の正規化座標 (u, v in [0,1]) を逆算する。
 * 球体の外（宇宙空間）の場合は null を返す。
 */
export function pickGlobeNormalizedCoord(
  normX: number,
  normY: number,
  aspect: number,
  view: GlobeViewState
): { normX: number; normY: number } | null {
  const ndcX = normX * 2 - 1;
  const ndcY = 1 - normY * 2;

  const px = (ndcX * aspect) / (0.88 * view.zoom);
  const py = ndcY / (0.88 * view.zoom);
  const r2 = px * px + py * py;
  if (r2 > 1) return null;

  const pz = Math.sqrt(Math.max(0, 1 - r2));

  const cLat = Math.cos(view.centerLat);
  const sLat = Math.sin(view.centerLat);
  const x1 = px;
  const y1 = py * cLat + pz * sLat;
  const z1 = -py * sLat + pz * cLat;

  const cLon = Math.cos(view.centerLon);
  const sLon = Math.sin(view.centerLon);
  const xw = x1 * cLon + z1 * sLon;
  const yw = y1;
  const zw = -x1 * sLon + z1 * cLon;

  const lat = Math.asin(Math.max(-1, Math.min(1, yw)));
  const lon = Math.atan2(xw, zw);

  return {
    normX: (lon + Math.PI) / (Math.PI * 2),
    normY: (Math.PI * 0.5 - lat) / Math.PI,
  };
}

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("WebGL シェーダーの作成に失敗しました。");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "compile error";
    gl.deleteShader(shader);
    throw new Error(`WebGL シェーダーコンパイルエラー: ${log}`);
  }
  return shader;
}

function mustUniform(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  program: WebGLProgram,
  name: string
): WebGLUniformLocation {
  const loc = gl.getUniformLocation(program, name);
  if (!loc) throw new Error(`Uniform "${name}" が見つかりません。`);
  return loc;
}

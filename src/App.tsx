import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_TECTONICS_PARAMS,
  type TectonicsParams,
  type WorldTectonicsData,
} from "./simulation";
import {
  bakeEquirectangularGrid,
  inspectMapPoint,
  renderMapToCanvas,
  type BakedMapGrid,
  type MapLayer,
  type PointInspection,
} from "./renderer/mapRenderer";
import {
  DEFAULT_GLOBE_VIEW,
  GlobeRenderer,
  pickGlobeNormalizedCoord,
  type GlobeViewState,
} from "./renderer/globeRenderer";
import type {
  WorkerGenerateRequest,
  WorkerResponseMessage,
} from "./worker/simulationWorker";

const MAP_WIDTH = 1200;
const MAP_HEIGHT = 600;
const GLOBE_SIZE = 800;

type ViewMode = "2d" | "3d";

const LAYER_OPTIONS: ReadonlyArray<{ id: MapLayer; label: string }> = [
  { id: "terrain", label: "自然地形" },
  { id: "elevation", label: "標高分布" },
  { id: "plates", label: "プレート・運動" },
  { id: "crust", label: "地殻構造" },
  { id: "temperature", label: "年平均気温" },
  { id: "precipitation", label: "年降水量" },
  { id: "currents", label: "風・海流" },
  { id: "hydrology", label: "水系・流域" },
];

function createRandomSeed(): string {
  const num = Math.floor(1000 + Math.random() * 9000);
  const tag = Math.random().toString(36).slice(2, 5);
  return `earth-${num}-${tag}`;
}

function wrapAngleRad(rad: number): number {
  let a = (rad + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

export function App() {
  const [params, setParams] = useState<TectonicsParams>(DEFAULT_TECTONICS_PARAMS);
  const [viewMode, setViewMode] = useState<ViewMode>("2d");
  const [layer, setLayer] = useState<MapLayer>("terrain");
  const [showGraticule, setShowGraticule] = useState(true);
  const [showHydrology, setShowHydrology] = useState(true);
  const [globeView, setGlobeView] = useState<GlobeViewState>(DEFAULT_GLOBE_VIEW);
  const [isDraggingGlobe, setIsDraggingGlobe] = useState(false);

  const [world, setWorld] = useState<WorldTectonicsData | null>(null);
  const [grid, setGrid] = useState<BakedMapGrid | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [progressStage, setProgressStage] = useState("待機中");
  const [progressValue, setProgressValue] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [inspection, setInspection] = useState<PointInspection | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const mapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeRendererRef = useRef<GlobeRenderer | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  const runSimulation = useCallback((nextParams: TectonicsParams) => {
    if (!workerRef.current) return;
    const requestId = ++requestIdRef.current;
    setIsGenerating(true);
    setErrorMessage(null);
    setProgressStage("シミュレーションを開始中");
    setProgressValue(0.02);

    const req: WorkerGenerateRequest = {
      type: "generate",
      requestId,
      params: nextParams,
    };
    workerRef.current.postMessage(req);
  }, []);

  useEffect(() => {
    const worker = new Worker(
      new URL("./worker/simulationWorker.ts", import.meta.url),
      { type: "module" }
    );
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<WorkerResponseMessage>) => {
      const msg = event.data;
      if (msg.requestId !== requestIdRef.current) return;

      if (msg.type === "progress") {
        setProgressStage(msg.stage);
        setProgressValue(msg.progress);
      } else if (msg.type === "result") {
        setProgressStage("地図を投影描画中");
        setProgressValue(0.98);
        const baked = bakeEquirectangularGrid(msg.data, MAP_WIDTH, MAP_HEIGHT);
        setWorld(msg.data);
        setGrid(baked);
        setIsGenerating(false);
        setProgressStage("完了");
        setProgressValue(1);
      } else if (msg.type === "error") {
        setErrorMessage(msg.message);
        setIsGenerating(false);
      }
    };

    worker.onerror = (err) => {
      setErrorMessage(err.message || "Web Worker 実行中にエラーが発生しました。");
      setIsGenerating(false);
    };

    runSimulation(DEFAULT_TECTONICS_PARAMS);

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, [runSimulation]);

  // WebGL 3D 地球儀レンダラーを初期化
  useEffect(() => {
    if (!globeCanvasRef.current) return;
    try {
      const renderer = new GlobeRenderer(globeCanvasRef.current);
      globeRendererRef.current = renderer;
      return () => {
        renderer.dispose();
        globeRendererRef.current = null;
      };
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "WebGL の初期化に失敗しました。"
      );
      return undefined;
    }
  }, []);

  // 2D 地図キャンバスを描画し、そのまま 3D 地球儀テクスチャへ同期
  useEffect(() => {
    if (!mapCanvasRef.current || !world || !grid) return;
    renderMapToCanvas(
      mapCanvasRef.current,
      world,
      grid,
      layer,
      showGraticule,
      showHydrology
    );
    if (globeRendererRef.current) {
      globeRendererRef.current.uploadTexture(mapCanvasRef.current);
      if (viewMode === "3d") {
        globeRendererRef.current.render(globeView);
      }
    }
  }, [world, grid, layer, showGraticule, showHydrology, viewMode, globeView]);

  // 3D 地球儀の視点変更時に再描画
  useEffect(() => {
    if (viewMode !== "3d" || !globeRendererRef.current || !world) return;
    globeRendererRef.current.render(globeView);
  }, [viewMode, globeView, world]);

  // 3D 地球儀のホイールズーム（ページスクロールを防止するため non-passive で登録）
  useEffect(() => {
    const canvas = globeCanvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      if (viewMode !== "3d") return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      setGlobeView((prev) => ({
        ...prev,
        zoom: Math.max(0.75, Math.min(2.8, prev.zoom * factor)),
      }));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [viewMode]);

  const handleGenerate = () => {
    runSimulation(params);
  };

  const handleRandomSeed = () => {
    const nextParams = { ...params, seed: createRandomSeed() };
    setParams(nextParams);
    runSimulation(nextParams);
  };

  const handleMapMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!world || !grid || !mapCanvasRef.current) return;
    const rect = mapCanvasRef.current.getBoundingClientRect();
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;
    setInspection(inspectMapPoint(world, grid, normX, normY));
  };

  const handleGlobePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!globeCanvasRef.current) return;
    globeCanvasRef.current.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
    };
    setIsDraggingGlobe(true);
  };

  const handleGlobePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = globeCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();

    if (dragStateRef.current && dragStateRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - dragStateRef.current.lastX;
      const dy = e.clientY - dragStateRef.current.lastY;
      dragStateRef.current.lastX = e.clientX;
      dragStateRef.current.lastY = e.clientY;

      setGlobeView((prev) => {
        const radPerPx = 2.4 / (Math.min(rect.width, rect.height) * prev.zoom);
        const nextLon = wrapAngleRad(prev.centerLon - dx * radPerPx);
        const nextLat = Math.max(
          -Math.PI * 0.495,
          Math.min(Math.PI * 0.495, prev.centerLat + dy * radPerPx)
        );
        return { ...prev, centerLon: nextLon, centerLat: nextLat };
      });
      return;
    }

    if (!world || !grid) return;
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;
    const hit = pickGlobeNormalizedCoord(
      normX,
      normY,
      canvas.width / canvas.height,
      globeView
    );
    if (hit) {
      setInspection(inspectMapPoint(world, grid, hit.normX, hit.normY));
    } else {
      setInspection(null);
    }
  };

  const handleGlobePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragStateRef.current && dragStateRef.current.pointerId === e.pointerId) {
      globeCanvasRef.current?.releasePointerCapture(e.pointerId);
      dragStateRef.current = null;
      setIsDraggingGlobe(false);
    }
  };

  const stats = world?.stats;

  return (
    <div className="workspace">
      <aside className="sidebar">
        <header className="brand">
          <h1>Map of Nowhere</h1>
          <p className="subtitle">フェーズ 3: 地殻・気候・水力侵食・河川網モデル</p>
        </header>

        <section className="panel">
          <h2>世界シード</h2>
          <div className="seed-row">
            <input
              type="text"
              value={params.seed}
              onChange={(e) => setParams({ ...params, seed: e.target.value })}
              aria-label="世界シード"
            />
            <button
              type="button"
              className="btn-secondary"
              onClick={handleRandomSeed}
              disabled={isGenerating}
            >
              ランダム
            </button>
          </div>
          <button
            type="button"
            className="btn-primary"
            onClick={handleGenerate}
            disabled={isGenerating}
          >
            {isGenerating ? "生成中..." : "この条件で世界を生成"}
          </button>
        </section>

        <section className="panel">
          <h2>表示形式・レイヤー</h2>
          <div className="mode-toggle" role="group" aria-label="表示形式切替">
            <button
              type="button"
              className={viewMode === "2d" ? "mode-btn active" : "mode-btn"}
              onClick={() => {
                setViewMode("2d");
                setInspection(null);
              }}
            >
              平面 (2D)
            </button>
            <button
              type="button"
              className={viewMode === "3d" ? "mode-btn active" : "mode-btn"}
              onClick={() => {
                setViewMode("3d");
                setInspection(null);
              }}
            >
              球体 (3D)
            </button>
          </div>

          <div className="layer-grid">
            {LAYER_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={layer === opt.id ? "layer-btn active" : "layer-btn"}
                onClick={() => setLayer(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={showHydrology}
              onChange={(e) => setShowHydrology(e.target.checked)}
            />
            <span>自然地形に河川・湖沼を表示</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={showGraticule}
              onChange={(e) => setShowGraticule(e.target.checked)}
            />
            <span>緯線・経線グリッドを表示（30°刻み）</span>
          </label>
        </section>

        <section className="panel">
          <h2>地殻・地形パラメータ</h2>

          <label className="control">
            <div className="control-head">
              <span>主要プレート数（地球 約14枚）</span>
              <span>{params.plateCount} 枚</span>
            </div>
            <input
              type="range"
              min={8}
              max={20}
              step={1}
              value={params.plateCount}
              onChange={(e) =>
                setParams({ ...params, plateCount: Number(e.target.value) })
              }
            />
          </label>

          <label className="control">
            <div className="control-head">
              <span>小規模プレート数（地球 約40枚）</span>
              <span>{params.microPlateCount} 枚</span>
            </div>
            <input
              type="range"
              min={0}
              max={60}
              step={1}
              value={params.microPlateCount}
              onChange={(e) =>
                setParams({ ...params, microPlateCount: Number(e.target.value) })
              }
            />
          </label>

          <label className="control">
            <div className="control-head">
              <span>目標 陸地比率（地球 約29%）</span>
              <span>{Math.round(params.targetLandRatio * 100)}%</span>
            </div>
            <input
              type="range"
              min={15}
              max={50}
              step={1}
              value={Math.round(params.targetLandRatio * 100)}
              onChange={(e) =>
                setParams({
                  ...params,
                  targetLandRatio: Number(e.target.value) / 100,
                })
              }
            />
          </label>

          <label className="control">
            <div className="control-head">
              <span>造山活動の強さ</span>
              <span>{params.tectonicIntensity.toFixed(1)}x</span>
            </div>
            <input
              type="range"
              min={0.6}
              max={1.5}
              step={0.1}
              value={params.tectonicIntensity}
              onChange={(e) =>
                setParams({
                  ...params,
                  tectonicIntensity: Number(e.target.value),
                })
              }
            />
          </label>

          <label className="control">
            <div className="control-head">
              <span>水力侵食の強さ</span>
              <span>{params.erosionIntensity.toFixed(1)}x</span>
            </div>
            <input
              type="range"
              min={0}
              max={1.5}
              step={0.1}
              value={params.erosionIntensity}
              onChange={(e) =>
                setParams({
                  ...params,
                  erosionIntensity: Number(e.target.value),
                })
              }
            />
          </label>

          <label className="control">
            <div className="control-head">
              <span>球面メッシュ解像度</span>
              <span>{params.subdivision === 6 ? "標準 (40,962点)" : "軽量 (10,242点)"}</span>
            </div>
            <select
              value={params.subdivision}
              onChange={(e) =>
                setParams({ ...params, subdivision: Number(e.target.value) })
              }
            >
              <option value={6}>標準 — 細分割 6（約 110 km 間隔）</option>
              <option value={5}>軽量 — 細分割 5（約 220 km 間隔）</option>
            </select>
          </label>
        </section>

        {stats && (
          <section className="panel">
            <h2>惑星統計</h2>
            <dl className="stats-list">
              <div>
                <dt>陸地 / 海洋</dt>
                <dd>
                  {(stats.landRatio * 100).toFixed(1)}% /{" "}
                  {(stats.oceanRatio * 100).toFixed(1)}%
                </dd>
              </div>
              <div>
                <dt>大陸棚（0〜-250m）</dt>
                <dd>{(stats.shelfRatio * 100).toFixed(1)}%</dd>
              </div>
              <div>
                <dt>最高標高</dt>
                <dd>+{stats.maxElevationMeters.toLocaleString()} m</dd>
              </div>
              <div>
                <dt>最深海溝</dt>
                <dd>{stats.minElevationMeters.toLocaleString()} m</dd>
              </div>
              <div>
                <dt>平均陸高 / 平均水深</dt>
                <dd>
                  +{stats.meanLandElevationMeters} m / {stats.meanOceanDepthMeters} m
                </dd>
              </div>
              <div>
                <dt>プレート規模</dt>
                <dd>
                  主要 {stats.majorPlateCount} / 小規模 {stats.microPlateCount}
                </dd>
              </div>
              <div>
                <dt>プレート地殻別</dt>
                <dd>
                  大陸性 {stats.continentalPlateCount} / 海洋性 {stats.oceanicPlateCount}
                </dd>
              </div>
              <div>
                <dt>平均気温（全球 / 陸地）</dt>
                <dd>
                  {stats.meanGlobalTempC.toFixed(1)}°C / {stats.meanLandTempC.toFixed(1)}°C
                </dd>
              </div>
              <div>
                <dt>陸地 平均降水量</dt>
                <dd>{stats.meanLandPrecipMm.toLocaleString()} mm/年</dd>
              </div>
              <div>
                <dt>乾燥帯（&lt;250mm 陸地比）</dt>
                <dd>{(stats.aridLandRatio * 100).toFixed(1)}%</dd>
              </div>
              <div>
                <dt>湖沼（陸地比）</dt>
                <dd>{(stats.lakeLandRatio * 100).toFixed(1)}%</dd>
              </div>
              <div>
                <dt>最大河川流量</dt>
                <dd>{stats.maxRiverFluxM3s.toLocaleString()} m³/s</dd>
              </div>
              <div>
                <dt>生成時間</dt>
                <dd>{stats.generationTimeMs} ms</dd>
              </div>
            </dl>
          </section>
        )}
      </aside>

      <main className="stage">
        <div className="map-frame">
          <canvas
            ref={mapCanvasRef}
            width={MAP_WIDTH}
            height={MAP_HEIGHT}
            className={viewMode === "2d" ? "map-canvas" : "map-canvas hidden"}
            onMouseMove={handleMapMouseMove}
            onMouseLeave={() => setInspection(null)}
          />
          <canvas
            ref={globeCanvasRef}
            width={GLOBE_SIZE}
            height={GLOBE_SIZE}
            className={
              viewMode === "3d"
                ? isDraggingGlobe
                  ? "globe-canvas dragging"
                  : "globe-canvas"
                : "globe-canvas hidden"
            }
            onPointerDown={handleGlobePointerDown}
            onPointerMove={handleGlobePointerMove}
            onPointerUp={handleGlobePointerUp}
            onPointerCancel={handleGlobePointerUp}
            onPointerLeave={() => {
              if (!dragStateRef.current) setInspection(null);
            }}
          />

          {viewMode === "3d" && (
            <div className="globe-hud">
              <span>ドラッグで回転 / ホイールで拡大縮小</span>
              <button
                type="button"
                className="btn-hud"
                onClick={() => setGlobeView(DEFAULT_GLOBE_VIEW)}
              >
                視点リセット
              </button>
            </div>
          )}

          {isGenerating && (
            <div className="progress-overlay" role="status">
              <div className="progress-card">
                <p>{progressStage}</p>
                <div className="progress-bar">
                  <div
                    className="progress-fill"
                    style={{ width: `${Math.round(progressValue * 100)}%` }}
                  />
                </div>
              </div>
            </div>
          )}
          {errorMessage && (
            <div className="error-banner" role="alert">
              エラー: {errorMessage}
            </div>
          )}
        </div>

        <div className="legend-bar">
          {layer === "plates" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#ff388a" }} />
                衝突造山帯（大陸×大陸）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#ff8a2a" }} />
                沈み込み上盤（弧状山脈・島弧）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#3e5eff" }} />
                海溝（沈み込み下盤）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#38e8e8" }} />
                中央海嶺（海洋発散）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#ffe044" }} />
                大陸リフト帯
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#e2e8f2" }} />
                トランスフォーム断層
              </span>
            </>
          ) : layer === "crust" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#d8b072" }} />
                大陸地殻（陸地）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#5ca6ba" }} />
                大陸地殻（沈水した大陸棚）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#203c68" }} />
                海洋地殻（深海・海嶺・海溝）
              </span>
            </>
          ) : layer === "temperature" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#1e2a7c" }} />
                極寒（-20°C以下）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#4c9ce0" }} />
                寒冷（0°C付近・白線は0°C等温線）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#98d488" }} />
                冷温帯（10°C）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#f4923a" }} />
                暖温帯・亜熱帯（20°C）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#c62430" }} />
                熱帯（28°C以上）
              </span>
            </>
          ) : layer === "precipitation" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#a47640" }} />
                砂漠（&lt;150 mm）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#d6b66c" }} />
                ステップ・半乾燥（150〜350 mm）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#6ab268" }} />
                温帯湿潤（350〜1,000 mm）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#2e9494" }} />
                多雨林（1,000〜2,000 mm）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#1a4eac" }} />
                極多雨・雨林（2,000 mm+）
              </span>
            </>
          ) : layer === "currents" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#d44a30" }} />
                暖流（水温上昇）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#122852" }} />
                中立海域
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#1a86c6" }} />
                寒流（水温低下）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#fff2b2" }} />
                陸上矢印: 卓越風（貿易風・偏西風・極東風）
              </span>
            </>
          ) : layer === "hydrology" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#58ceff" }} />
                主要河川・大河（流量に応じ太さ変化）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#38aef2" }} />
                淡水湖（湿潤盆地・地溝湖）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#84d6d0" }} />
                塩湖・内陸湖（乾燥盆地）
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#266c98" }} />
                大流域・多流量エリア
              </span>
            </>
          ) : (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#0e224e" }} />
                海溝・深海
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#7ac0d6" }} />
                大陸棚
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#5b9158" }} />
                平野・低地
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#b6925e" }} />
                山地・高原
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#f4f6fa" }} />
                高山帯
              </span>
            </>
          )}
        </div>
      </main>

      <aside className="inspector-sidebar" aria-label="地点詳細情報">
        <section className="panel inspector-panel">
          <h2>地点インスペクタ</h2>
          {inspection ? (
            <div className="inspector-sections">
              <div className="inspector-group">
                <h3>地形・地殻</h3>
                <dl className="inspector-list">
                  <div>
                    <dt>座標</dt>
                    <dd>
                      {Math.abs(inspection.latDeg).toFixed(1)}°
                      {inspection.latDeg >= 0 ? "N" : "S"},{" "}
                      {Math.abs(inspection.lonDeg).toFixed(1)}°
                      {inspection.lonDeg >= 0 ? "E" : "W"}
                    </dd>
                  </div>
                  <div>
                    <dt>標高</dt>
                    <dd>
                      {inspection.elevationMeters >= 0 ? "+" : ""}
                      {inspection.elevationMeters.toLocaleString()} m
                    </dd>
                  </div>
                  <div>
                    <dt>地形区分</dt>
                    <dd>{inspection.landformLabel}</dd>
                  </div>
                  <div>
                    <dt>地殻種別</dt>
                    <dd>{inspection.localCrustLabel}</dd>
                  </div>
                  <div>
                    <dt>所属プレート</dt>
                    <dd>
                      {inspection.plateCode}（{inspection.plateScaleLabel}・{inspection.plateCrustLabel}）
                    </dd>
                  </div>
                  <div>
                    <dt>プレート境界</dt>
                    <dd>{inspection.boundaryLabel}</dd>
                  </div>
                </dl>
              </div>

              <div className="inspector-group">
                <h3>気候・大気・海流</h3>
                <dl className="inspector-list">
                  <div>
                    <dt>年平均気温</dt>
                    <dd>{inspection.temperatureC.toFixed(1)}°C</dd>
                  </div>
                  <div>
                    <dt>季節較差</dt>
                    <dd>{inspection.tempRangeC}°C</dd>
                  </div>
                  <div>
                    <dt>年降水量</dt>
                    <dd>{inspection.precipitationMm.toLocaleString()} mm</dd>
                  </div>
                  <div>
                    <dt>卓越風</dt>
                    <dd>{inspection.windLabel}</dd>
                  </div>
                  <div>
                    <dt>表層海流</dt>
                    <dd>{inspection.currentLabel ?? "—（陸上）"}</dd>
                  </div>
                  <div>
                    <dt>水域・河川流量</dt>
                    <dd>
                      {inspection.waterBodyLabel}
                      {inspection.riverFluxM3s > 0
                        ? `（${inspection.riverFluxM3s.toLocaleString()} m³/s）`
                        : ""}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          ) : (
            <div className="inspector-empty">
              <p>
                {viewMode === "3d"
                  ? "球体上にカーソルを合わせると、その地点の地形・地殻・気候の詳細情報を表示します。"
                  : "地図上にカーソルを合わせると、その地点の地形・地殻・気候の詳細情報を表示します。"}
              </p>
              <p className="inspector-subhint">
                {viewMode === "3d"
                  ? "ドラッグで極や裏側まで自在に回転でき、ホイールで拡大縮小できます。"
                  : "左パネルから「球体 (3D)」に切り替えると、極や裏側を歪みなく確認できます。"}
              </p>
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}

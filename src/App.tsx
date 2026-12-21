import { useCallback, useEffect, useRef, useState } from "react";
import {
  DEFAULT_TECTONICS_PARAMS,
  type TectonicsParams,
  type WorldTectonicsData,
} from "./simulation";
import {
  inspectGeoPoint,
  inspectMapPoint,
  renderMapToCanvas,
  type BakedMapGrid,
  type MapLayer,
  type MapProjection,
  type PointInspection,
} from "./renderer/mapRenderer";
import {
  clampMercatorCenterY,
  computeMercatorViewWidthKm,
  DEFAULT_MERCATOR_VIEW,
  mercatorNormToLonLat,
  wrapUnit,
  type MercatorViewport,
} from "./renderer/projections";
import {
  compositeRegionalCanvas,
  type RegionalRenderResult,
} from "./renderer/regionalRenderer";
import {
  DEFAULT_GLOBE_VIEW,
  GlobeRenderer,
  pickGlobeNormalizedCoord,
  type GlobeViewState,
} from "./renderer/globeRenderer";
import type {
  WorkerGenerateRequest,
  WorkerRenderRegionRequest,
  WorkerResponseMessage,
} from "./worker/simulationWorker";

const MAP_WIDTH = 2400;
const MAP_HEIGHT = 1200;
const MAX_REGIONAL_DIM = 1280;
const MAX_GLOBE_DIM = 1400;
const EXPORT_MAX_DIM = 2400;
const MAX_MERCATOR_ZOOM = 500.0;

interface FrameSize {
  width: number;
  height: number;
}

function fitRenderDims(
  frameW: number,
  frameH: number,
  maxDim: number
): { width: number; height: number } {
  const safeW = Math.max(320, frameW);
  const safeH = Math.max(320, frameH);
  const scale = Math.min(1, maxDim / Math.max(safeW, safeH));
  return {
    width: Math.max(320, Math.round((safeW * scale) / 2) * 2),
    height: Math.max(320, Math.round((safeH * scale) / 2) * 2),
  };
}

function scaleToMaxDim(
  frameW: number,
  frameH: number,
  targetMaxDim: number
): { width: number; height: number } {
  const safeW = Math.max(320, frameW);
  const safeH = Math.max(320, frameH);
  const scale = targetMaxDim / Math.max(safeW, safeH);
  return {
    width: Math.max(320, Math.round((safeW * scale) / 2) * 2),
    height: Math.max(320, Math.round((safeH * scale) / 2) * 2),
  };
}

interface Map2DViewState {
  zoom: number;
  panX: number;
  panY: number;
}

const DEFAULT_MAP_2D_VIEW: Map2DViewState = {
  zoom: 1.0,
  panX: 0,
  panY: 0,
};

type ViewMode = "2d" | "3d";

const LAYER_OPTIONS: ReadonlyArray<{ id: MapLayer; label: string }> = [
  { id: "atlas", label: "地図アプリ風" },
  { id: "political", label: "政治・国家" },
  { id: "satellite", label: "衛星・植生" },
  { id: "biome", label: "バイオーム" },
  { id: "terrain", label: "自然地形" },
  { id: "elevation", label: "標高分布" },
  { id: "plates", label: "プレート・運動" },
  { id: "crust", label: "地殻構造" },
  { id: "temperature", label: "年平均気温" },
  { id: "precipitation", label: "年降水量" },
  { id: "currents", label: "風・海流" },
  { id: "hydrology", label: "水系・流域" },
];

const PROJECTION_OPTIONS: ReadonlyArray<{ id: MapProjection; label: string }> = [
  { id: "mercator", label: "詳細ズーム（Webメルカトル・推奨）" },
  { id: "natural-earth", label: "ナチュラルアース図法（全球一覧）" },
  { id: "mollweide", label: "モルワイデ図法（正積楕円）" },
  { id: "equirectangular", label: "正距円筒図法（長方形）" },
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

function formatWidthKm(km: number): string {
  if (km >= 1000) return `約 ${Math.round(km).toLocaleString()} km`;
  if (km >= 100) return `約 ${Math.round(km)} km`;
  return `約 ${km.toFixed(1)} km`;
}

export function App() {
  const [params, setParams] = useState<TectonicsParams>(DEFAULT_TECTONICS_PARAMS);
  const [viewMode, setViewMode] = useState<ViewMode>("2d");
  const [projection, setProjection] = useState<MapProjection>("mercator");
  const [layer, setLayer] = useState<MapLayer>("atlas");
  const [showGraticule, setShowGraticule] = useState(true);
  const [showHydrology, setShowHydrology] = useState(true);
  const [showBorders, setShowBorders] = useState(true);
  const [showHumanGeo, setShowHumanGeo] = useState(true);
  const [mercatorView, setMercatorView] = useState<MercatorViewport>(DEFAULT_MERCATOR_VIEW);
  const [renderedMercatorView, setRenderedMercatorView] = useState<MercatorViewport | null>(null);
  const [renderedAspect, setRenderedAspect] = useState<number>(1);
  const [frameSize, setFrameSize] = useState<FrameSize>({ width: 1000, height: 800 });
  const [isRenderingRegion, setIsRenderingRegion] = useState(false);
  const [isExportingPng, setIsExportingPng] = useState(false);
  const [map2DView, setMap2DView] = useState<Map2DViewState>(DEFAULT_MAP_2D_VIEW);
  const [isDragging2D, setIsDragging2D] = useState(false);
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
  const regionRenderIdRef = useRef(0);
  const exportRenderIdRef = useRef(0);
  const regionDebounceRef = useRef<number | null>(null);
  const regionalResultRef = useRef<RegionalRenderResult | null>(null);
  const worldRef = useRef<WorldTectonicsData | null>(null);
  const gridRef = useRef<BakedMapGrid | null>(null);
  const mercatorViewRef = useRef<MercatorViewport>(DEFAULT_MERCATOR_VIEW);

  const mapFrameRef = useRef<HTMLDivElement | null>(null);
  const mapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeTexCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const globeRendererRef = useRef<GlobeRenderer | null>(null);
  const globeViewRef = useRef<GlobeViewState>(DEFAULT_GLOBE_VIEW);

  const drag2DRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  useEffect(() => {
    worldRef.current = world;
  }, [world]);
  useEffect(() => {
    gridRef.current = grid;
  }, [grid]);
  useEffect(() => {
    mercatorViewRef.current = mercatorView;
  }, [mercatorView]);

  const requestRegionRender = useCallback(
    (
      vp: MercatorViewport,
      targetLayer: MapLayer,
      hydro: boolean,
      grat: boolean,
      borders: boolean,
      human: boolean,
      renderW: number,
      renderH: number,
      isExport = false
    ) => {
      if (!workerRef.current || !worldRef.current) return;
      const renderId = ++regionRenderIdRef.current;
      if (isExport) {
        exportRenderIdRef.current = renderId;
        setIsExportingPng(true);
      } else {
        setIsRenderingRegion(true);
      }
      const req: WorkerRenderRegionRequest = {
        type: "renderRegion",
        renderId,
        viewport: vp,
        width: renderW,
        height: renderH,
        layer: targetLayer,
        showHydrology: hydro,
        showGraticule: grat,
        showBorders: borders,
        showHumanGeo: human,
        isExport,
      };
      workerRef.current.postMessage(req);
    },
    []
  );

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
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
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

      if (msg.type === "progress") {
        if (msg.requestId !== requestIdRef.current) return;
        setProgressStage(msg.stage);
        setProgressValue(msg.progress);
      } else if (msg.type === "result") {
        if (msg.requestId !== requestIdRef.current) return;
        worldRef.current = msg.data;
        gridRef.current = msg.grid;
        regionalResultRef.current = null;
        setRenderedMercatorView(null);
        setWorld(msg.data);
        setGrid(msg.grid);
        setIsGenerating(false);
        setProgressStage("完了");
        setProgressValue(1);
      } else if (msg.type === "regionResult") {
        const w = worldRef.current;
        const g = gridRef.current;
        if (!w || !g) return;

        if (msg.isExport) {
          if (msg.renderId !== exportRenderIdRef.current) return;
          const off = document.createElement("canvas");
          off.width = msg.result.width;
          off.height = msg.result.height;
          compositeRegionalCanvas(off, msg.result, w, g);
          const safeSeed = (w.params.seed || "world").replace(/[^a-zA-Z0-9_-]/g, "_");
          const zTag = `z${msg.result.viewport.zoom.toFixed(0)}x`;
          const link = document.createElement("a");
          link.download = `map-of-nowhere_${safeSeed}_${msg.result.layer}_${zTag}_${msg.result.width}px.png`;
          link.href = off.toDataURL("image/png");
          link.click();
          setIsExportingPng(false);
          return;
        }

        if (msg.renderId !== regionRenderIdRef.current) return;
        regionalResultRef.current = msg.result;
        setRenderedMercatorView(msg.result.viewport);
        setRenderedAspect(msg.result.width / Math.max(1, msg.result.height));
        setIsRenderingRegion(false);
        if (mapCanvasRef.current) {
          compositeRegionalCanvas(mapCanvasRef.current, msg.result, w, g);
        }
      } else if (msg.type === "error") {
        if (msg.requestId !== undefined && msg.requestId !== requestIdRef.current) return;
        setErrorMessage(msg.message);
        setIsGenerating(false);
        setIsRenderingRegion(false);
        setIsExportingPng(false);
      }
    };

    worker.onerror = (err) => {
      setErrorMessage(err.message || "Web Worker 実行中にエラーが発生しました。");
      setIsGenerating(false);
      setIsRenderingRegion(false);
      setIsExportingPng(false);
    };

    runSimulation(DEFAULT_TECTONICS_PARAMS);

    return () => {
      if (regionDebounceRef.current !== null) {
        window.clearTimeout(regionDebounceRef.current);
      }
      worker.terminate();
      workerRef.current = null;
    };
  }, [runSimulation]);

  // 中央地図枠の実サイズを ResizeObserver で監視し、ウインドウ伸縮に追従させる
  useEffect(() => {
    const frame = mapFrameRef.current;
    if (!frame) return undefined;
    const syncSize = () => {
      const rect = frame.getBoundingClientRect();
      const w = Math.max(320, Math.round(rect.width));
      const h = Math.max(320, Math.round(rect.height));
      setFrameSize((prev) =>
        Math.abs(prev.width - w) < 2 && Math.abs(prev.height - h) < 2
          ? prev
          : { width: w, height: h }
      );
    };
    syncSize();
    const ro = new ResizeObserver(syncSize);
    ro.observe(frame);
    return () => ro.disconnect();
  }, []);

  const regionalDims = fitRenderDims(frameSize.width, frameSize.height, MAX_REGIONAL_DIM);
  const globeDims = fitRenderDims(frameSize.width, frameSize.height, MAX_GLOBE_DIM);
  const frameAspect = frameSize.width / Math.max(1, frameSize.height);

  // WebGL 3D 地球儀レンダラーと正距円筒オフスクリーンキャンバスを初期化
  useEffect(() => {
    const texCanvas = document.createElement("canvas");
    texCanvas.width = MAP_WIDTH;
    texCanvas.height = MAP_HEIGHT;
    globeTexCanvasRef.current = texCanvas;

    if (!globeCanvasRef.current) return undefined;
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

  // 全球 2D 図法と 3D 地球儀テクスチャの描画同期（メルカトルは下の統一 effect で重複なく描画）
  useEffect(() => {
    if (!world || !grid) return;

    if (viewMode === "2d") {
      if (projection !== "mercator" && mapCanvasRef.current) {
        renderMapToCanvas(
          mapCanvasRef.current,
          world,
          grid,
          layer,
          showGraticule,
          showHydrology,
          projection,
          showBorders,
          showHumanGeo
        );
      }
    } else if (globeTexCanvasRef.current && globeRendererRef.current) {
      renderMapToCanvas(
        globeTexCanvasRef.current,
        world,
        grid,
        layer,
        showGraticule,
        showHydrology,
        "equirectangular",
        showBorders,
        showHumanGeo
      );
      globeRendererRef.current.uploadTexture(globeTexCanvasRef.current);
      globeRendererRef.current.render(globeViewRef.current);
    }
  }, [
    world,
    grid,
    layer,
    showGraticule,
    showHydrology,
    showBorders,
    showHumanGeo,
    projection,
    viewMode,
  ]);

  // メルカトル動的 LOD 描画（初回・レイヤー変更は即時、ホイール操作中は 70ms デバウンス）
  const lastImmediateKeyRef = useRef<string>("");
  useEffect(() => {
    if (viewMode !== "2d" || projection !== "mercator" || !world || isDragging2D) {
      return;
    }
    if (regionDebounceRef.current !== null) {
      window.clearTimeout(regionDebounceRef.current);
      regionDebounceRef.current = null;
    }

    const immediateKey = `${world.params.seed}|${world.stats.generationTimeMs}|${layer}|${showHydrology}|${showGraticule}|${showBorders}|${showHumanGeo}`;
    const isImmediate = lastImmediateKeyRef.current !== immediateKey;
    if (isImmediate) {
      lastImmediateKeyRef.current = immediateKey;
      requestRegionRender(
        mercatorView,
        layer,
        showHydrology,
        showGraticule,
        showBorders,
        showHumanGeo,
        regionalDims.width,
        regionalDims.height
      );
      return;
    }

    regionDebounceRef.current = window.setTimeout(() => {
      regionDebounceRef.current = null;
      requestRegionRender(
        mercatorView,
        layer,
        showHydrology,
        showGraticule,
        showBorders,
        showHumanGeo,
        regionalDims.width,
        regionalDims.height
      );
    }, 70);

    return () => {
      if (regionDebounceRef.current !== null) {
        window.clearTimeout(regionDebounceRef.current);
        regionDebounceRef.current = null;
      }
    };
  }, [
    mercatorView,
    isDragging2D,
    viewMode,
    projection,
    world,
    layer,
    showHydrology,
    showGraticule,
    showBorders,
    showHumanGeo,
    regionalDims.width,
    regionalDims.height,
    requestRegionRender,
  ]);

  // 3D 地球儀の視点回転・ズーム・ウインドウリサイズ時の軽量 WebGL 再描画
  useEffect(() => {
    globeViewRef.current = globeView;
    if (viewMode !== "3d" || !globeRendererRef.current || !world) return;
    globeRendererRef.current.render(globeView);
  }, [viewMode, globeView, world, globeDims.width, globeDims.height]);

  // 2D / 3D のホイールズーム（ページスクロール防止のため non-passive で登録）
  useEffect(() => {
    const frame = mapFrameRef.current;
    if (!frame) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.28 : 1 / 1.28;
      if (viewMode === "3d") {
        setGlobeView((prev) => ({
          ...prev,
          zoom: Math.max(0.75, Math.min(5.0, prev.zoom * factor)),
        }));
      } else if (projection === "mercator") {
        const rect = frame.getBoundingClientRect();
        const aspect = rect.width / Math.max(1, rect.height);
        const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        setMercatorView((prev) => {
          const nextZoom = Math.max(1.0, Math.min(MAX_MERCATOR_ZOOM, prev.zoom * factor));
          if (nextZoom <= 1.01) {
            return DEFAULT_MERCATOR_VIEW;
          }
          // カーソル直下の地理座標を固定したまま拡大縮小（任意縦横比対応）
          const anchorX = prev.centerX + ((normX - 0.5) * aspect) / prev.zoom;
          const anchorY = prev.centerY + (normY - 0.5) / prev.zoom;
          const nextCenterX = wrapUnit(anchorX - ((normX - 0.5) * aspect) / nextZoom);
          const nextCenterY = clampMercatorCenterY(
            anchorY - (normY - 0.5) / nextZoom,
            nextZoom
          );
          return {
            centerX: nextCenterX,
            centerY: nextCenterY,
            zoom: nextZoom,
          };
        });
      } else {
        setMap2DView((prev) => {
          const nextZoom = Math.max(1.0, Math.min(6.0, prev.zoom * factor));
          if (nextZoom <= 1.01) {
            return DEFAULT_MAP_2D_VIEW;
          }
          const scaleRatio = nextZoom / prev.zoom;
          const rect = frame.getBoundingClientRect();
          const maxPanX = (nextZoom - 1) * rect.width * 0.55;
          const maxPanY = (nextZoom - 1) * rect.height * 0.45;
          return {
            zoom: nextZoom,
            panX: Math.max(-maxPanX, Math.min(maxPanX, prev.panX * scaleRatio)),
            panY: Math.max(-maxPanY, Math.min(maxPanY, prev.panY * scaleRatio)),
          };
        });
      }
    };
    frame.addEventListener("wheel", onWheel, { passive: false });
    return () => frame.removeEventListener("wheel", onWheel);
  }, [viewMode, projection]);

  const handleGenerate = () => {
    runSimulation(params);
  };

  const handleRandomSeed = () => {
    const nextParams = { ...params, seed: createRandomSeed() };
    setParams(nextParams);
    runSimulation(nextParams);
  };

  const handleExportPng = () => {
    if (!world) return;
    if (viewMode === "2d" && projection === "mercator") {
      const exp = scaleToMaxDim(frameSize.width, frameSize.height, EXPORT_MAX_DIM);
      requestRegionRender(
        mercatorView,
        layer,
        showHydrology,
        showGraticule,
        showBorders,
        showHumanGeo,
        exp.width,
        exp.height,
        true
      );
      return;
    }

    const targetCanvas =
      viewMode === "3d" ? globeCanvasRef.current : mapCanvasRef.current;
    if (!targetCanvas) return;
    const safeSeed = (world.params.seed || "world").replace(/[^a-zA-Z0-9_-]/g, "_");
    const modeTag = viewMode === "3d" ? "3d-globe" : projection;
    const filename = `map-of-nowhere_${safeSeed}_${layer}_${modeTag}.png`;

    const link = document.createElement("a");
    link.download = filename;
    link.href = targetCanvas.toDataURL("image/png");
    link.click();
  };

  const handleMercatorZoomStep = (mult: number) => {
    setMercatorView((prev) => {
      const nextZoom = Math.max(1.0, Math.min(MAX_MERCATOR_ZOOM, prev.zoom * mult));
      if (nextZoom <= 1.01) return DEFAULT_MERCATOR_VIEW;
      return {
        centerX: prev.centerX,
        centerY: clampMercatorCenterY(prev.centerY, nextZoom),
        zoom: nextZoom,
      };
    });
  };

  const handleMapDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (projection !== "mercator" || !mapFrameRef.current) return;
    const rect = mapFrameRef.current.getBoundingClientRect();
    const aspect = rect.width / Math.max(1, rect.height);
    const normX = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const normY = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setMercatorView((prev) => {
      const nextZoom = Math.min(MAX_MERCATOR_ZOOM, prev.zoom * 2.5);
      const anchorX = prev.centerX + ((normX - 0.5) * aspect) / prev.zoom;
      const anchorY = prev.centerY + (normY - 0.5) / prev.zoom;
      return {
        centerX: wrapUnit(anchorX - ((normX - 0.5) * aspect) / nextZoom),
        centerY: clampMercatorCenterY(anchorY - (normY - 0.5) / nextZoom, nextZoom),
        zoom: nextZoom,
      };
    });
  };

  const handleMapPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!mapCanvasRef.current) return;
    if (projection !== "mercator" && map2DView.zoom <= 1.01) return;
    mapCanvasRef.current.setPointerCapture(e.pointerId);
    drag2DRef.current = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
    };
    setIsDragging2D(true);
  };

  const handleMapPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag2DRef.current && drag2DRef.current.pointerId === e.pointerId) {
      const dx = e.clientX - drag2DRef.current.lastX;
      const dy = e.clientY - drag2DRef.current.lastY;
      drag2DRef.current.lastX = e.clientX;
      drag2DRef.current.lastY = e.clientY;

      const frameRect = mapFrameRef.current?.getBoundingClientRect();
      if (projection === "mercator") {
        const fh = frameRect?.height || 700;
        setMercatorView((prev) => ({
          ...prev,
          centerX: wrapUnit(prev.centerX - dx / (fh * prev.zoom)),
          centerY: clampMercatorCenterY(
            prev.centerY - dy / (fh * prev.zoom),
            prev.zoom
          ),
        }));
      } else {
        setMap2DView((prev) => {
          const maxPanX = frameRect ? (prev.zoom - 1) * frameRect.width * 0.55 : 400;
          const maxPanY = frameRect ? (prev.zoom - 1) * frameRect.height * 0.45 : 300;
          return {
            ...prev,
            panX: Math.max(-maxPanX, Math.min(maxPanX, prev.panX + dx)),
            panY: Math.max(-maxPanY, Math.min(maxPanY, prev.panY + dy)),
          };
        });
      }
      return;
    }

    if (!world || !grid) return;

    if (projection === "mercator") {
      const frame = mapFrameRef.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      const normX = (e.clientX - rect.left) / rect.width;
      const normY = (e.clientY - rect.top) / rect.height;
      if (normX < 0 || normX > 1 || normY < 0 || normY > 1) {
        setInspection(null);
        return;
      }

      const aspect = rect.width / Math.max(1, rect.height);
      const spanY = 1 / mercatorView.zoom;
      const spanX = spanY * aspect;
      const mx = wrapUnit(mercatorView.centerX + (normX - 0.5) * spanX);
      const my = mercatorView.centerY + (normY - 0.5) * spanY;
      if (my < 0 || my > 1) {
        setInspection(null);
        return;
      }
      const { lon, lat } = mercatorNormToLonLat(mx, my);

      // 描画済みの詳細標高バッファからピンポイント取得し、画面上の海岸線・山岳と 100% 一致させる
      let overrides: { elevationMeters?: number; waterBodyType?: number } | undefined;
      const reg = regionalResultRef.current;
      if (reg && Math.abs(reg.viewport.zoom - mercatorView.zoom) / mercatorView.zoom < 0.02) {
        const px = Math.max(0, Math.min(reg.width - 1, Math.floor(normX * reg.width)));
        const py = Math.max(0, Math.min(reg.height - 1, Math.floor(normY * reg.height)));
        const idx = py * reg.width + px;
        overrides = {
          elevationMeters: reg.elevation[idx],
          waterBodyType: reg.waterBodyType[idx],
        };
      }
      setInspection(inspectGeoPoint(world, grid, lon, lat, overrides));
      return;
    }

    if (!mapCanvasRef.current) return;
    const rect = mapCanvasRef.current.getBoundingClientRect();
    const normX = (e.clientX - rect.left) / rect.width;
    const normY = (e.clientY - rect.top) / rect.height;
    setInspection(inspectMapPoint(world, grid, normX, normY, projection));
  };

  const handleMapPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag2DRef.current && drag2DRef.current.pointerId === e.pointerId) {
      mapCanvasRef.current?.releasePointerCapture(e.pointerId);
      drag2DRef.current = null;
      setIsDragging2D(false);
    }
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
      setInspection(inspectMapPoint(world, grid, hit.normX, hit.normY, "equirectangular"));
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

  // メルカトル操作中の滑らかなプレビュー変換（Worker の再描画完了時に自動で scale=1 へ戻る）
  let mapTransformStyle: string | undefined;
  if (viewMode === "2d") {
    if (projection === "mercator") {
      if (renderedMercatorView && Math.abs(renderedAspect - frameAspect) < 0.03) {
        const s = mercatorView.zoom / renderedMercatorView.zoom;
        let dMx = renderedMercatorView.centerX - mercatorView.centerX;
        if (dMx > 0.5) dMx -= 1;
        if (dMx < -0.5) dMx += 1;
        const dMy = renderedMercatorView.centerY - mercatorView.centerY;
        const txPct = ((dMx * mercatorView.zoom) / frameAspect) * 100;
        const tyPct = dMy * mercatorView.zoom * 100;
        if (Math.abs(s - 1) > 1e-4 || Math.abs(txPct) > 0.01 || Math.abs(tyPct) > 0.01) {
          mapTransformStyle = `translate(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%) scale(${s.toFixed(4)})`;
        }
      }
    } else {
      mapTransformStyle = `translate(${map2DView.panX}px, ${map2DView.panY}px) scale(${map2DView.zoom})`;
    }
  }

  const mercatorWidthKm = computeMercatorViewWidthKm(mercatorView, frameAspect);
  const stats = world?.stats;

  return (
    <div className="workspace">
      <aside className="sidebar">
        <header className="brand">
          <h1>Map of Nowhere</h1>
          <p className="subtitle">自然法則ベース 架空世界地図ジェネレーター</p>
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
          <button
            type="button"
            className="btn-secondary"
            onClick={handleExportPng}
            disabled={isGenerating || isExportingPng || !world}
          >
            {isExportingPng
              ? "高解像度 PNG を生成中..."
              : viewMode === "2d" && projection === "mercator"
                ? "高解像度 PNG 保存 (2400px)"
                : "表示中の地図を PNG 保存"}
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

          {viewMode === "2d" && (
            <label className="control">
              <div className="control-head">
                <span>2D 投影図法</span>
              </div>
              <select
                value={projection}
                onChange={(e) => {
                  setProjection(e.target.value as MapProjection);
                  setInspection(null);
                }}
              >
                {PROJECTION_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          )}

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
              checked={showBorders}
              onChange={(e) => setShowBorders(e.target.checked)}
            />
            <span>自然国境線を表示</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={showHumanGeo}
              onChange={(e) => setShowHumanGeo(e.target.checked)}
            />
            <span>都市・街道・帆船航路・地名を表示</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={showHydrology}
              onChange={(e) => setShowHydrology(e.target.checked)}
            />
            <span>河川・湖沼を重ねて表示</span>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={showGraticule}
              onChange={(e) => setShowGraticule(e.target.checked)}
            />
            <span>
              {viewMode === "2d" && projection === "mercator"
                ? "緯線・経線グリッド（自動間隔）"
                : "緯線・経線グリッドを表示（30°刻み）"}
            </span>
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
              <span>
                {params.subdivision === 7
                  ? "高精細 (163,842点)"
                  : params.subdivision === 6
                    ? "標準 (40,962点)"
                    : "軽量 (10,242点)"}
              </span>
            </div>
            <select
              value={params.subdivision}
              onChange={(e) =>
                setParams({ ...params, subdivision: Number(e.target.value) })
              }
            >
              <option value={7}>高精細 — 細分割 7（約 55 km 間隔・4倍密度）</option>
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
                <dt>植生（森 / 草 / 砂 / 氷雪）</dt>
                <dd>
                  {Math.round(stats.forestLandRatio * 100)} /{" "}
                  {Math.round(stats.grasslandLandRatio * 100)} /{" "}
                  {Math.round(stats.desertLandRatio * 100)} /{" "}
                  {Math.round(stats.iceTundraLandRatio * 100)}%
                </dd>
              </div>
              <div>
                <dt>湖沼 / 最大河川流量</dt>
                <dd>
                  {(stats.lakeLandRatio * 100).toFixed(1)}% /{" "}
                  {stats.maxRiverFluxM3s.toLocaleString()} m³/s
                </dd>
              </div>
              <div>
                <dt>国家数 / 主要拠点</dt>
                <dd>
                  {stats.realmCount} 国 / {stats.settlementCount} 都市・要塞
                </dd>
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
        <div className="map-frame" ref={mapFrameRef}>
          <canvas
            ref={mapCanvasRef}
            width={projection === "mercator" ? regionalDims.width : MAP_WIDTH}
            height={projection === "mercator" ? regionalDims.height : MAP_HEIGHT}
            style={mapTransformStyle ? { transform: mapTransformStyle } : undefined}
            className={
              viewMode === "2d"
                ? projection === "mercator"
                  ? isDragging2D
                    ? "map-canvas mercator panning"
                    : "map-canvas mercator"
                  : isDragging2D
                    ? "map-canvas panning"
                    : map2DView.zoom > 1.01
                      ? "map-canvas zoomable"
                      : "map-canvas"
                : "map-canvas hidden"
            }
            onDoubleClick={handleMapDoubleClick}
            onPointerDown={handleMapPointerDown}
            onPointerMove={handleMapPointerMove}
            onPointerUp={handleMapPointerUp}
            onPointerCancel={handleMapPointerUp}
            onPointerLeave={() => {
              if (!drag2DRef.current) setInspection(null);
            }}
          />
          <canvas
            ref={globeCanvasRef}
            width={globeDims.width}
            height={globeDims.height}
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

          <div className="globe-hud">
            {viewMode === "3d" ? (
              <>
                <span>
                  ドラッグ回転 / ホイール拡大（{globeView.zoom.toFixed(1)}x）
                </span>
                <button
                  type="button"
                  className="btn-hud"
                  onClick={() => setGlobeView(DEFAULT_GLOBE_VIEW)}
                >
                  視点リセット
                </button>
              </>
            ) : projection === "mercator" ? (
              <>
                <span>
                  表示幅 {formatWidthKm(mercatorWidthKm)}（{mercatorView.zoom.toFixed(1)}x）
                </span>
                {isRenderingRegion && <span className="hud-badge">詳細更新中</span>}
                <button
                  type="button"
                  className="btn-hud btn-hud-icon"
                  aria-label="縮小"
                  onClick={() => handleMercatorZoomStep(0.5)}
                >
                  −
                </button>
                <button
                  type="button"
                  className="btn-hud btn-hud-icon"
                  aria-label="拡大"
                  onClick={() => handleMercatorZoomStep(2.0)}
                >
                  ＋
                </button>
                <button
                  type="button"
                  className="btn-hud"
                  onClick={() => setMercatorView(DEFAULT_MERCATOR_VIEW)}
                >
                  視点リセット
                </button>
              </>
            ) : (
              <>
                <span>
                  ホイール拡大 / ドラッグ移動（{map2DView.zoom.toFixed(1)}x）
                </span>
                <button
                  type="button"
                  className="btn-hud"
                  onClick={() => setMap2DView(DEFAULT_MAP_2D_VIEW)}
                >
                  視点リセット
                </button>
              </>
            )}
          </div>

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
          {layer === "political" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#c83232" }} />
                帝都・王都
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#5a4838" }} />
                国境要塞都市
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#1d5b8c" }} />
                主要港湾
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#c46c3e" }} />
                帝国街道・地方街道
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#2c6a9e" }} />
                主要帆船航路（破線）
              </span>
            </>
          ) : layer === "atlas" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#96d0ec" }} />
                海洋・沿岸浅瀬
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#e2f6e2" }} />
                平野・低地
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#b6dcb8" }} />
                山地・森林起伏
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#f2ecd6" }} />
                乾燥・砂漠地帯
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#9ad4f4" }} />
                河川・湖沼（拡大で支流を自動詳細化）
              </span>
            </>
          ) : layer === "satellite" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#164a26" }} />
                熱帯・温帯森林
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#a4a858" }} />
                サバンナ・ステップ
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#d4b884" }} />
                砂漠・乾燥帯
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#7a806c" }} />
                ツンドラ・高山帯
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#eef4fa" }} />
                氷床・万年雪・海氷
              </span>
            </>
          ) : layer === "biome" ? (
            <>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#166630" }} />
                熱帯雨林
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#9aba56" }} />
                サバンナ
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#e6c276" }} />
                熱帯砂漠
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#b8c06c" }} />
                ステップ
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#4c9454" }} />
                温帯林
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#346856" }} />
                タイガ
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#94a498" }} />
                ツンドラ
              </span>
              <span className="legend-item">
                <i className="swatch" style={{ background: "#eaf2fa" }} />
                氷床・雪線
              </span>
            </>
          ) : layer === "plates" ? (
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
                <h3>人文・国家（19世紀初頭）</h3>
                <dl className="inspector-list">
                  <div>
                    <dt>所属国家</dt>
                    <dd>{inspection.realmLabel}</dd>
                  </div>
                  <div>
                    <dt>文化圏</dt>
                    <dd>{inspection.cultureLabel}</dd>
                  </div>
                  <div>
                    <dt>最寄り主要拠点</dt>
                    <dd>{inspection.nearestSettlementLabel}</dd>
                  </div>
                </dl>
              </div>

              <div className="inspector-group">
                <h3>植生・気候区分</h3>
                <dl className="inspector-list">
                  <div>
                    <dt>バイオーム</dt>
                    <dd>{inspection.biomeLabel}</dd>
                  </div>
                  <div>
                    <dt>ケッペン気候区分</dt>
                    <dd>{inspection.koppenLabel}</dd>
                  </div>
                </dl>
              </div>

              <div className="inspector-group">
                <h3>地形・地殻</h3>
                <dl className="inspector-list">
                  <div>
                    <dt>座標</dt>
                    <dd>
                      {Math.abs(inspection.latDeg).toFixed(2)}°
                      {inspection.latDeg >= 0 ? "N" : "S"},{" "}
                      {Math.abs(inspection.lonDeg).toFixed(2)}°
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
                <h3>気候・大気・水系</h3>
                <dl className="inspector-list">
                  <div>
                    <dt>年平均気温</dt>
                    <dd>
                      {inspection.temperatureC.toFixed(1)}°C（年較差 {inspection.tempRangeC}°C）
                    </dd>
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
                  ? "球体上にカーソルを合わせると、その地点のバイオーム・気候区分・地形・地殻の詳細情報を表示します。"
                  : "地図上にカーソルを合わせると、その地点のバイオーム・気候区分・地形・地殻の詳細情報を表示します。"}
              </p>
              <p className="inspector-subhint">
                {viewMode === "3d"
                  ? "ドラッグで極や裏側まで自在に回転でき、ホイールで拡大縮小できます。"
                  : projection === "mercator"
                    ? "ホイールやダブルクリックで幅 50〜100 km 級まで拡大でき、拡大した範囲の海岸線・山岳・支流がリアルタイムに詳細化されます。"
                    : "左パネルから「詳細ズーム（Webメルカトル）」や「球体 (3D)」を切り替えられます。"}
              </p>
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}

import {
  bakeEquirectangularGrid,
  type BakedMapGrid,
  type MapLayer,
} from "../renderer/mapRenderer";
import type { MercatorViewport } from "../renderer/projections";
import {
  createRegionalBaseContext,
  renderRegionalViewport,
  type RegionalBaseContext,
  type RegionalRenderResult,
} from "../renderer/regionalRenderer";
import {
  generateWorld,
  type TectonicsParams,
  type WorldTectonicsData,
} from "../simulation";

export interface WorkerGenerateRequest {
  type: "generate";
  requestId: number;
  params: TectonicsParams;
  mapWidth: number;
  mapHeight: number;
}

export interface WorkerRenderRegionRequest {
  type: "renderRegion";
  renderId: number;
  viewport: MercatorViewport;
  width: number;
  height: number;
  layer: MapLayer;
  showHydrology: boolean;
  showGraticule: boolean;
  showBorders?: boolean;
  showHumanGeo?: boolean;
  isExport?: boolean;
}

export type WorkerRequestMessage =
  | WorkerGenerateRequest
  | WorkerRenderRegionRequest;

export interface WorkerProgressMessage {
  type: "progress";
  requestId: number;
  stage: string;
  progress: number;
}

export interface WorkerResultMessage {
  type: "result";
  requestId: number;
  data: WorldTectonicsData;
  grid: BakedMapGrid;
}

export interface WorkerRegionResultMessage {
  type: "regionResult";
  renderId: number;
  result: RegionalRenderResult;
  isExport: boolean;
}

export interface WorkerErrorMessage {
  type: "error";
  requestId?: number;
  renderId?: number;
  message: string;
}

export type WorkerResponseMessage =
  | WorkerProgressMessage
  | WorkerResultMessage
  | WorkerRegionResultMessage
  | WorkerErrorMessage;

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<WorkerRequestMessage>) => void) | null;
  postMessage(message: WorkerResponseMessage, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as WorkerScopeLike;

/** 動的 LOD ビューポート再描画のために Worker 内に保持する滑らかベースグリッド */
let cachedRegionalContext: RegionalBaseContext | null = null;

workerScope.onmessage = (event: MessageEvent<WorkerRequestMessage>) => {
  const msg = event.data;

  if (msg.type === "generate") {
    try {
      const startTime = performance.now();
      const data = generateWorld(msg.params, (stage, progress) => {
        const progressMsg: WorkerProgressMessage = {
          type: "progress",
          requestId: msg.requestId,
          stage,
          progress: progress * 0.78,
        };
        workerScope.postMessage(progressMsg);
      });

      workerScope.postMessage({
        type: "progress",
        requestId: msg.requestId,
        stage: "動的ズーム用の基準標高・気候ベースを構築中",
        progress: 0.84,
      });

      // ノイズ付加前の滑らかな 1200×600 基準グリッドを Worker 内に保持 (約 31 MB)
      const smoothBaseGrid = bakeEquirectangularGrid(data, 1200, 600, false);
      cachedRegionalContext = createRegionalBaseContext(data, smoothBaseGrid);

      workerScope.postMessage({
        type: "progress",
        requestId: msg.requestId,
        stage: `全球マップ (${msg.mapWidth}×${msg.mapHeight}) をベイク中`,
        progress: 0.91,
      });

      const grid = bakeEquirectangularGrid(data, msg.mapWidth, msg.mapHeight, true);
      data.stats.generationTimeMs = Math.round(performance.now() - startTime);

      const transferList: Transferable[] = [
        data.elevation.buffer,
        data.plateIds.buffer,
        data.crustType.buffer,
        data.boundaryType.buffer,
        data.boundaryStress.buffer,
        data.plateVelocity.buffer,
        data.temperatureC.buffer,
        data.tempRangeC.buffer,
        data.precipitationMm.buffer,
        data.windEast.buffer,
        data.windNorth.buffer,
        data.currentEast.buffer,
        data.currentNorth.buffer,
        data.oceanTempAnomalyC.buffer,
        data.riverFluxM3s.buffer,
        data.waterBodyType.buffer,
        data.riverSegments.buffer,
        data.biomeId.buffer,
        data.koppenId.buffer,
        data.realmIds.buffer,
        ...data.routes.map((rt) => rt.points.buffer),
        grid.elevation.buffer,
        grid.plateId.buffer,
        grid.crustType.buffer,
        grid.boundaryType.buffer,
        grid.boundaryStress.buffer,
        grid.temperatureC.buffer,
        grid.tempRangeC.buffer,
        grid.precipitationMm.buffer,
        grid.windEast.buffer,
        grid.windNorth.buffer,
        grid.currentEast.buffer,
        grid.currentNorth.buffer,
        grid.oceanTempAnomalyC.buffer,
        grid.riverFluxM3s.buffer,
        grid.waterBodyType.buffer,
        grid.biomeId.buffer,
        grid.koppenId.buffer,
        grid.realmId.buffer,
      ];

      const resultMsg: WorkerResultMessage = {
        type: "result",
        requestId: msg.requestId,
        data,
        grid,
      };
      workerScope.postMessage(resultMsg, transferList);
    } catch (err) {
      workerScope.postMessage({
        type: "error",
        requestId: msg.requestId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return;
  }

  if (msg.type === "renderRegion") {
    if (!cachedRegionalContext) {
      workerScope.postMessage({
        type: "error",
        renderId: msg.renderId,
        message: "世界データが未生成のため詳細領域を描画できません。",
      });
      return;
    }

    try {
      const result = renderRegionalViewport(
        cachedRegionalContext,
        msg.viewport,
        msg.width,
        msg.height,
        msg.layer,
        msg.showHydrology,
        msg.showGraticule,
        msg.showBorders ?? true,
        msg.showHumanGeo ?? true
      );

      const transferList: Transferable[] = [
        result.rgba.buffer,
        result.elevation.buffer,
        result.waterBodyType.buffer,
      ];
      for (let i = 0; i < result.riverPolylines.length; i++) {
        transferList.push(result.riverPolylines[i].points.buffer);
      }

      workerScope.postMessage(
        {
          type: "regionResult",
          renderId: msg.renderId,
          result,
          isExport: Boolean(msg.isExport),
        },
        transferList
      );
    } catch (err) {
      workerScope.postMessage({
        type: "error",
        renderId: msg.renderId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
};

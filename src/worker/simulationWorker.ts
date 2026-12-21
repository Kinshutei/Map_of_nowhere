import {
  bakeEquirectangularGrid,
  type BakedMapGrid,
} from "../renderer/mapRenderer";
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

export interface WorkerErrorMessage {
  type: "error";
  requestId: number;
  message: string;
}

export type WorkerResponseMessage =
  | WorkerProgressMessage
  | WorkerResultMessage
  | WorkerErrorMessage;

interface WorkerScopeLike {
  onmessage: ((event: MessageEvent<WorkerGenerateRequest>) => void) | null;
  postMessage(message: WorkerResponseMessage, transfer?: Transferable[]): void;
}

const workerScope = self as unknown as WorkerScopeLike;

workerScope.onmessage = (event: MessageEvent<WorkerGenerateRequest>) => {
  const msg = event.data;
  if (msg.type !== "generate") return;

  try {
    const startTime = performance.now();
    const data = generateWorld(msg.params, (stage, progress) => {
      const progressMsg: WorkerProgressMessage = {
        type: "progress",
        requestId: msg.requestId,
        stage,
        progress: progress * 0.82,
      };
      workerScope.postMessage(progressMsg);
    });

    workerScope.postMessage({
      type: "progress",
      requestId: msg.requestId,
      stage: `高精細マップ (${msg.mapWidth}×${msg.mapHeight}) と微細海岸線をベイク中`,
      progress: 0.88,
    });

    const grid = bakeEquirectangularGrid(data, msg.mapWidth, msg.mapHeight);
    data.stats.generationTimeMs = Math.round(performance.now() - startTime);

    // メインスレッドではベイク済み grid + plates + riverSegments + stats のみ使用するため、
    // 大きなメッシュ配列はコピーせず軽量化してゼロコピー転送する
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
    ];

    const resultMsg: WorkerResultMessage = {
      type: "result",
      requestId: msg.requestId,
      data,
      grid,
    };
    workerScope.postMessage(resultMsg, transferList);
  } catch (err) {
    const errorMsg: WorkerErrorMessage = {
      type: "error",
      requestId: msg.requestId,
      message: err instanceof Error ? err.message : String(err),
    };
    workerScope.postMessage(errorMsg);
  }
};

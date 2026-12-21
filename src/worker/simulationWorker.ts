import { generateWorld, type TectonicsParams, type WorldTectonicsData } from "../simulation";

export interface WorkerGenerateRequest {
  type: "generate";
  requestId: number;
  params: TectonicsParams;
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
    const data = generateWorld(msg.params, (stage, progress) => {
      const progressMsg: WorkerProgressMessage = {
        type: "progress",
        requestId: msg.requestId,
        stage,
        progress,
      };
      workerScope.postMessage(progressMsg);
    });

    // キャッシュ済みメッシュ配列は破壊しないよう、生成固有配列のみ Transferable 転送する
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
    ];

    const resultMsg: WorkerResultMessage = {
      type: "result",
      requestId: msg.requestId,
      data,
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

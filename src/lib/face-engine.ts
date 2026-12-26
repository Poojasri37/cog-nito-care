import type { StoredFace } from "./care-data";

export type DetectedFaceResult = {
  id: string;
  box: { x: number; y: number; width: number; height: number };
  descriptor: number[];
  score: number;
  expression: string;
  match: {
    matched: boolean;
    face: StoredFace | null;
    distance: number;
    confidence: number;
  };
};

type FaceApiModule = typeof import("@vladmandic/face-api");

let faceApiPromise: Promise<FaceApiModule> | null = null;
let modelsLoadedPromise: Promise<void> | null = null;

async function getFaceApi(): Promise<FaceApiModule> {
  if (!faceApiPromise) {
    faceApiPromise = import("@vladmandic/face-api");
  }
  return faceApiPromise;
}

export async function ensureFaceModelsLoaded(): Promise<void> {
  if (typeof window === "undefined") return;
  if (!modelsLoadedPromise) {
    modelsLoadedPromise = (async () => {
      const faceapi = await getFaceApi();
      const modelUrl = "/models";
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(modelUrl),
        faceapi.nets.faceLandmark68Net.loadFromUri(modelUrl),
        faceapi.nets.faceRecognitionNet.loadFromUri(modelUrl),
        faceapi.nets.faceExpressionNet.loadFromUri(modelUrl),
      ]);
    })().catch((err) => {
      modelsLoadedPromise = null;
      throw err;
    });
  }
  await modelsLoadedPromise;
}

function euclidean(a: number[], b: number[]): number {
  let sum = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

export function matchFaceDescriptor(
  descriptor: number[],
  storedFaces: StoredFace[],
  threshold = 0.56,
): DetectedFaceResult["match"] {
  let bestFace: StoredFace | null = null;
  let bestDist = Infinity;

  for (const face of storedFaces) {
    const samples =
      Array.isArray(face.descriptors) && face.descriptors.length > 0
        ? face.descriptors
        : [face.descriptor];
    for (const sample of samples) {
      if (!Array.isArray(sample) || sample.length !== 128) continue;
      const dist = euclidean(descriptor, sample);
      if (dist < bestDist) {
        bestDist = dist;
        bestFace = face;
      }
    }
  }

  if (bestFace && bestDist <= threshold) {
    const confidence = Math.max(55, Math.min(99, Math.round((1 - bestDist / 0.88) * 100)));
    return { matched: true, face: bestFace, distance: bestDist, confidence };
  }

  return {
    matched: false,
    face: null,
    distance: bestDist,
    confidence: 0,
  };
}

export async function detectFacesInMedia(
  input: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  storedFaces: StoredFace[],
): Promise<DetectedFaceResult[]> {
  await ensureFaceModelsLoaded();
  const faceapi = await getFaceApi();

  const detections = await faceapi
    .detectAllFaces(input, new faceapi.TinyFaceDetectorOptions({ inputSize: 416, scoreThreshold: 0.45 }))
    .withFaceLandmarks()
    .withFaceExpressions()
    .withFaceDescriptors();

  return detections.map((det, idx) => {
    const box = det.detection.box;
    const descriptor = Array.from(det.descriptor);
    const exprEntries = Object.entries(det.expressions as unknown as Record<string, number>);
    exprEntries.sort((a, b) => b[1] - a[1]);
    const topExpression = exprEntries[0]?.[0] ?? "neutral";

    return {
      id: `det-${idx}-${Math.round(box.x)}-${Math.round(box.y)}`,
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      descriptor,
      score: Math.round(det.detection.score * 100),
      expression: topExpression,
      match: matchFaceDescriptor(descriptor, storedFaces),
    };
  });
}

export function cropFaceThumbnail(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  box: { x: number; y: number; width: number; height: number },
): string {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  const padX = box.width * 0.25;
  const padY = box.height * 0.25;
  const sx = Math.max(0, Math.floor(box.x - padX));
  const sy = Math.max(0, Math.floor(box.y - padY));
  const sw = Math.min(srcW - sx, Math.ceil(box.width + padX * 2));
  const sh = Math.min(srcH - sy, Math.ceil(box.height + padY * 2));

  const canvas = document.createElement("canvas");
  canvas.width = 160;
  canvas.height = 160;
  const ctx = canvas.getContext("2d");
  if (!ctx || sw <= 0 || sh <= 0) return "";
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, 160, 160);
  return canvas.toDataURL("image/jpeg", 0.82);
}

export function captureFrameDataUrl(video: HTMLVideoElement, maxWidth = 640): string {
  const scale = Math.min(1, maxWidth / Math.max(1, video.videoWidth));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.78);
}

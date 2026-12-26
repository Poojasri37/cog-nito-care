import { createFileRoute } from "@tanstack/react-router";
import {
  Activity,
  Camera,
  CameraOff,
  Eye,
  Plus,
  ScanFace,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/AppShell";
import type { StoredFace } from "@/lib/care-data";
import { useCare } from "@/lib/care-store";
import { speak } from "@/lib/companion-client";
import { apiUrl } from "@/lib/api-url";
import {
  captureFrameDataUrl,
  cropFaceThumbnail,
  detectFacesInMedia,
  ensureFaceModelsLoaded,
  type DetectedFaceResult,
} from "@/lib/face-engine";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/perception")({
  head: () => ({
    meta: [
      { title: "Multimodal Perception — CareCompanion AI" },
      {
        name: "description",
        content:
          "Real-time multi-face detection, capture, MongoDB face memory storage, and AI vision object finding.",
      },
      { property: "og:title", content: "Multimodal Perception — CareCompanion AI" },
      {
        property: "og:description",
        content: "Real-time multi-face recognition and AI vision object finding stored in MongoDB.",
      },
    ],
  }),
  component: Perception,
});

type PendingCapture = {
  tempId: string;
  descriptor: number[];
  imageDataUrl: string;
  expression: string;
  name: string;
  relation: string;
  factsText: string;
  linkToFaceId: string;
};

function Perception() {
  const {
    state,
    ownerId,
    syncStatus,
    addAlert,
    addObject,
    enrollFace,
    markFaceSeen,
    deleteFace,
    refreshFromDb,
    setShortTerm,
    trace,
  } = useCare();

  const [streamOn, setStreamOn] = useState(false);
  const [modelsReady, setModelsReady] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [detections, setDetections] = useState<DetectedFaceResult[]>([]);
  const [recognizedNow, setRecognizedNow] = useState<
    Array<{ face: StoredFace; confidence: number; expression: string }>
  >([]);
  const [pendingCaptures, setPendingCaptures] = useState<PendingCapture[]>([]);
  const [savingFace, setSavingFace] = useState(false);
  const [motion, setMotion] = useState<number[]>([]);
  const [visionSummary, setVisionSummary] = useState("");
  const [visionLoading, setVisionLoading] = useState(false);
  const [objectHit, setObjectHit] = useState<(typeof state.profile.objects)[number] | null>(null);
  const [newObjName, setNewObjName] = useState("");
  const [newObjPlace, setNewObjPlace] = useState("");

  const videoRef = useRef<HTMLVideoElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  const motionCanvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevFrame = useRef<Uint8ClampedArray | null>(null);
  const lastSpokenRef = useRef<Record<string, number>>({});
  const facesRef = useRef<StoredFace[]>(state.faces);
  const detectingRef = useRef(false);
  const peakMotionAtRef = useRef<number>(0);
  const lastMotionAtRef = useRef<number>(Date.now());
  const fallAlertCooldownRef = useRef<number>(0);

  facesRef.current = state.faces;

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const drawOverlay = useCallback((results: DetectedFaceResult[]) => {
    const video = videoRef.current;
    const canvas = overlayRef.current;
    if (!video || !canvas) return;
    const w = video.clientWidth || video.videoWidth || 640;
    const h = video.clientHeight || video.videoHeight || 480;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    if (!video.videoWidth || !video.videoHeight) return;
    const scaleX = w / video.videoWidth;
    const scaleY = h / video.videoHeight;

    results.forEach((det, index) => {
      const boxW = det.box.width * scaleX;
      const boxH = det.box.height * scaleY;
      // Video has -scale-x-100 mirror CSS, so mirror X on canvas for exact alignment
      const boxX = w - (det.box.x * scaleX + boxW);
      const boxY = det.box.y * scaleY;

      const matched = det.match.matched && det.match.face;
      const color = matched ? "#10b981" : "#f59e0b";
      const label = matched
        ? `This is ${det.match.face!.name} (${det.match.face!.relation}) · ${det.match.confidence}%`
        : `Unknown face #${index + 1} · ${det.expression}`;

      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 12);
      ctx.stroke();

      ctx.font = "bold 13px sans-serif";
      const textWidth = ctx.measureText(label).width;
      const pillX = Math.max(4, Math.min(w - textWidth - 18, boxX));
      const pillY = Math.max(26, boxY - 8);

      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(pillX, pillY - 22, textWidth + 16, 24, 6);
      ctx.fill();

      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, pillX + 8, pillY - 6);
    });
  }, []);

  async function startCamera() {
    try {
      setModelsLoading(true);
      const s = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" },
      });
      streamRef.current = s;
      if (videoRef.current) {
        videoRef.current.srcObject = s;
        await videoRef.current.play().catch(() => undefined);
      }
      setStreamOn(true);
      trace("VisionAgent", "Live camera started");
      await ensureFaceModelsLoaded();
      setModelsReady(true);
      trace("VisionAgent", "Real-time multi-face neural models loaded");
    } catch (error) {
      console.error(error);
      toast.error("Could not access camera or load face models. Check browser camera permission.");
    } finally {
      setModelsLoading(false);
    }
  }

  function stopCamera() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setStreamOn(false);
    setDetections([]);
    const canvas = overlayRef.current;
    if (canvas) {
      canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    }
    trace("VisionAgent", "Live camera stopped");
  }

  // Real-time multi-face detection loop
  useEffect(() => {
    if (!streamOn || !modelsReady) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      const video = videoRef.current;
      if (cancelled || !video || video.readyState < 2 || detectingRef.current) return;
      detectingRef.current = true;
      try {
        const results = await detectFacesInMedia(video, facesRef.current);
        if (cancelled) return;
        setDetections(results);
        drawOverlay(results);

        const matchedPeople = results
          .filter((r) => r.match.matched && r.match.face)
          .map((r) => ({
            face: r.match.face!,
            confidence: r.match.confidence,
            expression: r.expression,
          }));
        setRecognizedNow(matchedPeople);

        const now = Date.now();
        for (const item of matchedPeople) {
          const last = lastSpokenRef.current[item.face.id] ?? 0;
          if (now - last > 30_000) {
            lastSpokenRef.current[item.face.id] = now;
            const preferred = state.profile.patient.preferredName || "there";
            const msg = `Hello ${preferred}, this is ${item.face.name} — your ${item.face.relation.toLowerCase()}.`;
            speak(msg);
            toast.success(`Recognised: This is ${item.face.name} (${item.face.relation})`);
            setShortTerm({ recentPerson: item.face.name });
            void markFaceSeen(item.face.id, item.confidence);
            trace("VisionAgent", `Recognised ${item.face.name} (${item.confidence}% match)`);
          }
        }
      } catch (err) {
        console.warn("Face detection tick error:", err);
      } finally {
        detectingRef.current = false;
      }
    }, 550);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [streamOn, modelsReady, drawOverlay, markFaceSeen, setShortTerm, state.profile.patient.preferredName, trace]);

  // Real in-browser motion estimation via frame differencing (no simulated data)
  useEffect(() => {
    if (!streamOn) return;
    let raf = 0;
    let last = 0;
    const loop = (t: number) => {
      raf = requestAnimationFrame(loop);
      const v = videoRef.current;
      const c = motionCanvasRef.current;
      if (t - last < 250) return;
      last = t;
      if (!v || !c || v.readyState < 2) return;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(v, 0, 0, 64, 48);
      const d = ctx.getImageData(0, 0, 64, 48).data;
      let diff = 0;
      if (prevFrame.current) {
        for (let i = 0; i < d.length; i += 4) diff += Math.abs(d[i] - prevFrame.current[i]);
      }
      prevFrame.current = new Uint8ClampedArray(d);
      const level = Math.min(100, diff / 800);
      const now = Date.now();
      if (level > 55) peakMotionAtRef.current = now;
      if (level > 8) lastMotionAtRef.current = now;
      // Real fall-risk heuristic: sudden high motion spike followed by 12s complete stillness
      if (
        peakMotionAtRef.current > 0 &&
        now - peakMotionAtRef.current > 12_000 &&
        now - lastMotionAtRef.current > 12_000 &&
        now - fallAlertCooldownRef.current > 60_000
      ) {
        fallAlertCooldownRef.current = now;
        peakMotionAtRef.current = 0;
        addAlert({
          level: "critical",
          kind: "fall_risk",
          message: "Camera detected sudden high movement followed by stillness.",
        });
        toast.error("Sudden movement followed by stillness — caregiver alerted");
      }
      setMotion((m) => [...m.slice(-59), level]);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [streamOn, addAlert]);

  function captureDetectedFaces() {
    const video = videoRef.current;
    if (!video || !streamOn) {
      toast.error("Start the camera first to capture faces.");
      return;
    }
    if (!detections.length) {
      toast.info("No face currently detected in frame. Look at the camera and try again.");
      return;
    }
    const items: PendingCapture[] = detections.map((det, idx) => ({
      tempId: `${Date.now()}-${idx}`,
      descriptor: det.descriptor,
      imageDataUrl: cropFaceThumbnail(video, det.box),
      expression: det.expression,
      name: det.match.matched && det.match.face ? det.match.face.name : "",
      relation: det.match.matched && det.match.face ? det.match.face.relation : "",
      factsText: "",
      linkToFaceId: det.match.matched && det.match.face ? det.match.face.id : "",
    }));
    setPendingCaptures(items);
    toast.success(`Captured ${items.length} face${items.length === 1 ? "" : "s"} — enter details to store in MongoDB.`);
  }

  async function enrollFromPhoto(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setModelsLoading(true);
    try {
      await ensureFaceModelsLoaded();
      setModelsReady(true);
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.src = url;
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error("Could not read image"));
      });
      const results = await detectFacesInMedia(img, state.faces);
      URL.revokeObjectURL(url);
      if (!results.length) {
        toast.error("No clear face detected in that photo.");
        return;
      }
      const items: PendingCapture[] = results.map((det, idx) => ({
        tempId: `${Date.now()}-${idx}`,
        descriptor: det.descriptor,
        imageDataUrl: cropFaceThumbnail(img, det.box),
        expression: det.expression,
        name: det.match.matched && det.match.face ? det.match.face.name : "",
        relation: det.match.matched && det.match.face ? det.match.face.relation : "",
        factsText: "",
        linkToFaceId: det.match.matched && det.match.face ? det.match.face.id : "",
      }));
      setPendingCaptures(items);
      toast.success(`Detected ${items.length} face${items.length === 1 ? "" : "s"} in photo.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not process photo.");
    } finally {
      setModelsLoading(false);
    }
  }

  async function saveCapture(item: PendingCapture) {
    if (!item.linkToFaceId && (!item.name.trim() || !item.relation.trim())) {
      toast.error("Please enter both name and relationship.");
      return;
    }
    setSavingFace(true);
    try {
      const targetFace = state.faces.find((f) => f.id === item.linkToFaceId);
      const saved = await enrollFace({
        faceId: item.linkToFaceId || undefined,
        name: targetFace ? targetFace.name : item.name.trim(),
        relation: targetFace ? targetFace.relation : item.relation.trim(),
        facts: item.factsText
          .split(/[;\n]/)
          .map((s) => s.trim())
          .filter(Boolean),
        descriptor: item.descriptor,
        imageDataUrl: item.imageDataUrl,
      });
      setPendingCaptures((prev) => prev.filter((p) => p.tempId !== item.tempId));
      toast.success(`Saved ${saved.name} (${saved.relation}) to MongoDB face memory!`);
      trace("VisionAgent", `Stored real face embedding for ${saved.name}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save face.");
    } finally {
      setSavingFace(false);
    }
  }

  async function scanSceneWithAI() {
    if (!videoRef.current || !streamOn) {
      toast.error("Start the camera first to scan the room.");
      return;
    }
    setVisionLoading(true);
    try {
      const imageDataUrl = captureFrameDataUrl(videoRef.current, 640);
      const res = await fetch(apiUrl("/api/vision/analyze"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ownerId, imageDataUrl }),
      });
      const data = (await res.json()) as {
        summary?: string;
        objects?: Array<{ name: string; usual: string }>;
        error?: string;
      };
      if (!res.ok || !data.summary) {
        throw new Error(data.error ?? "Vision analysis failed");
      }
      setVisionSummary(data.summary);
      speak(data.summary);
      await refreshFromDb();
      toast.success(
        `AI Vision detected ${data.objects?.length ?? 0} object(s) and stored observation in MongoDB.`,
      );
      trace("VisionAgent", `AI Vision scanned frame: ${data.summary.slice(0, 60)}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Vision scan failed.");
    } finally {
      setVisionLoading(false);
    }
  }

  function findObject(o: (typeof state.profile.objects)[number]) {
    setObjectHit(o);
    speak(`Your ${o.name.toLowerCase()} are usually ${o.usual.toLowerCase()}.`);
    trace("VisionAgent", `Object memory lookup: ${o.name}`);
  }

  const current = motion[motion.length - 1] ?? 0;
  const activity = !streamOn
    ? "Camera off"
    : current > 40
      ? "Active movement"
      : current > 8
        ? "Gentle movement"
        : "Resting / still";

  return (
    <div>
      <PageHeader eyebrow="Real-time Vision & Face Memory" title="Multimodal Perception">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold",
              syncStatus === "synced"
                ? "bg-emerald-500/15 text-emerald-700"
                : "bg-amber-500/15 text-amber-700",
            )}
          >
            MongoDB: {syncStatus === "synced" ? "Connected" : syncStatus}
          </span>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-semibold hover:bg-secondary">
            <Upload className="h-4 w-4" /> Enroll from photo
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => {
                void enrollFromPhoto(e.currentTarget.files);
                e.currentTarget.value = "";
              }}
            />
          </label>
          {streamOn ? (
            <button
              onClick={stopCamera}
              className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 font-semibold"
            >
              <CameraOff className="h-4 w-4" /> Stop camera
            </button>
          ) : (
            <button
              onClick={startCamera}
              disabled={modelsLoading}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 font-semibold text-primary-foreground disabled:opacity-60"
            >
              <Camera className="h-4 w-4" /> {modelsLoading ? "Loading models…" : "Use my camera"}
            </button>
          )}
        </div>
      </PageHeader>

      <div className="grid gap-6 px-6 py-6 md:px-10 xl:grid-cols-[1.45fr_1fr]">
        <div>
          <div className="relative aspect-[4/3] overflow-hidden rounded-2xl border border-border bg-sidebar">
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className={cn("h-full w-full object-cover -scale-x-100", !streamOn && "hidden")}
            />
            <canvas
              ref={overlayRef}
              className={cn("pointer-events-none absolute inset-0 h-full w-full", !streamOn && "hidden")}
            />

            {!streamOn && (
              <div className="flex h-full flex-col items-center justify-center p-6 text-center text-sidebar-foreground">
                <Eye className="h-12 w-12 text-primary opacity-80" />
                <h2 className="mt-3 text-xl font-semibold">Live Multi-Face Camera Ready</h2>
                <p className="mt-1 max-w-md text-sm opacity-75">
                  Click <b>Use my camera</b> to detect multiple faces in real time, capture &amp; store
                  new people in MongoDB, and automatically recognise returning visitors.
                </p>
                <button
                  onClick={startCamera}
                  disabled={modelsLoading}
                  className="mt-5 inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-3 font-semibold text-primary-foreground"
                >
                  <Camera className="h-4 w-4" /> {modelsLoading ? "Starting…" : "Start Live Camera"}
                </button>
              </div>
            )}

            <div className="absolute bottom-3 left-3 flex flex-wrap items-center gap-2">
              <span className="rounded-lg bg-background/90 px-3 py-1.5 text-xs font-semibold">
                {streamOn ? "LIVE CAMERA" : "STANDBY"} · {activity}
              </span>
              {streamOn && (
                <span className="rounded-lg bg-background/90 px-3 py-1.5 text-xs font-semibold">
                  {detections.length} face{detections.length === 1 ? "" : "s"} in view
                </span>
              )}
            </div>
            <canvas ref={motionCanvasRef} width={64} height={48} className="hidden" />
          </div>

          {streamOn && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                onClick={captureDetectedFaces}
                className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground"
              >
                <UserPlus className="h-4 w-4" /> Capture &amp; Store Face(s) ({detections.length})
              </button>
              <button
                onClick={scanSceneWithAI}
                disabled={visionLoading}
                className="inline-flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm font-semibold hover:bg-secondary disabled:opacity-60"
              >
                <Sparkles className="h-4 w-4 text-primary" />{" "}
                {visionLoading ? "Analyzing frame…" : "Scan room & objects (AI Vision)"}
              </button>
            </div>
          )}

          {visionSummary && (
            <div className="mt-3 rounded-2xl border border-primary/30 bg-primary/5 p-4 text-sm">
              <b className="text-primary">AI Vision observation (saved to MongoDB):</b> {visionSummary}
            </div>
          )}

          {recognizedNow.length > 0 && (
            <div className="mt-4 space-y-2">
              {recognizedNow.map(({ face, confidence, expression }) => (
                <div
                  key={face.id}
                  className="flex items-center gap-4 rounded-2xl border-2 border-emerald-500/40 bg-emerald-500/10 p-4"
                >
                  {face.imageDataUrl && (
                    <img
                      src={face.imageDataUrl}
                      alt={face.name}
                      className="h-14 w-14 rounded-xl object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-lg font-bold text-emerald-800">
                      <UserCheck className="h-5 w-5" />
                      This is {face.name} — {face.relation} ({confidence}% match)
                    </div>
                    <div className="text-xs text-muted-foreground">
                      Expression: {expression} · Visits recorded: {face.visitCount}
                    </div>
                    {face.facts.length > 0 && (
                      <ul className="mt-1 list-disc pl-4 text-sm">
                        {face.facts.map((fact) => (
                          <li key={fact}>{fact}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-4 rounded-2xl border border-border bg-card p-4">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Activity className="h-4 w-4 text-primary" /> Live movement signal (frame differencing)
            </div>
            {motion.length > 0 ? (
              <div className="mt-3 flex h-20 items-end gap-[2px]">
                {motion.map((m, i) => (
                  <div
                    key={i}
                    className="flex-1 rounded-t bg-primary/70"
                    style={{ height: `${Math.max(3, m)}%` }}
                  />
                ))}
              </div>
            ) : (
              <p className="mt-2 text-sm text-muted-foreground">
                Start the camera to measure real in-browser movement and stillness.
              </p>
            )}
          </div>
        </div>

        <div className="space-y-6">
          {pendingCaptures.length > 0 && (
            <section className="rounded-2xl border-2 border-primary bg-card p-5">
              <h2 className="flex items-center gap-2 text-xl">
                <UserPlus className="h-5 w-5 text-primary" /> Store Captured Face(s)
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Each captured face includes its 128-d biometric embedding and snapshot stored in MongoDB.
              </p>
              <div className="mt-4 space-y-4">
                {pendingCaptures.map((item, idx) => (
                  <div key={item.tempId} className="space-y-3 rounded-xl border border-border bg-secondary/40 p-3">
                    <div className="flex items-center gap-3">
                      {item.imageDataUrl && (
                        <img
                          src={item.imageDataUrl}
                          alt={`Captured face ${idx + 1}`}
                          className="h-16 w-16 rounded-xl object-cover"
                        />
                      )}
                      <div className="text-sm">
                        <b>Face #{idx + 1}</b>
                        <div className="text-xs text-muted-foreground">
                          Expression: {item.expression} · 128-d vector ready
                        </div>
                      </div>
                    </div>

                    {state.faces.length > 0 && (
                      <label className="block text-xs font-medium">
                        Add angle to existing person (optional)
                        <select
                          value={item.linkToFaceId}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPendingCaptures((prev) =>
                              prev.map((p) => (p.tempId === item.tempId ? { ...p, linkToFaceId: val } : p)),
                            );
                          }}
                          className="mt-1 w-full rounded-lg border border-border bg-background px-2 py-1.5 text-sm"
                        >
                          <option value="">Enroll as new person</option>
                          {state.faces.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.name} ({f.relation})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {!item.linkToFaceId && (
                      <>
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            placeholder="Person's name"
                            value={item.name}
                            onChange={(e) => {
                              const val = e.target.value;
                              setPendingCaptures((prev) =>
                                prev.map((p) => (p.tempId === item.tempId ? { ...p, name: val } : p)),
                              );
                            }}
                            className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                          />
                          <input
                            placeholder="Relation (e.g. Daughter)"
                            value={item.relation}
                            onChange={(e) => {
                              const val = e.target.value;
                              setPendingCaptures((prev) =>
                                prev.map((p) =>
                                  p.tempId === item.tempId ? { ...p, relation: val } : p,
                                ),
                              );
                            }}
                            className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
                          />
                        </div>
                        <textarea
                          rows={2}
                          placeholder="Helpful facts to remind Maggie (optional, one per line)"
                          value={item.factsText}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPendingCaptures((prev) =>
                              prev.map((p) =>
                                p.tempId === item.tempId ? { ...p, factsText: val } : p,
                              ),
                            );
                          }}
                          className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
                        />
                      </>
                    )}

                    <div className="flex gap-2">
                      <button
                        disabled={savingFace}
                        onClick={() => void saveCapture(item)}
                        className="rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
                      >
                        {savingFace ? "Saving…" : "Save to MongoDB"}
                      </button>
                      <button
                        onClick={() =>
                          setPendingCaptures((prev) => prev.filter((p) => p.tempId !== item.tempId))
                        }
                        className="rounded-lg border border-border px-3 py-2 text-sm"
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="flex items-center gap-2 text-xl">
              <ScanFace className="h-5 w-5 text-primary" /> Stored Face Memory ({state.faces.length})
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Real face descriptors saved in MongoDB. Whenever someone appears on camera again,
              they are recognised automatically.
            </p>
            {state.faces.length === 0 ? (
              <p className="mt-4 rounded-xl bg-secondary p-4 text-sm text-muted-foreground">
                No faces enrolled yet. Start the camera or upload a photo, then click{" "}
                <b>Capture &amp; Store Face(s)</b>.
              </p>
            ) : (
              <ul className="mt-4 max-h-80 space-y-2 overflow-auto">
                {state.faces.map((f) => (
                  <li
                    key={f.id}
                    className="flex items-center gap-3 rounded-xl border border-border bg-secondary/40 p-2.5"
                  >
                    {f.imageDataUrl ? (
                      <img
                        src={f.imageDataUrl}
                        alt={f.name}
                        className="h-12 w-12 rounded-lg object-cover"
                      />
                    ) : (
                      <span
                        className="grid h-12 w-12 place-items-center rounded-lg font-bold text-white"
                        style={{ background: `oklch(0.55 0.1 ${f.hue})` }}
                      >
                        {f.initials}
                      </span>
                    )}
                    <div className="min-w-0 flex-1 text-sm">
                      <div className="font-semibold">
                        {f.name} <span className="font-normal text-muted-foreground">· {f.relation}</span>
                      </div>
                      <div className="text-xs text-muted-foreground">
                        Seen {f.visitCount}× · Last {new Date(f.lastSeen).toLocaleString("en-GB")}
                      </div>
                    </div>
                    <button
                      onClick={() => void deleteFace(f.id)}
                      aria-label={`Remove ${f.name}`}
                      className="rounded-lg p-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="flex items-center gap-2 text-xl">
              <Search className="h-5 w-5 text-primary" /> Object finder
            </h2>
            <div className="mt-3 flex flex-wrap gap-2">
              {state.profile.objects.map((o) => (
                <button
                  key={o.name}
                  onClick={() => findObject(o)}
                  className={cn(
                    "rounded-full border px-3 py-1.5 text-sm",
                    objectHit?.name === o.name
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border",
                  )}
                >
                  {o.name}
                </button>
              ))}
            </div>
            {objectHit && (
              <p className="mt-3 rounded-xl bg-accent/25 p-3 text-lg">
                Your <b>{objectHit.name.toLowerCase()}</b>: {objectHit.usual}.
              </p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newObjName.trim() || !newObjPlace.trim()) return;
                addObject({ name: newObjName.trim(), usual: newObjPlace.trim() });
                toast.success(`Saved ${newObjName.trim()} location to MongoDB`);
                setNewObjName("");
                setNewObjPlace("");
              }}
              className="mt-4 flex flex-col gap-2 border-t border-border pt-3 sm:flex-row"
            >
              <input
                value={newObjName}
                onChange={(e) => setNewObjName(e.target.value)}
                placeholder="Item (e.g. Keys)"
                className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
              <input
                value={newObjPlace}
                onChange={(e) => setNewObjPlace(e.target.value)}
                placeholder="Where it is kept"
                className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm"
              />
              <button className="inline-flex items-center justify-center gap-1 rounded-xl bg-primary px-3 py-2 text-sm font-semibold text-primary-foreground">
                <Plus className="h-4 w-4" /> Save
              </button>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}

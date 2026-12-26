import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { apiUrl } from "./api-url";
import {
  FAMILY,
  MEDICATIONS,
  OBJECTS,
  PATIENT,
  SEED_FACTS,
  seedAlerts,
  seedEpisodes,
  seedMovement,
  seedScores,
  type Alert,
  type ChatMessage,
  type Episode,
  type FamilyMember,
  type GameScore,
  type Medication,
  type MemoryCategory,
  type MovementSession,
  type Note,
  type Photo,
  type SemanticFact,
  type StoredFace,
  type VitalReading,
  type VoiceLog,
} from "./care-data";
import { getCurrentLocalAccount, getLocalSession, type LocalSession } from "./local-accounts";

type ShortTerm = {
  currentActivity: string;
  recentPerson: string | null;
  mood: "calm" | "content" | "anxious" | "confused";
  messages: ChatMessage[];
};

export type SyncStatus = "connecting" | "synced" | "offline";

export type CareState = {
  isDemo: boolean;
  profile: {
    patient: typeof PATIENT;
    family: FamilyMember[];
    medications: Medication[];
    objects: typeof OBJECTS;
  };
  photos: Photo[];
  shortTerm: ShortTerm;
  episodes: Episode[];
  facts: SemanticFact[];
  alerts: Alert[];
  scores: GameScore[];
  movement: MovementSession[];
  notes: Note[];
  medsTaken: Record<string, string>; // medId -> date (YYYY-MM-DD)
  agentTrace: { id: string; step: string; detail: string; timestamp: number }[];
  voiceLogs: VoiceLog[];
  faces: StoredFace[];
  vitals: VitalReading[];
};

const KEY = "carecompanion-state-v1";
const uid = () => Math.random().toString(36).slice(2, 10);
const today = () => new Date().toISOString().slice(0, 10);

function getOwnerId(session: LocalSession): string {
  return session.role === "demo" ? "demo" : session.dataOwnerId;
}

function initial(session: LocalSession = { role: "demo" }): CareState {
  const now = Date.now();
  const account = session.role === "demo" ? null : getCurrentLocalAccount();
  const isDemo = session.role === "demo";
  const profile = isDemo
    ? { patient: PATIENT, family: FAMILY, medications: MEDICATIONS, objects: OBJECTS }
    : {
        patient: {
          ...PATIENT,
          name: account?.patientName ?? "Patient",
          preferredName: account?.preferredName ?? "there",
          age: 0,
          condition: "",
          home: "",
          formerCareer: "",
          calmingTopics: [],
          triggers: [],
        },
        family: account?.caregiverName
          ? [
              {
                id: `caregiver-${account.id}`,
                name: account.caregiverName,
                relation: "Caregiver",
                initials: account.caregiverName
                  .split(/\s+/)
                  .map((part) => part[0] ?? "")
                  .join("")
                  .slice(0, 2)
                  .toUpperCase(),
                hue: 175,
                facts: [],
                lastVisit: "—",
              },
            ]
          : [],
        medications: [],
        objects: [],
      };
  return {
    isDemo,
    profile,
    photos: [],
    shortTerm: { currentActivity: "idle", recentPerson: null, mood: "calm", messages: [] },
    episodes: isDemo ? seedEpisodes(now) : [],
    facts: isDemo ? SEED_FACTS : [],
    alerts: isDemo ? seedAlerts(now) : [],
    scores: isDemo ? seedScores(now) : [],
    movement: isDemo ? seedMovement(now) : [],
    notes: isDemo
      ? [
          {
            id: "n1",
            author: "Sarah (daughter)",
            text: "Mum was cheerful on Sunday. Loved talking about the Cornwall photos.",
            timestamp: now - 6 * 86400000,
          },
        ]
      : [],
    medsTaken: {},
    agentTrace: [],
    voiceLogs: [],
    faces: [],
    vitals: [],
  };
}

/* ---------- Memory formation pipeline (fallback deterministic extractor) ---------- */
export type MemoryCandidate = {
  category: MemoryCategory;
  type: string;
  description: string;
  person?: string;
  importance: number;
};

export function extractMemories(
  text: string,
  family: FamilyMember[] = FAMILY,
  objects: typeof OBJECTS = OBJECTS,
): {
  candidates: MemoryCandidate[];
  signals: { confusion: boolean; agitation: boolean; object?: string };
} {
  const t = text.toLowerCase();
  const candidates: MemoryCandidate[] = [];
  const person = family.find((f) => t.includes(f.name.toLowerCase()));
  const confusion =
    /(where am i|what day|who are you|i don'?t know where|lost|where is arthur|confused|what year)/.test(
      t,
    );
  const agitation = /(scared|frightened|angry|go home|leave me|help me|upset|afraid|worried)/.test(t);
  const obj = objects.find((o) => t.includes(o.name.toLowerCase().split(" ").pop()!));
  if (person)
    candidates.push({
      category: "FAMILY_RELATIONSHIP",
      type: "mentioned_person",
      description: `Mentioned ${person.name}: "${text.slice(0, 120)}"`,
      person: person.name,
      importance: 0.75,
    });
  if (/(remember when|when i was|as a girl|used to|childhood|my father|my mother)/.test(t))
    candidates.push({
      category: "CONVERSATION_MEMORY",
      type: "childhood_memory",
      description: `Shared a memory: "${text.slice(0, 120)}"`,
      importance: 0.82,
    });
  if (/(i love|i like|my favourite|my favorite|i enjoy)/.test(t))
    candidates.push({
      category: "PREFERENCE",
      type: "preference",
      description: `Expressed a preference: "${text.slice(0, 120)}"`,
      importance: 0.75,
    });
  if (/(next week|tomorrow|on friday|birthday|play|appointment|coming to)/.test(t))
    candidates.push({
      category: "IMPORTANT_EVENT",
      type: "upcoming_event",
      description: `Mentioned an upcoming event: "${text.slice(0, 120)}"`,
      importance: 0.8,
    });
  if (obj)
    candidates.push({
      category: "SAFETY_EVENT",
      type: "misplaced_object",
      description: `Looking for ${obj.name.toLowerCase()}.`,
      importance: 0.6,
    });
  if (confusion)
    candidates.push({
      category: "SAFETY_EVENT",
      type: "confusion",
      description: `Showed signs of disorientation: "${text.slice(0, 120)}"`,
      importance: 0.9,
    });
  if (candidates.length === 0) {
    candidates.push({
      category: "VOICE_MEMORY",
      type: "spoken_memory",
      description: `Said: "${text.slice(0, 160)}"`,
      importance: 0.6,
    });
  }
  return {
    candidates: candidates.filter((c) => c.importance >= 0.55),
    signals: { confusion, agitation, object: obj?.name },
  };
}

/* ---------- Retrieval (keyword + recency + importance scoring) ---------- */
export function retrieve(state: CareState, query: string, k = 6) {
  const words = query
    .toLowerCase()
    .split(/\W+/)
    .filter((w) => w.length > 2);
  const now = Date.now();
  const scoreText = (s: string) =>
    words.reduce((a, w) => a + (s.toLowerCase().includes(w) ? 1 : 0), 0);
  const eps = state.episodes
    .map((e) => ({
      e,
      s:
        scoreText(e.description + " " + (e.person ?? "")) * 1.5 +
        e.importance +
        Math.max(0, 1 - (now - e.timestamp) / (14 * 86400000)) * 0.5,
    }))
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map((x) => x.e);
  const facts = state.facts
    .map((f) => ({
      f,
      s: scoreText(`${f.subject} ${f.relation} ${f.object}`) + f.confidence * 0.2,
    }))
    .sort((a, b) => b.s - a.s)
    .slice(0, k + 4)
    .map((x) => x.f);
  return { episodes: eps, facts };
}

export function buildContext(state: CareState, query: string) {
  const { episodes, facts } = retrieve(state, query);
  const hour = new Date().getHours();
  const dueMeds = state.profile.medications.filter(
    (m) => state.medsTaken[m.id] !== today() && parseInt(m.time) <= hour,
  );
  return {
    patient: state.profile.patient,
    now: new Date().toLocaleString("en-GB", {
      weekday: "long",
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
    }),
    shortTerm: {
      activity: state.shortTerm.currentActivity,
      recentPerson: state.shortTerm.recentPerson,
      mood: state.shortTerm.mood,
    },
    family: state.profile.family.map((f) => `${f.name} — ${f.relation}: ${f.facts.join("; ")}`),
    knownFaces: state.faces.map(
      (f) =>
        `${f.name} (${f.relation}), seen ${f.visitCount} times, last seen ${new Date(f.lastSeen).toLocaleString("en-GB")}`,
    ),
    recentVoiceMemories: state.voiceLogs
      .slice(0, 5)
      .map((v) => `[${new Date(v.timestamp).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}] "${v.transcript}"`),
    facts: facts.map((f) => `${f.subject} ${f.relation} ${f.object}`),
    episodes: episodes.map(
      (e) =>
        `[${new Date(e.timestamp).toLocaleDateString("en-GB", { weekday: "short" })}] ${e.description}`,
    ),
    dueMedications: dueMeds.map((m) => `${m.name} ${m.dose} at ${m.time} (${m.purpose})`),
    objects: state.profile.objects.map((o) => `${o.name}: ${o.usual}`),
  };
}

/* ---------- Store ---------- */
type Ctx = {
  state: CareState;
  ownerId: string;
  syncStatus: SyncStatus;
  hydrated: boolean;
  refreshFromDb: () => Promise<void>;
  addMessage: (role: ChatMessage["role"], text: string) => ChatMessage;
  updateMessage: (id: string, text: string) => void;
  clearConversation: () => void;
  addEpisode: (e: Omit<Episode, "id" | "timestamp">) => void;
  deleteEpisode: (id: string) => void;
  addFact: (f: Omit<SemanticFact, "id">) => void;
  deleteFact: (id: string) => void;
  addAlert: (a: Omit<Alert, "id" | "timestamp" | "resolved">) => void;
  resolveAlert: (id: string) => void;
  addScore: (s: Omit<GameScore, "id" | "timestamp">) => void;
  addMovement: (m: Omit<MovementSession, "id" | "timestamp">) => void;
  addNote: (author: string, text: string) => void;
  addVital: (v: Omit<VitalReading, "id" | "timestamp">) => void;
  takeMed: (id: string) => void;
  addMedication: (m: Omit<Medication, "id">) => void;
  removeMedication: (id: string) => void;
  addObject: (o: { name: string; usual: string }) => void;
  removeObject: (name: string) => void;
  updatePatient: (patch: Partial<typeof PATIENT>) => void;
  setShortTerm: (p: Partial<Omit<ShortTerm, "messages">>) => void;
  addPhoto: (photo: Omit<Photo, "id">) => void;
  removePhoto: (id: string) => void;
  trace: (step: string, detail: string) => void;
  processUtterance: (text: string) => ReturnType<typeof extractMemories>;
  processUtteranceWithAI: (
    text: string,
    source?: "voice" | "text",
  ) => Promise<{
    voiceLogId?: string;
    signals: { confusion: boolean; agitation: boolean; object?: string };
    episodesCount: number;
    factsCount: number;
  }>;
  updateVoiceLogReply: (voiceLogId: string, reply: string, agent: string) => void;
  enrollFace: (input: {
    faceId?: string;
    name: string;
    relation: string;
    facts: string[];
    descriptor: number[];
    imageDataUrl: string;
  }) => Promise<StoredFace>;
  markFaceSeen: (faceId: string, confidence: number) => Promise<void>;
  deleteFace: (faceId: string) => Promise<void>;
  reset: () => void;
};

const CareContext = createContext<Ctx | null>(null);

export function CareProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<CareState>(initial);
  const [hydrated, setHydrated] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("connecting");
  const [activeSession, setActiveSession] = useState<LocalSession>({ role: "demo" });
  const ownerIdRef = useRef("demo");

  const ownerId = getOwnerId(activeSession);
  ownerIdRef.current = ownerId;

  const persistAction = useCallback(
    async (action: string, payload?: Record<string, unknown>) => {
      try {
        const res = await fetch(apiUrl("/api/state"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ownerId: ownerIdRef.current, action, payload }),
        });
        if (res.ok) setSyncStatus("synced");
        else setSyncStatus("offline");
      } catch {
        setSyncStatus("offline");
      }
    },
    [],
  );

  const loadFromDb = useCallback(async (session: LocalSession) => {
    const oid = getOwnerId(session);
    setSyncStatus("connecting");
    try {
      const res = await fetch(apiUrl(`/api/state?ownerId=${encodeURIComponent(oid)}`));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as { state?: CareState };
      if (payload.state) {
        setState(payload.state);
        setSyncStatus("synced");
        return;
      }
    } catch (error) {
      console.warn("Could not load state from MongoDB, falling back to browser cache:", error);
      setSyncStatus("offline");
    }

    const storageKey = session.role === "demo" ? KEY : `${KEY}:${session.dataOwnerId}`;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const saved = JSON.parse(raw) as Partial<CareState>;
        const base = initial(session);
        setState({
          ...base,
          ...saved,
          profile: {
            ...base.profile,
            ...saved.profile,
            family: base.profile.family.length ? base.profile.family : saved.profile?.family ?? [],
          },
        });
      } else {
        setState(initial(session));
      }
    } catch {
      setState(initial(session));
    }
  }, []);

  useEffect(() => {
    const session = getLocalSession() ?? { role: "demo" as const };
    setActiveSession(session);
    void loadFromDb(session).finally(() => setHydrated(true));
  }, [loadFromDb]);

  useEffect(() => {
    if (!hydrated) return;
    const storageKey =
      activeSession.role === "demo" ? KEY : `${KEY}:${activeSession.dataOwnerId}`;
    try {
      // Avoid blowing localStorage quota with large face thumbnails if many are stored
      const compact = { ...state, faces: state.faces.slice(0, 12) };
      localStorage.setItem(storageKey, JSON.stringify(compact));
    } catch {
      // ignore localStorage quota errors; MongoDB is primary store
    }
  }, [state, hydrated, activeSession]);

  const refreshFromDb = useCallback(async () => {
    await loadFromDb(activeSession);
  }, [activeSession, loadFromDb]);

  const trace = useCallback(
    (step: string, detail: string) => {
      const item = { id: uid(), step, detail, timestamp: Date.now() };
      setState((s) => ({ ...s, agentTrace: [item, ...s.agentTrace].slice(0, 40) }));
      void persistAction("addTrace", item);
    },
    [persistAction],
  );

  const addEpisode = useCallback(
    (e: Omit<Episode, "id" | "timestamp">) => {
      const item: Episode = { ...e, id: uid(), timestamp: Date.now() };
      setState((s) => ({ ...s, episodes: [item, ...s.episodes].slice(0, 200) }));
      void persistAction("addEpisode", item);
    },
    [persistAction],
  );

  const deleteEpisode = useCallback(
    (id: string) => {
      setState((s) => ({ ...s, episodes: s.episodes.filter((e) => e.id !== id) }));
      void persistAction("deleteEpisode", { id });
    },
    [persistAction],
  );

  const addFact = useCallback(
    (f: Omit<SemanticFact, "id">) => {
      const item: SemanticFact = { ...f, id: `fact-${uid()}` };
      setState((s) => ({ ...s, facts: [item, ...s.facts] }));
      void persistAction("addFact", item);
    },
    [persistAction],
  );

  const deleteFact = useCallback(
    (id: string) => {
      setState((s) => ({ ...s, facts: s.facts.filter((f) => f.id !== id) }));
      void persistAction("deleteFact", { id });
    },
    [persistAction],
  );

  const addAlert = useCallback(
    (a: Omit<Alert, "id" | "timestamp" | "resolved">) => {
      const item: Alert = { ...a, id: uid(), timestamp: Date.now(), resolved: false };
      setState((s) => ({ ...s, alerts: [item, ...s.alerts] }));
      void persistAction("addAlert", item);
    },
    [persistAction],
  );

  const value = useMemo<Ctx>(
    () => ({
      state,
      ownerId,
      syncStatus,
      hydrated,
      refreshFromDb,
      trace,
      addEpisode,
      deleteEpisode,
      addFact,
      deleteFact,
      addAlert,
      addPhoto: (photo) => {
        const item = { ...photo, id: uid() };
        setState((s) => ({ ...s, photos: [...s.photos, item] }));
        void persistAction("addPhoto", { photo: item });
      },
      removePhoto: (id) => {
        setState((s) => ({ ...s, photos: s.photos.filter((photo) => photo.id !== id) }));
        void persistAction("removePhoto", { id });
      },
      addMessage: (role, text) => {
        const m = { id: uid(), role, text, timestamp: Date.now() };
        setState((s) => ({
          ...s,
          shortTerm: { ...s.shortTerm, messages: [...s.shortTerm.messages, m].slice(-40) },
        }));
        void persistAction("addMessage", { message: m });
        return m;
      },
      updateMessage: (id, text) => {
        setState((s) => ({
          ...s,
          shortTerm: {
            ...s.shortTerm,
            messages: s.shortTerm.messages.map((m) => (m.id === id ? { ...m, text } : m)),
          },
        }));
        void persistAction("updateMessage", { id, text });
      },
      clearConversation: () => {
        setState((s) => ({ ...s, shortTerm: { ...s.shortTerm, messages: [] } }));
        void persistAction("clearMessages");
      },
      resolveAlert: (id) => {
        setState((s) => ({
          ...s,
          alerts: s.alerts.map((a) => (a.id === id ? { ...a, resolved: true } : a)),
        }));
        void persistAction("resolveAlert", { id });
      },
      addScore: (sc) => {
        const item: GameScore = { ...sc, id: uid(), timestamp: Date.now() };
        setState((s) => ({ ...s, scores: [...s.scores, item] }));
        void persistAction("addScore", item);
        addEpisode({
          category: "THERAPY_PROGRESS",
          type: `${sc.game}_game`,
          description: `Played ${sc.game} game — score ${sc.score}.`,
          importance: 0.55,
        });
      },
      addMovement: (m) => {
        const item: MovementSession = { ...m, id: uid(), timestamp: Date.now() };
        setState((s) => ({ ...s, movement: [...s.movement, item] }));
        void persistAction("addMovement", item);
        addEpisode({
          category: "YOGA_PROGRESS",
          type: "movement_session",
          description: `Completed ${m.routine}, ${m.completed}/${m.total} poses, posture ${m.postureScore}%.`,
          importance: 0.5,
        });
      },
      addNote: (author, text) => {
        const item: Note = { id: uid(), author, text, timestamp: Date.now() };
        setState((s) => ({ ...s, notes: [item, ...s.notes] }));
        void persistAction("addNote", item);
      },
      addVital: (v) => {
        const item: VitalReading = { ...v, id: `vital-${uid()}`, timestamp: Date.now() };
        setState((s) => ({ ...s, vitals: [item, ...s.vitals] }));
        void persistAction("addVital", item);
      },
      takeMed: (id) => {
        const date = today();
        setState((s) => ({ ...s, medsTaken: { ...s.medsTaken, [id]: date } }));
        void persistAction("takeMed", { id, date });
        const m = state.profile.medications.find((x) => x.id === id);
        if (m)
          addEpisode({
            category: "ROUTINE",
            type: "medication_taken",
            description: `Took ${m.name} ${m.dose}.`,
            importance: 0.45,
          });
      },
      addMedication: (m) => {
        const med: Medication = { ...m, id: `med-${uid()}` };
        setState((s) => ({
          ...s,
          profile: { ...s.profile, medications: [...s.profile.medications, med] },
        }));
        void persistAction("addMedication", { medication: med });
      },
      removeMedication: (id) => {
        setState((s) => ({
          ...s,
          profile: {
            ...s.profile,
            medications: s.profile.medications.filter((m) => m.id !== id),
          },
        }));
        void persistAction("removeMedication", { id });
      },
      addObject: (obj) => {
        setState((s) => {
          const filtered = s.profile.objects.filter(
            (o) => o.name.toLowerCase() !== obj.name.toLowerCase(),
          );
          return { ...s, profile: { ...s.profile, objects: [...filtered, obj] } };
        });
        void persistAction("addObject", { object: obj });
      },
      removeObject: (name) => {
        setState((s) => ({
          ...s,
          profile: {
            ...s.profile,
            objects: s.profile.objects.filter((o) => o.name !== name),
          },
        }));
        void persistAction("removeObject", { name });
      },
      updatePatient: (patch) => {
        const nextPatient = { ...state.profile.patient, ...patch };
        setState((s) => ({ ...s, profile: { ...s.profile, patient: nextPatient } }));
        void persistAction("updatePatient", { patient: nextPatient });
      },
      setShortTerm: (p) => {
        setState((s) => ({ ...s, shortTerm: { ...s.shortTerm, ...p } }));
        void persistAction("setShortTerm", p as Record<string, unknown>);
      },
      processUtterance: (text) => {
        const res = extractMemories(text, state.profile.family, state.profile.objects);
        trace("Memory Extraction", `${res.candidates.length} candidate(s) kept`);
        res.candidates.forEach((c) => addEpisode(c));
        if (res.signals.confusion) {
          addAlert({
            level: "warning",
            kind: "confusion",
            message: `Possible disorientation: "${text.slice(0, 80)}"`,
          });
          trace("SafetyAgent", "Confusion signal → caregiver alert raised");
        }
        if (res.signals.agitation) {
          addAlert({
            level: "critical",
            kind: "agitation",
            message: `Distress language detected: "${text.slice(0, 80)}"`,
          });
          trace("SafetyAgent", "Agitation signal → critical alert raised");
        }
        const recentPerson =
          state.profile.family.find((f) => text.toLowerCase().includes(f.name.toLowerCase()))
            ?.name ?? state.shortTerm.recentPerson;
        const mood = res.signals.agitation
          ? "anxious"
          : res.signals.confusion
            ? "confused"
            : state.shortTerm.mood === "anxious"
              ? "calm"
              : state.shortTerm.mood;
        setState((s) => ({
          ...s,
          shortTerm: {
            ...s.shortTerm,
            currentActivity: "conversation",
            mood,
            recentPerson,
          },
        }));
        void persistAction("setShortTerm", {
          currentActivity: "conversation",
          mood,
          recentPerson,
        });
        return res;
      },
      processUtteranceWithAI: async (text, source = "voice") => {
        try {
          const res = await fetch(apiUrl("/api/memory/extract"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              ownerId: ownerIdRef.current,
              text,
              source,
              patientName: state.profile.patient.preferredName || state.profile.patient.name,
              familyNames: state.profile.family.map((f) => f.name),
              objectNames: state.profile.objects.map((o) => o.name),
            }),
          });
          if (!res.ok) throw new Error("Extraction API failed");
          const data = (await res.json()) as {
            voiceLog: VoiceLog;
            episodes: Episode[];
            facts: SemanticFact[];
            objectUpdates: Array<{ name: string; usual: string }>;
            signals: { confusion: boolean; agitation: boolean; object?: string };
          };
          setSyncStatus("synced");
          setState((s) => {
            const mergedObjects = [...s.profile.objects];
            for (const upd of data.objectUpdates ?? []) {
              const idx = mergedObjects.findIndex(
                (o) => o.name.toLowerCase() === upd.name.toLowerCase(),
              );
              if (idx >= 0) mergedObjects[idx] = upd;
              else mergedObjects.push(upd);
            }
            const recentPerson =
              s.profile.family.find((f) => text.toLowerCase().includes(f.name.toLowerCase()))
                ?.name ?? s.shortTerm.recentPerson;
            const mood = data.signals.agitation
              ? "anxious"
              : data.signals.confusion
                ? "confused"
                : s.shortTerm.mood === "anxious"
                  ? "calm"
                  : s.shortTerm.mood;
            return {
              ...s,
              profile: { ...s.profile, objects: mergedObjects },
              voiceLogs: [data.voiceLog, ...s.voiceLogs].slice(0, 100),
              episodes: [...data.episodes, ...s.episodes].slice(0, 200),
              facts: [...data.facts, ...s.facts],
              shortTerm: {
                ...s.shortTerm,
                currentActivity: "conversation",
                mood,
                recentPerson,
              },
            };
          });
          trace(
            "MongoDB Memory",
            `Stored voice log, ${data.episodes.length} episode(s), ${data.facts.length} fact(s)`,
          );
          if (data.signals.confusion) {
            addAlert({
              level: "warning",
              kind: "confusion",
              message: `Possible disorientation: "${text.slice(0, 80)}"`,
            });
            trace("SafetyAgent", "Confusion signal → caregiver alert raised");
          }
          if (data.signals.agitation) {
            addAlert({
              level: "critical",
              kind: "agitation",
              message: `Distress language detected: "${text.slice(0, 80)}"`,
            });
            trace("SafetyAgent", "Agitation signal → critical alert raised");
          }
          return {
            voiceLogId: data.voiceLog?.id,
            signals: data.signals,
            episodesCount: data.episodes.length,
            factsCount: data.facts.length,
          };
        } catch {
          const fallback = extractMemories(text, state.profile.family, state.profile.objects);
          const vLog: VoiceLog = {
            id: `vlog-${uid()}`,
            speaker: "patient",
            transcript: text,
            source,
            extractedMemoriesCount: fallback.candidates.length,
            extractedFactsCount: 0,
            timestamp: Date.now(),
          };
          setState((s) => ({ ...s, voiceLogs: [vLog, ...s.voiceLogs].slice(0, 100) }));
          void persistAction("addVoiceLog", vLog);
          fallback.candidates.forEach((c) => addEpisode(c));
          return {
            voiceLogId: vLog.id,
            signals: fallback.signals,
            episodesCount: fallback.candidates.length,
            factsCount: 0,
          };
        }
      },
      updateVoiceLogReply: (voiceLogId, reply, agent) => {
        setState((s) => ({
          ...s,
          voiceLogs: s.voiceLogs.map((v) =>
            v.id === voiceLogId ? { ...v, reply, agent } : v,
          ),
        }));
        void persistAction("updateVoiceLogReply", { id: voiceLogId, reply, agent });
      },
      enrollFace: async (input) => {
        const res = await fetch(apiUrl("/api/faces"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ownerId: ownerIdRef.current, ...input }),
        });
        const data = (await res.json()) as { face?: StoredFace; error?: string };
        if (!res.ok || !data.face) {
          throw new Error(data.error ?? "Failed to save face in MongoDB");
        }
        await refreshFromDb();
        return data.face;
      },
      markFaceSeen: async (faceId, confidence) => {
        const res = await fetch(apiUrl("/api/faces"), {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ownerId: ownerIdRef.current, faceId, confidence }),
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          episode?: Episode;
          visitCount?: number;
          lastSeen?: number;
        };
        setState((s) => {
          const face = s.faces.find((f) => f.id === faceId);
          return {
            ...s,
            faces: s.faces.map((f) =>
              f.id === faceId
                ? {
                    ...f,
                    visitCount: data.visitCount ?? f.visitCount + 1,
                    lastSeen: data.lastSeen ?? Date.now(),
                  }
                : f,
            ),
            episodes: data.episode ? [data.episode, ...s.episodes].slice(0, 200) : s.episodes,
            shortTerm: {
              ...s.shortTerm,
              recentPerson: face?.name ?? s.shortTerm.recentPerson,
            },
          };
        });
      },
      deleteFace: async (faceId) => {
        await fetch(
          apiUrl(`/api/faces?ownerId=${encodeURIComponent(ownerIdRef.current)}&id=${encodeURIComponent(faceId)}`),
          { method: "DELETE" },
        );
        setState((s) => ({ ...s, faces: s.faces.filter((f) => f.id !== faceId) }));
      },
      reset: () => {
        void (async () => {
          try {
            const res = await fetch(apiUrl("/api/state"), {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ownerId: ownerIdRef.current, action: "reset" }),
            });
            const data = (await res.json()) as { state?: CareState };
            if (res.ok && data.state) {
              setState(data.state);
              setSyncStatus("synced");
              return;
            }
          } catch {
            // fallback
          }
          setState(initial(activeSession));
        })();
      },
    }),
    [
      state,
      ownerId,
      syncStatus,
      hydrated,
      refreshFromDb,
      trace,
      addEpisode,
      deleteEpisode,
      addFact,
      deleteFact,
      addAlert,
      persistAction,
      activeSession,
    ],
  );

  return <CareContext.Provider value={value}>{children}</CareContext.Provider>;
}

export function useCare() {
  const c = useContext(CareContext);
  if (!c) throw new Error("useCare must be used within CareProvider");
  return c;
}

export { today };

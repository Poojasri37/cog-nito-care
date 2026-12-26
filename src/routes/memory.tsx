import { createFileRoute } from "@tanstack/react-router";
import { Database, Mic, Plus, RefreshCw, ScanFace, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/AppShell";
import type { MemoryCategory } from "@/lib/care-data";
import { retrieve, useCare } from "@/lib/care-store";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/memory")({
  head: () => ({
    meta: [
      { title: "Memory Engine — CareCompanion AI" },
      {
        name: "description",
        content:
          "MongoDB-backed short-term context, voice memory logs, episodic memory, face memories, and long-term knowledge graph.",
      },
      { property: "og:title", content: "Memory Engine — CareCompanion AI" },
      {
        property: "og:description",
        content: "Three-tier MongoDB memory and context engine for dementia care.",
      },
    ],
  }),
  component: MemoryPage,
});

function MemoryPage() {
  const {
    state,
    ownerId,
    syncStatus,
    refreshFromDb,
    addEpisode,
    deleteEpisode,
    addFact,
    deleteFact,
    reset,
  } = useCare();
  const [q, setQ] = useState("");
  const [newMemText, setNewMemText] = useState("");
  const [newMemCategory, setNewMemCategory] = useState<MemoryCategory>("PERSONAL_FACT");
  const [newFactSubject, setNewFactSubject] = useState(state.profile.patient.preferredName || "Patient");
  const [newFactRelation, setNewFactRelation] = useState("enjoys");
  const [newFactObject, setNewFactObject] = useState("");

  const searchQuery = q.trim() || "visit";
  const hits = retrieve(state, searchQuery);
  const matchingVoiceLogs = q.trim()
    ? state.voiceLogs.filter(
        (v) =>
          v.transcript.toLowerCase().includes(q.toLowerCase()) ||
          (v.reply ?? "").toLowerCase().includes(q.toLowerCase()),
      )
    : state.voiceLogs.slice(0, 3);

  const st = state.shortTerm;

  return (
    <div>
      <PageHeader eyebrow="MongoDB Memory Store" title="Memory & Context Engine">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold",
              syncStatus === "synced"
                ? "bg-emerald-500/15 text-emerald-700"
                : "bg-amber-500/15 text-amber-700",
            )}
          >
            <Database className="h-3.5 w-3.5" />
            MongoDB ({ownerId}): {syncStatus}
          </span>
          <button
            onClick={() => void refreshFromDb()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border px-3 py-2 text-sm hover:bg-secondary"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            onClick={reset}
            className="rounded-xl border border-border px-4 py-2 text-sm hover:bg-secondary"
          >
            Reset profile data
          </button>
        </div>
      </PageHeader>

      <div className="grid gap-4 px-6 pt-6 md:grid-cols-4 md:px-10">
        <SummaryCard label="Spoken Voice Logs" value={state.voiceLogs.length} />
        <SummaryCard label="Episodic Memories" value={state.episodes.length} />
        <SummaryCard label="Semantic Facts" value={state.facts.length} />
        <SummaryCard label="Stored Face Profiles" value={state.faces.length} />
      </div>

      <div className="grid gap-6 px-6 py-6 md:px-10 xl:grid-cols-3">
        <div className="space-y-6">
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="flex items-center gap-2 text-xl">
              <Mic className="h-5 w-5 text-primary" /> Voice Memories Stored ({state.voiceLogs.length})
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              Every phrase spoken or sent in Companion is persisted here in MongoDB.
            </p>
            <ul className="mt-3 max-h-96 space-y-2 overflow-auto">
              {state.voiceLogs.length === 0 && (
                <li className="rounded-xl bg-secondary p-3 text-sm text-muted-foreground">
                  No voice recordings yet. Speak on the Companion page to store your first voice memory.
                </li>
              )}
              {state.voiceLogs.map((v) => (
                <li key={v.id} className="rounded-xl bg-secondary p-3 text-sm">
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span className="font-semibold uppercase text-primary">{v.source}</span>
                    <span>{new Date(v.timestamp).toLocaleString("en-GB")}</span>
                  </div>
                  <p className="mt-1 font-medium">“{v.transcript}”</p>
                  {v.reply && (
                    <p className="mt-1.5 border-l-2 border-primary/40 pl-2 text-xs text-muted-foreground">
                      Reply ({v.agent ?? "Companion"}): {v.reply}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="text-xl">Short-term context</h2>
            <pre className="mt-3 overflow-auto rounded-xl bg-secondary p-3 text-xs">
              {JSON.stringify(
                {
                  current_activity: st.currentActivity,
                  recent_person: st.recentPerson,
                  mood: st.mood,
                  recent_messages: st.messages.length,
                },
                null,
                2,
              )}
            </pre>
            <h3 className="mt-5 font-semibold">Agent trace</h3>
            <ul className="mt-2 max-h-56 space-y-1 overflow-auto text-sm">
              {state.agentTrace.length === 0 && (
                <li className="text-muted-foreground">
                  Talk to the companion to see the agent graph run.
                </li>
              )}
              {state.agentTrace.map((t) => (
                <li key={t.id}>
                  <b className="text-primary">{t.step}</b> — {t.detail}
                </li>
              ))}
            </ul>
          </section>
        </div>

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="text-xl">Episodic memory ({state.episodes.length})</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newMemText.trim()) return;
              addEpisode({
                category: newMemCategory,
                type: "manual_memory",
                description: newMemText.trim(),
                importance: 0.85,
              });
              setNewMemText("");
              toast.success("Memory stored in MongoDB");
            }}
            className="mt-3 space-y-2 rounded-xl border border-border bg-secondary/40 p-3"
          >
            <div className="flex gap-2">
              <select
                value={newMemCategory}
                onChange={(e) => setNewMemCategory(e.target.value as MemoryCategory)}
                className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              >
                <option value="PERSONAL_FACT">Personal Fact</option>
                <option value="FAMILY_RELATIONSHIP">Family</option>
                <option value="PREFERENCE">Preference</option>
                <option value="IMPORTANT_EVENT">Important Event</option>
                <option value="ROUTINE">Routine</option>
              </select>
              <input
                value={newMemText}
                onChange={(e) => setNewMemText(e.target.value)}
                placeholder="Store a new memory…"
                className="flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
              />
              <button className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground">
                <Plus className="h-3.5 w-3.5" /> Add
              </button>
            </div>
          </form>

          <ul className="mt-3 max-h-[38rem] space-y-2 overflow-auto">
            {state.episodes.length === 0 && (
              <li className="rounded-xl bg-secondary p-3 text-sm text-muted-foreground">
                No episodic memories stored yet.
              </li>
            )}
            {[...state.episodes]
              .sort((a, b) => b.timestamp - a.timestamp)
              .map((e) => (
                <li
                  key={e.id}
                  className="flex items-start justify-between gap-2 rounded-xl bg-secondary p-3 text-sm"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>{e.category}</span>
                      <span>
                        imp {e.importance.toFixed(2)} ·{" "}
                        {new Date(e.timestamp).toLocaleString("en-GB")}
                      </span>
                    </div>
                    <p className="mt-0.5">{e.description}</p>
                  </div>
                  <button
                    onClick={() => deleteEpisode(e.id)}
                    aria-label="Delete memory"
                    className="rounded p-1 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
          </ul>
        </section>

        <div className="space-y-6">
          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="flex items-center gap-2 text-xl">
              <ScanFace className="h-5 w-5 text-primary" /> Stored Face Memories ({state.faces.length})
            </h2>
            {state.faces.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">
                No faces captured yet. Capture faces in Perception to recognise visitors automatically.
              </p>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2">
                {state.faces.map((f) => (
                  <div key={f.id} className="flex items-center gap-2 rounded-xl bg-secondary p-2 text-xs">
                    {f.imageDataUrl && (
                      <img src={f.imageDataUrl} alt={f.name} className="h-10 w-10 rounded-lg object-cover" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-semibold">{f.name}</div>
                      <div className="truncate text-muted-foreground">{f.relation}</div>
                      <div className="text-[11px] text-muted-foreground">Seen {f.visitCount}×</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-border bg-card p-5">
            <h2 className="text-xl">Long-term knowledge graph</h2>
            <svg viewBox="0 0 300 220" className="mt-3 w-full">
              {state.profile.family.map((f, i) => {
                const a = (i / Math.max(1, state.profile.family.length)) * Math.PI * 2;
                const x = 150 + Math.cos(a) * 95;
                const y = 110 + Math.sin(a) * 80;
                return (
                  <g key={f.id}>
                    <line x1="150" y1="110" x2={x} y2={y} stroke="var(--border)" strokeWidth="2" />
                    <circle cx={x} cy={y} r="18" fill={`oklch(0.55 0.1 ${f.hue})`} />
                    <text x={x} y={y + 4} textAnchor="middle" fontSize="10" fill="white">
                      {f.name}
                    </text>
                  </g>
                );
              })}
              <circle cx="150" cy="110" r="26" fill="var(--primary)" />
              <text
                x="150"
                y="114"
                textAnchor="middle"
                fontSize="11"
                fill="var(--primary-foreground)"
              >
                {state.profile.patient.preferredName}
              </text>
            </svg>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newFactObject.trim()) return;
                addFact({
                  category: "PERSONAL_FACT",
                  subject: newFactSubject.trim() || state.profile.patient.preferredName,
                  relation: newFactRelation.trim() || "knows",
                  object: newFactObject.trim(),
                  confidence: 1,
                });
                setNewFactObject("");
                toast.success("Fact stored in MongoDB");
              }}
              className="mt-3 grid grid-cols-3 gap-1.5"
            >
              <input
                value={newFactSubject}
                onChange={(e) => setNewFactSubject(e.target.value)}
                placeholder="Subject"
                className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              />
              <input
                value={newFactRelation}
                onChange={(e) => setNewFactRelation(e.target.value)}
                placeholder="Relation"
                className="rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
              />
              <div className="flex gap-1">
                <input
                  value={newFactObject}
                  onChange={(e) => setNewFactObject(e.target.value)}
                  placeholder="Value"
                  className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
                />
                <button className="rounded-lg bg-primary px-2 py-1.5 text-xs font-semibold text-primary-foreground">
                  +
                </button>
              </div>
            </form>

            <ul className="mt-3 max-h-48 space-y-1 overflow-auto text-sm">
              {state.facts.map((f) => (
                <li key={f.id} className="flex items-center justify-between gap-2">
                  <span>
                    {f.subject} <i className="text-muted-foreground">{f.relation}</i>{" "}
                    <b>{f.object}</b>
                  </span>
                  <button
                    onClick={() => deleteFact(f.id)}
                    aria-label="Delete fact"
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </li>
              ))}
            </ul>

            <h3 className="mt-5 font-semibold">Retrieval playground</h3>
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search memories, voice logs, facts…"
              className="mt-2 w-full rounded-xl border border-border bg-background px-3 py-2 text-sm"
            />
            <ul className="mt-2 space-y-1 text-sm">
              {hits.episodes.slice(0, 3).map((e) => (
                <li key={e.id}>• {e.description}</li>
              ))}
              {matchingVoiceLogs.slice(0, 2).map((v) => (
                <li key={v.id} className="text-primary">
                  • [Voice] “{v.transcript}”
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-4">
      <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div className="mt-1 font-display text-3xl text-primary">{value}</div>
    </div>
  );
}

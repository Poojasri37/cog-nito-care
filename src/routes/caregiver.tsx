import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, Check, HeartPulse, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/AppShell";
import { ROUTINE } from "@/lib/care-data";
import { today, useCare } from "@/lib/care-store";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/caregiver")({
  head: () => ({
    meta: [
      { title: "Caregiver Command Center — CareCompanion AI" },
      {
        name: "description",
        content:
          "MongoDB-backed caregiver dashboard: vitals logging, cognitive analytics, routine adherence, safety alerts and session notes.",
      },
      { property: "og:title", content: "Caregiver Command Center — CareCompanion AI" },
      {
        property: "og:description",
        content: "Cognitive analytics, medication management and safety alerts for caregivers.",
      },
    ],
  }),
  component: Caregiver,
});

function Caregiver() {
  const {
    state,
    syncStatus,
    resolveAlert,
    addNote,
    addVital,
    takeMed,
    addMedication,
    removeMedication,
    addAlert,
  } = useCare();
  const [note, setNote] = useState("");
  const [hrInput, setHrInput] = useState("");
  const [bpInput, setBpInput] = useState("");
  const [medName, setMedName] = useState("");
  const [medDose, setMedDose] = useState("");
  const [medTime, setMedTime] = useState("08:00");

  const hour = new Date().getHours();
  const days: Record<string, Record<string, number>> = {};
  state.scores.forEach((s) => {
    const d = new Date(s.timestamp).toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
    (days[d] ??= {})[s.game] = s.score;
  });
  const chart = Object.entries(days).map(([day, v]) => ({ day, ...v }));
  const open = state.alerts.filter((a) => !a.resolved);
  const avg = (g: string) => {
    const x = state.scores.filter((s) => s.game === g).slice(-5);
    return x.length ? Math.round(x.reduce((a, b) => a + b.score, 0) / x.length) : 0;
  };

  function checkMissed() {
    const missed = state.profile.medications.filter(
      (m) => parseInt(m.time) < hour && state.medsTaken[m.id] !== today(),
    );
    missed.forEach((m) =>
      addAlert({
        level: "warning",
        kind: "missed_medication",
        message: `${m.name} ${m.dose} (due ${m.time}) not confirmed.`,
      }),
    );
    if (!missed.length) toast.success("All due medications are up to date.");
  }

  const latestVital = state.vitals[0];

  return (
    <div>
      <PageHeader eyebrow="Caregiver" title="Command Center">
        <div className="flex items-center gap-2">
          <span
            className={cn(
              "rounded-full px-3 py-1 text-xs font-semibold",
              syncStatus === "synced"
                ? "bg-emerald-500/15 text-emerald-700"
                : "bg-amber-500/15 text-amber-700",
            )}
          >
            MongoDB: {syncStatus}
          </span>
          <button
            onClick={checkMissed}
            className="rounded-xl border border-border px-4 py-2 text-sm hover:bg-secondary"
          >
            Run medication check
          </button>
        </div>
      </PageHeader>
      <div className="grid gap-6 px-6 py-6 md:px-10 xl:grid-cols-3">
        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="flex items-center gap-2 text-xl">
            <HeartPulse className="h-5 w-5 text-destructive" /> Vitals &amp; Live Context
          </h2>
          <div className="mt-2 font-display text-3xl">
            {latestVital?.heartRate ? `${latestVital.heartRate} bpm` : "No vitals logged"}{" "}
            {latestVital?.bloodPressure && (
              <span className="text-base text-muted-foreground">· {latestVital.bloodPressure}</span>
            )}
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const hr = hrInput.trim() ? Number(hrInput) : undefined;
              const bp = bpInput.trim() || undefined;
              if (!hr && !bp) return;
              addVital({ heartRate: hr, bloodPressure: bp, mood: state.shortTerm.mood });
              setHrInput("");
              setBpInput("");
              toast.success("Vital reading saved to MongoDB");
            }}
            className="mt-3 flex gap-2"
          >
            <input
              type="number"
              min={30}
              max={220}
              value={hrInput}
              onChange={(e) => setHrInput(e.target.value)}
              placeholder="HR (bpm)"
              className="w-24 rounded-xl border border-border bg-background px-2.5 py-1.5 text-sm"
            />
            <input
              value={bpInput}
              onChange={(e) => setBpInput(e.target.value)}
              placeholder="BP (e.g. 120/80)"
              className="flex-1 rounded-xl border border-border bg-background px-2.5 py-1.5 text-sm"
            />
            <button className="rounded-xl bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground">
              Log
            </button>
          </form>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
            <div className="rounded-xl bg-secondary p-3">
              Activity
              <br />
              <b>{state.shortTerm.currentActivity}</b>
            </div>
            <div className="rounded-xl bg-secondary p-3">
              Mood
              <br />
              <b>{state.shortTerm.mood}</b>
            </div>
            <div className="rounded-xl bg-secondary p-3">
              Last person
              <br />
              <b>{state.shortTerm.recentPerson ?? "—"}</b>
            </div>
            <div className="rounded-xl bg-secondary p-3">
              Open alerts
              <br />
              <b>{open.length}</b>
            </div>
          </dl>
        </section>

        <section className="rounded-2xl border border-border bg-card p-5 xl:col-span-2">
          <h2 className="text-xl">Cognitive performance (14 days)</h2>
          <div className="mt-2 flex flex-wrap gap-4 text-sm">
            {["pattern", "words", "tiles", "reminiscence"].map((g) => (
              <span key={g}>
                {g}: <b>{avg(g)}</b>
              </span>
            ))}
          </div>
          <div className="mt-3 h-64">
            <ResponsiveContainer>
              <LineChart data={chart}>
                <CartesianGrid stroke="var(--border)" />
                <XAxis dataKey="day" fontSize={11} />
                <YAxis domain={[0, 100]} fontSize={11} />
                <Tooltip />
                <Line dataKey="pattern" stroke="var(--chart-1)" connectNulls strokeWidth={2} />
                <Line dataKey="words" stroke="var(--chart-2)" connectNulls strokeWidth={2} />
                <Line dataKey="tiles" stroke="var(--chart-3)" connectNulls strokeWidth={2} />
                <Line dataKey="reminiscence" stroke="var(--chart-4)" connectNulls strokeWidth={2} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="flex items-center gap-2 text-xl">
            <AlertTriangle className="h-5 w-5 text-warning" /> Safety alerts
          </h2>
          <ul className="mt-3 max-h-80 space-y-2 overflow-auto">
            {state.alerts.length === 0 && (
              <li className="rounded-xl bg-secondary p-3 text-sm text-muted-foreground">
                No safety alerts recorded.
              </li>
            )}
            {state.alerts.map((a) => (
              <li
                key={a.id}
                className={cn(
                  "rounded-xl border-l-4 bg-secondary p-3 text-sm",
                  a.level === "critical"
                    ? "border-destructive"
                    : a.level === "warning"
                      ? "border-warning"
                      : "border-primary",
                  a.resolved && "opacity-50",
                )}
              >
                <div className="text-xs text-muted-foreground">
                  {a.kind} · {new Date(a.timestamp).toLocaleString("en-GB")}
                </div>
                {a.message}
                {!a.resolved && (
                  <button
                    onClick={() => resolveAlert(a.id)}
                    className="ml-2 font-semibold text-primary underline"
                  >
                    Resolve
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="text-xl">Today's routine &amp; medication</h2>
          <ul className="mt-3 space-y-1 text-sm">
            {state.profile.medications.map((m) => {
              const ok = state.medsTaken[m.id] === today();
              return (
                <li
                  key={m.id}
                  className="flex items-center justify-between gap-2 rounded-lg bg-secondary px-3 py-2"
                >
                  <span>
                    {m.time} · {m.name} {m.dose}
                  </span>
                  <div className="flex items-center gap-2">
                    {ok ? (
                      <Check className="h-4 w-4 text-success" />
                    ) : (
                      <button
                        onClick={() => takeMed(m.id)}
                        className="text-xs font-semibold text-primary underline"
                      >
                        Mark taken
                      </button>
                    )}
                    <button
                      onClick={() => removeMedication(m.id)}
                      aria-label={`Remove ${m.name}`}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!medName.trim() || !medDose.trim()) return;
              addMedication({
                name: medName.trim(),
                dose: medDose.trim(),
                time: medTime,
                purpose: "Daily care",
                withFood: false,
              });
              setMedName("");
              setMedDose("");
              toast.success("Medication added to MongoDB");
            }}
            className="mt-3 grid grid-cols-[1fr_76px_76px_auto] gap-1.5"
          >
            <input
              value={medName}
              onChange={(e) => setMedName(e.target.value)}
              placeholder="Medicine"
              className="min-w-0 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
            />
            <input
              value={medDose}
              onChange={(e) => setMedDose(e.target.value)}
              placeholder="Dose"
              className="min-w-0 rounded-lg border border-border bg-background px-2 py-1.5 text-xs"
            />
            <input
              type="time"
              value={medTime}
              onChange={(e) => setMedTime(e.target.value)}
              className="min-w-0 rounded-lg border border-border bg-background px-1 py-1.5 text-xs"
            />
            <button
              aria-label="Add medication"
              className="inline-flex items-center justify-center rounded-lg bg-primary px-2.5 text-primary-foreground"
            >
              <Plus className="h-4 w-4" />
            </button>
          </form>
          {state.isDemo && (
            <ul className="mt-4 space-y-1 text-sm text-muted-foreground">
              {ROUTINE.map((r) => (
                <li key={r.time} className={parseInt(r.time) <= hour ? "line-through" : ""}>
                  {r.time} {r.label}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-3 text-sm">
            Movement sessions: <b>{state.movement.length}</b>, latest score{" "}
            {state.movement[state.movement.length - 1]?.postureScore ?? "—"}%
          </div>
        </section>

        <section className="rounded-2xl border border-border bg-card p-5">
          <h2 className="text-xl">Session notes</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (note.trim()) {
                addNote("Caregiver", note.trim());
                setNote("");
                toast.success("Note saved to MongoDB");
              }
            }}
            className="mt-3 flex gap-2"
          >
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a note…"
              className="flex-1 rounded-xl border border-border bg-background px-3 py-2"
            />
            <button className="rounded-xl bg-primary px-4 text-primary-foreground">Add</button>
          </form>
          <ul className="mt-3 max-h-64 space-y-2 overflow-auto text-sm">
            {state.notes.map((n) => (
              <li key={n.id} className="rounded-xl bg-secondary p-3">
                <div className="text-xs text-muted-foreground">
                  {n.author} · {new Date(n.timestamp).toLocaleString("en-GB")}
                </div>
                {n.text}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

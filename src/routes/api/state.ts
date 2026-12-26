import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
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
  type FamilyMember,
  type Medication,
  type Photo,
} from "@/lib/care-data";
import { getDb } from "@/lib/mongodb.server";

interface ProfileDoc {
  ownerId: string;
  isDemo: boolean;
  patient: typeof PATIENT;
  family: FamilyMember[];
  medications: Medication[];
  objects: typeof OBJECTS;
  photos: Photo[];
  medsTaken: Record<string, string>;
  shortTerm: {
    currentActivity: string;
    recentPerson: string | null;
    mood: "calm" | "content" | "anxious" | "confused";
    messages: Array<{ id: string; role: "user" | "assistant"; text: string; timestamp: number }>;
  };
  updatedAt: number;
}

interface AccountDoc {
  id: string;
  role: string;
  dataOwnerId: string;
  patientName?: string;
  preferredName?: string;
  caregiverName?: string;
}

const ActionSchema = z.object({
  ownerId: z.string().min(1),
  action: z.string().min(1),
  payload: z.record(z.string(), z.unknown()).optional(),
});

async function ensureProfileAndSeed(ownerId: string): Promise<ProfileDoc> {
  const db = await getDb();
  const profilesCol = db.collection<ProfileDoc>("care_profiles");
  const existing = await profilesCol.findOne({ ownerId }, { projection: { _id: 0 } });
  if (existing) return existing;

  const now = Date.now();
  const isDemo = ownerId === "demo";
  if (isDemo) {
    const newDoc: ProfileDoc = {
      ownerId,
      isDemo: true,
      patient: PATIENT,
      family: FAMILY,
      medications: MEDICATIONS,
      objects: OBJECTS,
      photos: [],
      medsTaken: {},
      shortTerm: {
        currentActivity: "idle",
        recentPerson: null,
        mood: "calm",
        messages: [],
      },
      updatedAt: now,
    };
    await profilesCol.insertOne(newDoc);

    const episodes = seedEpisodes(now).map((e) => ({ ...e, ownerId }));
    const facts = SEED_FACTS.map((f) => ({ ...f, ownerId }));
    const alerts = seedAlerts(now).map((a) => ({ ...a, ownerId }));
    const scores = seedScores(now).map((s) => ({ ...s, ownerId }));
    const movement = seedMovement(now).map((m) => ({ ...m, ownerId }));
    const notes = [
      {
        id: "n1",
        ownerId,
        author: "Sarah (daughter)",
        text: "Mum was cheerful on Sunday. Loved talking about the Cornwall photos.",
        timestamp: now - 6 * 86400000,
      },
    ];

    await Promise.all([
      episodes.length ? db.collection("memories").insertMany(episodes) : Promise.resolve(),
      facts.length ? db.collection("facts").insertMany(facts) : Promise.resolve(),
      alerts.length ? db.collection("alerts").insertMany(alerts) : Promise.resolve(),
      scores.length ? db.collection("scores").insertMany(scores) : Promise.resolve(),
      movement.length ? db.collection("movement").insertMany(movement) : Promise.resolve(),
      db.collection("notes").insertMany(notes),
    ]);
    return newDoc;
  }

  const account = await db
    .collection<AccountDoc>("accounts")
    .findOne({ dataOwnerId: ownerId, role: "patient" });
  const newDoc: ProfileDoc = {
    ownerId,
    isDemo: false,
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
              .map((p) => p[0] ?? "")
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
    photos: [],
    medsTaken: {},
    shortTerm: {
      currentActivity: "idle",
      recentPerson: null,
      mood: "calm",
      messages: [],
    },
    updatedAt: now,
  };
  await profilesCol.insertOne(newDoc);
  return newDoc;
}

async function loadFullState(ownerId: string) {
  const db = await getDb();
  const profileDoc = await ensureProfileAndSeed(ownerId);

  const [episodes, facts, alerts, scores, movement, notes, agentTrace, voiceLogs, faces, vitals] =
    await Promise.all([
      db.collection("memories").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(200).toArray(),
      db.collection("facts").find({ ownerId }, { projection: { _id: 0 } }).toArray(),
      db.collection("alerts").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(100).toArray(),
      db.collection("scores").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: 1 }).limit(200).toArray(),
      db.collection("movement").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: 1 }).limit(100).toArray(),
      db.collection("notes").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(100).toArray(),
      db.collection("agent_traces").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(40).toArray(),
      db.collection("voice_logs").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(100).toArray(),
      db.collection("faces").find({ ownerId }, { projection: { _id: 0 } }).sort({ lastSeen: -1 }).toArray(),
      db.collection("vitals").find({ ownerId }, { projection: { _id: 0 } }).sort({ timestamp: -1 }).limit(50).toArray(),
    ]);

  return {
    isDemo: Boolean(profileDoc.isDemo),
    profile: {
      patient: profileDoc.patient,
      family: profileDoc.family ?? [],
      medications: profileDoc.medications ?? [],
      objects: profileDoc.objects ?? [],
    },
    photos: profileDoc.photos ?? [],
    shortTerm: profileDoc.shortTerm ?? {
      currentActivity: "idle",
      recentPerson: null,
      mood: "calm",
      messages: [],
    },
    medsTaken: profileDoc.medsTaken ?? {},
    episodes,
    facts,
    alerts,
    scores,
    movement,
    notes,
    agentTrace,
    voiceLogs,
    faces,
    vitals,
  };
}

export const Route = createFileRoute("/api/state")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      GET: async ({ request }) => {
        try {
          const url = new URL(request.url);
          const ownerId = url.searchParams.get("ownerId") || "demo";
          const state = await loadFullState(ownerId);
          return withApiCors(request, Response.json({ state }));
        } catch (error) {
          console.error("Failed to load state from MongoDB:", error);
          return withApiCors(
            request,
            Response.json(
              { error: error instanceof Error ? error.message : "Failed to load state" },
              { status: 500 },
            ),
          );
        }
      },
      POST: async ({ request }) => {
        const parsed = ActionSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return withApiCors(request, Response.json({ error: "Invalid state action" }, { status: 400 }));
        }

        const { ownerId, action, payload = {} } = parsed.data;
        const db = await getDb();
        const profilesCol = db.collection<ProfileDoc>("care_profiles");
        const now = Date.now();
        await ensureProfileAndSeed(ownerId);

        try {
          switch (action) {
            case "addMessage": {
              const msg = payload["message"] as ProfileDoc["shortTerm"]["messages"][number];
              await profilesCol.updateOne(
                { ownerId },
                {
                  $push: {
                    "shortTerm.messages": { $each: [msg], $slice: -40 },
                  },
                  $set: { updatedAt: now },
                },
              );
              break;
            }
            case "updateMessage": {
              const id = String(payload["id"] ?? "");
              const text = String(payload["text"] ?? "");
              await profilesCol.updateOne(
                { ownerId, "shortTerm.messages.id": id },
                { $set: { "shortTerm.messages.$.text": text, updatedAt: now } },
              );
              break;
            }
            case "clearMessages": {
              await profilesCol.updateOne(
                { ownerId },
                { $set: { "shortTerm.messages": [], updatedAt: now } },
              );
              break;
            }
            case "setShortTerm": {
              const patch: Record<string, unknown> = { updatedAt: now };
              for (const [k, v] of Object.entries(payload)) {
                patch[`shortTerm.${k}`] = v;
              }
              await profilesCol.updateOne({ ownerId }, { $set: patch });
              break;
            }
            case "addEpisode": {
              const doc = {
                id: String(payload["id"] || randomUUID().slice(0, 8)),
                ownerId,
                category: payload["category"],
                type: payload["type"],
                description: payload["description"],
                person: payload["person"],
                importance: Number(payload["importance"] ?? 0.7),
                timestamp: Number(payload["timestamp"] ?? now),
                source: payload["source"] ?? "app",
              };
              await db.collection("memories").insertOne(doc);
              break;
            }
            case "deleteEpisode": {
              await db.collection("memories").deleteOne({ ownerId, id: String(payload["id"] ?? "") });
              break;
            }
            case "addFact": {
              const doc = {
                id: String(payload["id"] || `fact-${randomUUID().slice(0, 8)}`),
                ownerId,
                category: payload["category"] ?? "PERSONAL_FACT",
                subject: payload["subject"],
                relation: payload["relation"],
                object: payload["object"],
                confidence: Number(payload["confidence"] ?? 0.95),
                source: payload["source"] ?? "manual",
                createdAt: now,
              };
              await db.collection("facts").insertOne(doc);
              break;
            }
            case "deleteFact": {
              await db.collection("facts").deleteOne({ ownerId, id: String(payload["id"] ?? "") });
              break;
            }
            case "addVoiceLog": {
              const doc = {
                id: String(payload["id"] || `vlog-${randomUUID().slice(0, 8)}`),
                ownerId,
                speaker: payload["speaker"] ?? "patient",
                transcript: String(payload["transcript"] ?? ""),
                reply: payload["reply"] ? String(payload["reply"]) : undefined,
                agent: payload["agent"] ? String(payload["agent"]) : undefined,
                source: payload["source"] ?? "voice",
                extractedMemoriesCount: Number(payload["extractedMemoriesCount"] ?? 0),
                extractedFactsCount: Number(payload["extractedFactsCount"] ?? 0),
                timestamp: Number(payload["timestamp"] ?? now),
              };
              await db.collection("voice_logs").insertOne(doc);
              break;
            }
            case "updateVoiceLogReply": {
              await db.collection("voice_logs").updateOne(
                { ownerId, id: String(payload["id"] ?? "") },
                {
                  $set: {
                    reply: String(payload["reply"] ?? ""),
                    agent: payload["agent"] ? String(payload["agent"]) : undefined,
                  },
                },
              );
              break;
            }
            case "addAlert": {
              const doc = {
                id: String(payload["id"] || randomUUID().slice(0, 8)),
                ownerId,
                level: payload["level"],
                kind: payload["kind"],
                message: payload["message"],
                timestamp: Number(payload["timestamp"] ?? now),
                resolved: false,
              };
              await db.collection("alerts").insertOne(doc);
              break;
            }
            case "resolveAlert": {
              await db.collection("alerts").updateOne(
                { ownerId, id: String(payload["id"] ?? "") },
                { $set: { resolved: true } },
              );
              break;
            }
            case "addScore": {
              const doc = {
                id: String(payload["id"] || randomUUID().slice(0, 8)),
                ownerId,
                game: payload["game"],
                score: Number(payload["score"] ?? 0),
                durationSec: Number(payload["durationSec"] ?? 0),
                timestamp: Number(payload["timestamp"] ?? now),
              };
              await db.collection("scores").insertOne(doc);
              break;
            }
            case "addMovement": {
              const doc = {
                id: String(payload["id"] || randomUUID().slice(0, 8)),
                ownerId,
                routine: payload["routine"],
                completed: Number(payload["completed"] ?? 0),
                total: Number(payload["total"] ?? 0),
                postureScore: Number(payload["postureScore"] ?? 0),
                timestamp: Number(payload["timestamp"] ?? now),
              };
              await db.collection("movement").insertOne(doc);
              break;
            }
            case "addNote": {
              const doc = {
                id: String(payload["id"] || randomUUID().slice(0, 8)),
                ownerId,
                author: payload["author"],
                text: payload["text"],
                timestamp: Number(payload["timestamp"] ?? now),
              };
              await db.collection("notes").insertOne(doc);
              break;
            }
            case "addVital": {
              const doc = {
                id: String(payload["id"] || `vital-${randomUUID().slice(0, 8)}`),
                ownerId,
                heartRate: payload["heartRate"] ? Number(payload["heartRate"]) : undefined,
                bloodPressure: payload["bloodPressure"] ? String(payload["bloodPressure"]) : undefined,
                mood: payload["mood"] ? String(payload["mood"]) : undefined,
                note: payload["note"] ? String(payload["note"]) : undefined,
                timestamp: Number(payload["timestamp"] ?? now),
              };
              await db.collection("vitals").insertOne(doc);
              break;
            }
            case "takeMed": {
              const id = String(payload["id"] ?? "");
              const date = String(payload["date"] ?? new Date().toISOString().slice(0, 10));
              await profilesCol.updateOne(
                { ownerId },
                { $set: { [`medsTaken.${id}`]: date, updatedAt: now } },
              );
              break;
            }
            case "addMedication": {
              const med = payload["medication"] as Medication;
              await profilesCol.updateOne(
                { ownerId },
                { $push: { medications: med }, $set: { updatedAt: now } },
              );
              break;
            }
            case "removeMedication": {
              await profilesCol.updateOne(
                { ownerId },
                { $pull: { medications: { id: String(payload["id"] ?? "") } }, $set: { updatedAt: now } },
              );
              break;
            }
            case "addObject": {
              const obj = payload["object"] as { name: string; usual: string };
              const profile = await profilesCol.findOne({ ownerId });
              const objs = Array.isArray(profile?.objects) ? profile.objects : [];
              const filtered = objs.filter((o) => o.name.toLowerCase() !== obj.name.toLowerCase());
              await profilesCol.updateOne(
                { ownerId },
                { $set: { objects: [...filtered, obj], updatedAt: now } },
              );
              break;
            }
            case "removeObject": {
              await profilesCol.updateOne(
                { ownerId },
                { $pull: { objects: { name: String(payload["name"] ?? "") } }, $set: { updatedAt: now } },
              );
              break;
            }
            case "addPhoto": {
              const photo = payload["photo"] as Photo;
              await profilesCol.updateOne(
                { ownerId },
                { $push: { photos: photo }, $set: { updatedAt: now } },
              );
              break;
            }
            case "removePhoto": {
              await profilesCol.updateOne(
                { ownerId },
                { $pull: { photos: { id: String(payload["id"] ?? "") } }, $set: { updatedAt: now } },
              );
              break;
            }
            case "updatePatient": {
              const patient = payload["patient"] as typeof PATIENT;
              await profilesCol.updateOne(
                { ownerId },
                { $set: { patient, updatedAt: now } },
              );
              break;
            }
            case "addTrace": {
              const doc = {
                id: String(payload["id"] || randomUUID().slice(0, 8)),
                ownerId,
                step: payload["step"],
                detail: payload["detail"],
                timestamp: Number(payload["timestamp"] ?? now),
              };
              await db.collection("agent_traces").insertOne(doc);
              break;
            }
            case "reset": {
              await Promise.all([
                profilesCol.deleteOne({ ownerId }),
                db.collection("memories").deleteMany({ ownerId }),
                db.collection("facts").deleteMany({ ownerId }),
                db.collection("alerts").deleteMany({ ownerId }),
                db.collection("scores").deleteMany({ ownerId }),
                db.collection("movement").deleteMany({ ownerId }),
                db.collection("notes").deleteMany({ ownerId }),
                db.collection("agent_traces").deleteMany({ ownerId }),
                db.collection("voice_logs").deleteMany({ ownerId }),
                db.collection("faces").deleteMany({ ownerId }),
                db.collection("vitals").deleteMany({ ownerId }),
              ]);
              const state = await loadFullState(ownerId);
              return withApiCors(request, Response.json({ ok: true, state }));
            }
            default:
              return withApiCors(
                request,
                Response.json({ error: `Unknown action: ${action}` }, { status: 400 }),
              );
          }

          return withApiCors(request, Response.json({ ok: true }));
        } catch (error) {
          console.error("Failed to mutate MongoDB state:", error);
          return withApiCors(
            request,
            Response.json(
              { error: error instanceof Error ? error.message : "Database update failed" },
              { status: 500 },
            ),
          );
        }
      },
    },
  },
});

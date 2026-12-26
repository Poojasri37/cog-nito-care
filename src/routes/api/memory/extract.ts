import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import { getEnv } from "@/lib/env.server";
import { getDb } from "@/lib/mongodb.server";

const Body = z.object({
  ownerId: z.string().min(1),
  text: z.string().min(1).max(4000),
  source: z.enum(["voice", "text"]).default("voice"),
  patientName: z.string().optional(),
  familyNames: z.array(z.string()).optional(),
  objectNames: z.array(z.string()).optional(),
});

const VALID_CATEGORIES = new Set([
  "PERSONAL_FACT",
  "FAMILY_RELATIONSHIP",
  "PREFERENCE",
  "ROUTINE",
  "IMPORTANT_EVENT",
  "CONVERSATION_MEMORY",
  "VOICE_MEMORY",
  "PHOTO_MEMORY",
  "THERAPY_PROGRESS",
  "YOGA_PROGRESS",
  "SAFETY_EVENT",
]);

function deterministicExtract(
  text: string,
  patientName: string,
  familyNames: string[],
  objectNames: string[],
) {
  const t = text.toLowerCase();
  const candidates: Array<{
    category: string;
    type: string;
    description: string;
    person?: string;
    importance: number;
  }> = [];
  const facts: Array<{
    category: string;
    subject: string;
    relation: string;
    object: string;
    confidence: number;
  }> = [];
  const objectUpdates: Array<{ name: string; usual: string }> = [];

  const person = familyNames.find((n) => t.includes(n.toLowerCase()));
  const confusion = /(where am i|what day|who are you|i don'?t know where|lost|where is|confused|what year)/.test(t);
  const agitation = /(scared|frightened|angry|go home|leave me|help me|upset|afraid|worried)/.test(t);
  const obj = objectNames.find((o) => t.includes(o.toLowerCase().split(" ").pop()!));

  if (person) {
    candidates.push({
      category: "FAMILY_RELATIONSHIP",
      type: "mentioned_person",
      description: `Spoke about ${person}: "${text.slice(0, 140)}"`,
      person,
      importance: 0.78,
    });
  }
  if (/(remember when|when i was|as a girl|as a boy|used to|childhood|my father|my mother)/.test(t)) {
    candidates.push({
      category: "CONVERSATION_MEMORY",
      type: "childhood_memory",
      description: `Shared a personal memory: "${text.slice(0, 140)}"`,
      importance: 0.85,
    });
  }
  const likeMatch = text.match(/(?:i love|i really like|i like|my favou?rite .*? is|i enjoy)\s+([^.!?]+)/i);
  if (likeMatch) {
    const item = likeMatch[1].trim().slice(0, 80);
    candidates.push({
      category: "PREFERENCE",
      type: "preference",
      description: `Preference shared: "${text.slice(0, 140)}"`,
      importance: 0.78,
    });
    facts.push({
      category: "PREFERENCE",
      subject: patientName,
      relation: "enjoys",
      object: item,
      confidence: 0.9,
    });
  }
  if (/(next week|tomorrow|on friday|on sunday|birthday|play|appointment|coming to|visiting)/.test(t)) {
    candidates.push({
      category: "IMPORTANT_EVENT",
      type: "upcoming_event",
      description: `Mentioned an event: "${text.slice(0, 140)}"`,
      importance: 0.82,
    });
  }

  // Detect object placement statements like "I put my glasses on the kitchen table"
  const putMatch = text.match(/(?:put|left|placed|kept)\s+(?:my\s+)?([a-z\s]{3,25}?)\s+(?:on|in|by|at|near)\s+(?:the\s+)?([^.!?]+)/i);
  if (putMatch) {
    const objName = putMatch[1].trim();
    const location = putMatch[2].trim();
    objectUpdates.push({
      name: objName.charAt(0).toUpperCase() + objName.slice(1),
      usual: location,
    });
    facts.push({
      category: "PERSONAL_FACT",
      subject: objName,
      relation: "was placed at",
      object: location,
      confidence: 0.9,
    });
  }

  if (obj && !putMatch) {
    candidates.push({
      category: "SAFETY_EVENT",
      type: "misplaced_object",
      description: `Looking for ${obj.toLowerCase()}.`,
      importance: 0.65,
    });
  }
  if (confusion) {
    candidates.push({
      category: "SAFETY_EVENT",
      type: "confusion",
      description: `Showed signs of disorientation: "${text.slice(0, 120)}"`,
      importance: 0.92,
    });
  }

  // Always record spoken utterances as a voice memory so nothing spoken is lost
  if (candidates.length === 0) {
    candidates.push({
      category: "VOICE_MEMORY",
      type: "spoken_memory",
      description: `Said: "${text.slice(0, 180)}"`,
      importance: 0.62,
    });
  }

  return {
    candidates,
    facts,
    objectUpdates,
    signals: { confusion, agitation, object: obj },
  };
}

async function extractWithOpenRouter(text: string, patientName: string) {
  const apiKey = getEnv("OPENROUTER_API_KEY");
  if (!apiKey) return null;

  const model = getEnv("OPENROUTER_MODEL") ?? "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free";
  const prompt = `Extract structured memories and facts from what ${patientName} just said.
Utterance: "${text}"

Return ONLY valid JSON matching this schema (no markdown fences):
{
  "episodes": [
    { "category": "VOICE_MEMORY|PERSONAL_FACT|FAMILY_RELATIONSHIP|PREFERENCE|ROUTINE|IMPORTANT_EVENT|CONVERSATION_MEMORY|SAFETY_EVENT", "type": "short_snake_case", "description": "concise third-person memory summary", "person": "optional name", "importance": 0.5_to_1.0 }
  ],
  "facts": [
    { "category": "PERSONAL_FACT|FAMILY_RELATIONSHIP|PREFERENCE|ROUTINE", "subject": "${patientName} or entity", "relation": "verb phrase", "object": "value", "confidence": 0.7_to_1.0 }
  ],
  "objectUpdates": [
    { "name": "Object name if user mentioned placing/keeping an item somewhere", "usual": "where it is" }
  ],
  "confusion": false,
  "agitation": false
}`;

  try {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": getEnv("OPENROUTER_SITE_URL") ?? "http://localhost:8080",
        "X-OpenRouter-Title": "CareCompanion memory extraction",
      },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        max_tokens: 700,
        temperature: 0.1,
      }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | null } }>;
    };
    const raw = data.choices?.[0]?.message?.content?.trim();
    if (!raw) return null;
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    return JSON.parse(jsonMatch[0]) as {
      episodes?: Array<{
        category?: string;
        type?: string;
        description?: string;
        person?: string;
        importance?: number;
      }>;
      facts?: Array<{
        category?: string;
        subject?: string;
        relation?: string;
        object?: string;
        confidence?: number;
      }>;
      objectUpdates?: Array<{ name?: string; usual?: string }>;
      confusion?: boolean;
      agitation?: boolean;
    };
  } catch {
    return null;
  }
}

export const Route = createFileRoute("/api/memory/extract")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      POST: async ({ request }) => {
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return withApiCors(request, Response.json({ error: "Invalid extraction payload" }, { status: 400 }));
        }

        const { ownerId, text, source, patientName = "Patient", familyNames = [], objectNames = [] } = parsed.data;
        const db = await getDb();
        const now = Date.now();

        const det = deterministicExtract(text, patientName, familyNames, objectNames);
        const llm = await extractWithOpenRouter(text, patientName);

        const episodesToSave = (
          llm?.episodes?.length
            ? llm.episodes
                .filter((e) => e.description)
                .map((e) => ({
                  id: `mem-${randomUUID().slice(0, 8)}`,
                  ownerId,
                  category: VALID_CATEGORIES.has(String(e.category)) ? String(e.category) : "VOICE_MEMORY",
                  type: String(e.type || "spoken_memory"),
                  description: String(e.description),
                  person: e.person ? String(e.person) : undefined,
                  importance: Math.min(1, Math.max(0.4, Number(e.importance ?? 0.72))),
                  timestamp: now,
                  source,
                }))
            : det.candidates.map((c) => ({
                id: `mem-${randomUUID().slice(0, 8)}`,
                ownerId,
                ...c,
                timestamp: now,
                source,
              }))
        );

        const factsToSave = (llm?.facts?.length ? llm.facts : det.facts)
          .filter((f) => f.subject && f.relation && f.object)
          .map((f) => ({
            id: `fact-${randomUUID().slice(0, 8)}`,
            ownerId,
            category: VALID_CATEGORIES.has(String(f.category)) ? String(f.category) : "PERSONAL_FACT",
            subject: String(f.subject),
            relation: String(f.relation),
            object: String(f.object),
            confidence: Math.min(1, Math.max(0.5, Number(f.confidence ?? 0.9))),
            source,
            createdAt: now,
          }));

        const objectUpdates = (llm?.objectUpdates?.length ? llm.objectUpdates : det.objectUpdates)
          .filter((o) => o.name && o.usual)
          .map((o) => ({ name: String(o.name), usual: String(o.usual) }));

        const voiceLog = {
          id: `vlog-${randomUUID().slice(0, 8)}`,
          ownerId,
          speaker: "patient" as const,
          transcript: text,
          source,
          extractedMemoriesCount: episodesToSave.length,
          extractedFactsCount: factsToSave.length,
          timestamp: now,
        };

        await Promise.all([
          db.collection("voice_logs").insertOne({ ...voiceLog }),
          episodesToSave.length ? db.collection("memories").insertMany(episodesToSave.map((e) => ({ ...e }))) : Promise.resolve(),
          factsToSave.length ? db.collection("facts").insertMany(factsToSave.map((f) => ({ ...f }))) : Promise.resolve(),
        ]);

        if (objectUpdates.length) {
          const profile = await db.collection("care_profiles").findOne({ ownerId });
          const rawObjects = profile?.["objects"];
          const existing = (Array.isArray(rawObjects) ? rawObjects : []) as Array<{ name: string; usual: string }>;
          const merged = [...existing];
          for (const upd of objectUpdates) {
            const idx = merged.findIndex((o) => o.name.toLowerCase() === upd.name.toLowerCase());
            if (idx >= 0) merged[idx] = upd;
            else merged.push(upd);
          }
          await db.collection("care_profiles").updateOne(
            { ownerId },
            { $set: { objects: merged, updatedAt: now } },
          );
        }

        const signals = {
          confusion: Boolean(det.signals.confusion || llm?.confusion),
          agitation: Boolean(det.signals.agitation || llm?.agitation),
          object: det.signals.object,
        };

        return withApiCors(
          request,
          Response.json({
            voiceLog,
            episodes: episodesToSave,
            facts: factsToSave,
            objectUpdates,
            signals,
          }),
        );
      },
    },
  },
});

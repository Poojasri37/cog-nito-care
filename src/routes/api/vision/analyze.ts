import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import { getEnv } from "@/lib/env.server";
import { getDb } from "@/lib/mongodb.server";

const Body = z.object({
  ownerId: z.string().min(1),
  imageDataUrl: z.string().min(20).max(2_000_000),
  question: z.string().max(300).optional(),
});

export const Route = createFileRoute("/api/vision/analyze")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      POST: async ({ request }) => {
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return withApiCors(request, Response.json({ error: "Invalid image payload" }, { status: 400 }));
        }

        const apiKey = getEnv("OPENROUTER_API_KEY");
        if (!apiKey) {
          return withApiCors(request, Response.json({ error: "OPENROUTER_API_KEY not configured" }, { status: 503 }));
        }

        const { ownerId, imageDataUrl, question } = parsed.data;
        const models = [
          getEnv("OPENROUTER_VISION_MODEL"),
          "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
          "nvidia/nemotron-3.5-super-vl:free",
        ].filter(Boolean) as string[];

        const prompt = question?.trim()
          ? `Look at this live camera image and answer gently for a dementia care companion: "${question}". Also list visible everyday objects (like glasses, keys, phone, cup, book, remote) and where they appear. Respond ONLY in JSON: {"summary":"1-2 gentle sentences","objects":[{"name":"item","location":"where in view"}]}`
          : `Analyze this live camera image for an elderly care companion. Describe the scene in 1-2 short gentle sentences and list visible everyday objects (glasses, keys, mug, phone, remote, book, etc.) and where they are. Respond ONLY in JSON: {"summary":"1-2 gentle sentences","objects":[{"name":"item","location":"where in view"}]}`;

        let resultJson: { summary?: string; objects?: Array<{ name?: string; location?: string }> } | null = null;
        let lastError = "Vision model unavailable";

        for (const model of models) {
          const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              "HTTP-Referer": getEnv("OPENROUTER_SITE_URL") ?? "http://localhost:8080",
              "X-OpenRouter-Title": "CareCompanion Vision",
            },
            body: JSON.stringify({
              model,
              messages: [
                {
                  role: "user",
                  content: [
                    { type: "text", text: prompt },
                    { type: "image_url", image_url: { url: imageDataUrl } },
                  ],
                },
              ],
              max_tokens: 700,
              temperature: 0.2,
            }),
          });

          if (!res.ok) {
            lastError = `Vision model ${model} returned ${res.status}`;
            continue;
          }

          const payload = (await res.json().catch(() => null)) as {
            choices?: Array<{ message?: { content?: string | null } }>;
          } | null;
          const content = payload?.choices?.[0]?.message?.content?.trim();
          if (!content) continue;
          const match = content.match(/\{[\s\S]*\}/);
          if (match) {
            try {
              resultJson = JSON.parse(match[0]);
              break;
            } catch {
              resultJson = { summary: content, objects: [] };
              break;
            }
          } else {
            resultJson = { summary: content, objects: [] };
            break;
          }
        }

        if (!resultJson?.summary) {
          return withApiCors(request, Response.json({ error: lastError }, { status: 502 }));
        }

        const now = Date.now();
        const db = await getDb();
        const detectedObjects = (resultJson.objects ?? [])
          .filter((o) => o.name && o.location)
          .map((o) => ({ name: String(o.name), usual: String(o.location) }));

        if (detectedObjects.length) {
          const profile = await db.collection("care_profiles").findOne({ ownerId });
          const rawObjects = profile?.["objects"];
          const existing = (Array.isArray(rawObjects) ? rawObjects : []) as Array<{ name: string; usual: string }>;
          const merged = [...existing];
          for (const obj of detectedObjects) {
            const idx = merged.findIndex((x) => x.name.toLowerCase() === obj.name.toLowerCase());
            if (idx >= 0) merged[idx] = obj;
            else merged.push(obj);
          }
          await db.collection("care_profiles").updateOne(
            { ownerId },
            { $set: { objects: merged, updatedAt: now } },
          );
        }

        const episode = {
          id: `mem-${randomUUID().slice(0, 8)}`,
          ownerId,
          category: "SAFETY_EVENT",
          type: "vision_observation",
          description: `Camera vision: ${resultJson.summary}`,
          importance: 0.7,
          timestamp: now,
          source: "camera_vision",
        };
        await db.collection("memories").insertOne({ ...episode });

        return withApiCors(
          request,
          Response.json({
            summary: resultJson.summary,
            objects: detectedObjects,
            episode,
          }),
        );
      },
    },
  },
});

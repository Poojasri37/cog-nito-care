import { createFileRoute } from "@tanstack/react-router";
import { createOpenAI } from "@ai-sdk/openai";
import { streamText, type ModelMessage } from "ai";
import { z } from "zod";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import { getEnv } from "@/lib/env.server";

const Body = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), text: z.string().max(4000) }))
    .max(40),
  context: z.record(z.string(), z.unknown()),
  agent: z.string().max(40).optional(),
});

function systemPrompt(context: unknown, agent?: string) {
  const patient =
    context && typeof context === "object" && "patient" in context
      ? (context as { patient?: { preferredName?: string } }).patient
      : undefined;
  const name = patient?.preferredName || "the patient";
  return `You are CareCompanion, a warm, patient AI companion for a person living with dementia. Active agent: ${agent ?? "CompanionAgent"}.
This is an assistive research prototype — never diagnose, never give medical advice beyond reading the existing schedule.

Speaking style (critical):
- Use short, simple sentences (max 3 sentences, under 55 words total).
- Address the patient as ${name}. Be gentle, unhurried, reassuring. One question at a time.
- Never say "you already asked" or correct her harshly. Validate feelings first, then gently orient.
- Do not assume or invent relationships, diagnoses, routines, or personal details not present in the retrieved context.
- If the patient is confused or anxious: reassure them, use location and visitor details only when they are in context, and suggest a calming activity.
- If they are looking for an object, tell them its usual place from memory.
- Weave in relevant memories naturally from the context. Never invent family facts not in context.

Retrieved memory & context (JSON):
${JSON.stringify(context, null, 1)}`;
}

async function fallbackChatCompletion(
  apiKey: string,
  system: string,
  messages: Array<{ role: "user" | "assistant"; text: string }>,
): Promise<string | null> {
  const candidates = [
    getEnv("OPENROUTER_MODEL"),
    "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    "nvidia/nemotron-3.5-lightning:free",
    "google/gemma-4-31b-it:free",
    "google/gemma-4-26b-a4b-it:free",
  ].filter(Boolean) as string[];

  for (const model of candidates) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": getEnv("OPENROUTER_SITE_URL") ?? "http://localhost:8080",
          "X-OpenRouter-Title": "CareCompanion",
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: system },
            ...messages.map((m) => ({ role: m.role, content: m.text })),
          ],
          max_tokens: 600,
          temperature: 0.4,
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string | null } }>;
      };
      const text = data.choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch {
      // try next model
    }
  }
  return null;
}

export const Route = createFileRoute("/api/companion")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      POST: async ({ request }) => {
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success)
          return withApiCors(request, Response.json({ error: "Invalid request" }, { status: 400 }));
        const apiKey = getEnv("OPENROUTER_API_KEY");
        if (!apiKey)
          return withApiCors(
            request,
            Response.json(
              { error: "Set OPENROUTER_API_KEY in the server environment." },
              { status: 401 },
            ),
          );

        const sys = systemPrompt(parsed.data.context, parsed.data.agent);
        const primaryModel =
          getEnv("OPENROUTER_MODEL") ?? "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free";

        const provider = createOpenAI({
          baseURL: "https://openrouter.ai/api/v1",
          apiKey,
          headers: {
            "HTTP-Referer": getEnv("OPENROUTER_SITE_URL") ?? "http://localhost:8080",
            "X-OpenRouter-Title": "CareCompanion",
          },
        });
        const messages: ModelMessage[] = parsed.data.messages.map((m) => ({
          role: m.role,
          content: m.text,
        }));

        try {
          const result = streamText({
            model: provider.chat(primaryModel),
            system: sys,
            messages,
            maxOutputTokens: 600,
            abortSignal: request.signal,
          });

          // Read first chunk to ensure stream actually emits text; otherwise fall back cleanly
          const reader = result.textStream.getReader();
          const first = await reader.read();
          if (!first.done && first.value) {
            const stream = new ReadableStream<Uint8Array>({
              async start(controller) {
                const enc = new TextEncoder();
                controller.enqueue(enc.encode(first.value));
                try {
                  while (true) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    if (value) controller.enqueue(enc.encode(value));
                  }
                } finally {
                  controller.close();
                }
              },
            });
            return withApiCors(
              request,
              new Response(stream, {
                headers: { "Content-Type": "text/plain; charset=utf-8" },
              }),
            );
          }
        } catch (err) {
          console.warn("Primary streaming failed, trying fallback completion:", err);
        }

        const fallbackText = await fallbackChatCompletion(apiKey, sys, parsed.data.messages);
        if (fallbackText) {
          return withApiCors(
            request,
            new Response(fallbackText, {
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            }),
          );
        }

        return withApiCors(
          request,
          Response.json({ error: "OpenRouter could not generate a response right now." }, { status: 502 }),
        );
      },
    },
  },
});

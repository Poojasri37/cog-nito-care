import { createFileRoute } from "@tanstack/react-router";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import { getEnv } from "@/lib/env.server";

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export const Route = createFileRoute("/api/voice/transcribe")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      POST: async ({ request }) => {
        const formData = await request.formData().catch(() => null);
        const file = formData?.get("audio");
        if (!(file instanceof File)) {
          return withApiCors(
            request,
            Response.json({ error: "Upload an audio file in the 'audio' field." }, { status: 400 }),
          );
        }
        if (!file.size)
          return withApiCors(
            request,
            Response.json({ error: "The audio recording was empty." }, { status: 400 }),
          );
        if (file.size > MAX_AUDIO_BYTES) {
          return withApiCors(
            request,
            Response.json(
              { error: "Audio recording is too large (maximum 10 MB)." },
              { status: 413 },
            ),
          );
        }

        const apiKey = getEnv("OPENROUTER_API_KEY");
        if (!apiKey) {
          return withApiCors(
            request,
            Response.json(
              {
                error:
                  "OpenRouter transcription is not configured. Set OPENROUTER_API_KEY on the server.",
                fallback: "browser-speech-recognition",
              },
              { status: 503 },
            ),
          );
        }

        const rawFmt = (file.type.split("/")[1] ?? "webm").split(";")[0].toLowerCase();
        const audioFormat = rawFmt === "mpeg" ? "mp3" : rawFmt || "webm";
        const base64Audio = Buffer.from(await file.arrayBuffer()).toString("base64");
        const audioModels = [
          getEnv("OPENROUTER_AUDIO_MODEL"),
          "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
        ].filter(Boolean) as string[];

        let text = "";
        let lastStatus = 502;
        for (const model of audioModels) {
          const upstream = await fetch("https://openrouter.ai/api/v1/chat/completions", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
              "HTTP-Referer": getEnv("OPENROUTER_SITE_URL") ?? "http://localhost:8080",
              "X-OpenRouter-Title": "CareCompanion voice transcription",
            },
            body: JSON.stringify({
              model,
              messages: [
                {
                  role: "user",
                  content: [
                    {
                      type: "text",
                      text: "Transcribe the spoken words exactly. Return only the transcription, with no commentary.",
                    },
                    {
                      type: "input_audio",
                      input_audio: {
                        data: base64Audio,
                        format: audioFormat,
                      },
                    },
                  ],
                },
              ],
              max_tokens: 500,
              stream: false,
            }),
          });

          lastStatus = upstream.status;
          if (!upstream.ok) {
            const details = await upstream.text();
            console.error(
              `OpenRouter transcription failed on ${model} (${upstream.status}): ${details.slice(0, 600)}`,
            );
            continue;
          }

          const response = (await upstream.json()) as {
            choices?: Array<{
              message?: { content?: string | Array<{ type?: string; text?: string }> };
            }>;
          };
          const content = response.choices?.[0]?.message?.content;
          text =
            typeof content === "string"
              ? content.trim()
              : Array.isArray(content)
                ? content
                    .map((part) => part.text ?? "")
                    .join(" ")
                    .trim()
                : "";
          if (text) break;
        }

        if (!text) {
          return withApiCors(
            request,
            Response.json(
              {
                error:
                  lastStatus === 402
                    ? "OpenRouter audio transcription requires credits for this audio format. Please use Chrome/Edge speech recognition."
                    : "The transcription service could not process this recording.",
                fallback: "browser-speech-recognition",
              },
              { status: 502 },
            ),
          );
        }
        return withApiCors(request, Response.json({ text, language: "en" }));
      },
    },
  },
});

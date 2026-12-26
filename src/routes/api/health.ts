import { createFileRoute } from "@tanstack/react-router";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import { getEnv } from "@/lib/env.server";
import { getDb } from "@/lib/mongodb.server";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      GET: async ({ request }) => {
        try {
          const db = await getDb();
          await db.command({ ping: 1 });
          const [memories, facts, voiceLogs, faces, accounts] = await Promise.all([
            db.collection("memories").countDocuments(),
            db.collection("facts").countDocuments(),
            db.collection("voice_logs").countDocuments(),
            db.collection("faces").countDocuments(),
            db.collection("accounts").countDocuments(),
          ]);
          return withApiCors(
            request,
            Response.json({
              ok: true,
              mongodb: "connected",
              dbName: db.databaseName,
              counts: { memories, facts, voiceLogs, faces, accounts },
              openrouterConfigured: Boolean(getEnv("OPENROUTER_API_KEY")),
            }),
          );
        } catch (error) {
          console.error("Health check failed:", error);
          return withApiCors(
            request,
            Response.json(
              {
                ok: false,
                mongodb: "error",
                error: error instanceof Error ? error.message : "Database error",
                openrouterConfigured: Boolean(getEnv("OPENROUTER_API_KEY")),
              },
              { status: 500 },
            ),
          );
        }
      },
    },
  },
});

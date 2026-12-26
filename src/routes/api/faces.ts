import { randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import type { FamilyMember, StoredFace } from "@/lib/care-data";
import { getDb } from "@/lib/mongodb.server";

interface FaceDoc extends StoredFace {
  ownerId: string;
}

interface ProfileDoc {
  ownerId: string;
  family?: FamilyMember[];
  patient?: { preferredName?: string };
}

const EnrollSchema = z.object({
  ownerId: z.string().min(1),
  faceId: z.string().optional(),
  name: z.string().min(1).max(80),
  relation: z.string().min(1).max(80),
  facts: z.array(z.string().max(240)).max(20).optional(),
  descriptor: z.array(z.number()).length(128),
  imageDataUrl: z.string().max(500_000),
});

const SeenSchema = z.object({
  ownerId: z.string().min(1),
  faceId: z.string().min(1),
  confidence: z.number().min(0).max(100),
});

function makeInitials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .map((p) => p[0] ?? "")
      .join("")
      .slice(0, 2)
      .toUpperCase() || "??"
  );
}

function hashHue(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) % 360;
  return h;
}

export const Route = createFileRoute("/api/faces")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const ownerId = url.searchParams.get("ownerId") || "demo";
        const db = await getDb();
        const faces = await db
          .collection<FaceDoc>("faces")
          .find({ ownerId }, { projection: { _id: 0 } })
          .sort({ lastSeen: -1 })
          .toArray();
        return withApiCors(request, Response.json({ faces }));
      },
      POST: async ({ request }) => {
        const parsed = EnrollSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return withApiCors(
            request,
            Response.json({ error: "Invalid face enrollment payload" }, { status: 400 }),
          );
        }

        const { ownerId, faceId, name, relation, facts = [], descriptor, imageDataUrl } =
          parsed.data;
        const db = await getDb();
        const facesCol = db.collection<FaceDoc>("faces");
        const now = Date.now();

        if (faceId) {
          const existing = await facesCol.findOne({ ownerId, id: faceId });
          if (existing) {
            const existingDescriptors = Array.isArray(existing.descriptors)
              ? existing.descriptors
              : [existing.descriptor];
            const updatedDescriptors = [...existingDescriptors.slice(-4), descriptor];
            await facesCol.updateOne(
              { ownerId, id: faceId },
              {
                $set: {
                  descriptors: updatedDescriptors,
                  imageDataUrl,
                  lastSeen: now,
                },
              },
            );
            const updated = await facesCol.findOne(
              { ownerId, id: faceId },
              { projection: { _id: 0 } },
            );
            return withApiCors(request, Response.json({ face: updated }));
          }
        }

        const id = `face-${randomUUID().slice(0, 8)}`;
        const cleanFacts = facts.map((f) => f.trim()).filter(Boolean);
        const faceDoc: FaceDoc = {
          id,
          ownerId,
          name: name.trim(),
          relation: relation.trim(),
          initials: makeInitials(name),
          hue: hashHue(name),
          facts: cleanFacts,
          descriptor,
          descriptors: [descriptor],
          imageDataUrl,
          visitCount: 1,
          lastSeen: now,
          createdAt: now,
        };

        await facesCol.insertOne({ ...faceDoc });

        const profilesCol = db.collection<ProfileDoc>("care_profiles");
        const profile = await profilesCol.findOne({ ownerId });
        const existingFamily = Array.isArray(profile?.family) ? profile.family : [];
        const hasMember = existingFamily.some(
          (f) => f.name.toLowerCase() === name.trim().toLowerCase(),
        );
        if (!hasMember) {
          const newMember: FamilyMember = {
            id,
            name: name.trim(),
            relation: relation.trim(),
            initials: faceDoc.initials,
            hue: faceDoc.hue,
            facts: cleanFacts,
            lastVisit: "Just now",
          };
          await profilesCol.updateOne(
            { ownerId },
            { $set: { family: [...existingFamily, newMember], updatedAt: now } },
            { upsert: true },
          );
        }

        const patientName = profile?.patient?.preferredName || "Patient";
        await db.collection("facts").insertOne({
          id: `fact-${randomUUID().slice(0, 8)}`,
          ownerId,
          category: "FAMILY_RELATIONSHIP",
          subject: patientName,
          relation: `knows ${relation.trim().toLowerCase()}`,
          object: name.trim(),
          confidence: 1,
          source: "face_capture",
          createdAt: now,
        });

        await db.collection("memories").insertOne({
          id: `mem-${randomUUID().slice(0, 8)}`,
          ownerId,
          category: "IMPORTANT_EVENT",
          type: "face_enrolled",
          person: name.trim(),
          description: `Captured and stored ${name.trim()} (${relation.trim()}) in face memory.`,
          timestamp: now,
          importance: 0.92,
          source: "camera",
        });

        return withApiCors(request, Response.json({ face: faceDoc }));
      },
      PATCH: async ({ request }) => {
        const parsed = SeenSchema.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return withApiCors(
            request,
            Response.json({ error: "Invalid recognition update" }, { status: 400 }),
          );
        }
        const { ownerId, faceId, confidence } = parsed.data;
        const db = await getDb();
        const facesCol = db.collection<FaceDoc>("faces");
        const face = await facesCol.findOne({ ownerId, id: faceId });
        if (!face) {
          return withApiCors(request, Response.json({ error: "Face not found" }, { status: 404 }));
        }
        const now = Date.now();
        await facesCol.updateOne(
          { ownerId, id: faceId },
          { $set: { lastSeen: now }, $inc: { visitCount: 1 } },
        );

        const profilesCol = db.collection("care_profiles");
        await profilesCol.updateOne(
          { ownerId, "family.name": face.name },
          {
            $set: {
              "family.$.lastVisit": "Today",
              "shortTerm.recentPerson": face.name,
              updatedAt: now,
            },
          },
        );

        const episode = {
          id: `mem-${randomUUID().slice(0, 8)}`,
          ownerId,
          category: "IMPORTANT_EVENT",
          type: "family_visit",
          person: face.name,
          description: `Camera recognised ${face.name} (${face.relation}) — ${Math.round(confidence)}% match.`,
          timestamp: now,
          importance: 0.9,
          source: "camera_recognition",
        };
        await db.collection("memories").insertOne({ ...episode });

        return withApiCors(
          request,
          Response.json({
            ok: true,
            episode,
            visitCount: Number(face.visitCount ?? 0) + 1,
            lastSeen: now,
          }),
        );
      },
      DELETE: async ({ request }) => {
        const url = new URL(request.url);
        const ownerId = url.searchParams.get("ownerId") || "demo";
        const id = url.searchParams.get("id");
        if (!id) {
          return withApiCors(request, Response.json({ error: "Missing face id" }, { status: 400 }));
        }
        const db = await getDb();
        await db.collection<FaceDoc>("faces").deleteOne({ ownerId, id });
        return withApiCors(request, Response.json({ ok: true }));
      },
    },
  },
});

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { apiCorsPreflight, withApiCors } from "@/lib/api-cors.server";
import { getDb } from "@/lib/mongodb.server";

interface AccountDoc {
  id: string;
  role: "patient" | "caregiver";
  email: string;
  name: string;
  patientName: string;
  preferredName: string;
  caregiverName?: string;
  dataOwnerId: string;
  inviteCode?: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: number;
}

const CreateBody = z.object({
  action: z.literal("create"),
  role: z.enum(["patient", "caregiver"]),
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(1).max(120),
  patientName: z.string().max(120).optional(),
  preferredName: z.string().max(80).optional(),
  caregiverName: z.string().max(120).optional(),
  inviteCode: z.string().max(32).optional(),
});

const LoginBody = z.object({
  action: z.literal("login"),
  role: z.enum(["patient", "caregiver"]),
  email: z.string().email(),
  password: z.string().min(1),
});

const Body = z.discriminatedUnion("action", [CreateBody, LoginBody]);

function hashPassword(salt: string, password: string): string {
  return createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

function makeInviteCode(): string {
  const bytes = randomBytes(4);
  return Array.from(bytes, (b) => (b % 36).toString(36))
    .join("")
    .toUpperCase();
}

function sanitizeAccount(doc: AccountDoc) {
  return {
    id: doc.id,
    role: doc.role,
    email: doc.email,
    name: doc.name,
    patientName: doc.patientName,
    preferredName: doc.preferredName,
    caregiverName: doc.caregiverName,
    dataOwnerId: doc.dataOwnerId,
    inviteCode: doc.inviteCode,
  };
}

export const Route = createFileRoute("/api/accounts")({
  server: {
    handlers: {
      OPTIONS: async ({ request }) => apiCorsPreflight(request),
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const accountId = url.searchParams.get("accountId");
        if (!accountId) {
          return withApiCors(request, Response.json({ error: "Missing accountId" }, { status: 400 }));
        }
        const db = await getDb();
        const account = await db.collection<AccountDoc>("accounts").findOne({ id: accountId });
        if (!account) {
          return withApiCors(request, Response.json({ error: "Account not found" }, { status: 404 }));
        }
        return withApiCors(request, Response.json({ account: sanitizeAccount(account) }));
      },
      POST: async ({ request }) => {
        const parsed = Body.safeParse(await request.json().catch(() => null));
        if (!parsed.success) {
          return withApiCors(
            request,
            Response.json({ error: "Please check all account fields." }, { status: 400 }),
          );
        }

        const db = await getDb();
        const accounts = db.collection<AccountDoc>("accounts");
        const email = parsed.data.email.trim().toLowerCase();

        if (parsed.data.action === "login") {
          const account = await accounts.findOne({ email, role: parsed.data.role });
          if (
            !account ||
            hashPassword(account.passwordSalt, parsed.data.password) !== account.passwordHash
          ) {
            return withApiCors(
              request,
              Response.json(
                { error: "The email or password is incorrect for this account type." },
                { status: 401 },
              ),
            );
          }
          return withApiCors(request, Response.json({ account: sanitizeAccount(account) }));
        }

        const existing = await accounts.findOne({ email, role: parsed.data.role });
        if (existing) {
          return withApiCors(
            request,
            Response.json({ error: "An account with this email already exists." }, { status: 409 }),
          );
        }

        let owner: AccountDoc | null = null;
        if (parsed.data.role === "caregiver") {
          const code = parsed.data.inviteCode?.trim().toUpperCase();
          if (!code) {
            return withApiCors(
              request,
              Response.json({ error: "Enter the patient's care code." }, { status: 400 }),
            );
          }
          owner = await accounts.findOne({ role: "patient", inviteCode: code });
          if (!owner) {
            return withApiCors(
              request,
              Response.json(
                { error: "That patient code was not found in MongoDB. Create the patient account first." },
                { status: 404 },
              ),
            );
          }
        }

        const id = randomUUID();
        const salt = randomUUID();
        const inviteCode = parsed.data.role === "patient" ? makeInviteCode() : undefined;
        const patientName =
          owner?.patientName ?? parsed.data.patientName?.trim() ?? parsed.data.name.trim();
        const preferredName =
          owner?.preferredName ??
          parsed.data.preferredName?.trim() ??
          (patientName.split(/\s+/)[0] || "there");
        const caregiverName =
          parsed.data.role === "caregiver"
            ? parsed.data.name.trim()
            : parsed.data.caregiverName?.trim() || undefined;
        const dataOwnerId = owner?.id ?? id;

        const accountDoc: AccountDoc = {
          id,
          role: parsed.data.role,
          email,
          name: parsed.data.name.trim(),
          patientName,
          preferredName,
          caregiverName,
          dataOwnerId,
          inviteCode,
          passwordSalt: salt,
          passwordHash: hashPassword(salt, parsed.data.password),
          createdAt: Date.now(),
        };

        await accounts.insertOne({ ...accountDoc });
        if (owner) {
          await accounts.updateOne(
            { id: owner.id },
            { $set: { caregiverName: parsed.data.name.trim() } },
          );
        }

        return withApiCors(
          request,
          Response.json({ account: sanitizeAccount(accountDoc), inviteCode }),
        );
      },
    },
  },
});

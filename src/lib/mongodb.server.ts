import { MongoClient, type Db } from "mongodb";
import { getEnv } from "./env.server";

declare global {
  var __careMongoClientPromise: Promise<MongoClient> | undefined;
  var __careMongoIndexesReady: Promise<void> | undefined;
}

export async function getMongoClient(): Promise<MongoClient> {
  const uri = getEnv("MONGODB_URI");
  if (!uri) {
    throw new Error("MONGODB_URI is not configured in .env.local or server environment.");
  }

  if (!globalThis.__careMongoClientPromise) {
    const client = new MongoClient(uri, {
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 8000,
    });
    globalThis.__careMongoClientPromise = client.connect().catch((err) => {
      globalThis.__careMongoClientPromise = undefined;
      throw err;
    });
  }

  return globalThis.__careMongoClientPromise;
}

async function ensureIndexes(db: Db): Promise<void> {
  if (!globalThis.__careMongoIndexesReady) {
    globalThis.__careMongoIndexesReady = (async () => {
      await Promise.all([
        db.collection("accounts").createIndex({ email: 1, role: 1 }, { unique: true }),
        db.collection("accounts").createIndex({ id: 1 }, { unique: true }),
        db.collection("accounts").createIndex({ inviteCode: 1 }, { sparse: true }),
        db.collection("care_profiles").createIndex({ ownerId: 1 }, { unique: true }),
        db.collection("memories").createIndex({ ownerId: 1, timestamp: -1 }),
        db.collection("facts").createIndex({ ownerId: 1, id: 1 }),
        db.collection("voice_logs").createIndex({ ownerId: 1, timestamp: -1 }),
        db.collection("faces").createIndex({ ownerId: 1, id: 1 }),
        db.collection("alerts").createIndex({ ownerId: 1, timestamp: -1 }),
        db.collection("scores").createIndex({ ownerId: 1, timestamp: 1 }),
        db.collection("movement").createIndex({ ownerId: 1, timestamp: 1 }),
        db.collection("notes").createIndex({ ownerId: 1, timestamp: -1 }),
        db.collection("vitals").createIndex({ ownerId: 1, timestamp: -1 }),
        db.collection("agent_traces").createIndex({ ownerId: 1, timestamp: -1 }),
      ]);
    })().catch((err) => {
      globalThis.__careMongoIndexesReady = undefined;
      console.warn("MongoDB index creation warning:", err);
    });
  }
  await globalThis.__careMongoIndexesReady;
}

export async function getDb(): Promise<Db> {
  const client = await getMongoClient();
  const dbName = getEnv("MONGODB_DB_NAME") ?? "carecompanion";
  const db = client.db(dbName);
  await ensureIndexes(db);
  return db;
}

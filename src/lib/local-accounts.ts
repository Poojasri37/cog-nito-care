import { apiUrl } from "./api-url";

export type LocalAccountRole = "patient" | "caregiver";

export type LocalAccount = {
  id: string;
  role: LocalAccountRole;
  email: string;
  name: string;
  patientName: string;
  preferredName: string;
  caregiverName?: string;
  dataOwnerId: string;
  inviteCode?: string;
};

export type LocalSession =
  | { role: "demo" }
  | { role: LocalAccountRole; accountId: string; dataOwnerId: string };

const ACCOUNTS_KEY = "carecompanion-local-accounts-v1";
const SESSION_KEY = "carecompanion-local-session-v1";

function readCachedAccounts(): LocalAccount[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    if (!raw) return [];
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? (value as LocalAccount[]) : [];
  } catch {
    return [];
  }
}

function cacheAccount(account: LocalAccount): void {
  try {
    const accounts = readCachedAccounts().filter((item) => item.id !== account.id);
    accounts.push(account);
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // ignore storage quota issues
  }
}

export function getLocalSession(): LocalSession | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as LocalSession;
  } catch {
    localStorage.removeItem(SESSION_KEY);
    return null;
  }
}

export function setLocalSession(session: LocalSession): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearLocalSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

export async function createLocalAccount(input: {
  role: LocalAccountRole;
  email: string;
  password: string;
  name: string;
  patientName?: string;
  preferredName?: string;
  caregiverName?: string;
  inviteCode?: string;
}): Promise<{ account: LocalAccount; inviteCode?: string }> {
  const res = await fetch(apiUrl("/api/accounts"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "create",
      role: input.role,
      email: input.email,
      password: input.password,
      name: input.name,
      patientName: input.patientName,
      preferredName: input.preferredName,
      caregiverName: input.caregiverName,
      inviteCode: input.inviteCode,
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    account?: LocalAccount;
    inviteCode?: string;
    error?: string;
  } | null;

  if (!res.ok || !payload?.account) {
    throw new Error(payload?.error ?? "Unable to create account in MongoDB.");
  }

  cacheAccount(payload.account);
  setLocalSession({
    role: payload.account.role,
    accountId: payload.account.id,
    dataOwnerId: payload.account.dataOwnerId,
  });

  return { account: payload.account, inviteCode: payload.inviteCode };
}

export async function loginLocalAccount(
  email: string,
  password: string,
  role: LocalAccountRole,
): Promise<LocalAccount> {
  const res = await fetch(apiUrl("/api/accounts"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: "login",
      role,
      email,
      password,
    }),
  });

  const payload = (await res.json().catch(() => null)) as {
    account?: LocalAccount;
    error?: string;
  } | null;

  if (!res.ok || !payload?.account) {
    throw new Error(payload?.error ?? "The email or password is incorrect for this account type.");
  }

  cacheAccount(payload.account);
  setLocalSession({
    role: payload.account.role,
    accountId: payload.account.id,
    dataOwnerId: payload.account.dataOwnerId,
  });

  return payload.account;
}

export function getCurrentLocalAccount(): LocalAccount | null {
  const session = getLocalSession();
  if (!session || session.role === "demo") return null;
  return readCachedAccounts().find((account) => account.id === session.accountId) ?? null;
}

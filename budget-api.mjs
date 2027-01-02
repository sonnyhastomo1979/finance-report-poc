import { randomBytes, scrypt, scryptSync, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import {
  createFirestoreStore,
  sqliteStore,
  volumeStore,
} from "./budget-store.mjs";
import { fileURLToPath } from "node:url";
import { amountError, departments, parseLimit } from "./public/budget.mjs";
import { validateMonth } from "./public/report.mjs";

const derive = promisify(scrypt);
const sessionSeconds = 30 * 60;
const randomId = () => randomBytes(32).toString("hex");
const normalize = (email) => email.trim().toLowerCase();

export function budgetOptions(env) {
  let managers = [];
  if (env.NODE_ENV === "test" && env.FORGE_QA_EMAIL && env.FORGE_QA_PASSWORD) {
    managers = [{ email: env.FORGE_QA_EMAIL, password: env.FORGE_QA_PASSWORD }];
  } else if (env.BUDGET_MANAGERS) {
    try {
      managers = JSON.parse(env.BUDGET_MANAGERS);
    } catch {
      throw new Error("Invalid manager configuration");
    }
  }
  const database =
    env.BUDGET_DB_PATH ??
    (env.DATABASE_URL?.startsWith("file:")
      ? fileURLToPath(env.DATABASE_URL)
      : ".data/budgets.sqlite");
  const volume = env.BUDGET_VOLUME;
  const firestoreDatabase = env.BUDGET_FIRESTORE_DATABASE;
  const firestoreProject = env.GOOGLE_CLOUD_PROJECT;
  if (
    firestoreDatabase &&
    (!firestoreProject ||
      !/^(\(default\)|[a-z][a-z0-9-]{2,62})$/.test(firestoreDatabase))
  )
    throw new Error("Invalid Firestore configuration");
  if (volume && firestoreDatabase) throw new Error("Choose one budget store");
  if (env.K_SERVICE && managers.length && !volume && !firestoreDatabase) {
    throw new Error(
      "Cloud Run budgets require BUDGET_FIRESTORE_DATABASE or a private persistent BUDGET_VOLUME",
    );
  }
  return {
    managers,
    database,
    volume,
    firestoreDatabase,
    firestoreProject,
    secure: Boolean(env.K_SERVICE) || env.BUDGET_SECURE_COOKIE === "1",
  };
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 4096) throw new Error("Request too large");
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString());
  if (!body || typeof body !== "object" || Array.isArray(body))
    throw new Error("Invalid body");
  return body;
}

export function createBudgetApi({
  managers = [],
  database = ":memory:",
  volume,
  firestoreDatabase,
  firestoreProject,
  secure = false,
  now = Date.now,
}) {
  const accounts = new Map();
  const salt = randomBytes(16);
  if (!Array.isArray(managers)) throw new Error("Expected a list of managers");
  for (const { email, password } of managers) {
    if (
      typeof email !== "string" ||
      email.length > 254 ||
      !/^[^\s@]+@[^\s@]+$/.test(email) ||
      typeof password !== "string" ||
      password.length < 12 ||
      password.length > 256 ||
      accounts.has(normalize(email))
    ) {
      throw new Error("Invalid or duplicate manager");
    }
    accounts.set(normalize(email), scryptSync(password, salt, 32));
  }
  const store = accounts.size
    ? firestoreDatabase
      ? createFirestoreStore(firestoreProject, firestoreDatabase)
      : volume
        ? volumeStore(volume)
        : sqliteStore(database)
    : null;
  const sessions = new Map();
  const attempts = new Map();
  const cookieName = secure ? "__Host-ledger" : "ledger";
  const cookie = (id, seconds) =>
    `${cookieName}=${id}; Max-Age=${seconds}; Path=/; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;

  async function handle(request, response, url) {
    const send = (status, data) => {
      response.writeHead(status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(JSON.stringify(data));
    };
    const fail = (status, error) => send(status, { error });
    const login = url.pathname === "/api/session";
    if (!login && url.pathname !== "/api/budgets")
      return fail(404, "Not found");
    const methods = login ? ["GET", "POST", "DELETE"] : ["GET", "PUT"];
    if (!methods.includes(request.method)) {
      response.setHeader("Allow", methods.join(", "));
      return fail(405, "Method not allowed");
    }
    const { headers, method } = request;
    if (
      headers["sec-fetch-site"] === "cross-site" ||
      (headers.origin &&
        headers.origin !== `${secure ? "https" : "http"}://${headers.host}`)
    ) {
      return fail(403, "Use the report to manage budgets");
    }
    const id = headers.cookie
      ?.split(/;\s*/)
      .find((part) => part.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    const time = now();
    for (const [key, entry] of sessions)
      if (entry.expires <= time) sessions.delete(key);
    const manager = sessions.get(id);
    if (login && method === "GET")
      return send(200, { manager: manager ?? null });
    if (method !== "POST") {
      if (!manager) return fail(401, "Sign in to manage budgets");
      // A stale tab must never write a limit under a different signed-in account.
      if (headers["x-budget-context"] !== manager.context)
        return fail(403, "Your session changed");
      if (method === "DELETE") {
        sessions.delete(id);
        response.setHeader("Set-Cookie", cookie("", 0));
        return send(200, { manager: null });
      }
    }
    let body;
    if (method === "POST" || method === "PUT") {
      if (headers["content-type"]?.split(";")[0] !== "application/json") {
        return fail(415, "Expected JSON");
      }
      try {
        body = await readBody(request);
      } catch {
        return fail(400, "Invalid request");
      }
    }
    if (login) {
      if (!accounts.size)
        return fail(503, "Manager sign-in is not configured on this server");
      for (const [key, entry] of attempts)
        if (entry.until <= time) attempts.delete(key);
      const address = request.socket.remoteAddress;
      const window = attempts.get(address) ?? {
        count: 0,
        until: time + 60_000,
      };
      if (window.count >= 10)
        return fail(429, "Too many attempts. Try again in a minute");
      window.count++;
      attempts.set(address, window);
      const email = typeof body.email === "string" ? normalize(body.email) : "";
      const expected = accounts.get(email);
      const supplied = typeof body.password === "string" ? body.password : "";
      const result = await derive(supplied, salt, 32);
      if (!timingSafeEqual(result, expected ?? Buffer.alloc(32)) || !expected) {
        return fail(401, "Incorrect email or password");
      }
      attempts.delete(address);
      sessions.delete(id);
      const nextId = randomId();
      const next = {
        email,
        context: randomId(),
        expires: now() + sessionSeconds * 1000,
      };
      sessions.set(nextId, next);
      response.setHeader("Set-Cookie", cookie(nextId, sessionSeconds));
      return send(200, { manager: next });
    }

    const month = url.searchParams.get("month");
    const department = url.searchParams.get("department");
    try {
      validateMonth(month);
    } catch {
      return fail(400, "Invalid reporting period");
    }
    if (!departments.includes(department) || url.searchParams.size !== 2) {
      return fail(400, "Choose a reporting period and department");
    }
    if (sessions.get(id) !== manager || manager.expires <= now()) {
      return fail(401, "Sign in to manage budgets");
    }
    const key = [manager.email, month, department];
    if (method === "PUT") {
      const amount = parseLimit(body.limit);
      if (amount === null || Object.keys(body).length !== 1)
        return fail(400, amountError);
      await store.set(...key, amount);
      return send(200, { limit: amount });
    }
    return send(200, { limit: await store.get(...key) });
  }
  return { handle, close: () => store?.close?.() };
}

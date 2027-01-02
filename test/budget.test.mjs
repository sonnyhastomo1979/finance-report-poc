import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { budgetOptions } from "../budget-api.mjs";
import {
  departmentBudget,
  parseLimit,
  amountError,
} from "../public/budget.mjs";
import { monthlyReport, formatAmount } from "../public/report.mjs";
import { expenses } from "../public/expenses.mjs";
import { createReportServer } from "../server.mjs";

const managers = ["first", "second"].map((name) => ({
  email: name + "@example.test",
  password: randomBytes(24).toString("hex"),
}));
const marketing = "/api/budgets?month=2026-09&department=Marketing";
const operations = "/api/budgets?month=2026-09&department=Operations";
const october = "/api/budgets?month=2026-10&department=Marketing";
const invalid = [
  "",
  " ",
  "-1",
  "0.0",
  "1.5",
  "1e3",
  "1,000",
  "9007199254740992",
  "9007199254740990.9",
  null,
  false,
  0,
  [],
  {},
];

test(
  "Firestore emulator preserves budgets across server restarts and manager isolation",
  { skip: !process.env.FIRESTORE_EMULATOR_HOST },
  async (t) => {
    const options = budgetOptions({
      K_SERVICE: "finance-poc-staging",
      GOOGLE_CLOUD_PROJECT: "demo-finance-poc",
      BUDGET_FIRESTORE_DATABASE: "(default)",
      BUDGET_MANAGERS: JSON.stringify(managers),
    });
    const first = await start(t, options);
    const session = await first.login();
    assert.equal(
      (await first.call(marketing, "PUT", session, { limit: "3000000" }))
        .status,
      200,
    );
    await first.stop();
    const second = await start(t, options);
    const renewed = await second.login();
    assert.equal(
      (await second.call(marketing, "GET", renewed)).data.limit,
      3000000,
    );
    const other = await second.login(managers[1]);
    assert.equal((await second.call(marketing, "GET", other)).data.limit, null);
  },
);

async function start(t, options = {}) {
  const server = createReportServer(undefined, { managers, ...options });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const stop = async () => {
    if (!server.listening) return;
    server.close();
    await once(server, "close");
  };
  t.after(stop);
  async function call(path, method = "GET", session, body, headers = {}) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        ...session,
        ...(body && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    return {
      status: response.status,
      cookie: response.headers.get("set-cookie"),
      data: await response.json(),
    };
  }
  async function login(account = managers[0]) {
    const response = await call("/api/session", "POST", null, account);
    assert.equal(response.status, 200);
    assert.equal(response.data.manager.email, account.email);
    assert.match(response.cookie, /HttpOnly; SameSite=Strict/);
    return {
      cookie: response.cookie.split(";")[0],
      "X-Budget-Context": response.data.manager.context,
    };
  }
  return { call, login, stop, origin };
}

test("AC-01 public September report and locked budget API", async (t) => {
  const { call, origin } = await start(t);
  assert.equal(
    formatAmount(monthlyReport(expenses, "2026-09").total),
    "Rp5.000.000",
  );
  const html = await (await fetch(origin)).text();
  assert.match(html, /id="budget-lock">\s*Sign in to manage budgets\s*</);
  assert.match(html, /id="budget-private" hidden/);
  assert.match(html, /id="spend-change"/);
  assert.deepEqual((await call("/api/session")).data, { manager: null });
  assert.equal((await call(marketing)).status, 401);
  assert.equal(
    (await call(marketing, "PUT", null, { limit: "0" })).status,
    401,
  );
  assert.equal(
    (
      await call("/api/session", "POST", null, {
        ...managers[0],
        password: managers[1].password,
      })
    ).status,
    401,
  );
});

test("AC-02/03 compare saved limits with the existing department totals", async (t) => {
  const { login, call } = await start(t);
  const user = await login();
  const report = monthlyReport(expenses, "2026-09");
  assert.equal((await call(marketing, "GET", user)).data.limit, null);
  const a = await call(marketing, "PUT", user, { limit: "3000000" });
  const b = await call(operations, "PUT", user, { limit: "2000000" });
  assert.deepEqual(departmentBudget(report, "Marketing", a.data.limit), {
    actual: 2500000,
    over: false,
    variance: "Rp500.000 remaining",
  });
  assert.deepEqual(departmentBudget(report, "Operations", b.data.limit), {
    actual: 2500000,
    over: true,
    variance: "Rp500.000 over budget",
  });
  assert.equal((await call(marketing, "GET", user)).data.limit, 3000000);
  assert.equal((await call(operations, "GET", user)).data.limit, 2000000);
});

test("AC-04 monthly limits survive a restart and stay private to the manager", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ledger-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const database = join(dir, "budgets.sqlite");
  const first = await start(t, { database });
  const user = await first.login();
  await first.call(october, "PUT", user, { limit: "1000000" });
  await first.call(marketing, "PUT", user, { limit: "900000" });
  const other = await first.login(managers[1]);
  assert.equal((await first.call(october, "GET", other)).data.limit, null);
  await first.call(october, "PUT", other, { limit: "500" });
  assert.equal(
    (await first.call(october, "GET", { ...user, cookie: other.cookie }))
      .status,
    403,
  );
  assert.equal(
    (
      await first.call(october, "PUT", other, {
        limit: "1",
        manager: managers[0].email,
      })
    ).status,
    400,
  );
  await first.stop();
  const next = await start(t, { database });
  assert.equal((await next.call(october, "GET", user)).status, 401);
  const again = await next.login();
  assert.equal((await next.call(marketing, "GET", again)).data.limit, 900000);
  const saved = await next.call(october, "GET", again);
  const report = monthlyReport(expenses, "2026-10");
  assert.deepEqual(departmentBudget(report, "Marketing", saved.data.limit), {
    actual: 0,
    over: false,
    variance: "Rp1.000.000 remaining",
  });
  assert.equal(
    departmentBudget(report, "Operations", null).variance,
    "No limit set",
  );
  assert.equal(
    (await next.call(october, "GET", await next.login(managers[1]))).data.limit,
    500,
  );
});

test("AC-05 reject invalid amounts on both sides without changing the saved limit", async (t) => {
  const { login, call } = await start(t);
  const user = await login();
  const report = monthlyReport(expenses, "2026-09");
  assert.equal(
    (await call(marketing, "PUT", user, { limit: "0" })).data.limit,
    0,
  );
  assert.equal(departmentBudget(report, "Marketing", 0).over, true);
  assert.equal(
    departmentBudget(report, "Marketing", 2500000).variance,
    "Rp0 remaining",
  );
  assert.equal(
    (
      await call(marketing, "PUT", user, {
        limit: String(Number.MAX_SAFE_INTEGER),
      })
    ).data.limit,
    Number.MAX_SAFE_INTEGER,
  );
  for (const limit of invalid) {
    assert.equal(parseLimit(limit), null);
    const bad = await call(marketing, "PUT", user, { limit });
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, amountError);
  }
  assert.equal(
    (await call(marketing, "GET", user)).data.limit,
    Number.MAX_SAFE_INTEGER,
  );
  for (const path of [
    marketing.replace("09", "13"),
    marketing.replace("Marketing", "Sales"),
    marketing + "&manager=other",
    marketing + "&department=Operations",
  ]) {
    assert.equal((await call(path, "PUT", user, { limit: "1" })).status, 400);
  }
});

test("sessions enforce origin, logout, expiry and JSON-only writes", async (t) => {
  let time = Date.now();
  const { login, call } = await start(t, { now: () => time });
  const user = await login();
  const body = { limit: "1" };
  assert.equal(
    (
      await call(marketing, "PUT", user, body, {
        Origin: "https://example.test",
      })
    ).status,
    403,
  );
  assert.equal(
    (await call(marketing, "PUT", user, body, { "Content-Type": "text/plain" }))
      .status,
    415,
  );
  assert.equal(
    (await call(marketing, "PUT", user, { limit: "2".repeat(5000) })).status,
    400,
  );
  assert.equal((await call(marketing, "POST", user, body)).status, 405);
  assert.equal((await call(marketing, "GET", user)).data.limit, null);
  const closed = await call("/api/session", "DELETE", user);
  assert.match(closed.cookie, /Max-Age=0/);
  assert.equal((await call(marketing, "GET", user)).status, 401);
  const next = await login();
  time += 31 * 60_000;
  assert.equal((await call(marketing, "PUT", next, body)).status, 401);
});

test("Forge disposable credentials only apply in the isolated testing environment", async (t) => {
  const env = {
    FORGE_QA_EMAIL: managers[0].email,
    FORGE_QA_PASSWORD: managers[0].password,
    DATABASE_URL: "file:/tmp/qa.sqlite",
  };
  assert.deepEqual(budgetOptions(env).managers, []);
  const options = budgetOptions({ ...env, NODE_ENV: "test" });
  assert.equal(options.database, "/tmp/qa.sqlite");
  const { login } = await start(t, { ...options, database: ":memory:" });
  await login();
});

test("manager sign-in uses secure cookies behind TLS and throttles repeated failures", async (t) => {
  const { call } = await start(t, { secure: true });
  const valid = await call("/api/session", "POST", null, managers[0]);
  assert.match(valid.cookie, /^__Host-ledger=.*; Secure$/);
  for (let i = 0; i < 10; i++)
    assert.equal((await call("/api/session", "POST", null, {})).status, 401);
  assert.equal((await call("/api/session", "POST", null, {})).status, 429);
});

test("Cloud Run refuses ephemeral manager storage and a volume survives server replacement", async (t) => {
  const env = {
    K_SERVICE: "ledger",
    BUDGET_MANAGERS: JSON.stringify(managers),
  };
  assert.throws(() => budgetOptions(env), /BUDGET_VOLUME/);
  const volume = await mkdtemp(join(tmpdir(), "ledger-volume-"));
  t.after(() => rm(volume, { recursive: true, force: true }));
  const options = budgetOptions({ ...env, BUDGET_VOLUME: volume });
  assert.equal(options.secure, true);
  const first = await start(t, options);
  const user = await first.login();
  assert.equal((await first.call(marketing, "GET", user)).data.limit, null);
  await first.call(marketing, "PUT", user, { limit: "1" });
  await first.call(marketing, "PUT", user, { limit: "0" });
  await first.stop();
  const next = await start(t, options);
  assert.equal(
    (await next.call(marketing, "GET", await next.login())).data.limit,
    0,
  );
  assert.equal(
    (await next.call(marketing, "GET", await next.login(managers[1]))).data
      .limit,
    null,
  );
});

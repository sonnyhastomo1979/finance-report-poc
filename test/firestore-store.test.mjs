import { test } from "node:test";
import assert from "node:assert/strict";
import { firestoreStore } from "../budget-store.mjs";
import { budgetOptions } from "../budget-api.mjs";

test("Firestore budgets preserve isolation, unset, zero and safe integer values", async () => {
  const documents = new Map();
  const client = {
    collection(name) {
      assert.equal(name, "department-budgets");
      return {
        doc(id) {
          assert.match(id, /^[a-f0-9]{64}$/);
          return {
            get: async () => ({
              exists: documents.has(id),
              data: () => documents.get(id),
            }),
            set: async (value) => {
              documents.set(id, value);
            },
          };
        },
      };
    },
    terminate: async () => {},
  };
  const store = firestoreStore(client);
  const key = ["manager@example.com", "2026-09", "Marketing"];
  assert.equal(await store.get(...key), null);
  await store.set(...key, 0);
  assert.equal(await store.get(...key), 0);
  await store.set(...key, Number.MAX_SAFE_INTEGER);
  assert.equal(await store.get(...key), Number.MAX_SAFE_INTEGER);
  assert.equal(await store.get("other@example.com", key[1], key[2]), null);
  assert.equal(await store.get(key[0], "2026-10", key[2]), null);
  assert.equal(await store.get(key[0], key[1], "Operations"), null);
  await assert.rejects(store.set(...key, -1));
  await assert.rejects(store.set(...key, Number.MAX_SAFE_INTEGER + 1));
  assert.equal(
    JSON.stringify([...documents.values()]).includes("manager@example.com"),
    false,
  );
});

test("Cloud Run requires a selected persistent store and rejects conflicting settings", () => {
  const env = {
    K_SERVICE: "pilot",
    BUDGET_MANAGERS:
      '[{"email":"a@example.com","password":"long-password-123"}]',
  };
  assert.throws(() => budgetOptions(env), /BUDGET_VOLUME/);
  assert.throws(
    () => budgetOptions({ ...env, BUDGET_FIRESTORE_DATABASE: "budget" }),
    /Invalid Firestore/,
  );
  assert.throws(
    () =>
      budgetOptions({
        ...env,
        GOOGLE_CLOUD_PROJECT: "arveniq-dev",
        BUDGET_FIRESTORE_DATABASE: "budget",
        BUDGET_VOLUME: "/tmp",
      }),
    /Choose one/,
  );
  const result = budgetOptions({
    ...env,
    GOOGLE_CLOUD_PROJECT: "arveniq-dev",
    BUDGET_FIRESTORE_DATABASE: "budget",
  });
  assert.equal(result.firestoreDatabase, "budget");
  assert.equal(result.firestoreProject, "arveniq-dev");
});

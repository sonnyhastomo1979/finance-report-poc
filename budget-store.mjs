import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { accessSync, constants, mkdirSync, statSync } from "node:fs";
import { access, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseLimit } from "./public/budget.mjs";
import { Firestore } from "@google-cloud/firestore";

export function firestoreStore(client) {
  const collection = client.collection("department-budgets");
  function document(key) {
    return collection.doc(
      createHash("sha256").update(JSON.stringify(key)).digest("hex"),
    );
  }
  return {
    async get(...key) {
      const snapshot = await document(key).get();
      if (!snapshot.exists) return null;
      const amount = snapshot.data()?.amount;
      if (!Number.isSafeInteger(amount) || amount < 0)
        throw new Error("Invalid stored budget");
      return amount;
    },
    async set(manager, month, department, amount) {
      if (!Number.isSafeInteger(amount) || amount < 0)
        throw new Error("Invalid budget");
      await document([manager, month, department]).set({ amount });
    },
    close: () => {
      void client.terminate().catch(() => {});
    },
  };
}

export function createFirestoreStore(projectId, databaseId) {
  return firestoreStore(new Firestore({ projectId, databaseId }));
}

export function sqliteStore(path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE IF NOT EXISTS budgets (
    manager TEXT NOT NULL, month TEXT NOT NULL, department TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount BETWEEN 0 AND 9007199254740991),
    PRIMARY KEY (manager, month, department)
  ) STRICT`);
  const read = db.prepare(
    "SELECT amount FROM budgets WHERE manager=? AND month=? AND department=?",
  );
  const write =
    db.prepare(`INSERT INTO budgets (manager, month, department, amount)
    VALUES (?, ?, ?, ?) ON CONFLICT (manager, month, department)
    DO UPDATE SET amount=excluded.amount`);
  return {
    get: (...key) => read.get(...key)?.amount ?? null,
    set: (...args) => write.run(...args),
    close: () => db.close(),
  };
}

// For a private, persistent volume without SQLite's file locking guarantees.
// The volume must support atomic replacement within a directory. Never create
// the mount point here, since a missing mount would silently lose writes.
export function volumeStore(directory) {
  if (!statSync(directory).isDirectory())
    throw new Error("Invalid budget volume");
  accessSync(directory, constants.R_OK | constants.W_OK | constants.X_OK);
  function location(key) {
    const digest = createHash("sha256")
      .update(JSON.stringify(key))
      .digest("hex");
    return join(directory, digest + ".idr");
  }
  return {
    async get(...key) {
      try {
        const stored = await readFile(location(key), "utf8");
        const amount = parseLimit(stored);
        if (amount === null) throw new Error("Invalid stored budget");
        return amount;
      } catch (err) {
        if (err.code !== "ENOENT") throw err;
        await access(directory, constants.R_OK);
        return null;
      }
    },
    async set(manager, month, department, amount) {
      const target = location([manager, month, department]);
      const temporary = join(directory, randomUUID() + ".tmp");
      try {
        await writeFile(temporary, String(amount), { mode: 0o600, flag: "wx" });
        await rename(temporary, target);
      } catch (err) {
        await unlink(temporary).catch(() => {});
        throw err;
      }
    },
  };
}

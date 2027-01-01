import {
  amountError,
  departmentBudget,
  departments,
  parseLimit,
} from "./budget.mjs";
import { formatAmount, monthLabel } from "./report.mjs";

async function request(path, method, context, body) {
  const headers = {};
  if (context) headers["X-Budget-Context"] = context;
  if (body) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method,
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
    cache: "no-store",
    mode: "same-origin",
    redirect: "error",
  });
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(data.error), { status: response.status });
  return data;
}

export function createBudgetPanel() {
  const byId = (name) => document.getElementById("budget-" + name);
  const signin = byId("signin");
  const login = byId("login");
  const logout = byId("logout");
  const department = byId("department");
  const limit = byId("limit");
  const save = byId("save");
  const status = byId("status");
  const error = byId("error");
  const retry = byId("retry");
  const month = document.getElementById("month");
  const changes =
    typeof BroadcastChannel === "function"
      ? new BroadcastChannel("ledger-session")
      : null;
  let report;
  let manager;
  let expiry;
  let revision = 0;
  for (const name of departments) department.add(new Option(name, name));

  function resetMessages() {
    error.textContent = status.textContent = "";
    limit.removeAttribute("aria-invalid");
    retry.hidden = true;
  }

  function clearAmounts() {
    limit.value = "";
    limit.disabled = save.disabled = true;
    byId("saved").textContent = byId("variance").textContent = "";
    byId("track").hidden = true;
    byId("fill").style.width = "0%";
    byId("private").classList.remove("over");
  }

  function setManager(next) {
    ++revision;
    clearTimeout(expiry);
    manager = next;
    resetMessages();
    clearAmounts();
    byId("actual").textContent = "";
    byId("manager").textContent = next?.email ?? "";
    signin.hidden = byId("lock").hidden = Boolean(next);
    byId("private").hidden =
      byId("account").hidden =
      byId("period").hidden =
        !next;
    department.disabled = month.disabled = login.disabled = false;
    department.selectedIndex = 0;
    if (next) {
      signin.reset();
      expiry = setTimeout(
        () => {
          setManager(null);
          error.textContent = "Session expired. Sign in again.";
        },
        Math.max(0, next.expires - Date.now()),
      );
      refresh();
    }
  }

  async function syncSession() {
    setManager(null);
    login.disabled = true;
    const current = revision;
    try {
      const result = await request("/api/session", "GET");
      if (current === revision) setManager(result.manager);
    } catch {
      if (current !== revision) return;
      login.disabled = false;
      error.textContent = "Could not check your session.";
      retry.hidden = false;
      retry.onclick = syncSession;
    }
  }

  signin.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (login.disabled) return;
    resetMessages();
    const current = ++revision;
    login.disabled = true;
    const body = {
      email: byId("email").value,
      password: byId("password").value,
    };
    byId("password").value = "";
    try {
      const result = await request("/api/session", "POST", null, body);
      if (current !== revision) return;
      changes?.postMessage("changed");
      setManager(result.manager);
      department.focus();
    } catch (err) {
      if (current !== revision) return;
      login.disabled = false;
      error.textContent = err.status
        ? err.message
        : "Could not sign in. Try again.";
      byId("password").focus();
    }
  });

  async function signOut(context) {
    setManager(null);
    login.disabled = true;
    const current = revision;
    try {
      await request("/api/session", "DELETE", context);
    } catch (err) {
      if (current !== revision) return;
      if (![401, 403].includes(err.status)) {
        error.textContent =
          "Could not confirm sign-out. Retry before leaving this device.";
        retry.hidden = false;
        retry.onclick = () => signOut(context);
        return;
      }
    }
    if (current !== revision) return;
    changes?.postMessage("changed");
    login.disabled = false;
    byId("email").focus();
  }

  function showLimit(value) {
    const { actual, over, variance } = departmentBudget(
      report,
      department.value,
      value,
    );
    byId("saved").textContent = value === null ? "Unset" : formatAmount(value);
    limit.value = value ?? "";
    const balance = byId("variance");
    balance.setAttribute("role", over ? "alert" : "status");
    balance.textContent = variance;
    byId("private").classList.toggle("over", over);
    byId("track").hidden = value === null;
    const share = value ? Math.min(1, actual / value) : Number(over);
    byId("fill").style.width = `${100 * share}%`;
  }

  async function refresh(saving = false) {
    if (!manager || !report) return;
    const current = ++revision;
    const params = new URLSearchParams({
      month: report.month,
      department: department.value,
    });
    resetMessages();
    const returnFocus = saving && byId("edit").contains(document.activeElement);
    if (saving) {
      department.disabled =
        month.disabled =
        limit.disabled =
        save.disabled =
          true;
    } else {
      clearAmounts();
      byId("period").textContent = monthLabel(report.month);
      const { actual } = departmentBudget(report, department.value, null);
      byId("actual").textContent = formatAmount(actual);
    }
    status.textContent = saving ? "Saving…" : "Loading budget…";
    try {
      const result = await request(
        "/api/budgets?" + params,
        saving ? "PUT" : "GET",
        manager.context,
        saving ? { limit: limit.value } : undefined,
      );
      // Never display an earlier period's response after a selection or session change.
      if (current !== revision) return;
      showLimit(result.limit);
      status.textContent = saving ? "Limit saved." : "";
      save.disabled = limit.disabled = false;
      if (returnFocus && document.activeElement === document.body) save.focus();
    } catch (err) {
      if (current !== revision) return;
      if ([401, 403].includes(err.status)) {
        setManager(null);
        error.textContent = "Session changed. Sign in again.";
        return;
      }
      status.textContent = "";
      error.textContent = saving
        ? "Could not confirm the save. Reload the budget to check."
        : "Could not load this budget.";
      retry.hidden = false;
      retry.onclick = () => refresh();
    } finally {
      if (current === revision) department.disabled = month.disabled = false;
    }
  }

  byId("edit").addEventListener("submit", (event) => {
    event.preventDefault();
    if (save.disabled || !manager) return;
    if (parseLimit(limit.value) === null) {
      status.textContent = "";
      error.textContent = amountError;
      limit.setAttribute("aria-invalid", "true");
      limit.focus();
      return;
    }
    refresh(true);
  });
  limit.addEventListener("input", resetMessages);
  department.addEventListener("change", () => refresh());
  logout.addEventListener("click", () => signOut(manager.context));
  if (changes) changes.onmessage = () => setManager(null);
  window.addEventListener("pagehide", () => {
    signin.reset();
    setManager(null);
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) syncSession();
  });
  syncSession();
  return {
    setReport(next) {
      report = next;
      refresh();
    },
  };
}

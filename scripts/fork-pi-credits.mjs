#!/usr/bin/env node
// Prints Pi's Experiential Labs and Fireworks credits and limits as one framed JSON line for
// apps/web/src/forkPiCredits.ts. Reads keys from Pi's auth store and never prints them.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const RESULT_PREFIX = "FORK_PI_CREDITS_RESULT";
// Covers all of a provider's requests, and ends before the browser stops waiting for the script.
const PROVIDER_TIMEOUT_MS = 25_000;
const DAY_MS = 86_400_000;
const FIREWORKS_ORIGIN = "https://api.fireworks.ai";
const EXPLABS_ORIGIN = "https://api.experientiallabs.ai";

const WINDOW_MINUTES = { minute: 1, hour: 60, day: 1_440, week: 10_080, month: 43_200 };

const asRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;

function asNumber(value) {
  if (typeof value === "string" && value.trim() === "") return null;
  if (typeof value !== "number" && typeof value !== "string") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

const asText = (value) => (typeof value === "string" && value.trim() ? value.trim() : null);

function firstNumber(record, keys) {
  for (const key of keys) {
    const value = asNumber(record[key]);
    if (value !== null) return value;
  }
  return null;
}

const titleCase = (value) =>
  value.replace(/[_-]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());

export function windowMinutes(name) {
  if (name === null) return null;
  const normalized = name.toLowerCase();
  const counted = /^(\d+)\s*(m|min|minute|h|hour|d|day|w|week|mo|month)s?$/.exec(normalized);
  if (counted) {
    const unit = counted[2].startsWith("mo")
      ? "month"
      : { m: "minute", h: "hour", d: "day", w: "week" }[counted[2][0]];
    return Number(counted[1]) * WINDOW_MINUTES[unit];
  }
  if (normalized === "today" || normalized === "daily") return WINDOW_MINUTES.day;
  const unit = Object.keys(WINDOW_MINUTES).find((key) => normalized.startsWith(key));
  return unit ? WINDOW_MINUTES[unit] : null;
}

/** Reads one `{ used_*, limit_*, remaining_*, resets_at }` allowance, whatever its unit. */
function readWindow(value, id, label, name, models) {
  const record = asRecord(value);
  if (!record) return null;
  const unit = ["tokens", "usd", "credits", "requests"].find(
    (candidate) => asNumber(record[`limit_${candidate}`]) !== null,
  );
  const pick = (field) => firstNumber(record, unit ? [`${field}_${unit}`, field] : [field]);
  const limit = pick("limit");
  if (limit === null || limit <= 0) return null;
  const remaining = pick("remaining");
  const used = pick("used") ?? (remaining === null ? null : limit - remaining);
  if (used === null) return null;
  const windowName = asText(record.window) ?? name;
  const resetsAt = asText(record.resets_at);
  return {
    id,
    label,
    unit: unit ?? "credits",
    used,
    limit,
    remaining: remaining ?? Math.max(0, limit - used),
    resetsAt: resetsAt !== null && Number.isFinite(Date.parse(resetsAt)) ? resetsAt : null,
    durationMins: windowMinutes(windowName),
    models,
  };
}

const modelNames = (value) =>
  (Array.isArray(value) ? value : []).flatMap((model) => {
    const name = asText(model) ?? asText(asRecord(model)?.name) ?? asText(asRecord(model)?.slug);
    return name === null ? [] : [name];
  });

/** Paid plans nest windows as a single record, a list, or a record keyed by window name. */
function readPlanWindows(value, id, label, models) {
  const direct = readWindow(value, id, label, null, models);
  if (direct) return [direct];
  const container = asRecord(value)?.windows ?? value;
  const entries = Array.isArray(container)
    ? container.map((entry, index) => [String(index), entry])
    : Object.entries(asRecord(container) ?? {});
  return entries.flatMap(([key, entry]) => {
    const record = asRecord(entry);
    const name =
      asText(record?.label) ??
      asText(record?.name) ??
      asText(record?.window) ??
      (/^\d+$/.test(key) ? null : key);
    const window = readWindow(
      entry,
      `${id}:${key}`,
      name === null ? label : `${label} · ${titleCase(name)}`,
      key,
      models,
    );
    return window ? [window] : [];
  });
}

export function normalizeExplabs(payload) {
  const root = asRecord(payload);
  const data = asRecord(root?.data) ?? root;
  if (!data) throw new Error("Unexpected credits response");
  const total = asNumber(data.total_credits);
  const used = asNumber(data.total_usage);
  // A total without its usage says nothing about what is left.
  const derived = used === null ? null : total - used;
  const remaining =
    asNumber(data.remaining) ??
    (total === null ? firstNumber(data, ["balance", "credits"]) : derived);
  if (remaining === null) throw new Error("Credits response has no balance");
  const plan = asRecord(data.plan);
  const tier = asText(plan?.tier);
  const freeCore = asRecord(plan?.free_core);
  const freeCoreWindow = readWindow(
    freeCore?.today,
    "free-core",
    "Free Core",
    "day",
    modelNames(freeCore?.models),
  );
  return {
    remaining,
    total,
    used,
    tier: tier === null ? null : titleCase(tier),
    windows: [
      ...(freeCoreWindow ? [freeCoreWindow] : []),
      ...readPlanWindows(plan?.allowance, "allowance", "Plan", modelNames(plan?.included_models)),
      ...readPlanWindows(plan?.org_wide, "org-wide", "Organization", []),
    ],
  };
}

export function moneyAmount(value) {
  const money = asRecord(value);
  if (!money) return asNumber(value);
  const units = asNumber(money.units);
  const nanos = asNumber(money.nanos);
  return units === null && nanos === null ? null : (units ?? 0) + (nanos ?? 0) / 1e9;
}

export function currencyCode(value) {
  const code = asText(value)?.toUpperCase() ?? "";
  return /^[A-Z]{3}$/.test(code) ? code : "USD";
}

function costOf(value) {
  const record = asRecord(value);
  return moneyAmount(record?.totalCost ?? record?.cost ?? record?.amount);
}

const sumCosts = (items) => items.reduce((sum, item) => sum + (costOf(item) ?? 0), 0);

/** One day's spend, or null when the bucket does not state it. */
function bucketSpend(bucket) {
  const items = asRecord(bucket)?.lineItems;
  if (Array.isArray(items) && items.length > 0) return sumCosts(items);
  return costOf(bucket) ?? (Array.isArray(items) ? 0 : null);
}

/** The top-level items already cover the whole range, so the daily buckets must not be added. */
export function normalizeFireworksSpend(payload, now) {
  const summary = asRecord(payload);
  if (!summary) return { today: null, last30Days: null };
  const buckets = Array.isArray(summary.usageBuckets) ? summary.usageBuckets : [];
  const days = buckets.flatMap((bucket) => {
    const spend = bucketSpend(bucket);
    return spend === null
      ? []
      : [{ date: asText(asRecord(bucket).startTime)?.slice(0, 10) ?? null, spend }];
  });
  const sumDays = (entries) => entries.reduce((sum, { spend }) => sum + spend, 0);
  const today = new Date(now).toISOString().slice(0, 10);
  const hasTotals = Array.isArray(summary.lineItems) && summary.lineItems.length > 0;
  return {
    // Spend that no dated bucket accounts for could be today's, so today is unknown, not zero.
    today:
      hasTotals && days.every(({ date }) => date === null)
        ? null
        : sumDays(days.filter(({ date }) => date === today)),
    last30Days: hasTotals ? sumCosts(summary.lineItems) : sumDays(days),
  };
}

/** One Nexus allowance. A zero `usedPercent` can be left out of the response. */
function readNexusWindow(value) {
  const record = asRecord(value);
  const endTime = asText(record?.endTime);
  const usedPercent = asNumber(record?.usedPercent) ?? (endTime === null ? null : 0);
  if (usedPercent === null) return null;
  const end = Date.parse(endTime ?? "");
  const minutes = (end - Date.parse(asText(record?.startTime) ?? "")) / 60_000;
  return {
    usedPercent: Math.max(0, Math.min(100, usedPercent)),
    resetsAt: Number.isFinite(end) ? endTime : null,
    durationMins: minutes > 0 ? minutes : null,
  };
}

const activeNexusPlan = (payload) => {
  const plans = asRecord(payload)?.nexusPlans;
  return (Array.isArray(plans) ? plans : [])
    .map(asRecord)
    .find((plan) => asText(plan?.state) === "ACTIVE");
};

/** An active Nexus subscription with its usage windows. */
export function normalizeNexusPlan(plan, payload) {
  const usage = asRecord(payload);
  const rollingWindow = readNexusWindow(usage?.rollingWindow);
  const monthly = readNexusWindow(usage?.monthly);
  // Reporting no plan here would show a subscriber's empty prepaid balance as depleted.
  if (rollingWindow === null && monthly === null) {
    throw new Error("Nexus plan usage response has no windows");
  }
  const overage = asText(usage?.overageStatus)?.replace(/^OVERAGE_STATUS_/, "") ?? null;
  return {
    tier: titleCase((asText(plan.tier) ?? "").toLowerCase()),
    overageStatus:
      overage === null || overage === "UNSPECIFIED" ? null : titleCase(overage.toLowerCase()),
    rollingWindow,
    monthly,
  };
}

async function getJson(url, key, signal) {
  const response = await fetch(url, {
    headers: { Accept: "application/json", Authorization: `Bearer ${key}` },
    signal,
  });
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  }
  return response.json();
}

async function fetchExplabs(key, signal) {
  const base = (process.env.EXPLABS_BASE_URL?.trim() || EXPLABS_ORIGIN)
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "");
  return normalizeExplabs(await getJson(`${base}/api/v1/credits`, key, signal));
}

async function fetchNexusPlan(account, name, key, signal) {
  const accountUrl = `${FIREWORKS_ORIGIN}/v1/${name}`;
  let plan;
  try {
    plan = activeNexusPlan(await getJson(`${accountUrl}/nexusPlans`, key, signal));
  } catch (error) {
    // Only a 404 means there is no plan. Any other failure says nothing about it.
    if (error?.status === 404) return null;
    throw error;
  }
  if (!plan) return null;
  const listed = await getJson(`${accountUrl}/users`, key, signal).catch(() => null);
  const users = (Array.isArray(asRecord(listed)?.users) ? listed.users : []).map(asRecord);
  const email = asText(account.email)?.toLowerCase();
  // Another member's usage must not pass for this one's, so only a sole user goes unmatched.
  const user =
    users.find((entry) => email && asText(entry?.email)?.toLowerCase() === email) ??
    (users.length === 1 ? users[0] : null);
  const userName = asText(user?.name) ?? `${name}/users/${name.split("/").at(-1)}`;
  return normalizeNexusPlan(
    plan,
    await getJson(`${FIREWORKS_ORIGIN}/v1/${userName}/nexusPlanUsage`, key, signal),
  );
}

async function fetchFireworks(key, signal) {
  const now = Date.now();
  const accounts = asRecord(
    await getJson(`${FIREWORKS_ORIGIN}/v1/accounts`, key, signal),
  )?.accounts;
  const account = asRecord(Array.isArray(accounts) ? accounts[0] : null);
  const name = asText(account?.name);
  if (!account || name === null) throw new Error("No Fireworks account found");
  const accountUrl = `${FIREWORKS_ORIGIN}/v1/${name}`;
  // Fireworks bills whole UTC days and excludes the end date, so ending today would drop today.
  const range = new URLSearchParams({
    startTime: new Date(now - 29 * DAY_MS).toISOString(),
    endTime: new Date(now + DAY_MS).toISOString(),
    granularity: "DAILY",
  });
  const [nexus, balance, summary] = await Promise.allSettled([
    fetchNexusPlan(account, name, key, signal),
    getJson(`${accountUrl}/balance`, key, signal),
    getJson(`${accountUrl}/billing/summary?${range}`, key, signal),
  ]);
  // Without this, a failed plan read would report a subscriber's empty prepaid balance as depleted.
  if (nexus.status === "rejected") throw nexus.reason;
  if (nexus.value === null && balance.status === "rejected") throw balance.reason;
  const money = balance.status === "fulfilled" ? asRecord(balance.value)?.money : null;
  const amount = moneyAmount(money);
  if (nexus.value === null && amount === null) throw new Error("Balance response has no amount");
  const spend =
    summary.status === "fulfilled"
      ? normalizeFireworksSpend(summary.value, now)
      : { today: null, last30Days: null };
  return {
    balance: amount,
    currency: currencyCode(asRecord(money)?.currencyCode),
    email: asText(account.email),
    tier: asText(account.ratelimitTier) ?? asNumber(account.ratelimitTier)?.toString() ?? null,
    suspendState: asText(account.suspendState),
    nexusPlan: nexus.value,
    ...spend,
  };
}

function credentialKey(entry) {
  const record = asRecord(entry);
  if (!record) return null;
  if (record.type === "oauth") return asText(record.access);
  const key = asText(record.key);
  // Pi also accepts a `$NAME` or `${NAME}` environment reference in place of the key itself.
  const variable = key === null ? null : /^\$(?:\{(\w+)\}|(\w+))$/.exec(key);
  return variable ? asText(process.env[variable[1] ?? variable[2]]) : key;
}

async function readAuthStore() {
  const configured = process.env.PI_CODING_AGENT_DIR?.trim();
  const directory = configured
    ? configured.replace(/^~(?=$|[\\/])/, NodeOS.homedir())
    : NodePath.join(NodeOS.homedir(), ".pi", "agent");
  try {
    return asRecord(
      JSON.parse(await NodeFSP.readFile(NodePath.join(directory, "auth.json"), "utf8")),
    );
  } catch {
    return null;
  }
}

/** Fetch errors can carry request details, so only messages this script wrote are passed on. */
function describeFailure(error) {
  if (!(error instanceof Error)) return "Request failed";
  if (error.name === "TimeoutError") return "Request timed out";
  return error.constructor === Error ? error.message : "Could not reach the provider";
}

async function report(entry, load) {
  const key = credentialKey(entry);
  if (key === null) return { status: "missing" };
  if (key.startsWith("!")) return { status: "error", message: "Command-based keys are not read" };
  try {
    return { status: "ok", ...(await load(key, AbortSignal.timeout(PROVIDER_TIMEOUT_MS))) };
  } catch (error) {
    return { status: "error", message: describeFailure(error) };
  }
}

/** Escapes spaces and non-ASCII text, which a terminal may redraw as cursor moves. */
export const encodeResult = (result) =>
  JSON.stringify(result).replace(
    /[^\u0021-\u007e]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );

async function main() {
  const auth = (await readAuthStore()) ?? {};
  const [explabs, fireworks] = await Promise.all([
    report(auth.explabs, fetchExplabs),
    report(auth.fireworks, fetchFireworks),
  ]);
  const nonce = process.argv[2] ?? "manual";
  process.stdout.write(`${RESULT_PREFIX}:${nonce}:${encodeResult({ explabs, fireworks })}\n`);
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  await main();
}

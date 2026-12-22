import { describe, expect, it } from "vite-plus/test";

import {
  currencyCode,
  moneyAmount,
  normalizeExplabs,
  normalizeFireworksSpend,
  normalizeNexusPlan,
  windowMinutes,
} from "./fork-pi-credits.mjs";

describe("normalizeExplabs", () => {
  it("reads the balance and the daily allowance", () => {
    expect(
      normalizeExplabs({
        data: {
          total_credits: 2,
          total_usage: 0.5,
          plan: {
            tier: "free",
            free_core: {
              today: { used_tokens: 250, limit_tokens: 1_000, resets_at: "2026-12-23T00:00:00Z" },
              models: [{ name: "Clef" }],
            },
          },
        },
      }),
    ).toEqual({
      remaining: 1.5,
      total: 2,
      used: 0.5,
      tier: "Free",
      windows: [
        {
          id: "free-core",
          label: "Free Core",
          unit: "tokens",
          used: 250,
          limit: 1_000,
          remaining: 750,
          resetsAt: "2026-12-23T00:00:00Z",
          durationMins: 1_440,
          models: ["Clef"],
        },
      ],
    });
  });

  it("does not take a missing usage figure for an unspent total", () => {
    expect(() => normalizeExplabs({ total_credits: 2 })).toThrow("no balance");
    expect(normalizeExplabs({ total_credits: 2, remaining: 1 }).remaining).toBe(1);
  });
});

describe("normalizeNexusPlan", () => {
  it("reads both windows, with an omitted percentage as zero", () => {
    expect(
      normalizeNexusPlan(
        { tier: "PRO" },
        {
          overageStatus: "OVERAGE_STATUS_ACTIVE",
          rollingWindow: { startTime: "2026-12-22T09:00:00Z", endTime: "2026-12-22T14:00:00Z" },
          monthly: { usedPercent: 40 },
        },
      ),
    ).toEqual({
      tier: "Pro",
      overageStatus: "Active",
      rollingWindow: { usedPercent: 0, resetsAt: "2026-12-22T14:00:00Z", durationMins: 300 },
      monthly: { usedPercent: 40, resetsAt: null, durationMins: null },
    });
  });

  it("fails on an active plan without windows instead of reporting no plan", () => {
    expect(() => normalizeNexusPlan({ tier: "PRO" }, {})).toThrow("no windows");
  });
});

describe("normalizeFireworksSpend", () => {
  const now = Date.parse("2026-12-22T12:00:00Z");
  const items = (units) => [{ totalCost: { units: String(units) } }];
  const today = { startTime: "2026-12-22T00:00:00Z" };
  const yesterday = { startTime: "2026-12-21T00:00:00Z" };

  it.each([
    [
      "does not add the daily buckets to the range total",
      {
        lineItems: items(5),
        usageBuckets: [
          { ...yesterday, lineItems: items(3) },
          { ...today, lineItems: items(2) },
        ],
      },
      { today: 2, last30Days: 5 },
    ],
    [
      "falls back to a bucket's own cost",
      {
        usageBuckets: [
          { ...yesterday, cost: 3 },
          { ...today, totalCost: { units: "2" } },
        ],
      },
      { today: 2, last30Days: 5 },
    ],
    [
      "leaves today unknown without buckets",
      { lineItems: items(5) },
      { today: null, last30Days: 5 },
    ],
    [
      "leaves today unknown when no bucket states its spend",
      { lineItems: items(5), usageBuckets: [today] },
      { today: null, last30Days: 5 },
    ],
    ["reports an account without spend as zero", {}, { today: 0, last30Days: 0 }],
  ])("%s", (_name, payload, expected) => {
    expect(normalizeFireworksSpend(payload, now)).toEqual(expected);
  });
});

it("reads money as a number, a numeric string or units and nanos", () => {
  expect(moneyAmount({ units: "1", nanos: 500_000_000 })).toBe(1.5);
  expect(moneyAmount({ nanos: 250_000_000 })).toBe(0.25);
  expect(moneyAmount("2.5")).toBe(2.5);
  expect(moneyAmount({})).toBeNull();
  expect(moneyAmount("")).toBeNull();
});

it.each([
  ["60m", 60],
  ["5 minutes", 5],
  ["5h", 300],
  ["7days", 10_080],
  ["1mo", 43_200],
  ["1month", 43_200],
  ["monthly", 43_200],
  ["today", 1_440],
  ["lifetime", null],
  [null, null],
])("reads the window %s as %s minutes", (name, minutes) => {
  expect(windowMinutes(name)).toBe(minutes);
});

it("falls back to USD for a currency the browser could not format", () => {
  expect(currencyCode("eur")).toBe("EUR");
  expect(currencyCode("US Dollar")).toBe("USD");
  expect(currencyCode(undefined)).toBe("USD");
});

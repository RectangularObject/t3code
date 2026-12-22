import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import {
  createReadQueue,
  explabsLimits,
  type FireworksCredits,
  fireworksLimits,
  fireworksTone,
  mergePiCredits,
  parsePiCreditsOutput,
  piCreditsProviderOf,
} from "./forkPiCredits";

const explabs = {
  remaining: 2,
  total: 2,
  used: 0,
  tier: "Free",
  windows: [
    {
      id: "free-core",
      label: "Free Core",
      unit: "tokens" as const,
      used: 250_000,
      limit: 1_000_000,
      remaining: 750_000,
      resetsAt: "2026-12-23T00:00:00Z",
      durationMins: 1_440,
      models: ["Model {A}", 'Quote "B"'],
    },
  ],
};
const fireworks: FireworksCredits = {
  balance: 0,
  currency: "USD",
  email: null,
  tier: "1",
  suspendState: "CREDIT_DEPLETED",
  nexusPlan: {
    tier: "Pro",
    overageStatus: "Active",
    rollingWindow: { usedPercent: 0.5, resetsAt: "2026-12-22T14:17:46Z", durationMins: 300 },
    monthly: { usedPercent: 40, resetsAt: "2027-01-22T00:00:00Z", durationMins: 44_640 },
  },
  today: 0,
  last30Days: 1.5,
};
const report = {
  explabs: { status: "ok" as const, ...explabs },
  fireworks: { status: "ok" as const, ...fireworks },
};
const empty = {
  checkedAt: 0,
  explabs: null,
  fireworks: null,
  errors: { explabs: null, fireworks: null },
};

describe("parsePiCreditsOutput", () => {
  const frame = `FORK_PI_CREDITS_RESULT:n1:${JSON.stringify(report)}`;
  const echo = "PS D:\\repo> node scripts/fork-pi-credits.mjs n1\r\n";

  it("reads a result the terminal wrapped and coloured", () => {
    const wrapped = frame.replace(/.{80}/g, "$&\r\n");
    const parsed = parsePiCreditsOutput(
      `${echo}\u001b[32m${wrapped}\u001b[0m\r\nPS D:\\repo> `,
      "n1",
    );
    expect(parsed && Option.getOrNull(parsed)).toEqual(report);
  });

  it("waits for the whole result and for its own run", () => {
    expect(parsePiCreditsOutput(echo, "n1")).toBeNull();
    expect(parsePiCreditsOutput(frame.slice(0, -1), "n1")).toBeNull();
    expect(parsePiCreditsOutput(frame, "n2")).toBeNull();
  });

  it("keeps one provider's credits when the other's cannot be read", () => {
    const read = (result: unknown) => {
      const parsed = parsePiCreditsOutput(
        `FORK_PI_CREDITS_RESULT:n1:${JSON.stringify(result)}`,
        "n1",
      );
      return parsed && Option.getOrNull(parsed);
    };
    const error = expect.objectContaining({ status: "error" });
    expect(read({ ...report, fireworks: { status: "ok", balance: "2" } })).toEqual({
      explabs: report.explabs,
      fireworks: error,
    });
    // A zero limit would draw as an infinite percentage.
    const windows = explabs.windows.map((window) => ({ ...window, limit: 0 }));
    expect(read({ ...report, explabs: { ...report.explabs, windows } })).toEqual({
      explabs: error,
      fireworks: report.fireworks,
    });
  });

  it("reports a complete result it cannot read instead of waiting", () => {
    const parsed = parsePiCreditsOutput('FORK_PI_CREDITS_RESULT:n1:{"explabs":{}}', "n1");
    expect(parsed && Option.isNone(parsed)).toBe(true);
  });
});

it("keeps the last credits when a read fails and drops them when the key is gone", () => {
  const first = mergePiCredits(empty, report, 1);
  const next = mergePiCredits(
    first,
    { explabs: { status: "error", message: "HTTP 500" }, fireworks: { status: "missing" } },
    2,
  );
  expect(next.explabs).toMatchObject(explabs);
  expect(next.fireworks).toBeNull();
  expect(next.errors).toEqual({ explabs: "HTTP 500", fireworks: null });
});

it("follows a read in progress with one more when a caller needs fresh figures", async () => {
  const reads: Array<PromiseWithResolvers<void>> = [];
  const request = createReadQueue(() => {
    const read = Promise.withResolvers<void>();
    reads.push(read);
    return read.promise;
  });
  const background = request(false);
  expect(request(false)).toBe(background);
  const settled = request(true);
  expect(request(true)).toBe(settled);
  expect(reads).toHaveLength(1);

  reads[0]?.resolve();
  await background;
  await Promise.resolve();
  expect(reads).toHaveLength(2);
  reads[1]?.resolve();
  await settled;

  void request(false);
  expect(reads).toHaveLength(3);
});

it("draws credits and a daily allowance as native windows, credits first", () => {
  expect(explabsLimits({ ...explabs, remaining: 0.5 }).map(({ window }) => window)).toEqual([
    { id: "credits", label: "Credits", kind: "other", usedPercent: 75 },
    {
      id: "free-core",
      label: "Free Core",
      kind: "session",
      usedPercent: 25,
      resetsAt: "2026-12-23T00:00:00Z",
      windowDurationMins: 1_440,
    },
  ]);
});

it("leaves credits without a total out of the percentage windows", () => {
  expect(explabsLimits({ ...explabs, total: 0 }).map(({ window }) => window.id)).toEqual([
    "free-core",
  ]);
});

it("draws an active Nexus plan as session and monthly windows", () => {
  expect(fireworksLimits(fireworks).map(({ window }) => window)).toEqual([
    {
      id: "session",
      label: "Session",
      kind: "session",
      usedPercent: 0.5,
      resetsAt: "2026-12-22T14:17:46Z",
      windowDurationMins: 300,
    },
    {
      id: "monthly",
      label: "Monthly",
      kind: "monthly",
      usedPercent: 40,
      resetsAt: "2027-01-22T00:00:00Z",
      windowDurationMins: 44_640,
    },
  ]);
  expect(fireworksLimits({ ...fireworks, nexusPlan: null })).toEqual([]);
});

it("flags a suspended prepaid account but only warns about a zero balance", () => {
  expect(fireworksTone(fireworks)).toBe("error");
  expect(fireworksTone({ ...fireworks, suspendState: "UNSUSPENDED" })).toBe("warning");
});

it("tracks only Pi's own prepaid providers", () => {
  expect(piCreditsProviderOf("pi", "explabs/claude-opus-5")).toBe("explabs");
  expect(piCreditsProviderOf("pi", "fireworks/accounts/fireworks/models/glm-5p3")).toBe(
    "fireworks",
  );
  expect(piCreditsProviderOf("pi", "openai/gpt-6")).toBeNull();
  expect(piCreditsProviderOf("opencode", "fireworks/glm-5p3")).toBeNull();
});

import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  terminalOutputText,
  type TerminalBufferState,
} from "@t3tools/client-runtime/state/terminal";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-react";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { stripAnsi } from "./forkAutoSync.logic";
import { forkEnvironmentIdAtom, forkTerminalReadyAtom } from "./forkLocalTerminal";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { terminalEnvironment } from "./state/terminal";

const CreditWindow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  unit: Schema.Literals(["tokens", "usd", "credits", "requests"]),
  used: Schema.Finite,
  limit: Schema.Finite.check(Schema.isGreaterThan(0)),
  remaining: Schema.Finite,
  resetsAt: Schema.NullOr(Schema.String),
  durationMins: Schema.NullOr(Schema.Finite),
  models: Schema.Array(Schema.String),
});
export type PiCreditWindow = typeof CreditWindow.Type;

const ExplabsCredits = Schema.Struct({
  remaining: Schema.Finite,
  total: Schema.NullOr(Schema.Finite),
  used: Schema.NullOr(Schema.Finite),
  tier: Schema.NullOr(Schema.String),
  windows: Schema.Array(CreditWindow),
});
export type ExplabsCredits = typeof ExplabsCredits.Type;

const NexusWindow = Schema.Struct({
  usedPercent: Schema.Finite,
  resetsAt: Schema.NullOr(Schema.String),
  durationMins: Schema.NullOr(Schema.Finite),
});

const FireworksCredits = Schema.Struct({
  /** Null only while a Nexus plan is active and the prepaid balance could not be read. */
  balance: Schema.NullOr(Schema.Finite),
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  email: Schema.NullOr(Schema.String),
  tier: Schema.NullOr(Schema.String),
  suspendState: Schema.NullOr(Schema.String),
  /** The active Nexus subscription. It keeps serving while the prepaid balance is depleted. */
  nexusPlan: Schema.NullOr(
    Schema.Struct({
      tier: Schema.String,
      overageStatus: Schema.NullOr(Schema.String),
      rollingWindow: Schema.NullOr(NexusWindow),
      monthly: Schema.NullOr(NexusWindow),
    }),
  ),
  today: Schema.NullOr(Schema.Finite),
  last30Days: Schema.NullOr(Schema.Finite),
});
export type FireworksCredits = typeof FireworksCredits.Type;

const Missing = Schema.Struct({ status: Schema.Literal("missing") });
const Failed = Schema.Struct({ status: Schema.Literal("error"), message: Schema.String });
const ExplabsReport = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok"), ...ExplabsCredits.fields }),
  Missing,
  Failed,
]);
const FireworksReport = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ok"), ...FireworksCredits.fields }),
  Missing,
  Failed,
]);
export interface PiCreditsReport {
  readonly explabs: typeof ExplabsReport.Type;
  readonly fireworks: typeof FireworksReport.Type;
}

const CreditsCache = Schema.Struct({
  checkedAt: Schema.Finite,
  /** Null when Pi has no key for the provider, or none of its reads has succeeded yet. */
  explabs: Schema.NullOr(ExplabsCredits),
  fireworks: Schema.NullOr(FireworksCredits),
  /** Why the latest read failed; the credits above are then from an earlier one. */
  errors: Schema.Struct({
    explabs: Schema.NullOr(Schema.String),
    fireworks: Schema.NullOr(Schema.String),
  }),
});
export type PiCreditsCache = typeof CreditsCache.Type;

const CACHE_KEY = "t3code:fork-pi-credits-cache:v2";
const EMPTY_CACHE: PiCreditsCache = {
  checkedAt: 0,
  explabs: null,
  fireworks: null,
  errors: { explabs: null, fireworks: null },
};

export function usePiCredits(): PiCreditsCache {
  return useLocalStorage(CACHE_KEY, EMPTY_CACHE, CreditsCache)[0];
}

export type PiCreditsProvider = "explabs" | "fireworks";
export const PI_CREDITS_PROVIDER_LABEL: Record<PiCreditsProvider, string> = {
  explabs: "Experiential Labs",
  fireworks: "Fireworks",
};

export function piCreditsProviderOf(
  driver: string | null | undefined,
  model: string | null | undefined,
): PiCreditsProvider | null {
  if (driver !== "pi" || !model) return null;
  if (model.startsWith("explabs/")) return "explabs";
  return model.startsWith("fireworks/") ? "fireworks" : null;
}

const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ explabs: Schema.Unknown, fireworks: Schema.Unknown })),
);
const decodeExplabs = Schema.decodeUnknownOption(ExplabsReport);
const decodeFireworks = Schema.decodeUnknownOption(FireworksReport);
const UNREADABLE = "scripts/fork-pi-credits.mjs gave an unexpected result";
const unreadable = (): typeof Failed.Type => ({ status: "error", message: UNREADABLE });

/** Each provider decodes on its own, so one unexpected field cannot drop the other's credits. */
const decodeReport = (json: string): Option.Option<PiCreditsReport> =>
  Option.map(decodeEnvelope(json), ({ explabs, fireworks }) => ({
    explabs: Option.getOrElse(decodeExplabs(explabs), unreadable),
    fireworks: Option.getOrElse(decodeFireworks(fireworks), unreadable),
  }));

/**
 * The script's framed result, or null while it is still arriving. The terminal can break the line
 * anywhere, and the frame has no end marker, so the JSON object's own braces close it.
 */
export function parsePiCreditsOutput(
  output: string,
  nonce: string,
): Option.Option<PiCreditsReport> | null {
  const text = stripAnsi(output).replaceAll("\n", "");
  const marker = `FORK_PI_CREDITS_RESULT:${nonce}:`;
  const start = text.indexOf(marker);
  if (start === -1) return null;
  const body = text.slice(start + marker.length);
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quoted) {
      if (char === "\\") index += 1;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return decodeReport(body.slice(0, index + 1));
    }
  }
  return null;
}

/** A failed read keeps the last credits; a removed key drops them. */
export function mergePiCredits(
  previous: PiCreditsCache,
  { explabs, fireworks }: PiCreditsReport,
  checkedAt: number,
): PiCreditsCache {
  return {
    checkedAt,
    explabs:
      explabs.status === "ok" ? explabs : explabs.status === "error" ? previous.explabs : null,
    fireworks:
      fireworks.status === "ok"
        ? fireworks
        : fireworks.status === "error"
          ? previous.fireworks
          : null,
    errors: {
      explabs: explabs.status === "error" ? explabs.message : null,
      fireworks: fireworks.status === "error" ? fireworks.message : null,
    },
  };
}

const DAY_MINUTES = 1_440;

function limitWindow(input: {
  readonly id: string;
  readonly label: string;
  readonly usedPercent: number;
  readonly resetsAt: string | null;
  readonly durationMins: number | null;
}): ServerProviderUsageWindow {
  const minutes = input.durationMins;
  return {
    id: input.id,
    label: input.label,
    kind:
      minutes === null
        ? "other"
        : minutes <= DAY_MINUTES
          ? "session"
          : minutes <= 7 * DAY_MINUTES
            ? "weekly"
            : "monthly",
    usedPercent: Math.max(0, Math.min(100, input.usedPercent)),
    ...(input.resetsAt === null ? {} : { resetsAt: input.resetsAt }),
    ...(minutes === null ? {} : { windowDurationMins: minutes }),
  };
}

export interface PiLimit {
  /** The limit in the shape the native limit bars draw. */
  readonly window: ServerProviderUsageWindow;
  /** The figures behind the percentage, when the provider reports them. */
  readonly amounts: Pick<PiCreditWindow, "unit" | "used" | "limit" | "remaining"> | null;
  readonly models: readonly string[];
}

/** Credits come first. They are left out when no total says what share remains. */
export function explabsLimits({ remaining, total, windows }: ExplabsCredits): readonly PiLimit[] {
  const credits: readonly PiLimit[] =
    total === null || total <= 0
      ? []
      : [
          {
            window: limitWindow({
              id: "credits",
              label: msg("Credits"),
              usedPercent: ((total - remaining) / total) * 100,
              resetsAt: null,
              durationMins: null,
            }),
            amounts: { unit: "usd", used: total - remaining, limit: total, remaining },
            models: [],
          },
        ];
  return [
    ...credits,
    ...windows.map((window) => ({
      window: limitWindow({ ...window, usedPercent: (window.used / window.limit) * 100 }),
      amounts: window,
      models: window.models,
    })),
  ];
}

/** Empty without an active Nexus plan, when only the prepaid balance is left to show. */
export function fireworksLimits({ nexusPlan }: FireworksCredits): readonly PiLimit[] {
  return [
    { id: "session", label: msg("Session"), usage: nexusPlan?.rollingWindow },
    { id: "monthly", label: msg("Monthly"), usage: nexusPlan?.monthly },
  ].flatMap(({ id, label, usage }) =>
    usage ? [{ window: limitWindow({ id, label, ...usage }), amounts: null, models: [] }] : [],
  );
}

export function isFireworksSuspended({ suspendState }: FireworksCredits): boolean {
  return suspendState !== null && !/^(UNSUSPENDED|SUSPEND_STATE_UNSPECIFIED)$/.test(suspendState);
}

/** An account billed after use can sit at zero, so only a suspension counts as an error. */
export function fireworksTone(credits: FireworksCredits): "error" | "warning" | null {
  if (isFireworksSuspended(credits)) return "error";
  return credits.balance !== null && credits.balance <= 0 ? "warning" : null;
}

/** Spend below a cent keeps enough digits to differ from zero. */
export function formatCredits(amount: number, locale?: string, currency = "USD"): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    maximumFractionDigits: amount !== 0 && Math.abs(amount) < 0.01 ? 4 : 2,
  }).format(amount);
}

const CREDITS_TTL_MS = 5 * 60_000;
const RUN_TIMEOUT_MS = 45_000;
const CLOSE_TIMEOUT_MS = 5_000;

/** Runs the credits script in a hidden terminal. Resolves null when it produces no result. */
async function runCreditsScript(environmentId: EnvironmentId, repoDir: string) {
  // PSReadLine keeps a line that contains "token" out of the saved PowerShell history.
  const nonce = `token-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  // Terminal calls queue per thread, so a run of its own cannot be held up by a hung one, and
  // another window's run cannot close it.
  const terminal = {
    threadId: ThreadId.make(`__fork_pi_credits__:${nonce}`),
    terminalId: `fork-pi-credits-${nonce}`,
  };
  const options = { reportFailure: false };
  const { promise: result, resolve } = Promise.withResolvers<PiCreditsReport | null>();
  const timers = [setTimeout(() => resolve(null), RUN_TIMEOUT_MS)];
  let unsubscribe = () => {};
  try {
    const opened = await Promise.race([
      runAtomCommand(
        appAtomRegistry,
        terminalEnvironment.open,
        // The widest grid the server takes, so the result line rarely wraps.
        { environmentId, input: { ...terminal, cwd: repoDir, cols: 1_000, rows: 30 } },
        options,
      ),
      result.then(() => null),
    ]);
    if (opened === null || opened._tag === "Failure") return null;

    let sent = false;
    const send = () => {
      if (sent) return;
      sent = true;
      void runAtomCommand(
        appAtomRegistry,
        terminalEnvironment.write,
        {
          environmentId,
          input: { ...terminal, data: `node scripts/fork-pi-credits.mjs ${nonce}\r` },
        },
        options,
      );
    };
    const inspect = (update: AsyncResult.AsyncResult<TerminalBufferState, unknown>) => {
      const buffer = AsyncResult.getOrElse(update, () => null);
      // Version 0 is the client's placeholder, which reads as closed.
      if (!buffer || buffer.version === 0) return;
      if (buffer.status === "running") send();
      const parsed = parsePiCreditsOutput(terminalOutputText(buffer.output), nonce);
      if (parsed !== null) resolve(Option.getOrNull(parsed));
      else if (["closed", "exited", "error"].includes(buffer.status)) resolve(null);
    };
    const observed = terminalEnvironment.observe({ environmentId, input: terminal });
    unsubscribe = appAtomRegistry.subscribe(observed, inspect);
    inspect(appAtomRegistry.get(observed));
    // The shell can be live before the first status update arrives.
    timers.push(setTimeout(send, 300));
    return await result;
  } finally {
    timers.forEach(clearTimeout);
    unsubscribe();
    const closed = runAtomCommand(
      appAtomRegistry,
      terminalEnvironment.close,
      { environmentId, input: { ...terminal, deleteHistory: true } },
      options,
    );
    await Promise.race([
      closed,
      new Promise((settle) => {
        setTimeout(settle, CLOSE_TIMEOUT_MS);
      }),
    ]);
  }
}

/**
 * Shares one read between concurrent callers. A forced call made during a read gets one more read
 * afterwards, since the current one may have started before the change the caller wants to see.
 */
export function createReadQueue(read: (force: boolean) => Promise<void>) {
  let running: Promise<void> | null = null;
  let queued: Promise<void> | null = null;
  const request = (force: boolean): Promise<void> => {
    if (running === null) {
      running = read(force).finally(() => {
        running = null;
      });
      return running;
    }
    if (!force) return running;
    queued ??= running.then(() => {
      queued = null;
      return request(true);
    });
    return queued;
  };
  return request;
}

const RUN_FAILED = "scripts/fork-pi-credits.mjs gave no result";
let lastAttemptAt = 0;

const requestRead = createReadQueue(async (force) => {
  const repoDir = import.meta.env.VITE_FORK_REPO_DIR?.trim();
  const environmentId = appAtomRegistry.get(forkEnvironmentIdAtom);
  if (!repoDir || !environmentId || !appAtomRegistry.get(forkTerminalReadyAtom(environmentId))) {
    return;
  }
  const startedAt = Date.now();
  const { checkedAt } = readLocalStorageValue(CACHE_KEY, EMPTY_CACHE, CreditsCache);
  if (!force && startedAt - Math.max(checkedAt, lastAttemptAt) < CREDITS_TTL_MS) return;
  lastAttemptAt = startedAt;
  const credits = await runCreditsScript(environmentId, repoDir).catch(() => null);
  writeLocalStorageValue(
    CACHE_KEY,
    (previous) =>
      credits
        ? mergePiCredits(previous, credits, Date.now())
        : { ...previous, errors: { explabs: RUN_FAILED, fireworks: RUN_FAILED } },
    EMPTY_CACHE,
    CreditsCache,
  );
});

/**
 * Reads both providers again and caches them. Without `force` it does nothing while the last
 * attempt is recent. Never rejects.
 */
export function refreshPiCredits({ force }: { readonly force: boolean }): Promise<void> {
  return requestRead(force);
}

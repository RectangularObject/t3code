import { useAtomValue } from "@effect/atom-react";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { USAGE_LIMITS_COMMAND } from "@t3tools/shared/usageLimits";
import { msg, useGT, useMessages } from "gt-react";
import { GaugeIcon } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";

import {
  PI_CREDITS_PROVIDER_LABEL,
  type PiCreditsProvider,
  piCreditsProviderOf,
  refreshPiCredits,
  usePiCredits,
} from "../../forkPiCredits";
import { usePiLimits } from "../../forkPiLimits";
import { forkEnvironmentIdAtom, forkTerminalReadyAtom } from "../../forkLocalTerminal";
import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import type { SessionPhase } from "../../types";
import { LimitWindows } from "../usage/UsageLimits";
import { ComposerBanner } from "./ComposerBanner";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { limitValueColor } from "./ThreadDetailsUsage";
import { useUsageLimitsPanel } from "./useUsageLimitsPanel";

const PI = ProviderDriverKind.make("pi");

/**
 * `useUsageLimitsPanel`, with Pi's prepaid providers answering `/usage-limits` from their credits.
 * It also reads the credits again when such a model is selected and when its turn ends.
 */
export function useForkPiUsageLimitsPanel({
  phase,
  ...input
}: Parameters<typeof useUsageLimitsPanel>[0] & { readonly phase: SessionPhase }) {
  const native = useUsageLimitsPanel(input);
  const messages = useMessages();
  const credits = usePiCredits();
  const environmentId = useAtomValue(forkEnvironmentIdAtom);
  const ready = useAtomValue(forkTerminalReadyAtom(environmentId));
  const provider =
    environmentId !== null && environmentId === input.providerEnvironmentId
      ? piCreditsProviderOf(input.providerDriver, input.model)
      : null;

  const running = phase === "running";
  const { threadKey, panelKey } = input;
  const prepaidModel = provider === null ? null : input.model;
  const lastSeen = useRef({ threadKey, running });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads balances from the provider APIs when a prepaid model is selected or its turn ends on the server
  useEffect(() => {
    const previous = lastSeen.current;
    lastSeen.current = { threadKey, running };
    if (prepaidModel === null || !ready) return;
    const settled = previous.threadKey === threadKey && previous.running && !running;
    void refreshPiCredits({ force: settled });
  }, [prepaidModel, ready, threadKey, running]);

  const [panel, setPanel] = useState<{
    readonly key: string;
    readonly threadKey: string;
    readonly now: number;
  } | null>(null);
  // Like the native panel, a new turn or approval closes it.
  if (panel !== null && panelKey !== null && panel.key !== panelKey) setPanel(null);
  const open = useStableCallback(() => {
    if (provider === null || panelKey === null) return native.open();
    setPanel({ key: panelKey, threadKey, now: Date.now() });
    void refreshPiCredits({ force: false });
    return true;
  });
  const clearFor = useStableCallback((originThreadKey: string) => {
    native.clearFor(originThreadKey);
    setPanel((current) => (current?.threadKey === originThreadKey ? null : current));
  });
  const piLimits = usePiLimits(provider ?? "explabs");
  if (provider === null) return { ...native, open, clearFor, showsExplabsCredits: false };

  const banner: ComposerBannerStackItem | null =
    panel !== null && panel.key === panelKey
      ? {
          id: `usage-limits:${panel.key}:${panel.now}`,
          variant: "info",
          icon: <GaugeIcon />,
          title: messages(msg("Usage limits")),
          description: ["Pi", PI_CREDITS_PROVIDER_LABEL[provider], piLimits.credits?.plan]
            .filter(Boolean)
            .join(" · "),
          dismissLabel: messages(msg("Dismiss usage limits")),
          onDismiss: () => setPanel(null),
          children: (
            <CreditsBannerBody provider={provider} now={Math.max(panel.now, credits.checkedAt)} />
          ),
        }
      : null;
  return {
    banner,
    offered: true,
    open,
    clearFor,
    showsExplabsCredits: provider === "explabs" && credits.explabs !== null,
  };
}

function CreditsBannerBody(props: { readonly provider: PiCreditsProvider; readonly now: number }) {
  const gt = useGT();
  const { credits, error } = usePiLimits(props.provider);
  const balance = credits?.balance;
  return (
    <ComposerBanner.Scroll>
      <ComposerBanner.Body className="flex flex-col gap-2 pt-1 pb-1.5 pe-2">
        {balance ? (
          <dl className="grid grid-cols-[minmax(0,9rem)_auto] justify-start gap-x-3 gap-y-1 text-xs tabular-nums">
            <dt className="text-muted-foreground">{balance.label}</dt>
            <dd>
              <span className={cn("font-medium", limitValueColor(balance.tone))}>
                {gt`${{ amount: balance.amount }} left`}
              </span>
              {balance.suspension ? (
                <span className="text-muted-foreground"> · {balance.suspension}</span>
              ) : null}
            </dd>
            {balance.spend.map((row) => (
              <Fragment key={row.label}>
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="font-medium text-foreground">{row.value}</dd>
              </Fragment>
            ))}
          </dl>
        ) : null}
        {credits && credits.limits.length > 0 ? (
          <LimitWindows
            compact
            driver={PI}
            windows={credits.limits.map(({ window }) => window)}
            now={props.now}
          />
        ) : null}
        {credits?.summary && !balance ? (
          <span className="text-xs text-muted-foreground tabular-nums">{credits.summary}</span>
        ) : null}
        {error || !credits ? (
          <span className="text-xs text-muted-foreground">
            {error
              ? gt`Could not read credits: ${{ error }}`
              : gt`No credits read yet. Pi needs an API key for this provider.`}
          </span>
        ) : null}
      </ComposerBanner.Body>
    </ComposerBanner.Scroll>
  );
}

/** Pi's own command list never names `/usage-limits`, so the slash menu adds it while it works. */
export function withForkUsageLimitsCommand(
  commands: ServerProvider["slashCommands"],
  offered: boolean,
): ServerProvider["slashCommands"] {
  return !offered || commands.some(({ name }) => name === USAGE_LIMITS_COMMAND.name)
    ? commands
    : [...commands, USAGE_LIMITS_COMMAND];
}

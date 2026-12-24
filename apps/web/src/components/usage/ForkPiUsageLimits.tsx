import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { UsageProviderKind } from "@t3tools/contracts/usage";
import {
  collectLimitPools,
  type LimitAccount,
  paceRemainingPercent,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import { type RefObject, useLayoutEffect, useRef, useState } from "react";

import {
  PI_CREDITS_PROVIDER_LABEL,
  type PiCreditsProvider,
  refreshPiCredits,
  usePiCredits,
} from "../../forkPiCredits";
import { type PiLimitsView, usePiLimits } from "../../forkPiLimits";
import { forkEnvironmentIdAtom } from "../../forkLocalTerminal";
import { useClientSettings, usePrimarySettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { RedactedSensitiveText } from "../settings/RedactedSensitiveText";
import { Popover, PopoverCreateHandle, PopoverPopup } from "../ui/popover";
import { barColor } from "./UsageLimits";
import {
  PoolWindowCard,
  Row,
  type SegmentPayload,
  SegmentPopoverContext,
} from "./UsageLimitsPooled";

const PI = ProviderDriverKind.make("pi");
const PROVIDERS: readonly PiCreditsProvider[] = ["explabs", "fireworks"];
const accountKey = (provider: PiCreditsProvider) => `fork-pi:${provider}`;

interface LimitsFilter {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
}

const showsPiCredits = (
  environmentId: EnvironmentId | null,
  { selectedEnvironmentIds, hiddenProviders }: LimitsFilter,
): environmentId is EnvironmentId =>
  environmentId !== null &&
  !hiddenProviders.has("pi") &&
  (selectedEnvironmentIds === null || selectedEnvironmentIds.has(environmentId));

/** Reads the credits the Limits tab lists. They arrive through the cache, so nothing waits here. */
export function refreshForkPiUsageLimits(filter: LimitsFilter, force: boolean) {
  if (showsPiCredits(appAtomRegistry.get(forkEnvironmentIdAtom), filter)) {
    void refreshPiCredits({ force });
  }
}

/** This computer's environment when the Limits tab should list its Pi credits, or null. */
export function useForkPiUsageLimits(filter: LimitsFilter): EnvironmentId | null {
  const environmentId = useAtomValue(forkEnvironmentIdAtom);
  const { explabs, fireworks, errors } = usePiCredits();
  const hasContent = [explabs, fireworks, errors.explabs, errors.fireworks].some(Boolean);
  return hasContent && showsPiCredits(environmentId, filter) ? environmentId : null;
}

/** Pi's sub-providers on the Limits tab, drawn with the native cards. */
export function ForkPiUsageLimits({
  environmentId,
  now,
}: {
  readonly environmentId: EnvironmentId;
  readonly now: number;
}) {
  const [popover] = useState(() => PopoverCreateHandle<SegmentPayload>());
  const popoverActions = useRef<PopoverPrimitive.Root.Actions | null>(null);
  return (
    <>
      <SegmentPopoverContext value={popover}>
        {PROVIDERS.map((provider) => (
          <LimitsSection
            key={provider}
            provider={provider}
            environmentId={environmentId}
            now={now}
          />
        ))}
      </SegmentPopoverContext>
      <Popover handle={popover} actionsRef={popoverActions}>
        {({ payload }) => {
          const provider = PROVIDERS.find((entry) => accountKey(entry) === payload?.account.key);
          return payload && provider ? (
            <LimitPopover
              provider={provider}
              windowId={payload.window.id}
              handle={popover}
              actions={popoverActions}
              now={now}
            />
          ) : null;
        }}
      </Popover>
    </>
  );
}

function LimitsSection({
  provider,
  environmentId,
  now,
}: {
  readonly provider: PiCreditsProvider;
  readonly environmentId: EnvironmentId;
  readonly now: number;
}) {
  const gt = useGT();
  const { credits, error, email, signedInLabel } = usePiLimits(provider);
  if (!credits && !error) return null;
  const label = PI_CREDITS_PROVIDER_LABEL[provider];
  const account: Omit<LimitAccount, "limits"> = {
    key: accountKey(provider),
    driver: PI,
    displayName: label,
    email: email ?? undefined,
    plan: credits?.plan ?? undefined,
    accentColor: undefined,
    environments: [{ environmentId, label: signedInLabel }],
    sourceLabel: null,
    redeem: null,
  };
  // One pool per window keeps this order; a shared pool would sort the windows by length.
  const pools = (credits?.limits ?? []).flatMap(({ window }) =>
    collectLimitPools(
      [{ ...account, limits: { checkedAt: new Date(now).toISOString(), windows: [window] } }],
      now,
    ).flatMap((pool) => pool.windows),
  );
  return (
    <section className="flex flex-col gap-3">
      <h2 className="flex items-center gap-2 text-sm font-medium text-foreground">
        <ProviderInstanceIcon
          driverKind={PI}
          displayName={label}
          indicatorBackground="var(--background)"
          className="size-5"
          iconClassName="size-4 text-foreground/80"
        />
        {label}
      </h2>
      {credits?.balance ? <BalanceCard balance={credits.balance} email={email} /> : null}
      {pools.map((pool) => (
        <PoolWindowCard key={pool.id} pool={pool} color={barColor(PI)} now={now} />
      ))}
      {error ? (
        <p className="text-xs text-muted-foreground">{gt`Could not read credits: ${{ error }}`}</p>
      ) : null}
    </section>
  );
}

/** Matches the native SegmentPopover, with the figures only these providers report. */
function LimitPopover({
  provider,
  windowId,
  handle,
  actions,
  now,
}: {
  readonly provider: PiCreditsProvider;
  readonly windowId: string;
  readonly handle: ReturnType<typeof PopoverCreateHandle<SegmentPayload>>;
  readonly actions: RefObject<PopoverPrimitive.Root.Actions | null>;
  readonly now: number;
}) {
  const gt = useGT();
  const m = useMessages();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { credits, email, signedInLabel } = usePiLimits(provider);
  const limit = credits?.limits.find(({ window }) => window.id === windowId);
  const available = limit !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the popover handle and unmounts the Base UI popup before paint when its trigger is gone
  useLayoutEffect(() => {
    if (available) return;
    handle.close();
    actions.current?.unmount();
  }, [available, handle, actions]);
  if (!credits || !limit) return null;
  const { window, amount, models } = limit;
  const label = PI_CREDITS_PROVIDER_LABEL[provider];
  const percent = `${usageLimitDisplayPercent(remainingPercent(window), showUsed)}%`;
  const timeLeft = paceRemainingPercent(window, now);
  const resetsIn = formatResetsIn(window, now, m, "in");
  return (
    <PopoverPopup side="top" sideOffset={6}>
      <div className="flex w-72 max-w-[calc(100vw-3rem)] flex-col gap-2.5 text-xs">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-sm font-medium text-foreground">
            <ProviderInstanceIcon
              driverKind={PI}
              displayName={label}
              indicatorBackground="var(--popover)"
              className="size-5"
              iconClassName="size-4 text-foreground/80"
            />
            <span className="truncate">{label}</span>
          </span>
          <AccountEmail email={email} />
        </div>
        <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
          {credits.plan ? (
            <Row label={gt({ context: "subscription plan" })`Plan`}>{credits.plan}</Row>
          ) : null}
          <Row label={gt`Signed in`}>{signedInLabel}</Row>
          {models.length > 0 ? <Row label={gt`Models`}>{models.join(", ")}</Row> : null}
          {credits.rows.map((row) => (
            <Row key={row.label} label={row.label}>
              {row.value}
            </Row>
          ))}
        </dl>
        <dl className="flex flex-col gap-1 border-t border-border/60 pt-2.5">
          <Row
            label={
              showUsed
                ? gt({ context: "consumed usage" })`Used`
                : gt({ context: "remaining usage" })`Left`
            }
          >
            {amount === null ? percent : `${percent} (${amount})`}
          </Row>
          {window.resetsAt ? (
            <Row label={gt({ context: "when the usage window resets" })`Resets`}>
              {formatUpcomingTimestamp(window.resetsAt, timestampFormat, now, undefined, m)}
              {resetsIn ? ` · ${resetsIn}` : ""}
            </Row>
          ) : null}
          {timeLeft !== null ? (
            <Row label={gt`Even pace`}>
              {showUsed
                ? gt`${{ elapsed: usageLimitDisplayPercent(timeLeft, true) }}% used by now`
                : gt`${{ timeLeft }}% left by now`}
            </Row>
          ) : null}
        </dl>
      </div>
    </PopoverPopup>
  );
}

function AccountEmail({ email }: { readonly email: string | null }) {
  const gt = useGT();
  return (
    <RedactedSensitiveText
      value={email}
      ariaLabel={gt`Toggle account email visibility`}
      revealTooltip={gt`Click to reveal email`}
      hideTooltip={gt`Click to hide email`}
      className="w-fit"
    />
  );
}

/** Prepaid money with no known total, so it has no percentage and no bar. */
function BalanceCard({
  balance,
  email,
}: {
  readonly balance: NonNullable<NonNullable<PiLimitsView["credits"]>["balance"]>;
  readonly email: string | null;
}) {
  return (
    <div className="grid items-center gap-x-6 gap-y-3 rounded-lg border border-border/60 p-4 md:grid-cols-[11rem_minmax(0,1fr)]">
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium text-foreground">{balance.label}</span>
        <span className="flex items-baseline gap-2">
          <span
            className={cn(
              "text-3xl font-semibold tabular-nums",
              balance.tone === "error"
                ? "text-error-foreground"
                : balance.tone === "warning"
                  ? "text-warning-foreground"
                  : "text-foreground",
            )}
          >
            {balance.amount}
          </span>
          <span className="text-sm text-muted-foreground">
            <T context="remaining usage percentage">left</T>
          </span>
        </span>
        {balance.suspension ? (
          <span className="text-xs text-error-foreground">{balance.suspension}</span>
        ) : null}
        <AccountEmail email={email} />
      </div>
      <dl className="flex flex-col gap-1 text-xs empty:hidden">
        {balance.spend.map((row) => (
          <Row key={row.label} label={row.label}>
            {row.value}
          </Row>
        ))}
      </dl>
    </div>
  );
}

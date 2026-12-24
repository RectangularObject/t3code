import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { useRef } from "react";
import * as Schema from "effect/Schema";

import {
  PI_CREDITS_PROVIDER_LABEL,
  type PiCreditsProvider,
  piCreditsProviderOf,
} from "../../forkPiCredits";
import { usePiLimits } from "../../forkPiLimits";
import { forkEnvironmentIdAtom } from "../../forkLocalTerminal";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useClientSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { THREAD_DETAILS_PANEL_CHEVRON_CLASS } from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { limitReading, LimitRow, limitValueColor, UsageRow } from "./ThreadDetailsUsage";

const PI = ProviderDriverKind.make("pi");

/** The Pi sub-provider's limits, shown like another agent's usage limits. */
export function ForkPiThreadDetailsUsage(props: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
}) {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(props.environmentId));
  const driver = providers?.find(
    ({ instanceId }) => instanceId === props.providerInstanceId,
  )?.driver;
  // The script reads this computer's Pi keys, which say nothing about a remote thread's.
  const isLocal = useAtomValue(forkEnvironmentIdAtom) === props.environmentId;
  const provider = isLocal ? piCreditsProviderOf(driver, props.model) : null;
  return provider ? <LimitsRow key={provider} provider={provider} /> : null;
}

function LimitsRow({ provider }: { readonly provider: PiCreditsProvider }) {
  const gt = useGT();
  const anchor = useRef<HTMLDivElement>(null);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const [open, setOpen] = useLocalStorage(
    `t3code:thread-details:fork-pi-credits-open:v2:${provider}`,
    false,
    Schema.Boolean,
  );
  const { credits } = usePiLimits(provider);
  if (!credits) return null;

  const { plan, rows, balance } = credits;
  const label = PI_CREDITS_PROVIDER_LABEL[provider];
  const side = showUsed
    ? gt({ context: "consumed usage" })`Used`
    : gt({ context: "remaining usage" })`Left`;
  const note = (name: string, value: string) => gt`${{ name }}: ${{ value }}`;
  const accountNotes = [
    ...(plan ? [note(gt({ context: "subscription plan" })`Plan`, plan)] : []),
    ...rows.map((row) => note(row.label, row.value)),
  ];
  const limits = credits.limits.map(({ window, amount, models }) => ({
    reading: limitReading(window, now, showUsed),
    notes: [
      ...(amount ? [note(side, amount)] : []),
      ...accountNotes,
      ...(models.length > 0 ? [note(gt`Models`, models.join(", "))] : []),
    ],
  }));
  const first = limits[0]?.reading;
  const summary = balance
    ? { label: balance.label, value: balance.amount, tone: balance.tone }
    : first && {
        label: first.window.label,
        value: `${first.displayed}%`,
        tone: first.tone,
      };
  const overflow = limits.length - (balance ? 0 : 1);
  return (
    <ThreadDetailsSection
      headingId="thread-details-fork-pi-credits-heading"
      title={gt`Usage limits`}
      showHeading={false}
    >
      <div
        ref={anchor}
        className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 gap-y-1 text-xs"
      >
        <Collapsible open={open} onOpenChange={setOpen} className="col-span-3 min-w-0">
          <CollapsibleTrigger render={<ThreadDetailsControl />} className="group/limits">
            <ProviderInstanceIcon driverKind={PI} displayName={label} iconClassName="size-4" />
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="truncate">{label}</span>
              {summary ? (
                <span className="truncate text-xs font-normal text-muted-foreground group-aria-expanded/limits:hidden">
                  {summary.label}
                </span>
              ) : null}
            </span>
            <span className="ms-auto flex shrink-0 items-center gap-2">
              <span className="flex items-center gap-1.5 text-xs tabular-nums group-aria-expanded/limits:hidden">
                {summary ? (
                  <span className={limitValueColor(summary.tone)}>{summary.value}</span>
                ) : null}
                {overflow > 0 ? <span className="text-muted-foreground">+{overflow}</span> : null}
              </span>
              {balance ? null : (
                <span className="sr-only group-aria-expanded/limits:hidden">{side}</span>
              )}
              <ChevronDownIcon
                aria-hidden
                className={cn(
                  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
                  "-rotate-90 transition-transform group-aria-expanded/limits:rotate-0 motion-reduce:transition-none rtl:group-aria-[expanded=false]/limits:rotate-90",
                )}
              />
            </span>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            {balance ? (
              <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 pt-0.5">
                {[
                  { label: balance.label, value: balance.amount, tone: balance.tone },
                  ...balance.spend.map((row) => ({ ...row, tone: null })),
                ].map((row) => {
                  const details = [balance.suspension, plan].filter((detail) => detail !== null);
                  return (
                    <UsageRow
                      key={row.label}
                      label={row.label}
                      fill={null}
                      tone={row.tone}
                      value={row.value}
                      description={details}
                      tooltip={
                        <>
                          <span className="text-foreground">{note(row.label, row.value)}</span>
                          {details.map((detail) => (
                            <span key={detail} className="text-muted-foreground">
                              {detail}
                            </span>
                          ))}
                        </>
                      }
                      opensUsage
                    />
                  );
                })}
              </div>
            ) : null}
            <div className="mx-px flex flex-wrap gap-x-3 gap-y-1 px-2.5 pt-0.5">
              {limits.map(({ reading, notes }) => (
                <LimitRow
                  key={reading.window.id}
                  anchor={anchor}
                  reading={reading}
                  now={now}
                  accountLabel={undefined}
                  showUsed={showUsed}
                  notes={notes}
                />
              ))}
            </div>
          </CollapsiblePanel>
        </Collapsible>
      </div>
    </ThreadDetailsSection>
  );
}

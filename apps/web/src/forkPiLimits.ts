import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";

import {
  explabsLimits,
  type FireworksCredits,
  fireworksLimits,
  fireworksTone,
  formatCredits,
  isFireworksSuspended,
  type PiCreditsProvider,
  type PiLimit,
  usePiCredits,
} from "./forkPiCredits";
import { forkEnvironmentIdAtom } from "./forkLocalTerminal";
import { useClientSettings } from "./hooks/useSettings";
import { useFormattingLocale } from "./i18n/I18nProvider";
import { useEnvironmentLabel } from "./state/environments";

export interface PiLimitRow {
  readonly label: string;
  readonly value: string;
}

/** One provider's limits and account details, worded for the Limits tab, thread details and banner. */
export function usePiLimits(provider: PiCreditsProvider) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const signedInLabel = useEnvironmentLabel(useAtomValue(forkEnvironmentIdAtom)) ?? gt`Local Pi`;
  const { explabs, fireworks, errors } = usePiCredits();
  const suspension = useFireworksSuspension(fireworks);
  const shared = { signedInLabel, error: errors[provider], email: null };

  /** The figures behind a percentage, on the side the reader chose to see. */
  const amount = ({ amounts }: PiLimit) => {
    if (amounts === null) return null;
    const { unit, limit, used, remaining } = amounts;
    const format = (value: number) =>
      unit === "usd" ? formatCredits(value, locale) : value.toLocaleString(locale);
    const shown = format(showUsed ? used : remaining);
    return unit === "tokens"
      ? gt`${{ shown }} / ${{ limit: format(limit) }} tokens`
      : `${shown} / ${format(limit)}`;
  };

  const present = (limit: PiLimit) => ({
    ...limit,
    window: { ...limit.window, label: m(limit.window.label) },
    amount: amount(limit),
  });

  if (provider === "explabs") {
    if (explabs === null) return { ...shared, credits: null };
    const limits = explabsLimits(explabs);
    const spent = explabs.total !== null && explabs.used !== null;
    const credits = {
      plan: explabs.tier,
      limits: limits.map(present),
      rows: [] as readonly PiLimitRow[],
      summary: [
        gt`${{ amount: formatCredits(explabs.remaining, locale) }} left`,
        ...(spent
          ? [
              gt`${{ used: formatCredits(explabs.used, locale) }} / ${{ total: formatCredits(explabs.total, locale) }} used`,
            ]
          : []),
      ].join(" · "),
      /** The money figure that stands in when no percentage can be worked out. */
      balance: limits.some(({ window }) => window.id === "credits")
        ? null
        : {
            label: gt`Credits`,
            amount: formatCredits(explabs.remaining, locale),
            tone: explabs.remaining <= 0 ? ("error" as const) : null,
            suspension: null,
            spend: [] as readonly PiLimitRow[],
          },
    };
    return { ...shared, credits };
  }

  if (fireworks === null) return { ...shared, credits: null };
  const money = (value: number | null) =>
    value === null ? gt`Unavailable` : formatCredits(value, locale, fireworks.currency);
  const limits = fireworksLimits(fireworks);
  const { today, last30Days, nexusPlan } = fireworks;
  const credits = {
    plan: nexusPlan
      ? `Nexus ${nexusPlan.tier}`.trim()
      : fireworks.tier && gt`Tier ${{ tier: fireworks.tier }}`,
    limits: limits.map(present),
    rows: [
      ...(nexusPlan?.overageStatus ? [{ label: gt`Overage`, value: nexusPlan.overageStatus }] : []),
      ...(fireworks.balance === null
        ? []
        : [
            {
              label: gt`Balance`,
              value: [
                money(fireworks.balance),
                today ? gt`${{ amount: money(today) }} today` : null,
                last30Days ? gt`${{ amount: money(last30Days) }} in 30 days` : null,
              ]
                .filter(Boolean)
                .join(" · "),
            },
          ]),
    ] as readonly PiLimitRow[],
    summary: null,
    balance:
      limits.length > 0
        ? null
        : {
            label: gt`Balance`,
            amount: money(fireworks.balance),
            tone: fireworksTone(fireworks),
            suspension,
            spend: [
              { label: gt`Today`, value: money(today) },
              { label: gt`30 days`, value: money(last30Days) },
            ] as readonly PiLimitRow[],
          },
  };
  return { ...shared, email: fireworks.email, credits };
}

export type PiLimitsView = ReturnType<typeof usePiLimits>;

/** Why Fireworks stopped serving a prepaid account. */
function useFireworksSuspension(credits: FireworksCredits | null) {
  const gt = useGT();
  if (credits === null || !isFireworksSuspended(credits)) return null;
  if (credits.suspendState === "CREDIT_DEPLETED") return gt`Credit depleted`;
  const state = credits.suspendState?.toLowerCase().replaceAll("_", " ") ?? "";
  return gt`Suspended: ${{ state }}`;
}

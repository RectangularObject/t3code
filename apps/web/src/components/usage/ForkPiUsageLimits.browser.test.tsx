import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ForkPiUsageLimits } from "./ForkPiUsageLimits";

const now = Date.parse("2026-12-22T12:00:00.000Z");
const nexusPlan = {
  tier: "Pro",
  overageStatus: "Active",
  rollingWindow: { usedPercent: 25, resetsAt: "2026-12-22T14:00:00Z", durationMins: 300 },
  monthly: { usedPercent: 40, resetsAt: "2027-01-22T00:00:00Z", durationMins: 44_640 },
};

function seedCredits(plan: typeof nexusPlan | null) {
  localStorage.setItem(
    "t3code:fork-pi-credits-cache:v2",
    JSON.stringify({
      checkedAt: now,
      explabs: {
        remaining: 1.5,
        total: 2,
        used: 0.5,
        tier: "Free",
        windows: [
          {
            id: "free-core",
            label: "Free Core",
            unit: "tokens",
            used: 100_000,
            limit: 1_000_000,
            remaining: 900_000,
            resetsAt: "2026-12-23T00:00:00Z",
            durationMins: 1_440,
            models: ["Clef", "GPT-6 Luna"],
          },
        ],
      },
      fireworks: {
        balance: 0,
        currency: "USD",
        email: "person@example.com",
        tier: "1",
        suspendState: "CREDIT_DEPLETED",
        nexusPlan: plan,
        today: 0,
        last30Days: 0,
      },
      errors: { explabs: null, fireworks: null },
    }),
  );
}

const renderLimits = () =>
  render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <ForkPiUsageLimits environmentId={EnvironmentId.make("local")} now={now} />
    </RegistryContext.Provider>,
  );

it("opens each bar's own account details and exact figures", async () => {
  seedCredits(nexusPlan);
  await using screen = await renderLimits();
  await expect.element(screen.getByText("Credit depleted")).not.toBeInTheDocument();

  const details = async (bar: RegExp, reading: string) => {
    await screen.getByRole("button", { name: bar }).first().click();
    // The outgoing bar's panel stays mounted while the shared popover moves.
    const text = () =>
      page.getByRole("dialog").query()?.querySelector("[data-current]")?.textContent;
    await expect.poll(text).toContain(reading);
    return text();
  };
  expect(await details(/Experiential Labs: 75% left/, "75% ($1.50 / $2.00)")).toContain("PlanFree");
  expect(
    await details(/Experiential Labs: 90% left/, "90% (900,000 / 1,000,000 tokens)"),
  ).toContain("ModelsClef, GPT-6 Luna");
  const session = await details(/Fireworks: 75% left/, "Left75%");
  for (const row of ["PlanNexus Pro", "OverageActive", "Balance$0.00", "Even pace40% left"]) {
    expect(session).toContain(row);
  }
  expect(session).not.toContain("person@example.com");
});

it("falls back to the prepaid balance without a Nexus plan", async () => {
  seedCredits(null);
  await using screen = await renderLimits();
  await expect.element(screen.getByText("Credit depleted")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Fireworks:/ })).not.toBeInTheDocument();
});

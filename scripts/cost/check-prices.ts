// The app's daily price check, on demand: exits non-zero when the prices or
// model ids in the code disagree with what the providers publish. Public pages
// only — no database, no LLM, no key. See src/server/platform/runs/priceCheck.ts.
//
//   pnpm prices:check

import { checkPrices } from "@/server/platform/runs/priceCheck";

async function main() {
  const { failures, notes } = await checkPrices();
  for (const msg of notes) console.log(`· ${msg}`);
  if (failures.length === 0) {
    console.log("✓ prices and model ids match what the providers publish");
    return;
  }
  for (const msg of failures) console.error(`✗ ${msg}`);
  console.error(
    "\nAdd an era to src/server/platform/runs/pricing.ts from when the change took effect; don't edit the current one.",
  );
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 2;
});

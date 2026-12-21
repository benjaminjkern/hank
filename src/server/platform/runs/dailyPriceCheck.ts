import cron from "node-cron";

import { notifyAdmin } from "@/server/platform/notifications/pushAdmin";
import { checkPrices } from "@/server/platform/runs/priceCheck";

// Providers re-price and retire model names without anything in this repo
// changing, so the price check runs on a clock: daily at 07:17 UTC, in the
// server process. A finding is pushed to the admins' devices, and again each
// day until the code matches; a page that couldn't be fetched is only logged,
// since it says nothing about prices.
export function scheduleDailyPriceCheck() {
  cron.schedule("17 7 * * *", runDailyPriceCheck, {
    name: "daily-price-check",
    timezone: "UTC",
    noOverlap: true,
  });
  console.info("[price check] scheduled daily at 07:17 UTC");
}

async function runDailyPriceCheck() {
  let failures: string[];
  try {
    ({ failures } = await checkPrices());
  } catch (err) {
    console.error("[price check] couldn't run:", err);
    return;
  }
  if (failures.length === 0) return;
  for (const failure of failures) console.error(`[price check] ${failure}`);
  const more =
    failures.length > 1 ? `\n(+${failures.length - 1} more in the logs)` : "";
  await notifyAdmin("Prices out of date", `${failures[0]}${more}`);
}

import cron from "node-cron";

import { resumeLapsedBackgroundRuns } from "@/server/procedures/lib/backgroundRuns";

// A background run lives in the server process that started it, and a deploy
// ends that process. Every minute, whichever server is up picks up the runs
// whose process stopped renewing them, and writes any note still owed to a chat.
export function scheduleBackgroundRunResume() {
  cron.schedule("* * * * *", resume, {
    name: "resume-background-runs",
    noOverlap: true,
  });
  console.info("[background run] picking up lapsed runs every minute");
}

async function resume() {
  try {
    await resumeLapsedBackgroundRuns();
  } catch (err) {
    console.error("[background run] couldn't pick up lapsed runs:", err);
  }
}

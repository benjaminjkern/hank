// Next.js calls `register` once when a server starts.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Only a production server keeps a schedule: not `next dev`, and not the
  // build, which loads server code without serving it.
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { scheduleDailyPriceCheck } =
    await import("@/server/platform/runs/dailyPriceCheck");
  scheduleDailyPriceCheck();
  const { scheduleBackgroundRunResume } =
    await import("@/server/procedures/lib/backgroundRunSchedule");
  scheduleBackgroundRunResume();
}

// What the strip above the message box shows: one entry per thing running in
// the background. Built by loadBackgroundRunStrip
// (server/views/backgroundRunStrip.ts).
export type BackgroundRunView = {
  id: string;
  label: string;
  // The last thing it said it was doing. Null before it has said anything.
  progress: string | null;
  startedAt: string;
};

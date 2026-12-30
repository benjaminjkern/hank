// How long one chat run may go on. Shared because the client waits on a run it
// has no live stream for (chatStore's drain poll) for as long as the server
// lets one last.
//
// Neither is a limit on healthy work: a run that keeps making progress keeps
// going, and long steps say how far they've got.

// With no sign of life for this long — nothing said, no tool, model call or
// step finishing — a run is stuck and gets ended. Longer than any single model
// call normally takes, since a call says nothing until it returns.
export const RUN_STALL_MS = 5 * 60_000;

// The most one message may run for, whatever it's doing: a backstop on work
// nobody is watching. Long steps stand down cleanly before it (`deadlineAt`).
export const RUN_MAX_MS = 30 * 60_000;

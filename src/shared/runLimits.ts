// How long one chat run may go on. Shared because the client waits on a run it
// has no live stream for (chatStore's drain poll) for as long as the server
// lets one last.
//
// A run lives inside one HTTP request, and the host ends a request at five
// minutes without letting it save anything (Vercel's Hobby plan;
// `maxDuration` in app/api/chat/route.ts asks for all of it). So work that
// needs longer is done over several runs: one stands down in time, the client
// asks for the next, and it carries on from there (contracts/continuation.ts).

// A run still going at this point is aborted, which leaves it time to save what
// it has and say so before the request is cut off. Steps read it as
// `deadlineAt` and stand down well before it.
export const RUN_MAX_MS = 265_000;

// How many times one piece of work may be carried on into another run, about
// half an hour in all: the backstop on work nobody is watching.
export const MAX_CONTINUATIONS = 6;

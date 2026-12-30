// One value per server PROCESS, for in-memory registries every part of the
// server has to agree on: which chats have a run going, which background runs
// are in flight, what an account has spent.
//
// A module-level `const` isn't that. A production build gives
// `instrumentation.ts` its own copy of every module it loads, apart from the
// one the API routes share, so a job started there would read an empty registry
// while the routes hold the real one. Anything on a schedule runs from there.
export function processSingleton<T>(name: string, create: () => T): T {
  const store = globalThis as unknown as Record<string, unknown>;
  const key = `__hank_${name}`;
  store[key] ??= create();
  return store[key] as T;
}

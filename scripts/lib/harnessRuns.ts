// The log of every LLM-graded harness run: which harness, when, on which
// commit, what it found, what it cost and where its report is. A harness calls
// startHarnessRun when it starts and .record() once it has results.
//
// Everything lands in the MAIN checkout's docs/audits/ (gitignored: reports
// quote real users' chats), even when the harness runs in a worktree. A
// worktree is deleted once it's merged, and the log and the reports it links to
// have to outlive it. The commit is the one the harness ran on (the worktree's
// HEAD, read at start), not main's.
//
// docs/audits/runs.jsonl is the record; docs/audits/runs.md is rewritten from
// it after every run, as the page to open.
//
// Node built-ins only, so a harness can import it before anything that opens a
// database.

import { execFileSync } from "child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { dirname, join, relative } from "path";

export type GitStamp = {
  commit: string;
  // null when HEAD is detached.
  branch: string | null;
  // Uncommitted or untracked changes: the code that ran isn't exactly `commit`.
  dirty: boolean;
};

type HarnessRunEntry = {
  harness: string;
  startedAt: string;
  git: GitStamp;
  // One line, e.g. "2 pass · 3 warn · 1 fail".
  result: string;
  // At API prices; null when the harness doesn't track it.
  costUsd: number | null;
  // Absolute path, or null when the harness writes no report.
  report: string | null;
};

export type HarnessRun = {
  harness: string;
  startedAt: Date;
  git: GitStamp;
  record(outcome: {
    result: string;
    costUsd: number | null;
    report: string | null;
  }): void;
};

function git(args: string[]): string {
  return execFileSync("git", args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

export function gitStamp(): GitStamp {
  return {
    commit: git(["rev-parse", "--short", "HEAD"]),
    branch: git(["branch", "--show-current"]) || null,
    dirty: git(["status", "--porcelain"]) !== "",
  };
}

// For a report header: "`abc1234` on main, with uncommitted changes".
export function describeGitStamp(stamp: GitStamp): string {
  const branch = stamp.branch ? ` on ${stamp.branch}` : "";
  const dirty = stamp.dirty ? ", with uncommitted changes" : "";
  return `\`${stamp.commit}\`${branch}${dirty}`;
}

// The main checkout's root, from it or from any of its worktrees.
export function mainCheckoutDir(): string {
  return dirname(
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  );
}

export function auditsDir(): string {
  return join(mainCheckoutDir(), "docs", "audits");
}

// `harness` is the name you'd run it by: "sub-agents/snip-summary",
// "conversations", "audit:sessions", "scenarios".
export function startHarnessRun(harness: string): HarnessRun {
  const startedAt = new Date();
  const stamp = gitStamp();
  return {
    harness,
    startedAt,
    git: stamp,
    record: (outcome) => {
      // A run that already spent its money must not crash on its bookkeeping.
      try {
        appendRun({
          harness,
          startedAt: startedAt.toISOString(),
          git: stamp,
          ...outcome,
        });
      } catch (err) {
        process.stdout.write(
          `\n(couldn't add this run to docs/audits/runs.md: ${err instanceof Error ? err.message : String(err)})\n`,
        );
      }
    },
  };
}

function appendRun(entry: HarnessRunEntry): void {
  const dir = auditsDir();
  mkdirSync(dir, { recursive: true });
  const logPath = join(dir, "runs.jsonl");
  appendFileSync(logPath, JSON.stringify(entry) + "\n");
  const entries = readFileSync(logPath, "utf-8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as HarnessRunEntry);
  const pagePath = join(dir, "runs.md");
  writeFileSync(pagePath, renderRunsPage(entries, dir));
  process.stdout.write(`Logged in ${pagePath}\n`);
}

function renderRunsPage(entries: HarnessRunEntry[], dir: string): string {
  const newestFirst = [...entries].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt),
  );
  const latest = new Map<string, HarnessRunEntry>();
  for (const e of newestFirst)
    if (!latest.has(e.harness)) latest.set(e.harness, e);
  const byName = [...latest.values()].sort((a, b) =>
    a.harness.localeCompare(b.harness),
  );

  const row = (e: HarnessRunEntry) =>
    `| ${e.harness} | ${when(e.startedAt)} | ${commitCell(e.git)} | ${e.result} | ${e.costUsd === null ? "—" : `$${e.costUsd.toFixed(2)}`} | ${e.report ? `[report](${relative(dir, e.report)})` : "—"} |`;
  const header = [
    "| Harness | Ran | Commit | Result | Cost | Report |",
    "|---|---|---|---|---|---|",
  ];

  return [
    "# Harness runs",
    "",
    "Every LLM-graded harness run, written by `scripts/lib/harnessRuns.ts` at the end of each run (the record is `runs.jsonl` beside this file). Times are local; cost is at API prices, even when the grader billed a Claude subscription instead.",
    "",
    "## Latest run of each harness",
    "",
    ...header,
    ...byName.map(row),
    "",
    "## Every run, newest first",
    "",
    ...header,
    ...newestFirst.map(row),
    "",
  ].join("\n");
}

function when(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function commitCell(stamp: GitStamp): string {
  const branch =
    stamp.branch && stamp.branch !== "main" ? ` (${stamp.branch})` : "";
  return `\`${stamp.commit}\`${branch}${stamp.dirty ? " + uncommitted" : ""}`;
}

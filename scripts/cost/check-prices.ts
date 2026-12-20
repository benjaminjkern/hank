// Do the prices and model ids in the code still match what the providers
// publish? Reads three public pages — no database, no LLM, no key — and exits
// non-zero when any of them disagrees with the code:
//
//   - every DeepSeek model the app runs is one DeepSeek still lists, under its
//     own name rather than as a retired alias it quietly re-routes;
//   - the current era of each model in src/server/platform/runs/pricing.ts has
//     the rates the provider's pricing page shows now, and DeepSeek's peak and
//     web-search rules are the ones pricing.ts implements;
//   - this year's (and, once published, next year's) Chinese public holidays,
//     which are off-peak on DeepSeek, are in pricing.ts.
//
// A failure means a price changed: add an era to pricing.ts from the moment it
// took effect, rather than editing the current one, so the rows already written
// keep the price they were charged. Runs daily in CI (.github/workflows/prices.yml).
//
//   pnpm prices:check

import { MODELS, type LlmModel } from "@/server/platform/llm/models";
import {
  CN_HOLIDAYS_BY_YEAR,
  HARNESS_MODELS,
  priceHistory,
  type PricedModel,
  type Rates,
} from "@/server/platform/runs/pricing";

const DEEPSEEK_PRICING = "https://api-docs.deepseek.com/quick_start/pricing.md";
const ANTHROPIC_PRICING =
  "https://platform.claude.com/docs/en/about-claude/pricing.md";
// The State Council's schedule as JSON, kept by a widely used open-source
// mirror; a year 404s until it is announced (usually in November).
const holidaySchedule = (year: number) =>
  `https://raw.githubusercontent.com/NateScarlet/holiday-cn/master/${year}.json`;

const failures: string[] = [];
const notes: string[] = [];
const fail = (msg: string) => failures.push(msg);
const note = (msg: string) => notes.push(msg);

async function fetchText(url: string): Promise<string | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      if (res.ok) return await res.text();
    } catch {
      // retried below
    }
    await new Promise((r) => setTimeout(r, attempt * 2000));
  }
  throw new Error(`could not fetch ${url}`);
}

const same = (a: number, b: number) => Math.abs(a - b) < 1e-9;
const flatten = (text: string) => text.replace(/\s+/g, " ");

function currentRates(model: PricedModel) {
  const eras = priceHistory(model);
  return eras[eras.length - 1];
}

function compareRates(
  model: string,
  ours: Rates,
  theirs: Partial<Record<keyof Rates, number>>,
) {
  for (const key of Object.keys(theirs) as (keyof Rates)[]) {
    const published = theirs[key];
    if (published === undefined) continue;
    if (!same(ours[key], published)) {
      fail(
        `${model} ${key}: pricing.ts says ${ours[key]}, the provider says ${published}`,
      );
    }
  }
}

function tableRows(markdown: string): string[][] {
  return markdown
    .split("\n")
    .filter((line) => line.trimStart().startsWith("|"))
    .map((line) =>
      line
        .trim()
        .replace(/^\||\|$/g, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
}

const dollars = (cell: string) => Number(/\$([\d.]+)/.exec(cell)?.[1]);

function deepseekModelsWeRun(): Extract<LlmModel, PricedModel>[] {
  return (Object.keys(MODELS) as LlmModel[]).filter(
    (m) => MODELS[m] === "deepseek",
  );
}

function checkDeepseek(page: string) {
  const rows = tableRows(page);
  const header = rows.find((r) => r[0] === "MODEL");
  if (!header) {
    fail("DeepSeek: the pricing page has no model table any more");
    return;
  }
  const listed = header.slice(3).map((c) => c.replace(/\(\d+\)$/, "").trim());
  // "The legacy names `a` and `b` are still accepted, but … retired"
  const legacy = new Set(
    [...page.matchAll(/legacy names?((?:,? (?:and )?`[^`]+`)+)/gi)].flatMap(
      (m) => [...m[1].matchAll(/`([^`]+)`/g)].map((name) => name[1]),
    ),
  );

  const ours = deepseekModelsWeRun();
  for (const model of ours) {
    if (legacy.has(model)) {
      fail(
        `DeepSeek retired "${model}": requests under that name are served by another model. Repoint the pins (src/server/platform/llm/models.ts) and re-audit them.`,
      );
    } else if (!listed.includes(model)) {
      fail(
        `DeepSeek no longer lists "${model}" (it lists ${listed.join(", ")}).`,
      );
    }
  }
  for (const model of listed) {
    if (!ours.includes(model as LlmModel)) {
      note(`DeepSeek lists a model the app doesn't run: ${model}`);
    }
  }

  // PRICING rows: [PRICING, "1M INPUT TOKENS / (CACHE HIT)", "OFF-PEAK", ...]
  const price = (kind: RegExp, band: "OFF-PEAK" | "PEAK", column: number) => {
    const row = rows.find(
      (r) => r[0].startsWith("PRICING") && kind.test(r[1]) && r[2] === band,
    );
    return row ? dollars(row[3 + column]) : Number.NaN;
  };
  for (const model of ours) {
    const column = listed.indexOf(model);
    if (column < 0) continue;
    const era = currentRates(model);
    const offPeak = {
      cacheRead: price(/CACHE HIT/, "OFF-PEAK", column),
      input: price(/CACHE MISS/, "OFF-PEAK", column),
      output: price(/OUTPUT/, "OFF-PEAK", column),
    };
    const peak = {
      cacheRead: price(/CACHE HIT/, "PEAK", column),
      input: price(/CACHE MISS/, "PEAK", column),
      output: price(/OUTPUT/, "PEAK", column),
    };
    if (Object.values({ ...offPeak, ...peak }).some(Number.isNaN)) {
      fail(`DeepSeek: couldn't read ${model}'s off-peak / peak rates`);
      continue;
    }
    compareRates(model, era.rates, { ...offPeak, webSearch: 0 });
    for (const key of ["cacheRead", "input", "output"] as const) {
      if (!same(peak[key], offPeak[key] * 2)) {
        fail(
          `DeepSeek ${model} ${key}: peak is no longer 2x off-peak (${peak[key]} vs ${offPeak[key]})`,
        );
      }
    }
    if (era.peak !== "weekdays") {
      fail(`pricing.ts: ${model}'s current era should bill peak on weekdays`);
    }
  }

  const text = flatten(page);
  const rules = [
    "Off-peak rates are half of the peak rates.",
    "Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday, excluding Chinese public holidays.",
    "the server-side search and web fetch tool calls triggered when calling the model are no longer billed",
  ];
  for (const rule of rules) {
    if (!text.includes(rule)) {
      fail(`DeepSeek's pricing page no longer says: "${rule}"`);
    }
  }
}

// "claude-sonnet-5-5" → "Claude Sonnet 5.5", the name the pricing table uses.
function claudeDisplayName(id: string): string {
  const [, family, ...version] = id.split("-");
  return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${version.join(".")}`;
}

function checkAnthropic(page: string) {
  // The model pricing table comes first: model | input | 5m cache write |
  // 1h cache write | cache hit | output.
  const priced = new Map<string, number[]>();
  for (const row of tableRows(page)) {
    if (row.length !== 6 || !row[0].startsWith("Claude")) continue;
    if (!row.slice(1).every((c) => /\$[\d.]+ \/ MTok/.test(c))) continue;
    if (!priced.has(row[0])) priced.set(row[0], row.slice(1).map(dollars));
  }
  const claudeModels = [
    ...(Object.keys(MODELS) as LlmModel[]).filter(
      (m) => MODELS[m] === "anthropic",
    ),
    ...HARNESS_MODELS,
  ];
  for (const model of claudeModels) {
    const name = claudeDisplayName(model);
    const published = priced.get(name);
    if (!published) {
      fail(`Anthropic's pricing table has no row for ${name} (${model})`);
      continue;
    }
    const [input, cacheCreate, , cacheRead, output] = published;
    compareRates(model, currentRates(model).rates, {
      input,
      cacheCreate,
      cacheRead,
      output,
    });
  }

  const text = flatten(page);
  if (!text.includes("web search costs **$10 USD per 1,000 searches**")) {
    fail("Anthropic's web search is no longer $10 per 1,000 searches");
  }
  // pricing.ts has no long-context tier: fine while none of our models is
  // named in that section.
  const longContext = flatten(
    /### Long context pricing([\s\S]*?)\n###/.exec(page)?.[1] ?? "",
  );
  for (const model of claudeModels) {
    if (longContext.includes(claudeDisplayName(model))) {
      fail(
        `Anthropic's long-context pricing section names ${claudeDisplayName(model)}; pricing.ts has no long-context rates`,
      );
    }
  }
}

async function checkHolidays() {
  const now = new Date();
  const year = now.getUTCFullYear();
  const years = [year, year + 1];
  const schedules = await Promise.all(
    years.map((y) => fetchText(holidaySchedule(y))),
  );
  years.forEach((y, i) => {
    const schedule = schedules[i];
    const ours = CN_HOLIDAYS_BY_YEAR[y] as readonly string[] | undefined;
    if (!schedule) {
      if (!ours && y === year) {
        fail(`No ${y} Chinese holidays in pricing.ts, and none published`);
      }
      return;
    }
    const days = (
      JSON.parse(schedule) as { days: { date: string; isOffDay: boolean }[] }
    ).days
      .filter((d) => d.isOffDay)
      .map((d) => d.date)
      .sort();
    const listing = `[\n  ${days.map((d) => `"${d}"`).join(", ")},\n]`;
    if (!ours) {
      fail(
        `${y}'s Chinese holidays are published but not in pricing.ts (CN_HOLIDAYS_BY_YEAR[${y}]):\n${listing}`,
      );
    } else if ([...ours].sort().join() !== days.join()) {
      fail(
        `pricing.ts's ${y} Chinese holidays differ from the published schedule:\n${listing}`,
      );
    }
  });
}

async function main() {
  const [deepseek, anthropic] = await Promise.all([
    fetchText(DEEPSEEK_PRICING),
    fetchText(ANTHROPIC_PRICING),
  ]);
  if (deepseek) checkDeepseek(deepseek);
  else fail(`DeepSeek's pricing page is gone: ${DEEPSEEK_PRICING}`);
  if (anthropic) checkAnthropic(anthropic);
  else fail(`Anthropic's pricing page is gone: ${ANTHROPIC_PRICING}`);
  await checkHolidays();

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

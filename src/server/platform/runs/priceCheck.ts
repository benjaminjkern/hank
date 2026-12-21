// Do the prices and model ids in the code still match what the providers
// publish? Reads public pages only — no database, no LLM, no key — and reports
// every disagreement:
//
//   - every DeepSeek model the app runs is one DeepSeek still lists, under its
//     own name rather than as a retired alias it quietly re-routes;
//   - the current era of each model in pricing.ts has the rates the provider's
//     pricing page shows now, and DeepSeek's peak and web-search rules are the
//     ones pricing.ts implements;
//   - the installed `chinese-days` has this year's (and, once published, next
//     year's) Chinese public holidays, which are off-peak on DeepSeek.
//
// Neither provider publishes prices through an API, so a finding is fixed by
// hand: add an era to pricing.ts from the moment the change took effect rather
// than editing the current one, so the rows already written keep the price
// they were charged. The app runs this daily (dailyPriceCheck.ts);
// `pnpm prices:check` runs it on demand.

import { getHolidaysInRange } from "chinese-days";

import { MODELS, type LlmModel } from "@/server/platform/llm/models";
import {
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

export type PriceCheckFindings = {
  // The code disagrees with what a provider publishes.
  failures: string[];
  // Worth knowing, nothing to fix (a model DeepSeek lists that we don't run).
  notes: string[];
};

async function fetchText(url: string): Promise<string | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      // eslint-disable-next-line no-await-in-loop -- a retry
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (res.status === 404) return null;
      // eslint-disable-next-line no-await-in-loop -- a retry
      if (res.ok) return await res.text();
    } catch {
      // retried below
    }
    // eslint-disable-next-line no-await-in-loop -- a retry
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
  findings: PriceCheckFindings,
  model: string,
  ours: Rates,
  theirs: Partial<Record<keyof Rates, number>>,
) {
  for (const key of Object.keys(theirs) as (keyof Rates)[]) {
    const published = theirs[key];
    if (published === undefined) continue;
    if (!same(ours[key], published)) {
      findings.failures.push(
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

function checkDeepseek(findings: PriceCheckFindings, page: string) {
  const rows = tableRows(page);
  const header = rows.find((r) => r[0] === "MODEL");
  if (!header) {
    findings.failures.push(
      "DeepSeek: the pricing page has no model table any more",
    );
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
      findings.failures.push(
        `DeepSeek retired "${model}": requests under that name are served by another model. Repoint the pins (src/server/platform/llm/models.ts) and re-audit them.`,
      );
    } else if (!listed.includes(model)) {
      findings.failures.push(
        `DeepSeek no longer lists "${model}" (it lists ${listed.join(", ")}).`,
      );
    }
  }
  for (const model of listed) {
    if (!ours.includes(model as LlmModel)) {
      findings.notes.push(
        `DeepSeek lists a model the app doesn't run: ${model}`,
      );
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
      findings.failures.push(
        `DeepSeek: couldn't read ${model}'s off-peak / peak rates`,
      );
      continue;
    }
    compareRates(findings, model, era.rates, { ...offPeak, webSearch: 0 });
    for (const key of ["cacheRead", "input", "output"] as const) {
      if (!same(peak[key], offPeak[key] * 2)) {
        findings.failures.push(
          `DeepSeek ${model} ${key}: peak is no longer 2x off-peak (${peak[key]} vs ${offPeak[key]})`,
        );
      }
    }
    if (era.peak !== "weekdays") {
      findings.failures.push(
        `pricing.ts: ${model}'s current era should bill peak on weekdays`,
      );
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
      findings.failures.push(
        `DeepSeek's pricing page no longer says: "${rule}"`,
      );
    }
  }
}

// "claude-sonnet-5-5" → "Claude Sonnet 5.5", the name the pricing table uses.
function claudeDisplayName(id: string): string {
  const [, family, ...version] = id.split("-");
  return `Claude ${family[0].toUpperCase()}${family.slice(1)} ${version.join(".")}`;
}

function checkAnthropic(findings: PriceCheckFindings, page: string) {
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
      findings.failures.push(
        `Anthropic's pricing table has no row for ${name} (${model})`,
      );
      continue;
    }
    const [input, cacheCreate, , cacheRead, output] = published;
    compareRates(findings, model, currentRates(model).rates, {
      input,
      cacheCreate,
      cacheRead,
      output,
    });
  }

  const text = flatten(page);
  if (!text.includes("web search costs **$10 USD per 1,000 searches**")) {
    findings.failures.push(
      "Anthropic's web search is no longer $10 per 1,000 searches",
    );
  }
  // pricing.ts has no long-context tier: fine while none of our models is
  // named in that section.
  const longContext = flatten(
    /### Long context pricing([\s\S]*?)\n###/.exec(page)?.[1] ?? "",
  );
  for (const model of claudeModels) {
    if (longContext.includes(claudeDisplayName(model))) {
      findings.failures.push(
        `Anthropic's long-context pricing section names ${claudeDisplayName(model)}; pricing.ts has no long-context rates`,
      );
    }
  }
}

async function checkHolidays(findings: PriceCheckFindings) {
  const now = new Date();
  const year = now.getUTCFullYear();
  const years = [year, year + 1];
  const schedules = await Promise.all(
    years.map((y) => fetchText(holidaySchedule(y))),
  );
  years.forEach((y, i) => {
    const schedule = schedules[i];
    const ours = getHolidaysInRange(`${y}-01-01`, `${y}-12-31`, false);
    if (!schedule) {
      if (ours.length === 0 && y === year) {
        findings.failures.push(
          `No ${y} Chinese holidays in chinese-days, and none published`,
        );
      }
      return;
    }
    const published = (
      JSON.parse(schedule) as { days: { date: string; isOffDay: boolean }[] }
    ).days
      .filter((d) => d.isOffDay)
      .map((d) => d.date)
      .sort();
    if (ours.join() !== published.join()) {
      findings.failures.push(
        `The installed chinese-days ${ours.length === 0 ? "has no" : "disagrees with the published"} ${y} Chinese holidays: run \`pnpm update --latest chinese-days\``,
      );
    }
  });
}

export async function checkPrices(): Promise<PriceCheckFindings> {
  const findings: PriceCheckFindings = { failures: [], notes: [] };
  const [deepseek, anthropic] = await Promise.all([
    fetchText(DEEPSEEK_PRICING),
    fetchText(ANTHROPIC_PRICING),
  ]);
  if (deepseek) checkDeepseek(findings, deepseek);
  else
    findings.failures.push(
      `DeepSeek's pricing page is gone: ${DEEPSEEK_PRICING}`,
    );
  if (anthropic) checkAnthropic(findings, anthropic);
  else
    findings.failures.push(
      `Anthropic's pricing page is gone: ${ANTHROPIC_PRICING}`,
    );
  await checkHolidays(findings);
  return findings;
}

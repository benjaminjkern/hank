import type { LlmModel } from "@/server/platform/llm/models";

// What every model this app has called costs, and when.
//
// A price is a fact about a moment: providers re-price, and DeepSeek charges
// double in its peak hours. So `costOf` takes the instant of the call, and
// `recordUsage` stamps the result on the row (`TokenUsage.costUsd`). A price
// change is a new era appended below; rows already written keep what they cost.
//
// Sources, read 2026-12-18:
//   DeepSeek — https://api-docs.deepseek.com/quick_start/pricing and its change
//     log (/updates); the past eras are the Wayback Machine's copies of the
//     pricing page.
//   Anthropic — https://platform.claude.com/docs/en/about-claude/pricing.
// `pnpm prices:check` compares the current era of every model the app runs
// against those pages, and fails when they disagree.
//
// DeepSeek's Anthropic-compatible endpoint reports cache hits in Anthropic's
// shape: `cache_read_input_tokens` is the cached prefix and `input_tokens`
// excludes it. It never reports a cache write (it caches by prefix, with no
// write surcharge), so its `cacheCreate` is its input rate and is never used.

export type Rates = {
  input: number; // $/M uncached input tokens
  cacheCreate: number; // $/M cache-write tokens
  cacheRead: number; // $/M cache-hit tokens
  output: number; // $/M output tokens, thinking included
  webSearch: number; // $/1k server-side web searches
};

// DeepSeek bills every token rate at PEAK_MULTIPLIER inside these UTC hours. They are
// 09:00–12:00 and 14:00–18:00 in Beijing, so a peak hour's UTC date is also
// its Beijing date, which is the calendar its weekday and holiday rules use.
const PEAK_HOURS_UTC = [1, 2, 3, 6, 7, 8, 9];
const PEAK_MULTIPLIER = 2;

// Chinese public holidays are off-peak in full. These are the State Council's
// days off (weekends among them, which are off-peak regardless); a weekend
// make-up working day stays off-peak, since DeepSeek's rule names weekends
// whole. The holiday rule was announced in September 2026, but no weekday
// holiday fell between the start of peak pricing and then, so applying it to
// every peak era is exact. A year missing here prices its holidays as peak —
// an over-count — and `pnpm prices:check` fails until it is added.
// prettier-ignore
export const CN_HOLIDAYS_BY_YEAR: Record<number, readonly string[]> = {
  2026: [
    "2026-01-01", "2026-01-02", "2026-01-03",
    "2026-02-15", "2026-02-16", "2026-02-17", "2026-02-18", "2026-02-19",
    "2026-02-20", "2026-02-21", "2026-02-22", "2026-02-23",
    "2026-04-04", "2026-04-05", "2026-04-06",
    "2026-05-01", "2026-05-02", "2026-05-03", "2026-05-04", "2026-05-05",
    "2026-06-19", "2026-06-20", "2026-06-21",
    "2026-09-25", "2026-09-26", "2026-09-27",
    "2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05",
    "2026-10-06", "2026-10-07",
  ],
  2027: [
    "2027-01-01", "2027-01-02", "2027-01-03",
    "2027-02-05", "2027-02-06", "2027-02-07", "2027-02-08", "2027-02-09",
    "2027-02-10", "2027-02-11", "2027-02-12", "2027-02-13",
    "2027-04-03", "2027-04-04", "2027-04-05",
    "2027-05-01", "2027-05-02", "2027-05-03", "2027-05-04", "2027-05-05",
    "2027-06-09",
    "2027-09-15",
    "2027-10-01", "2027-10-02", "2027-10-03", "2027-10-04", "2027-10-05",
    "2027-10-06", "2027-10-07",
  ],
};
const CN_HOLIDAYS = new Set(Object.values(CN_HOLIDAYS_BY_YEAR).flat());

// Which days DeepSeek's peak hours apply on: at first every day, then only
// Monday through Friday. Holidays are excluded from both.
export type PeakDays = "every_day" | "weekdays";

export function isDeepseekPeak(at: Date, days: PeakDays): boolean {
  if (CN_HOLIDAYS.has(at.toISOString().slice(0, 10))) return false;
  const weekday = at.getUTCDay();
  if (days === "weekdays" && (weekday === 0 || weekday === 6)) return false;
  return PEAK_HOURS_UTC.includes(at.getUTCHours());
}

// One price, in force from `from` until the next era's. A model's first era has
// no `from`: it is what the model cost from before this app first called it.
// Where `peak` is set, `rates` are the off-peak rates.
export type PriceEra = { from?: string; rates: Rates; peak?: PeakDays };

const flat = (input: number, cacheRead: number, output: number): Rates => ({
  input,
  cacheCreate: input,
  cacheRead,
  output,
  webSearch: 0,
});

// Server-side web search on DeepSeek was free, then billed per successful
// search, then free again (its results are billed as input tokens throughout).
// `webSearchRequests` counts attempts, failed ones too, so the billed window
// can over-count slightly.
const DEEPSEEK_SEARCH_BILLED_FROM = "2026-10-31T16:00:00Z"; // Nov 1 00:00 Beijing
const DEEPSEEK_SEARCH_FREE_FROM = "2026-11-18T04:00:00Z"; // Nov 18 12:00 Beijing
const DEEPSEEK_SEARCH_PER_1K = 0.75;

// Peak pricing began at 16:00 UTC on 2026-08-16, every day; weekends went
// off-peak from 00:00 Beijing on 2026-08-23.
const DEEPSEEK_PEAK_FROM = "2026-08-16T16:00:00Z";
const DEEPSEEK_WEEKENDS_OFF_PEAK_FROM = "2026-08-22T16:00:00Z";

// V4.1 Flash replaced V4 Flash on 2026-09-10 at a lower price, and the old
// `deepseek-v4-flash` name has been served by it, at its price, since. The
// change log gives the date but not the hour; this is midnight Beijing, when
// DeepSeek's other price changes took effect.
const V41_FLASH_FROM = "2026-09-09T16:00:00Z";
const V41_FLASH = flat(0.15, 0.003, 0.6);

const DEEPSEEK_FLASH: readonly PriceEra[] = [
  { rates: flat(0.14, 0.0028, 0.28) },
  {
    from: DEEPSEEK_PEAK_FROM,
    rates: flat(0.22, 0.007, 0.66),
    peak: "every_day",
  },
  {
    from: DEEPSEEK_WEEKENDS_OFF_PEAK_FROM,
    rates: flat(0.22, 0.007, 0.66),
    peak: "weekdays",
  },
  { from: V41_FLASH_FROM, rates: V41_FLASH, peak: "weekdays" },
  {
    from: DEEPSEEK_SEARCH_BILLED_FROM,
    rates: { ...V41_FLASH, webSearch: DEEPSEEK_SEARCH_PER_1K },
    peak: "weekdays",
  },
  { from: DEEPSEEK_SEARCH_FREE_FROM, rates: V41_FLASH, peak: "weekdays" },
];

const V4_PRO = flat(0.66, 0.022, 1.98);
const DEEPSEEK_V4_PRO: readonly PriceEra[] = [
  { rates: flat(0.435, 0.003625, 0.87) },
  { from: DEEPSEEK_PEAK_FROM, rates: V4_PRO, peak: "every_day" },
  { from: DEEPSEEK_WEEKENDS_OFF_PEAK_FROM, rates: V4_PRO, peak: "weekdays" },
  {
    from: DEEPSEEK_SEARCH_BILLED_FROM,
    rates: { ...V4_PRO, webSearch: DEEPSEEK_SEARCH_PER_1K },
    peak: "weekdays",
  },
  { from: DEEPSEEK_SEARCH_FREE_FROM, rates: V4_PRO, peak: "weekdays" },
];

// Anthropic: a 5-minute cache write is 1.25x input; web search is $10 per 1k.
// No model here has a long-context premium.
const claude = (input: number, cacheRead: number, output: number) => [
  {
    rates: {
      input,
      cacheCreate: input * 1.25,
      cacheRead,
      output,
      webSearch: 10,
    },
  },
];

// Models the app no longer runs, kept because rows name them.
type RetiredModel =
  | "deepseek-v4-flash"
  | "claude-haiku-4-5"
  | "claude-sonnet-4-6"
  | "claude-opus-4-8";
// Models only the scripts call: the graders, auditors and personas.
export const HARNESS_MODELS = ["claude-opus-5-5"] as const;
type HarnessModel = (typeof HARNESS_MODELS)[number];

const PRICES = {
  "deepseek-flash": DEEPSEEK_FLASH,
  "deepseek-v4-flash": DEEPSEEK_FLASH,
  "deepseek-v4-pro": DEEPSEEK_V4_PRO,
  "claude-sonnet-5-5": claude(2, 0.1, 10),
  "claude-haiku-4-5": claude(1, 0.1, 5),
  "claude-opus-5-5": claude(4, 0.2, 20),
  "claude-opus-4-8": claude(5, 0.5, 25),
  "claude-sonnet-4-6": claude(3, 0.3, 15),
} as const satisfies Record<
  LlmModel | RetiredModel | HarnessModel,
  readonly PriceEra[]
>;

export type PricedModel = keyof typeof PRICES;

export function priceHistory(model: PricedModel): readonly PriceEra[] {
  return PRICES[model];
}

// A model missing from PRICES — a row from some other deployment's history —
// is priced as Sonnet 4.6, the old default: dearer than most, so a miss reads
// as too much spend rather than too little. The backfill migration uses it too.
export const FALLBACK_RATES: Rates = PRICES["claude-sonnet-4-6"][0].rates;

function isPriced(model: string): model is PricedModel {
  return Object.hasOwn(PRICES, model);
}

const warnedUnpriced = new Set<string>();

/** The rates `model` billed at the instant `at`, peak multiplier applied. */
export function ratesAt(model: string, at: Date): Rates {
  if (!isPriced(model)) {
    if (!warnedUnpriced.has(model)) {
      warnedUnpriced.add(model);
      console.warn(`[pricing] no price for model "${model}"; using fallback`);
    }
    return FALLBACK_RATES;
  }
  const eras: readonly PriceEra[] = PRICES[model];
  let era = eras[0];
  for (const next of eras) {
    if (next.from && Date.parse(next.from) > at.getTime()) break;
    era = next;
  }
  if (!era.peak || !isDeepseekPeak(at, era.peak)) return era.rates;
  const r = era.rates;
  return {
    input: r.input * PEAK_MULTIPLIER,
    cacheCreate: r.cacheCreate * PEAK_MULTIPLIER,
    cacheRead: r.cacheRead * PEAK_MULTIPLIER,
    output: r.output * PEAK_MULTIPLIER,
    // A search is billed per call at one price, peak or not.
    webSearch: r.webSearch,
  };
}

export type BilledUsage = {
  model: string;
  at: Date;
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
  webSearchRequests: number;
};

/** What one LLM call cost, in USD. */
export function costOf(u: BilledUsage): number {
  const p = ratesAt(u.model, u.at);
  return (
    (u.inputTokens / 1_000_000) * p.input +
    (u.outputTokens / 1_000_000) * p.output +
    (u.cacheCreationInputTokens / 1_000_000) * p.cacheCreate +
    (u.cacheReadInputTokens / 1_000_000) * p.cacheRead +
    (u.webSearchRequests / 1000) * p.webSearch
  );
}

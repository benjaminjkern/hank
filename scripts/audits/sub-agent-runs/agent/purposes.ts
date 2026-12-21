// One-line "what this sub-agent is supposed to do" per operation, used to frame
// the auditor's judgement. Kept terse and user-neutral (no internal file
// paths). Sourced from the UsageOperation comments in src/server/platform/runs/usage.ts
// and docs/sub-agents.md. Operations absent here (e.g. whats_next, eval_fit if
// they appear) fall back to a generic note and are treated as zero-coverage.

export const OPERATION_PURPOSE: Record<string, string> = {
  scan_job:
    "Give an absolute could-this-be-shortlisted verdict for one posting against the user's thesis + profile, with a close reason on skip. Thesis-coherent, not keyword-matched.",
  profile_enrichment_check:
    "Decide whether the user's profile clears the bar the caller named — search (role with level, where they can work, a pay floor) or apply (that plus a real background) — and if not, which pieces are missing. Correct ok/notOk + honest missing-slot labels.",
  enrich_job:
    "Turn a raw job posting into a terse, faithful summary + cleaned scalar attributes. Lossless — never guess fields the posting doesn't state.",
  logo_verifier:
    "Vision-verify whether a candidate favicon/logo actually belongs to the company: correct / wrong / uncertain (+ a better URL when wrong).",
  compact_summary:
    "Summarize an about-to-be-truncated transcript, capturing context that would otherwise be lost without restating durable state already in memory.",
  find_companies:
    "Suggest companies to add to the watchlist that match the user's thesis and any direction from chat, without duplicating the watchlist, re-proposing the shape of companies they closed, or padding the list.",
  parse_resume:
    "Fold a résumé's text into the user's background note: a full transcription merged with what's already there, faithfully — no embellishment, no invented experience, no contact-info leakage, nothing from the existing note lost.",
  read_pdf:
    "Transcribe one uploaded PDF into markdown: every word in reading order, structure kept, nothing summarized, corrected, or invented, no preamble.",
  memory_consolidation:
    "At compaction, write durable multi-path memory updates from the transcript (profile.md, companies/{slug}.md, …). Specific + warranted, no trivial writes.",
  application_drafting:
    "Draft one application artifact (the cover letter, or one short answer) grounded in the actual application form + the user's resume and reuse material — in the user's voice, no fabrication.",
  application_decider:
    "Route each application-form question to draft / skip / ask_user and produce a cover letter. Adjacency isn't support; a fill-in fact is skip even when the material has it; reuse a prior answer over re-asking.",
  application_critic:
    "Review a drafted application the way a recruiter would, knowing only the posting, the resume, and the user's other applications to the same company: flag unsupported or contradictory claims and generic, off-question, or wrong-company answers.",
  shortlist_jobs:
    "Propose a pick / borderline / pass stance for each scanned role on one board — a company's, or a role search's spanning many companies — relative to each other and within the stated pick ceiling. Honor seniority/track, hard vetoes, and never fabricate fit; a pass closes the role if the board is committed as-is.",
  job_search_terms:
    "Turn the user's profile and what they just asked for into job titles and location phrases to search company job boards with — titles the right postings actually use, none this run already tried, and places that match where they can work.",
  search_job_postings:
    "Run the prebuilt site-restricted search queries through web search, unchanged. Its findings are the search results themselves; the reply should add nothing and invent no URLs.",
  pre_scan_job_batch:
    "Bulk-bucket a company's postings on metadata alone (location, domain, role type) before the expensive scan. Don't over-skip plausible roles.",
  company_basic_info:
    "Web-search to rediscover a company's canonical careers/ATS URL + name + a rich description for the watchlist-add / fetch-jobs-for-company paths.",
  board_recipe:
    "For a careers page the deterministic readers couldn't parse, work out a declarative plan for reading it and verify it against the live board. Never emit postings, and never accept a plan that reads navigation or duplicates as jobs.",
};

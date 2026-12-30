"use client";

import { create } from "zustand";

import { reportClientEvent } from "@/client/clientEvents";
import {
  fetchPanelPayload,
  invalidatePanelCache,
  panelTargetApi,
  panelTargetAt,
  readPanelPayload,
  rememberPanelPath,
  rememberPanelPayload,
  samePanelPayload,
  type PanelPayloads,
  type PanelTarget,
} from "@/client/panelCache";
import type { ShortAnswer } from "@/shared/applicationDrafts";
import type { LoopEvent } from "@/shared/chatStream";
import { withImpersonate } from "@/shared/impersonation";
import type {
  DocumentsSubPage,
  NegotiationPanel,
  PanelMode,
} from "@/shared/panelMode";
import { panelUrl, parsePanelUrl } from "@/shared/panelUrl";
import { RUN_MAX_MS } from "@/shared/runLimits";
import {
  boardScopeKey,
  SEARCH_SCOPE,
  shortlistBoardApi,
  type BoardScope,
} from "@/shared/shortlistBoardScope";
import { nextTask } from "@/shared/utils/browser";
import { truncate } from "@/shared/utils/text";
import type { ApplicationView } from "@/shared/views/application";
import type { BackgroundRunView } from "@/shared/views/backgroundRunStrip";
import type {
  AttachmentView,
  ErrorSegment,
  MessageView as TranscriptMessageView,
  PanelEditView,
  StatusSegment,
  TextSegment,
  ToolSegment as TranscriptToolSegment,
  WidgetSegment,
} from "@/shared/views/chatTranscript";
import type {
  DashboardBlockedCompany,
  DashboardClosedCompany,
  DashboardCompany,
  DashboardOpportunity,
  DashboardOpportunityJob,
  DashboardPausedCompany,
  DashboardView,
} from "@/shared/views/dashboard";
import type { DiscoveryListView } from "@/shared/views/discoveryList";
import type {
  CompanyJobView,
  FocusedCompanyView as ServerFocusedCompanyView,
} from "@/shared/views/getFocusedCompany";
import type { FocusedJobView as ServerFocusedJobView } from "@/shared/views/getFocusedJob";
import type { FocusedOpportunityView as ServerFocusedOpportunityView } from "@/shared/views/getFocusedOpportunity";
import { payloadFreePanelView, type PanelView } from "@/shared/views/panelView";
import type { ShortlistBoardView } from "@/shared/views/shortlistBoard";

export type { CompanyJobView };

// The chat's message shapes are the persisted transcript's
// (shared/views/chatTranscript.ts), widened by what only exists client-side.
// An `ErrorSegment` is also pushed live off the SSE `error` event, so the
// reconcile the following `done` triggers finds the same segment instead of
// replacing it away.
export type {
  AttachmentView,
  ErrorSegment,
  PanelEditView,
  StatusSegment,
  WidgetSegment,
};

// A running tool's live progress line (`tool_use_progress`), which the transcript
// never persists. Children are built live from `parentToolUseId`-tagged events
// and hydrated on reload from ChatMessage.traces.
export type ToolSegment = Omit<TranscriptToolSegment, "children"> & {
  progressLabel?: string;
  children?: Segment[];
};

// An inline pointer to a JobInteraction, persisted in message text as
// `<job-ref jobId="X" label="..."/>` and split out at render time. The label is
// captured at send time so chips stay readable even after the linked job is
// renamed or hard-deleted.
type JobRefSegment = { kind: "job-ref"; jobId: string; label: string };

// Assistant turns interleave text and tool calls; preserving order matters so
// "I'll check X" appears above the chip and "based on the result..." below.
export type Segment =
  | TextSegment
  | JobRefSegment
  | ToolSegment
  | StatusSegment
  | WidgetSegment
  | ErrorSegment;

// `createdAt` is absent on the optimistic rows a send pushes before the
// server has persisted them. `stoppedByUser` is also set live via the
// `stopped` SSE event.
export type MessageView = Omit<
  TranscriptMessageView,
  "createdAt" | "segments"
> & {
  createdAt?: string;
  segments: Segment[];
};

// A message typed while Hank is working. It's handed to the session's live run
// (POST /api/chat/queue), which writes it into the conversation the next time
// it's between steps and announces that on the stream — the announcement is
// what moves it out of the composer and into the chat.
type QueuedMessage = {
  // Ours, echoed back by the announcement.
  queueId: string;
  text: string;
  //   sending — on its way to the run.
  //   queued  — the run holds it, and will write it as row `messageId`.
  //   held    — no run will take it, so it goes out as a message of its own
  //             once nothing is running.
  status: "sending" | "queued" | "held";
  messageId: string | null;
};

type PendingAttachment = {
  tempId: string;
  fileName: string;
  fileSize: number;
  status: "uploading" | "uploaded" | "error";
  attachmentId?: string;
  error?: string;
};

// Documents navigation. The sub-page lives in the store rather than
// DocumentsView's local state because it's part of the panel's addressable
// position — panelUrl reads it, and a URL restore writes it.
type DocumentsNav = {
  subPage: DocumentsSubPage;
  // jobInteractionIds of the artifact blocks expanded on the "artifacts" sub-page.
  expandedArtifacts: string[];
};

// Aliases so existing UI imports keep working. The underlying types live in
// the shared tools/lib/types module and are used by both server and client.
export type FocusedCompanyView = ServerFocusedCompanyView | null;
type FocusedJobView = ServerFocusedJobView | null;
type FocusedOpportunityView = ServerFocusedOpportunityView | null;

// The dashboard payload is shared/views/dashboard.ts's, re-exported so panel
// imports keep one source.
export type {
  DashboardBlockedCompany,
  DashboardClosedCompany,
  DashboardCompany,
  DashboardOpportunity,
  DashboardOpportunityJob,
  DashboardPausedCompany,
  DashboardView,
};

type State = {
  hydrated: boolean;
  messages: MessageView[];
  hasMoreMessages: boolean;
  loadingOlder: boolean;
  streaming: boolean;
  // True when a turn's SSE stream ended abnormally (connection dropped /
  // backgrounded before the terminal `done`). Drives a soft "connection
  // dropped — catching up…" notice instead of a hard `[error: …]` bubble, and
  // is cleared the moment a reconcile (on return-to-app / online) or a fresh
  // send succeeds. The turn's real progress is safe in the DB regardless.
  streamInterrupted: boolean;
  // True when the SERVER reports a runUserMessage still in flight for this
  // session while this client has no live stream reading it — i.e. the run is
  // DRAINING after an SSE drop / refresh / ALREADY_STREAMING bounce (the chat
  // route deliberately finishes work for a gone client, up to RUN_MAX_MS).
  // Set from the `runActive` field on /api/session responses. Drives the
  // "Hank is still working" notice in ChatPanel and the poll loop that keeps
  // refetching until the run completes — without it, a reconcile mid-drain
  // silently replaced the streamed processing UI with the partial persisted
  // turn and nothing ever showed the finished result (the "it removed those
  // UI elements and gave no indicator" bug; a refresh was the only fix).
  serverRunActive: boolean;
  // What's running in the background, as the server last listed it: work that
  // outlives the message that started it. Separate from serverRunActive, which
  // is the conversation itself being busy: none of these holds the chat, and
  // the composer stays free while they run.
  backgroundRuns: BackgroundRunView[];
  // A send() some button made — a widget click, a panel's "Looks good" —
  // while a turn is streaming, held until it ends and then sent as a message of
  // its own. These can't join the run in progress the way typed messages do
  // (queuedMessages): a click is answered deterministically at the head of a
  // run (answerWidget), so it has to open one. Without the hold, pressing
  // Revive / Keep / a picker mid-stream did nothing and only a refresh unstuck
  // it. One slot, last-write-wins.
  deferredSend: { text: string } | null;
  // Messages typed while a run is going, oldest first, shown above the composer
  // until the run takes them. See queueMessage.
  queuedMessages: QueuedMessage[];
  // Stop state. A single Stop press aborts the whole run server-side via POST
  // /api/chat/stop; the server persists whatever streamed and emits the terminal
  // stopped+done events, which the client reads normally. `stopController` is the
  // AbortController on the in-flight /api/chat fetch, kept only as a fallback —
  // we abort it locally if the stop POST itself fails. No two-tier / second-press
  // escalation.
  stopController: AbortController | null;
  // What's currently in the right panel. User navigation and the agent's
  // show_* / pipeline panel events drive these; focus is ephemeral, so there's
  // no persisted focus slot behind them.
  viewedCompany: FocusedCompanyView;
  viewedJob: FocusedJobView;
  viewedOpportunity: FocusedOpportunityView;
  viewedBoard: ShortlistBoardView | null;
  // A shortlist commit is in flight — set by the settle footer's press and by a
  // commit_shortlist / commit_job_search tool starting mid-turn, cleared when
  // the turn ends. The
  // board freezes on it: a mark made while the commit runs is silently raced
  // by the commit's stance clear, so the panel refuses to take one.
  boardSettling: boolean;
  viewedApplication: ApplicationView | null;
  viewedDiscovery: DiscoveryListView | null;
  // Per negotiation panel, how much the user has changed since their last chat
  // message — one composer chip each, because the chip names the surface it's
  // about. Never tallied locally: every count is whatever the server's last
  // payload said, which is what makes marking a row and putting it back read as
  // zero changes. The server derives the authoritative relay at send time.
  pendingPanelEdits: Record<NegotiationPanel, number>;
  panelMode: PanelMode;
  // Who moved the panel last, which is what decides whether the URL writer
  // pushes a history entry or rewrites the current one: a user gesture is a
  // navigation worth backing out of, while a panel move the agent made (or one
  // the URL itself asked for) is not. Read only by PanelUrlSync.
  panelMovedBy: "user" | "agent" | "url";
  // A page the user opened is on its way. "navigating": nothing of it was on
  // file, so the panel still shows the page they left. "refreshing": an older
  // copy is on screen, and the current one may change it. Drives the loading
  // bar, and the fade of the page being left.
  panelLoading: "navigating" | "refreshing" | null;
  // Sub-page + expanded blocks for the Documents view. See DocumentsNav.
  documentsNav: DocumentsNav;
  // Bumped by refreshViewedEntities. Documents has no viewed-entity slot to
  // refetch — it owns its payload — so this counter is what tells it to reload
  // when the agent changed something it shows.
  documentsEpoch: number;
  dashboard: DashboardView | null;
  rightCollapsed: boolean;
  // Which panel is active in narrow-viewport (single-panel) mode. Ignored
  // above the `narrow` breakpoint where both panels render side-by-side.
  activePanel: "chat" | "right";
  // Right tab has unseen agent-driven changes (focus/panel_mode events
  // arrived mid-turn while user was on chat). Cleared when user lands on
  // the right tab — either manually or via end-of-turn auto-switch.
  panelBadge: boolean;
  pendingAttachments: PendingAttachment[];
  // Why the user can't chat, or `null` when they can. Set when they have no
  // key, when the saved key was rejected mid-turn, when the provider returned a
  // credit-balance error, when they still owe an agreement to the terms, or
  // when their free usage has run out. Every reason but the last puts up the
  // blocking modal, which is the single fix path — we suppress the matching
  // inline error message so it doesn't double up. `budget_spent` leaves the app
  // browsable and swaps the composer for a notice instead.
  apiKeyBlocker: ApiKeyBlockerReason | null;
  // Non-null only when an admin opened /admin/session/[sessionId] — the
  // session id of the user being inspected. Every read-side fetch in this
  // store appends `?impersonate={id}` so the server returns that user's data
  // instead of the caller's. Writes are hidden in the UI and the server
  // refuses any write that carries the param.
  impersonateSessionId: string | null;
  // Who "you" is on surfaces that mark authorship — the application page puts
  // this beside the answers the user wrote, opposite Hank's mark. Null on the
  // impersonation shell, where the viewer isn't the person whose writing it is.
  viewer: { initial: string; image: string | null } | null;
  // When non-null, the composer should adopt this text and the store clears
  // the field. Used by the ALREADY_STREAMING reject path so the user doesn't
  // lose their typed message when the server bounces a concurrent send.
  restoreComposerText: string | null;
};

export type ApiKeyBlockerReason =
  | "missing" // Anthropic key missing (PDF reading, via the résumé route)
  | "invalid" // Anthropic key rejected mid-turn (PDF reading)
  | "no_credit" // Anthropic wallet dry (PDF reading)
  | "missing_deepseek" // DeepSeek key missing — the primary chat blocker
  | "invalid_deepseek" // DeepSeek key rejected mid-turn (chat)
  | "deepseek_no_credit" // DeepSeek wallet dry (chat)
  // The two that aren't about a key failing — the server's key is fine, and
  // this account isn't being handed it:
  | "terms_pending" // granted, but hasn't agreed to the terms yet
  | "budget_spent"; // has used up its free usage

type Actions = {
  hydrate: () => Promise<void>;
  refetchSession: () => Promise<void>;
  refetchDashboard: () => Promise<void>;
  refreshViewedEntities: () => Promise<void>;
  // Pull the canonical turn state (messages + panel + dashboard) from the DB
  // in one shot. The DB is the source of truth — every turn persists
  // per-step and partials flush on abort — so this fully repairs the UI after
  // an SSE stream that the client missed the terminal `done` for (backgrounded
  // tab / suspended PWA / dropped connection). Called by the return-to-app
  // listeners in ChatHydrator and the abnormal-stream-end paths in send().
  reconcileFromServer: () => void;
  loadOlderMessages: () => Promise<void>;
  send: (text: string) => Promise<void>;
  // The composer's send while a run is going: put the message in front of Hank
  // at his next step instead of after the whole run.
  queueMessage: (text: string) => Promise<void>;
  // Take a queued message back into the composer, if the run hasn't taken it.
  unqueueMessage: (queueId: string) => Promise<void>;
  // Single-press stop: POST /api/chat/stop → the server aborts the run and emits
  // the terminal stopped+done. Falls back to aborting the local fetch only if the
  // POST fails. No-op when not streaming.
  stop: () => Promise<void>;
  // The strip's Stop: end one thing running in the background.
  stopBackgroundRun: (id: string) => Promise<void>;
  stageFiles: (files: File[]) => void;
  removePending: (tempId: string) => void;
  newChat: () => Promise<void>;
  toggleRightCollapsed: () => void;
  setActivePanel: (panel: "chat" | "right") => void;
  // View-only actions — pure right-panel navigation, no server state.
  viewDashboard: () => void;
  // Pure view change to the documents page — does NOT touch session focus.
  // Resets the Documents view to its index (a fresh top-level navigation).
  viewDocuments: () => void;
  // Pure view change to the analytics page — does NOT touch session focus.
  viewAnalytics: () => void;
  // Documents sub-page router. setDocumentsSubPage swaps the visible sub-page;
  // toggleDocumentsArtifact expands/collapses a job block (persisted across
  // unmount).
  setDocumentsSubPage: (subPage: DocumentsSubPage) => void;
  toggleDocumentsArtifact: (jobInteractionId: string) => void;
  // Put a whole panel state on screen at once, as loaded from a URL — the seed
  // the shell hands ChatHydrator, and what a Back/Forward press applies.
  showPanelView: (view: PanelView) => void;
  // Load the panel a path names and show it — Back, Forward, and an address
  // that disagrees with the store on mount. The pull half of showPanelView.
  viewPanelPath: (path: string) => Promise<void>;
  // Open one page in the panel — every link to a company, role, lead,
  // application, board or the discovery list comes here (see panelLink). A
  // copy on file paints at once and the server is asked again either way.
  // `movedBy` is "url" when an address asked for it, so the URL is rewritten
  // rather than pushed.
  openPanel: (target: PanelTarget, movedBy?: "user" | "url") => Promise<void>;
  replaceViewedApplication: (next: ApplicationView) => void;
  // One board-row edit from the panel: POSTs the stance (persisted
  // immediately — the board is DB truth), refreshes the board payload, and
  // bumps the pending-edit chip. The relay to Hank is server-derived at the
  // next send; this never touches the composer.
  editShortlistBoard: (
    scope: BoardScope,
    jobId: string,
    verdict: "pick" | "borderline" | "pass",
    reason?: string,
  ) => Promise<void>;
  // Undo every unsent change on one negotiation panel — the composer chip's
  // dismiss. A real undo, not a dismissal: each surface puts its rows back to
  // what Hank last saw.
  discardPanelEdits: (panel: NegotiationPanel) => Promise<void>;
  // Freeze the board for a commit the client is about to start (the settle
  // footer press). The turn's end clears it.
  setBoardSettling: (settling: boolean) => void;
  // The discovery list's equivalent: POSTs one candidate's mark, which decides
  // nothing until Hank's commit_discovery.
  markSuggestion: (suggestionId: string, mark: "add" | "pass") => Promise<void>;
  // Optimistic patch for the currently-viewed job's JobInteraction fields.
  // Used by JobDetailView's edit-in-place so the textarea reflects the latest
  // value while the PATCH round-trips. Replaced with canonical state when the
  // server response lands. No-op if no job is viewed or the id doesn't match.
  patchViewedJobInteraction: (
    jobId: string,
    patch: Partial<{
      coverLetter: string | null;
      shortAnswers: ShortAnswer[] | null;
      coverLetterReuse: boolean | null;
      shortAnswersReuse: (boolean | null)[] | null;
    }>,
  ) => void;
  replaceViewedJob: (jobId: string, next: ServerFocusedJobView) => void;
  // Trigger / dismiss the blocking key modal. Setting null is the only way
  // out of the modal — call it after a successful saveApiKey + session
  // refetch confirms the key is good.
  setApiKeyBlocker: (reason: ApiKeyBlockerReason | null) => void;
  // Which user's data this store holds: null = the signed-in user, a session
  // id = that session's owner (set by /admin/session/[sessionId] via
  // ChatHydrator, and every read fetch then carries the impersonate param).
  // Changing it RESETS the store — routes into and out of the admin viewer are
  // client-side navigations, so this module singleton survives them with the
  // previous identity's messages, dashboard and `hydrated` flag intact.
  setImpersonateSessionId: (sessionId: string | null) => void;
  setViewer: (viewer: { initial: string; image: string | null } | null) => void;
};

const initial: State = {
  hydrated: false,
  viewer: null,
  messages: [],
  hasMoreMessages: false,
  loadingOlder: false,
  streaming: false,
  streamInterrupted: false,
  serverRunActive: false,
  backgroundRuns: [],
  deferredSend: null,
  queuedMessages: [],
  stopController: null,
  viewedCompany: null,
  viewedJob: null,
  viewedOpportunity: null,
  viewedBoard: null,
  boardSettling: false,
  viewedDiscovery: null,
  viewedApplication: null,
  pendingPanelEdits: {
    "shortlist-board": 0,
    discovery: 0,
    application: 0,
  },
  panelMode: "dashboard",
  panelMovedBy: "user",
  panelLoading: null,
  documentsNav: { subPage: "index", expandedArtifacts: [] },
  documentsEpoch: 0,
  dashboard: null,
  // A cold load on the dashboard is chat-first with the panel stowed; a URL
  // naming a specific view opens expanded (showPanelView). A manual
  // collapse-toggle sticks after that.
  rightCollapsed: true,
  activePanel: "chat",
  panelBadge: false,
  pendingAttachments: [],
  apiKeyBlocker: null,
  impersonateSessionId: null,
  restoreComposerText: null,
};

// Map of tempId → AbortController for in-flight uploads. Kept outside state
// because AbortController isn't serializable and shouldn't drive renders.
const uploadAborts = new Map<string, AbortController>();

// The board's wire vocabulary (what a mark POSTs) → the stored ProposedVerdict
// the payloads carry back, so an optimistic patch speaks the payload's language.
const VERDICT_OF_STANCE: Record<"pick" | "borderline" | "pass", string> = {
  pick: "PICK",
  borderline: "BORDERLINE",
  pass: "PASS",
};

// Monotonic counter of turn starts (sends) and session resets. refetchSession
// captures it before fetching and DISCARDS its response if the counter moved
// while the request was in flight: a stale /api/session snapshot predates the
// newer turn, so applying it would wipe that turn's optimistic user+assistant
// messages. The symptom this guards against: click a widget button (or send)
// right as Hank finishes → the previous turn's end-of-turn refetch lands after
// the new send started → the chat visibly rolls back, and the live stream then
// routes every event to an assistant message id the array no longer contains,
// so nothing renders (with the thinking shimmer stuck on) until the new turn's
// own done-refetch repairs it.
let turnEpoch = 0;

// Bumped by every panel navigation the user makes — a link, Back, the
// dashboard crumb — and by anything that resets the panel. A page load checks
// it on arrival and stands down if it moved, so the last thing asked for is
// what lands, not whichever response is slowest.
let panelNavSeq = 0;

// Supersede any page load still on its way: returned into a `set` by the
// navigations that need nothing loaded.
function endPanelLoad(): Pick<State, "panelLoading"> {
  panelNavSeq++;
  return { panelLoading: null };
}

// ── Draining-run tracking ────────────────────────────────────────────────
// The server finishes a run even after the client's SSE stream is gone (see
// /api/chat — a disconnect only stops enqueueing; the run drains to completion,
// bounded by RUN_MAX_MS). /api/session reports that via `runActive`, and
// refetchSession arms this poll loop whenever a run is active with no live
// local stream: each tick refetches, so newly persisted progress paints as it
// lands, and the tick that sees `runActive` flip false runs the end-of-turn
// refresh + flushes any deferred send (e.g. a widget click that bounced with
// ALREADY_STREAMING). Without this the client had no way to learn the drained
// run existed or finished — the "processing UI vanished with no indicator, had
// to refresh" bug.
const RUN_ACTIVE_POLL_MS = 3_000;
// Outlasts the longest run the server allows, with a minute's slack. Past it, stop
// claiming "still working" (the report is stale, or the server can't be reached);
// the next interaction re-syncs.
const RUN_ACTIVE_POLL_MAX_TICKS = Math.ceil(
  (RUN_MAX_MS + 60_000) / RUN_ACTIVE_POLL_MS,
);
let runActivePollTimer: ReturnType<typeof setTimeout> | null = null;
let runActivePollTicks = 0;

function armRunActivePoll() {
  runActivePollTicks = 0;
  if (runActivePollTimer !== null) return;
  runActivePollTimer = setTimeout(runActivePollTick, RUN_ACTIVE_POLL_MS);
}

function runActivePollTick() {
  runActivePollTimer = null;
  const s = useChatStore.getState();
  if (!s.serverRunActive) return;
  // A local live stream took over (user re-sent and it went through) — its
  // own terminal handling owns the state now; keep ticking quietly so the
  // flag still clears if that turn ends without a refetch seeing it.
  if (s.streaming) {
    runActivePollTimer = setTimeout(runActivePollTick, RUN_ACTIVE_POLL_MS);
    return;
  }
  runActivePollTicks += 1;
  if (runActivePollTicks > RUN_ACTIVE_POLL_MAX_TICKS) {
    useChatStore.setState({ serverRunActive: false });
    return;
  }
  // refetchSession flips serverRunActive false (and runs the completion path)
  // when the server reports the run done; reschedule only while still active.
  void s.refetchSession().finally(() => {
    if (
      useChatStore.getState().serverRunActive &&
      runActivePollTimer === null
    ) {
      runActivePollTimer = setTimeout(runActivePollTick, RUN_ACTIVE_POLL_MS);
    }
  });
}

// The part of a reply this client watched stream in before it lost the stream,
// and the server hasn't saved yet: the assistant bubbles at the end of the chat
// with no row. Matching on id is enough, because a bubble streams under the id
// its row will have.
function unsavedReply(
  shown: MessageView[],
  persistedIds: Set<string>,
): MessageView[] {
  const afterLastUser =
    shown.findLastIndex((message) => message.role === "user") + 1;
  return shown
    .slice(afterLastUser)
    .filter((m) => m.segments.length > 0 && !persistedIds.has(m.id));
}

// The drained run finished: the refetchSession that detected the flip already
// pulled the final messages/focus; mirror the rest of a normal end-of-turn —
// refresh dashboard + viewed entities, then send whatever was waiting for the
// run to end, so a widget submission that bounced off the busy session finally
// fires.
function onServerRunFinished() {
  cancelPendingViewedStateRefresh();
  const s = useChatStore.getState();
  void s.refetchDashboard();
  void s.refreshViewedEntities();
  flushAfterRun();
}

// ── Background runs ──────────────────────────────────────────────────────
// Nothing streams a background run to the client, so while there is one the list
// is polled. A run leaves the list once its note is in the chat, and that's the
// cue to reload: the note, and whatever pages its results changed.
const BACKGROUND_POLL_MS = 5_000;
let backgroundPollTimer: ReturnType<typeof setTimeout> | null = null;
// Bumped whenever the list is asked for or changed here, so an answer that
// predates a newer one (a poll overtaken by Stop) is dropped.
let backgroundRunsSeq = 0;

function armBackgroundPoll() {
  if (backgroundPollTimer !== null) return;
  if (useChatStore.getState().backgroundRuns.length === 0) return;
  backgroundPollTimer = setTimeout(() => {
    backgroundPollTimer = null;
    void pollBackgroundRuns().finally(armBackgroundPoll);
  }, BACKGROUND_POLL_MS);
}

async function pollBackgroundRuns() {
  const seq = ++backgroundRunsSeq;
  try {
    const res = await fetch(
      withImpersonate(
        "/api/background-runs",
        useChatStore.getState().impersonateSessionId,
      ),
    );
    if (!res.ok) return;
    const data = (await res.json()) as { backgroundRuns: BackgroundRunView[] };
    if (seq !== backgroundRunsSeq) return;
    if (showBackgroundRuns(data.backgroundRuns)) {
      useChatStore.getState().reconcileFromServer();
    }
  } catch {
    // Asked again on the next tick.
  }
}

// Take the server's list, and say whether something on the old one is over.
function showBackgroundRuns(next: BackgroundRunView[]): boolean {
  const before = useChatStore.getState().backgroundRuns;
  useChatStore.setState({ backgroundRuns: next });
  armBackgroundPoll();
  return before.some((run) => !next.some((n) => n.id === run.id));
}

// ── After a run ──────────────────────────────────────────────────────────
// What waits for a run to end goes out once nothing is running: a deferred
// click first — it answers something on screen now — then every typed message
// no run took, as one message. Whatever is left waits for the end of the run
// this starts.
function flushAfterRun() {
  const s = useChatStore.getState();
  if (s.streaming || s.serverRunActive) return;
  if (s.deferredSend) {
    useChatStore.setState({ deferredSend: null });
    void s.send(s.deferredSend.text);
    return;
  }
  const held = s.queuedMessages.filter((m) => m.status === "held");
  if (held.length === 0) return;
  useChatStore.setState({
    queuedMessages: s.queuedMessages.filter((m) => m.status !== "held"),
  });
  void s.send(held.map((m) => m.text).join("\n\n"));
}

// Stop means nothing else runs, so nothing waiting goes out on its own: hand it
// all back to the composer to send or drop.
function returnQueuedMessagesToComposer() {
  const texts = useChatStore.getState().queuedMessages.map((m) => m.text);
  if (texts.length === 0) return;
  useChatStore.setState({
    queuedMessages: [],
    restoreComposerText: texts.join("\n\n"),
  });
}

export const useChatStore = create<State & Actions>((set, get) => ({
  ...initial,

  async hydrate() {
    if (get().hydrated) return;
    await Promise.all([get().refetchSession(), get().refetchDashboard()]);
    set({ hydrated: true });
  },

  async refetchSession() {
    try {
      const epochAtFetch = turnEpoch;
      const seq = ++backgroundRunsSeq;
      const res = await fetch(
        withImpersonate("/api/session", get().impersonateSessionId),
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages: MessageView[];
        hasMore: boolean;
        runActive?: boolean;
        budgetSpent?: boolean;
        backgroundRuns: BackgroundRunView[];
      };

      // A new turn (or session reset) started while this request was in
      // flight. This snapshot predates it — applying would roll the chat
      // back and orphan the live stream's assistant message. Drop it; the
      // newer turn's own end-of-turn refetch supersedes this one.
      if (epochAtFetch !== turnEpoch) return;

      // `runActive` true while this client itself is mid-stream is just our
      // own run — only a run with no live local stream is a DRAINING run
      // worth surfacing/polling. (The response predating a brand-new local
      // turn is already excluded by the epoch check above.)
      const wasRunActive = get().serverRunActive;
      const runActive = data.runActive === true && !get().streaming;
      // No run left on the server and none starting here: nothing will deliver
      // what's still queued.
      const nothingRunning = data.runActive !== true && !get().streaming;

      // A queued message whose row is in the transcript was delivered — the way
      // a client that missed the announcement (a dropped stream, a drained run
      // it never read) finds out. One still waiting with no run left never will
      // be, so it goes out on its own (flushAfterRun, below).
      const persisted = new Set(data.messages.map((m) => m.id));
      const queuedMessages = get()
        .queuedMessages.filter(
          (m) => !(m.messageId && persisted.has(m.messageId)),
        )
        .map((m) =>
          nothingRunning && m.status === "queued"
            ? { ...m, status: "held" as const }
            : m,
        );

      const next: Partial<State> = {
        // A run still going hasn't saved the reply it's in the middle of, so
        // what this client saw of it stays up until its row lands.
        messages: runActive
          ? [...data.messages, ...unsavedReply(get().messages, persisted)]
          : data.messages,
        hasMoreMessages: data.hasMore,
        serverRunActive: runActive,
        queuedMessages,
        // We just pulled the canonical state — any "connection dropped"
        // notice is now resolved.
        streamInterrupted: false,
      };
      // The server's word on whether free usage has run out, taken both ways:
      // it raises the blocker when a turn just spent the last of it, and lowers
      // it once an admin has raised the budget. Any other blocker belongs to
      // whoever raised it.
      const blocker = get().apiKeyBlocker;
      if (data.budgetSpent === true && blocker === null) {
        next.apiKeyBlocker = "budget_spent";
      } else if (data.budgetSpent === false && blocker === "budget_spent") {
        next.apiKeyBlocker = null;
      }
      // refetchSession deliberately leaves the panel alone — the URL is what
      // says which view is open, seeded server-side before hydrate() runs, and
      // post-hydration the end-of-turn `done` handler and affectsViewedState
      // pings drive refreshViewedEntities, which repaints whatever is on
      // screen by its own id regardless of what the agent was working on.
      set(next);
      // These messages were read after that list, so a finished run's note is
      // among them; what's left to reload is the pages its results are on.
      if (
        seq === backgroundRunsSeq &&
        showBackgroundRuns(data.backgroundRuns)
      ) {
        void get().refetchDashboard();
        void get().refreshViewedEntities();
      }

      // Drain transitions. Arm: the server is still working a run this client
      // isn't reading (dropped stream / refresh / ALREADY_STREAMING bounce) —
      // start polling so newly persisted progress paints and completion is
      // noticed. Finish: the run we were tracking just ended — do the same
      // refresh a normal end-of-turn does and flush any deferred send.
      if (runActive && !wasRunActive) armRunActivePoll();
      else if (!runActive && wasRunActive) onServerRunFinished();
      if (nothingRunning) flushAfterRun();
    } catch {
      // ignore
    }
  },

  async loadOlderMessages() {
    const { messages, hasMoreMessages, loadingOlder } = get();
    if (!hasMoreMessages || loadingOlder) return;
    const oldest = messages.find((m) => m.createdAt);
    if (!oldest?.createdAt) return;
    set({ loadingOlder: true });
    try {
      const res = await fetch(
        withImpersonate(
          `/api/session?before=${encodeURIComponent(oldest.createdAt)}`,
          get().impersonateSessionId,
        ),
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        messages: MessageView[];
        hasMore: boolean;
      };
      set((s) => ({
        messages: [...data.messages, ...s.messages],
        hasMoreMessages: data.hasMore,
      }));
    } catch {
      // ignore
    } finally {
      set({ loadingOlder: false });
    }
  },

  async refetchDashboard() {
    try {
      const res = await fetch(
        withImpersonate("/api/dashboard", get().impersonateSessionId),
      );
      if (!res.ok) return;
      const data = (await res.json()) as DashboardView;
      set({ dashboard: data });
    } catch {
      // ignore
    }
  },

  // Refresh whatever entity is currently shown in the right panel, by its own
  // id, regardless of whether it matches the agent's sticky focus. Needed
  // because the user can be browsing one company while the agent writes to
  // another (or to the same one) — refetchSession only refreshes viewed
  // entities when they match focus, leaving stale data otherwise.
  async refreshViewedEntities() {
    // Documents is the one panel mode with no viewed-entity slot — it fetches
    // its own payload and holds it in component state. Bumping the epoch is
    // how it learns something changed underneath it (a resume Hank attached,
    // an answer he drafted); DocumentsView re-fetches on the change.
    set((s) => ({ documentsEpoch: s.documentsEpoch + 1 }));
    // Whatever changed these pages may have changed any page on file.
    invalidatePanelCache();
    const impersonate = get().impersonateSessionId;
    // Every slot holding a payload, shown or not, by its own id — a slot the
    // user has since moved off of keeps what it held, and is guarded below so
    // a slow response can't overwrite a page opened meanwhile.
    await Promise.all(
      heldPanelPages(get()).map(async ({ target }) => {
        const result = await fetchPanelPayload(
          withImpersonate(panelTargetApi(target), impersonate),
        );
        if (result.status !== "ok") return;
        set((s) =>
          holdsPanelPage(s, target)
            ? panelPayloadPatch(target, result.data, s)
            : {},
        );
      }),
    );
  },

  reconcileFromServer() {
    // Don't reconcile mid-stream — a live connected turn reconciles itself on
    // `done`, and pulling the DB now would clobber the optimistically-streamed
    // assistant message (refetchSession overwrites `messages` from the DB,
    // which lags the live stream). The return-to-app listeners also guard on
    // this, but guard here too so any caller is safe. `refetchSession` clears
    // `streamInterrupted` on success, so a recovered drop drops the notice.
    if (get().streaming) return;
    cancelPendingViewedStateRefresh();
    void get().refetchSession();
    void get().refetchDashboard();
    void get().refreshViewedEntities();
  },

  async stopBackgroundRun(id: string) {
    if (get().impersonateSessionId) return;
    // Off the strip at once: it's over as far as the user is concerned.
    backgroundRunsSeq++;
    set((s) => ({
      backgroundRuns: s.backgroundRuns.filter((run) => run.id !== id),
    }));
    try {
      await fetch(`/api/background-runs/${id}/stop`, { method: "POST" });
    } catch {
      // The reload below puts it back on the strip if it's still going.
    }
    get().reconcileFromServer();
  },

  stageFiles(files: File[]) {
    if (get().impersonateSessionId) return;
    const newRows: PendingAttachment[] = files.map((f) => ({
      tempId: crypto.randomUUID(),
      fileName: f.name,
      fileSize: f.size,
      status: "uploading",
    }));
    set((s) => ({
      pendingAttachments: [...s.pendingAttachments, ...newRows],
    }));

    newRows.forEach((row, i) => {
      const file = files[i];
      const ctrl = new AbortController();
      uploadAborts.set(row.tempId, ctrl);
      const fd = new FormData();
      fd.append("file", file);
      void fetch("/api/attachments", {
        method: "POST",
        body: fd,
        signal: ctrl.signal,
      })
        .then(async (res) => {
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as {
              error?: string;
            };
            throw new Error(body.error ?? `upload failed (${res.status})`);
          }
          const body = (await res.json()) as { attachmentId: string };
          set((s) => ({
            pendingAttachments: s.pendingAttachments.map((p) =>
              p.tempId === row.tempId
                ? { ...p, status: "uploaded", attachmentId: body.attachmentId }
                : p,
            ),
          }));
        })
        .catch((err: unknown) => {
          if (err instanceof Error && err.name === "AbortError") return;
          set((s) => ({
            pendingAttachments: s.pendingAttachments.map((p) =>
              p.tempId === row.tempId
                ? {
                    ...p,
                    status: "error",
                    error: err instanceof Error ? err.message : String(err),
                  }
                : p,
            ),
          }));
        })
        .finally(() => {
          uploadAborts.delete(row.tempId);
        });
    });
  },

  removePending(tempId: string) {
    const ctrl = uploadAborts.get(tempId);
    if (ctrl) {
      ctrl.abort();
      uploadAborts.delete(tempId);
    }
    set((s) => ({
      pendingAttachments: s.pendingAttachments.filter(
        (p) => p.tempId !== tempId,
      ),
    }));
  },

  toggleRightCollapsed() {
    // Collapsing the dashboard IS a change of address (/dashboard ⇄ /), so it
    // moves the URL — but by replace rather than push: stowing a panel isn't a
    // navigation the user should have to press Back through.
    set((s) => ({ rightCollapsed: !s.rightCollapsed, panelMovedBy: "agent" }));
  },

  setApiKeyBlocker(reason) {
    set({ apiKeyBlocker: reason });
  },

  setViewer(viewer) {
    set({ viewer });
  },
  setImpersonateSessionId(sessionId) {
    if (get().impersonateSessionId === sessionId) return;
    // Whose data this store holds just changed, so everything in it is stale —
    // and `hydrated` staying true would make the next hydrate() a no-op, so
    // the stale data would never be replaced. Reset to `initial` (which clears
    // `hydrated`) rather than clearing fields piecemeal: a field added later
    // would otherwise silently leak across the identity boundary.
    turnEpoch++; // discard any /api/session response still in flight for the old identity
    panelNavSeq++; // and any panel page still loading for it
    set({ ...initial, impersonateSessionId: sessionId });
  },

  setActivePanel(panel) {
    // Landing on the right tab clears the unseen-change badge — whether the
    // user got there via tap, swipe, or the end-of-turn auto-switch.
    set((s) => ({
      activePanel: panel,
      panelBadge: panel === "right" ? false : s.panelBadge,
    }));
  },

  viewDashboard() {
    // Asking for the dashboard is asking to see it — this is what makes the
    // Dashboard breadcrumb land on /dashboard rather than the stowed root.
    set({
      ...endPanelLoad(),
      panelMode: "dashboard",
      rightCollapsed: false,
      panelMovedBy: "user",
    });
  },

  viewDocuments() {
    // DocumentsView fetches its own payload on mount, so there's nothing to
    // preload here. A top-level navigation opens the index; a sub-page is
    // reached by its own URL, which goes through setDocumentsSubPage.
    set({
      ...endPanelLoad(),
      panelMode: "documents",
      panelMovedBy: "user",
      documentsNav: { subPage: "index", expandedArtifacts: [] },
    });
  },

  viewAnalytics() {
    // AnalyticsView fetches its own payload on mount — nothing to preload.
    set({ ...endPanelLoad(), panelMode: "analytics", panelMovedBy: "user" });
  },

  setDocumentsSubPage(subPage) {
    set((s) => ({
      ...endPanelLoad(),
      documentsNav: { ...s.documentsNav, subPage },
      panelMovedBy: "user",
    }));
  },

  toggleDocumentsArtifact(jobInteractionId) {
    set((s) => {
      const set_ = new Set(s.documentsNav.expandedArtifacts);
      if (set_.has(jobInteractionId)) set_.delete(jobInteractionId);
      else set_.add(jobInteractionId);
      return {
        documentsNav: { ...s.documentsNav, expandedArtifacts: [...set_] },
      };
    });
  },

  showPanelView(view) {
    set((s) => ({
      ...endPanelLoad(),
      panelMode: view.panelMode,
      viewedCompany: view.company,
      viewedJob: view.job,
      viewedOpportunity: view.opportunity,
      viewedBoard: view.board,
      viewedDiscovery: view.discovery,
      viewedApplication: view.application,
      pendingPanelEdits: {
        "shortlist-board": view.board?.pendingCount ?? 0,
        discovery: view.discovery?.pendingCount ?? 0,
        application: view.application?.pendingCount ?? 0,
      },
      documentsNav: { ...s.documentsNav, subPage: view.documentsSubPage },
      // The address says whether the panel shows. Every view but the dashboard
      // is open by definition; `/` is the chat-first stowed one and
      // `/dashboard` its open twin.
      rightCollapsed: !view.panelOpen,
      activePanel: view.panelOpen ? ("right" as const) : ("chat" as const),
      panelMovedBy: "url" as const,
    }));
  },

  async viewPanelPath(path) {
    const address = parsePanelUrl(path);
    switch (address.kind) {
      // Nothing to load, so nothing to wait for.
      case "dashboard":
      case "documents":
      case "analytics":
        get().showPanelView(payloadFreePanelView(address));
        return;
      case "discovery":
        return await get().openPanel({ mode: "discovery" }, "url");
      case "search":
        return await get().openPanel(
          { mode: "shortlist-board", scope: SEARCH_SCOPE },
          "url",
        );
    }
    // A page already seen this session is opened like a link, from its copy.
    const seen = panelTargetAt(path);
    if (seen) return await get().openPanel(seen, "url");
    // One never seen: only the server can turn its slugs into a page.
    const nav = ++panelNavSeq;
    set({ panelLoading: "navigating" });
    try {
      const res = await fetch(
        withImpersonate(
          `/api/panel?path=${encodeURIComponent(path)}`,
          get().impersonateSessionId,
        ),
      );
      if (nav !== panelNavSeq) return;
      if (res.ok) {
        get().showPanelView((await res.json()) as PanelView);
        return;
      }
    } catch {
      // the panel stays where it was
    }
    if (nav === panelNavSeq) set({ panelLoading: null });
  },

  async openPanel(target, movedBy = "user") {
    const nav = ++panelNavSeq;
    const url = withImpersonate(
      panelTargetApi(target),
      get().impersonateSessionId,
    );
    const onFile = readPanelPayload(url);
    const before = panelStateOf(get());
    if (onFile) {
      set((s) => ({
        ...showPanelPage(target, onFile.data, s, movedBy),
        panelLoading: onFile.fresh ? null : "refreshing",
      }));
    } else {
      // Nothing to show yet, but the click still lands somewhere visible: on
      // a narrow screen the panel's tab comes forward now, with the loading
      // bar running over the page being left.
      set({
        activePanel: "right",
        panelBadge: false,
        panelLoading: "navigating",
      });
    }

    const result = await fetchPanelPayload(url, "high");
    if (nav !== panelNavSeq) return;
    if (result.status === "ok") {
      set((s) =>
        onFile && samePanelPayload(onFile.data, result.data)
          ? { panelLoading: null }
          : {
              ...showPanelPage(target, result.data, s, movedBy),
              panelLoading: null,
            },
      );
      return;
    }
    if (result.status === "gone" && onFile) {
      // Shown from its copy, but it no longer exists: put back the page that
      // was there, as if the click had never landed.
      set({ ...before, panelMovedBy: "url", panelLoading: null });
      return;
    }
    // Couldn't be loaded. With a copy on screen that copy stays; without one
    // the panel stays where it was.
    set({ panelLoading: null });
  },

  replaceViewedApplication(next) {
    set((s) =>
      s.viewedApplication?.jobId === next.jobId
        ? { viewedApplication: next }
        : {},
    );
  },

  // One discovery checkbox. Persists immediately and repaints from the server's
  // copy — it decides nothing until Hank's commit_discovery, so this is free to
  // fire on every click.
  async markSuggestion(suggestionId, mark) {
    if (get().impersonateSessionId) return;
    try {
      const res = await fetch("/api/discovery/edit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ suggestionId, mark }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as DiscoveryListView;
      set((s) => ({
        viewedDiscovery: data,
        pendingPanelEdits: {
          ...s.pendingPanelEdits,
          discovery: data.pendingCount,
        },
      }));
    } catch {
      // ignore
    }
  },

  async editShortlistBoard(scope, jobId, verdict, reason) {
    if (get().impersonateSessionId) return;
    // A commit is mid-flight: its stance clear would silently race this write.
    // The panel disables the marks on the same flag; this is the backstop.
    if (get().boardSettling) return;
    try {
      const res = await fetch(`${shortlistBoardApi(scope)}/edit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobId,
          verdict,
          ...(reason ? { reason } : {}),
        }),
      });
      if (!res.ok) return;
      const data = (await res.json()) as ShortlistBoardView;
      // It counts the VIEWED board; edits parked on another board still
      // relay, they just aren't in this number.
      set((s) => ({
        pendingPanelEdits: {
          ...s.pendingPanelEdits,
          "shortlist-board": data.pendingCount,
        },
        ...(s.viewedBoard &&
        boardScopeKey(s.viewedBoard.scope) === boardScopeKey(scope)
          ? { viewedBoard: data }
          : {}),
        // The mark can come from the role's own page, where the board payload
        // isn't what's on screen. The user just chose this verdict and the
        // server took it, so it IS the live stance — no need to dig it back out
        // of the board response.
        ...(s.viewedJob?.id === jobId && s.viewedJob.board
          ? {
              viewedJob: {
                ...s.viewedJob,
                board: {
                  ...s.viewedJob.board,
                  verdict: VERDICT_OF_STANCE[verdict],
                },
              },
            }
          : {}),
      }));
    } catch {
      // ignore — the board re-derives from the server on the next refresh
    }
  },

  setBoardSettling(settling) {
    set({ boardSettling: settling });
  },

  // Throw away every unsent board mark. This is a real undo, not a "skip this
  // message": leaving marks parked for a later send is exactly the hidden
  // behaviour the chip exists to remove, and it stops the user cleanly changing
  // the subject after a round of marking.
  async discardPanelEdits(panel) {
    if (get().impersonateSessionId) return;
    try {
      const res = await fetch("/api/panel-edits/discard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ panel }),
      });
      if (!res.ok) return;
      set((s) => ({
        pendingPanelEdits: { ...s.pendingPanelEdits, [panel]: 0 },
      }));
      // Repaint whatever this surface is drawing from the server's copy — the
      // marks on screen are the ones that just went away. Only the panel in
      // view needs repainting; the others reload when they're next opened.
      await get().refreshViewedEntities();
    } catch {
      // ignore — every panel re-derives from the server on the next refresh
    }
  },

  patchViewedJobInteraction(jobId, patch) {
    set((s) => {
      if (!s.viewedJob || s.viewedJob.id !== jobId) return {};
      return {
        viewedJob: {
          ...s.viewedJob,
          jobInteraction: { ...s.viewedJob.jobInteraction, ...patch },
        },
      };
    });
  },

  replaceViewedJob(jobId, next) {
    set((s) => (s.viewedJob?.id === jobId ? { viewedJob: next } : {}));
  },

  async newChat() {
    if (get().impersonateSessionId) return;
    try {
      const res = await fetch("/api/session/new", { method: "POST" });
      if (!res.ok) return;
      // Invalidate in-flight /api/session snapshots — one fetched before the
      // reset would resurrect the old session's messages when it lands.
      turnEpoch++;
      for (const ctrl of uploadAborts.values()) ctrl.abort();
      uploadAborts.clear();
      set({
        ...endPanelLoad(),
        messages: [],
        // Any run being tracked belonged to the old session; the poll tick
        // sees the flag false and stops on its own.
        serverRunActive: false,
        // So did anything queued for it.
        queuedMessages: [],
        viewedCompany: null,
        viewedJob: null,
        viewedOpportunity: null,
        viewedBoard: null,
        viewedApplication: null,
        viewedDiscovery: null,
        pendingPanelEdits: {
          "shortlist-board": 0,
          discovery: 0,
          application: 0,
        },
        panelMode: "dashboard",
        panelMovedBy: "user",
        documentsNav: { subPage: "index", expandedArtifacts: [] },
        activePanel: "chat",
        panelBadge: false,
        pendingAttachments: [],
      });
    } catch {
      // ignore — UI stays as-is
    }
  },

  async send(text: string) {
    // Admin view-session mode is read-only — refuse before any UI / fetch
    // side effects fire. The /api/chat server route also returns 403, but
    // catching it here keeps the chat history clean of error bubbles.
    if (get().impersonateSessionId) return;
    // A turn is already streaming — don't silently drop this send. Hold it and
    // send it when the current turn finishes (see the finally below). This is
    // what makes a widget-button click land mid-stream instead of no-op'ing.
    // Last write wins (one slot). Typed messages never come here mid-run: the
    // composer queues them into the run instead (queueMessage).
    if (get().streaming) {
      set({ deferredSend: { text } });
      return;
    }
    const pending = get().pendingAttachments;
    // Still uploading? Refuse to send; the UI disables Send while uploads are
    // in flight, so this is defensive.
    if (pending.some((p) => p.status === "uploading")) return;
    const uploadedIds = pending
      .filter((p) => p.status === "uploaded" && p.attachmentId)
      .map((p) => p.attachmentId as string);
    const uploadedViews: AttachmentView[] = pending
      .filter((p) => p.status === "uploaded" && p.attachmentId)
      .map((p) => ({
        attachmentId: p.attachmentId as string,
        fileName: p.fileName,
        mediaKind: "", // unknown client-side; rehydrated on next refetch
      }));
    const trimmed = text.trim();
    // Unsent panel changes are CONTENT: sending with an empty composer is how
    // the user hands a batch of them over. The server derives the authoritative
    // relay from the DB — these views only paint the bubble's chips without
    // waiting for the end-of-turn refetch, so a surface missing here costs a
    // chip, never the edit itself.
    const pendingViews: PanelEditView[] = [];
    const board = get().viewedBoard;
    if (board && board.pendingCount > 0) {
      pendingViews.push(
        ...board.tiers
          .flatMap((t) => t.rows)
          .filter((r) => r.pending)
          .map((r) => ({
            title: r.title,
            companyName:
              r.company?.name ??
              (board.scope.kind === "company" ? board.scope.companyName : null),
            verdict: r.verdict ?? "UNDECIDED",
          })),
      );
    }
    const discovery = get().viewedDiscovery;
    if (discovery && discovery.pendingCount > 0) {
      pendingViews.push(
        ...discovery.rows
          .filter((r) => r.pending)
          .map((r) => ({
            title: r.name,
            companyName: null,
            verdict: r.checked ? "add" : "pass",
          })),
      );
    }
    const application = get().viewedApplication;
    if (application && application.pendingCount > 0) {
      pendingViews.push(
        ...application.items
          .filter((i) => i.pending)
          .map((i) => ({
            title: i.label,
            companyName: application.companyName,
            verdict: i.change ?? "edited",
          })),
      );
    }
    if (!trimmed && uploadedIds.length === 0 && pendingViews.length === 0) {
      return;
    }

    const userId = crypto.randomUUID();
    // The bubble the turn opens in, before the server has named a row of its own.
    // A `message_start` moves the target from here onward (see applyEvent); this
    // one is left empty in that case and stops painting the moment the turn ends,
    // having served as the "…" placeholder while the first row was being built.
    const assistantId = crypto.randomUUID();
    let currentAssistantId = assistantId;
    const stopController = new AbortController();

    // A new turn begins: invalidate any /api/session snapshot still in flight
    // (see turnEpoch) so it can't clobber the optimistic pair below.
    turnEpoch++;

    set((s) => ({
      streaming: true,
      // A fresh send supersedes any prior "connection dropped" notice.
      streamInterrupted: false,
      stopController,
      pendingAttachments: [],
      // Panel changes made since the last message relay with THIS one (the
      // server snapshots them into the persisted user row at append time), so
      // every composer chip clears now. The persisted bubble shows them after
      // the end-of-turn refetch.
      pendingPanelEdits: {
        "shortlist-board": 0,
        discovery: 0,
        application: 0,
      },
      messages: [
        ...s.messages,
        {
          id: userId,
          role: "user",
          segments: trimmed ? [{ kind: "text", text: trimmed }] : [],
          ...(uploadedViews.length > 0 ? { attachments: uploadedViews } : {}),
          ...(pendingViews.length > 0 ? { panelEdits: pendingViews } : {}),
        },
        { id: assistantId, role: "assistant", segments: [] },
      ],
    }));

    // Set when the stream ends abnormally (drop / background / transport
    // throw). Declared out here so the catch + finally can see it. The finally
    // reconciles from the DB — the turn's real progress is persisted
    // server-side regardless of what the live stream delivered.
    let abnormalEnd = false;
    // Set when the server refused this send because the previous run is still
    // draining (ALREADY_STREAMING). The finally hands the deferred send to the
    // drain poll (see armRunActivePoll) instead of retrying on a timer — a
    // timed re-flush of a re-queued widget marker turns into a refuse→requeue→
    // resend loop against the still-draining run (which can hold the session
    // for minutes).
    let rejectedAlreadyStreaming = false;
    // The user pressed Stop on this turn — the server said `stopped`, or Stop's
    // fallback aborted the fetch. Either way nothing waiting may go out on its
    // own (see returnQueuedMessagesToComposer).
    let stoppedByUser = false;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: trimmed,
          attachmentIds: uploadedIds.length > 0 ? uploadedIds : undefined,
          // Send the browser's IANA zone so Hank logs event times (interviews,
          // calls) at the right instant instead of midnight UTC. Guarded for
          // non-browser/SSR; the server falls back to UTC if absent.
          clientTimeZone:
            typeof Intl !== "undefined"
              ? Intl.DateTimeFormat().resolvedOptions().timeZone
              : undefined,
          // What the right panel is showing — its address is the URL path
          // (PanelUrlSync keeps them in step), so Hank can resolve "this one".
          panelPath:
            typeof window !== "undefined"
              ? window.location.pathname
              : undefined,
        }),
        signal: stopController.signal,
      });
      if (!res.ok || !res.body) {
        appendAssistantText(set, assistantId, `\n\n[error: ${res.status}]`);
        reportClientEvent({
          source: "chat_error",
          severity: "error",
          summary:
            "The user's message failed to start a reply — the server returned an error and they saw an error in the chat.",
          context: { code: String(res.status) },
        });
        return;
      }

      // Track whether the stream ended cleanly. A normal turn ends with a
      // `done` (or `stopped`/`error`) event; if the loop exits without one, the
      // SSE connection dropped mid-reply and the user saw the chat go silent.
      let sawTerminal = false;
      let lastToolName: string | undefined;
      let sinceTask = 0;
      for await (const ev of readSSE(res)) {
        if (++sinceTask > MAX_EVENTS_PER_TASK) {
          sinceTask = 0;
          await nextTask();
        }
        // A `done`/`stopped`/`error` event is a clean terminal — including the
        // ALREADY_STREAMING refusal below. Track BEFORE that early `continue`
        // so a clean refusal isn't misread as a mid-stream disconnect.
        if (
          ev.type === "done" ||
          ev.type === "stopped" ||
          ev.type === "error"
        ) {
          sawTerminal = true;
        }
        if (ev.type === "stopped") stoppedByUser = true;
        if (ev.type === "tool_use_start") {
          lastToolName = ev.name;
          // Freeze the board the moment a commit starts, whichever path
          // started it — a mark made while the commit runs is silently raced
          // by its stance clear.
          if (
            ev.name === "commit_shortlist" ||
            ev.name === "commit_job_search"
          ) {
            set({ boardSettling: true });
          }
        }
        // Server refused to start a second runUserMessage on the same
        // session because one is already in flight (see the ALREADY_STREAMING
        // guard in src/server/agent/runtime/runUserMessage.ts). Nothing was
        // persisted DB-side, so drop the optimistic user+assistant pair and
        // bounce the typed text back into the composer for the user to
        // resend after the current turn settles. Skip the apiKey-blocker /
        // `[error: …]` paths in applyEvent — neither matches this transient
        // case.
        if (ev.type === "error" && ev.code === "ALREADY_STREAMING") {
          // A concurrent run beat us to it. Nothing was persisted DB-side, so
          // drop the optimistic pair. For a WIDGET submission, the "text" is the
          // raw `<!--widget-response:…-->` marker — bouncing that into the
          // composer would paint the marker as if the user typed it. Re-queue it
          // instead so it fires once the in-flight turn ends (the widget stays
          // visible). For a typed message, restore the text to the composer.
          rejectedAlreadyStreaming = true;
          const isWidgetMarker = trimmed.startsWith("<!--widget-response:");
          set((s) => ({
            messages: s.messages.filter(
              (m) => m.id !== userId && m.id !== assistantId,
            ),
            ...(isWidgetMarker
              ? { deferredSend: { text } }
              : { restoreComposerText: trimmed }),
          }));
          continue;
        }
        // The account's free usage has run out, and the server refused the
        // message before writing anything. Same shape as the refusal above —
        // drop the optimistic pair, hand typed text back — except this one
        // doesn't clear on its own, so it raises the blocker too.
        if (ev.type === "error" && ev.code === "SERVER_KEY_BUDGET_SPENT") {
          const isWidgetMarker = trimmed.startsWith("<!--widget-response:");
          set((s) => ({
            apiKeyBlocker: "budget_spent" as const,
            messages: s.messages.filter(
              (m) => m.id !== userId && m.id !== assistantId,
            ),
            ...(isWidgetMarker ? {} : { restoreComposerText: trimmed }),
          }));
          continue;
        }
        currentAssistantId = applyEvent(set, currentAssistantId, ev);
      }
      if (!sawTerminal) {
        // SSE dropped before the terminal event — most often a backgrounded
        // tab / suspended PWA. Don't leave a silently-truncated bubble: mark
        // interrupted (soft "catching up…" notice) and let the finally pull
        // the real, persisted state.
        abnormalEnd = true;
        reportClientEvent({
          source: "sse_disconnect",
          summary: lastToolName
            ? "The connection dropped while I was still working on a task — my last update may not have reached the user."
            : "The chat connection dropped mid-reply — my last message may not have reached the user.",
          context: lastToolName ? { toolName: lastToolName } : undefined,
        });
      }
    } catch (err) {
      // Hard abort: server has already persisted the partial turn (with
      // stoppedByUser=true). Pull the canonical state instead of echoing
      // an [error: AbortError] string into the bubble.
      if (err instanceof DOMException && err.name === "AbortError") {
        // Only Stop aborts this fetch (its fallback for a run that never sent
        // the terminal).
        stoppedByUser = true;
        try {
          await get().refetchSession();
        } catch {
          // refetchSession swallows its own errors; nothing else to do.
        }
        return;
      }
      // The connection died, or the page failed to show an event. (What went
      // wrong on the server arrives in-band as an SSE `error` event instead.)
      // Both are repaired the same way: don't paint a scary `[error: …]` bubble;
      // mark interrupted and reconcile from the DB in the finally. The turn's
      // progress is persisted server-side regardless. The report carries the
      // error itself, since only that tells the two apart.
      abnormalEnd = true;
      reportClientEvent({
        source: "chat_error",
        severity: "error",
        summary:
          "The reply stopped showing partway through — recovering the turn's state from the server.",
        context: {
          code: "exception",
          error: truncate(
            err instanceof Error ? `${err.name}: ${err.message}` : String(err),
            300,
          ),
        },
      });
    } finally {
      set({
        streaming: false,
        stopController: null,
        // The commit (if one ran) is over either way — the end-of-turn refetch
        // repaints the board in whatever state it landed.
        boardSettling: false,
        // Surface the soft "connection dropped — catching up…" notice; the
        // reconcile below (and the return-to-app listeners) clear it once the
        // real state loads.
        ...(abnormalEnd ? { streamInterrupted: true } : {}),
      });
      // Now that streaming is false, pull the canonical state so a dropped /
      // backgrounded stream's real (persisted) progress replaces the partial
      // optimistic bubble — no manual refresh needed.
      if (abnormalEnd) get().reconcileFromServer();
      if (stoppedByUser) returnQueuedMessagesToComposer();
      // Whatever waited on this run — a deferred click, typed messages the run
      // never took — goes out once a refetch says nothing is running
      // (refetchSession → flushAfterRun), and not off what this stream showed: a
      // message the run delivered after the stream dropped is visible only in
      // the transcript. The reconcile above is that refetch for a dropped stream.
      // A refused send (ALREADY_STREAMING) goes the same way, and its refetch's
      // `runActive` arms the drain poll + "Hank is still working" notice, whose
      // completion path sends it when the run ends — never a blind retry on a
      // timer, which loops refuse→requeue→resend for as long as the run drains.
      const st = get();
      if (
        !abnormalEnd &&
        (rejectedAlreadyStreaming ||
          st.deferredSend !== null ||
          st.queuedMessages.length > 0)
      ) {
        void st.refetchSession();
      }
    }
  },

  async queueMessage(text: string) {
    if (get().impersonateSessionId) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const queueId = crypto.randomUUID();
    set((s) => ({
      queuedMessages: [
        ...s.queuedMessages,
        { queueId, text: trimmed, status: "sending", messageId: null },
      ],
    }));
    let messageId: string | null = null;
    try {
      const res = await fetch("/api/chat/queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          queueId,
          message: trimmed,
          // Where the panel is NOW, which is what "this one" means in it.
          panelPath:
            typeof window !== "undefined"
              ? window.location.pathname
              : undefined,
        }),
      });
      const body = res.ok
        ? ((await res.json().catch(() => null)) as {
            queued?: boolean;
            messageId?: string;
          } | null)
        : null;
      if (body?.queued && body.messageId) messageId = body.messageId;
    } catch {
      // Nothing took it: it goes out as a message of its own.
    }
    // Already gone if the run delivered it before this answer came back (the
    // announcement found it by queueId) or Stop handed it back.
    set((s) => ({
      queuedMessages: s.queuedMessages.map((m) =>
        m.queueId !== queueId
          ? m
          : messageId
            ? { ...m, status: "queued" as const, messageId }
            : { ...m, status: "held" as const },
      ),
    }));
    // The run it was meant for may have ended while this was on its way; a
    // refetch says whether anything is still running, and sends it if not.
    if (!get().streaming) void get().refetchSession();
  },

  async unqueueMessage(queueId: string) {
    const item = get().queuedMessages.find((m) => m.queueId === queueId);
    if (!item || item.status === "sending") return;
    if (item.status === "queued" && item.messageId) {
      const res = await fetch(
        `/api/chat/queue?messageId=${encodeURIComponent(item.messageId)}`,
        { method: "DELETE" },
      ).catch(() => null);
      const body = res?.ok
        ? ((await res.json().catch(() => null)) as {
            withdrawn?: boolean;
          } | null)
        : null;
      // Too late — the run already took it, and its delivery moves it into the
      // chat.
      if (!body?.withdrawn) return;
    }
    set((s) => ({
      queuedMessages: s.queuedMessages.filter((m) => m.queueId !== queueId),
      restoreComposerText: item.text,
    }));
  },

  async stop() {
    const s = get();
    if (!s.streaming) return;
    reportClientEvent({
      source: "stop",
      severity: "info",
      summary: "The user clicked Stop to interrupt this reply.",
    });
    // One press = stop everything AND always hand control back to the user. The
    // stop endpoint aborts the run server-side; the runner then degrades to the
    // partial and streams a terminal stopped+done, which we keep reading to
    // render cleanly (no reconcile flash). But we must NOT depend on that
    // terminal arriving: a wedged run (a hung DB call, a loop that never checks
    // the abort signal) may never send it, and the 15s server keepalive keeps
    // the no-bytes watchdog from ever firing — the exact trap where the spinner
    // hung forever and Stop did nothing. Two guarantees close it:
    //   • If the endpoint can't help (no active run / non-OK), unstick now.
    //   • Otherwise arm a short grace timer; if we're still streaming after it,
    //     abort the local fetch so the send() catch → reconcile pulls the
    //     persisted state. This is an internal safety net, not a second press.
    const controllerAtStop = s.stopController;
    // Abort the fetch this Stop targeted — but only if that turn is still the
    // live one (a fast terminal, or a new turn the user started, must be spared).
    const recoverLocally = () => {
      const cur = get();
      if (cur.streaming && cur.stopController === controllerAtStop) {
        controllerAtStop?.abort();
      }
    };
    let serverAck = false;
    try {
      const res = await fetch("/api/chat/stop", { method: "POST" });
      const body = (await res.json().catch(() => null)) as {
        stopped?: boolean;
      } | null;
      serverAck = res.ok && body?.stopped === true;
    } catch {
      serverAck = false;
    }
    if (!serverAck) {
      // No run for the server to abort (already finished/cleared) or the POST
      // errored — the client is stuck on a stream that won't terminate. Recover
      // immediately; the run (if any) is done, so reconcile pulls full state.
      recoverLocally();
      return;
    }
    // Server is aborting the run. It normally streams the terminal within a
    // beat; if it doesn't (wedged run), force local recovery so the UI can never
    // be trapped in `streaming`.
    setTimeout(recoverLocally, STOP_TERMINAL_GRACE_MS);
  },
}));

// Every page the panel holds goes on file as it changes — an edit the user
// made, a repaint after one of Hank's tools, a page Hank put up — and the
// address of the page on screen is filed against it, for Back and Forward.
useChatStore.subscribe((s, prev) => {
  if (samePanelPages(s, prev)) return;
  for (const { target, payload } of heldPanelPages(s)) {
    if (payload === panelPayloadIn(prev, target)) continue;
    rememberPanelPayload(
      withImpersonate(panelTargetApi(target), s.impersonateSessionId),
      payload,
    );
  }
  const shown = heldPanelPages(s).find(
    ({ target }) => target.mode === s.panelMode,
  );
  const path = panelUrl(s);
  if (shown && path !== null) rememberPanelPath(path, shown.target);
});

// ── The panel's pages ────────────────────────────────────────────────────
// One page per payload slot, addressed the way panelLink and the cache
// address it (panelCache.ts).

function samePanelPages(a: State, b: State): boolean {
  return (
    a.panelMode === b.panelMode &&
    a.viewedCompany === b.viewedCompany &&
    a.viewedJob === b.viewedJob &&
    a.viewedOpportunity === b.viewedOpportunity &&
    a.viewedApplication === b.viewedApplication &&
    a.viewedBoard === b.viewedBoard &&
    a.viewedDiscovery === b.viewedDiscovery
  );
}

// Every slot holding a page, whether or not it's the one on screen.
function heldPanelPages(s: State): { target: PanelTarget; payload: unknown }[] {
  const pages: { target: PanelTarget; payload: unknown }[] = [];
  if (s.viewedCompany)
    pages.push({
      target: { mode: "company-context", companyId: s.viewedCompany.id },
      payload: s.viewedCompany,
    });
  if (s.viewedJob)
    pages.push({
      target: { mode: "job-detail", jobId: s.viewedJob.id },
      payload: s.viewedJob,
    });
  if (s.viewedOpportunity)
    pages.push({
      target: {
        mode: "opportunity-detail",
        opportunityId: s.viewedOpportunity.id,
      },
      payload: s.viewedOpportunity,
    });
  if (s.viewedApplication)
    pages.push({
      target: { mode: "application", jobId: s.viewedApplication.jobId },
      payload: s.viewedApplication,
    });
  if (s.viewedBoard)
    pages.push({
      target: { mode: "shortlist-board", scope: s.viewedBoard.scope },
      payload: s.viewedBoard,
    });
  if (s.viewedDiscovery)
    pages.push({ target: { mode: "discovery" }, payload: s.viewedDiscovery });
  return pages;
}

// Whatever the target's slot holds, whichever page that is.
function panelPayloadIn(s: State, target: PanelTarget): unknown {
  switch (target.mode) {
    case "company-context":
      return s.viewedCompany;
    case "job-detail":
      return s.viewedJob;
    case "opportunity-detail":
      return s.viewedOpportunity;
    case "application":
      return s.viewedApplication;
    case "shortlist-board":
      return s.viewedBoard;
    case "discovery":
      return s.viewedDiscovery;
  }
}

// Whether the target's slot still holds that page.
function holdsPanelPage(s: State, target: PanelTarget): boolean {
  switch (target.mode) {
    case "company-context":
      return s.viewedCompany?.id === target.companyId;
    case "job-detail":
      return s.viewedJob?.id === target.jobId;
    case "opportunity-detail":
      return s.viewedOpportunity?.id === target.opportunityId;
    case "application":
      return s.viewedApplication?.jobId === target.jobId;
    case "shortlist-board":
      return (
        s.viewedBoard !== null &&
        boardScopeKey(s.viewedBoard.scope) === boardScopeKey(target.scope)
      );
    // One open list per user, so whatever is held is this one.
    case "discovery":
      return s.viewedDiscovery !== null;
  }
}

// The fields a page's payload lands in. The payload is JSON off the endpoint
// the target names, so the target says its type.
function panelPayloadPatch(
  target: PanelTarget,
  data: unknown,
  s: State,
): Partial<State> {
  switch (target.mode) {
    case "company-context":
      return { viewedCompany: data as PanelPayloads["company-context"] };
    case "job-detail":
      return { viewedJob: data as PanelPayloads["job-detail"] };
    case "opportunity-detail":
      return { viewedOpportunity: data as PanelPayloads["opportunity-detail"] };
    case "application": {
      const application = data as PanelPayloads["application"];
      return {
        viewedApplication: application,
        pendingPanelEdits: {
          ...s.pendingPanelEdits,
          application: application.pendingCount,
        },
      };
    }
    case "shortlist-board": {
      const board = data as PanelPayloads["shortlist-board"];
      return {
        viewedBoard: board,
        pendingPanelEdits: {
          ...s.pendingPanelEdits,
          "shortlist-board": board.pendingCount,
        },
      };
    }
    case "discovery": {
      const discovery = data as PanelPayloads["discovery"];
      return {
        viewedDiscovery: discovery,
        pendingPanelEdits: {
          ...s.pendingPanelEdits,
          discovery: discovery.pendingCount,
        },
      };
    }
  }
}

// A page put on screen because someone asked for it: its payload, its mode,
// and the panel showing — naming a page is asking to see it, so a stowed panel
// opens and a narrow screen brings the panel's tab forward.
function showPanelPage(
  target: PanelTarget,
  data: unknown,
  s: State,
  movedBy: "user" | "url",
): Partial<State> {
  return {
    ...panelPayloadPatch(target, data, s),
    panelMode: target.mode,
    panelMovedBy: movedBy,
    rightCollapsed: false,
    activePanel: "right",
    panelBadge: false,
  };
}

// What a page that turned out to be gone puts back.
function panelStateOf(s: State) {
  return {
    panelMode: s.panelMode,
    viewedCompany: s.viewedCompany,
    viewedJob: s.viewedJob,
    viewedOpportunity: s.viewedOpportunity,
    viewedApplication: s.viewedApplication,
    viewedBoard: s.viewedBoard,
    viewedDiscovery: s.viewedDiscovery,
    pendingPanelEdits: s.pendingPanelEdits,
    rightCollapsed: s.rightCollapsed,
    activePanel: s.activePanel,
  };
}

function updateAssistantSegments(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  fn: (segments: Segment[]) => Segment[],
) {
  set((s) => ({
    messages: s.messages.map((m) =>
      m.id === assistantId ? { ...m, segments: fn(m.segments) } : m,
    ),
  }));
}

// Append a text delta into the right segment list. When parentToolUseId is
// set the text routes into the matching tool's children (concatenating with
// the last text segment there if any); else into the top-level message.
function appendAssistantText(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  delta: string,
  parentToolUseId?: string,
) {
  updateAssistantSegments(set, assistantId, (segments) =>
    parentToolUseId
      ? patchToolChildren(segments, parentToolUseId, (children) =>
          mergeTextDelta(children, delta),
        )
      : mergeTextDelta(segments, delta),
  );
}

// Append the "this run failed" segment to the streaming assistant message.
// Its own segment rather than `[error: …]` spliced into the assistant's prose:
// the raw detail is operator text (a Prisma code, a stack) that shouldn't read
// as something Hank said, and a segment is what the persisted `run_error` block
// reconciles back into. Idempotent on the same detail so a live paint followed
// by a reconcile can't stack two copies.
function appendAssistantError(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  detail: string,
) {
  updateAssistantSegments(set, assistantId, (segments) =>
    segments.some((s) => s.kind === "error" && s.detail === detail)
      ? segments
      : [...segments, { kind: "error", detail }],
  );
}

// Append a UI-only status line (e.g. "Running shortlist over 15 jobs") to
// the streaming assistant message. Each event creates a separate segment so
// adjacent statuses stack visually rather than concatenating like text.
function appendAssistantStatus(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  text: string,
) {
  updateAssistantSegments(set, assistantId, (segments) => [
    ...segments,
    { kind: "status", text },
  ]);
}

// Append a pipeline widget segment (next_job_picker etc.). One widget per
// segment; PipelineWidgetSlot reads the latest widget out of message history.
function appendAssistantWidget(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  segment: WidgetSegment,
) {
  updateAssistantSegments(set, assistantId, (segments) => [
    ...segments,
    segment,
  ]);
}

// Walk segments to find a ToolSegment whose id matches parentToolUseId
// (recursively through children); replace its `children` with patcher's
// output. Returns the same array reference shape (immutable update where
// the parent path changes).
function patchToolChildren(
  segments: Segment[],
  parentToolUseId: string,
  patch: (children: Segment[]) => Segment[],
): Segment[] {
  let changed = false;
  const next = segments.map((seg) => {
    if (seg.kind !== "tool") return seg;
    if (seg.id === parentToolUseId) {
      changed = true;
      return {
        ...seg,
        children: patch(seg.children ?? []),
      };
    }
    if (!seg.children) return seg;
    const nestedNext = patchToolChildren(seg.children, parentToolUseId, patch);
    if (nestedNext !== seg.children) {
      changed = true;
      return { ...seg, children: nestedNext };
    }
    return seg;
  });
  return changed ? next : segments;
}

function mergeTextDelta(segments: Segment[], delta: string): Segment[] {
  const last = segments[segments.length - 1];
  if (last && last.kind === "text") {
    return [
      ...segments.slice(0, -1),
      { kind: "text", text: last.text + delta },
    ];
  }
  return [...segments, { kind: "text", text: delta }];
}

// Update a ToolSegment by id, walking children recursively. If
// parentToolUseId is set, scopes the lookup to descendants of that tool —
// keeps lookup unambiguous when the same toolUseId appears nowhere else but
// also makes nested routing explicit. When parentToolUseId is absent,
// matches the first occurrence found (top-level).
function mapAssistantTool(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  toolId: string,
  fn: (t: ToolSegment) => ToolSegment,
  parentToolUseId?: string,
) {
  updateAssistantSegments(set, assistantId, (segments) =>
    parentToolUseId
      ? patchToolChildren(segments, parentToolUseId, (children) =>
          mapToolInTree(children, toolId, fn),
        )
      : mapToolInTree(segments, toolId, fn),
  );
}

function mapToolInTree(
  segments: Segment[],
  toolId: string,
  fn: (t: ToolSegment) => ToolSegment,
): Segment[] {
  let changed = false;
  const next = segments.map((seg) => {
    if (seg.kind !== "tool") return seg;
    if (seg.id === toolId) {
      changed = true;
      return fn(seg);
    }
    if (!seg.children) return seg;
    const nestedNext = mapToolInTree(seg.children, toolId, fn);
    if (nestedNext !== seg.children) {
      changed = true;
      return { ...seg, children: nestedNext };
    }
    return seg;
  });
  return changed ? next : segments;
}

// Upsert a ToolSegment by id. If a segment with this id already exists in
// the target scope, update its name/input (preserving status/result/children
// — those come from later events). Otherwise append. Upsert matters because
// the main loop emits tool_use_start twice for non-hidden tools: once mid-
// stream with `input: {}`, once post-stream with the real input.
function appendToolStart(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  segment: ToolSegment,
  parentToolUseId?: string,
) {
  updateAssistantSegments(set, assistantId, (segments) =>
    parentToolUseId
      ? patchToolChildren(segments, parentToolUseId, (children) =>
          upsertToolSegment(children, segment),
        )
      : upsertToolSegment(segments, segment),
  );
}

function upsertToolSegment(segments: Segment[], next: ToolSegment): Segment[] {
  const idx = segments.findIndex((s) => s.kind === "tool" && s.id === next.id);
  if (idx < 0) return [...segments, next];
  const existing = segments[idx] as ToolSegment;
  const merged: ToolSegment = {
    ...existing,
    name: next.name,
    input: next.input,
  };
  return [...segments.slice(0, idx), merged, ...segments.slice(idx + 1)];
}

// Debounced mid-turn refresh of dashboard + currently-viewed entity payloads.
// Called when a `tool_use_complete` arrives with `affectsViewedState: true`.
// Coalesces rapid sequential triggers (e.g. a flurry of status updates
// calls) into a single /api/dashboard hit. Cleared on the `done` handler so
// the end-of-turn refresh isn't double-fired on top of a pending debounce.
const VIEWED_STATE_DEBOUNCE_MS = 300;
let viewedStateRefreshTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleViewedStateRefresh() {
  if (viewedStateRefreshTimer !== null) clearTimeout(viewedStateRefreshTimer);
  viewedStateRefreshTimer = setTimeout(() => {
    viewedStateRefreshTimer = null;
    const s = useChatStore.getState();
    void s.refetchDashboard();
    void s.refreshViewedEntities();
  }, VIEWED_STATE_DEBOUNCE_MS);
}
function cancelPendingViewedStateRefresh() {
  if (viewedStateRefreshTimer !== null) {
    clearTimeout(viewedStateRefreshTimer);
    viewedStateRefreshTimer = null;
  }
}

// Apply one streamed event to `assistantId`'s bubble, and return the bubble the
// NEXT event belongs to — normally the same one, but a `message_start` moves it.
//
// A run writes several assistant ChatMessage rows (each narrated line is its own
// row, as is each Hank turn), so painting the whole run into one bubble meant the
// end-of-turn reconcile — which loads those rows — visibly re-cut the
// conversation the moment it finished. The server names each row's id as it opens
// it; following that here is what makes the reconcile a no-op.
function applyEvent(
  set: (fn: (s: State) => Partial<State>) => void,
  assistantId: string,
  ev: LoopEvent,
): string {
  switch (ev.type) {
    case "message_start":
      // First event of a new row. Open an empty bubble under the server's id so
      // the segments below land in it and the reconcile recognises it. Nothing
      // renders yet: an empty assistant bubble only paints while it's the last
      // one and the turn is still streaming (the "…" placeholder).
      set((s) =>
        s.messages.some((m) => m.id === ev.messageId)
          ? {}
          : {
              messages: [
                ...s.messages,
                { id: ev.messageId, role: "assistant", segments: [] },
              ],
            },
      );
      return ev.messageId;
    case "queued_message_delivered":
      // The run wrote a message the user queued into the conversation, here:
      // the bubble leaves the composer and lands after what streamed so far, and
      // the next row's `message_start` opens below it.
      set((s) => ({
        queuedMessages: s.queuedMessages.filter(
          (m) => m.queueId !== ev.queueId,
        ),
        messages: s.messages.some((m) => m.id === ev.messageId)
          ? s.messages
          : [
              ...s.messages,
              {
                id: ev.messageId,
                role: "user",
                segments: [{ kind: "text", text: ev.text }],
              },
            ],
      }));
      // Any unsent panel marks rode in with it — the composer's chips settle.
      scheduleViewedStateRefresh();
      break;
    case "text":
      appendAssistantText(set, assistantId, ev.text, ev.parentToolUseId);
      break;
    case "tool_use_start":
      appendToolStart(
        set,
        assistantId,
        {
          kind: "tool",
          id: ev.toolUseId,
          name: ev.name,
          input: ev.input,
          status: "pending",
        },
        ev.parentToolUseId,
      );
      break;
    case "tool_use_progress":
      mapAssistantTool(
        set,
        assistantId,
        ev.toolUseId,
        (t) => ({ ...t, progressLabel: ev.label }),
        ev.parentToolUseId,
      );
      break;
    case "tool_use_complete":
      mapAssistantTool(
        set,
        assistantId,
        ev.toolUseId,
        (t) => ({
          ...t,
          status: ev.error ? "error" : "done",
          result: ev.result,
          progressLabel: undefined,
        }),
        ev.parentToolUseId,
      );
      // Schedule a debounced mid-turn refresh of the dashboard + currently-
      // viewed entity payloads when the server flags the tool as having
      // changed user-visible state. The flag is set by runAgentTurn
      // (src/server/platform/agent/runAgentTurn.ts) from each tool's
      // `affectsViewedState` metadata; sub-agent tools also propagate it
      // through the trace bridge, so we don't gate on parentToolUseId.
      if (ev.affectsViewedState) {
        scheduleViewedStateRefresh();
      }
      break;
    case "pipeline_status":
      // Append a status segment to the current assistant message. Distinct
      // from regular text — rendered as a chip/divider here. On replay the
      // server renders the matching pipeline_status block to plain text for
      // the LLM (loadSessionMessages), so Hank remembers the narration.
      appendAssistantStatus(set, assistantId, ev.text);
      break;
    case "pipeline_widget":
      // Append a widget segment to the current assistant message. The
      // PipelineWidgetSlot reads the latest widget segment from message
      // history; on refresh, the segment re-loads from the persisted
      // pipeline_widget content block. Triggers the same viewed-state
      // refresh as a state-mutating tool.
      appendAssistantWidget(set, assistantId, {
        kind: "widget",
        toolUseId: ev.toolUseId,
        widgetKind: ev.kind,
        payload: ev.payload,
      });
      scheduleViewedStateRefresh();
      break;
    case "refresh_viewed_state":
      // A deterministic pipeline step just wrote user-visible state mid-run
      // (e.g. persisted a drafted cover letter, enriched the next company in a
      // batch). Refetch the dashboard + viewed entity now instead of waiting
      // for the end-of-turn `done`. Debounced, so a loop emitting one per item
      // collapses into a single refetch.
      scheduleViewedStateRefresh();
      break;
    case "ui": {
      const inner = ev.event;
      if (inner.type === "show") {
        // Presentational panel switch from a show_* tool (or pipeline dispatch):
        // sync viewed* so the panel follows the entity Hank surfaced. Focus is
        // ephemeral — showing an entity is a view change, nothing sticky.
        set((s) => ({
          viewedCompany: inner.company,
          viewedJob: inner.job,
          viewedOpportunity: inner.opportunity,
          viewedBoard: inner.board ?? null,
          viewedApplication: inner.application ?? null,
          viewedDiscovery: inner.discovery ?? null,
          pendingPanelEdits: {
            "shortlist-board":
              inner.board?.pendingCount ??
              s.pendingPanelEdits["shortlist-board"],
            discovery:
              inner.discovery?.pendingCount ?? s.pendingPanelEdits.discovery,
            application:
              inner.application?.pendingCount ??
              s.pendingPanelEdits.application,
          },
          // Mid-turn change while the user is on the chat tab → badge the
          // right tab so they know there's something to look at. The end-of-
          // turn `done` handler decides whether to auto-flip.
          panelBadge: s.activePanel === "chat" ? true : s.panelBadge,
          // Hank moving the panel isn't the user navigating, so the URL is
          // rewritten rather than pushed — Back walks the user's own trail.
          panelMovedBy: "agent" as const,
        }));
      } else if (inner.type === "panel_mode") {
        set((s) => ({
          panelMode: inner.mode,
          panelMovedBy: "agent" as const,
          panelBadge: s.activePanel === "chat" ? true : s.panelBadge,
          // Wide viewport: a collapsed right panel hides whatever Hank just
          // surfaced. Expand on agent-driven panel changes so the user sees
          // the new mode. The user's own collapse-toggle re-collapses freely.
          rightCollapsed: false,
        }));
      }
      break;
    }
    case "error":
      if (
        ev.code === "NO_ANTHROPIC_KEY" ||
        ev.code === "NO_DEEPSEEK_KEY" ||
        ev.code === "INVALID_ANTHROPIC_KEY" ||
        ev.code === "ANTHROPIC_NO_CREDIT" ||
        ev.code === "INVALID_DEEPSEEK_KEY" ||
        ev.code === "DEEPSEEK_NO_CREDIT"
      ) {
        const reason: ApiKeyBlockerReason =
          ev.code === "NO_ANTHROPIC_KEY"
            ? "missing"
            : ev.code === "NO_DEEPSEEK_KEY"
              ? "missing_deepseek"
              : ev.code === "INVALID_ANTHROPIC_KEY"
                ? "invalid"
                : ev.code === "ANTHROPIC_NO_CREDIT"
                  ? "no_credit"
                  : ev.code === "INVALID_DEEPSEEK_KEY"
                    ? "invalid_deepseek"
                    : "deepseek_no_credit";
        // Drop the empty pre-created assistant shell so the chat doesn't show
        // an orphan blank bubble after the user fixes the key. Partial turns
        // (when some text already streamed before the error) stay intact.
        set((s) => ({
          apiKeyBlocker: reason,
          messages: s.messages.filter(
            (m) =>
              !(
                m.id === assistantId &&
                m.role === "assistant" &&
                m.segments.length === 0
              ),
          ),
        }));
        reportClientEvent({
          source: "modal",
          summary:
            "The user hit a blocker about their API key or account credit and had to resolve it before this message could go through.",
          context: { reason },
        });
      } else {
        appendAssistantError(set, assistantId, ev.message);
        reportClientEvent({
          source: "chat_error",
          severity: "error",
          summary:
            "An error interrupted the reply — the user saw an error notice in the chat instead of a normal response.",
          context: {
            code: ev.code ?? "stream_error",
            errorMessage: ev.message,
          },
        });
      }
      break;
    case "stopped":
      // Mark the live assistant message as stopped so the "Stopped by user"
      // pill renders immediately. refetchSession on done/AbortError pulls the
      // canonical row state — this is the optimistic update for the soft-stop
      // path where the SSE keeps streaming (we don't auto-abort the fetch).
      set((s) => ({
        messages: s.messages.map((m) =>
          m.id === assistantId ? { ...m, stoppedByUser: true } : m,
        ),
      }));
      break;
    case "done":
      // End of agent turn. If the right panel changed during this turn and
      // the user stayed on the chat tab the whole time, flip them over so
      // they see the result. Mid-turn we only badged; here we commit.
      set((s) =>
        s.panelBadge && s.activePanel === "chat"
          ? { activePanel: "right", panelBadge: false }
          : {},
      );
      // JobInteractions / events may have changed — refresh dashboard + focused
      // entity state. refetchSession only touches viewed* if it currently
      // matches focus, so the user's chosen view is preserved.
      // refreshViewedEntities catches the other case: user is browsing a
      // company/job that *isn't* the agent's focus (e.g. user is on Perplexity
      // while the agent just updated something at Dust, or vice versa), so
      // the panel still reflects the latest DB state. Cancel any pending
      // debounce so we don't double-fire on top of this end-of-turn refresh.
      cancelPendingViewedStateRefresh();
      void useChatStore.getState().refetchDashboard();
      void useChatStore.getState().refetchSession();
      void useChatStore.getState().refreshViewedEntities();
      break;
  }
  return assistantId;
}

// Watchdog on the SSE reader. The server writes a `: keepalive` comment every
// 15s even during long silent phases, so a healthy connection always delivers
// bytes well inside this window. When nothing arrives, the socket died without
// the client noticing (half-open TCP after a network flip / OS-suspended tab)
// and reader.read() would hang forever — leaving `streaming: true`, the
// composer locked, and every reconcile skipped by its streaming guard until a
// manual refresh. Bail out instead: the caller's `sawTerminal` check then
// treats it as a dropped stream and reconciles from the DB.
const SSE_READ_TIMEOUT_MS = 45_000;

// How many events to apply before letting the page catch up. Each one renders the
// chat synchronously, and a burst of them (a fast reply, a tab waking up) is
// otherwise one unbroken chain of updates: React gives up on a chain of 50 and
// throws into whichever `set` came next, which ends the reply.
const MAX_EVENTS_PER_TASK = 20;

// After Stop, how long to wait for the server's terminal stopped+done before
// forcing local recovery (abort the fetch → reconcile). Long enough for the
// normal abort→persist→emit path (~1s) so a healthy Stop still renders the clean
// terminal without a reconcile flash; short enough that a wedged run doesn't
// trap the UI. See chatStore.stop().
const STOP_TERMINAL_GRACE_MS = 5_000;

async function* readSSE(response: Response): AsyncGenerator<LoopEvent> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = reader.read();
    // eslint-disable-next-line no-await-in-loop -- reading the next SSE chunk — there is no next chunk until this one arrives
    const result = await Promise.race([
      read,
      new Promise<"timeout">((resolve) => {
        timer = setTimeout(() => resolve("timeout"), SSE_READ_TIMEOUT_MS);
      }),
    ]).finally(() => clearTimeout(timer));
    if (result === "timeout") {
      // Silence the raced-out read so a late rejection isn't unhandled, and
      // release the connection. cancel() is fire-and-forget — on a dead
      // socket it may itself never settle.
      read.catch(() => {});
      void reader.cancel().catch(() => {});
      return;
    }
    const { done, value } = result;
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const data = line.slice(6).trim();
      if (!data) continue;
      try {
        yield JSON.parse(data) as LoopEvent;
      } catch {
        // ignore malformed lines
      }
    }
  }
}

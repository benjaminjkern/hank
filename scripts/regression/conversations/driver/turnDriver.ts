// Drive ONE user-perceived turn through Hank IN-PROCESS via runUserMessage
// (the exact function /api/chat invokes), collecting the LoopEvent stream and
// reconstructing the VISIBLE surface a real user would see: assistant
// markdown, deterministic status lines, collapsed tool-chip names, the active
// widget (rendered to text), and what the right panel shows.
//
// runUserMessage resolves when the run is over — after its terminal `done`, or
// right after one of the two top-level guard errors (NO_ANTHROPIC_KEY /
// ALREADY_STREAMING), which say no `done` at all. Its finally clears the active
// run either way, so the next turn never trips the ALREADY_STREAMING guard.

import { runUserMessage } from "@/server/agent/runtime/runUserMessage";
import {
  decodeContinuation,
  sayTo,
  type Continuation,
} from "@/server/contracts";
import { stripFocusRefTokens } from "@/shared/focusRefToken";
import type { WidgetKind } from "@/shared/widgetKinds";

import {
  afterUiEvent,
  describePanel,
  panelPathOf,
  type PanelState,
} from "./panelState";
import { buildRenderedWidget, type RenderedWidget } from "./widgetRender";

export type VisibleTurn = {
  assistantText: string;
  statusLines: string[];
  toolChips: string[];
  widget: { kind: WidgetKind; rendered: RenderedWidget | null } | null;
  // The right panel after this turn, as text.
  panelText: string;
  // Where the panel ended up — the next turn starts from here.
  panel: PanelState;
  error: { message: string; code?: string } | null;
  stopped: boolean;
  // Diagnostic: every event type seen, in order. Not shown to the persona.
  eventTrace: string[];
};

export async function driveTurn(args: {
  userId: string;
  sessionId: string;
  userMessage: string;
  // The panel as the previous turn left it: what the user is looking at when
  // they send this.
  panel: PanelState;
  signal: AbortSignal;
}): Promise<VisibleTurn> {
  const textParts: string[] = [];
  const statusLines: string[] = [];
  const toolChips: string[] = [];
  const seenTools = new Set<string>();
  const eventTrace: string[] = [];
  let widgetEvent: { kind: WidgetKind; payload: unknown } | null = null;
  let panel = args.panel;
  let error: { message: string; code?: string } | null = null;
  let stopped = false;
  // A new chat row, or a status line or widget between two pieces of text, is
  // a visible break on screen. Text said back to back inside one row is not:
  // the app joins it as one block, so it is joined here too.
  let breakBeforeText = false;

  // Mirror the /api/chat route's outer catch: a thrown pipeline error becomes a
  // visible error event (so the persona can see + halt on it), not a hard crash
  // of the harness.
  let continuation: Continuation | undefined;
  let unfinished: Continuation | null = null;
  const run = () =>
    runUserMessage({
      userId: args.userId,
      userMessage: continuation ? "" : args.userMessage,
      continuation,
      panelPath: panelPathOf(args.panel),
      signal: args.signal,
      sessionIdOverride: args.sessionId,
      say: sayTo((ev) => {
        eventTrace.push(ev.type);
        switch (ev.type) {
          case "message_start":
            breakBeforeText = true;
            break;
          case "text":
            // Sub-agent trace text carries parentToolUseId — the user never
            // sees it inline. Only top-level assistant text is visible.
            if (ev.parentToolUseId) break;
            if (breakBeforeText && textParts.length > 0) textParts.push("\n\n");
            breakBeforeText = false;
            textParts.push(ev.text);
            break;
          case "tool_use_start":
            // Collapsed chip: top-level tools only, distinct names.
            if (!ev.parentToolUseId && !seenTools.has(ev.name)) {
              seenTools.add(ev.name);
              toolChips.push(ev.name);
            }
            break;
          case "pipeline_status":
            // A chip in the line reads as its label on screen.
            statusLines.push(stripFocusRefTokens(ev.text));
            breakBeforeText = true;
            break;
          case "pipeline_widget":
            // Last widget in the turn wins — a turn can replace one it already
            // put up (a status line, then the picker under it).
            widgetEvent = { kind: ev.kind, payload: ev.payload };
            breakBeforeText = true;
            break;
          case "ui":
            panel = afterUiEvent(panel, ev.event);
            break;
          case "stopped":
            stopped = true;
            break;
          case "error":
            error = { message: ev.message, code: ev.code };
            break;
          case "continues":
            unfinished = decodeContinuation(ev.continuation);
            break;
          // tool_use_progress, tool_use_complete, done: not part of the visible
          // text reconstruction.
          default:
            break;
        }
      }),
    });
  try {
    await run();
    // As the app does: work that outlasts one run is one turn over several.
    while (unfinished) {
      continuation = unfinished;
      unfinished = null;
      await run();
    }
  } catch (err) {
    eventTrace.push("THROW");
    error = {
      message: err instanceof Error ? err.message : String(err),
      code: "PIPELINE_THROW",
    };
  }
  return await finalize();

  async function finalizeInner(): Promise<VisibleTurn> {
    const panelText = await describePanel(args.userId, panel);
    const rendered = widgetEvent
      ? buildRenderedWidget(widgetEvent.kind, widgetEvent.payload)
      : null;
    return {
      // A chip in the text reads as its label on screen.
      assistantText: stripFocusRefTokens(textParts.join("")).trim(),
      statusLines,
      toolChips,
      widget: widgetEvent ? { kind: widgetEvent.kind, rendered } : null,
      panelText,
      panel,
      error,
      stopped,
      eventTrace,
    };
  }
  // Small indirection so the early `return finalize()` calls read cleanly.
  function finalize(): Promise<VisibleTurn> {
    return finalizeInner();
  }
}

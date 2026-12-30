"use client";

import { useState, useRef, type KeyboardEvent, type ChangeEvent } from "react";

import { useChatStore } from "@/client/chatStore";
import { NEGOTIATION_PANELS, type NegotiationPanel } from "@/shared/panelMode";

import { DropOverlay } from "../DropOverlay";

import { BackgroundRunStrip } from "./BackgroundRunStrip";
import { BudgetSpentNotice } from "./BudgetSpentNotice";
import { ChatHero } from "./ChatHero";
import { ComposerInputBar } from "./ComposerInputBar";
import { Composer, Root, Spacer } from "./layoutStyles";
import { MessageList } from "./MessageList";
import { PanelEditChips } from "./PanelEditChips";
import { PendingAttachmentChips } from "./PendingAttachmentChips";
import { QueuedMessageChips } from "./QueuedMessageChips";
import { RunNotice } from "./RunNotice";
import { useChatScroll } from "./useChatScroll";
import { useComposerText } from "./useComposerText";
import {
  continueListAtCaret,
  useComposerTextarea,
} from "./useComposerTextarea";
import { useFileDragDrop } from "./useFileDragDrop";
import { useHopHankDance } from "./useHopHankDance";
import { useWidgetOverlayHeight } from "./useWidgetOverlayHeight";

export function ChatPanel() {
  const messages = useChatStore((s) => s.messages);
  const hasMoreMessages = useChatStore((s) => s.hasMoreMessages);
  const loadingOlder = useChatStore((s) => s.loadingOlder);
  const loadOlderMessages = useChatStore((s) => s.loadOlderMessages);
  const streaming = useChatStore((s) => s.streaming);
  const streamInterrupted = useChatStore((s) => s.streamInterrupted);
  const serverRunActive = useChatStore((s) => s.serverRunActive);
  const backgroundRuns = useChatStore((s) => s.backgroundRuns);
  const stopBackgroundRun = useChatStore((s) => s.stopBackgroundRun);
  const stop = useChatStore((s) => s.stop);
  const send = useChatStore((s) => s.send);
  const queueMessage = useChatStore((s) => s.queueMessage);
  const unqueueMessage = useChatStore((s) => s.unqueueMessage);
  const queuedMessages = useChatStore((s) => s.queuedMessages);
  const pendingAttachments = useChatStore((s) => s.pendingAttachments);
  const pendingPanelEdits = useChatStore((s) => s.pendingPanelEdits);
  // Both halves of the chip come from the same payload fetch, so a stale name
  // beside a live count isn't reachable: `newChat` is the only thing that drops
  // a viewed payload, and it zeroes the counts in the same set().
  const boardScope = useChatStore((s) => {
    const scope = s.viewedBoard?.scope;
    if (!scope) return null;
    return scope.kind === "company" ? scope.companyName : "Role search";
  });
  // The role AND the company: a job title alone ("Senior Software Engineer") is
  // the one thing on this screen that doesn't identify anything.
  const applicationScope = useChatStore((s) =>
    s.viewedApplication
      ? `${s.viewedApplication.jobTitle} @ ${s.viewedApplication.companyName}`
      : null,
  );
  const panelScope: Record<NegotiationPanel, string | null> = {
    "shortlist-board": boardScope,
    application: applicationScope,
    // The discovery list is every company the last search proposed — there is
    // no one subject to name.
    discovery: null,
  };
  const discardPanelEdits = useChatStore((s) => s.discardPanelEdits);
  // Which chip has its × armed. One at a time is enough — arming is a transient
  // gesture aimed at a specific chip. It disarms once that surface's count
  // reaches zero (sent, or discarded), so the chip a later edit brings back
  // starts out unarmed.
  const [discarding, setDiscarding] = useState<NegotiationPanel | null>(null);
  if (discarding !== null && pendingPanelEdits[discarding] === 0) {
    setDiscarding(null);
  }
  const pendingPanelTotal = NEGOTIATION_PANELS.reduce(
    (n, panel) => n + pendingPanelEdits[panel],
    0,
  );
  const stageFiles = useChatStore((s) => s.stageFiles);
  const removePending = useChatStore((s) => s.removePending);
  const activePanel = useChatStore((s) => s.activePanel);
  // The blocker is the canonical "can the user chat?" signal — while it's set
  // the composer disables (defense in depth where the modal's backdrop already
  // intercepts clicks), or gives way to the notice below when free usage has
  // run out. Reading from store rather than a server-rendered prop means
  // dismissing the modal after a successful key save unblocks the composer on
  // the same tick, no page refresh required.
  const apiKeyBlocker = useChatStore((s) => s.apiKeyBlocker);
  // Admin view-session mode is read-only — composer disabled, no Send / Stop /
  // upload paths. Same gate covers the chip widget below.
  const readOnly = useChatStore((s) => s.impersonateSessionId !== null);
  const canChat = apiKeyBlocker === null && !readOnly;

  const [text, setText] = useComposerText();
  const { dragDepth, onDragEnter, onDragOver, onDragLeave, onDrop } =
    useFileDragDrop(stageFiles);
  const { animIndex, animTick, pickNextAnim } = useHopHankDance();
  const {
    scrollRef,
    showScrollToBottom,
    setShowScrollToBottom,
    pinnedToBottomRef,
    scrollToBottom,
    onScroll,
  } = useChatScroll({
    messages,
    activePanel,
    hasMoreMessages,
    loadingOlder,
    loadOlderMessages,
  });
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useComposerTextarea(text);

  const anyUploading = pendingAttachments.some((p) => p.status === "uploading");
  const anyUploaded = pendingAttachments.some((p) => p.status === "uploaded");
  // A run is going, whether or not this tab is reading its stream. What's typed
  // now is queued into it (Hank reads it at his next step) rather than sent as a
  // message of its own — so only typed text, which is all a run can take.
  const runGoing = streaming || serverRunActive;
  // Panel changes are sendable on their own — that's how the user hands a batch
  // of them to Hank without typing anything, on any of the three surfaces.
  const canSend =
    canChat &&
    !anyUploading &&
    (runGoing
      ? Boolean(text.trim())
      : Boolean(text.trim()) || anyUploaded || pendingPanelTotal > 0);

  function submit() {
    if (!canSend) return;
    const t = text.trim();
    setText("");
    if (runGoing) {
      void queueMessage(t);
      return;
    }
    // Sending implies "I want to see the response" — snap back even if the
    // user had scrolled up while composing.
    pinnedToBottomRef.current = true;
    setShowScrollToBottom(false);
    void send(t);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter") return;
    if (!e.shiftKey) {
      e.preventDefault();
      submit();
      return;
    }
    if (!e.nativeEvent.isComposing && continueListAtCaret(e.currentTarget)) {
      e.preventDefault();
    }
  }

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    stageFiles(Array.from(files));
    e.target.value = "";
  }

  const isEmpty = messages.length === 0;

  const { widgetHeight, widgetSlotRef } = useWidgetOverlayHeight(isEmpty);

  return (
    <Root
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {isEmpty && <Spacer key="spacer-top" />}
      {isEmpty && <ChatHero key="hero" />}
      {!isEmpty && (
        <MessageList
          key="messages"
          messages={messages}
          streaming={streaming}
          runGoing={runGoing}
          loadingOlder={loadingOlder}
          scrollRef={scrollRef}
          onScroll={onScroll}
          showScrollToBottom={showScrollToBottom}
          scrollToBottom={scrollToBottom}
          widgetHeight={widgetHeight}
          widgetSlotRef={widgetSlotRef}
        />
      )}
      <RunNotice
        serverRunActive={serverRunActive}
        streamInterrupted={streamInterrupted}
        streaming={streaming}
      />
      <Composer key="composer" $centered={isEmpty}>
        <BackgroundRunStrip
          backgroundRuns={backgroundRuns}
          stopBackgroundRun={stopBackgroundRun}
          readOnly={readOnly}
        />
        {apiKeyBlocker === "budget_spent" && !readOnly ? (
          <BudgetSpentNotice />
        ) : (
          <>
            <PanelEditChips
              pendingPanelEdits={pendingPanelEdits}
              panelScope={panelScope}
              discarding={discarding}
              setDiscarding={setDiscarding}
              discardPanelEdits={discardPanelEdits}
            />
            <PendingAttachmentChips
              pendingAttachments={pendingAttachments}
              removePending={removePending}
            />
            <QueuedMessageChips
              queuedMessages={queuedMessages}
              unqueueMessage={unqueueMessage}
            />
            <ComposerInputBar
              fileRef={fileRef}
              onFile={onFile}
              inputRef={inputRef}
              text={text}
              setText={setText}
              onKey={onKey}
              submit={submit}
              stop={stop}
              streaming={streaming}
              canChat={canChat}
              canSend={canSend}
              readOnly={readOnly}
              anyUploading={anyUploading}
              hasPendingAttachments={pendingAttachments.length > 0}
              animIndex={animIndex}
              animTick={animTick}
              pickNextAnim={pickNextAnim}
            />
          </>
        )}
      </Composer>
      {isEmpty && <Spacer key="spacer-bottom" />}
      {dragDepth > 0 && <DropOverlay />}
    </Root>
  );
}

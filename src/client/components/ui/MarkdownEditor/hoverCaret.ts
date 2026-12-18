// A faint caret that follows the mouse over a document nobody is typing in,
// drawn where a click would put the real one. It's the editor saying "this is
// text you can edit" before anyone has clicked.
//
// It's an overlay beside the document, never a node or decoration in it, so it
// can't disturb the text, the selection or what gets saved. MarkdownEditor
// styles it (`[data-hover-caret]`).

import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";

import type { EditorView } from "@tiptap/pm/view";

function hoverCaretPlugin() {
  let caret: HTMLElement | null = null;
  let pointer: { left: number; top: number } | null = null;
  let frame = 0;

  const hide = () => {
    pointer = null;
    if (caret) caret.style.opacity = "0";
  };
  // As a DOM-event handler: hide, and leave the event to the editor.
  const hideAndPass = () => {
    hide();
    return false;
  };

  const draw = (view: EditorView) => {
    frame = 0;
    const frameOfReference = caret?.offsetParent;
    if (!caret || !frameOfReference || !pointer || view.isDestroyed) return;
    const hit = view.posAtCoords(pointer);
    if (!hit) {
      hide();
      return;
    }

    // Where a line wraps, one position is both the end of a line and the start
    // of the next; take whichever of the two the mouse is actually on.
    const { top: pointerTop } = pointer;
    const sides = [view.coordsAtPos(hit.pos, 1), view.coordsAtPos(hit.pos, -1)];
    const at =
      sides.find((s) => pointerTop >= s.top && pointerTop <= s.bottom) ??
      sides[0];

    const origin = frameOfReference.getBoundingClientRect();
    caret.style.transform = `translate(${at.left - origin.left - 1}px, ${at.top - origin.top}px)`;
    caret.style.height = `${at.bottom - at.top}px`;
    caret.style.opacity = "1";
  };

  return new Plugin({
    view(view) {
      caret = document.createElement("span");
      caret.setAttribute("data-hover-caret", "");
      caret.setAttribute("aria-hidden", "true");
      view.dom.parentElement?.appendChild(caret);
      // The page moving under a still mouse leaves the caret pointing at text
      // the mouse is no longer over.
      window.addEventListener("scroll", hide, { capture: true, passive: true });
      return {
        destroy() {
          window.removeEventListener("scroll", hide, { capture: true });
          if (frame) cancelAnimationFrame(frame);
          caret?.remove();
          caret = null;
        },
      };
    },
    props: {
      handleDOMEvents: {
        pointermove(view, event) {
          // Only for a mouse that isn't mid-drag, over a document with no
          // caret of its own: once someone is typing, they know.
          if (
            event.pointerType !== "mouse" ||
            event.buttons !== 0 ||
            !view.editable ||
            view.hasFocus()
          ) {
            hide();
            return false;
          }
          pointer = { left: event.clientX, top: event.clientY };
          frame ||= requestAnimationFrame(() => draw(view));
          return false;
        },
        pointerleave: hideAndPass,
        pointerdown: hideAndPass,
        focus: hideAndPass,
      },
    },
  });
}

export const HoverCaret = Extension.create({
  name: "hoverCaret",
  addProseMirrorPlugins() {
    return [hoverCaretPlugin()];
  },
});

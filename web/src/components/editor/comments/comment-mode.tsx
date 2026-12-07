"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { BlockNoteEditor } from "@blocknote/core";
import { CommentsExtension } from "@blocknote/core/comments";
import { ShowSelectionExtension } from "@blocknote/core/extensions";
import { FloatingComposer, useExtension, useExtensionState } from "@blocknote/react";
import { Button } from "@/components/ui/button";
import { applyTap, EMPTY_PICK, wordRangeAt, type DocRange, type PickStep } from "./tap-select";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEditor = BlockNoteEditor<any, any, any>;

type EditorView = NonNullable<AnyEditor["prosemirrorView"]>;

const SHOW_SELECTION_KEY = "comment-mode";
const TAP_SLOP_PX = 6;

const HINTS: Record<PickStep, string> = {
  start: "Tap the first word",
  end: "Tap the last word, or comment on this one",
  picked: "Tap a word to pick again",
};

function selectInEditor(editor: AnyEditor, target: DocRange | number) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (editor as any)._tiptapEditor.commands.setTextSelection(target);
}

function collapseSelection(editor: AnyEditor) {
  selectInEditor(editor, editor.prosemirrorState.selection.to);
}

function isDestroyed(editor: AnyEditor): boolean {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (editor as any)._tiptapEditor.isDestroyed;
}

function tapHitsWord(view: EditorView, word: DocRange, x: number, y: number): boolean {
  const start = view.domAtPos(word.from);
  const end = view.domAtPos(word.to);
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return Array.from(range.getClientRects()).some(
    (rect) =>
      x >= rect.left - TAP_SLOP_PX &&
      x <= rect.right + TAP_SLOP_PX &&
      y >= rect.top &&
      y <= rect.bottom,
  );
}

interface CommentModeControllerProps {
  editor: AnyEditor;
  surfaceRef: RefObject<HTMLElement | null>;
}

export function CommentModeController({ editor, surfaceRef }: CommentModeControllerProps) {
  const comments = useExtension(CommentsExtension, { editor });
  const pendingComment = useExtensionState(CommentsExtension, {
    editor,
    selector: (state) => state.pendingComment,
  });
  const [step, setStep] = useState<PickStep>("start");
  const pickRef = useRef(EMPTY_PICK);

  const clearPick = useCallback(() => {
    pickRef.current = EMPTY_PICK;
    setStep(EMPTY_PICK.step);
    collapseSelection(editor);
  }, [editor]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;

    const showSelection = editor.getExtension(ShowSelectionExtension);
    showSelection?.showSelection(true, SHOW_SELECTION_KEY);

    const editorViewFor = (event: Event): EditorView | null => {
      const view = editor.prosemirrorView;
      if (!view || !(event.target instanceof Node) || !view.dom.contains(event.target)) return null;
      return view;
    };
    const swallowPointer = (event: MouseEvent) => {
      if (!editorViewFor(event)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const onTap = (event: MouseEvent) => {
      const view = editorViewFor(event);
      if (!view) return;
      event.preventDefault();
      event.stopPropagation();
      if (comments.store.state.pendingComment) return;

      const { clientX: x, clientY: y } = event;
      const hit = view.posAtCoords({ left: x, top: y });
      const word = hit ? wordRangeAt(view.state.doc, hit.pos) : null;
      if (!word || !tapHitsWord(view, word, x, y)) return;

      const { next, selection } = applyTap(pickRef.current, word);
      selectInEditor(editor, selection);
      pickRef.current = next;
      setStep(next.step);
    };
    const blockNativeMenu = (event: Event) => event.preventDefault();

    surface.addEventListener("mousedown", swallowPointer, true);
    surface.addEventListener("click", onTap, true);
    surface.addEventListener("contextmenu", blockNativeMenu, true);
    return () => {
      surface.removeEventListener("mousedown", swallowPointer, true);
      surface.removeEventListener("click", onTap, true);
      surface.removeEventListener("contextmenu", blockNativeMenu, true);
      if (isDestroyed(editor)) return;
      comments.stopPendingComment();
      showSelection?.showSelection(false, SHOW_SELECTION_KEY);
      collapseSelection(editor);
    };
  }, [editor, comments, surfaceRef]);

  useEffect(
    () =>
      comments.store.subscribe(({ prevVal, currentVal }) => {
        if (prevVal.pendingComment && !currentVal.pendingComment) clearPick();
      }),
    [comments, clearPick],
  );

  if (pendingComment) {
    return <NewCommentPanel onCancel={() => comments.stopPendingComment()} />;
  }

  const hasPick = step !== "start";
  return (
    <div className="absolute inset-x-0 bottom-0 z-30 flex items-center gap-2 border-t border-border bg-background p-2 pr-16 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
      <p role="status" className="min-w-0 flex-1 text-sm text-muted-foreground">
        {HINTS[step]}
      </p>
      <Button variant="outline" className="h-11" disabled={!hasPick} onClick={clearPick}>
        Clear
      </Button>
      <Button className="h-11" disabled={!hasPick} onClick={() => comments.startPendingComment()}>
        Comment
      </Button>
    </div>
  );
}

function NewCommentPanel({ onCancel }: { onCancel: () => void }) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>('[contenteditable="true"]')?.focus();
  }, []);

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="New comment"
      onKeyDownCapture={(event) => {
        if (event.key === "Escape") onCancel();
      }}
      className="absolute inset-x-0 bottom-0 z-30 max-h-[70%] overflow-y-auto border-t border-border bg-background p-3 pb-[calc(4.5rem+env(safe-area-inset-bottom))] shadow-lg [&_.bn-comment-actions_.bn-button]:h-10 [&_.bn-comment-actions_.bn-button]:px-4"
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-medium">New comment</span>
        <Button variant="ghost" className="h-11" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <FloatingComposer />
    </div>
  );
}

import React, { useState, useRef, useCallback, useEffect } from "react";
import ReactDOM from "react-dom";
import { Sparkles, X, Check, RefreshCw, StopCircle, ChevronDown, Search, BookCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { rpc, onAiChunk } from "../../rpc";
import {
  buildInlineEditMessages,
  protectedRewritePreview,
  removeDiscouragedPunctuation,
  type InlineEditDocumentContext,
  type InlineEditWorkflow,
  type ProtectedSelection,
} from "./ai-inline-edit-protection";
import { resolveInlineEditResponse } from "../../../shared/ai-text-segments";
import { selectionHasCitations } from "../../ai/check-citations";

// ── Types ───────────────────────────────────────────────────────────────────

export interface SelectionSnapshot {
  /** ProseMirror positions — used for the final replaceWith dispatch */
  from: number;
  to: number;
  selectedText: string;
  /** Lossless ProseMirror Slice plus markers that the AI is forbidden to alter. */
  protection: ProtectedSelection;
  /** Complete document text surrounding the selection, used as read-only context. */
  documentContext: InlineEditDocumentContext;
  /** Viewport coords of the selection's bounding rect */
  top: number;
  bottom: number;
  left: number;
}

interface AIInlineEditPanelProps {
  projectPath?: string;
  snapshot: SelectionSnapshot;
  model: string;
  onAccept: (snapshot: SelectionSnapshot, newText: string) => string | null;
  onSuggest: (snapshot: SelectionSnapshot, newText: string, label: string) => string | null;
  onDeepen: (snapshot: SelectionSnapshot) => void;
  onValidate: (snapshot: SelectionSnapshot) => void;
  onFindCitation: (snapshot: SelectionSnapshot) => void;
  onCheckCitations: (snapshot: SelectionSnapshot) => void;
  onClose: () => void;
}

// ── Constants ───────────────────────────────────────────────────────────────

const PANEL_WIDTH = 440;
const PANEL_HEIGHT_EST = 290; // used only for flip-above logic
const PANEL_MARGIN = 8;

export const ACADEMIC_IMPROVE_PROMPT =
  "Polish the selected passage as clear, coherent academic prose while considering the complete document. Preserve the author's meaning, terminology, disciplinary voice, and degree of certainty. Improve style, precision, transitions, and logical flow. Check the passage against the rest of the document for internal contradictions, inconsistent terminology, scope, or claims. If the document makes the intended resolution clear, revise the selected passage accordingly; otherwise make the tension or uncertainty explicit without inventing facts, evidence, or citations.";

const QUICK_ACTIONS = [
  {
    label: "Improve",
    prompt: ACADEMIC_IMPROVE_PROMPT,
    workflow: "academic-improve" as const satisfies InlineEditWorkflow,
  },
];

const TRANSLATE_LANGS = [
  { label: "Korean",   prompt: "Translate to Korean" },
  { label: "English",  prompt: "Translate to English" },
  { label: "Japanese", prompt: "Translate to Japanese" },
  { label: "Chinese",  prompt: "Translate to Chinese" },
  { label: "Spanish",  prompt: "Translate to Spanish" },
  { label: "French",   prompt: "Translate to French" },
  { label: "German",   prompt: "Translate to German" },
];

// ── Component ────────────────────────────────────────────────────────────────

export function AIInlineEditPanel({
  projectPath,
  snapshot,
  model,
  onAccept,
  onSuggest,
  onDeepen,
  onValidate,
  onFindCitation,
  onCheckCitations,
  onClose,
}: AIInlineEditPanelProps) {
  const hasCitations = selectionHasCitations(snapshot.protection);
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState("");
  /** Characters received so far; the JSON answer is only shown once complete. */
  const [received, setReceived] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [translateOpen, setTranslateOpen] = useState(false);
  const activeRef = useRef(false);
  const accumulatedRef = useRef("");
  const workflowRef = useRef<InlineEditWorkflow>("general");
  const streamFailedRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const translateRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startY: number; startTop: number; startLeft: number } | null>(null);

  const getPanelWidth = useCallback(
    () => Math.min(PANEL_WIDTH, Math.max(280, window.innerWidth - PANEL_MARGIN * 2)),
    []
  );

  const clampPosition = useCallback(
    (next: { top: number; left: number }) => {
      const panelWidth = getPanelWidth();
      return {
        top: Math.max(PANEL_MARGIN, Math.min(next.top, window.innerHeight - 80)),
        left: Math.max(PANEL_MARGIN, Math.min(next.left, window.innerWidth - panelWidth - PANEL_MARGIN)),
      };
    },
    [getPanelWidth]
  );

  const getInitialPosition = useCallback(() => {
    const wouldOverflowBottom =
      snapshot.bottom + PANEL_MARGIN + PANEL_HEIGHT_EST > window.innerHeight;
    const nextTop = wouldOverflowBottom
      ? Math.max(PANEL_MARGIN, snapshot.top - PANEL_HEIGHT_EST - PANEL_MARGIN)
      : snapshot.bottom + PANEL_MARGIN;
    const nextLeft = Math.min(snapshot.left, window.innerWidth - getPanelWidth() - PANEL_MARGIN);
    return clampPosition({ top: nextTop, left: nextLeft });
  }, [clampPosition, getPanelWidth, snapshot.bottom, snapshot.left, snapshot.top]);

  const [position, setPosition] = useState(getInitialPosition);

  // Close translate dropdown on outside click
  useEffect(() => {
    if (!translateOpen) return;
    const handler = (e: MouseEvent) => {
      if (!translateRef.current?.contains(e.target as Node)) setTranslateOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [translateOpen]);

  // Auto-focus the input when the panel opens
  useEffect(() => {
    setTimeout(() => inputRef.current?.focus(), 30);
  }, []);

  useEffect(() => {
    setPosition(getInitialPosition());
  }, [getInitialPosition]);

  useEffect(() => {
    const handleResize = () => {
      setPosition((pos) => clampPosition(pos));
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [clampPosition]);

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startTop: position.top,
      startLeft: position.left,
    };

    const handleMove = (moveEvent: MouseEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      setPosition(clampPosition({
        top: drag.startTop + moveEvent.clientY - drag.startY,
        left: drag.startLeft + moveEvent.clientX - drag.startX,
      }));
    };

    const handleEnd = () => {
      dragRef.current = null;
      window.removeEventListener("mousemove", handleMove);
      window.removeEventListener("mouseup", handleEnd);
    };

    window.addEventListener("mousemove", handleMove);
    window.addEventListener("mouseup", handleEnd);
  }, [clampPosition, position.left, position.top]);

  // Close on Escape globally
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  // Cancel any in-flight stream when the panel unmounts.
  useEffect(() => {
    return () => {
      if (activeRef.current) {
        activeRef.current = false;
        rpc.abortAiStream().catch(() => {});
      }
    };
  }, []);

  // Subscribe to aiChunk messages while the panel is mounted. Chunks that
  // arrive while `activeRef.current === false` are stale (post-stop) and ignored.
  useEffect(() => {
    return onAiChunk((content, done) => {
      if (!activeRef.current) return;
      if (done) {
        setLoading(false);
        activeRef.current = false;
        if (streamFailedRef.current) return;
        // The model returns plain-text segments; rebuild the annotated passage around the protected markers.
        // Clean punctuation here too, so the previewed result is what Accept applies.
        let revised = "";
        try {
          revised = accumulatedRef.current.trim()
            ? removeDiscouragedPunctuation(resolveInlineEditResponse(accumulatedRef.current, snapshot.protection), snapshot.protection.punctuation)
            : "";
        } catch (err) {
          setError((err as Error).message);
          return;
        }
        if (!revised) {
          setError("AI가 수정안을 반환하지 않았습니다. 다시 실행해 주세요.");
          return;
        }
        setResult(revised);
        if (workflowRef.current === "academic-improve") {
          const suggestionError = onSuggest(snapshot, revised, "Improve");
          if (suggestionError) setError(suggestionError);
        }
        return;
      }
      if (content.startsWith("\n\n❌ ")) {
        streamFailedRef.current = true;
        setError(content.replace(/^\n\n❌\s*/, ""));
        return;
      }
      if (content) {
        accumulatedRef.current += content;
        setReceived(accumulatedRef.current.length);
      }
    });
  }, [onSuggest, snapshot]);

  const run = useCallback(
    async (instruction: string, workflow: InlineEditWorkflow = "general") => {
      if (!instruction.trim()) return;
      setResult("");
      setError("");
      setReceived(0);
      setLoading(true);
      accumulatedRef.current = "";
      workflowRef.current = workflow;
      streamFailedRef.current = false;
      activeRef.current = true;

      try {
        const messages = buildInlineEditMessages(
          instruction,
          snapshot.protection,
          snapshot.documentContext,
          workflow
        );
        await rpc.generateTextStream(
          model,
          [
            { role: "system", content: messages.system },
            { role: "user", content: messages.user },
          ],
          false,
          projectPath,
          snapshot.protection.punctuation
        );
      } catch (err) {
        setError((err as Error).message);
        setLoading(false);
        activeRef.current = false;
      }
    },
    [model, snapshot.documentContext, snapshot.protection, projectPath]
  );

  const handleAccept = () => {
    if (!result) return;
    const acceptError = workflowRef.current === "academic-improve"
      ? onSuggest(snapshot, result, "Improve")
      : onAccept(snapshot, result);
    if (acceptError) setError(acceptError);
  };

  const handleRetry = () => {
    setResult("");
    setError("");
    setPrompt("");
  };

  // ── Render ────────────────────────────────────────────────────────────────
  const phase: "input" | "streaming" | "result" | "error" = error
    ? "error"
    : loading
    ? "streaming"
    : result
    ? "result"
    : "input";
  const resultPreview = protectedRewritePreview(result, snapshot.protection);

  return ReactDOM.createPortal(
    <div
      style={{
        position: "fixed",
        top: position.top,
        left: position.left,
        width: getPanelWidth(),
        maxHeight: `calc(100vh - ${PANEL_MARGIN * 2}px)`,
        zIndex: 9999,
      }}
      className="sp-editor-portal bg-popover text-popover-foreground border border-border rounded-xl shadow-2xl p-4 flex flex-col gap-3 min-h-0"
      // Prevent the underlying editor from handling these mouse events
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Header */}
      <div
        className="flex items-center justify-between cursor-move select-none flex-shrink-0"
        onMouseDown={handleDragStart}
        title="Drag to move"
      >
        <div className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          Edit with AI
        </div>
        <button
          onClick={onClose}
          onMouseDown={(e) => e.stopPropagation()}
          className="text-muted-foreground hover:text-foreground transition-colors"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Selected text preview */}
      <div className="text-xs text-muted-foreground bg-muted rounded-md px-2.5 py-1.5 line-clamp-2 italic border border-border leading-relaxed flex-shrink-0">
        &ldquo;{snapshot.selectedText}&rdquo;
      </div>

      {/* ── Input phase ── */}
      {phase === "input" && (
        <>
          {/* Quick-action chips */}
          <div className="flex flex-wrap gap-1.5">
            {QUICK_ACTIONS.map((a, index) => (
              <React.Fragment key={a.label}>
                <button
                  onClick={() => { setPrompt(a.prompt); run(a.prompt, a.workflow); }}
                  className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors font-medium"
                >
                  {a.label}
                </button>
                {index === 0 && (
                  <>
                    <button
                      onClick={() => onValidate(snapshot)}
                      className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors font-medium"
                      title="Check facts and logic against searched sources and correct supported errors"
                    >
                      Validate
                    </button>
                    <button
                      onClick={() => onDeepen(snapshot)}
                      className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors font-medium"
                      title="Deeply review the selection and show tracked changes for Accept or Reject"
                    >
                      Deepen
                    </button>
                  </>
                )}
              </React.Fragment>
            ))}
            <button
              onClick={() => onFindCitation(snapshot)}
              className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors font-medium flex items-center gap-1"
              title="Find verified scholarly citations with DOI links"
            >
              <Search className="h-3 w-3" />
              Find Citation
            </button>
            {hasCitations && (
              <button
                onClick={() => onCheckCitations(snapshot)}
                className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors font-medium flex items-center gap-1"
                title="Check whether each cited work supports its sentence, using the PDF in resources/ or the OpenAlex abstract"
              >
                <BookCheck className="h-3 w-3" />
                Check Citations
              </button>
            )}

            {/* Translate dropdown */}
            <div ref={translateRef} className="relative">
              <button
                onClick={() => setTranslateOpen((v) => !v)}
                className="text-xs px-2.5 py-1 rounded-full bg-primary/10 text-primary hover:bg-primary/20 transition-colors font-medium flex items-center gap-1"
              >
                Translate
                <ChevronDown className="h-3 w-3" />
              </button>
              {translateOpen && (
                <div className="absolute left-0 top-full mt-1 bg-popover border border-border rounded-lg shadow-lg overflow-hidden z-50 min-w-[120px]">
                  {TRANSLATE_LANGS.map((lang) => (
                    <button
                      key={lang.label}
                      onClick={() => {
                        setTranslateOpen(false);
                        setPrompt(lang.prompt);
                        run(lang.prompt);
                      }}
                      className="w-full text-left text-xs px-3 py-1.5 hover:bg-accent text-foreground transition-colors"
                    >
                      {lang.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Free-form input */}
          <div className="flex gap-2">
            <textarea
              ref={inputRef}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  run(prompt);
                }
              }}
              placeholder="Custom instruction, e.g. 'translate to Japanese'…"
              rows={2}
              className="flex-1 text-sm bg-background text-foreground border border-input rounded-lg px-3 py-2 resize-none focus:outline-none focus:ring-1 focus:ring-ring placeholder:text-muted-foreground"
            />
            <Button
              size="sm"
              onClick={() => run(prompt)}
              disabled={!prompt.trim()}
              className="self-end"
            >
              Go
            </Button>
          </div>

          <p className="text-[11px] text-muted-foreground">
            Improve and Deepen show tracked changes for review · Esc to close
          </p>
        </>
      )}

      {/* ── Streaming phase ── */}
      {phase === "streaming" && (
        <>
          <div role="status" className="text-sm text-muted-foreground bg-accent/30 border border-border rounded-lg px-3 py-2.5 min-h-[72px] leading-relaxed">
            {received ? `Writing the revision… (${received.toLocaleString()} characters)` : "Waiting for the AI…"}
            <span className="animate-pulse text-primary ml-0.5">▋</span>
          </div>
          <div className="flex justify-end">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                activeRef.current = false;
                rpc.abortAiStream().catch(() => {});
                setLoading(false);
                if (workflowRef.current === "academic-improve") {
                  setError("생성이 중단되어 수정안을 추가하지 않았습니다. 다시 실행해 주세요.");
                }
              }}
              className="text-xs text-muted-foreground gap-1"
            >
              <StopCircle className="h-3.5 w-3.5" />
              Stop
            </Button>
          </div>
        </>
      )}

      {/* ── Result phase ── */}
      {phase === "result" && (
        <>
          <div className="text-sm text-foreground bg-accent/30 border border-border rounded-lg px-3 py-2.5 min-h-[60px] max-h-[min(48vh,28rem)] overflow-y-auto overscroll-contain whitespace-pre-wrap leading-relaxed">
            {resultPreview}
          </div>
          <div className="flex items-center justify-between">
            <button
              onClick={handleRetry}
              className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </button>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button size="sm" onClick={handleAccept} className="gap-1">
                <Check className="h-3.5 w-3.5" />
                {workflowRef.current === "academic-improve" ? "Review changes" : "Accept"}
              </Button>
            </div>
          </div>
        </>
      )}

      {/* ── Error phase ── */}
      {phase === "error" && (
        <>
          <p className="text-xs text-destructive bg-destructive/10 rounded px-2.5 py-2">
            {error}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={handleRetry}>
              Retry
            </Button>
            <Button variant="outline" size="sm" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      )}
    </div>,
    document.body
  );
}

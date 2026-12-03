import { useEffect, useRef } from "react";

/*
 * Highlights citation-check evidence in a rendered PDF page. The evidence text
 * comes from the app's own extraction of the PDF, so it matches the text layer
 * except for spacing, hyphenation and ligatures; both sides are compared as
 * letters and digits only. One evidence sentence usually spans many text-layer
 * spans, so a match becomes one Range across them, painted with the CSS Custom
 * Highlight API (the text layer belongs to react-pdf and is never modified).
 */

const viewers = new Map<symbol, Range[]>();

function paint() {
  const api = globalThis as unknown as {
    CSS?: { highlights?: Map<string, unknown> };
    Highlight?: new (...ranges: Range[]) => unknown;
  };
  if (!api.CSS?.highlights || !api.Highlight) return;
  const ranges = [...viewers.values()].flat();
  if (ranges.length) api.CSS.highlights.set("scholar-evidence", new api.Highlight(...ranges));
  else api.CSS.highlights.delete("scholar-evidence");
}

function squash(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

// A long passage may differ from the text layer somewhere in the middle; its ends still place it.
const ANCHOR = 40;

/** Ranges of the given passages in the text under `root`; passages not found are skipped. */
export function findEvidenceRanges(root: HTMLElement, passages: readonly string[]): Range[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  const offsets: number[] = [];
  let text = "";
  let node: Node | null;
  while ((node = walker.nextNode())) {
    if (node.parentElement?.closest('script, style, [aria-hidden="true"]')) continue;
    const raw = node.textContent ?? "";
    for (let index = 0; index < raw.length; index++) {
      const part = squash(raw[index]);
      for (let i = 0; i < part.length; i++) {
        nodes.push(node as Text);
        offsets.push(index);
      }
      text += part;
    }
  }
  const range = (start: number, end: number) => {
    const found = root.ownerDocument.createRange();
    found.setStart(nodes[start], offsets[start]);
    found.setEnd(nodes[end], offsets[end] + 1);
    return found;
  };
  const ranges: Range[] = [];
  for (const passage of passages) {
    const query = squash(passage);
    if (query.length < 8) continue;
    const at = text.indexOf(query);
    if (at >= 0) {
      ranges.push(range(at, at + query.length - 1));
      continue;
    }
    if (query.length < ANCHOR * 2) continue;
    const start = text.indexOf(query.slice(0, ANCHOR));
    const end = start >= 0 ? text.indexOf(query.slice(-ANCHOR), start + ANCHOR) : -1;
    // Accept the anchors only when they enclose about the passage's length.
    if (start >= 0 && end >= 0 && end + ANCHOR - start <= query.length * 1.5) ranges.push(range(start, end + ANCHOR - 1));
  }
  return ranges;
}

/**
 * Keeps `passages` highlighted in the container while it is enabled, again
 * after every page render (`refreshKey`), and scrolls the first one into view
 * once per set of passages.
 */
export function useEvidenceHighlight(
  containerRef: React.RefObject<HTMLElement | null>,
  passages: readonly string[] | undefined,
  refreshKey: unknown,
  enabled = true,
) {
  const owner = useRef(Symbol("evidence"));
  const scrolledFor = useRef<readonly string[] | undefined>(undefined);
  useEffect(() => {
    const id = owner.current;
    const container = containerRef.current;
    const ranges = container && enabled && passages?.length ? findEvidenceRanges(container, passages) : [];
    if (ranges.length) viewers.set(id, ranges);
    else viewers.delete(id);
    paint();
    if (ranges.length && container && scrolledFor.current !== passages) {
      scrolledFor.current = passages;
      const rect = ranges[0].getBoundingClientRect?.();
      const bounds = container.getBoundingClientRect();
      if (rect && bounds) container.scrollTop += rect.top - bounds.top - bounds.height / 3;
    }
    return () => { viewers.delete(id); paint(); };
  }, [containerRef, passages, refreshKey, enabled]);
}

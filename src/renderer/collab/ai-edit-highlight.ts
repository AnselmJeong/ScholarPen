import { createExtension, type ExtensionOptions } from "@blocknote/core";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import type * as Y from "yjs";

/** Shared map Bun writes when the AI changes a block directly (no suggestion marks). */
export const AI_EDITS_MAP = "aiEdits";
const HIGHLIGHT_MS = 24 * 60 * 60 * 1000;
const key = new PluginKey<DecorationSet>("scholarpen-ai-edit-highlight");

/**
 * Marks blocks the AI edited directly in the last day (`sp-ai-edited`); the
 * violet gutter shows only in the "AI-written text" view (global.css).
 */
export const AIEditHighlightExtension = createExtension(({ options }: ExtensionOptions<{ edits: Y.Map<{ at: number }> }>) => {
  const build = (doc: Parameters<typeof DecorationSet.create>[0]) => {
    const cutoff = Date.now() - HIGHLIGHT_MS;
    const decorations: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "blockContainer") return true;
      const edit = options.edits.get(node.attrs.id);
      if (edit && edit.at > cutoff) {
        // No title: a tooltip on every hover over a drafted paragraph was as distracting as the line.
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { class: "sp-ai-edited" }));
      }
      return true;
    });
    return DecorationSet.create(doc, decorations);
  };
  return {
    key: "aiEditHighlight",
    prosemirrorPlugins: [new Plugin<DecorationSet>({
      key,
      state: {
        init: (_, state) => build(state.doc),
        apply: (tr, previous) => tr.docChanged || tr.getMeta(key) ? build(tr.doc) : previous,
      },
      props: { decorations: (state) => key.getState(state) },
      view: (view) => {
        const refresh = () => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true)); };
        options.edits.observe(refresh);
        return { destroy: () => options.edits.unobserve(refresh) };
      },
    })],
  } as const;
});

const zoneKey = new PluginKey<DecorationSet>("scholarpen-ai-zone-badge");
const ZONE_BADGE: Record<string, string> = { observe: "AI: observe", suggest: "AI: suggest", edit: "AI drafts" };

/** Labels section headings with the AI's trust level for that work zone. */
export const AIZoneBadgeExtension = createExtension(({ options }: ExtensionOptions<{ zones: Y.Map<{ trust: string }> }>) => {
  const build = (doc: Parameters<typeof DecorationSet.create>[0]) => {
    const decorations: Decoration[] = [];
    doc.descendants((node, pos) => {
      if (node.type.name !== "blockContainer") return true;
      const label = ZONE_BADGE[options.zones.get(node.attrs.id)?.trust ?? ""];
      if (label && node.firstChild?.type.name === "heading") {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-ai-zone": label }));
      }
      return false;
    });
    return DecorationSet.create(doc, decorations);
  };
  return {
    key: "aiZoneBadge",
    prosemirrorPlugins: [new Plugin<DecorationSet>({
      key: zoneKey,
      state: {
        init: (_, state) => build(state.doc),
        apply: (tr, previous) => tr.docChanged || tr.getMeta(zoneKey) ? build(tr.doc) : previous,
      },
      props: { decorations: (state) => zoneKey.getState(state) },
      view: (view) => {
        const refresh = () => { if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(zoneKey, true)); };
        options.zones.observe(refresh);
        return { destroy: () => options.zones.unobserve(refresh) };
      },
    })],
  } as const;
});

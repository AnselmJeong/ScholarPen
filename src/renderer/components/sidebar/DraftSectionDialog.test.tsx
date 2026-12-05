import { afterAll, afterEach, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentMentionableFile } from "@shared/rpc-types";
import { buttonByText, controlByLabel, installDom } from "../../test-support/dom";
const env = installDom();
const dom = env.dom;
const { DraftSectionDialog } = await import("./DraftSectionDialog");

const FILES: AgentMentionableFile[] = [
  { name: "06-2 Disruption.qmd", path: "/p/resources/06-2 Disruption.qmd", displayPath: "resources/06-2 Disruption.qmd", kind: "note" },
  { name: "03 Neuroplastic Turn.qmd", path: "/p/resources/03 Neuroplastic Turn.qmd", displayPath: "resources/03 Neuroplastic Turn.qmd", kind: "note" },
];
let root: Root | undefined;
let container: HTMLDivElement;

async function render(props: Partial<React.ComponentProps<typeof DraftSectionDialog>> = {}) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  const onSave = mock((_brief: string) => {});
  const onDraft = props.onDraft ?? mock(async (_brief: string) => {});
  const onOpenChange = mock((_open: boolean) => {});
  await act(async () => root!.render(<DraftSectionDialog isOpen onOpenChange={onOpenChange} sectionTitle="Ketamine" notesCount={2}
    initialBrief="" listFiles={async () => FILES} onSave={onSave} {...props} onDraft={onDraft} />));
  return { onSave, onDraft, onOpenChange };
}
const dialog = () => document.querySelector("dialog[open]")!;
const field = () => controlByLabel<HTMLTextAreaElement>(dialog(), "What should this section say?")!;
async function type(value: string, caret = value.length) {
  const element = field();
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
  await act(async () => {
    element.focus();
    setter.call(element, value);
    element.setSelectionRange(caret, caret);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new dom.KeyboardEvent("keyup", { key: "a", bubbles: true }) as unknown as Event);
  });
}
async function press(key: string, init: { metaKey?: boolean } = {}) {
  await act(async () => { field().dispatchEvent(new dom.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }) as unknown as Event); });
}
const options = () => Array.from(dialog().querySelectorAll('[role="option"]')).map((option) => option.textContent);
afterEach(async () => {
  await act(async () => root?.unmount()); root = undefined; container?.remove();
});
afterAll(() => env.restore());

test("@ lists the project's files and puts the chosen one where the caret is", async () => {
  await render();
  await type("Cover the rapid-acting turn.\nUse @disr as the main source.", "Cover the rapid-acting turn.\nUse @disr".length);
  expect(options()).toEqual(["@06-2 Disruption.qmdresources/06-2 Disruption.qmd"]);
  await press("Enter");
  expect(field().value).toBe("Cover the rapid-acting turn.\nUse @[resources/06-2 Disruption.qmd] as the main source.");
  expect(options()).toEqual([]);
  expect(dialog().textContent).toContain("@06-2 Disruption.qmd");
  expect(dialog().textContent).toContain("reads the 2 blocks under this heading");
});

test("Escape closes the file list and leaves the dialog open", async () => {
  const { onOpenChange } = await render();
  await type("Use @0");
  expect(options()).toHaveLength(2);
  await press("Escape");
  expect(options()).toEqual([]);
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(document.querySelector("dialog[open]")).not.toBeNull();
});

test("Draft saves the instructions, starts drafting and shows why it could not", async () => {
  const onDraft = mock(async (_brief: string) => { throw new Error("Referenced file or folder was not found in this project: resources/gone.qmd"); });
  const { onSave, onOpenChange } = await render({ onDraft });
  await type("Use @[resources/gone.qmd] ");
  await act(async () => buttonByText(dialog(), "Draft")!.click());
  expect(onSave.mock.calls).toEqual([["Use @[resources/gone.qmd] "]]);
  expect(onDraft.mock.calls).toEqual([["Use @[resources/gone.qmd] "]]);
  expect(dialog().textContent).toContain("resources/gone.qmd");
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});

test("Cmd+Enter drafts and closes the dialog", async () => {
  const { onDraft, onOpenChange } = await render();
  await type("Two paragraphs on NMDA antagonism.");
  await press("Enter", { metaKey: true });
  expect((onDraft as ReturnType<typeof mock>).mock.calls).toEqual([["Two paragraphs on NMDA antagonism."]]);
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

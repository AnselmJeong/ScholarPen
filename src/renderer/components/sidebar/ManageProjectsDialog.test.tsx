import { afterAll, afterEach, expect, mock, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ProjectInfo } from "@shared/rpc-types";
import { buttonByText, controlByLabel, installDom } from "../../test-support/dom";
const env = installDom();
const dom = env.dom;
const { ManageProjectsDialog } = await import("./ManageProjectsDialog");

const paper: ProjectInfo = { name: "paper", path: "/root/paper", files: [], lastModified: 0 };
const grant: ProjectInfo = { name: "grant", path: "/root/grant", files: [], lastModified: 0 };
let root: Root | undefined;
let container: HTMLDivElement;

async function render(props: Partial<React.ComponentProps<typeof ManageProjectsDialog>> = {}) {
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  const onRename = props.onRename ?? mock(async (_project: ProjectInfo, name: string) => ({ ...paper, name, path: `/root/${name}` }));
  const onTrash = props.onTrash ?? mock(async (_project: ProjectInfo) => {});
  await act(async () => root!.render(<ManageProjectsDialog isOpen onOpenChange={() => {}} projects={[paper, grant]}
    activeProject={paper} onRename={onRename} onTrash={onTrash} {...props} />));
  return { onRename, onTrash };
}
const dialog = () => document.querySelector("dialog[open]")!;
async function click(label: string) {
  const button = buttonByText(dialog(), label);
  if (!button) throw new Error(`No button ${label}`);
  await act(async () => button.click());
}
async function type(element: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!;
  await act(async () => {
    element.focus();
    setter.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.dispatchEvent(new dom.KeyboardEvent("keyup", { key: "a", bubbles: true }) as unknown as Event);
  });
}
afterEach(async () => {
  await act(async () => root?.unmount()); root = undefined; container?.remove();
});
afterAll(() => env.restore());

test("lists every project and marks the open one", async () => {
  await render();
  expect(dialog().textContent).toContain("/root/paper");
  expect(dialog().textContent).toContain("/root/grant");
  expect(dialog().textContent).toContain("Open");
});

test("renames a project to the name typed", async () => {
  const { onRename } = await render();
  await click("Rename grant");
  await type(controlByLabel(dialog(), "New name for grant")!, "grant 2027");
  await click("Rename");
  expect((onRename as ReturnType<typeof mock>).mock.calls).toEqual([[grant, "grant 2027"]]);
  expect(dialog().textContent).toContain('Renamed "grant" to "grant 2027"');
});

test("asks before moving a project to the Trash and shows why it could not", async () => {
  const onTrash = mock(async (_project: ProjectInfo) => { throw new Error("paper.scholarpen.json is still open."); });
  await render({ onTrash });
  await click("Move paper to the Trash");
  expect(onTrash).not.toHaveBeenCalled();
  expect(dialog().textContent).toContain("It is open and will be closed first.");
  await click("Cancel");
  expect(dialog().textContent).not.toContain('Move "paper" to the Trash?');
  await click("Move paper to the Trash");
  await click("Move to Trash");
  expect(onTrash.mock.calls).toEqual([[paper]]);
  expect(dialog().textContent).toContain("paper.scholarpen.json is still open.");
});

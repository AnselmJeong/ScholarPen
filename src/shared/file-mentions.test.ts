import { describe, expect, test } from "bun:test";
import {
  findActiveFileMention,
  findFileMentionAt,
  formatFileMention,
  insertFileMentionAt,
  parseFileMentions,
  removeFileMention,
  replaceActiveFileMention,
} from "./file-mentions";

describe("file mention syntax", () => {
  test("keeps spaces in an active file search query", () => {
    expect(findActiveFileMention("Compare @03 History of Neuro")).toEqual({
      start: 8,
      query: "03 history of neuro",
    });
  });

  test("inserts an unambiguous project-relative path", () => {
    expect(
      replaceActiveFileMention(
        "Compare @03 History",
        "exports/03 History of Neuromodulation.qmd",
      ),
    ).toBe("Compare @[exports/03 History of Neuromodulation.qmd] ");
  });

  test("does not reopen autocomplete for a completed mention", () => {
    const mention = formatFileMention("documents/03 History of Neuromodulation.scholarpen.json");
    expect(findActiveFileMention(`Compare ${mention} `)).toBeNull();
  });

  test("parses bracketed, quoted, and legacy mentions", () => {
    expect(
      parseFileMentions(
        'Use @[exports/03 History of Neuromodulation.qmd] and @"documents/01 Introduction.scholarpen.json" plus @notes.md',
      ),
    ).toEqual([
      { value: "exports/03 History of Neuromodulation.qmd", syntax: "bracketed" },
      { value: "documents/01 Introduction.scholarpen.json", syntax: "quoted" },
      { value: "notes.md", syntax: "legacy" },
    ]);
  });

  test("completes a mention typed in the middle of a multi-line field", () => {
    const value = "Cover the ketamine story.\nUse @06-2 as the main source\nand keep it short.";
    const caret = value.indexOf(" as the main");
    expect(findFileMentionAt(value, caret)).toEqual({ start: value.indexOf("@"), query: "06-2" });
    const done = insertFileMentionAt(value, caret, "resources/06-2 Disruption.qmd");
    expect(done.value).toBe("Cover the ketamine story.\nUse @[resources/06-2 Disruption.qmd] as the main source\nand keep it short.");
    expect(done.value.slice(0, done.caret)).toBe("Cover the ketamine story.\nUse @[resources/06-2 Disruption.qmd] ");
    expect(findFileMentionAt(done.value, done.caret)).toBeNull();
  });

  test("never reads an @ query across a line break", () => {
    expect(findFileMentionAt("Write to @ the team\nnext line", 29)).toBeNull();
  });

  test("removes a mention with the space after it", () => {
    const value = "Use @[resources/a b.qmd] and @[resources/c.qmd] here; again @[resources/a b.qmd]";
    expect(removeFileMention(value, "resources/a b.qmd")).toBe("Use and @[resources/c.qmd] here; again ");
  });

  test("round-trips closing brackets and backslashes in paths", () => {
    const mention = formatFileMention(String.raw`exports/a]b\\draft.qmd`);
    expect(parseFileMentions(mention)[0]?.value).toBe(String.raw`exports/a]b\\draft.qmd`);
  });
});

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import * as Diff from "diff";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { buildFileDiffEntries, getRenderablePatch } from "~/lib/diffRendering";

const disk = vi.hoisted(() => ({ head: "", text: "", writes: [] as string[] }));

vi.mock("~/hooks/useTheme", async (original) => ({
  ...(await original<typeof import("~/hooks/useTheme")>()),
  useRenderedAppearance: () => "dark",
}));
vi.mock("./editorConfig", () => ({ DEFAULT_WRAP_WIDTH: 80, wrapWidthFor: async () => 24 }));
vi.mock("./saveDiffFile", () => ({
  saveDiffFile: async (target: DiffEditTarget, options?: { overwrite?: boolean }) =>
    (await saveDiffDocument(
      diffDraftKey(target),
      async (_target, contents, ifRevisions) => {
        if (ifRevisions !== null && !ifRevisions.includes(fileContentRevision(disk.text))) {
          return "changed-on-disk";
        }
        disk.text = contents;
        disk.writes.push(contents);
        return "saved";
      },
      options,
    )) === "saved",
}));

import { AnnotatableCodeView } from "./AnnotatableCodeView";
import {
  DIFF_DRAFT_STORAGE_KEY,
  diffDraftKey,
  type DiffEditTarget,
  getDiffDocument,
  persistDiffDrafts,
  readStoredDiffDrafts,
  saveDiffDocument,
  useDiffDraftStore,
} from "./diffDraftStore";

const target: DiffEditTarget = {
  environmentId: EnvironmentId.make("env"),
  cwd: "/repo",
  relativePath: "a.ts",
};
const key = diffDraftKey(target);
const composer = DraftId.make("diff-editing-test");
const numbered = Array.from({ length: 40 }, (_, index) => `line ${index + 1}\n`);

function patchFiles() {
  if (disk.head === disk.text) return [];
  const isNew = disk.head === "";
  const body = Diff.createTwoFilesPatch("a", "b", disk.head, disk.text, "", "", { context: 3 })
    .split("\n")
    .slice(3)
    .join("\n");
  const patch = getRenderablePatch(
    `diff --git a/a.ts b/a.ts\n${isNew ? "new file mode 100644\n--- /dev/null" : "--- a/a.ts"}\n+++ b/a.ts\n${body}`,
  );
  if (patch?.kind !== "files") throw new Error("Expected a file diff");
  return buildFileDiffEntries(patch.files);
}

let refresh = () => {};
let setFolded: (folded: boolean) => void = () => {};
let setPending: (pending: boolean) => void = () => {};

function Panel({ editable = true, view = "view" }: { editable?: boolean; view?: string }) {
  const [files, setFiles] = useState(patchFiles);
  const [folded, updateFolded] = useState(false);
  const [pending, updatePending] = useState(false);
  refresh = () => setFiles(patchFiles());
  setFolded = updateFolded;
  setPending = updatePending;
  return (
    <AnnotatableCodeView
      codeViewKey={view}
      className="h-[600px] w-[800px] overflow-auto"
      files={files.map(({ fileDiff, fileVersion }) => ({
        fileDiff: pending ? { ...fileDiff, hunks: [], cacheKey: "a:pending" } : fileDiff,
        filePath: "a.ts",
        fileKey: "a.ts",
        fileVersion: pending ? 1 : fileVersion,
        folded,
        collapsed: folded || pending,
      }))}
      editing={
        editable
          ? {
              targetFor: () => target,
              readContents: async () => ({ oldContents: disk.head, newContents: disk.text }),
              ignoreWhitespace: false,
              onSaved: () => refresh(),
            }
          : undefined
      }
      pendingFiles={[]}
      sectionId="unstaged"
      sectionTitle="Uncommitted"
      composerDraftTarget={composer}
      options={{ theme: "pierre-dark", diffStyle: "unified" }}
      renderHeaderFilenameSuffix={() => null}
      renderHeaderPrefix={(_diff, fileKey) => <button data-diff-file-key={fileKey}>fold</button>}
      onFileCollapsedChange={() => {}}
    />
  );
}

const shadow = () => document.querySelector("diffs-container")?.shadowRoot ?? null;
const content = () => shadow()?.querySelector<HTMLElement>('[contenteditable="true"]') ?? null;
const row = (text: string) =>
  [...(shadow()?.querySelectorAll<HTMLElement>("[data-line]") ?? [])].find((line) =>
    line.textContent.includes(text),
  );
const shownText = () => content()?.textContent ?? "";
const draft = () => getDiffDocument(key);

async function caretAtEndOf(text: string) {
  await vi.waitFor(() => expect(content()).not.toBeNull(), 10_000);
  const line = row(text)!;
  const box = line.getBoundingClientRect();
  await userEvent.click(line, { position: { x: Math.min(box.width - 5, 500), y: box.height / 2 } });
  await userEvent.keyboard("{End}");
}

async function setup(head: string, text: string) {
  Object.assign(disk, { head, text, writes: [] });
  useDiffDraftStore.setState({ documents: {} });
  localStorage.removeItem(DIFF_DRAFT_STORAGE_KEY);
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  await page.viewport(900, 700);
}

const HEAD = "one\ntwo\nthree\n";
const WORK = "one\nTWO\nthree\n";

it("is editable from the start and writes only on save", async () => {
  await setup(HEAD, WORK);
  await using _screen = await render(<Panel />, { router: false });
  await caretAtEndOf("TWO");
  await userEvent.keyboard("!?");
  await vi.waitFor(() => expect(draft()?.text).toBe("one\nTWO!?\nthree\n"));
  await expect.element(page.getByText("Unsaved")).toBeVisible();
  // Longer than any autosave in the app waits.
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(disk.writes).toEqual([]);

  await userEvent.keyboard("{Control>}s{/Control}");
  await vi.waitFor(() => expect(disk.text).toBe("one\nTWO!?\nthree\n"));
  await vi.waitFor(() => expect(page.getByText("Unsaved").query()).toBeNull());
  // The refresh a save causes keeps the caret where it was.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await userEvent.keyboard("#");
  await vi.waitFor(() => expect(draft()?.text).toBe("one\nTWO!?#\nthree\n"));
  // Undo reaches back past the save.
  await userEvent.keyboard("{Control>}z{/Control}");
  await vi.waitFor(() => expect(shownText()).not.toContain("#"));
  expect(disk.writes).toHaveLength(1);
});

it("leaves a read-only scope alone", async () => {
  await setup(HEAD, WORK);
  await using _screen = await render(<Panel editable={false} />, { router: false });
  await vi.waitFor(() => expect(row("TWO")).toBeDefined(), 10_000);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(content()).toBeNull();
});

it("keeps unsaved edits through refresh, a loading patch, folding and a new viewer", async () => {
  await setup(numbered.join(""), numbered.join("").replace("line 20\n", "LINE 20\n"));
  const screen = await render(<Panel />, { router: false });
  await caretAtEndOf("LINE 20");
  await userEvent.keyboard("{Enter}added");
  await vi.waitFor(() => expect(draft()?.text).toContain("LINE 20\nadded\nline 21\n"));
  await act(() => setPending(true));
  await act(() => setPending(false));
  await act(() => refresh());
  await userEvent.keyboard("X");
  await vi.waitFor(() => expect(draft()?.text).toContain("\naddedX\n"));
  await act(() => setFolded(true));
  await vi.waitFor(() => expect(content()).toBeNull());
  await act(() => setFolded(false));
  await vi.waitFor(() => expect(shownText()).toContain("addedX"));
  await screen[Symbol.asyncDispose]();

  await using _again = await render(<Panel />, { router: false });
  await vi.waitFor(() => expect(shownText()).toContain("addedX"), 10_000);
  expect(disk.writes).toEqual([]);
  persistDiffDrafts();
  const stored = readStoredDiffDrafts(localStorage.getItem(DIFF_DRAFT_STORAGE_KEY));
  expect(stored[key]?.text).toBe(draft()?.text);
});

it("shows an outside change in a clean file, and asks before replacing one", async () => {
  await setup(HEAD, WORK);
  await using _screen = await render(<Panel />, { router: false });
  await caretAtEndOf("TWO");
  disk.text = "one\nAGENT\nthree\n";
  await act(() => refresh());
  await vi.waitFor(() => expect(shownText()).toContain("AGENT"));
  expect(page.getByText("Unsaved").query()).toBeNull();

  await caretAtEndOf("AGENT");
  await userEvent.keyboard("-mine");
  await vi.waitFor(() => expect(draft()?.text).toContain("AGENT-mine"));
  disk.text = "one\nAGENT 2\nthree\n";
  await userEvent.keyboard("{Control>}s{/Control}");
  await expect.element(page.getByText("Changed on disk")).toBeVisible();
  expect(disk.text).toBe("one\nAGENT 2\nthree\n");
  // Pressing it again must not overwrite either.
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(disk.writes).toEqual([]);

  await page.getByRole("button", { name: "Discard" }).click();
  await vi.waitFor(() => expect(shownText()).toContain("AGENT 2"));
  expect(shownText()).not.toContain("mine");

  await caretAtEndOf("AGENT 2");
  await userEvent.keyboard("+");
  await vi.waitFor(() => expect(draft()?.text).toContain("AGENT 2+"));
  disk.text = "one\nAGENT 3\nthree\n";
  await act(() => refresh());
  await page.getByRole("button", { name: "Overwrite" }).click();
  await vi.waitFor(() => expect(disk.text).toBe("one\nAGENT 2+\nthree\n"));
});

it("edits a new file and keeps CRLF line endings", async () => {
  await setup("", "alpha\r\nbeta\r\n");
  await using _screen = await render(<Panel />, { router: false });
  await caretAtEndOf("alpha");
  await userEvent.keyboard("{Enter}mid");
  await userEvent.keyboard("{Control>}s{/Control}");
  await vi.waitFor(() => expect(disk.text).toBe("alpha\r\nmid\r\nbeta\r\n"));
});

it("moves a queued comment with the line it quotes", async () => {
  await setup(HEAD, WORK);
  await using _screen = await render(<Panel />, { router: false });
  await caretAtEndOf("one");
  const { buildDiffReviewComment } = await import("~/reviewCommentContext");
  const comment = buildDiffReviewComment({
    id: "c1",
    sectionId: "unstaged",
    sectionTitle: "Uncommitted",
    filePath: "a.ts",
    fileDiff: patchFiles()[0]!.fileDiff,
    range: { start: 2, end: 2, side: "additions", endSide: "additions" },
    text: "why?",
  })!;
  await act(() => useComposerDraftStore.getState().addReviewComment(composer, comment));
  await expect.element(page.getByText("why?")).toBeVisible();
  await caretAtEndOf("one");
  await userEvent.keyboard("{Enter}inserted");
  await vi.waitFor(() =>
    expect(
      useComposerDraftStore.getState().getComposerDraft(composer)?.reviewComments[0]?.selection
        ?.end,
    ).toBe(3),
  );
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(draft()?.text).toBe("one\ninserted!\nTWO\nthree\n"));
});

it("rewraps the comment at the caret as one undoable edit", async () => {
  const work = "// one two three four five six\n// seven\nconst a = 1;\n";
  await setup("const a = 1;\n", work);
  await using _screen = await render(<Panel />, { router: false });
  await caretAtEndOf("five six");
  await userEvent.keyboard("{Alt>}q{/Alt}");
  const wrapped = "// one two three four\n// five six seven\nconst a = 1;\n";
  await vi.waitFor(() => expect(draft()?.text).toBe(wrapped));
  expect(disk.writes).toEqual([]);
  // The caret is still after the word it was on.
  await userEvent.keyboard("X");
  await vi.waitFor(() => expect(draft()?.text).toBe(wrapped.replace("six", "sixX")));
  await userEvent.keyboard("{Control>}z{/Control}");
  await vi.waitFor(() => expect(draft()?.text).toBe(wrapped));
  await userEvent.keyboard("{Control>}z{/Control}");
  await vi.waitFor(() => expect(draft()?.text).toBe(work));
  // Code is left alone.
  await caretAtEndOf("const a");
  await userEvent.keyboard("{Alt>}q{/Alt}");
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(draft()?.text).toBe(work.replace("1;", "1;!")));
});

it.each([
  { name: "nothing else happens", head: "const a = 1;\n", moved: null },
  { name: "a commit moves the old side", head: "const a = 1;\n", moved: "const a = 0;\n" },
  { name: "a commit adds the new file", head: "", moved: "const a = 0;\n" },
])("undoes past a rewrap and redoes it when $name", async ({ head, moved }) => {
  const work = "// one two three four five six\n// seven\nconst a = 1;\n";
  await setup(head, work);
  await using _screen = await render(<Panel />, { router: false });
  const commit = async () => {
    if (moved === null) return;
    disk.head = moved;
    await act(async () => refresh());
    await vi.waitFor(() => expect(shadow()?.textContent).toContain("const a = 0;"));
    disk.head = `${moved}const old = 0;\n`;
    await act(async () => refresh());
    await vi.waitFor(() => expect(shadow()?.textContent).toContain("const old = 0;"));
  };
  await caretAtEndOf("const a = 1");
  await userEvent.keyboard("A");
  await caretAtEndOf("five six");
  await userEvent.keyboard("B");
  const typed = "// one two three four five sixB\n// seven\nconst a = 1;A\n";
  await vi.waitFor(() => expect(draft()?.text).toBe(typed));
  await commit();
  await userEvent.keyboard("{Alt>}q{/Alt}");
  const wrapped = "// one two three four\n// five sixB seven\nconst a = 1;A\n";
  await vi.waitFor(() => expect(draft()?.text).toBe(wrapped));
  const steps = [typed, typed.replace("B", ""), work];
  for (const text of steps) {
    await userEvent.keyboard("{Control>}z{/Control}");
    await vi.waitFor(() => expect(draft()?.text).toBe(text));
  }
  await vi.waitFor(() => expect(row("five six")?.textContent).toContain("four five six"));
  for (const text of [steps[1], typed, wrapped]) {
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await vi.waitFor(() => expect(draft()?.text).toBe(text));
  }
});

it.each([
  { name: "is closed", dirty: true, changed: false },
  { name: "is closed after a save", dirty: false, changed: false },
  { name: "is closed, but not once the file changed on disk", dirty: false, changed: true },
])("keeps the undo history when the diff $name", async ({ dirty, changed }) => {
  const work = "// one two three four five six\r\n// seven\r\nconst a = 1;\r\n";
  await setup("const a = 1;\r\n", work);
  const typed = work.replace("a = 1;", "a = 1;A");
  const wrapped = "// one two three four\r\n// five six seven\r\nconst a = 1;A\r\n";
  {
    await using _first = await render(<Panel />, { router: false });
    await caretAtEndOf("const a");
    await userEvent.keyboard("A");
    await caretAtEndOf("five six");
    await userEvent.keyboard("{Alt>}q{/Alt}");
    await vi.waitFor(() => expect(draft()?.text).toBe(wrapped));
    if (!dirty) {
      await userEvent.keyboard("{Control>}s{/Control}");
      await vi.waitFor(() => expect(disk.writes).toEqual([wrapped]));
    }
  }
  if (changed) disk.text = `${wrapped}const later = 1;\r\n`;
  // Another view of the file compares it with another version.
  disk.head = "const a = 0;\r\n";
  await using _second = await render(<Panel view="other" />, { router: false });
  await caretAtEndOf("const a = 1");
  await userEvent.keyboard("{Control>}z{/Control}");
  if (changed) {
    await userEvent.keyboard("B");
    await vi.waitFor(() => expect(draft()?.text).toBe(disk.text.replace("a = 1;A", "a = 1;AB")));
    return;
  }
  await vi.waitFor(() => expect(draft()?.text).toBe(typed));
  await userEvent.keyboard("{Control>}z{/Control}");
  await vi.waitFor(() => expect(draft()?.text).toBe(work));
  for (const text of [typed, wrapped]) {
    await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
    await vi.waitFor(() => expect(draft()?.text).toBe(text));
  }
  expect(shownText()).toContain("five six seven");
});

it("shows one file in two viewers without sharing its undo history", async () => {
  await setup("const a = 1;\n", "const a = 2;\n");
  await using _first = await render(<Panel />, { router: false });
  await caretAtEndOf("const a = 2");
  await userEvent.keyboard("A");
  await vi.waitFor(() => expect(draft()?.text).toBe("const a = 2;A\n"));
  await using _second = await render(<Panel view="other" />, { router: false });
  await vi.waitFor(() => {
    const editors = [...document.querySelectorAll("diffs-container")].map((host) =>
      host.shadowRoot?.querySelector('[contenteditable="true"]'),
    );
    expect(editors.map((editor) => editor?.textContent.includes("a = 2;A"))).toEqual([true, true]);
  });
});

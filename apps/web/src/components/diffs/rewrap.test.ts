import { describe, expect, it } from "vite-plus/test";

import { readMaxLineLength, resolveWrapWidth } from "./editorConfig";
import { positionAfterEdits, rewrapEdits } from "./rewrap";

function rewrap(
  contents: string,
  {
    fileName = "a.ts",
    language = "typescript",
    width = 30,
    first = 0,
    last = Infinity,
  }: { fileName?: string; language?: string; width?: number; first?: number; last?: number } = {},
) {
  const eol = contents.includes("\r\n") ? "\r\n" : "\n";
  const lines = contents.split(eol);
  const offset = ({ line, character }: { line: number; character: number }) =>
    lines.slice(0, line).reduce((sum, text) => sum + text.length + eol.length, 0) + character;
  const edits = rewrapEdits(contents, [{ first, last }], { language, fileName, width });
  return edits.reduceRight(
    (text, edit) =>
      text.slice(0, offset(edit.range.start)) + edit.newText + text.slice(offset(edit.range.end)),
    contents,
  );
}
const markdown = { fileName: "a.md", language: "markdown" };

describe("comments", () => {
  it.each([
    [
      "line comments, joined and split",
      "  // one two three four five six seven\n  // eight\n  // nine\nconst a = 1;",
      "  // one two three four five\n  // six seven eight nine\nconst a = 1;",
    ],
    ["code", "const value = one + two + three + four + five;\ncall();", null],
    ["a trailing comment", "call(); // one two three four five six seven eight", null],
    [
      "directives and shebangs",
      "//go:build linux\n// eslint-disable-next-line one two three four",
      null,
    ],
    ["commented-out code", "// const a = 1;\n// const b = 2;", null],
    ["an operator", "// >= 2 one\n// two", "// >= 2 one two"],
    ["aligned columns", "// name      mode\n// a         644", null],
    ["a banner", "// ------------\n// Title\n// ------------", null],
    [
      "a doc comment with tags",
      "/**\n * One two three four five six seven.\n *\n * @param a one two three four five six\n * @returns b\n * @example\n * foo(a)\n * bar(b)\n */",
      "/**\n * One two three four five six\n * seven.\n *\n * @param a one two three four\n *   five six\n * @returns b\n * @example\n * foo(a)\n * bar(b)\n */",
    ],
    [
      "a one-line doc comment that no longer fits",
      "  /** One two three four five six seven. */",
      "  /**\n   * One two three four five\n   * six seven.\n   */",
    ],
    ["a one-line doc comment that fits", "/** One two. */", null],
    [
      "a block comment hugging its marks",
      "/* one two three four five six\n   seven eight */",
      "/* one two three four five six\n   seven eight */",
    ],
    [
      "a list in a comment",
      "// - one two three four five six seven\n// - eight",
      "// - one two three four five\n//   six seven\n// - eight",
    ],
  ])("%s", (_name, before, after) => expect(rewrap(before)).toBe(after ?? before));

  it("uses each language's own marker", () => {
    expect(rewrap("  # one two three four five six seven\n  a = 1;", { language: "nix" })).toBe(
      "  # one two three four five\n  # six seven\n  a = 1;",
    );
    expect(rewrap("# one\n# two\nfoo\nbar", { language: "text", fileName: ".gitignore" })).toBe(
      "# one two\nfoo\nbar",
    );
  });

  it("wraps only what the selection touches", () => {
    const text = "// a\n// b\nx();\n// c\n// d";
    expect(rewrap(text, { first: 3, last: 3 })).toBe("// a\n// b\nx();\n// c d");
    expect(rewrap(text, { first: 2, last: 2 })).toBe(text);
  });
});

it("keeps a position on its word", () => {
  const before = "// one two three four\n// five";
  const edits = rewrapEdits(before, [{ first: 0, last: 1 }], {
    language: "typescript",
    fileName: "a.ts",
    width: 12,
  });
  const after = "// one two\n// three\n// four five";
  const move = (line: number, character: number) =>
    positionAfterEdits(before, after, edits, { line, character });
  // The end of "two", the start of "three", the end of "four", and inside "five".
  expect(move(0, 10)).toEqual({ line: 0, character: 10 });
  expect(move(0, 11)).toEqual({ line: 1, character: 3 });
  expect(move(0, 21)).toEqual({ line: 2, character: 7 });
  expect(move(1, 5)).toEqual({ line: 2, character: 10 });
});

describe("prose", () => {
  it.each([
    [
      "paragraphs, lists and quotes",
      "one two three four five six seven eight\n\n1. one two three four five six seven\n   eight\n2. nine\n\n> one two three four five six seven\n> eight",
      "one two three four five six\nseven eight\n\n1. one two three four five six\n   seven eight\n2. nine\n\n> one two three four five six\n> seven eight",
    ],
    ["fences", "```\na\nb\n```", null],
    ["tables", "a | b\n--- | ---\nc | d", null],
    ["piped tables", "| a | b |\n| - | - |\n| c | d |", null],
    ["headings", "# One two three four five six seven eight\nTitle\n===\nSub\n---", null],
    ["front matter", "---\na: b\nc: d\n---\n\nx", null],
    ["indented code", "a\n\n    b\n    c", null],
    ["html", "<div>\na\nb\n</div>", null],
    ["link definitions", "[a]: https://example.com\n[b]: https://example.com", null],
    ["hard breaks", "one  \ntwo\\\nthree", null],
    [
      "a paragraph in a list item",
      "- one\n\n  two\n  three\n\nfour\nfive",
      "- one\n\n  two three\n\nfour five",
    ],
    [
      "code spans stay whole",
      "one two three four `five six seven` eight",
      "one two three four\n`five six seven` eight",
    ],
    [
      "no word opens a fence",
      "one two three four five six ```sh seven",
      "one two three four five\nsix ```sh seven",
    ],
    [
      "no word becomes a list marker",
      "one two three four five six - seven eight",
      "one two three four five six -\nseven eight",
    ],
  ])("%s", (_name, before, after) => expect(rewrap(before, markdown)).toBe(after ?? before));

  it("keeps CRLF and is stable when run again", () => {
    const once = rewrap("one two three four five six seven eight\r\nnine", markdown);
    expect(once).toBe("one two three four five six\r\nseven eight nine");
    expect(rewrap(once, markdown)).toBe(once);
  });

  it("leaves long words alone", () => {
    const url = `see https://example.com/${"x".repeat(60)} now`;
    expect(rewrap(url, markdown)).toBe(url.replaceAll(" ", "\n"));
  });
});

describe("editorconfig", () => {
  it.each([
    ["[*]\nmax_line_length = 100", "src/a.ts", "100"],
    ["[*.{ts,tsx}]\nmax_line_length=90\n[*.md]\nmax_line_length=72", "src/a.ts", "90"],
    ["[src/**.ts]\nmax_line_length = 60", "src/deep/a.ts", "60"],
    ["[/a.ts]\nmax_line_length = 60", "src/a.ts", null],
    ["[*]\nmax_line_length = 100\n[*.ts]\nmax_line_length = off", "a.ts", "off"],
    ["[*.[jt]s]\nmax_line_length = 50", "a.ts", "50"],
  ])("%s for %s", (contents, path, value) =>
    expect(readMaxLineLength(contents, path).value).toBe(value),
  );

  it("takes the nearest setting and stops at root", async () => {
    const width = (files: Record<string, string>) =>
      resolveWrapWidth("a/b/c.ts", async (path) => files[path] ?? null);
    expect(await width({})).toBe(80);
    expect(
      await width({
        ".editorconfig": "[*]\nmax_line_length = 100",
        "a/.editorconfig": "[*]\nindent_size = 2",
      }),
    ).toBe(100);
    expect(
      await width({
        ".editorconfig": "[*]\nmax_line_length = 100",
        "a/.editorconfig": "root = true\n[*]\nindent_size = 2",
      }),
    ).toBe(80);
    expect(await width({ "a/b/.editorconfig": "[c.ts]\nmax_line_length = 40" })).toBe(40);
  });
});

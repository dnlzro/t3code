/**
 * Hard-wraps comments and prose to a column. Only the space between words changes, along with the
 * comment markers in it, so the words themselves can never be lost or reordered.
 */
export interface RewrapPosition {
  readonly line: number;
  readonly character: number;
}

export interface RewrapEdit {
  readonly range: { readonly start: RewrapPosition; readonly end: RewrapPosition };
  readonly newText: string;
}

export interface RewrapOptions {
  readonly language: string;
  readonly fileName: string;
  readonly width: number;
}

interface CommentStyle {
  readonly line: ReadonlyArray<string>;
  readonly block: boolean;
}

const SLASH: CommentStyle = { line: ["//"], block: true };
const HASH: CommentStyle = { line: ["#"], block: false };
const DASH: CommentStyle = { line: ["--"], block: false };
const SEMICOLON: CommentStyle = { line: [";"], block: false };
const PERCENT: CommentStyle = { line: ["%"], block: false };

const COMMENT_STYLES: Readonly<Record<string, CommentStyle>> = {
  ...Object.fromEntries(
    [
      "typescript tsx javascript jsx rust go c cpp objective-c objective-cpp java kotlin swift",
      "csharp fsharp scss less sass stylus dart scala groovy zig protobuf jsonc json5 vue svelte",
      "astro typst solidity glsl hlsl wgsl verilog system-verilog",
    ].flatMap((languages) => languages.split(" ").map((language) => [language, SLASH])),
  ),
  css: { line: [], block: true },
  nix: { line: ["#"], block: true },
  php: { line: ["//", "#"], block: true },
  tf: { line: ["#", "//"], block: true },
  terraform: { line: ["#", "//"], block: true },
  hcl: { line: ["#", "//"], block: true },
  sql: { line: ["--"], block: true },
  lua: DASH,
  haskell: DASH,
  elm: DASH,
  ada: DASH,
  vhdl: DASH,
  clojure: SEMICOLON,
  "emacs-lisp": SEMICOLON,
  lisp: SEMICOLON,
  scheme: SEMICOLON,
  asm: SEMICOLON,
  ini: { line: [";", "#"], block: false },
  erlang: PERCENT,
  tex: PERCENT,
  latex: PERCENT,
  // `.pl` files are taken for Prolog, but most are Perl.
  prolog: { line: ["%", "#"], block: false },
  vimscript: { line: ['"'], block: false },
  viml: { line: ['"'], block: false },
  // Their comments are rare, and `#` or `//` can start ordinary text in them.
  html: { line: [], block: false },
  xml: { line: [], block: false },
  json: { line: [], block: false },
  rst: { line: [], block: false },
  asciidoc: { line: [], block: false },
};

function isProse({ language, fileName }: RewrapOptions) {
  if (["markdown", "mdx", "md"].includes(language)) return true;
  // Unknown files are called text too, and joining the lines of a config file would break it.
  return (
    /\.(?:txt|text)$/i.test(fileName) ||
    /^(?:readme|license|licence|copying|authors|changelog|notice|contributing|commit_editmsg)$/i.test(
      fileName,
    )
  );
}

/** Consecutive lines of one comment, or a whole prose file. */
interface Region {
  readonly first: number;
  /** Each line without its comment marker, or null for a line that must stay as it is. */
  readonly body: ReadonlyArray<string | null>;
  /** The column each line's body starts at. */
  readonly offsets: ReadonlyArray<number>;
  readonly prefix: string;
  /** What the first line starts with when that differs, such as an opening comment mark. */
  readonly firstPrefix?: string;
  /** The closing comment mark after the last line's text. */
  readonly suffix?: string;
  readonly comment: boolean;
}

/** One paragraph of a region: body lines `start` up to but not including `end`. */
interface Paragraph {
  readonly start: number;
  readonly end: number;
  /** Before the first line's text, such as a list item's marker. */
  readonly lead: string;
  /** Before every later line's text. */
  readonly hang: string;
  readonly texts: ReadonlyArray<string>;
  /** How far into each body line its text starts, past list and quote markers. */
  readonly skips: ReadonlyArray<number>;
}

const QUOTE = /^\s{0,3}>\s?/;
/** In a comment, `>=` can start a line. */
const COMMENT_QUOTE = /^\s{0,3}>(?:\s|$)/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(?=\S)/;
const DOC_TAG = /^(\s*)[@\\][a-zA-Z][\w-]*(?=\s|$)/;
const XML_TAG_LINE = /^\s*<\/?[\w.-]+[^>]*>\s*$/;
/** Text lined up in columns. */
const ALIGNED = /\S {3,}\S/;
const BANNER = /^\s*(?:([-=*#~_])\1{2,}|.*[\u2500-\u257f])/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
const RULE = /^\s*(?:=+|-{2,}|(?:[-*_]\s*){3,})\s*$/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
const LINK_DEFINITION = /^\s*\[[^\]]+\]:\s/;
const HTML_BLOCK = /^\s*<(?!https?:|mailto:)[!/a-zA-Z]/;
const DIRECTIVE =
  /^\s*(?:@ts-|eslint|oxlint|biome-|prettier-|stylelint|tslint|noqa\b|type:\s|pylint:|mypy:|ruff:|fmt:|shellcheck\s|nolint|#?(?:end)?region\b|vim?:\s|-\*-|SPDX-|sourceMappingURL|\/\s*<reference)/;
/** A line starting with one of these would turn into a list item, heading, quote or rule. */
const MARKER_WORD = /^(?:[-*+|]|>.*|`{3,}.*|~{3,}.*|#{1,6}|\d+[.)]|=+|-{2,}|[@\\][a-zA-Z][\w-]*)$/;
const BREAKABLE_WORD = /(?:(`+)(?:(?!\1).)+?\1|\S)+/g;

const indentOf = (text: string) => /^\s*/.exec(text)![0];
const columns = (text: string) => [...text.replaceAll("\t", "    ")].length;

function startsVerbatim(text: string, comment: boolean) {
  return (
    HEADING.test(text) ||
    RULE.test(text) ||
    LINK_DEFINITION.test(text) ||
    TABLE_DELIMITER.test(text) ||
    BANNER.test(text) ||
    ALIGNED.test(text.replace(LIST_ITEM, "")) ||
    /^\s*\|/.test(text) ||
    (comment ? DIRECTIVE.test(text) || XML_TAG_LINE.test(text) : HTML_BLOCK.test(text))
  );
}

/** Commented-out code, which joined lines would ruin. */
function looksLikeCode(texts: ReadonlyArray<string>) {
  return texts.filter((text) => /[;{}]\s*$/.test(text)).length * 2 >= texts.length;
}

/** The paragraphs of a comment or prose file that are safe to join and wrap again. */
function paragraphs(body: ReadonlyArray<string | null>, comment: boolean): Paragraph[] {
  const found: Paragraph[] = [];
  const quotePattern = comment ? COMMENT_QUOTE : QUOTE;
  /** Where the text of the list item above starts, so text lined up with it belongs to it. */
  let itemIndent = 0;
  let inExample = false;
  let index = 0;
  if (!comment && body[0] === "---") {
    const end = body.indexOf("---", 1);
    if (end > 0) index = end + 1;
  }
  while (index < body.length) {
    const text = body[index];
    if (text == null || text.trim() === "") {
      index += 1;
      continue;
    }
    const fence = FENCE.exec(text)?.[1];
    if (fence !== undefined) {
      index += 1;
      while (index < body.length && !(body[index] ?? "").trim().startsWith(fence)) index += 1;
      index += 1;
      continue;
    }
    const tag = comment ? DOC_TAG.exec(text) : null;
    if (tag) inExample = /^\s*@example\b/.test(text);
    if (inExample) {
      index += 1;
      continue;
    }
    if (indentOf(text) === "" && !LIST_ITEM.test(text)) itemIndent = 0;
    if (!comment && HTML_BLOCK.test(text)) {
      while (index < body.length && (body[index] ?? "").trim() !== "") index += 1;
      continue;
    }
    if (startsVerbatim(text, comment)) {
      index += 1;
      continue;
    }

    if (quotePattern.test(text)) {
      const start = index;
      const quoted: string[] = [];
      const marks: string[] = [];
      while (index < body.length) {
        const line = body[index];
        const mark = line == null ? undefined : quotePattern.exec(line)?.[0];
        if (line == null || mark === undefined) break;
        quoted.push(line.slice(mark.length));
        marks.push(mark);
        index += 1;
      }
      // A blank quoted line has no space after its mark, but the others do.
      const mark = marks.reduce((a, b) => (b.length > a.length ? b : a));
      for (const inner of paragraphs(quoted, false)) {
        found.push({
          ...inner,
          start: start + inner.start,
          end: start + inner.end,
          lead: mark + inner.lead,
          hang: mark + inner.hang,
          skips: inner.skips.map((skip, line) => skip + marks[inner.start + line]!.length),
        });
      }
      continue;
    }

    const item = LIST_ITEM.exec(text);
    const indent = indentOf(text);
    const extra = columns(indent) - itemIndent;
    if (!item && !tag && extra >= (comment ? 2 : 4)) {
      // An indented example or drawing.
      index += 1;
      continue;
    }
    const start = index;
    const texts = [text];
    index += 1;
    while (index < body.length) {
      const next = body[index];
      if (next == null || next.trim() === "" || FENCE.test(next)) break;
      const nextItem = LIST_ITEM.exec(next);
      // As in Markdown: a line that happens to start with a number does not open a list.
      if (nextItem && (item || /^(?:[-*+]|1[.)])$/.test(nextItem[2]!))) break;
      if (quotePattern.test(next) || (comment && DOC_TAG.test(next))) break;
      if (startsVerbatim(next, comment)) break;
      texts.push(next);
      index += 1;
    }
    const following = body[index] ?? "";
    if (TABLE_DELIMITER.test(following)) {
      while (index < body.length && (body[index] ?? "").trim() !== "") index += 1;
      continue;
    }
    // The line above a row of dashes or equals signs is a heading.
    if (/^\s*(?:=+|-{2,})\s*$/.test(following) && !item) {
      index += 1;
      continue;
    }
    if (comment && looksLikeCode(texts)) continue;

    let hang = indent;
    if (item) {
      hang = " ".repeat(columns(item[0]));
      itemIndent = columns(item[0]);
    } else if (tag) {
      hang = texts[1] === undefined ? `${indent}  ` : indentOf(texts[1]);
      itemIndent = columns(hang);
    }
    const skips = texts.map((line, offset) =>
      offset === 0 && item ? item[0].length : indentOf(line).length,
    );
    found.push({
      start,
      end: index,
      lead: item?.[0] ?? indent,
      hang,
      texts: texts.map((line, offset) => line.slice(skips[offset])),
      skips,
    });
  }
  return found;
}

function lineCommentRegion(
  lines: ReadonlyArray<string>,
  first: number,
  markers: ReadonlyArray<string>,
): Region | null {
  const parse = (line: string | undefined) => {
    if (line === undefined) return null;
    const indent = indentOf(line);
    const rest = line.slice(indent.length);
    const marker = markers.find((candidate) => rest.startsWith(candidate));
    if (marker === undefined) return null;
    // `///`, `//!` and `##` are markers of their own.
    const run = /^[/!#;%-]*/.exec(rest.slice(marker.length))![0];
    const mark = indent + marker + run;
    return { mark, content: line.slice(mark.length) };
  };
  const opening = parse(lines[first]);
  if (!opening) return null;
  const body: Array<string | null> = [];
  for (let index = first; ; index += 1) {
    const next = parse(lines[index]);
    if (!next || next.mark !== opening.mark) break;
    // `//go:build` and `#!/bin/sh` have a meaning that needs them on their own line.
    body.push(
      next.content.trim() === "" ? "" : /^\s/.test(next.content) ? next.content.slice(1) : null,
    );
  }
  return {
    first,
    body,
    offsets: body.map(() => opening.mark.length + 1),
    prefix: `${opening.mark} `,
    comment: true,
  };
}

function blockCommentRegion(lines: ReadonlyArray<string>, first: number) {
  const opener = /^\s*\{?\/\*+!?/.exec(lines[first]!)?.[0];
  if (opener === undefined) return null;
  let last = first;
  while (last < lines.length) {
    if (lines[last]!.indexOf("*/", last === first ? opener.length : 0) !== -1) break;
    last += 1;
  }
  const next = Math.min(last, lines.length - 1) + 1;
  const closer = /\s*\*+\/\}?\s*$/.exec(lines[last] ?? "")?.[0];
  const closesAt = closer === undefined ? -1 : lines[last]!.length - closer.length;
  // Code after the comment, or a banner such as `/*****/`, is left alone.
  if (closer === undefined || (last === first && closesAt < opener.length)) {
    return { next, region: null };
  }
  const indent = indentOf(opener);
  const interior = lines
    .slice(first + 1, last + 1)
    .map((line, index) => (index === last - first - 1 ? line.slice(0, closesAt) : line));
  const written = interior.filter((line) => line.trim() !== "");
  const starred = written.length > 0 && written.every((line) => /^\s*\*(?:\s|$)/.test(line));
  const prefix =
    written.length === 0
      ? opener.trimStart().startsWith("{")
        ? `${indent}    `
        : `${indent} * `
      : starred
        ? `${/^\s*\*/.exec(written[0]!)![0]} `
        : written.map(indentOf).reduce((a, b) => (b.length < a.length ? b : a));
  const opening = lines[first]!.slice(opener.length, last === first ? closesAt : undefined);
  const offsets = [
    opener.length + indentOf(opening).length,
    ...interior.map((line) =>
      starred ? (/^\s*\*\s?/.exec(line)?.[0].length ?? line.length) : prefix.length,
    ),
  ];
  const body = [opening.trim(), ...interior.map((line, index) => line.slice(offsets[index + 1]))];
  return {
    next,
    region: {
      first,
      body,
      offsets,
      prefix,
      firstPrefix: `${opener} `,
      suffix: closer.trim(),
      comment: true,
    } satisfies Region,
  };
}

function regionsOf(lines: ReadonlyArray<string>, options: RewrapOptions): Region[] {
  if (isProse(options)) {
    return [{ first: 0, body: lines, offsets: lines.map(() => 0), prefix: "", comment: false }];
  }
  const style = COMMENT_STYLES[options.language] ?? HASH;
  const regions: Region[] = [];
  let index = 0;
  while (index < lines.length) {
    const block = style.block ? blockCommentRegion(lines, index) : null;
    if (block) {
      if (block.region) regions.push(block.region);
      index = block.next;
      continue;
    }
    const region = lineCommentRegion(lines, index, style.line);
    if (region) regions.push(region);
    index += region?.body.length ?? 1;
  }
  return regions;
}

/** Fills lines greedily. The closing comment mark stays with the last word. */
function wrap(
  text: string,
  widthOf: (isFirst: boolean) => number,
  isFirstLine: boolean,
  suffix: string,
): string[] {
  const words: string[] = [];
  for (const [word] of text.matchAll(BREAKABLE_WORD)) {
    if (words.length > 0 && MARKER_WORD.test(word)) words.push(`${words.pop()!} ${word}`);
    else words.push(word);
  }
  if (suffix !== "") words.push(`${words.pop() ?? ""} ${suffix}`);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const width = widthOf(isFirstLine && lines.length === 0);
    if (line !== "" && columns(line) + 1 + columns(word) > width) {
      lines.push(line);
      line = word;
    } else {
      line = line === "" ? word : `${line} ${word}`;
    }
  }
  lines.push(line);
  return lines;
}

interface WrittenLine {
  readonly prefix: string;
  readonly text: string;
}

function rewrapParagraph(
  region: Region,
  paragraph: Paragraph,
  width: number,
): { readonly lines: WrittenLine[]; readonly before?: string; readonly after?: string } {
  const prefixAt = (isFirst: boolean) =>
    isFirst
      ? (paragraph.start === 0 && region.firstPrefix !== undefined
          ? region.firstPrefix
          : region.prefix) + paragraph.lead
      : region.prefix + paragraph.hang;
  const isLast = paragraph.end === region.body.length;
  const suffix = isLast ? (region.suffix ?? "") : "";
  // Two spaces or a backslash at the end of a Markdown line break it on purpose.
  const segments: string[][] = [[]];
  for (const [index, text] of paragraph.texts.entries()) {
    segments.at(-1)!.push(text.trimEnd());
    const breaks = !region.comment && /(?: {2,}|\\)$/.test(text);
    if (breaks && index < paragraph.texts.length - 1) segments.push([]);
  }
  const build = (firstPrefix: string, closing: string) => {
    const lines: WrittenLine[] = [];
    let line = 0;
    for (const [index, segment] of segments.entries()) {
      const ending = index === segments.length - 1 ? closing : "";
      line += segment.length;
      const wrapped = wrap(
        segment.join(" "),
        (isFirst) => width - columns(isFirst ? firstPrefix : prefixAt(false)),
        lines.length === 0,
        ending,
      );
      const hardBreak =
        index < segments.length - 1 ? /\s*$/.exec(paragraph.texts[line - 1]!)![0] : "";
      for (const [offset, text] of wrapped.entries()) {
        lines.push({
          prefix: lines.length === 0 ? firstPrefix : prefixAt(false),
          text: offset === wrapped.length - 1 ? text + hardBreak : text,
        });
      }
    }
    return lines;
  };
  const lines = build(prefixAt(true), suffix);
  // A one-line doc comment that no longer fits opens up instead of hugging its marks.
  if (
    region.body.length === 1 &&
    lines.length > 1 &&
    region.firstPrefix?.trim() === "/**" &&
    suffix !== ""
  ) {
    const opener = region.firstPrefix.trimEnd();
    return {
      lines: build(region.prefix + paragraph.lead, ""),
      before: opener,
      after: `${indentOf(opener)} ${suffix}`,
    };
  }
  return { lines };
}

/** Where each run of non-space characters is, line by line, past the first `skip` characters. */
function wordsOf(lines: ReadonlyArray<{ readonly text: string; readonly skip: number }>) {
  return lines.flatMap(({ text, skip }, line) =>
    [...text.slice(skip).matchAll(/\S+/g)].map((match) => ({
      word: match[0],
      line,
      start: skip + match.index,
      end: skip + match.index + match[0].length,
    })),
  );
}

function textBetween(
  lines: ReadonlyArray<string>,
  from: { readonly line: number; readonly character: number },
  to: { readonly line: number; readonly character: number },
) {
  if (from.line === to.line) return lines[from.line]!.slice(from.character, to.character);
  return [
    lines[from.line]!.slice(from.character),
    ...lines.slice(from.line + 1, to.line),
    lines[to.line]!.slice(0, to.character),
  ].join("\n");
}

/** Edits only the gaps between words, which leaves a caret on the word it is in. */
function gapEdits(
  first: number,
  oldLines: ReadonlyArray<{ readonly text: string; readonly skip: number }>,
  newLines: ReadonlyArray<{ readonly text: string; readonly skip: number }>,
  eol: string,
): RewrapEdit[] {
  const oldWords = wordsOf(oldLines);
  const newWords = wordsOf(newLines);
  if (
    oldWords.length !== newWords.length ||
    oldWords.some(({ word }, index) => word !== newWords[index]!.word)
  ) {
    console.warn("Rewrapping would have changed the words, so it did nothing.");
    return [];
  }
  const oldText = oldLines.map((line) => line.text);
  const newText = newLines.map((line) => line.text);
  const edits: RewrapEdit[] = [];
  for (let index = 0; index <= oldWords.length; index += 1) {
    const gap = (words: typeof oldWords, text: ReadonlyArray<string>) => {
      const before = words[index - 1];
      const after = words[index];
      const from = before
        ? { line: before.line, character: before.end }
        : { line: 0, character: 0 };
      const to = after
        ? { line: after.line, character: after.start }
        : { line: text.length - 1, character: text.at(-1)!.length };
      return { from, to, text: textBetween(text, from, to) };
    };
    const current = gap(oldWords, oldText);
    const wanted = gap(newWords, newText);
    if (current.text === wanted.text) continue;
    edits.push({
      range: {
        start: { line: first + current.from.line, character: current.from.character },
        end: { line: first + current.to.line, character: current.to.character },
      },
      newText: wanted.text.replaceAll("\n", eol),
    });
  }
  return edits;
}

/** The edits that wrap every paragraph the given line ranges touch. Code gives none. */
export function rewrapEdits(
  contents: string,
  ranges: ReadonlyArray<{ readonly first: number; readonly last: number }>,
  options: RewrapOptions,
): RewrapEdit[] {
  const eol = contents.includes("\r\n") ? "\r\n" : "\n";
  const lines = contents.split(/\r\n|\r|\n/);
  const touched = (first: number, last: number) =>
    ranges.some((range) => range.first <= last && range.last >= first);
  const edits: RewrapEdit[] = [];
  for (const region of regionsOf(lines, options)) {
    if (!touched(region.first, region.first + region.body.length - 1)) continue;
    for (const paragraph of paragraphs(region.body, region.comment)) {
      const first = region.first + paragraph.start;
      const last = region.first + paragraph.end - 1;
      if (!touched(first, last)) continue;
      const result = rewrapParagraph(region, paragraph, options.width);
      const oldLines = paragraph.skips.map((skip, index) => ({
        text: lines[first + index]!,
        skip: region.offsets[paragraph.start + index]! + skip,
      }));
      const newLines = [
        ...(result.before === undefined
          ? []
          : [{ text: result.before, skip: result.before.length }]),
        ...result.lines.map(({ prefix, text }) => ({
          text: prefix + text,
          skip: prefix.length,
        })),
      ];
      if (result.after !== undefined) {
        newLines.push({ text: result.after, skip: result.after.length - region.suffix!.length });
      }
      edits.push(...gapEdits(first, oldLines, newLines, eol));
    }
  }
  return edits;
}

function lineStarts(text: string) {
  return [0, ...[...text.matchAll(/\r\n|\r|\n/g)].map((match) => match.index + match[0].length)];
}

/** Where a position lands: beside the word it was beside, and never pushed on into the next one. */
export function positionAfterEdits(
  before: string,
  after: string,
  edits: ReadonlyArray<RewrapEdit>,
  position: RewrapPosition,
): RewrapPosition {
  const starts = lineStarts(before);
  const offsetOf = ({ line, character }: RewrapPosition) => starts[line]! + character;
  const offset = offsetOf(position);
  let moved = offset;
  for (const { range, newText } of edits) {
    const start = offsetOf(range.start);
    const end = offsetOf(range.end);
    if (end <= offset && start < offset) moved += newText.length - (end - start);
    else if (start < offset) moved -= offset - start;
  }
  const newStarts = lineStarts(after);
  const line = newStarts.findLastIndex((start) => start <= moved);
  return { line, character: moved - newStarts[line]! };
}

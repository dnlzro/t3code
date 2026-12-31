import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";

import type { DiffEditTarget } from "./diffDraftStore";

export const DEFAULT_WRAP_WIDTH = 80;

/** An EditorConfig section name as a pattern for a path below the file that holds it. */
function sectionPattern(glob: string): RegExp | null {
  let source = "";
  let depth = 0;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === "\\" && index + 1 < glob.length) {
      index += 1;
      source += glob[index]!.replace(/[^\w\s]/g, "\\$&");
    } else if (char === "*") {
      if (glob[index + 1] === "*") {
        index += 1;
        source += ".*";
      } else source += "[^/]*";
    } else if (char === "?") source += "[^/]";
    else if (char === "[" && glob.includes("]", index)) {
      const end = glob.indexOf("]", index);
      const set = glob.slice(index + 1, end).replace(/[\\[\]^]/g, "\\$&");
      source += set.startsWith("!") ? `[^${set.slice(1)}]` : `[${set}]`;
      index = end;
    } else if (char === "{" && glob.includes("}", index)) {
      const range = /^\{(-?\d+)\.\.(-?\d+)\}/.exec(glob.slice(index));
      if (range) {
        source += "-?\\d+";
        index += range[0].length - 1;
      } else {
        depth += 1;
        source += "(?:";
      }
    } else if (char === "}" && depth > 0) {
      depth -= 1;
      source += ")";
    } else if (char === "," && depth > 0) source += "|";
    else source += char.replace(/[^\w\s]/g, "\\$&");
  }
  const anchored = glob.includes("/");
  try {
    return new RegExp(`^${anchored ? "" : "(?:.*/)?"}${source.replace(/^\\\//, "")}$`);
  } catch {
    return null;
  }
}

/** The `max_line_length` one `.editorconfig` gives a path below it, and whether to look no higher. */
export function readMaxLineLength(
  contents: string,
  path: string,
): { readonly root: boolean; readonly value: string | null } {
  let root = false;
  let value: string | null = null;
  let applies: boolean | null = null;
  for (const line of contents.split(/\r\n|\r|\n/)) {
    const text = line.trim();
    if (text === "" || text.startsWith("#") || text.startsWith(";")) continue;
    const section = /^\[(.*)\]$/.exec(text)?.[1];
    if (section !== undefined) {
      applies = sectionPattern(section)?.test(path) ?? false;
      continue;
    }
    const [, name, setting] = /^([^=:]+?)\s*[=:]\s*(.*)$/.exec(text) ?? [];
    if (name === undefined || setting === undefined) continue;
    const key = name.toLowerCase();
    if (applies === null) root ||= key === "root" && setting.toLowerCase() === "true";
    else if (applies && key === "max_line_length") value = setting.toLowerCase();
  }
  return { root, value };
}

/** The nearest `max_line_length` between the file and its project folder. */
export async function resolveWrapWidth(
  relativePath: string,
  read: (relativePath: string) => Promise<string | null>,
): Promise<number> {
  const folders = relativePath.split("/").slice(0, -1);
  const candidates = Array.from({ length: folders.length + 1 }, (_, depth) =>
    [...folders.slice(0, folders.length - depth), ""].join("/"),
  );
  const files = await Promise.all(
    candidates.map((folder) => read(`${folder}.editorconfig`).catch(() => null)),
  );
  for (const [index, contents] of files.entries()) {
    if (contents === null) continue;
    const { root, value } = readMaxLineLength(
      contents,
      relativePath.slice(candidates[index]!.length),
    );
    // `off` and `unset` name no column to wrap at, and hide any setting further up.
    if (value !== null) return /^[1-9]\d*$/.test(value) ? Number(value) : DEFAULT_WRAP_WIDTH;
    if (root) break;
  }
  return DEFAULT_WRAP_WIDTH;
}

export function wrapWidthFor({ environmentId, cwd, relativePath }: DiffEditTarget) {
  return resolveWrapWidth(relativePath, async (path) => {
    const result = await executeAtomQuery(
      appAtomRegistry,
      projectEnvironment.readFile({
        environmentId,
        input: { cwd, relativePath: path, allowMissing: true },
      }),
      { label: "Read .editorconfig", reportFailure: false, refresh: true },
    );
    return result._tag === "Success" && result.value.exists !== false
      ? result.value.contents
      : null;
  });
}

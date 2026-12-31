import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { uniformLineEndings } from "@pierre/diffs";
import { fileContentRevision } from "@t3tools/shared/fileContentRevision";
import { create } from "zustand";

import { createMemoryStorage, resolveStorage } from "~/lib/storage";

/** The working-tree file a diff row edits. */
export interface DiffEditTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly relativePath: string;
}

export type DiffWriteOutcome = "saved" | "changed-on-disk" | "unknown" | "failed";

/** Writes the file; without `ifRevisions` it replaces whatever is there. */
export type DiffFileWriter = (
  target: DiffEditTarget,
  contents: string,
  ifRevisions: ReadonlyArray<string> | null,
) => Promise<DiffWriteOutcome>;

export interface DiffDocument {
  readonly target: DiffEditTarget;
  /** The text last read from, or written to, disk. */
  readonly baseline: string;
  /** What the editor holds. It only reaches the disk when the person saves. */
  readonly text: string;
  readonly saving: boolean;
  readonly changedOnDisk: boolean;
  /** Texts of saves that got no answer, so they do not look like somebody else's change. */
  readonly unanswered: ReadonlyArray<string>;
  /** Counts finished saves, so a read that began before one can be told apart. */
  readonly saves: number;
}

interface DiffDraftState {
  readonly documents: Readonly<Record<string, DiffDocument>>;
}

export const DIFF_DRAFT_STORAGE_KEY = "t3code:diff-drafts:v1";
const PERSIST_DELAY_MS = 300;

export function diffDraftKey({ environmentId, cwd, relativePath }: DiffEditTarget): string {
  return JSON.stringify([environmentId, cwd, relativePath]);
}

export function isDiffDocumentDirty(document: DiffDocument | undefined): boolean {
  return document !== undefined && document.text !== document.baseline;
}

function openStorage() {
  try {
    return resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);
  } catch {
    return createMemoryStorage();
  }
}
const storage = openStorage();

type StoredDraft = Pick<DiffDocument, "target" | "baseline" | "text">;

function isStoredDraft(value: unknown): value is StoredDraft {
  const draft = value as StoredDraft | null;
  return (
    typeof draft?.baseline === "string" &&
    typeof draft.text === "string" &&
    typeof draft.target?.environmentId === "string" &&
    typeof draft.target.cwd === "string" &&
    typeof draft.target.relativePath === "string"
  );
}

/** Quitting the app must not lose an unsaved edit, and it cannot ask first on desktop. */
export function readStoredDiffDrafts(raw: string | null): Record<string, DiffDocument> {
  const documents: Record<string, DiffDocument> = {};
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? "[]");
  } catch {
    return documents;
  }
  if (!Array.isArray(stored)) return documents;
  for (const draft of stored.filter(isStoredDraft)) {
    documents[diffDraftKey(draft.target)] = {
      target: draft.target,
      baseline: draft.baseline,
      text: draft.text,
      saving: false,
      changedOnDisk: false,
      unanswered: [],
      saves: 0,
    };
  }
  return documents;
}

export const useDiffDraftStore = create<DiffDraftState>(() => ({
  documents: readStoredDiffDrafts(storage.getItem(DIFF_DRAFT_STORAGE_KEY) as string | null),
}));

let persistTimer: ReturnType<typeof setTimeout> | undefined;

export function persistDiffDrafts(): void {
  clearTimeout(persistTimer);
  persistTimer = undefined;
  const drafts = Object.values(useDiffDraftStore.getState().documents)
    .filter(isDiffDocumentDirty)
    .map(({ target, baseline, text }): StoredDraft => ({ target, baseline, text }));
  if (drafts.length === 0) storage.removeItem(DIFF_DRAFT_STORAGE_KEY);
  else storage.setItem(DIFF_DRAFT_STORAGE_KEY, JSON.stringify(drafts));
}

if (typeof window !== "undefined") {
  window.addEventListener?.("pagehide", () => {
    if (persistTimer !== undefined) persistDiffDrafts();
  });
}

function put(key: string, document: DiffDocument | null): void {
  useDiffDraftStore.setState(({ documents }) => {
    const { [key]: _previous, ...others } = documents;
    return { documents: document === null ? others : { ...others, [key]: document } };
  });
  persistTimer ??= setTimeout(persistDiffDrafts, PERSIST_DELAY_MS);
}

export function getDiffDocument(key: string): DiffDocument | undefined {
  return useDiffDraftStore.getState().documents[key];
}

/** Takes in the text just read from disk. An unsaved edit is kept, and marked if the file moved on. */
export function openDiffDocument(target: DiffEditTarget, diskText: string): DiffDocument {
  const key = diffDraftKey(target);
  const current = getDiffDocument(key);
  let next: DiffDocument;
  if (current === undefined) {
    next = {
      target,
      baseline: diskText,
      text: diskText,
      saving: false,
      changedOnDisk: false,
      unanswered: [],
      saves: 0,
    };
  } else if (!isDiffDocumentDirty(current) || current.text === diskText) {
    next = { ...current, baseline: diskText, text: diskText, changedOnDisk: false, unanswered: [] };
  } else if (current.unanswered.includes(diskText)) {
    next = { ...current, baseline: diskText, changedOnDisk: false, unanswered: [] };
  } else {
    next = { ...current, changedOnDisk: current.baseline !== diskText };
  }
  put(key, next);
  return next;
}

export function editDiffDocument(key: string, editorText: string): void {
  const current = getDiffDocument(key);
  if (!current) return;
  // The editor uses one line ending throughout; undoing back to the disk text restores mixed ones.
  const text = editorText === uniformLineEndings(current.baseline) ? current.baseline : editorText;
  if (text !== current.text) put(key, { ...current, text });
}

/** Drops the unsaved edit, unless a save is about to put it on disk. */
export function resetDiffDocument(key: string): DiffDocument | null {
  const current = getDiffDocument(key);
  if (!current || current.saving) return null;
  const next = { ...current, text: current.baseline, changedOnDisk: false };
  put(key, next);
  return next;
}

export function closeDiffDocument(key: string): void {
  if (getDiffDocument(key)) put(key, null);
}

/** Saves the text the editor holds now. Resolves to null when there is nothing to save. */
export async function saveDiffDocument(
  key: string,
  write: DiffFileWriter,
  { overwrite = false }: { readonly overwrite?: boolean } = {},
): Promise<DiffWriteOutcome | null> {
  const document = getDiffDocument(key);
  if (!document || document.saving || !isDiffDocumentDirty(document)) return null;
  const sent = document.text;
  put(key, { ...document, saving: true });
  let outcome: DiffWriteOutcome;
  try {
    outcome = await write(
      document.target,
      sent,
      overwrite ? null : [document.baseline, ...document.unanswered].map(fileContentRevision),
    );
  } catch (error) {
    console.error(error);
    outcome = "failed";
  }
  const latest = getDiffDocument(key);
  if (!latest) return outcome;
  if (outcome === "saved") {
    put(key, {
      ...latest,
      baseline: sent,
      saving: false,
      changedOnDisk: false,
      unanswered: [],
      saves: latest.saves + 1,
    });
  } else {
    put(key, {
      ...latest,
      saving: false,
      changedOnDisk: latest.changedOnDisk || outcome === "changed-on-disk",
      unanswered: outcome === "unknown" ? [...latest.unanswered, sent] : latest.unanswered,
    });
  }
  return outcome;
}

import { type FileDiffMetadata, parseDiffFromFile } from "@pierre/diffs";

import {
  closeDiffDocument,
  diffDraftKey,
  getDiffDocument,
  isDiffDocumentDirty,
  openDiffDocument,
  resetDiffDocument,
  type DiffEditTarget,
} from "./diffDraftStore";

const DIFF_CONTEXT_LINES = 3;
const SYMLINK_OR_SUBMODULE_MODES = new Set(["120000", "160000"]);

export interface DiffEditSource {
  readonly fileKey: string;
  readonly fileVersion: number;
  readonly fileDiff: FileDiffMetadata;
  readonly target: DiffEditTarget;
}

export type DiffContentsReader = (
  fileDiff: FileDiffMetadata,
) => Promise<{ readonly oldContents: string; readonly newContents: string }>;

/** Text the diff ends at in the working tree. Anything else, such as a deleted file, has none. */
export function isEditableFileDiff(fileDiff: FileDiffMetadata): boolean {
  return (
    fileDiff.type !== "deleted" &&
    fileDiff.hunks.length > 0 &&
    !SYMLINK_OR_SUBMODULE_MODES.has(fileDiff.mode ?? "") &&
    !SYMLINK_OR_SUBMODULE_MODES.has(fileDiff.prevMode ?? "")
  );
}

let lastBuild = 0;

/** A complete diff, which the editor needs: a patch only holds the lines around each change. */
export function buildEditableDiff(
  source: FileDiffMetadata,
  oldContents: string,
  newContents: string,
  ignoreWhitespace: boolean,
): FileDiffMetadata {
  lastBuild += 1;
  const { name, prevName, type } = source;
  const file = (contents: string, side: string) => ({
    name,
    contents,
    cacheKey: `diff-edit:${side}:${lastBuild}`,
    ...(source.lang ? { lang: source.lang } : {}),
  });
  const diff = parseDiffFromFile(
    type === "new" ? null : file(oldContents, "old"),
    file(newContents, "new"),
    { context: DIFF_CONTEXT_LINES, ignoreWhitespace },
  );
  // An emptied file parses as deleted, and a rename as a plain change.
  diff.type = type;
  if (prevName !== undefined) diff.prevName = prevName;
  return diff;
}

export interface DiffEditSession {
  readonly target: DiffEditTarget;
  readonly source: FileDiffMetadata;
  /** The patch version these contents were read for. */
  readonly sourceVersion: number;
  readonly oldContents: string;
  /** What the viewer was given. The editor moves on from it, so it is replaced only on purpose. */
  readonly diff: FileDiffMetadata;
  readonly version: number;
  /** The same file with the edits made since, for comments to quote. */
  readonly live: {
    readonly text: string;
    readonly diff: FileDiffMetadata;
    readonly version: number;
  };
}

interface DiffEditSnapshot {
  readonly sessions: ReadonlyMap<string, DiffEditSession>;
  /** The patch version whose contents could not be read. */
  readonly failures: ReadonlyMap<string, number>;
}

/**
 * The files one mounted diff viewer has opened for editing. A viewer keeps its editors only while it
 * is mounted, so these live as long as it does; the text itself is in the draft store.
 */
export class DiffEditSessions {
  #snapshot: DiffEditSnapshot = { sessions: new Map(), failures: new Map() };
  readonly #loading = new Set<string>();
  readonly #listeners = new Set<() => void>();
  // Versions share a field with content hashes, which are never negative.
  #version = 0;

  readonly subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  };

  readonly read = () => this.#snapshot;

  #publish(next: Partial<DiffEditSnapshot>) {
    this.#snapshot = { ...this.#snapshot, ...next };
    for (const listener of this.#listeners) listener();
  }

  #put(fileKey: string, session: DiffEditSession) {
    this.#publish({ sessions: new Map(this.#snapshot.sessions).set(fileKey, session) });
  }

  #build(source: FileDiffMetadata, oldContents: string, text: string, ignoreWhitespace: boolean) {
    const diff = buildEditableDiff(source, oldContents, text, ignoreWhitespace);
    this.#version -= 1;
    return { diff, version: this.#version, live: { text, diff, version: this.#version } };
  }

  /** Reads the file unless it was already read for this version of its patch. */
  async open(
    source: DiffEditSource,
    read: DiffContentsReader,
    ignoreWhitespace: boolean,
    force = false,
  ): Promise<void> {
    const { fileKey, fileVersion, fileDiff, target } = source;
    if (this.#loading.has(fileKey)) return;
    if (
      !force &&
      (this.#snapshot.sessions.get(fileKey)?.sourceVersion === fileVersion ||
        this.#snapshot.failures.get(fileKey) === fileVersion)
    ) {
      return;
    }
    const key = diffDraftKey(target);
    if (getDiffDocument(key)?.saving) return;
    const saves = getDiffDocument(key)?.saves ?? 0;
    this.#loading.add(fileKey);
    try {
      const { oldContents, newContents } = await read(fileDiff);
      const before = getDiffDocument(key);
      // A save finished, or is still running: this text may predate it. The next render reads again.
      if (before?.saving || (before?.saves ?? 0) !== saves) return void this.#publish({});
      const session = this.#snapshot.sessions.get(fileKey);
      const document = openDiffDocument(target, newContents);
      const shown = before !== undefined && before.text === document.text;
      if (session && shown && session.oldContents === oldContents) {
        this.#put(fileKey, { ...session, source: fileDiff, sourceVersion: fileVersion });
      } else {
        this.#put(fileKey, {
          target,
          source: fileDiff,
          sourceVersion: fileVersion,
          oldContents,
          ...this.#build(fileDiff, oldContents, document.text, ignoreWhitespace),
        });
      }
    } catch (error) {
      console.warn("Could not open a diff file for editing.", error);
      this.#publish({ failures: new Map(this.#snapshot.failures).set(fileKey, fileVersion) });
    } finally {
      this.#loading.delete(fileKey);
    }
  }

  /** Puts the saved text back in the editor, then takes in whatever the disk holds by now. */
  discard(source: DiffEditSource, read: DiffContentsReader, ignoreWhitespace: boolean) {
    const { fileKey, target } = source;
    const reset = resetDiffDocument(diffDraftKey(target));
    const session = this.#snapshot.sessions.get(fileKey);
    if (!session) return closeUnlessDirty(target);
    if (!reset) return;
    this.#put(fileKey, {
      ...session,
      ...this.#build(session.source, session.oldContents, reset.text, ignoreWhitespace),
    });
    void this.open(source, read, ignoreWhitespace, true);
  }

  /** Brings the diff that comments quote up to the text in the editor. */
  settle(fileKey: string, ignoreWhitespace: boolean): FileDiffMetadata | undefined {
    const session = this.#snapshot.sessions.get(fileKey);
    if (!session) return undefined;
    const text = getDiffDocument(diffDraftKey(session.target))?.text;
    if (text === undefined || text === session.live.text) return session.live.diff;
    const diff = buildEditableDiff(session.source, session.oldContents, text, ignoreWhitespace);
    this.#version -= 1;
    this.#put(fileKey, { ...session, live: { text, diff, version: this.#version } });
    return diff;
  }

  /** Forgets files the viewer no longer lists; it dropped their editors too. */
  retain(fileKeys: ReadonlySet<string>) {
    const sessions = [...this.#snapshot.sessions];
    const kept = sessions.filter(([fileKey]) => fileKeys.has(fileKey));
    if (kept.length === sessions.length) return;
    for (const [fileKey, session] of sessions) {
      if (!fileKeys.has(fileKey)) closeUnlessDirty(session.target);
    }
    this.#publish({ sessions: new Map(kept) });
  }

  close() {
    for (const session of this.#snapshot.sessions.values()) closeUnlessDirty(session.target);
    this.#publish({ sessions: new Map(), failures: new Map() });
  }
}

function closeUnlessDirty(target: DiffEditTarget) {
  const key = diffDraftKey(target);
  const document = getDiffDocument(key);
  if (document && !document.saving && !isDiffDocumentDirty(document)) closeDiffDocument(key);
}

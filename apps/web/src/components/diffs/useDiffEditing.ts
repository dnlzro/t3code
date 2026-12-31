import type { FileDiffMetadata } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { use, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { isEditableFocused } from "~/lib/editableFocus";
import { isElementOfAnyWindow, OwnerWindowContext } from "~/lib/ownerWindow";
import { isMacPlatform } from "~/lib/utils";

import { diffDraftKey, type DiffEditTarget, editDiffDocument } from "./diffDraftStore";
import {
  type DiffContentsReader,
  type DiffEditSource,
  DiffEditSessions,
  isEditableFileDiff,
} from "./diffEditSessions";
import { saveDiffFile } from "./saveDiffFile";

/** How long typing must pause before comments follow the lines it moved. */
const SETTLE_DELAY_MS = 250;

export interface DiffEditing {
  /** The file on disk behind a diff path, or null when it cannot be named for sure. */
  readonly targetFor: (filePath: string) => DiffEditTarget | null;
  readonly readContents: DiffContentsReader;
  readonly ignoreWhitespace: boolean;
  /** The saved file changed the diff itself. */
  readonly onSaved: () => void;
}

interface SourceFile {
  readonly fileDiff: FileDiffMetadata;
  readonly filePath: string;
  readonly fileKey: string;
  readonly fileVersion: number;
  readonly collapsed: boolean;
  readonly folded?: boolean;
}

export const createDiffEditor: EditorFactory<never, undefined> = (type, options, editStateKey) =>
  new Editor(type, options, editStateKey);

function isPending(fileDiff: FileDiffMetadata) {
  return fileDiff.cacheKey?.endsWith(":pending") === true;
}

/** Swaps each opened file's patch for its editable diff, and keeps that one through refreshes. */
export function useDiffEditing(
  sourceFiles: ReadonlyArray<SourceFile>,
  editing: DiffEditing | undefined,
) {
  const [sessions] = useState(() => new DiffEditSessions());
  const { sessions: opened, failures } = useSyncExternalStore(sessions.subscribe, sessions.read);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ignoreWhitespace = editing?.ignoreWhitespace ?? false;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the viewer drops a removed file's editor, so its session must not outlive the row
  useEffect(() => sessions.retain(new Set(sourceFiles.map((file) => file.fileKey))));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sessions belong to this mounted viewer's editors
  useEffect(
    () => () => {
      clearTimeout(settleTimer.current);
      sessions.close();
    },
    [sessions],
  );

  const files = sourceFiles.map((file) => {
    const session = opened.get(file.fileKey);
    if (!session) {
      return {
        ...file,
        editable: false,
        quotedDiff: file.fileDiff,
        quotedVersion: file.fileVersion,
      };
    }
    return {
      ...file,
      fileDiff: session.diff,
      fileVersion: session.version,
      // A refresh lists the file without its patch for a moment. The editor stays up meanwhile.
      collapsed: file.folded ?? file.collapsed,
      editable: true,
      quotedDiff: session.live.diff,
      quotedVersion: session.live.version,
    };
  });

  const sourceOf = (fileKey: string): (DiffEditSource & { readonly folded: boolean }) | null => {
    const file = sourceFiles.find((candidate) => candidate.fileKey === fileKey);
    const target = file && editing?.targetFor(file.filePath);
    if (!file || !target) return null;
    const { fileDiff, fileVersion } = file;
    return { fileKey, fileDiff, fileVersion, target, folded: file.folded ?? file.collapsed };
  };

  const settle = (fileKey: string) => {
    clearTimeout(settleTimer.current);
    sessions.settle(fileKey, ignoreWhitespace);
    return sessions.read().sessions.get(fileKey)?.live;
  };
  const settleStable = useStableCallback(settle);

  const change = (fileKey: string, contents: string, quoted: boolean) => {
    const session = sessions.read().sessions.get(fileKey);
    if (!session) return;
    editDiffDocument(diffDraftKey(session.target), contents);
    if (!quoted) return;
    clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => settleStable(fileKey), SETTLE_DELAY_MS);
  };

  const save = (fileKey: string) => {
    const target = opened.get(fileKey)?.target;
    if (!target) return;
    // The shortcut never overwrites somebody else's change; the header's button asks for that.
    void saveDiffFile(target).then((saved) => saved && editing?.onSaved());
  };

  const controls = (fileKey: string) => {
    const source = sourceOf(fileKey);
    if (!source || !editing) return null;
    const { fileDiff, fileVersion, folded, target } = source;
    const pending = isPending(fileDiff);
    if (!pending && !isEditableFileDiff(fileDiff)) return null;
    return {
      target,
      readOnly: !opened.has(fileKey) && failures.get(fileKey) === fileVersion,
      open:
        folded || pending
          ? null
          : () => void sessions.open(source, editing.readContents, ignoreWhitespace),
      onSaved: editing.onSaved,
      onDiscard: () => sessions.discard(source, editing.readContents, ignoreWhitespace),
    };
  };

  return { files, settle, change, save, controls };
}

/**
 * Mod+S in an editor saves the file it is in. On the window: the composer's stash shortcut has the
 * same key there and leaves it to a focused editor, but stops it on the way down.
 */
export function useDiffSaveShortcut(
  surface: HTMLElement | null,
  save: (fileKey: string) => void,
): void {
  const view = use(OwnerWindowContext) ?? window;
  const onKeyDown = useStableCallback((event: KeyboardEvent) => {
    const mod = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
    if (!mod || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
    const host = event
      .composedPath()
      .filter(isElementOfAnyWindow)
      .find((node) => node.localName === "diffs-container");
    if (!host || !surface?.contains(host) || !isEditableFocused(host)) return;
    event.preventDefault();
    if (event.repeat) return;
    const fileKey = host.querySelector("[data-diff-file-key]")?.getAttribute("data-diff-file-key");
    if (fileKey) save(fileKey);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a window capture listener for the save shortcut
  useEffect(() => {
    view.addEventListener("keydown", onKeyDown, true);
    return () => view.removeEventListener("keydown", onKeyDown, true);
  }, [onKeyDown, view]);
}

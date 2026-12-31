import { useGT } from "gt-react";
import { LockIcon } from "lucide-react";
import { useEffect } from "react";

import { requestConfirmDialog } from "~/confirmDialog";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  closeDiffDocument,
  diffDraftKey,
  type DiffEditTarget,
  isDiffDocumentDirty,
  resetDiffDocument,
  useDiffDraftStore,
} from "./diffDraftStore";
import { saveDiffFile } from "./saveDiffFile";
import type { DiffEditing } from "./useDiffEditing";

function DiffDraftButtons({
  target,
  onSave,
  onDiscard,
}: {
  target: DiffEditTarget;
  onSave: (overwrite: boolean) => void;
  onDiscard: () => void;
}) {
  const gt = useGT();
  const key = diffDraftKey(target);
  const saving = useDiffDraftStore((store) => store.documents[key]?.saving === true);
  const changedOnDisk = useDiffDraftStore((store) => store.documents[key]?.changedOnDisk === true);
  return (
    <span className="ms-1 inline-flex shrink-0 items-center gap-1 text-2xs">
      <span className="text-warning-foreground" role="status">
        {changedOnDisk ? gt`Changed on disk` : gt`Unsaved`}
      </span>
      <Button size="micro" disabled={saving} onClick={() => onSave(changedOnDisk)}>
        {changedOnDisk
          ? gt({ context: "verb, replaces the file on disk with the unsaved edit" })`Overwrite`
          : gt({ context: "verb, writes the unsaved edit to the file" })`Save`}
      </Button>
      <Button size="micro" variant="ghost" disabled={saving} onClick={onDiscard}>
        {gt({ context: "verb, drops the unsaved edit" })`Discard`}
      </Button>
    </span>
  );
}

/** A file header's save state. While it is on screen and unfolded it opens the file for editing. */
export function DiffEditControls({
  target,
  readOnly,
  open,
  onSaved,
  onDiscard,
}: {
  target: DiffEditTarget;
  readOnly: boolean;
  open: (() => void) | null;
  onSaved: () => void;
  onDiscard: () => void;
}) {
  const gt = useGT();
  const key = diffDraftKey(target);
  const dirty = useDiffDraftStore((store) => isDiffDocumentDirty(store.documents[key]));
  // A read is refused while a save runs, so the end of one asks again.
  const saving = useDiffDraftStore((store) => store.documents[key]?.saving === true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads a file's contents once its header scrolls into view; opening a file that is already open does nothing
  useEffect(() => {
    if (!saving) open?.();
  }, [open, saving]);
  if (dirty) {
    return (
      <DiffDraftButtons
        target={target}
        onSave={(overwrite) => {
          void saveDiffFile(target, { overwrite }).then((saved) => saved && onSaved());
        }}
        onDiscard={onDiscard}
      />
    );
  }
  if (!readOnly) return null;
  const label = gt`This file could not be opened for editing.`;
  return (
    <SharedTooltipTrigger
      render={<span className="ms-1 inline-flex" role="img" aria-label={label} />}
      label={label}
    >
      <LockIcon className="size-3 text-muted-foreground" />
    </SharedTooltipTrigger>
  );
}

/** Unsaved edits of files the shown diff does not list, so none is ever out of reach. */
export function HiddenDiffDrafts({
  environmentId,
  cwd,
  files,
  editing,
  onSaved,
}: {
  environmentId: string;
  cwd: string;
  files: ReadonlyArray<{ readonly filePath: string }>;
  editing: DiffEditing | undefined;
  onSaved: () => void;
}) {
  const gt = useGT();
  const documents = useDiffDraftStore((store) => store.documents);
  const shownPaths = new Set(
    editing ? files.map((file) => editing.targetFor(file.filePath)?.relativePath) : [],
  );
  const hidden = Object.values(documents).filter(
    (document) =>
      isDiffDocumentDirty(document) &&
      document.target.environmentId === environmentId &&
      document.target.cwd === cwd &&
      !shownPaths.has(document.target.relativePath),
  );
  if (hidden.length === 0) return null;
  const discard = async (target: DiffEditTarget) => {
    // There is no editor here to undo this in.
    const confirmed =
      (await requestConfirmDialog(
        gt`Discard the unsaved edits in ${{ path: target.relativePath }}?`,
        { variant: "destructive" },
      )) ?? false;
    if (confirmed && resetDiffDocument(diffDraftKey(target))) {
      closeDiffDocument(diffDraftKey(target));
    }
  };
  return (
    <ul className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
      {hidden.map(({ target }) => (
        <li key={target.relativePath} className="flex min-w-0 items-center gap-1">
          <span className="truncate">{target.relativePath}</span>
          <DiffDraftButtons
            target={target}
            onSave={(overwrite) => {
              void saveDiffFile(target, { overwrite }).then((saved) => {
                if (!saved) return;
                closeDiffDocument(diffDraftKey(target));
                onSaved();
              });
            }}
            onDiscard={() => void discard(target)}
          />
        </li>
      ))}
    </ul>
  );
}

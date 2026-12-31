import { uniformLineEndings } from "@pierre/diffs";
import {
  Editor,
  type EditorFactory,
  type EditorInitialState,
  type EditorType,
  type TextDocument,
} from "@pierre/diffs/edit";

const MAX_CLOSED_DOCUMENTS = 50;

/** Documents of closed editors, oldest first. An open editor's is never here, so none is shared. */
const closedDocuments = new Map<string, TextDocument<EditorType, never>>();

function keepDocument(key: string, document: TextDocument<EditorType, never>) {
  closedDocuments.delete(key);
  if (!document.canUndo && !document.canRedo) return;
  // Comments come and go while the file is closed; undo must not put an old set back.
  for (const entry of [...document.history.undoStack, ...document.history.redoStack]) {
    delete entry.lineAnnotationsBefore;
    delete entry.lineAnnotationsAfter;
  }
  closedDocuments.set(key, document);
  if (closedDocuments.size > MAX_CLOSED_DOCUMENTS) {
    closedDocuments.delete(closedDocuments.keys().next().value!);
  }
}

/** Drops a file's history unless it leads to this text, such as when the file changed on disk. */
export function matchDiffUndoHistory(key: string, text: string): void {
  const document = closedDocuments.get(key);
  if (document && uniformLineEndings(document.getText()) !== uniformLineEndings(text)) {
    closedDocuments.delete(key);
  }
}

class DiffEditor<EType extends EditorType> extends Editor<EType, never, undefined> {
  readonly #historyKey: string | undefined;

  constructor(
    type: EType,
    options: ConstructorParameters<typeof Editor<EType, never, undefined>>[1],
    historyKey: string | undefined,
  ) {
    const document = historyKey === undefined ? undefined : closedDocuments.get(historyKey);
    if (historyKey !== undefined) closedDocuments.delete(historyKey);
    super(type, {
      ...options,
      ...(document ? { initialState: { type, document } as EditorInitialState<EType, never> } : {}),
    });
    this.#historyKey = historyKey;
  }

  override cleanUp(reason?: Parameters<Editor["cleanUp"]>[0]) {
    // A recycled editor, such as a folded file's, still holds its document.
    const key = reason === "recycle" ? undefined : this.#historyKey;
    const document = key === undefined ? undefined : this.getEditState()?.document;
    super.cleanUp(reason);
    if (key !== undefined && document) keepDocument(key, document);
  }

  /**
   * Keeps the undo history when a commit moves the diff's old side. The library starts a fresh one
   * then, but the history only holds edits to the new side.
   */
  override __replaceDocument(...args: Parameters<Editor<EType, never>["__replaceDocument"]>) {
    const [file, , lineAnnotations] = args;
    super.__replaceDocument(file, false, lineAnnotations);
  }
}

/**
 * Editors whose undo history outlives them. The library can keep history by key itself, but only for
 * an unchanged old side, and it throws when two viewers show the same file.
 */
export const createDiffEditor: EditorFactory<never, undefined> = (type, options, historyKey) =>
  new DiffEditor(type, options, historyKey);

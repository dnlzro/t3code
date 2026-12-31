import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ReviewDiffPreviewSource } from "@t3tools/contracts/review";

import { resolveDiffPathForWorkspace } from "~/diffFileActions";
import { readGitDiffFileContents } from "~/lib/diffFileContents";
import { resolveFileDiffPath } from "~/lib/diffRendering";

import type { DiffEditing } from "./useDiffEditing";

/** Edits a Git diff whose new side is the working tree, so uncommitted or branch changes. */
export function gitDiffEditing({
  environmentId,
  editCwd,
  repositoryRoot,
  previewCwd,
  source,
  getDiffFileContents,
  ignoreWhitespace,
  onSaved,
}: {
  readonly environmentId: EnvironmentId;
  readonly editCwd: string;
  readonly repositoryRoot: string | undefined;
  readonly previewCwd: string;
  readonly source: Pick<ReviewDiffPreviewSource, "kind" | "baseRef" | "headRef">;
  readonly getDiffFileContents: Parameters<typeof readGitDiffFileContents>[0];
  readonly ignoreWhitespace: boolean;
  readonly onSaved: () => void;
}): DiffEditing {
  return {
    targetFor: (filePath) => {
      // Without the repository's root, a path below it could name another file.
      if (repositoryRoot === undefined) return null;
      const relativePath = resolveDiffPathForWorkspace({
        filePath,
        workspaceRoot: editCwd,
        repositoryRoot,
      });
      return relativePath === null ? null : { environmentId, cwd: editCwd, relativePath };
    },
    readContents: (fileDiff) => {
      const newPath = resolveFileDiffPath(fileDiff);
      return readGitDiffFileContents(
        getDiffFileContents,
        {
          environmentId,
          cwd: previewCwd,
          sourceKind: source.kind,
          baseRef: source.baseRef,
          headRef: source.headRef,
        },
        {
          changeType: fileDiff.type,
          oldPath: fileDiff.prevName
            ? resolveFileDiffPath({ ...fileDiff, name: fileDiff.prevName })
            : newPath,
          newPath,
        },
      );
    },
    ignoreWhitespace,
    onSaved,
  };
}

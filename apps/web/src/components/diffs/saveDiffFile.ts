import {
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ProjectWriteFileError } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";

import {
  diffDraftKey,
  type DiffEditTarget,
  type DiffFileWriter,
  saveDiffDocument,
} from "./diffDraftStore";

const isProjectWriteFileError = Schema.is(ProjectWriteFileError);

const writeDiffFile: DiffFileWriter = async (
  { environmentId, cwd, relativePath },
  contents,
  ifRevisions,
) => {
  const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
    environmentId,
    input: { cwd, relativePath, contents, ...(ifRevisions === null ? {} : { ifRevisions }) },
  });
  if (result._tag === "Success") return "saved";
  const error = squashAtomCommandFailure(result);
  if (isProjectWriteFileError(error) && error.failure === "changed_on_disk") {
    return "changed-on-disk";
  }
  return isAtomCommandInterrupted(result) || isAtomCommandOutcomeUnknown(result)
    ? "unknown"
    : "failed";
};

/** Writes the file's unsaved edit to disk. Only a save the person asked for may call this. */
export async function saveDiffFile(
  target: DiffEditTarget,
  options?: { readonly overwrite?: boolean },
): Promise<boolean> {
  const outcome = await saveDiffDocument(diffDraftKey(target), writeDiffFile, options);
  if (outcome === "failed" || outcome === "unknown") {
    const m = await getMessages();
    toastManager.add({
      type: "error",
      title: m(msg("Could not save file")),
      description: m(msg`${{ path: target.relativePath }} still has unsaved edits.`),
    });
  }
  return outcome === "saved";
}

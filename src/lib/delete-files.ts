import * as ipc from "../ipc";
import { log } from "../utils/log";

/**
 * Deletes files best-effort. Returns the set of paths that were actually
 * deleted; callers must only remove DB rows for deleted paths so a failed
 * file deletion never orphans an on-disk file the DB has already forgotten.
 */
export async function deleteFiles(paths: string[], logScope: string): Promise<Set<string>> {
  const deleted = new Set<string>();
  await Promise.all(
    paths.map(async (p) => {
      try {
        await ipc.fileDelete(p);
        deleted.add(p);
      } catch (err) {
        log.error(logScope, "fileDelete failed; keeping DB row to avoid orphan:", p, err);
      }
    }),
  );
  return deleted;
}

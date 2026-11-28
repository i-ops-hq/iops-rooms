// Every test that makes a temp directory removes it through here, and test/temp-dir.test.js fails
// the suite if one calls `rm(..., { recursive: true })` directly instead.
//
// Windows: removing a directory fails with EBUSY while any process still has a handle inside it, and
// a process that has just exited, or a server that has just closed, does not always release those
// handles by the time the next line runs. POSIX unlinks regardless, so this only ever showed up on
// the Windows CI jobs: issue #19, then the live-board test on 2026-09-29, on Node 20 and 24.
//
// Node's own retry handles it: on EBUSY, EMFILE, ENFILE, ENOTEMPTY or EPERM it waits `retryDelay` ms,
// longer each time, and tries again. Ten tries at 100 ms is at most 5.5 seconds, spent only on a
// directory that is actually refusing; the error still surfaces after that, rather than the test
// leaving the directory behind and going green. Keep the retry. It is not dead code on the machine
// you are reading it on, it is code for a platform you are not on.
import { rm } from "node:fs/promises";

export const TEMP_REMOVE_OPTIONS = Object.freeze({
  recursive: true,
  force: true,
  maxRetries: 10,
  retryDelay: 100,
});

export function removeTemp(dir) {
  return rm(dir, TEMP_REMOVE_OPTIONS);
}

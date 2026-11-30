// Issue #19: a temp directory removed with a bare `rm(..., { recursive: true })` fails on Windows with
// EBUSY whenever a just-exited process has not yet let go of it. test/temp-dir.js retries; this file
// makes sure the next test written does not quietly go back to the bare call.
//
// What this cannot do is make EBUSY happen. It is a Windows handle race, and on macOS and Linux the
// same removal simply succeeds, so no input here fails without the retry. The evidence that the retry
// works is the Windows CI job staying green across repeated runs; this file only holds the line that
// every cleanup goes through it.

import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTemp, TEMP_REMOVE_OPTIONS } from "./temp-dir.js";

const here = new URL(".", import.meta.url);

test("no test removes a directory without the Windows retry", () => {
  // Matched across line breaks, up to the end of the statement: a call wrapped over two lines is
  // exactly the one a line-by-line grep would miss.
  // The match runs on past `recursive` to the end of the statement, or an option written after it,
  // maxRetries included, would never be seen.
  const bare = /\brm(?:Sync)?\([^;]*?\brecursive\b[^;]*/gs;
  const offenders = [];
  let scanned = 0;
  // The helper is where the call belongs, and this file names the pattern in order to look for it.
  const exempt = new Set(["temp-dir.js", "temp-dir.test.js"]);
  for (const f of readdirSync(here).filter((f) => f.endsWith(".js") && !exempt.has(f))) {
    scanned += 1;
    const src = readFileSync(new URL(f, here), "utf8");
    for (const m of src.matchAll(bare)) {
      if (/\bmaxRetries\b/.test(m[0])) continue;
      const line = src.slice(0, m.index).split("\n").length;
      offenders.push(`${f}:${line}  ${m[0].replace(/\s+/g, " ").slice(0, 70)}`);
    }
  }
  // A scan that read nothing would pass this test for the wrong reason.
  assert.ok(scanned > 40, `only ${scanned} files were scanned; the test folder moved or the filter broke`);
  assert.deepEqual(offenders, [], `use removeTemp() from ./temp-dir.js instead:\n${offenders.join("\n")}`);
});

test("the retry is the one Node runs on EBUSY, and it is bounded", () => {
  // maxRetries is ignored unless recursive is set, so both are asserted rather than just the first.
  assert.equal(TEMP_REMOVE_OPTIONS.recursive, true);
  assert.ok(TEMP_REMOVE_OPTIONS.maxRetries >= 5, "enough tries to outlast a handle being released");
  const worst = (TEMP_REMOVE_OPTIONS.retryDelay * TEMP_REMOVE_OPTIONS.maxRetries * (TEMP_REMOVE_OPTIONS.maxRetries + 1)) / 2;
  assert.ok(worst <= 10_000, `worst case ${worst} ms, which a stuck directory would spend on every test`);
});

test("removeTemp removes a populated tree, and an already-missing one is not an error", async () => {
  const dir = await mkdtemp(join(tmpdir(), "iops-rooms-tempdir-"));
  await mkdir(join(dir, "a", "b"), { recursive: true });
  await writeFile(join(dir, "a", "b", "f.txt"), "x");
  await removeTemp(dir);
  await assert.rejects(stat(dir), { code: "ENOENT" });
  await removeTemp(dir);
});

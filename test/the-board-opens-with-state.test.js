// The board's first screen says what is happening: the counts, then the week, the branches and the
// events. How the room works (agents posting through MCP, how a teammate joins, what the opt-in log
// does not see) is one closed section at the end, all of it still there.

import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { removeTemp } from "./temp-dir.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const exec = promisify(execFile);
const cli = join(fileURLToPath(new URL("..", import.meta.url)), "src", "cli.js");
const IDENT = ["-c", "user.email=t@e.com", "-c", "user.name=T", "-c", "commit.gpgsign=false"];

function run(cwd, argv) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...argv], { cwd, env: { ...process.env, ROOMS_NO_OPEN: "1" } });
    let err = "";
    child.stdout.resume();
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, err }));
    child.stdin.end();
  });
}

test("the board opens with what is happening, and keeps how it works for the end", async () => {
  const dir = await mkdtemp(join(tmpdir(), "iops-rooms-board-order-"));
  try {
    await exec("git", ["init", "-q", "-b", "main", dir]);
    await writeFile(join(dir, "a.txt"), "a\n", "utf8");
    await exec("git", [...IDENT, "add", "-A"], { cwd: dir });
    await exec("git", [...IDENT, "commit", "-q", "-m", "first"], { cwd: dir });
    const r = await run(dir, ["open"]);
    assert.equal(r.code, 0, r.err);
    const html = await readFile(join(dir, ".room", "board.html"), "utf8");
    const text = (s) => s.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");

    const hero = (html.match(/<header class="hero">([\s\S]*?)<\/header>/) || ["", ""])[1];
    assert.match(hero, /class="facts"/, "the counts are on the first screen");
    for (const setup of [/post via MCP/, /rooms team join/, /Opt-in log/, /lead-join/]) {
      assert.doesNotMatch(hero, setup, `the first screen is state, not setup: ${setup}`);
    }

    const how = html.search(/<details class="how"/);
    assert.ok(how > 0, "how the room works is one closed section");
    assert.ok(how > html.indexOf('<div class="legend">'), "and it comes after the events");
    assert.ok(how > html.indexOf("</header>"));
    const body = text(html.slice(how, html.indexOf("</details>", how)));
    for (const kept of [
      /post via MCP into the same \.room\./,
      /Other apps and folders are not watched\./,
      /Teammates: rooms team join/,
      /Opt-in log\. Only CLI and MCP posts land here/,
      /This board does not phone home\./,
    ]) {
      assert.match(body, kept, "nothing that moved was lost");
    }
    assert.doesNotMatch(html.slice(how, how + 40), /\bopen\b/, "closed until the reader opens it");
  } finally {
    await removeTemp(dir);
  }
});

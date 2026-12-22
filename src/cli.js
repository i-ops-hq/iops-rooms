#!/usr/bin/env node
import { spawn } from "node:child_process";
import { platform } from "node:os";
import { readFileSync, statSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { basename, join, relative, resolve, sep } from "node:path";
import {
  actor,
  deviceId,
  exportRoomBundle,
  importRoomBundle,
  mergeRoomBundle,
  initRoom,
  joinRoom,
  postNote,
  renameRoom,
  readEvents,
  readMeta,
  refreshBoard,
  findRoomDir,
  requireRoomDir,
  roomPaths,
  tool,
  transcriptMarkdown,
  waitForNewEvents,
} from "./store.js";
import {
  capDiff,
  readDiffFile,
  resolveSharePath,
} from "./diff-source.js";

const HELP = `Rooms by I-Ops — who is doing what on this repo, and which agent did it

Usage:

  rooms                        where you are, and the few commands that fit there

Read your git history — no room, no server, no account:
  rooms week [--since 7d] [--path src/] [--not vendor,dist]
                               on another branch, read from the default branch; your checkout stays
  rooms episode [--days 7]     session → edits → packages → commits on this machine
  rooms branch [<base>]        the mix for commits on this branch only
  rooms file <path>            who and which agent last touched it
  rooms badge [--out <file>]   an SVG for your README
  --json                       week, branch, episode and file as data, caveats included

The board and the room:
  rooms init [--name <n>] [--code <id>] [--share] [--mcp]
             (name defaults to folder / git repo when omitted)
  rooms join <code> [--name <n>]
  rooms status
  rooms doctor
  rooms rename <name>
  rooms open
  rooms live [--port N] [--tab]   own app window; --tab for a browser tab
  rooms dash [--port N] [--tab]   local + team/org floors dashboard (127.0.0.1)
  rooms branches
  rooms scm-status
  rooms sync-hint
  rooms sync-merge <bundle-dir>
  rooms post <message>
  rooms share-diff [--path <file>] [--note <text>] [--allow-outside]
  rooms request-review [note]   writes a row in the log; notifies nobody
  rooms approve [note]          writes a row in the log; permits nothing
  rooms wait [--since <iso>] [--timeout 15000]
  rooms export [file.md]
  rooms export-room [dir]
  rooms import-room <dir>
  rooms whoami
  rooms index [--open]
  rooms team init [--name <name>]          make this repository a team room (private only)
  rooms team join <owner/repo | folder>    link this project to a team room
  rooms team sync [--no-branch] [--dry-run]  share this project's status with the team
  rooms team board [--team <owner/repo>]   everyone's status, in its own window
  rooms team live [--every 5m] [--no-share] the team board, kept current while it is open
  rooms team board --markdown [--out BOARD.md]  the board as Markdown, for GitHub to show
  rooms team coverage [--days 7]           who synced, who looks stale, hooks-seen floor
  rooms team packages [--multi]            package names/versions across members (observe)
  rooms team workflow [--hours 1]          add the Action that rebuilds BOARD.md in the team room
  rooms org init [--name <name>]           make this repository an org room (private only)
  rooms org join <owner/repo | folder>     register an org room on this machine
  rooms org link <owner/repo>              add a team room to the org's rollup list
  rooms org refresh [--dry-run]            floors-only rollup from linked teams into the org room
  rooms org show [--org <owner/repo>]      print the last org rollup
  rooms share request --to <login> --ref <path> [--note <text>] [--issue]
  rooms share grant --to <login> --ref <path> [--encrypt <file>] [--note <text>] [--issue]
  rooms share show <id>                    one share_meta record from the team room
  rooms inbox                              share_meta for you, plus open [rooms] Issues
  rooms companion [--every 5m]             inbox/team notifications while this process runs
  rooms companion install [--yes] [--to <folder>]  opt-in launcher (off by default)
  rooms companion remove [--to <folder>]
  rooms shortcut [--to <folder>] [--yes]   a file to double-click that opens this board
  rooms shortcut remove [--to <folder>]
  rooms hooks install [--force]
  rooms hooks uninstall
  rooms hooks install --agent claude-code|codex|cursor [--user] [--yes]
  rooms hooks uninstall --agent claude-code|codex|cursor [--user]
  rooms record commit          run by the git hook: notes whether a commit was made inside an agent session
  rooms record session-start|session-end|edit --path <file>   custom agents (allowlisted JSON on stdin)
  rooms record packages        lockfile names/versions into the activity log
  rooms mcp
  rooms mcp install   # Cursor + Claude Code + Codex (project-local)
  rooms auth github
  rooms auth gitlab
  rooms auth status
  rooms auth logout
  rooms help

Setups (Claude Code, Codex and Cursor), shared through the team room:
  rooms setup export --role <role> --name <name>   commit this project's setup to a branch there; you push
  rooms setup show [<role/name>]           what a setup holds, runs and needs, and who added it
  rooms setup catalog                      metadata only (names/roles/owners — no file bodies)
  rooms setup adopt <role/name> [--user]   a plan first; applied only after you approve it
  rooms setup rollback [--force]           every file back as it was before adopting
  rooms setup status                       what you adopted here, and whether the team room has newer

Run any of these from anywhere inside the project — a repository is one project, so
a command typed in packages/web/src is about the whole repo, and the room lives at
its root.

Attribution comes from the Co-Authored-By trailers agents write themselves.
"no agent recorded" is not "no agent used" — whether an agent writes a trailer
depends on the tool, its mode and its settings, so every share is a floor.

One .room/ per project. Other AI windows are not scanned.
The attribution above needs nothing installed. Room posts from Cursor, Claude Code
or Codex appear only when the Rooms MCP is installed and the agent posts.
Hooks are local opt-in only — never auto-installed; not IDE telemetry.
Auth mints a local verified GitHub/GitLab identity only — does not upload room events.
`;

/**
 * Flags that take a value, and flags that do not.
 *
 * The parser used to need neither: any token after a flag became its value unless it started with
 * `-`. That is wrong in both directions. `rooms week --since` silently became `--since=true`, which
 * git accepts as a date it cannot parse and answers with nothing — "0 commits" for a window nobody
 * asked for. And `--since -5d` lost its value to the same rule, because a value is allowed to look
 * like a flag. Knowing which flags take values is what separates the two cases.
 */
const VALUE_FLAGS = new Set([
  "since", "path", "not", "out", "label", "port", "timeout", "name", "note",
  "code", "provider", "host", "client-id", "window-size", "agent", "to", "team", "every", "hours",
  "role", "summary", "cost", "only", "skip", "ref", "approve", "tool", "org", "encrypt", "days",
]);
const BOOL_FLAGS = new Set([
  "app", "tab", "open", "force", "mcp", "share", "device-flow", "new-window", "allow-outside", "help", "version",
  "json", "yes", "user", "confirm-private", "public", "no-branch", "dry-run", "no-share", "markdown", "issue",
  "multi",
]);

/**
 * argv into a flag bag, with the two silent failures made loud.
 *
 * `_bad` is fatal (a value flag with nothing after it); `_unknown` is a warning, because refusing an
 * unrecognised flag outright would break anyone who passes a flag a newer version added.
 */
/** Read from package.json at runtime, so there is no second copy of the number to drift. */
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "0.0.0";
  } catch {
    return "0.0.0";
  }
})();

/**
 * How to run this same build again, for a line the person will copy.
 *
 * The undo line said `rooms …`, and the first person to follow it had run a checkout with
 * `node …/src/cli.js` while the `rooms` on their PATH was an older release that did not know the
 * flag. So the line names what ran: the bin by its name, npx by its version, a file by its path.
 */
function rerunCommand() {
  const script = process.argv[1] || "";
  if (/[\\/]_npx[\\/]/.test(script)) return `npx -y iops-rooms@${VERSION}`;
  const name = script.split(/[\\/]/).pop();
  if (name === "rooms" || name === "iops-rooms") return name;
  return `node "${script}"`;
}

/**
 * Ask before a change, the way `hooks install` does: `--yes` answers for the person, and without
 * a terminal nothing is changed and the exit code says so.
 */
async function confirmOrStop(argv, question) {
  if (argv.yes) return true;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("Not a terminal, so nothing was changed. Run it yourself, or add --yes once you have read the above.\n");
    process.exitCode = 2;
    return false;
  }
  const { createInterface } = await import("node:readline/promises");
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await rl.question(`${question} [y/N] `)).trim().toLowerCase();
  rl.close();
  if (answer === "y" || answer === "yes") return true;
  process.stdout.write("Nothing was changed.\n");
  return false;
}

/** "5m", "90s", "2h" as milliseconds; five minutes by default, and never under thirty seconds. */
function parseEvery(value) {
  if (value === undefined || value === null || value === "") return 300_000;
  const m = /^(\d+)\s*(s|m|h)?$/i.exec(String(value).trim());
  if (!m) throw new Error(`--every takes a time like 5m, 90s or 1h, not "${value}"`);
  const ms = Number(m[1]) * { s: 1000, m: 60_000, h: 3_600_000 }[(m[2] || "m").toLowerCase()];
  if (ms < 30_000) throw new Error("--every is thirty seconds at the least: each check fetches the team room");
  return ms;
}

/** `rooms team …`: the team room through the team's own GitHub (src/team.js). */
async function team(rest, argv) {
  const sub = rest[0] || "";
  const t = await import("./team.js");
  const { repositoryTop } = await import("./git-info.js");
  const { roomsHomeDir, authStatus } = await import("./identity.js");
  const { realpath, stat, mkdir, writeFile } = await import("node:fs/promises");
  const usage =
    "usage: rooms team init [--name <name>] | rooms team join <owner/repo | folder> | " +
    "rooms team sync [--no-branch] [--dry-run] | rooms team board [--team <owner/repo>] | " +
    "rooms team coverage [--days 7] | rooms team packages [--multi]";
  const flags = { confirmPrivate: Boolean(argv["confirm-private"]), allowPublic: Boolean(argv.public) };

  if (sub === "init") {
    const top = await repositoryTop(process.cwd());
    if (!top) throw new Error("Run this inside a clone of the repository that will be the team room.");
    const existing = await t.readTeamRoom(top);
    if (existing) {
      process.stdout.write(`already a team room: ${existing.name} (${existing.id})\n`);
      return;
    }
    const { id, remote } = await t.teamIdFor(top);
    const name = String(argv.name || basename(top));
    const priv = await t.checkPrivate(remote, flags);
    if (!priv.ok) throw new Error(`No team room was made: ${priv.why}. To go ahead: ${priv.fix}.`);
    const files = t.teamRoomFiles(name);
    for (const rel of Object.keys(files)) {
      if (await stat(join(top, rel)).then(() => true, () => false)) {
        throw new Error(`${rel} already exists in this repository and is not a team room's; nothing was changed.`);
      }
    }
    process.stdout.write(
      `Team room  ${id}  (${priv.how})\n` +
        `  + ${Object.keys(files).join(", ")}\n` +
        "  then one commit in this clone. Rooms does not push it; you do.\n",
    );
    if (!(await confirmOrStop(argv, "Make it?"))) return;
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(join(top, rel, ".."), { recursive: true });
      await writeFile(join(top, rel), content, "utf8");
    }
    const add = await t.gitIn(top, ["add", "--", ...Object.keys(files)]);
    const commit = add.ok ? await t.gitIn(top, ["commit", "-q", "-m", `Team room: ${name}`, "--", ...Object.keys(files)]) : add;
    if (!commit.ok) throw new Error(`The files are written, but git could not commit them: ${commit.err || commit.out}`);
    process.stdout.write(`made. Push it with git push, then from each project: rooms team join ${id}\n`);
    return;
  }

  if (sub === "join") {
    const target = rest[1];
    if (!target) throw new Error(usage);
    const projectTop = await repositoryTop(process.cwd());
    if (!projectTop) throw new Error("Run this inside the project to link to the team room.");
    const asFolder = resolve(String(target));
    const isFolder = await stat(asFolder).then((s) => s.isDirectory(), () => false);
    let clonePath = isFolder ? await realpath(asFolder) : null;
    let cloneFrom = null;
    if (!isFolder) {
      if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(target)) throw new Error(`"${target}" is neither a folder nor owner/repo.\n${usage}`);
      clonePath = join(roomsHomeDir(), "teams", ...target.split("/"));
      if (!(await stat(join(clonePath, ".git")).then(() => true, () => false))) cloneFrom = `https://github.com/${target}.git`;
      // Asked before anything is cloned, so a public repository is refused without a copy of it.
      const before = await t.checkPrivate({ host: "github.com", path: target }, flags);
      if (!before.ok) throw new Error(`Not joined: ${before.why}. To go ahead: ${before.fix}.`);
    }
    process.stdout.write(
      `Team room  ${target}\n` +
        (cloneFrom ? `  clone   ${cloneFrom}\n          into ${clonePath}, with your own git credentials\n` : `  folder  ${clonePath}\n`) +
        `  link    ${projectTop} to it, in ${join(roomsHomeDir(), "teams.json")}\n` +
        "Nothing is shared until you run rooms team sync, which shows your status first.\n",
    );
    if (!(await confirmOrStop(argv, "Join?"))) return;
    if (cloneFrom) {
      await mkdir(join(clonePath, ".."), { recursive: true });
      const cloned = await t.gitIn(process.cwd(), ["clone", "-q", cloneFrom, clonePath], { timeout: 120000 });
      if (!cloned.ok) throw new Error(`git could not clone ${cloneFrom}: ${cloned.err}`);
    }
    const room = await t.readTeamRoom(clonePath);
    if (!room) throw new Error(`${clonePath} is not a team room: it has no room.json from rooms team init.`);
    const priv = await t.checkPrivate(room.remote, flags);
    if (!priv.ok) throw new Error(`Not joined: ${priv.why}. To go ahead: ${priv.fix}.`);
    const reg = await t.readRegistry();
    const prior = reg.teams[room.id] || {};
    reg.teams[room.id] = {
      name: room.name,
      path: clonePath,
      remote: room.remote ? room.remote.label : null,
      sharing: Boolean(prior.sharing),
      confirmedPrivate: flags.confirmPrivate || Boolean(prior.confirmedPrivate),
      allowPublic: flags.allowPublic || Boolean(prior.allowPublic),
    };
    reg.projects[await realpath(projectTop)] = room.id;
    await t.writeRegistry(reg);
    process.stdout.write(`joined ${room.name} (${room.id}) for ${basename(projectTop)}. Share your status: rooms team sync\n`);
    return;
  }

  if (sub === "sync") {
    const { reg, top, id, team: room } = await t.teamForProject(process.cwd());
    if (!room) throw new Error("This project is not linked to a team room: rooms team join <owner/repo>");
    const login = (await authStatus()).github?.login;
    if (!login) throw new Error("Your status is filed under your GitHub login, and this machine has none linked: rooms auth github");
    // Traceability floor: do not silently sync as @login when this project's git author looks like someone else.
    const { authorLoginMismatch } = await import("./identity-warn.js");
    const mismatch = await authorLoginMismatch(top, login);
    if (!mismatch.ok && !room.authorMismatchOk) {
      process.stdout.write(`${mismatch.why}.\n${mismatch.detail}\n`);
      if (!(await confirmOrStop(argv, "Sync anyway as this login?"))) return;
      reg.teams[id] = { ...room, authorMismatchOk: true };
      await t.writeRegistry(reg);
      room.authorMismatchOk = true;
    }
    // Asked again on every sync: a team room made public since joining would publish this status.
    const priv = await t.checkPrivate(room.remote ? { host: room.remote.split("/")[0], path: room.remote.split("/").slice(1).join("/") } : null, {
      confirmPrivate: Boolean(room.confirmedPrivate),
      allowPublic: Boolean(room.allowPublic),
    });
    if (!priv.ok) throw new Error(`Nothing was shared: ${priv.why}. To go ahead: ${priv.fix}.`);
    const pulled = await t.pullTeamRoom(room.path);
    if (!pulled.ok) throw new Error(`Nothing was shared: the team room could not be brought up to date: ${pulled.why}`);
    const status = await t.buildStatus({ projectDir: top, login, withBranch: !argv["no-branch"] });
    const rollups = await t.buildRollups({ projectDir: top, login, project: status.project });
    const plan = await t.planSync({ clonePath: room.path, status, rollups });
    if (argv["dry-run"]) {
      for (const f of plan.files || [{ rel: plan.rel, content: plan.content }]) {
        process.stdout.write(`${f.rel} would hold:\n${f.content}`);
      }
      return;
    }
    if (!plan.changed) {
      process.stdout.write("Your status has not changed since your last sync, so nothing was pushed.\n");
      return;
    }
    if (!room.sharing) {
      const listing = (plan.files || [{ rel: plan.rel, content: plan.content }])
        .map((f) => `${f.rel}\n${f.content}`)
        .join("\n");
      process.stdout.write(
        `The first status you share with ${id}. These files are committed and pushed with your own git;\n` +
          `everyone who can read the team room can read them. Counts and names only — never paths or prompts.\n\n${listing}`,
      );
      if (!(await confirmOrStop(argv, "Share it?"))) return;
      reg.teams[id] = { ...room, sharing: true };
      await t.writeRegistry(reg);
    }
    const done = await t.applySync({ clonePath: room.path, plan });
    if (!done.ok) throw new Error(`Nothing was shared: ${done.why}`);
    const names = (plan.files || [{ rel: plan.rel }]).map((f) => f.rel).join(", ");
    process.stdout.write(`shared ${names} with ${id}\n`);
    return;
  }

  if (sub === "live") {
    // The team board, kept current while it is open: fetched with git every interval, and this
    // member's status shared when it changes, only if they already said yes with rooms team sync.
    const reg = await t.readRegistry();
    const linked = await t.teamForProject(process.cwd());
    const ids = Object.keys(reg.teams);
    const id = argv.team ? String(argv.team) : linked.id || (ids.length === 1 ? ids[0] : null);
    if (!id || !reg.teams[id]) {
      throw new Error(ids.length ? `Which team room? rooms team live --team <one of: ${ids.join(", ")}>` : "No team room yet: rooms team join <owner/repo>");
    }
    const room = reg.teams[id];
    const everyMs = parseEvery(argv.every);
    const login = (await authStatus()).github?.login || null;
    const onThisProject = linked.id === id;
    const share = Boolean(!argv["no-share"] && room.sharing && onThisProject && login);
    // Asked of GitHub before anything is pushed from here, as sync asks it, and again before every
    // push while the board is open.
    const mayShare = () =>
      t.checkPrivate(room.remote ? { host: room.remote.split("/")[0], path: room.remote.split("/").slice(1).join("/") } : null, {
        confirmPrivate: Boolean(room.confirmedPrivate),
        allowPublic: Boolean(room.allowPublic),
      });
    if (share) {
      const priv = await mayShare();
      if (!priv.ok) throw new Error(`Not started: ${priv.why}. To go ahead: ${priv.fix}.`);
    }
    const { startTeamLive } = await import("./team-live.js");
    const live = await startTeamLive({ id, room, projectDir: onThisProject ? linked.top : null, login, share, withBranch: !argv["no-branch"], everyMs, port: argv.port ? Number(argv.port) : 0, mayShare });
    const opened = openPath(live.url, { app: argv.app !== false && !argv.tab });
    const why = share ? "yes, when it changes" : argv["no-share"] ? "no (--no-share)" : !onThisProject ? "no: run it inside a project linked to this team" : !room.sharing ? "no: share once with rooms team sync first" : "no: this machine has no GitHub login linked";
    process.stdout.write(
      `team live  ${live.url}\n` +
        `checks    every ${everyMs >= 60_000 ? `${Math.round(everyMs / 60_000)} minute${Math.round(everyMs / 60_000) === 1 ? "" : "s"}` : `${Math.round(everyMs / 1000)} seconds`}, with git; nothing is asked of GitHub's API to fetch\n` +
        `shares    your status for this project: ${why}\n` +
        (opened.mode === "app" ? "window    its own app window (--tab for a browser tab instead)\n" : "") +
        "(bind 127.0.0.1 only — Ctrl+C to stop)\n",
    );
    await new Promise(() => {});
    return;
  }

  if (sub === "board" && argv.markdown) {
    // Inside a clone of the team room (the rooms board workflow's checkout), that clone as it is;
    // anywhere else, the registered team, brought up to date first.
    const here = await repositoryTop(process.cwd());
    let room = here ? await t.readTeamRoom(here) : null;
    let path = here;
    if (!room) {
      const reg = await t.readRegistry();
      const linked = await t.teamForProject(process.cwd());
      const ids = Object.keys(reg.teams);
      const id = argv.team ? String(argv.team) : linked.id || (ids.length === 1 ? ids[0] : null);
      if (!id || !reg.teams[id]) throw new Error("Run this in a clone of the team room, or name one: rooms team board --markdown --team <owner/repo>");
      path = reg.teams[id].path;
      await t.pullTeamRoom(path);
      room = { name: reg.teams[id].name };
    }
    const { statuses, skipped } = await t.readStatuses(path);
    const { renderTeamMarkdown } = await import("./team-board.js");
    const md = renderTeamMarkdown({ name: room.name, statuses, skipped });
    if (argv.out) {
      await writeFile(resolve(String(argv.out)), md, "utf8");
      process.stdout.write(`wrote ${resolve(String(argv.out))}: ${statuses.length} status${statuses.length === 1 ? "" : "es"}\n`);
    } else {
      process.stdout.write(md);
    }
    return;
  }

  if (sub === "workflow") {
    // The Action that keeps BOARD.md current, for people who read the team room on GitHub and run
    // nothing themselves. Shown with what it costs, asked about, committed locally; the member pushes.
    const top = await repositoryTop(process.cwd());
    const room = top ? await t.readTeamRoom(top) : null;
    if (!room) throw new Error("Run this in a clone of the team room: the workflow goes into that repository.");
    const hours = argv.hours === undefined ? 1 : Number(argv.hours);
    const content = t.boardWorkflow({ version: VERSION, hours });
    const rel = ".github/workflows/rooms-board.yml";
    const runs = Math.round((30 * 24) / hours);
    process.stdout.write(
      `Workflow  ${join(top, rel)}\n` +
        `  rebuilds BOARD.md every ${hours === 1 ? "hour" : `${hours} hours`} and on demand, with iops-rooms ${VERSION}, and commits it only when it changed\n` +
        `  costs    about ${runs} runs a month; each is billed as at least a minute of your private repository's\n` +
        "           Actions minutes (2,000 a month on GitHub Free, 3,000 on Team)\n" +
        "  then one commit in this clone. Rooms does not push it; you do.\n\n" +
        content,
    );
    if (!(await confirmOrStop(argv, "Write it?"))) return;
    await mkdir(join(top, ".github", "workflows"), { recursive: true });
    await writeFile(join(top, rel), content, "utf8");
    const add = await t.gitIn(top, ["add", "--", rel]);
    const commit = add.ok ? await t.gitIn(top, ["commit", "-q", "-m", `rooms board workflow, iops-rooms ${VERSION}`, "--", rel]) : add;
    if (!commit.ok) throw new Error(`The workflow is written, but git could not commit it: ${commit.err || commit.out}`);
    process.stdout.write(
      "committed. Push it with git push. GitHub refuses a push that adds a workflow unless your login\n" +
        "may change workflows; if it says so: gh auth refresh -s workflow, then push again. Run it once from\n" +
        "the repository's Actions tab to make BOARD.md now.\n",
    );
    return;
  }

  if (sub === "board") {
    const reg = await t.readRegistry();
    const linked = await t.teamForProject(process.cwd());
    const ids = Object.keys(reg.teams);
    const id = argv.team ? String(argv.team) : linked.id || (ids.length === 1 ? ids[0] : null);
    if (!id || !reg.teams[id]) {
      throw new Error(ids.length ? `Which team room? rooms team board --team <one of: ${ids.join(", ")}>` : "No team room yet: rooms team join <owner/repo>");
    }
    const room = reg.teams[id];
    const pulled = await t.pullTeamRoom(room.path);
    const { statuses, skipped } = await t.readStatuses(room.path);
    const { renderTeamBoard } = await import("./team-board.js");
    const html = await renderTeamBoard({ name: room.name, id, statuses, skipped, pulled: pulled.ok });
    const out = join(roomsHomeDir(), "teams", `${t.projectSlug(id)}.board.html`);
    await mkdir(join(out, ".."), { recursive: true });
    await writeFile(out, html, "utf8");
    const opened = openPath(out, { app: argv.app !== false && !argv.tab });
    process.stdout.write(
      `team board  ${out}\n` +
        `${statuses.length} status${statuses.length === 1 ? "" : "es"} from ${new Set(statuses.map((s) => s.member)).size} member(s)` +
        (pulled.ok ? "" : ", from what this machine last fetched") +
        "\n" +
        (opened.mode === "app" ? "window  its own app window (--tab for a browser tab instead)\n" : ""),
    );
    return;
  }

  if (sub === "coverage") {
    const { coverageForProject, renderCoverageText } = await import("./coverage.js");
    const days = argv.days !== undefined ? Number(argv.days) : 7;
    if (!Number.isFinite(days) || days < 1 || days > 90) throw new Error("--days takes a number from 1 to 90");
    const result = await coverageForProject(process.cwd(), {
      team: argv.team ? String(argv.team) : null,
      staleDays: days,
    });
    if (!result.ok) throw new Error(result.why);
    if (argv.json) {
      process.stdout.write(`${JSON.stringify({ id: result.id, name: result.name, ...result.coverage, skipped: result.skipped }, null, 2)}\n`);
      return;
    }
    process.stdout.write(renderCoverageText(result.coverage, { teamId: result.id }));
    return;
  }

  if (sub === "packages") {
    const { packageSurfaceForProject, renderPackageSurfaceText } = await import("./team-packages.js");
    const result = await packageSurfaceForProject(process.cwd(), {
      team: argv.team ? String(argv.team) : null,
      multiOnly: Boolean(argv.multi),
    });
    if (!result.ok) throw new Error(result.why);
    if (!result.pullOk) process.stderr.write(`(team room not updated: ${result.pullWhy})\n`);
    if (argv.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            id: result.id,
            name: result.name,
            pullOk: result.pullOk,
            ...(result.pullOk ? {} : { pullWhy: result.pullWhy }),
            ...result.surface,
          },
          null,
          2,
        )}\n`,
      );
      return;
    }
    process.stdout.write(renderPackageSurfaceText(result.surface, { teamId: result.id, multiOnly: Boolean(argv.multi) }));
    return;
  }

  throw new Error(usage);
}

/** `rooms org …`: lead rollup of linked team rooms (floors only). */
async function org(rest, argv) {
  const sub = rest[0] || "";
  const o = await import("./org.js");
  const t = await import("./team.js");
  const { repositoryTop } = await import("./git-info.js");
  const { roomsHomeDir } = await import("./identity.js");
  const { realpath, stat, mkdir, writeFile, readFile } = await import("node:fs/promises");
  const usage =
    "usage: rooms org init [--name <name>] | rooms org join <owner/repo | folder> | " +
    "rooms org link <owner/repo> | rooms org refresh [--dry-run] | rooms org show";
  const flags = { confirmPrivate: Boolean(argv["confirm-private"]), allowPublic: Boolean(argv.public) };

  if (sub === "init") {
    const top = await repositoryTop(process.cwd());
    if (!top) throw new Error("Run this inside a clone of the repository that will be the org room.");
    const existing = await o.readOrgRoom(top);
    if (existing) {
      process.stdout.write(`already an org room: ${existing.name} (${existing.id})\n`);
      return;
    }
    const { id, remote } = await t.teamIdFor(top);
    const name = String(argv.name || basename(top));
    const priv = await t.checkPrivate(remote, flags);
    if (!priv.ok) throw new Error(`No org room was made: ${priv.why}. To go ahead: ${priv.fix}.`);
    const files = o.orgRoomFiles(name);
    for (const rel of Object.keys(files)) {
      if (await stat(join(top, rel)).then(() => true, () => false)) {
        throw new Error(`${rel} already exists in this repository and is not an org room's; nothing was changed.`);
      }
    }
    process.stdout.write(
      `Org room  ${id}  (${priv.how})\n` +
        `  + ${Object.keys(files).join(", ")}\n` +
        "  then one commit in this clone. Rooms does not push it; you do.\n",
    );
    if (!(await confirmOrStop(argv, "Make it?"))) return;
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(join(top, rel, ".."), { recursive: true });
      await writeFile(join(top, rel), content, "utf8");
    }
    const add = await t.gitIn(top, ["add", "--", ...Object.keys(files)]);
    const commit = add.ok
      ? await t.gitIn(top, ["commit", "-q", "-m", `Org room: ${name}`, "--", ...Object.keys(files)])
      : add;
    if (!commit.ok) throw new Error(`The files are written, but git could not commit them: ${commit.err || commit.out}`);
    await o.registerOrg({ id, name, path: top, remote });
    process.stdout.write(`made. Push it with git push, then: rooms org link <team-owner/repo>\n`);
    return;
  }

  if (sub === "join") {
    const target = rest[1];
    if (!target) throw new Error(usage);
    const asFolder = resolve(String(target));
    const isFolder = await stat(asFolder).then((s) => s.isDirectory(), () => false);
    let clonePath = isFolder ? await realpath(asFolder) : null;
    let cloneFrom = null;
    if (!isFolder) {
      if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(target)) throw new Error(`"${target}" is neither a folder nor owner/repo.\n${usage}`);
      clonePath = join(roomsHomeDir(), "orgs", ...target.split("/"));
      if (!(await stat(join(clonePath, ".git")).then(() => true, () => false))) cloneFrom = `https://github.com/${target}.git`;
      const before = await t.checkPrivate({ host: "github.com", path: target }, flags);
      if (!before.ok) throw new Error(`Not joined: ${before.why}. To go ahead: ${before.fix}.`);
    }
    process.stdout.write(
      `Org room  ${target}\n` +
        (cloneFrom ? `  clone   ${cloneFrom}\n          into ${clonePath}, with your own git credentials\n` : `  folder  ${clonePath}\n`) +
        `  register in ${join(roomsHomeDir(), "teams.json")} under orgs\n`,
    );
    if (!(await confirmOrStop(argv, "Join?"))) return;
    if (cloneFrom) {
      await mkdir(join(clonePath, ".."), { recursive: true });
      const cloned = await t.gitIn(process.cwd(), ["clone", "-q", cloneFrom, clonePath], { timeout: 120000 });
      if (!cloned.ok) throw new Error(`git could not clone ${cloneFrom}: ${cloned.err}`);
    }
    const room = await o.readOrgRoom(clonePath);
    if (!room) throw new Error(`${clonePath} is not an org room: it has no room.json from rooms org init.`);
    const priv = await t.checkPrivate(room.remote, flags);
    if (!priv.ok) throw new Error(`Not joined: ${priv.why}. To go ahead: ${priv.fix}.`);
    await o.registerOrg({ id: room.id, name: room.name, path: clonePath, remote: room.remote });
    process.stdout.write(`joined ${room.name} (${room.id}). Link teams: rooms org link <owner/repo>\n`);
    return;
  }

  if (sub === "link") {
    const teamId = rest[1];
    if (!teamId) throw new Error(usage);
    const { id, org: entry, ids } = await o.resolveOrg(argv.org);
    if (!entry) {
      throw new Error(
        ids.length
          ? `Which org room? rooms org link ${teamId} --org <one of: ${ids.join(", ")}>`
          : "No org room yet: rooms org join <owner/repo>",
      );
    }
    const reg = await t.readRegistry();
    if (!reg.teams[teamId]?.path) {
      throw new Error(`No team room "${teamId}" on this machine. Join it first: rooms team join ${teamId}`);
    }
    const list = await o.readOrgTeamsList(entry.path);
    if (list.teams.includes(teamId)) {
      process.stdout.write(`already linked: ${teamId} in ${id}\n`);
      return;
    }
    list.teams.push(teamId);
    process.stdout.write(`Link  ${teamId}\n  into ${id}'s teams.json\n  then one commit and push with your own git.\n`);
    if (!(await confirmOrStop(argv, "Link it?"))) return;
    await o.writeOrgTeamsList(entry.path, list.teams);
    const add = await t.gitIn(entry.path, ["add", "--", "teams.json"]);
    const commit = add.ok
      ? await t.gitIn(entry.path, ["commit", "-q", "-m", `org: link ${teamId}`, "--", "teams.json"])
      : add;
    if (!commit.ok) throw new Error(`Could not commit teams.json: ${commit.err || commit.out}`);
    let push = await t.gitIn(entry.path, ["push", "-q"]);
    if (!push.ok && /rejected|fetch first|non-fast-forward/i.test(push.err)) {
      const rebase = await t.gitIn(entry.path, ["pull", "--rebase", "--autostash", "-q"]);
      if (!rebase.ok) throw new Error(`Could not catch up: ${rebase.err}`);
      push = await t.gitIn(entry.path, ["push", "-q"]);
    }
    if (!push.ok) throw new Error(`Committed but could not push: ${push.err}`);
    process.stdout.write(`linked ${teamId}. Refresh: rooms org refresh\n`);
    return;
  }

  if (sub === "refresh") {
    const { id, org: entry, ids } = await o.resolveOrg(argv.org);
    if (!entry) {
      throw new Error(ids.length ? `Which org? rooms org refresh --org <one of: ${ids.join(", ")}>` : "No org room yet: rooms org join <owner/repo>");
    }
    const priv = await t.checkPrivate(
      entry.remote ? { host: entry.remote.split("/")[0], path: entry.remote.split("/").slice(1).join("/") } : null,
      { confirmPrivate: Boolean(argv["confirm-private"]), allowPublic: Boolean(argv.public) },
    );
    if (!priv.ok) throw new Error(`Nothing was written: ${priv.why}. To go ahead: ${priv.fix}.`);
    const built = await o.refreshOrg({ orgPath: entry.path });
    if (argv["dry-run"]) {
      process.stdout.write(built.files.map((f) => `${f}\n`).join(""));
      process.stdout.write(await readFile(join(entry.path, "ORG.md"), "utf8"));
      if (built.missing.length) process.stdout.write(`\n(missing teams: ${built.missing.join("; ")})\n`);
      return;
    }
    process.stdout.write(
      `Org rollup for ${id}\n` +
        `  ${built.rollup.totals.teams} team(s) · ${built.rollup.totals.members} member-slots · ` +
        `${built.rollup.totals.sessions7d} sessions (7d)\n` +
        `  writes ${built.files.join(", ")}, then pushes with your own git.\n` +
        (built.missing.length ? `  skipped: ${built.missing.join("; ")}\n` : ""),
    );
    if (!(await confirmOrStop(argv, "Push it?"))) return;
    const done = await o.applyOrgRefresh({ orgPath: entry.path, files: built.files });
    if (!done.ok) throw new Error(`Nothing was pushed: ${done.why}`);
    process.stdout.write(done.unchanged ? "rollup unchanged; nothing pushed\n" : `pushed org rollup to ${id}\n`);
    return;
  }

  if (sub === "show") {
    const { id, org: entry, ids } = await o.resolveOrg(argv.org);
    if (!entry) {
      throw new Error(ids.length ? `Which org? rooms org show --org <one of: ${ids.join(", ")}>` : "No org room yet: rooms org join <owner/repo>");
    }
    await t.pullTeamRoom(entry.path);
    try {
      process.stdout.write(await readFile(join(entry.path, "ORG.md"), "utf8"));
    } catch {
      throw new Error(`No ORG.md in ${id} yet. Run: rooms org refresh`);
    }
    return;
  }

  throw new Error(usage);
}

/** Resolve the team room for share/inbox: --team, or the project link, or the only registered team. */
async function teamRoomForShare(argv) {
  const t = await import("./team.js");
  const reg = await t.readRegistry();
  const linked = await t.teamForProject(process.cwd());
  const ids = Object.keys(reg.teams);
  const id = argv.team ? String(argv.team) : linked.id || (ids.length === 1 ? ids[0] : null);
  if (!id || !reg.teams[id]) {
    throw new Error(ids.length ? `Which team? pass --team <one of: ${ids.join(", ")}>` : "No team room yet: rooms team join <owner/repo>");
  }
  return { t, reg, id, room: reg.teams[id] };
}

/** `rooms share …`: share_meta in the team hub (metadata only; optional age ciphertext). */
async function shareCmd(rest, argv) {
  const sub = rest[0] || "";
  const s = await import("./share.js");
  const { authStatus } = await import("./identity.js");
  const { readFile } = await import("node:fs/promises");
  const usage =
    "usage: rooms share request --to <login> --ref <path> [--note <text>] [--issue] | " +
    "rooms share grant --to <login> --ref <path> [--encrypt <file>] [--note <text>] [--issue] | " +
    "rooms share show <id>";

  if (sub === "show") {
    const id = rest[1];
    if (!id || !/^[a-f0-9]{8,32}$/.test(id)) throw new Error(usage);
    const { t, room } = await teamRoomForShare(argv);
    await t.pullTeamRoom(room.path);
    const { shares } = await s.readShares(room.path);
    const meta = shares.find((x) => x.id === id);
    if (!meta) throw new Error(`No share ${id} in this team room.`);
    process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
    return;
  }

  if (sub !== "request" && sub !== "grant") throw new Error(usage);
  const to = String(argv.to || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const ref = argv.ref ? String(argv.ref) : "";
  if (!to.length || !ref) throw new Error(usage);
  const login = (await authStatus()).github?.login;
  if (!login) throw new Error("Shares are filed under your GitHub login: rooms auth github");
  const { t, id: teamId, room } = await teamRoomForShare(argv);
  const priv = await t.checkPrivate(
    room.remote ? { host: room.remote.split("/")[0], path: room.remote.split("/").slice(1).join("/") } : null,
    { confirmPrivate: Boolean(room.confirmedPrivate), allowPublic: Boolean(room.allowPublic) },
  );
  if (!priv.ok) throw new Error(`Nothing was shared: ${priv.why}. To go ahead: ${priv.fix}.`);
  const pulled = await t.pullTeamRoom(room.path);
  if (!pulled.ok) throw new Error(`Nothing was shared: ${pulled.why}`);

  const type = sub === "grant" ? "setup" : "request";
  let pointer = null;
  const extraPaths = [];
  const shareId = s.shareId();
  if (sub === "grant" && argv.encrypt) {
    const plaintext = await readFile(resolve(String(argv.encrypt)));
    const enc = await s.encryptToGithubUser({
      clonePath: room.path,
      login: to[0],
      plaintext,
      id: shareId,
    });
    if (!enc.ok) throw new Error(`Could not encrypt: ${enc.why}`);
    pointer = enc.pointer;
    extraPaths.push(enc.pointer);
  }

  const meta = s.buildShareMeta({
    id: shareId,
    from: login,
    to,
    type,
    ref,
    pointer,
    note: argv.note ? String(argv.note) : null,
  });
  if (!meta) throw new Error("Share meta failed validation (check --to logins and --ref path).");

  process.stdout.write(
    `Share  ${meta.type}  ${meta.ref}\n` +
      `  from  @${meta.from} → ${meta.to.map((x) => `@${x}`).join(", ")}\n` +
      `  file  shares/${meta.id}.json` +
      (pointer ? `\n  blob  ${pointer}` : "") +
      `\n  into  ${teamId}` +
      (argv.issue ? "\n  then open a GitHub Issue assigned to the first recipient" : "") +
      "\nCounts/metadata only — never secret values in the JSON.\n",
  );
  if (argv["dry-run"]) {
    process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
    return;
  }
  if (!(await confirmOrStop(argv, "Share it?"))) return;
  const done = await s.commitShare({ clonePath: room.path, meta, extraPaths });
  if (!done.ok) throw new Error(`Nothing was shared: ${done.why}`);

  let issueLine = "";
  if (argv.issue) {
    const remotePath = s.githubRepoFromRemote(room.remote);
    if (!remotePath) {
      issueLine = "\nissue  not opened: team room has no GitHub remote path";
    } else {
      const issue = await s.openShareIssue({ remotePath, meta });
      if (issue?.number) {
        const withIssue = { ...meta, issue: issue.number };
        const again = await s.commitShare({ clonePath: room.path, meta: withIssue });
        if (!again.ok) issueLine = `\nissue  #${issue.number} opened but meta not updated: ${again.why}`;
        else issueLine = `\nissue  #${issue.number}${issue.url ? ` ${issue.url}` : ""}`;
      } else if (issue?.why) {
        issueLine = `\nissue  not opened: ${issue.why}`;
      }
    }
  }
  process.stdout.write(`shared shares/${meta.id}.json with ${teamId}${issueLine}\n`);
}

/** `rooms inbox`: share_meta for you + open [rooms] Issues on the team hub. */
async function inbox(argv) {
  const s = await import("./share.js");
  const { authStatus } = await import("./identity.js");
  const login = (await authStatus()).github?.login;
  if (!login) throw new Error("Inbox is under your GitHub login: rooms auth github");
  const { room, id } = await teamRoomForShare(argv);
  const box = await s.readInbox({
    clonePath: room.path,
    remotePath: s.githubRepoFromRemote(room.remote),
    login,
  });
  if (!box.pullOk) process.stderr.write(`(team room not updated: ${box.pullWhy})\n`);
  process.stdout.write(`inbox  ${id}  @${login}\n`);
  if (!box.shares.length && !box.issues.length) {
    process.stdout.write("nothing waiting\n");
    return;
  }
  for (const m of box.shares) {
    process.stdout.write(
      `  share  ${m.id}  ${m.type}  ${m.ref}  from @${m.from} → ${m.to.map((t) => `@${t}`).join(", ")}` +
        (m.issue ? `  #${m.issue}` : "") +
        "\n",
    );
  }
  for (const i of box.issues) {
    process.stdout.write(`  issue  #${i.number}  ${i.title}${i.url ? `  ${i.url}` : ""}\n`);
  }
}

function args(argv) {
  const out = { _: [], _bad: [], _unknown: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
      if (eq !== -1) {
        // --since=2w — unambiguous, and the only form that can carry a value starting with "--".
        const value = a.slice(eq + 1);
        if (!value && VALUE_FLAGS.has(key)) out._bad.push(`--${key} needs a value`);
        else out[key] = value;
        if (!VALUE_FLAGS.has(key) && !BOOL_FLAGS.has(key)) out._unknown.push(`--${key}`);
        continue;
      }
      const next = argv[i + 1];
      if (VALUE_FLAGS.has(key)) {
        // A value may look like a flag (--since -5d) but never like a long one (--since --json).
        if (next === undefined || next.startsWith("--")) out._bad.push(`--${key} needs a value`);
        else {
          out[key] = next;
          i++;
        }
      } else {
        if (!BOOL_FLAGS.has(key)) out._unknown.push(`--${key}`);
        if (next && !next.startsWith("-")) {
          out[key] = next;
          i++;
        } else {
          out[key] = true;
        }
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

/**
 * Chromium browsers that can open a URL as its own window rather than a tab.
 * First one present wins; the order is "most likely to be installed" on each platform.
 */
const APP_BROWSERS = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"],
};

function findAppBrowser() {
  for (const bin of APP_BROWSERS[platform()] || []) {
    try {
      if (statSync(bin).isFile()) return bin;
    } catch {
      /* not installed */
    }
  }
  return null;
}

/**
 * Open a path or URL.
 *
 * With `app: true` and a Chromium browser present, the board gets its OWN WINDOW — no address bar,
 * no tab strip, its own icon in the dock or taskbar, and the usual minimise/maximise/close. That is
 * what a project board should feel like; a tab among thirty others is not.
 *
 * It is deliberately not Electron. A real desktop shell would mean per-OS binaries, code signing
 * and a hundred megabytes, which would cost the thirty-second `npx` install and the zero-dependency
 * claim — the two things this package is actually good at. When no Chromium browser is found it
 * falls back to the default browser, which still works.
 *
 * ROOMS_NO_OPEN skips launching anything: headless boxes, CI, and office VMs with no browser at all.
 */
export function openPath(target, { app = false, findBin = findAppBrowser, launch = spawn } = {}) {
  if (process.env.ROOMS_NO_OPEN) return { launched: false, mode: "suppressed" };

  if (app) {
    // `--app=` takes a URL, and a board is a filesystem path. Without this the test below the
    // condition failed for every `rooms open`, so it fell through and produced a browser TAB —
    // the exact thing app mode exists to avoid — while `rooms live`, which already had a URL,
    // worked. Two commands, one flag, two different windows.
    const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? target : pathToFileURL(target).href;
    const bin = findBin();
    if (bin) {
      const child = launch(
        bin,
        [`--app=${url}`, "--window-size=1280,900", "--new-window"],
        { detached: true, stdio: "ignore" },
      );
      child.unref();
      return { launched: true, mode: "app", bin, url };
    }
  }

  const cmd = platform() === "darwin" ? "open" : platform() === "win32" ? "start" : "xdg-open";
  const child =
    platform() === "win32"
      ? spawn("cmd", ["/c", "start", "", target], { detached: true, stdio: "ignore" })
      : spawn(cmd, [target], { detached: true, stdio: "ignore" });
  child.unref();
  return { launched: true, mode: "browser" };
}

/**
 * All four git commands fail the same way — but not always for the same reason.
 *
 * The hint below is only true for the case it was written for. Once git's own failures started
 * being reported instead of swallowed, "run them inside a repository" began appearing under
 * `fatal: ambiguous argument 'nonexistent-base'`, where the reader is already in one.
 */
function failNotGit(r) {
  const note = r.note || "not a git checkout";
  const notACheckout = note === "not a git checkout";
  process.stderr.write(
    `${note}\n` +
      (notACheckout ? "These commands read git history — run them inside a repository.\n" : ""),
  );
  process.exitCode = 1;
}

async function status() {
  const dir = await requireRoomDir();
  const meta = await readMeta(dir);
  const events = await readEvents(dir);
  const last = events[events.length - 1];
  const paths = roomPaths(dir);
  process.stdout.write(
    [
      `Rooms by I-Ops`,
      `name     ${meta.name}`,
      `code     ${meta.id}`,
      `events   ${events.length}`,
      `network  ${meta.network}`,
      `dir      ${paths.root}`,
      `board    ${paths.board}`,
      last ? `last     ${last.at}  ${last.actor}  ${last.type}` : `last     —`,
      "",
    ].join("\n"),
  );
}

async function exportMd(outPath) {
  const dir = await requireRoomDir();
  const meta = await readMeta(dir);
  const events = await readEvents(dir);
  const body = transcriptMarkdown(meta, events);
  if (outPath) {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(outPath, body, "utf8");
    process.stdout.write(`wrote ${outPath}\n`);
  } else {
    process.stdout.write(body);
  }
}

async function shareDiff(opts) {
  const dir = await requireRoomDir();
  let diff = "";
  let path = opts.path || "";
  let truncated = false;
  if (opts.path) {
    // Refuses an escape from the project and a secret-looking name; see src/diff-source.js.
    const src = resolveSharePath(dir, opts.path, {
      allowOutside: Boolean(opts["allow-outside"]),
    });
    path = src.label;
    ({ diff, truncated } = await readDiffFile(src.absolute));
  } else if (!process.stdin.isTTY) {
    // Piped content is the caller's own choice of bytes, so it is not filtered — only capped.
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    ({ diff, truncated } = capDiff(Buffer.concat(chunks).toString("utf8")));
  }
  if (!diff.trim()) throw new Error("No diff. Pass --path or pipe a patch on stdin.");
  await postNote(dir, {
    type: "diff",
    text: opts.note || "shared a diff",
    extra: { path, diff, ...(truncated ? { truncated: true } : {}) },
  });
}

/**
 * The room a command needs, created if this is the first run.
 *
 * `rooms open` used to fail with "No room in this directory. Run `rooms init`", which made getting
 * started a three-command ritual — init, then open, then live — where two of the three exist only
 * because the first one had not happened yet. Opening a board in a project that has no room yet has
 * exactly one sensible meaning, so it does that and says so.
 *
 * `rooms init` stays, for naming a room or passing --share / --mcp deliberately.
 */
async function roomDirOrCreate() {
  const existing = await findRoomDir();
  const here = existing || process.cwd();
  const { probeCheckout, repositoriesBelow, unreadableNote } = await import("./git-info.js");
  const probe = await probeCheckout(here);

  // The folder that holds somebody's projects is not a project. Opening a board there made a room and
  // a .gitignore in it, and a board reading "no git" about a folder full of repositories.
  const repos = !probe.ok && probe.reason === "not-a-repo" ? await repositoriesBelow(here) : [];
  if (repos.length) {
    const names = repos.map((r) => relative(here, r).split(sep).join("/"));
    const listed = names.length > 8 ? `${names.slice(0, 8).join(", ")} and ${names.length - 8} more` : names.join(", ");
    const said =
      `This folder is not a git repository. It holds ${repos.length}: ${listed}.\n` +
      "Run rooms open inside one of them";
    // A room made here by an earlier version is still opened, with the reason its board is empty.
    if (existing) {
      process.stderr.write(`${said} to see its history.\n`);
      return existing;
    }
    throw new Error(`${said}. Nothing was created here.`);
  }

  if (existing) return existing;
  const { meta, projectDir } = await initRoom({});
  process.stdout.write(`created room ${meta.id} for ${meta.name}\n`);
  if (!probe.ok) {
    process.stdout.write(
      probe.reason === "not-a-repo"
        ? "This folder is not a git repository, so its board will hold room posts only.\n"
        : `${unreadableNote(probe)}\n`,
    );
  }
  return projectDir;
}

async function runGithubDeviceFlow(clientId) {
  const { authGithubDeviceFlow } = await import("./identity.js");
  process.stdout.write("GitHub device flow — local identity only (no room upload).\n");
  return authGithubDeviceFlow({
    clientId,
    openUrl: (url) => openPath(url),
    onUserCode: ({ userCode, verificationUri }) => {
      process.stdout.write(`Open ${verificationUri} and enter code: ${userCode}\n`);
    },
  });
}

async function main() {
  const argv = args(process.argv.slice(2));
  const cmd = argv._[0] || "";
  const rest = argv._.slice(1);

  // A flag that was accepted and then ignored is the failure this tool exists to argue against.
  if (argv._bad.length) {
    process.stderr.write(`${argv._bad.join("\n")}\n`);
    process.exitCode = 2;
    return;
  }
  if (argv._unknown.length) {
    process.stderr.write(`unknown flag ${argv._unknown.join(", ")} — ignored. \`rooms help\` lists them.\n`);
  }

  if (cmd === "version" || argv.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  if (cmd === "help" || cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP);
    return;
  }

  // Bare `rooms`: where it is, and the few commands that fit here (src/start.js).
  if (!cmd) {
    const { startScreen } = await import("./start.js");
    process.stdout.write(await startScreen(process.cwd()));
    return;
  }

  if (cmd === "mcp") {
    const sub = rest[0];
    if (sub === "install") {
      const { installMcp } = await import("./mcp-install.js");
      const result = await installMcp({ cwd: process.cwd() });
      const clients = result.clients || {};
      const label = (c) => {
        if (!c) return "skipped";
        if (!c.fileExisted) return "wrote";
        return c.serverCreated ? "merged" : "updated";
      };
      process.stdout.write(
        `cursor  ${label(clients.cursor)}  ${clients.cursor?.path || result.mcpPath}\n` +
          `claude  ${label(clients.claude)}  ${clients.claude?.path || ""}\n` +
          `codex   ${label(clients.codex)}  ${clients.codex?.path || ""}\n` +
          `server  ${result.serverKey}  npx -y iops-rooms@${result.version} mcp\n`,
      );
      if (result.skills?.cursor?.copied) process.stdout.write(`skill   cursor  ${result.skills.cursor.path}\n`);
      if (result.skills?.claude?.copied) process.stdout.write(`skill   claude  ${result.skills.claude.path}\n`);
      if (result.skills?.codex?.note) process.stdout.write(`skill   codex   ${result.skills.codex.note}\n`);
      process.stdout.write(
        `(${result.note})\n` +
          `Honest: Cursor → .cursor/mcp.json + .cursor/skills/; ` +
          `Claude Code → .mcp.json + .claude/skills/; ` +
          `Codex → .codex/config.toml (trusted project; no SKILL.md). Local only — see README.\n`,
      );
      return;
    }
    if (sub && sub !== "install") {
      throw new Error("usage: rooms mcp | rooms mcp install");
    }
    process.env.ROOMS_TOOL = process.env.ROOMS_TOOL || "mcp";
    await import("./mcp.js");
    return;
  }

  if (cmd === "init") {
    const { normalizeRoomNameOpt } = await import("./store.js");
    const { projectDir, meta, created } = await initRoom({
      name: normalizeRoomNameOpt(argv.name),
      code: argv.code,
      share: Boolean(argv.share),
    });
    const { board } = roomPaths(projectDir);
    process.stdout.write(
      created
        ? `created ${meta.id}  ${meta.name}\nboard   ${board}\n`
        : `already ${meta.id}  ${meta.name}\nboard   ${board}\n`,
    );
    if (argv.mcp) {
      const { installMcp } = await import("./mcp-install.js");
      const result = await installMcp({ cwd: projectDir });
      process.stdout.write(
        `mcp     cursor  ${result.clients?.cursor?.path || result.mcpPath}\n` +
          `mcp     claude  ${result.clients?.claude?.path || ""}\n` +
          `mcp     codex   ${result.clients?.codex?.path || ""} (iops-rooms@${result.version})\n`,
      );
      if (result.skills?.cursor?.copied) process.stdout.write(`skill   cursor  ${result.skills.cursor.path}\n`);
      if (result.skills?.claude?.copied) process.stdout.write(`skill   claude  ${result.skills.claude.path}\n`);
    }
    return;
  }

  if (cmd === "join") {
    const code = rest[0] || argv.code;
    const { normalizeRoomNameOpt } = await import("./store.js");
    const { projectDir, meta, created } = await joinRoom({
      code,
      name: normalizeRoomNameOpt(argv.name),
    });
    const { board } = roomPaths(projectDir);
    process.stdout.write(
      `${created ? "created" : "joined"} ${meta.id}  ${meta.name}\nboard   ${board}\n`,
    );
    return;
  }


  if (cmd === "rename") {
    const name = rest.join(" ").trim();
    if (!name) throw new Error("usage: rooms rename <name>");
    const dir = await requireRoomDir();
    const meta = await renameRoom(dir, name);
    process.stdout.write(`renamed  ${meta.id}  ${meta.name}\n`);
    return;
  }

  if (cmd === "status") {
    await status();
    return;
  }

  if (cmd === "index") {
    const { listRooms, writeIndex } = await import("./index-page.js");
    const rooms = await listRooms();
    process.stdout.write(
      rooms.length
        ? rooms
            .map(
              (r) =>
                `${r.id}  ${r.name}  ${r.events} ev  ${r.projectDir}`,
            )
            .join("\n") + "\n"
        : "no rooms found under ~/Projects (init first)\n",
    );
    if (argv.open) {
      const path = await writeIndex(rooms);
      openPath(path);
      process.stdout.write(`opened ${path}\n`);
    }
    return;
  }


  if (cmd === "live") {
    const dir = await roomDirOrCreate();
    const { startLiveBoard } = await import("./live.js");
    const live = await startLiveBoard(dir, { port: argv.port });
    const opened = openPath(live.url, { app: argv.app !== false && !argv.tab });
    process.stdout.write(
      `live  ${live.url}\n` +
        `${opened.mode === "app" ? "window  its own app window (--tab for a browser tab instead)\n" : ""}` +
        `(bind ${live.host} only — Ctrl+C to stop)\n`,
    );
    await new Promise(() => {});
    return;
  }

  if (cmd === "dash") {
    const { resolveProjectRoot } = await import("./git-info.js");
    const dir = await resolveProjectRoot(process.cwd());
    const { startDash, DASH_DEFAULT_PORT } = await import("./dash.js");
    const { LIVE_HOST } = await import("./live.js");
    const port = argv.port !== undefined ? Number(argv.port) : DASH_DEFAULT_PORT;
    const dash = await startDash(dir, { port });
    const opened = openPath(dash.url, { app: argv.app !== false && !argv.tab });
    process.stdout.write(
      `dash  ${dash.url}\n` +
        `${opened.mode === "app" ? "window  its own app window (--tab for a browser tab instead)\n" : ""}` +
        `(bind ${LIVE_HOST} only — Ctrl+C to stop)\n`,
    );
    await new Promise(() => {});
    return;
  }

  if (cmd === "companion") {
    const sub = rest[0] || "";
    const c = await import("./companion.js");
    const { resolveProjectRoot } = await import("./git-info.js");
    const { CLI_PATH } = await import("./hooks.js");
    const { boardProjectName } = await import("./board.js");
    const projectDir = await resolveProjectRoot(process.cwd());
    if (sub === "install" || sub === "remove") {
      const meta = await readMeta(projectDir).catch(() => ({}));
      const folder = argv.to ? resolve(String(argv.to)) : undefined;
      const opts = {
        folder,
        name: boardProjectName(meta, projectDir),
        nodeBin: process.execPath,
        cliPath: CLI_PATH,
        projectDir,
      };
      if (sub === "remove") {
        const r = await c.removeCompanionLauncher(opts);
        process.stdout.write(
          r === "removed" ? `removed companion launcher\n`
            : r === "not-ours" ? `that path was not a Rooms companion launcher; left alone\n`
              : `no companion launcher found\n`,
        );
        return;
      }
      process.stdout.write(
        `Companion launcher\n` +
          `  runs    rooms companion in ${projectDir}\n` +
          `  notify  OS notifications for new shares/issues while it runs\n` +
          "  off by default — this only writes the launcher; login-items are still yours to enable.\n",
      );
      if (!(await confirmOrStop(argv, "Write it?"))) return;
      const p = await c.installCompanionLauncher(opts);
      process.stdout.write(`written ${p.path}\nremove: ${rerunCommand()} companion remove${argv.to ? ` --to "${folder}"` : ""}\n`);
      return;
    }
    if (sub) throw new Error("usage: rooms companion [--every 5m] | rooms companion install|remove [--to <folder>] [--yes]");
    const everyMs = parseEvery(argv.every);
    await c.runCompanion({ projectDir, everyMs });
    return;
  }

  if (cmd === "open") {
    const dir = await roomDirOrCreate();
    const board = await refreshBoard(dir);
    const opened = openPath(board, { app: argv.app !== false && !argv.tab });
    process.stdout.write(
      `opened ${board}\n` +
        (opened.mode === "app" ? "window  its own app window (--tab for a browser tab instead)\n" : ""),
    );
    // After the board, never before it. Someone who ignores this still got what they asked for.
    const { offerGithubLink } = await import("./onboard.js");
    await offerGithubLink();
    return;
  }

  if (cmd === "post") {
    const text = rest.join(" ") || argv.note;
    const dir = await requireRoomDir();
    const ev = await postNote(dir, { text });
    process.stdout.write(`${ev.id}  ${ev.type}\n`);
    return;
  }

  if (cmd === "share-diff") {
    await shareDiff(argv);
    process.stdout.write("shared diff\n");
    return;
  }

  if (cmd === "request-review") {
    const dir = await requireRoomDir();
    await postNote(dir, {
      type: "review_requested",
      text: rest.join(" ") || "please review",
    });
    process.stdout.write("recorded: review requested — a row in the log. Nobody was notified.\n");
    return;
  }

  if (cmd === "approve") {
    const dir = await requireRoomDir();
    await postNote(dir, { type: "approved", text: rest.join(" ") || "approved" });
    process.stdout.write("recorded: approved — a row in the log. This permits nothing.\n");
    return;
  }

  if (cmd === "wait") {
    const dir = await requireRoomDir();
    const timeout = Number(argv.timeout) || 15_000;
    const fresh = await waitForNewEvents(dir, {
      since: argv.since,
      timeoutMs: timeout,
    });
    if (!fresh.length) {
      process.stdout.write("timeout: no new events\n");
      process.exitCode = 2;
      return;
    }
    process.stdout.write(`${fresh.length} new\n`);
    for (const ev of fresh) {
      process.stdout.write(`${ev.at}  ${ev.actor}  ${ev.type}  ${ev.text || ""}\n`);
    }
    return;
  }

  if (cmd === "whoami") {
    const a = await actor();
    const t = await tool();
    const d = await deviceId();
    const dir = await requireRoomDir().catch(() => process.cwd());
    const { resolveBranch } = await import("./git-info.js");
    const b = await resolveBranch(dir);
    const { authStatus } = await import("./identity.js");
    const s = await authStatus();
    const gh = s.github?.login
      ? `@${s.github.login} (verified)`
      : "— (not linked)";
    const gl = s.gitlab?.username
      ? `@${s.gitlab.username} (verified)`
      : "— (not linked)";
    process.stdout.write(
      `actor     ${a}\ntool      ${t}\ndeviceId  ${d}\nbranch    ${b || "—"}\ngithub    ${gh}\ngitlab    ${gl}\n`,
    );
    return;
  }

  // ------------------------------------------------------------------ git, with no room needed
  //
  // None of these calls requireRoomDir() or roomDirOrCreate(). Reading who built a repo works on a
  // checkout that has never heard of this tool, and making someone create a room first would put a
  // write in front of a read.
  if (cmd === "week" || cmd === "branch" || cmd === "file" || cmd === "badge" || cmd === "episode") {
    const { resolveProjectRoot } = await import("./git-info.js");
    // Run from the repository root, whichever subdirectory the command was typed in. `git log` was
    // already reading the whole history from a subdirectory, but the report was titled after the
    // folder — `api · last 7d` for a repo called something else entirely.
    const here = process.cwd();
    const dir = await resolveProjectRoot(here);
    const { buildReport, formatWeek, formatBranch, formatFile, renderBadgeSvg, defaultBase, reportToJson } =
      await import("./report.js");
    // One object on stdout and nothing else, so a consumer can pipe it without filtering prose out.
    const asJson = (r, meta) => {
      process.stdout.write(`${JSON.stringify(reportToJson(r, meta), null, 2)}\n`);
    };
    // A refusal still has to be JSON when JSON was asked for. Prose on stdout with exit 0 is the
    // worst combination available: unparseable, and reported as success.
    const refuseJson = (why, code = 0) => {
      process.stdout.write(`${JSON.stringify({ ok: false, reason: why }, null, 2)}\n`);
      if (code) process.exitCode = code;
    };
    // A pathspec the user typed is relative to where they typed it, so it is rebased onto the root
    // rather than reinterpreted there: `rooms file thing.js` inside src/api/ means that file.
    const fromHere = (p) => {
      const abs = resolve(here, String(p));
      const rel = relative(dir, abs);
      // Forward slashes: a git pathspec uses them on every platform, and `relative` hands back
      // `src\api\thing.js` on Windows. Git tolerates that for a bare path but pathspec magic —
      // which `--not` produces as `:(exclude)…` — is specified with `/`, so this is not left to
      // chance. It is also what the report prints, and a path is easier to read one way everywhere.
      return rel && !rel.startsWith("..") ? rel.split(sep).join("/") : String(p);
    };
    const paths = argv.path ? [fromHere(argv.path)] : [];
    const exclude = argv.not
      ? String(argv.not).split(",").map((x) => x.trim()).filter(Boolean).map(fromHere)
      : [];
    // The project as every clone of it names it (`owner/repo`), and the history a view of the whole
    // project reads: the default branch, wherever the checkout is, without moving it (git-info.js).
    const { readGitSnapshot, projectName, projectHistory } = await import("./git-info.js");
    const snap = await readGitSnapshot(dir);
    const hist = await projectHistory(dir, snap);
    const range = hist.away ? hist.ref : "";
    const name = await projectName(dir, { snap });

    if (cmd === "episode") {
      const { episodesFor, renderEpisodesText } = await import("./episode.js");
      const days = argv.days !== undefined ? Number(argv.days) : 7;
      if (!Number.isFinite(days) || days < 1 || days > 90) throw new Error("--days takes a number from 1 to 90");
      const bundle = await episodesFor(dir, { sinceDays: days });
      if (argv.json) {
        process.stdout.write(`${JSON.stringify(bundle, null, 2)}\n`);
        return;
      }
      process.stdout.write(renderEpisodesText(bundle));
      return;
    }

    if (cmd === "week") {
      const since = argv.since ? String(argv.since) : "7d";
      const r = await buildReport(dir, { since, paths, exclude, range });
      if (!r.ok) return failNotGit(r);
      // The checkout as it stands, the same lines as the board's Git card.
      const { branchPullRequest } = await import("./scm.js");
      const checkout = snap.ok ? { ...snap, pr: await branchPullRequest(dir, snap) } : null;
      // On another branch, what that branch adds: the report itself read the default branch.
      let away = null;
      if (hist.away) {
        const mine = await buildReport(dir, { range: `${hist.ref}..HEAD`, paths, exclude });
        if (mine.ok) away = { branch: hist.current, base: hist.base, ref: hist.label, report: mine };
      }
      // An empty window says how old the newest commit is and which window reaches it. Prose only;
      // --json is unchanged.
      let newest = null;
      if (!r.seen && !argv.json) {
        const { newestCommitAt } = await import("./git-history.js");
        newest = await newestCommitAt(dir, { paths, exclude, ref: range });
      }
      // Week over week, because "am I leaning harder on one model" is the question a weekly
      // report is actually asked. Only for the default window — a delta against an arbitrary
      // --since would be comparing this window to a window nobody chose.
      const { weekOverWeek, awayToJson } = await import("./report.js");
      if (argv.json) return asJson(r, { name, window: `last ${since}`, checkout, history: away ? awayToJson(away, { ref: hist.label }) : null });
      const delta = argv.since ? null : weekOverWeek(r, await buildReport(dir, { since: "14d", paths, exclude, range }));
      process.stdout.write(formatWeek(r, { name, window: `last ${since}`, delta, newest, checkout, reading: hist.away ? hist.label : "", away }));
      return;
    }

    if (cmd === "branch") {
      // Unnamed, the base is the one `week` reads: origin's copy of the default branch when this
      // clone has one, since a local main can lag it, and the output names the ref it compared.
      const base = rest[0] || (hist.away ? hist.label : await defaultBase(dir));
      if (!base) {
        if (argv.json) return refuseJson("no default branch to compare against; name one", 1);
        process.stderr.write("no default branch to compare against — name one: rooms branch main\n");
        process.exitCode = 1;
        return;
      }
      const head = snap.current || "HEAD";
      if (head === base) {
        if (argv.json) return refuseJson(`on ${base} already; there is no branch to compare`);
        process.stdout.write(`on ${base} already — rooms branch compares a branch against it\n`);
        return;
      }
      const r = await buildReport(dir, { range: `${base}..HEAD`, paths, exclude });
      if (!r.ok) return failNotGit(r);
      if (argv.json) return asJson(r, { name: head, window: `not in ${base}` });
      process.stdout.write(formatBranch(r, { branch: head, base }));
      return;
    }

    if (cmd === "file") {
      const target = rest[0] || argv.path;
      if (!target) {
        process.stderr.write("which file? rooms file src/auth.ts\n");
        process.exitCode = 1;
        return;
      }
      const r = await buildReport(dir, { paths: [fromHere(target)], exclude, since: argv.since || "" });
      if (!r.ok) return failNotGit(r);
      if (argv.json) {
        // Zero commits is an answer here rather than a special case: a consumer asking about a file
        // nobody touched wants `{"commits": {"seen": 0}}`, not a sentence it has to parse.
        return asJson(r, { name: fromHere(target), window: argv.since ? `last ${argv.since}` : "" });
      }
      if (!r.seen) {
        process.stdout.write(`no commits touch ${target} in this window\n`);
        return;
      }
      process.stdout.write(
        formatFile(r, { path: fromHere(target), window: argv.since ? `last ${argv.since}` : "" }),
      );
      return;
    }

    // badge: the project's, so the default branch's history wherever the checkout is.
    const r = await buildReport(dir, { since: argv.since ? String(argv.since) : "", paths, exclude, range });
    if (!r.ok) return failNotGit(r);
    const svg = renderBadgeSvg(r, { label: argv.label ? String(argv.label) : "agents" });
    const out = argv.out ? String(argv.out) : "";
    if (!out) {
      process.stdout.write(svg);
      return;
    }
    const { writeFile } = await import("node:fs/promises");
    await writeFile(out, svg, "utf8");
    process.stdout.write(`wrote ${out}\n  ![agents](${out})\n`);
    return;
  }

  if (cmd === "branches") {
    const dir = await requireRoomDir();
    const { readGitSnapshot } = await import("./git-info.js");
    const git = await readGitSnapshot(dir);
    const events = await readEvents(dir);
    process.stdout.write(`current  ${git.current || "—"}\n`);
    if (git.head) process.stdout.write(`head     ${git.head}\n`);
    process.stdout.write(`note     ${git.note}\n`);
    for (const name of git.branches) {
      const n = events.filter((e) => e.type !== "system" && (e.branch || "") === name).length;
      const mark = name === git.current ? "*" : " ";
      process.stdout.write(`${mark} ${name}  (${n} posts)\n`);
    }
    return;
  }

  if (cmd === "scm-status") {
    const dir = await requireRoomDir();
    const { scmStatus, formatScmStatus } = await import("./scm.js");
    const provider = argv.provider || rest[0] || "github";
    const s = await scmStatus(dir, { provider });
    process.stdout.write(formatScmStatus(s));
    return;
  }

  if (cmd === "sync-merge") {
    const bundle = rest[0];
    if (!bundle) throw new Error("usage: rooms sync-merge <bundle-dir>");
    const dir = await requireRoomDir();
    const result = await mergeRoomBundle(bundle, dir);
    process.stdout.write(`merged  +${result.added} events  (total ids ${result.total})  room ${result.meta.id}\n`);
    if (result.warnBadGithub) {
      process.stderr.write(
        `warn  ${result.warnBadGithub} event(s) claimed github login without a valid signature (imported anyway — see SECURITY.md)\n`,
      );
    }
    if (result.warnBadGitlab) {
      process.stderr.write(
        `warn  ${result.warnBadGitlab} event(s) claimed gitlab username without a valid signature (imported anyway — see SECURITY.md)\n`,
      );
    }
    return;
  }

  if (cmd === "sync-hint") {
    const { syncHint } = await import("./sync-hint.js");
    const h = syncHint();
    process.stdout.write(`${h.status}  ${h.message}\n`);
    for (const step of h.steps) process.stdout.write(`- ${step}\n`);
    return;
  }


  if (cmd === "auth") {
    const sub = rest[0] || "status";
    const {
      authGithubDeviceFlow,
      authGitlabDeviceFlow,
      authStatus,
      clearVerifiedIdentity,
      roomsHomeDir,
    } = await import("./identity.js");
    if (sub === "github") {
      const clientId = argv["client-id"] || process.env.ROOMS_GITHUB_CLIENT_ID;
      // `gh` first, because it needs nothing from anyone: the credential is already the user's,
      // no OAuth App has to exist, and nothing of ours appears in their authorised-apps list.
      // The device flow stays for machines without gh, and is used first when a client id is
      // given explicitly, since that is someone asking for it by name.
      let result;
      if (clientId && argv["device-flow"]) {
        result = await runGithubDeviceFlow(clientId);
      } else {
        try {
          const { authGithubCli } = await import("./identity.js");
          process.stdout.write("Reading your GitHub account from `gh` — local identity only.\n");
          result = await authGithubCli();
        } catch (err) {
          if (!clientId) throw err;
          process.stdout.write(`${err.message}\nFalling back to the device flow.\n`);
          result = await runGithubDeviceFlow(clientId);
        }
      }
      process.stdout.write(
        `verified github @${result.user.login}${result.via === "gh" ? "  (via gh)" : ""}\n` +
          `stored    ${roomsHomeDir()}/identity.json + device.key\n` +
          `(solo can stay unsigned; team leads opt into verified mode)\n`,
      );
      return;
    }
    if (sub === "gitlab") {
      const clientId = argv["client-id"] || process.env.ROOMS_GITLAB_CLIENT_ID;
      const host = argv.host || process.env.ROOMS_GITLAB_HOST || "https://gitlab.com";
      process.stdout.write(
        "GitLab device flow — local identity only (no room upload).\n",
      );
      const result = await authGitlabDeviceFlow({
        clientId,
        host,
        openUrl: (url) => openPath(url),
        onUserCode: ({ userCode, verificationUri }) => {
          process.stdout.write(
            `Open ${verificationUri} and enter code: ${userCode}\n`,
          );
        },
      });
      process.stdout.write(
        `verified gitlab @${result.user.username}\n` +
          `stored    ${roomsHomeDir()}/identity.json + device.key (0600)\n` +
          `(solo can stay unsigned; team leads opt into verified mode)\n`,
      );
      return;
    }
    if (sub === "status") {
      const s = await authStatus();
      process.stdout.write(
        [
          `home      ${s.home}`,
          `deviceId  ${s.deviceId}`,
          `actor     ${s.displayName}`,
          s.github?.login
            ? `github    @${s.github.login}  (verified)`
            : `github    —  (not linked)`,
          s.gitlab?.username
            ? `gitlab    @${s.gitlab.username}  (verified)`
            : `gitlab    —  (not linked)`,
          s.createdAt ? `since     ${s.createdAt}` : null,
          s.envOverride ? `note      env override → posts stamped unverified` : null,
          "",
        ]
          .filter((line) => line != null)
          .join("\n"),
      );
      return;
    }
    if (sub === "logout") {
      await clearVerifiedIdentity();
      process.stdout.write(`cleared verified identity under ${roomsHomeDir()}\n`);
      return;
    }
    throw new Error("usage: rooms auth github | rooms auth gitlab | rooms auth status | rooms auth logout");
  }

  if (cmd === "doctor") {
    const { runDoctor } = await import("./doctor.js");
    const report = await runDoctor({
      cwd: process.cwd(),
      livePort: argv.port || undefined,
    });
    process.stdout.write(report.format());
    process.exitCode = report.exitCode;
    return;
  }

  if (cmd === "record") {
    const sub = rest[0] || "";
    if (sub === "commit") {
      // Run by the git hook after every commit, so it must never slow or fail one: it prints nothing
      // and exits 0 whatever happens. Where there is no room it records nothing and creates nothing.
      try {
        const dir = await findRoomDir();
        if (!dir) return;
        // HEAD of THIS checkout: in a worktree it differs from the main checkout the room lives in.
        const { git } = await import("./git-history.js");
        const head = await git(process.cwd(), ["rev-parse", "HEAD"], { timeout: 4000 });
        if (!head.ok) return;
        const { agentFromEnv } = await import("./agent-markers.js");
        const { appendActivity, readActivity, editedByFor, checkoutRef } = await import("./activity.js");
        const { resolveBranch } = await import("./git-info.js");
        const found = agentFromEnv(process.env);
        const sha = head.out.trim();
        await appendActivity(dir, {
          kind: "commit",
          sha,
          madeIn: found?.agent ?? null,
          agentVersion: found?.version ?? null,
          entry: found?.entry ?? null,
          model: found?.model ?? null,
          // The files of this commit an agent's own hook saw it edit here since each was last
          // committed: what shows the commonest case, edits committed by hand from another terminal.
          editedBy: await editedByFor(process.cwd(), sha, await readActivity(dir)),
          checkout: await checkoutRef(process.cwd()),
          branch: (await resolveBranch(process.cwd())) || "",
          source: "git-hook",
        });
      } catch {
        /* never fail a commit */
      }
      return;
    }
    // Custom agents (and tests): allowlisted session/edit records. Quiet like agent-hook.
    if (sub === "session-start" || sub === "session-end" || sub === "edit") {
      try {
        const { recordCustom } = await import("./agent-hooks.js");
        let body = {};
        if (!process.stdin.isTTY) {
          const chunks = [];
          for await (const c of process.stdin) chunks.push(c);
          const raw = Buffer.concat(chunks).toString("utf8").trim();
          if (raw) body = JSON.parse(raw);
        }
        if (sub === "session-start") {
          await recordCustom({ ...body, kind: "session", phase: "start", cwd: body.cwd || process.cwd() });
        } else if (sub === "session-end") {
          await recordCustom({ ...body, kind: "session", phase: "end", cwd: body.cwd || process.cwd() });
        } else {
          const path = argv.path || body.path || body.file || rest[1];
          if (!path) throw new Error("usage: rooms record edit --path <file>");
          await recordCustom({
            ...body,
            kind: "edit",
            path: String(path),
            via: body.via || "record",
            cwd: body.cwd || process.cwd(),
          });
        }
      } catch {
        /* never disturb the agent */
      }
      process.exitCode = 0;
      return;
    }
    if (sub === "packages") {
      // Lockfile snapshot → package.* events (names/versions only). Opt-in; prints a one-line count.
      const { recordLockfilePackages } = await import("./packages.js");
      const r = await recordLockfilePackages(process.cwd());
      process.stdout.write(
        r
          ? `packages  ${r.added} new · ${r.changed} upgraded · ${r.removed} removed (${r.manager})\n`
          : "packages  no lockfile found (package-lock.json, pnpm-lock.yaml, or yarn.lock)\n",
      );
      return;
    }
    throw new Error(
      "usage: rooms record commit | session-start | session-end | edit --path <file> | packages",
    );
  }

  if (cmd === "agent-hook") {
    // Run by an agent's own hook on each event. It prints nothing and exits 0 whatever happens:
    // Claude Code adds a SessionStart hook's output to the model's context, and shows a failing
    // PostToolUse hook's stderr to the agent.
    try {
      const { runAgentHook } = await import("./agent-hooks.js");
      await runAgentHook(rest[0]);
    } catch {
      /* nothing reaches the agent */
    }
    process.exitCode = 0;
    return;
  }

  if (cmd === "team") {
    await team(rest, argv);
    return;
  }

  if (cmd === "org") {
    await org(rest, argv);
    return;
  }

  if (cmd === "share") {
    await shareCmd(rest, argv);
    return;
  }

  if (cmd === "inbox") {
    await inbox(argv);
    return;
  }

  if (cmd === "setup") {
    const { setupCommand } = await import("./setup/command.js");
    await setupCommand(rest, argv, { version: VERSION, confirmOrStop });
    return;
  }

  if (cmd === "shortcut") {
    // A launcher for people who never open a terminal: someone who does runs this once on their
    // machine, and from then on the board is an icon. It shows what it will write and asks first.
    const sub = rest[0] || "";
    if (sub && sub !== "remove") throw new Error("usage: rooms shortcut [--to <folder>] [--yes] | rooms shortcut remove [--to <folder>]");
    const s = await import("./shortcut.js");
    const { CLI_PATH } = await import("./hooks.js");
    const { resolveProjectRoot } = await import("./git-info.js");
    const { boardProjectName } = await import("./board.js");
    const projectDir = await resolveProjectRoot(process.cwd());
    const meta = await readMeta(projectDir).catch(() => ({}));
    const folder = argv.to ? resolve(String(argv.to)) : await s.defaultFolder();
    const p = s.plan({ folder, name: boardProjectName(meta, projectDir), nodeBin: process.execPath, cliPath: CLI_PATH, projectDir });
    const to = argv.to ? ` --to "${folder}"` : "";
    if (sub === "remove") {
      const r = await s.removeLauncher(p);
      process.stdout.write(
        r === "removed" ? `removed ${p.path}\n`
          : r === "not-ours" ? `${p.path} was not written by Rooms, so it was left alone\n`
            : `no launcher at ${p.path}\n`,
      );
      return;
    }
    const why = s.refusal(p.target);
    if (why) throw new Error(`No launcher was written: ${why}.`);
    process.stdout.write(
      `Launcher  ${p.path}\n` +
        `  opens   the Rooms board for ${projectDir}, in its own window\n` +
        `  runs    ${process.execPath} ${CLI_PATH} open, in that folder\n` +
        (p.os === "linux" ? "  it is listed in your applications menu\n" : "") +
        "Nothing else is written, and it runs nothing but that.\n",
    );
    if (!argv.yes) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        process.stderr.write("Not a terminal, so nothing was changed. Run it yourself, or add --yes once you have read the above.\n");
        process.exitCode = 2;
        return;
      }
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question("Write it? [y/N] ")).trim().toLowerCase();
      rl.close();
      if (answer !== "y" && answer !== "yes") {
        process.stdout.write("Nothing was changed.\n");
        return;
      }
    }
    await s.writeLauncher(p);
    process.stdout.write(
      `written. Double-click it to open the board. It runs this Node and this install of Rooms; if\n` +
        `either moves, run rooms shortcut again.\n` +
        `remove: ${rerunCommand()} shortcut remove${to}\n`,
    );
    return;
  }

  if (cmd === "hooks" && argv.agent) {
    const agent = String(argv.agent);
    const a = await import("./agent-hooks.js");
    if (!a.HOOK_AGENTS.includes(agent)) {
      throw new Error(`no hooks for "${agent}": supported agents are ${a.HOOK_AGENTS.join(", ")}`);
    }
    const sub = rest[0] || "";
    const { installHooks, CLI_PATH } = await import("./hooks.js");
    const user = Boolean(argv.user);
    const labels = { "claude-code": "Claude Code", codex: "Codex", cursor: "Cursor" };
    const planFns = {
      "claude-code": a.planClaudeHooks,
      codex: a.planCodexHooks,
      cursor: a.planCursorHooks,
    };
    const applyFns = {
      "claude-code": a.applyClaudeHooks,
      codex: a.applyCodexHooks,
      cursor: a.applyCursorHooks,
    };
    const removeFns = {
      "claude-code": a.removeClaudeHooks,
      codex: a.removeCodexHooks,
      cursor: a.removeCursorHooks,
    };
    const cmdFns = {
      "claude-code": a.claudeHookCommand,
      codex: a.codexHookCommand,
      cursor: a.cursorHookCommand,
    };
    const eventLines = {
      "claude-code": "  + SessionStart, SessionEnd, and PostToolUse on Edit|Write|MultiEdit|NotebookEdit\n",
      codex: "  + SessionStart, SessionEnd, and PostToolUse on apply_patch|Edit|Write\n",
      cursor: "  + sessionStart, sessionEnd, and afterFileEdit (Agent / Cmd+K; not Tab-only)\n",
    };
    if (sub === "uninstall") {
      const r = await removeFns[agent]({ cwd: process.cwd(), user });
      process.stdout.write(r.removed ? `removed the Rooms hooks from ${r.path}\n` : `no Rooms hooks in ${r.path}\n`);
      return;
    }
    if (sub !== "install") {
      throw new Error(
        `usage: rooms hooks install --agent ${a.HOOK_AGENTS.join("|")} [--user] [--yes] | rooms hooks uninstall --agent …`,
      );
    }
    const plan = await planFns[agent]({ cwd: process.cwd(), user, cliPath: CLI_PATH });
    // Every git hook the install writes, by name, and what each one posts to the room.
    const { planGitHooks } = await import("./hooks.js");
    const gitPlan = await planGitHooks({ cwd: process.cwd() });
    const gitLines = gitPlan.hooks
      .map((h) => {
        const where = gitPlan.root ? relative(gitPlan.root, h.path).split(sep).join("/") : h.path;
        const state =
          h.state === "new"
            ? "(new file)"
            : h.state === "ours"
              ? "(replaces Rooms' own)"
              : "(yours is there: the install stops, unless --force, which keeps yours as a .rooms-backup beside it)";
        return `git          ${where}  ${state}\n               ${h.purpose}\n`;
      })
      .join("");
    process.stdout.write(
      `${labels[agent]}  ${plan.path}${plan.exists ? "" : "  (new file)"}\n` +
        eventLines[agent] +
        `  runs  ${cmdFns[agent]({ cliPath: CLI_PATH })}\n` +
        (plan.hasOurs
          ? "  the Rooms hooks already in it are replaced; every other hook stays as it is\n"
          : plan.exists
            ? "  every hook already in the file stays as it is\n"
            : "") +
        (plan.copy === "write"
          ? "  a copy of the file as it is now is kept beside it, for uninstall\n"
          : plan.copy === "kept"
            ? "  the copy beside it, from before Rooms first changed the file, is kept\n"
            : "") +
        (user ? "" : "  the file is added to .git/info/exclude, so it cannot be committed by accident\n") +
        gitLines +
        "Kept, in .room/agent-activity.jsonl: which session, which file in this project it edited, and\n" +
        "when; and in the room's own log, commit subjects, changed file names and branch switches.\n" +
        "Never code, prompts, replies or the transcript. Nothing is sent anywhere.\n",
    );
    if (!argv.yes) {
      if (!process.stdin.isTTY || !process.stdout.isTTY) {
        process.stderr.write("Not a terminal, so nothing was changed. Run it yourself, or add --yes once you have read the above.\n");
        process.exitCode = 2;
        return;
      }
      const { createInterface } = await import("node:readline/promises");
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const answer = (await rl.question("Install? [y/N] ")).trim().toLowerCase();
      rl.close();
      if (answer !== "y" && answer !== "yes") {
        process.stdout.write("Nothing was changed.\n");
        return;
      }
    }
    await installHooks({ cwd: process.cwd(), force: Boolean(argv.force) });
    await applyFns[agent](plan, { cwd: process.cwd(), user });
    process.stdout.write(
      `installed. ${labels[agent]} uses it from its next edit; if a session that is already open records\n` +
        `nothing, start a new one.\n` +
        `undo: ${rerunCommand()} hooks uninstall --agent ${agent}${user ? " --user" : ""}\n`,
    );
    return;
  }

  if (cmd === "hooks") {
    const sub = rest[0] || "";
    const { installHooks, uninstallHooks } = await import("./hooks.js");
    if (sub === "install") {
      const result = await installHooks({
        cwd: process.cwd(),
        force: Boolean(argv.force),
      });
      process.stdout.write(
        `installed hooks in ${result.hooksDir}\n` +
          result.written.map((p) => `  ${p}\n`).join("") +
          `node  ${result.nodeBin}\ncli   ${result.cliPath}\n` +
          `(local opt-in only — not IDE telemetry; uninstall: rooms hooks uninstall)\n`,
      );
      return;
    }
    if (sub === "uninstall") {
      const result = await uninstallHooks({ cwd: process.cwd() });
      process.stdout.write(
        result.removed.length
          ? `removed:\n${result.removed.map((p) => `  ${p}`).join("\n")}\n`
          : "no Rooms hooks to remove\n",
      );
      return;
    }
    throw new Error("usage: rooms hooks install [--force] | rooms hooks uninstall");
  }

  if (cmd === "export-room") {
    const dir = await requireRoomDir();
    const out = rest[0] || "room-bundle";
    const dest = await exportRoomBundle(dir, out);
    process.stdout.write(`exported  ${dest}\n`);
    return;
  }

  if (cmd === "import-room") {
    const bundle = rest[0];
    if (!bundle) throw new Error("usage: rooms import-room <bundle-dir>");
    const result = await importRoomBundle(bundle, process.cwd());
    process.stdout.write(
      `imported  room ${result.meta.id}  ${result.meta.name}\nboard   ${result.projectDir}/.room/board.html\n`,
    );
    return;
  }

  if (cmd === "export") {
    await exportMd(rest[0]);
    return;
  }

  process.stderr.write(`unknown command: ${cmd}\n\n${HELP}`);
  process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${err.message || err}\n`);
  process.exitCode = 1;
});

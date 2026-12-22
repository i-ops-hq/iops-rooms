/**
 * What bare `rooms` says: where it was run, and the few commands that fit there, rather than every
 * command at once, which `rooms help` lists. It reads git and this machine's team-room links, and
 * writes nothing.
 */
import { basename, relative } from "node:path";

/** One command and what it does; laid out at the end, so every row lines up with the longest. */
const row = (command, what) => ({ command, what });
/** A folder name as a shell reads it: quoted only when it has to be. */
const shellWord = (name) => (/^[\w./-]+$/.test(name) ? name : `'${name.replace(/'/g, "'\\''")}'`);
const UNREADABLE = new Set(["git-missing", "git-refused", "git-failed"]);
/** What Rooms is for. The README opens with this sentence. */
export const TAGLINE = "See who built your project and which AI helped. Share your team's status and AI setups through your own GitHub.";

export async function startScreen(cwd) {
  const g = await import("./git-info.js");
  const dir = await g.resolveProjectRoot(cwd);
  const snap = await g.readGitSnapshot(dir);
  const out = [];

  if (!snap.ok && UNREADABLE.has(snap.reason)) {
    // A repository git would not read is not a folder without one: say what git said.
    out.push(`Rooms · ${basename(dir)}\n\n${snap.note}\n`);
  } else if (!snap.ok) {
    out.push(`Rooms · ${await g.projectName(dir)}, not a git repository\n\n`);
    out.push("Who built a project, and which AI helped, comes from its git history, and this folder has none.\n");
    const below = await g.repositoriesBelow(dir, { depth: 2, limit: 8 });
    if (below.length) {
      // A folder of projects: the answer is inside one of them, never a history or a room here.
      const names = below.map((p) => relative(dir, p) || basename(p));
      out.push(`It holds git repositories: ${names.join(", ")}${below.length >= 8 ? ", and more" : ""}. Run rooms inside one of them:\n\n`);
      out.push(`  cd ${shellWord(names[0])}\n  rooms\n`);
    } else {
      out.push("\n");
      out.push(row("git init", "start a history here; Rooms reads it from the first commit"));
      out.push(row("rooms open", "a board for posts from you and your agents, without git"));
    }
  } else {
    const name = await g.projectName(dir, { snap });
    const hist = await g.projectHistory(dir, snap);
    const where = snap.current === "HEAD" ? "a detached HEAD" : snap.current || "no branch yet";
    if (hist.away) {
      const n = await g.commitsNotIn(dir, hist.ref);
      out.push(`Rooms · ${name}, on ${where} (${n} commit${n === 1 ? "" : "s"} not in ${hist.label} yet)\n\n`);
    } else {
      out.push(`Rooms · ${name}, on ${where}\n\n`);
    }
    // What it is for, before the commands: a stranger who typed `rooms` once reads this line first.
    // The README's opening line says the same thing; test/rooms-starts-where-you-are.test.js holds
    // the two together.
    out.push(`${TAGLINE}\n\n`);
    out.push(row("rooms week", hist.away ? `who built it this week, and which AI helped, read from ${hist.label}` : "who built it this week, and which AI helped"));
    out.push(row("rooms episode", "session → edits → packages → commits on this machine"));
    if (hist.away) out.push(row("rooms branch", "what this branch adds, and which AI helped"));
    out.push(row("rooms open", "the board: commits, people, agents and branches"));
    const { teamForProject } = await import("./team.js");
    const linked = await teamForProject(dir).catch(() => ({ team: null }));
    if (linked.team) {
      out.push(row("rooms team board", `your team's status, from ${linked.id}`));
      out.push(row("rooms dash", "local activity plus team/org floors"));
      out.push(row("rooms inbox", "share requests and [rooms] Issues for you"));
      out.push(row("rooms companion", "OS notifications for inbox while it runs"));
      out.push(row("rooms team packages", "package names across the team (observe)"));
      out.push(row("rooms setup catalog", "setup names and owners (no file bodies)"));
      out.push(row("rooms setup show", "the AI setups your team shares"));
    } else {
      out.push(row("rooms team join", "share your status with your team, through a private GitHub repository"));
      out.push(row("rooms dash", "local activity on this machine"));
    }
  }
  out.push("\nEvery command: rooms help\n");
  const width = Math.max(0, ...out.filter((o) => typeof o === "object").map((o) => o.command.length)) + 1;
  return out.map((o) => (typeof o === "object" ? `  ${o.command.padEnd(width)} ${o.what}\n` : o)).join("");
}

// Attribution as a number you can read in a terminal.
//
// The board is the poster. This is the habit: `rooms week` after a long session, `rooms branch`
// before a PR, `rooms file` when something looks like an agent dump. None of them needs a room, a
// server, a browser or an account — they read git and print.
//
// One rule runs through all of it: **"no agent recorded" is a first-class number, not a leftover
// slice.** A plain commit is not evidence that no agent was used; whether an agent writes a trailer
// depends on the tool, its mode and its settings. Every figure here is a floor, and the output says so rather than letting a reader
// mistake it for a measurement of how much AI wrote their code.

import { readCommits, rollUpAgents, rollUpContributors, sinceArg } from "./git-history.js";
import { CONFIG_NOTE, readAgentConfig, whyNothingRecorded } from "./agent-config.js";
import { readGitSnapshot } from "./git-info.js";
import { activityFor } from "./activity.js";
import { agentLabel } from "./agent-markers.js";
import { trackingWords, uncommittedWords } from "./git-info.js";
import { pullRequestWords } from "./scm.js";

/** k/M once the digits stop being readable. Shared with the board's own shortener by shape, not code
 *  — this one is for a fixed-width terminal column and never returns more than five characters. */
export function compact(n) {
  const v = Math.abs(Number(n) || 0);
  const sign = Number(n) < 0 ? "-" : "";
  if (v >= 1_000_000) return `${sign}${(v / 1_000_000).toFixed(1)}M`;
  if (v >= 10_000) return `${sign}${Math.round(v / 1000)}k`;
  if (v >= 1_000) return `${sign}${(v / 1000).toFixed(1)}k`;
  return `${sign}${v}`;
}

/**
 * Whole percentages that sum to exactly 100.
 *
 * Rounding each row on its own does not: three rows of one third round to 33 and sum to 99, and the
 * badge is a stacked bar whose segments are drawn from these numbers, so a missing point is a
 * visible gap and a spare point runs off the end. Largest remainder hands the leftover points to
 * the rows that lost the most in rounding, which is the standard fix and is stable for a given
 * input. A row with any share at all keeps at least 1%, because a segment of width zero reads as
 * "not present" rather than "small".
 */
export function allocatePercent(rows, seen) {
  if (!seen || !rows.length) return rows.map((row) => ({ ...row, pct: 0 }));
  const exact = rows.map((row) => (row.share / seen) * 100);
  const out = rows.map((row, i) => ({ ...row, pct: Math.max(exact[i] > 0 ? 1 : 0, Math.floor(exact[i])) }));
  let left = 100 - out.reduce((n, row) => n + row.pct, 0);
  const order = rows
    .map((_, i) => i)
    .sort((a, b) => (exact[b] - Math.floor(exact[b])) - (exact[a] - Math.floor(exact[a])));
  for (let k = 0; left > 0 && k < order.length * 2; k++) {
    out[order[k % order.length]].pct += 1;
    left -= 1;
  }
  // Over 100 only when the 1% floor was applied to more rows than there were spare points.
  for (let k = order.length - 1; left < 0 && k >= 0; k--) {
    if (out[order[k]].pct > 1) {
      out[order[k]].pct -= 1;
      left += 1;
    }
  }
  return out;
}

/**
 * The numbers every surface here shares.
 *
 * `seen` is the denominator for every percentage: the commits this window actually read. Dividing by
 * the repo total instead would report "38% of 104" where the 38 came from a filtered set.
 */
export async function buildReport(projectDir, opts = {}) {
  const { since = "", paths = [], exclude = [], range = "", limit = 500 } = opts;
  const r = await readCommits(projectDir, { since, paths, exclude, range, limit });
  if (!r.ok) return { ok: false, note: r.note || "not a git checkout" };

  const agents = rollUpAgents(r.commits);
  const contributors = rollUpContributors(r.commits);
  // The second evidence source, and a different question: not which commits recorded an agent, but
  // which agents this repository is set up for. Read on the same pass as the commits so no caller
  // can print one without having the other — the first source is a floor and saying so is only
  // half an answer when the second one is sitting in the same checkout.
  const config = await readAgentConfig(projectDir);
  const insertions = r.commits.reduce((n, c) => n + c.insertions, 0);
  const deletions = r.commits.reduce((n, c) => n + c.deletions, 0);
  const seen = r.commits.length;

  // One row per agent, then the co-authored commits no family claims, then the commits that
  // recorded nothing at all — so callers never have to remember to add a slice back in.
  //
  // **The co-authored rows are two, not one, and neither says "agent".** As one row labelled
  // "co-author, not a known agent" it read 47% on astral-sh/uv with a long bar directly above
  // "no agent recorded", and the eye took it for half the repository being agent-written. Inside
  // it were Zanie Blue with 157 commits, Charlie Marsh with 14, and release bots — not one AI
  // agent in the top twelve. A number that reads as more than it is, which is the thing this tool
  // exists to refuse.
  const rows = allocatePercent(
    [
      ...agents.agents.map((a) => ({
        id: a.id, label: a.label, commits: a.commits, share: a.share, variants: a.variants || [],
      })),
      {
        id: "coauthor-bot",
        label: "co-author that says it is a bot",
        commits: agents.coauthoredByBot,
        share: agents.coauthoredByBot,
      },
      {
        id: "coauthor",
        label: "co-author, no bot marker — usually a person",
        commits: agents.coauthoredByPerson,
        share: agents.coauthoredByPerson,
      },
      { id: "unrecorded", label: "no agent recorded", commits: agents.plain, share: agents.plain },
    ].filter((row) => row.commits > 0),
    seen,
  );

  return {
    ok: true,
    seen,
    total: r.total,
    // How many commits carry more than one agent, so every surface can say the rows overlap
    // rather than leaving a reader to discover the counts sum past the header.
    multi: agents.multi,
    truncated: r.truncated,
    insertions,
    deletions,
    commits: r.commits,
    rows,
    agents,
    contributors,
    config,
    // A third source, kept apart from both of the others: what the git hook observed on this
    // machine about where each commit was made. Never added into `rows` or `agents`.
    observed: observedFrom(r.commits, await activityFor(projectDir)),
    since: sinceArg(since),
    range,
    paths,
    exclude,
  };
}

/**
 * Why nothing was attributed, printed only when nothing was.
 *
 * A window where every commit is `no agent recorded` looks identical whether the setup is broken,
 * the tool in use never wrote trailers, or no agent was involved at all — and a reader cannot tell
 * which, so they cannot tell whether to go looking. Two of those three answers are "nothing is
 * wrong", which the output has never said.
 *
 * **Silent the moment anything is attributed.** Not a threshold: at 1% the reader has evidence the
 * mechanism works and does not need telling how it works. And **no command is offered**, because
 * the one this was first scoped around — `rooms hooks install` — writes a board post and not a
 * trailer. Attribution comes from the agent; this tool measures it and must not manufacture it.
 */
export function formatWhyEmpty(report) {
  if (!report || !report.agents) return "";
  if (report.agents.attributed > 0) return "";
  if (!report.seen) return "";
  const why = whyNothingRecorded(report.config);
  return why ? `\n${wrap(why)}\n` : "";
}

/**
 * What the repository declares, as its own block beneath the mix.
 *
 * Deliberately prose and not a second bar chart. A chart invites comparison with the one above it,
 * and these two things do not compare: the rows above are commits and these are files. Putting a
 * percentage on a config file would be inventing a denominator out of nothing.
 *
 * Absence is stated rather than omitted. A repository that declares nothing is a finding — it is
 * the reason the trailer count is the only evidence there is — and leaving the block out entirely
 * would make "nothing declared" and "not looked at" identical to a reader.
 */
export function formatConfig(report) {
  const said = configSentences(report);
  if (!said.length) return "";
  if (!report.config.ok) return `\n${said[0]}\n`;
  return `\n${said.map((text) => wrap(text)).join("\n")}\n`;
}

/** The sentences `formatConfig` wraps for a terminal, for surfaces that lay text out themselves. */
export function configSentences(report) {
  const config = report && report.config;
  if (!config) return [];
  if (!config.ok) return [`Agent config: ${config.note}.`];

  const named = config.agents.map((a) => `${a.label} (${a.files.join(", ")})`);
  if (!named.length && !config.crossVendor) {
    return [
      "This repository commits no agent config file — no AGENTS.md, CLAUDE.md, .claude/, " +
        ".cursor/ or the rest — so the trailers above are the only evidence there is.",
    ];
  }

  const parts = [...named];
  if (config.crossVendor) parts.push("a cross-vendor AGENTS.md");
  const list = parts.length === 1
    ? parts[0]
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  return [`Configured for: ${list}.`, CONFIG_NOTE];
}

/**
 * The report as data, for anything downstream of a person reading it.
 *
 * **Every caveat the text carries is a field here.** A consumer that gets `{"claude": 6}` and
 * nothing else will publish "6% AI-written" as a fact, which is the exact misuse the prose spends
 * four sentences refusing — and a caveat that only exists in the terminal is a caveat that does not
 * survive contact with the thing most likely to misquote it.
 *
 * So `floor`, `multi`, `truncated`, the model variants, the two co-author buckets kept apart, what
 * the repository declares, and why nothing was recorded are all carried. They are not decoration:
 * each one exists because a number was once read as more than it was.
 */
/**
 * What the git hook observed about the commits in a window, or null where it never ran.
 *
 * Only commits the hook saw are counted, and the rest are reported as not observed rather than as
 * made by hand: the hook sees only this machine, and only since it was installed.
 */
export function observedFrom(commits, activity) {
  const records = (activity || []).filter((a) => a && a.kind === "commit" && a.sha);
  if (!records.length) return null;
  const bySha = new Map(records.map((a) => [a.sha, a]));
  const seen = (commits || []).filter((c) => bySha.has(c.sha)).map((c) => bySha.get(c.sha));
  const made = seen.filter((a) => a.madeIn);
  const byAgent = {};
  for (const a of made) byAgent[a.madeIn] = (byAgent[a.madeIn] || 0) + 1;
  // Commits carrying files an agent's own hook saw it edit, by agent. A commit two agents edited
  // counts once in the total and once for each of them.
  const edited = seen.filter((a) => a.editedBy && Object.keys(a.editedBy).length);
  const editedByAgent = {};
  for (const a of edited) for (const id of Object.keys(a.editedBy)) editedByAgent[id] = (editedByAgent[id] || 0) + 1;
  const since = records.map((a) => String(a.at || "")).filter(Boolean).sort()[0] || null;
  return {
    since,
    commits: (commits || []).length,
    observed: seen.length,
    madeInSession: made.length,
    byAgent,
    agentEdited: edited.length,
    editedByAgent,
    // Whether any agent's own hooks have reported here at all, which is what makes "0 of 2" an
    // answer rather than the silence of something nobody installed.
    agentHooks: (activity || []).some((a) => a && (a.kind === "edit" || a.kind === "session")),
  };
}

/** The sentence that travels with any observed count, for the same reason FLOOR_NOTE travels with a share. */
export const OBSERVED_NOTE =
  "Where a commit was made comes from the git hook, and which files an agent edited from the " +
  "agent's own hooks, only where they are installed. Neither is a claim about whose lines a commit " +
  "holds, and neither is added to the rows above.";

/** The block for `rooms week`: counts only, and when the hook began observing. */
export function formatObserved(observed) {
  if (!observed) return "";
  const since = String(observed.since || "").slice(0, 10);
  const out = [`\nObserved on this machine since ${since}, by the git hook you installed:\n`];
  if (!observed.observed) {
    out.push(`  none of these ${observed.commits} commits: they were made before the hook, or elsewhere\n`);
    return out.join("");
  }
  const agents = Object.entries(observed.byAgent)
    .sort((a, b) => b[1] - a[1])
    .map(([id, n]) => `${agentLabel(id)} ${n}`)
    .join(", ");
  out.push(
    `  made inside an agent session  ${observed.madeInSession} of ${observed.observed} observed` +
      `${agents ? ` (${agents})` : ""}\n`,
  );
  // Only where an agent's hooks have reported something, so a repository without them is not told
  // "0 of 2" about something nothing was watching.
  if (observed.agentHooks) {
    const editors = Object.entries(observed.editedByAgent)
      .sort((a, b) => b[1] - a[1])
      .map(([id, n]) => `${agentLabel(id)} ${n}`)
      .join(", ");
    out.push(
      `  carry files an agent edited   ${observed.agentEdited} of ${observed.observed} observed` +
        `${editors ? ` (${editors})` : ""}\n`,
    );
  }
  if (observed.commits > observed.observed) {
    out.push(`  not observed                  ${observed.commits - observed.observed}, made before the hook or elsewhere\n`);
  }
  out.push(`\n${wrap(OBSERVED_NOTE)}\n`);
  return out.join("");
}

export function reportToJson(report, { name = "", window = "", checkout = null, history = null } = {}) {
  const config = report.config || null;
  return {
    // This checkout as it stands, apart from the window: uncommitted counts, upstream, pull request.
    ...(checkout ? { now: nowToJson(checkout) } : {}),
    // Present only when the checkout is on another branch: the history read was the default branch's.
    ...(history ? { history } : {}),
    project: name,
    window,
    commits: { seen: report.seen, total: report.total, truncated: Boolean(report.truncated) },
    lines: { added: report.insertions, removed: report.deletions },
    people: report.contributors.length,
    rows: report.rows.map((r) => ({
      id: r.id,
      label: r.label,
      commits: r.commits,
      percent: r.pct,
      // The models under an agent, when the trailers named more than one. Flattening these would
      // put Claude Code back to appearing five times, which 0.5.4 removed.
      models: (r.variants || []).map((v) => ({ label: v.label, commits: v.commits })),
    })),
    attributed: report.agents.attributed,
    // Kept apart in the data for the same reason they are kept apart in the rows: one of these is
    // mostly people, and merging them produced a 47% bar that read as agent work.
    coAuthored: {
      byBot: report.agents.coauthoredByBot,
      byPersonOrUnmarked: report.agents.coauthoredByPerson,
    },
    unrecorded: report.agents.plain,
    // How many commits carry more than one agent, so a consumer knows the rows overlap rather than
    // discovering it when they sum past the commit count.
    multiAgentCommits: report.multi,
    declared: config && config.ok
      ? {
          agents: config.agents.map((a) => ({ id: a.id, label: a.label, files: a.files })),
          crossVendorAgentsMd: config.crossVendor,
          note: CONFIG_NOTE,
        }
      : null,
    whyNothingRecorded: report.agents.attributed === 0 ? whyNothingRecorded(config) || null : null,
    // Beside the rows, never inside them: where the git hook saw each commit made. Null where the
    // hook has never run, which is not the same as zero.
    observed: report.observed ? { ...report.observed, note: OBSERVED_NOTE } : null,
    floor: FLOOR_NOTE,
  };
}

/** The sentence that has to travel with every percentage on every surface. */
export const FLOOR_NOTE =
  '"no agent recorded" is not "no agent used". Whether an agent writes a Co-Authored-By trailer ' +
  "depends on the tool, its mode and its settings, so a plain commit only means none was recorded. " +
  "Every share here is a floor.";

const BAR_W = 22;
function bar(pct) {
  const filled = Math.max(pct > 0 ? 1 : 0, Math.round((pct / 100) * BAR_W));
  return "█".repeat(Math.min(BAR_W, filled)) + "░".repeat(Math.max(0, BAR_W - filled));
}

/**
 * The models beneath their agent, when the trailers named more than one.
 *
 * The agent is the row and the model is a detail of it. Only shown when there is something to
 * choose between: a single model adds a line that repeats what the row above already said.
 */
function modelLines(row, width, countWidth) {
  const variants = row.variants || [];
  if (variants.length < 2) return [];
  const shown = variants.slice(0, MODELS_SHOWN);
  const rest = variants.length - shown.length;
  const lines = shown.map(
    (v) => `    ${v.label}`.padEnd(width + 2) + `  ${String(v.commits).padStart(countWidth)}`,
  );
  if (rest > 0) {
    const more = variants.slice(MODELS_SHOWN).reduce((n, v) => n + v.commits, 0);
    lines.push(`    and ${rest} more`.padEnd(width + 2) + `  ${String(more).padStart(countWidth)}`);
  }
  return lines;
}

//: Enough to show the mix without turning one agent into a page.
const MODELS_SHOWN = 4;

/** The mix, as the block every command shares. `delta` is an optional id -> change in commits. */
export function formatMix(report, { delta = null } = {}) {
  if (!report.rows.length) return "  no commits in this window\n";
  const w = Math.max(...report.rows.map((r) => r.label.length));
  const cw = Math.max(...report.rows.map((r) => String(r.commits).length));
  return report.rows
    .map((r) => {
      const d = delta && delta[r.id] != null && delta[r.id] !== 0
        ? `  ${delta[r.id] > 0 ? "+" : "−"}${Math.abs(delta[r.id])}`
        : "";
      const line = `  ${r.label.padEnd(w)}  ${String(r.commits).padStart(cw)}  ${bar(r.pct)} ${String(r.pct).padStart(3)}%${d}`;
      return [line, ...modelLines(r, w, cw)].join("\n");
    })
    .join("\n") + "\n" + splitNote(report);
}

/**
 * Said out loud, because the count column and the percentage column answer different questions
 * once a commit has two agents on it: the counts are "commits this agent appears on" and can
 * overlap, the percentages are that commit split between them and always total 100.
 */
function splitNote(report) {
  const text = splitSentence(report);
  return text ? `\n${wrap(text, 74, "  ")}\n` : "";
}

export function splitSentence(report) {
  const n = Number(report.multi) || 0;
  if (!n) return "";
  return (
    `${n} commit${n === 1 ? "" : "s"} record${n === 1 ? "s" : ""} more than one agent. ` +
    "The counts are commits an agent appears on, so they overlap. The percentages split each " +
    "such commit evenly, so they still total 100."
  );
}

/**
 * The one sentence a reader repeats, before the dashboard they have to read.
 *
 * The data was always here and the tool made people infer it: a header, a bar and two caveats, with
 * the finding sitting inside the bar. On this repository that is "Claude co-authored 24 of the last
 * 24 commits here", which is about their repository rather than about the tool having run.
 *
 * The caveats stay exactly where they are. A floor stated after the number is honesty; instead of
 * the number it is a tool that will not say what it found.
 */
export function finding(report) {
  const skip = new Set(["unrecorded", "coauthor", "coauthor-bot"]);
  const agents = (report.rows || [])
    .filter((row) => Number(row.commits) > 0 && !skip.has(row.id))
    .sort((a, b) => b.commits - a.commits);
  if (!report.seen) return "";
  // The majority case, and the one the sentence above does not reach: many agents write no
  // trailer, so a first-time reader of a normal repository got the old dashboard and no finding.
  // The gap IS the finding, and it is a better one — a statistic about somebody else's tool is
  // less interesting than a hole in your own record. Worded so it says what was read and nothing
  // more: no trailer is not no agent, which is what the note underneath has always said.
  if (!agents.length) {
    const declared = (report.config && report.config.ok ? report.config.agents || [] : [])
      .map((agent) => agent.label);
    const also = declared.length
      ? `, and ${declared.length === 1 ? `${declared[0]} is` : `${declared.join(", ")} are`} configured in this repository`
      : "";
    const said = report.seen === 1
      ? "The last commit here records no agent"
      : `None of the last ${report.seen} commits here records an agent`;
    return `${said}${also}.\n`;
  }
  const [top, ...rest] = agents;
  // "1 of the last 1 commit" is arithmetic where a sentence belongs.
  if (report.seen === 1 && top.commits === 1 && !rest.length) {
    return `${top.label} co-authored the last commit here.\n`;
  }
  const of = `of the last ${report.seen} commit${report.seen === 1 ? "" : "s"} here`;
  const others = rest.length
    ? `, and ${rest.map((row) => `${row.label} ${row.commits}`).join(", ")}`
    : "";
  return `${top.label} co-authored ${top.commits} ${of}${others}.\n`;
}

function header(name, window, report) {
  const bits = [`${report.seen} commit${report.seen === 1 ? "" : "s"}`];
  if (report.insertions || report.deletions) {
    bits.push(`+${compact(report.insertions)} −${compact(report.deletions)}`);
  }
  const people = report.contributors.length;
  if (people) bits.push(`${people} ${people === 1 ? "person" : "people"}`);
  return `${name}${window ? ` · ${window}` : ""}\n${bits.join(" · ")}\n`;
}

/** Wrapped to a terminal width, so the honesty note never becomes one 190-column line. */
export function wrap(text, width = 76, indent = "") {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = "";
  for (const word of words) {
    if (line && (line + " " + word).length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => indent + l).join("\n");
}

/**
 * The way on from an empty window: how old the newest commit is, and a window that reaches it.
 * The suggested window is one `sinceArg` understands, and a test runs it to check it does reach.
 */
export function quietWindow(newest, now = Date.now()) {
  // Rounded, not rounded up: 0.5.12 said "11 days old" of a commit ten days and a few seconds old,
  // found by probing the published package.
  const days = Math.max(1, Math.round((now - newest) / 86_400_000));
  const reach =
    days <= 14 ? "14d" : days <= 30 ? "30d" : days <= 90 ? "90d" : days <= 365 ? "1y" : `${Math.ceil(days / 365)}y`;
  return `The newest commit here is ${days} day${days === 1 ? "" : "s"} old; rooms week --since ${reach} reads back to it.`;
}

/**
 * Each row's change against the week before, or null. Only when there IS a previous week: on a
 * repository two days old every row read "+39", which is arithmetically true and says nothing — a
 * comparison against a window with no commits in it is just the current number with a plus sign.
 */
export function weekOverWeek(current, prior) {
  if (!current || !current.ok || !prior || !prior.ok || !(prior.seen > current.seen)) return null;
  const before = new Map(prior.rows.map((row) => [row.id, row.commits]));
  const delta = {};
  for (const row of current.rows) {
    const priorHalf = (before.get(row.id) || 0) - row.commits;
    delta[row.id] = row.commits - priorHalf;
  }
  return delta;
}

/**
 * This checkout as it stands, under the week: what is not committed, where the branch is against
 * its upstream, and its pull request. The same lines the board's Git card shows, from the same words.
 */
export function formatNow(state) {
  if (!state) return "";
  const lines = [
    `uncommitted: ${uncommittedWords(state.uncommitted) || "nothing"}`,
    trackingWords(state).text,
    pullRequestWords(state.pr),
  ].filter(Boolean);
  return `\nRight now, in this checkout (${state.current}):\n${lines.map((l) => `  ${l}\n`).join("")}`;
}

/** The checkout's state as data, for `--json`: counts, the upstream, and the pull request. */
export function nowToJson(state) {
  if (!state) return null;
  const { files, added, removed, untracked } = state.uncommitted || {};
  return {
    branch: state.current,
    uncommitted: { files, added, removed, untracked },
    upstream: state.upstream || null,
    ahead: state.ahead ?? null,
    behind: state.behind ?? null,
    pr: state.pr || null,
  };
}

export function formatWeek(report, { name = "", window = "last 7 days", delta = null, newest = null, now = Date.now(), checkout = null, reading = "", away = null } = {}) {
  const said = finding(report);
  const out = [said, said ? "\n" : "", header(name, reading ? `${reading} · ${window}` : window, report), "\n", formatMix(report, { delta })];
  if (!report.seen && newest) out.push(`\n${wrap(quietWindow(newest, now))}\n`);
  if (report.truncated) {
    out.push(`\nReading the newest ${report.seen} of ${report.total} commits in this window.\n`);
  }
  out.push(`\n${wrap(FLOOR_NOTE)}\n`);
  out.push(formatConfig(report));
  out.push(formatWhyEmpty(report));
  out.push(formatObserved(report.observed));
  out.push(formatAway(away));
  out.push(formatNow(checkout));
  return out.join("");
}

/**
 * The branch the checkout is on, when the report read the default branch instead: how many of its
 * commits the default branch does not have yet, and what they record. `away` is `{ branch, base,
 * report }`, the report being `base..HEAD`.
 */
export function formatAway(away) {
  return away ? `\n${wrap(awaySentence(away))}\n` : "";
}

/** The same sentence, unwrapped, for the board: it says what the terminal says. */
export function awaySentence(away) {
  const n = away.report.seen;
  // The ref it was counted against, origin/main when that is what was read, so it can be checked.
  const base = away.ref || away.base;
  if (!n) return `This checkout is on ${away.branch}, which has no commits ${base} lacks.`;
  const mix = away.report.rows.filter((r) => r.commits).map((r) => `${r.label} ${r.commits}`).join(", ");
  return `This checkout is on ${away.branch}: ${n} commit${n === 1 ? "" : "s"} not in ${base} yet (${mix}). rooms branch shows them.`;
}

/** The same, as data for `--json`: the branch read, and what the checkout's own branch adds. */
export function awayToJson(away, { ref = "" } = {}) {
  return {
    branch: away.base,
    ref,
    checkout: {
      branch: away.branch,
      commits: away.report.seen,
      rows: away.report.rows.filter((r) => r.commits).map((r) => ({ id: r.id, label: r.label, commits: r.commits })),
    },
  };
}

export function formatBranch(report, { branch = "HEAD", base = "" } = {}) {
  const out = [header(`${branch}`, base ? `not in ${base}` : "", report), "\n", formatMix(report)];
  const who = report.contributors.map((c) => c.name).join(", ");
  if (who) out.push(`\nby ${who}\n`);
  out.push(`\n${wrap(FLOOR_NOTE)}\n`);
  out.push(formatConfig(report));
  out.push(formatWhyEmpty(report));
  return out.join("");
}

export function formatFile(report, { path = "", window = "" } = {}) {
  const out = [header(path, window, report), "\n", formatMix(report), "\n"];
  for (const c of report.commits.slice(0, 12)) {
    const agent = c.agents[0]?.label || "no agent recorded";
    const when = c.at ? c.at.slice(0, 10) : "";
    const stat = c.isMerge ? "merge" : `+${compact(c.insertions)} −${compact(c.deletions)}`;
    out.push(
      `  ${c.shortSha}  ${when}  ${c.author.name.slice(0, 18).padEnd(18)}  ${agent.slice(0, 20).padEnd(20)}  ${stat}\n`,
    );
  }
  if (report.commits.length > 12) {
    out.push(`  … and ${report.commits.length - 12} older commit(s) touching this path\n`);
  }
  out.push(`\n${wrap(FLOOR_NOTE)}\n`);
  return out.join("");
}

// ------------------------------------------------------------------------------- the badge

/** Verdana 11px is what shields.info measures against; this approximation is within a pixel or two
 *  per character, which is close enough for a badge and needs no font metrics table. */
function textWidth(s) {
  return Math.ceil(String(s).length * 6.2);
}
const BADGE_COLOURS = {
  claude: "#8b5cf6",
  cursor: "#2f6fed",
  codex: "#1e9e5a",
  copilot: "#d98324",
  devin: "#e5484d",
  gemini: "#4285f4",
  jules: "#a142f4",
  aider: "#00897b",
  amazonq: "#ff9900",
  windsurf: "#0ea5a4",
  // Two greys, deliberately close: neither is a claim about a tool, and a reader should see them
  // as the same kind of thing — a commit whose agent this table cannot name.
  coauthor: "#6f7480",
  unrecorded: "#8a8f99",
};

/**
 * A README badge, rendered locally into an SVG file.
 *
 * A badge gets copied; a board has to be opened. It is a stacked bar rather than a single number,
 * because a single "48% AI" number is the claim this tool cannot support — the unrecorded segment
 * has to be visible in the same picture, at the same size, as the ones it is being compared with.
 */
export function renderBadgeSvg(report, { label = "agents" } = {}) {
  const rows = report.rows.length ? report.rows : [{ id: "unrecorded", label: "no commits", commits: 0, pct: 100 }];
  const value = rows.map((r) => `${r.label === "no agent recorded" ? "unrecorded" : r.label} ${r.pct}%`).join(" · ");
  const lw = textWidth(label) + 12;
  const vw = textWidth(value) + 14;
  const w = lw + vw;
  const h = 20;

  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  let x = lw;
  const segs = rows
    .map((r) => {
      const seg = (r.pct / 100) * vw;
      // Named so the segments are distinguishable from the badge's own chrome — by a reader
      // opening the file, and by the test that counts them.
      const rect = `<rect class="seg" data-agent="${esc(r.id)}" x="${x.toFixed(1)}" y="0" width="${Math.max(0, seg).toFixed(1)}" height="${h}" fill="${BADGE_COLOURS[r.id] || "#8a8f99"}"/>`;
      x += seg;
      return rect;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" role="img" aria-label="${esc(`${label}: ${value}`)}">
  <title>${esc(`${label}: ${value}`)} — from Co-Authored-By trailers only; unrecorded is not "no agent used"</title>
  <rect width="${w}" height="${h}" rx="3" fill="#2b2f38"/>
  <rect x="0" y="0" width="${lw}" height="${h}" fill="#40454f"/>
  ${segs}
  <rect width="${w}" height="${h}" rx="3" fill="none" stroke="rgba(0,0,0,0.15)"/>
  <g font-family="Verdana,DejaVu Sans,sans-serif" font-size="11" fill="#fff">
    <text x="6" y="14">${esc(label)}</text>
    <text x="${lw + 7}" y="14">${esc(value)}</text>
  </g>
</svg>
`;
}

/** The default branch to compare a feature branch against, without asking the user to name it. */
export async function defaultBase(projectDir) {
  const snap = await readGitSnapshot(projectDir);
  return snap.ok ? snap.defaultBranch || "" : "";
}

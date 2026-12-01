export const meta = {
  purpose:
    "Which files (or folders) on a remote have a name like something, and/or changed since a time, newest first, with path, size and modification time. Walks the whole tree with --fast-list under a timeout and says when it stopped early. Modification time is what the remote reports: a deleted file does not show up, and a file moved on Google Drive keeps its time.",
  params: {
    remote: "the remote, with or without a folder; default the RCLONE_REMOTE setting or the only remote",
    path: "optional: a folder under it to search in",
    name: "optional: words the name contains (case does not matter); with several words the name must hold all of them, in any order",
    since: "optional: only files modified after this: a duration (36h, 7d), a date (2026-11-30) or words (yesterday, today, 3 days ago)",
    until: "optional: only files modified before this (same forms)",
    type: "optional: 'files' (default), 'dirs' or 'both'",
    max: "optional: rows to return (default 100)",
    timeoutSec: "optional: stop the walk after this many seconds (default 120)",
  },
  returns: "{target, query:{name, since, until, type}, count, matches:[{path, isDir, size, bytes, modified, mime}], truncated?, incomplete?}",
  example: 'await scripts.run("find", { remote: "my-remote:", name: "budget", since: "7d" })',
};

import { joinPath, escapeGlob, ageFlag, human } from "../lib/util.mjs";

export default async function ({ rclone }, { remote, path = "", name, since, until, type = "files", max = 100, timeoutSec = 120 } = {}) {
  if (!name && !since && !until) throw new Error("find needs `name`, `since` or `until`");
  const target = joinPath(await rclone.pick(remote), path);
  const words = String(name ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const flags = ["-R", "--fast-list", "--ignore-case"];
  if (type === "files") flags.push("--files-only");
  if (type === "dirs") flags.push("--dirs-only");
  if (words.length) flags.push("--include", `**/*${escapeGlob([...words].sort((a, b) => b.length - a.length)[0])}*`);
  const query = { name: name ?? null, since: since ?? null, until: until ?? null, type };
  if (since) {
    query.sinceFlag = ageFlag(since);
    flags.push("--max-age", query.sinceFlag);
  }
  if (until) {
    query.untilFlag = ageFlag(until);
    flags.push("--min-age", query.untilFlag);
  }
  const ls = await rclone.lsjson(target, flags, { timeoutMs: timeoutSec * 1000 });
  let rows = ls.items;
  if (words.length) rows = rows.filter((x) => words.every((w) => String(x.Path).toLowerCase().includes(w)));
  rows.sort((a, b) => String(b.ModTime).localeCompare(String(a.ModTime)));
  const matches = rows.slice(0, max).map((x) => ({ path: x.Path, isDir: !!x.IsDir, size: x.IsDir || x.Size < 0 ? null : human(x.Size), bytes: x.IsDir || x.Size < 0 ? null : x.Size, modified: x.ModTime?.slice(0, 19), mime: x.MimeType }));
  return { target, query, count: rows.length, matches, ...(rows.length > max ? { truncated: true } : {}), ...(ls.timedOut || ls.truncated ? { incomplete: ls.note } : {}) };
}

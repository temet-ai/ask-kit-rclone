export const meta = {
  purpose:
    "What is at a path on a remote, and how big it is: the entries (folders first, with size and modification time) and the total file count and bytes under the path. Output is capped, and says when a listing or the size count stopped early.",
  params: {
    remote: "the remote, with or without a folder (my-remote: or my-remote:folder); default the RCLONE_REMOTE setting or the only remote",
    path: "optional: a folder under it",
    depth: "optional: levels to list (default 1: just what is directly there)",
    size: "optional: false skips the total size (a large tree takes a while; default true)",
    dirsOnly: "optional: true lists folders only",
    max: "optional: entries to return (default 200)",
  },
  returns: "{target, count, entries:[{path, name, isDir, size, bytes, modified, mime}], shown, truncated?, size:{count, bytes, human}|{timedOut, note}}",
  example: 'await scripts.run("browse", { remote: "my-remote:", depth: 1 })',
};

import { joinPath, human } from "../lib/util.mjs";

export default async function ({ rclone }, { remote, path = "", depth = 1, size = true, dirsOnly = false, max = 200 } = {}) {
  const target = joinPath(await rclone.pick(remote), path);
  const flags = ["--max-depth", String(depth)];
  if (depth > 1) flags.unshift("-R", "--fast-list");
  if (dirsOnly) flags.push("--dirs-only");
  const [ls, total] = await Promise.all([
    rclone.lsjson(target, flags, { timeoutMs: 90_000 }),
    size ? rclone.size(target, ["--fast-list"], { timeoutMs: 90_000 }).catch((e) => ({ error: String(e.message).slice(0, 300) })) : null,
  ]);
  const items = ls.items.sort((a, b) => Number(b.IsDir) - Number(a.IsDir) || String(a.Path).localeCompare(String(b.Path)));
  const entries = items.slice(0, max).map((x) => ({ path: x.Path, name: x.Name, isDir: !!x.IsDir, size: x.IsDir || x.Size < 0 ? null : human(x.Size), bytes: x.IsDir || x.Size < 0 ? null : x.Size, modified: x.ModTime?.slice(0, 19), mime: x.MimeType }));
  return {
    target,
    count: items.length,
    entries,
    shown: entries.length,
    ...(items.length > max ? { truncated: true } : {}),
    ...(ls.timedOut || ls.truncated ? { listingIncomplete: ls.note } : {}),
    ...(total ? { size: total.count != null ? { count: total.count, bytes: total.bytes, human: human(total.bytes), ...(total.sizeless ? { sizeless: total.sizeless } : {}) } : total } : {}),
  };
}

export const meta = {
  purpose:
    "The text of one file on a remote (capped): a plain file as it is, a Google Doc as text, a Sheet as CSV, a Drawing as SVG. Binary content is reported, not returned. Also the file's size, type and modification time.",
  params: {
    remote: "the remote, with or without a folder; default the RCLONE_REMOTE setting or the only remote",
    path: "the file under it (or put the whole path in `remote`)",
    bytes: "optional: how many bytes to return (default 20000, at most 1048576)",
    offset: "optional: start this many bytes into the file",
  },
  returns: "{target, file:{size, bytes, modified, mime}|null, text, bytes, truncated} or {target, binary:true, ...}",
  example: 'await scripts.run("read", { remote: "my-remote:", path: "notes/index.md" })',
};

import { joinPath, human } from "../lib/util.mjs";

export default async function ({ rclone }, { remote, path = "", bytes = 20_000, offset = 0 } = {}) {
  const target = joinPath(await rclone.pick(remote), path);
  let file = null;
  let fileNote = null;
  try {
    const ls = await rclone.lsjson(target, ["--files-only"], { timeoutMs: 30_000 });
    const f = ls.items.length === 1 ? ls.items[0] : null;
    if (f) file = { size: f.Size < 0 ? "unknown (exported on the fly)" : human(f.Size), bytes: f.Size, modified: f.ModTime?.slice(0, 19), mime: f.MimeType ?? null };
  } catch (e) {
    fileNote = String(e.message).slice(0, 200);
  }
  const r = await rclone.read(target, { bytes, offset });
  return { target, file, ...(fileNote ? { fileNote } : {}), ...r };
}

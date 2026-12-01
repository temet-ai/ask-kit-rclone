export const meta = {
  purpose:
    "Whether a local folder (or another remote) matches a remote, and what differs: files only on one side, files whose content differs, errors. Uses `rclone check` (sizes and hashes where the backend has them). One-way mode ignores extras on the destination. A large tree takes minutes, so it runs under a timeout and says when it stopped early.",
  params: {
    src: "the source: a remote path or a local folder",
    dst: "the destination: a remote path or a local folder",
    oneWay: "optional: true reports only what is missing or different at dst (extras on dst are ignored)",
    sizeOnly: "optional: true compares sizes only (fast; for backends with no hashes, such as Google Docs)",
    download: "optional: true downloads both sides and compares the bytes (slow)",
    include: "optional: only paths matching this glob",
    max: "optional: paths to list per category (default 50)",
    timeoutSec: "optional: stop after this many seconds (default 300)",
  },
  returns: "{src, dst, identical, problems?:[a side that could not be read], counts:{match, differ, onlyInSrc, onlyInDst, errors}, onlyInSrc:[path], onlyInDst:[path], differ:[path], errors:[path], timedOut?, note?}",
  example: 'await scripts.run("compare", { src: "my-remote:", dst: "/path/to/local/copy", oneWay: true })',
};

import { normRemote } from "../lib/util.mjs";

export default async function ({ rclone }, { src, dst, oneWay = false, sizeOnly = false, download = false, include, max = 50, timeoutSec = 300 } = {}) {
  if (!src || !dst) throw new Error("compare needs `src` and `dst`");
  const s = /^[/.~]/.test(String(src)) ? String(src) : normRemote(src);
  const d = /^[/.~]/.test(String(dst)) ? String(dst) : normRemote(dst);
  const flags = ["--combined", "-", "--fast-list"];
  if (oneWay) flags.push("--one-way");
  if (sizeOnly) flags.push("--size-only");
  if (download) flags.push("--download");
  if (include) flags.push("--include", include);
  const r = await rclone.go({ timeoutMs: timeoutSec * 1000 }, "check", s, d, ...flags);
  const buckets = { "=": [], "+": [], "-": [], "*": [], "!": [] };
  for (const line of r.out.split("\n")) {
    const m = line.match(/^([=+\-*!]) (.+)$/);
    if (m) buckets[m[1]].push(m[2]);
  }
  const total = Object.values(buckets).reduce((n, x) => n + x.length, 0);
  if (r.code !== 0 && r.code !== 1 && !total && !r.timedOut) throw new Error(`rclone check: ${(r.err || "failed").split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 400)}`);
  // A side that does not exist or cannot be read is not "files only on the other side": say so.
  const problems = [...new Set(r.err.split("\n").filter((l) => /root directory|Failed to (check|create file system)|directory not found|couldn't|didn't find|connection refused/i.test(l)).map((l) => l.replace(/^\S+ \S+ /, "").slice(0, 300)))].slice(0, 4);
  const cut = (a) => a.slice(0, max);
  const incomplete = r.timedOut || r.truncated;
  return {
    src: s,
    dst: d,
    oneWay,
    identical: !incomplete && !problems.length && r.code === 0 && !buckets["+"].length && !buckets["-"].length && !buckets["*"].length && !buckets["!"].length,
    counts: { match: buckets["="].length, differ: buckets["*"].length, onlyInSrc: buckets["+"].length, onlyInDst: buckets["-"].length, errors: buckets["!"].length },
    onlyInSrc: cut(buckets["+"]),
    onlyInDst: cut(buckets["-"]),
    differ: cut(buckets["*"]),
    errors: cut(buckets["!"]),
    ...(problems.length ? { problems, note: "a side could not be read, so the lists below are not a real comparison" } : {}),
    ...(buckets["+"].length > max || buckets["-"].length > max || buckets["*"].length > max ? { listsCutAt: max } : {}),
    ...(incomplete ? { incomplete: true, note: r.note ?? "output cut off at the size cap; the comparison is incomplete" } : {}),
  };
}

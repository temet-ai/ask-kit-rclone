import path from "node:path";
import { isLocalPath } from "../rclone.mjs";

export const meta = {
  purpose:
    "Whether an rclone transfer is running now and how far along it is: each running rclone process with its command, source, destination, how long it has run, and its progress (bytes, files, checks, rate, ETA, errors) read from its --log-file or the file its output goes to, or from its --rc server. The log's ERROR lines come back even when it has no stats lines (--log-level NOTICE hides them). For a local destination, `landed` counts the files and bytes already there, which answers how far along when the log cannot. Use it before starting a sync (a second transfer must not start while one runs).",
  params: {
    logFile: "optional: a log file to read progress from when the process was started with its output redirected somewhere this cannot see",
    total: "optional: true to also size each transfer's source with `rclone size --fast-list` (a remote listing; slow on a big drive), to set `landed` against it",
  },
  returns: "{running, processes:[{pid, command, source, dest, elapsed, args, progress:{source:'log'|'rc'|'none', found, bytes:{done,total,percent,rate,eta}, files, checks, elapsed, errors, lastErrors, errorLines, ageSeconds, note?}, landed:{path, files, bytes, newest, inFlight?, partial?}|null, sourceSize?:{count, bytes}|{error}}]}",
  example: 'await scripts.run("transfers")',
};

export default async function ({ rclone }, { logFile, total } = {}) {
  const procs = await rclone.processes();
  const out = [];
  for (const p of procs) {
    const progress = await rclone.progress(logFile ? { ...p, logFile: p.logFile ?? logFile } : p);
    const { rcUser, rcPass, outputFiles, flags, ...rest } = p;
    const row = { ...rest, progress, landed: rclone.landed ? rclone.landed(p.dest, { cwd: p.cwd }) : null };
    if (total && p.source && row.landed) {
      try {
        row.sourceSize = await rclone.size(isLocalPath(p.source) && p.cwd ? path.resolve(p.cwd, p.source) : p.source, ["--fast-list"]);
      } catch (e) {
        row.sourceSize = { error: String(e.message).slice(0, 300) };
      }
    }
    out.push(row);
  }
  return { running: out.length > 0, processes: out };
}

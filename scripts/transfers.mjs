export const meta = {
  purpose:
    "Whether an rclone transfer is running now and how far along it is: each running rclone process with its command, source, destination, how long it has run, and its progress (bytes, files, checks, rate, ETA, errors) read from its --log-file or the file its output goes to, or from its --rc server. Use it before starting a sync (a second transfer must not start while one runs).",
  params: {
    logFile: "optional: a log file to read progress from when the process was started with its output redirected somewhere this cannot see",
  },
  returns: "{running, processes:[{pid, command, source, dest, elapsed, args, progress:{source:'log'|'rc'|'none', found, bytes:{done,total,percent,rate,eta}, files, checks, elapsed, errors, lastErrors, ageSeconds, note?}}]}",
  example: 'await scripts.run("transfers")',
};

export default async function ({ rclone }, { logFile } = {}) {
  const procs = await rclone.processes();
  const out = [];
  for (const p of procs) {
    const progress = await rclone.progress(logFile ? { ...p, logFile: p.logFile ?? logFile } : p);
    const { rcUser, rcPass, outputFiles, ...rest } = p;
    out.push({ ...rest, progress });
  }
  return { running: out.length > 0, processes: out };
}

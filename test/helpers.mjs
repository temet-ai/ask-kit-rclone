import { makeRclone } from "../rclone.mjs";

export const STATE = "/state/rclone/downloads";
const ok = (out = "", extra = {}) => ({ code: 0, out, err: "", ...extra });

/** A client over a fake rclone: `handler(args, opts)` returns {code,out,err} (or a string for stdout) per command. Calls are recorded. */
export function client({ handler, act = false, remote = null, config = null, listProcesses = null, pushed = [], stateDir = STATE } = {}) {
  const calls = [];
  const executor = async (args, opts) => {
    calls.push({ args, opts });
    const r = await handler(args, opts);
    return typeof r === "string" ? ok(r) : r ?? ok();
  };
  const rclone = makeRclone({ executor, act, remote, config, cwd: "/work", stateDir, listProcesses, push: (e) => pushed.push(e) });
  return { rclone, calls, pushed };
}

export const lsjsonOut = (rows) => `[\n${rows.map((r) => JSON.stringify(r)).join(",\n")}\n]\n`;
export const row = (Path, o = {}) => ({ Path, Name: Path.split("/").pop(), Size: 10, MimeType: "text/plain", ModTime: "2026-11-30T10:00:00Z", IsDir: false, ...o });

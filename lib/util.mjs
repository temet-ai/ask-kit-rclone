// Small helpers shared by the module and the scripts: remote paths, rclone's globs and times, listings, progress text.

/** "my-remote" -> "my-remote:"; "my-remote:dir" and "/local/dir" stay as they are (a name with no colon is taken to be a remote). */
export function normRemote(r) {
  const s = String(r ?? "").trim();
  if (!s) return "";
  if (s.startsWith("/") || s.startsWith("./") || s.startsWith("../") || s.startsWith("~")) return s;
  return s.includes(":") ? s : `${s}:`;
}

/** Join a remote (with or without a folder) and a path: ("r:", "a/b") -> "r:a/b"; ("r:dir", "a") -> "r:dir/a". */
export function joinPath(remote, p = "") {
  const r = normRemote(remote);
  const rest = String(p ?? "").replace(/^\/+/, "");
  if (!rest) return r;
  if (r.endsWith(":") || r.endsWith("/")) return r + rest;
  return `${r}/${rest}`;
}

/** Escape what rclone's filter globs treat as special. */
export const escapeGlob = (s) => String(s).replace(/[\\*?[\]{}]/g, "\\$&");

const pad = (n) => String(n).padStart(2, "0");
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localDateTime = (d) => `${localDate(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const UNIT_MS = { minute: 60e3, min: 60e3, hour: 3600e3, day: 86400e3, week: 7 * 86400e3, month: 30 * 86400e3, year: 365 * 86400e3 };

/**
 * A time for rclone's --max-age / --min-age: a duration ("36h", "7d", "1w"), a date ("2026-11-30"), a date and time, or words
 * ("today", "yesterday", "3 days ago", "last week"). Returns the string to pass. Throws when it cannot read it.
 */
export function ageFlag(v, now = new Date()) {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) throw new Error("a time is needed");
  if (/^\d+(\.\d+)?(ns|us|ms|s|m|h|d|w|M|y)$/i.test(s) && !/^\d{4}-/.test(s)) return String(v).trim();
  if (/^\d{4}-\d\d-\d\d(t\d\d:\d\d(:\d\d)?)?$/.test(s)) return String(v).trim().replace(/t/i, "T");
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (s === "today") return localDate(midnight(now));
  if (s === "yesterday") return localDate(new Date(midnight(now).getTime() - 86400e3));
  const m = s.match(/^(?:(\d+)|a|an|one|last)\s+(minute|min|hour|day|week|month|year)s?(?:\s+ago)?$/);
  if (m) return `${Math.max(1, Math.round((Number(m[1] ?? 1) * UNIT_MS[m[2]]) / 1000))}s`;
  const t = Date.parse(String(v));
  if (!Number.isNaN(t)) return localDateTime(new Date(t));
  throw new Error(`cannot read the time "${v}": use a duration (36h, 7d), a date (2026-11-30), or "yesterday"`);
}

/** The rows of `rclone lsjson` output, tolerant of output cut off part way: one object per line is parsed, a broken last line is dropped. */
export function parseLsjson(text) {
  const t = String(text ?? "").trim();
  if (!t) return [];
  try {
    const v = JSON.parse(t);
    return Array.isArray(v) ? v : [v];
  } catch {}
  const out = [];
  for (const line of t.split("\n")) {
    const l = line.trim().replace(/,$/, "");
    if (!l.startsWith("{")) continue;
    try {
      out.push(JSON.parse(l));
    } catch {}
  }
  return out;
}

export function human(n) {
  if (n == null || !Number.isFinite(Number(n))) return null;
  let v = Number(n);
  const u = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let i = 0;
  while (Math.abs(v) >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${i ? v.toFixed(v >= 100 ? 0 : 1) : v} ${u[i]}`;
}

/** "[[dd-]hh:]mm:ss" from ps -> seconds. */
export function etimeSeconds(e) {
  const m = String(e).trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/**
 * The latest progress in rclone's stats text (a log file written with --stats, or stderr): the block
 *   Transferred: 1.2 GiB / 4 GiB, 30%, 5 MiB/s, ETA 10m / Transferred: 12 / 40, 30% / Checks: 5 / 5, 100% / Elapsed time: 4m1s / Errors: 0
 * or the one-line form  "1.2 GiB / 4 GiB, 30%, 5 MiB/s, ETA 10m (xfr#12/40)". Returns what it found, with `null` for the rest.
 */
export function parseStats(text) {
  const t = String(text ?? "").replace(/\r/g, "\n");
  const last = (re) => {
    let m = null;
    for (const x of t.matchAll(re)) m = x;
    return m;
  };
  const U = "(?:[KMGTPE]i?B|B|[Bb]ytes?)";
  const N = `([\\d.]+\\s*${U})`;
  const bytes = last(new RegExp(`Transferred:[^\\d\\n]*${N}\\s*\\/\\s*${N},\\s*(\\d+|-)%?(?:,\\s*([\\d.]+\\s*[KMGTPE]?i?B(?:ytes)?\\/s|-))?(?:,\\s*ETA\\s*([^\\s,]+))?`, "g"));
  const files = last(/Transferred:[^\d\n]*(\d+)\s*\/\s*(\d+),\s*(\d+|-)%/g);
  const checks = last(/Checks:\s+(\d+)\s*\/\s*(\d+),\s*(?:\d+%|-)/g);
  const elapsed = last(/Elapsed time:\s+(\S+)/g);
  const errors = last(/^\s*Errors:\s+(\d+)/gm);
  const one = last(new RegExp(`(?:INFO\\s*:\\s*)?${N}\\s*\\/\\s*${N},\\s*(\\d+|-)%,\\s*([\\d.]+\\s*[KMGTPE]?i?B(?:ytes)?\\/s|-),\\s*ETA\\s*([^\\s(]+)(?:\\s*\\(xfr#(\\d+)\\/(\\d+)\\))?`, "g"));
  const allErr = [...t.matchAll(/^.*\bERROR\s*:.*$/gm)];
  const errLines = allErr.map((m) => m[0].trim().slice(0, 300)).slice(-3);
  const out = {
    bytes: bytes ? { done: bytes[1].trim(), total: bytes[2].trim(), percent: bytes[3] === "-" ? null : Number(bytes[3]), rate: bytes[4] ?? null, eta: bytes[5] ?? null } : one ? { done: one[1].trim(), total: one[2].trim(), percent: one[3] === "-" ? null : Number(one[3]), rate: one[4], eta: one[5] } : null,
    files: files ? { done: Number(files[1]), total: Number(files[2]) } : one?.[6] ? { done: Number(one[6]), total: Number(one[7]) } : null,
    checks: checks ? { done: Number(checks[1]), total: Number(checks[2]) } : null,
    elapsed: elapsed?.[1] ?? null,
    errors: errors ? Number(errors[1]) : null,
    lastErrors: errLines,
    errorLines: allErr.length,
  };
  out.found = !!(out.bytes || out.files || out.checks || out.elapsed);
  return out;
}

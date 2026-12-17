interface RcloneResult { code: number; out: string; err: string; timedOut?: boolean; truncated?: boolean; note?: string }
interface RcloneRemote { name: string; type: string | null; access: string; target: string | null; scope?: string; fields: Record<string, string>; hidden: string[] }
interface RcloneProcess { pid: number; command: string; source: string | null; dest: string | null; elapsed: string; elapsedSeconds: number | null; args: string[]; cwd: string | null; logFile: string | null; rc: { addr: string; auth: boolean } | null; outputFiles: string[] }

declare const rclone: {
  remote: string | null;  // the default remote ("my-remote:"): RCLONE_REMOTE, or the only configured remote once pick() has run
  config: string | null;  // the RCLONE_CONFIG file, or null for rclone's own default
  stateDir: string;       // this kit's own folder: a download into it is a read
  act: boolean;           // true when this ask may change things

  // Any rclone command, no shell: pass each argument separately ("lsf", "my-remote:", "--max-depth", "1"). Never throws on a non-zero exit;
  // it throws for:
  //  - a command that changes something when rclone.act is false: copy, sync, move and bisync (to a remote, or to a folder outside stateDir), delete, purge,
  //    mkdir, touch, rcat, link, dedupe, config create/update/delete, backend commands that change things, rc commands other than the read ones.
  //    --dry-run makes a change a read. A copy, copyto or sync of a remote INTO stateDir (and `backend copyid` into it) is a read.
  //  - what prints credentials: `config show`, `config dump`, `config string`, `reveal`, -vv, --dump, --log-level DEBUG (use rclone.remotes() or `config redacted`);
  //  - what never ends or waits for a person: mount, nfsmount, serve, rcd, ncdu, authorize (a browser sign-in: the person runs it), `config` alone, `config reconnect`,
  //    --daemon, -i/--interactive;
  //  - a second transfer to a destination another rclone process is already writing.
  // Every call has a timeout (120 s for reads, 10 minutes for changes) and a cap on its output; result.timedOut / result.truncated say when it stopped early.
  // `cat` is capped at 1 MiB. Token shapes, secret-looking config lines and URL passwords are masked in all output.
  run(...args: string[]): Promise<RcloneResult>;
  // As run, with a timeout, an output cap or text for stdin: go({timeoutMs: 60000, maxBytes: 1e6}, "lsf", "my-remote:", "-R").
  go(opts: { timeoutMs?: number; maxBytes?: number; stdin?: string }, ...args: string[]): Promise<RcloneResult>;
  // As run, with the output parsed as JSON (lsjson, size --json, about --json, backend drives, rc). Throws rclone's error on failure.
  json(...args: string[]): Promise<any>;
  // The arguments a call would run with, or the refusal, without running rclone.
  plan(args: string[]): { args: string[]; changing: boolean; cmd: string };

  // The configured remotes, never their secrets: access is "read-only" / "read-write" (from a Google Drive scope) / "unknown"; hidden names the fields kept back.
  remotes(): Promise<RcloneRemote[]>;
  // The remote to use: the one named, else RCLONE_REMOTE, else the only one configured; throws when it cannot tell. Returns it with its colon.
  pick(remote?: string): Promise<string>;
  // lsjson rows ({Path, Name, Size, MimeType, ModTime, IsDir}) with the flags you pass; tolerant of output cut off at the cap.
  lsjson(target: string, flags?: string[], o?: { timeoutMs?: number; maxBytes?: number }): Promise<{ items: any[]; truncated?: boolean; timedOut?: boolean; note?: string }>;
  // `rclone size --json`: {count, bytes}.
  size(target: string, flags?: string[], o?: { timeoutMs?: number }): Promise<{ count?: number; bytes?: number; sizeless?: number; timedOut?: boolean; note?: string }>;
  // A file's text, capped. Google Docs come back as text, Sheets as CSV, Drawings as SVG. Binary is reported, not returned.
  read(target: string, o?: { bytes?: number; offset?: number }): Promise<{ text?: string; bytes: number; truncated?: boolean; binary?: boolean; note?: string }>;
  // Copy a file from a remote into stateDir (a read): {path}.
  download(src: string, name?: string): Promise<{ path: string }>;
  // Write text to a file on a remote (rclone rcat). Needs act.
  put(dest: string, text: string): Promise<RcloneResult>;
  // Running rclone processes, and the progress of one, read from its --log-file, the file its output goes to, or its --rc server.
  processes(): Promise<RcloneProcess[]>;
  progress(p: RcloneProcess): Promise<{ source: "log" | "rc" | "none"; found: boolean; bytes?: any; files?: any; checks?: any; elapsed?: string; errors?: number; lastErrors?: string[]; errorLines?: number; note?: string }>;
  // What has landed in a local destination so far (null for a remote): files and bytes, the newest file's time, rclone's .partial files apart.
  landed(dest: string, o?: { cwd?: string; maxFiles?: number; timeMs?: number }): { path: string; files: number; bytes: number; newest?: string | null; inFlight?: number; partial?: boolean; note?: string } | null;
};

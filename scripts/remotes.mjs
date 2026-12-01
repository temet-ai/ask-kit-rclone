export const meta = {
  purpose:
    "The remotes rclone has configured and what each points at: backend type, shared drive, bucket, host or wrapped remote, Google Drive scope, whether it is read-only, which one is the default. Never a token or secret (those are named as hidden, not shown). With `drives: true`, also the shared drives a Google Drive login can see.",
  params: {
    remote: "optional: only this remote (with or without the colon)",
    drives: "optional: true lists the shared drives each Google Drive remote's login can see (one API call per remote)",
  },
  returns: "{config, default, remotes:[{name, type, access:'read-only'|'read-write'|'unknown ...', target, scope?, fields, hidden:[names kept back]}], drives?:{<remote>:[{id, name, kind}]}}",
  example: 'await scripts.run("remotes", { drives: true })',
};

export default async function ({ rclone }, { remote, drives = false } = {}) {
  const only = remote ? String(remote).replace(/:.*$/, "") : null;
  const all = await rclone.remotes();
  const list = all.filter((r) => !only || r.name === only);
  const cfg = await rclone.run("config", "file");
  const config = cfg.out.split("\n").find((l) => /rclone\.conf|\.conf$|\.ini$/.test(l))?.trim() ?? cfg.out.trim().split("\n").pop();
  let def = null;
  try {
    def = await rclone.pick();
  } catch {}
  const out = { config, default: def, remotes: list };
  if (drives) {
    out.drives = {};
    for (const r of list.filter((x) => x.type === "drive")) {
      try {
        const rows = await rclone.json("backend", "drives", `${r.name}:`);
        out.drives[r.name] = (rows ?? []).map((d) => ({ id: d.id, name: d.name, kind: d.kind }));
      } catch (e) {
        out.drives[r.name] = { error: String(e.message).slice(0, 300) };
      }
    }
  }
  return out;
}

import test from "node:test";
import assert from "node:assert/strict";
import { mask, maskArgs, safeFields, isSecretKey } from "../rclone.mjs";

test("config lines and JSON members with secret names are masked", () => {
  const cfg = [
    "[my-remote]", "type = drive", "scope = drive", "team_drive = 0ACMEdrive123",
    "client_secret = GOCSPX-abcdefghijklmnop", 'token = {"access_token":"ya29.abcdefghijklmnop","refresh_token":"1//0gabcdefghijklmnopqrstu"}',
    "access_key_id = AKIAABCDEFGHIJKLMNOP", "secret_access_key = wJalrXUtnFEMI/K7MDENG", "pass = obscuredvalue", "key_file = /home/me/id_rsa",
  ].join("\n");
  const out = mask(cfg);
  for (const leak of ["GOCSPX-abcdefghijklmnop", "ya29.abcdefghijklmnop", "1//0gabcdefghijklmnopqrstu", "AKIAABCDEFGHIJKLMNOP", "wJalrXUtnFEMI", "obscuredvalue"]) assert.ok(!out.includes(leak), `leaked ${leak}`);
  assert.match(out, /type = drive/);
  assert.match(out, /team_drive = 0ACMEdrive123/);
  assert.match(out, /key_file = \/home\/me\/id_rsa/);
  const j = mask(JSON.stringify({ type: "drive", token: '{"access_token":"ya29.abcdefghijklmnop"}', client_secret: "x1234567", name: "ok" }));
  assert.ok(!j.includes("ya29.") && !j.includes("x1234567"));
  assert.match(j, /"name":"ok"/);
});

test("token shapes anywhere in output are masked", () => {
  for (const [s, leak] of [
    ["ya29.A0ARrdaMabcdefghijkl", "A0ARrdaM"],
    ["refresh 1//0gAbCdEfGhIjKlMnOpQrStUv", "AbCdEfGhIj"],
    ["key AKIAABCDEFGHIJKLMNOP end", "ABCDEFGHIJKLMNOP"],
    ["Authorization: Bearer abcdef123456", "abcdef123456"],
    ["GET https://user:hunter2@host/path", "hunter2"],
    ["https://x.blob.core.windows.net/c?sv=1&sig=abc%2Fdef123&se=2", "abc%2Fdef123"],
    ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk", "eyJzdWIiOiIx"],
    ["-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----", "MIIEabc"],
    ["token=abc12345 and DB_PASSWORD: hunter22", "hunter22"],
  ]) assert.ok(!mask(s).includes(leak), `leaked ${leak} in ${s}`);
});

test("plain listings are left alone", () => {
  const s = '{"Path":"docs/Report Final.txt","Name":"Report Final.txt","Size":6,"MimeType":"text/plain","ModTime":"2026-12-01T15:56:28Z","IsDir":false}';
  assert.equal(mask(s), s);
});

test("the environment's secrets are masked wherever they appear", () => {
  process.env.RCLONE_CONFIG_PASS = "correct-horse-battery";
  try {
    assert.equal(mask("config password is correct-horse-battery!"), "config password is ***!");
  } finally {
    delete process.env.RCLONE_CONFIG_PASS;
  }
});

test("secret key names", () => {
  for (const k of ["token", "client_secret", "pass", "pass2", "password", "secret_access_key", "access_key_id", "service_account_credentials", "sas_url", "key", "key_pem", "api_key", "session_token", "salt", "account", "key_file_pass"]) assert.equal(isSecretKey(k), true, k);
  for (const k of ["type", "scope", "team_drive", "root_folder_id", "region", "provider", "host", "user", "port", "url", "service_account_file", "key_file", "endpoint", "remote", "client_id"]) assert.equal(isSecretKey(k), false, k);
});

test("safeFields keeps safe values and names what it hid", () => {
  const { fields, hidden } = safeFields({ type: "drive", scope: "drive.readonly", team_drive: "0ACME", client_secret: "s", token: "{}", note: "x".repeat(300), blob: "A".repeat(80), nested: '{"a":1}' });
  assert.deepEqual(fields, { scope: "drive.readonly", team_drive: "0ACME" });
  assert.deepEqual(hidden.sort(), ["blob", "client_secret", "nested", "note", "token"].sort());
});

test("argument lists hide secret values", () => {
  assert.deepEqual(maskArgs(["config", "create", "x", "drive", "token=ya29.abcdefghijkl", "client_secret=abc", "scope=drive"]), ["config", "create", "x", "drive", "token=***", "client_secret=***", "scope=drive"]);
  assert.deepEqual(maskArgs(["rc", "core/stats", "--user", "me", "--pass", "hunter2"]), ["rc", "core/stats", "--user", "me", "--pass", "***"]);
  assert.deepEqual(maskArgs(["lsf", "--s3-secret-access-key=abc", "r:"]), ["lsf", "--s3-secret-access-key=***", "r:"]);
});

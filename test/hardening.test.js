// perhr 0.11.0: where the key goes, keeping the first backup, the update's provenance check, and
// confirmation emails only from a keyboard.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "perhr-home-"));
const claude = mkdtempSync(join(tmpdir(), "claude-"));
process.env.PERHR_HOME = home;
process.env.CLAUDE_CONFIG_DIR = claude;
delete process.env.PERHR_DEV;
const { safeBase, backupOnce, writeTextAtomic } = await import("../lib/config.js");
const { applyCompute, removeOurs } = await import("../lib/claude-settings.js");
const { fromOurRelease } = await import("../lib/update.js");

test("the key goes only to per.hr", () => {
  assert.equal(safeBase(undefined), "https://per.hr");
  assert.equal(safeBase("https://per.hr/"), "https://per.hr");
  assert.equal(safeBase("https://www.per.hr"), "https://www.per.hr");
  assert.equal(safeBase("https://per.hr.example.com"), "https://per.hr");
  assert.equal(safeBase("https://evilper.hr"), "https://per.hr");
  assert.equal(safeBase("http://per.hr"), "https://per.hr");
  assert.equal(safeBase("https://user:pw@per.hr"), "https://per.hr");
  assert.equal(safeBase("http://localhost:3000"), "https://per.hr", "your own computer only with PERHR_DEV=1");
  process.env.PERHR_DEV = "1";
  assert.equal(safeBase("http://localhost:3000"), "http://localhost:3000");
  assert.equal(safeBase("http://127.0.0.1:9"), "http://127.0.0.1:9");
  assert.equal(safeBase("https://attacker.example"), "https://per.hr", "PERHR_DEV allows only your own computer");
  delete process.env.PERHR_DEV;
});

test("the backup keeps the file as it was before per.hr", () => {
  const f = join(home, "hooks.json");
  writeFileSync(f, "first");
  backupOnce(f);
  writeTextAtomic(f, "second");
  backupOnce(f);
  assert.equal(readFileSync(`${f}.perhr-backup`, "utf8"), "first");
  assert.equal(readFileSync(f, "utf8"), "second");
  assert.deepEqual(readdirSync(home).filter((n) => n.endsWith(".tmp")), [], "no temporary file left behind");
});

test("uninstall takes the key out of an older backup too", () => {
  const s = join(claude, "settings.json");
  // An older perhr saved the backup after compute was added, so it holds the key
  writeFileSync(`${s}.perhr-backup`, JSON.stringify({ model: "opus", env: { OTEL_EXPORTER_OTLP_ENDPOINT: "https://per.hr/api/agent/otel", OTEL_EXPORTER_OTLP_HEADERS: "Authorization=Bearer perhr_sk_test", KEEP: "1" } }));
  writeFileSync(s, JSON.stringify({ model: "opus" }));
  applyCompute("https://per.hr", "perhr_sk_test");
  assert.ok(readFileSync(s, "utf8").includes("perhr_sk_test"));
  removeOurs("https://per.hr");
  assert.ok(!readFileSync(s, "utf8").includes("perhr_sk_test"));
  const b = readFileSync(`${s}.perhr-backup`, "utf8");
  assert.ok(!b.includes("perhr_sk_test"), "the key is gone from the backup");
  assert.ok(b.includes("KEEP") && b.includes("opus"), "everything else in the backup stays");
});

// The statement npm keeps for perhr 0.10.1 (fields as npm serves them)
const integrity = "sha512-40etrPgjRkIZdcm6++N4K1WVmdPF/BnPGKgRsvEvQxC6rba9oR6MprEAFpSFdcbiMcZYec1I7PtN3IL9KuRJiQ==";
const statement = (over = {}) => ({
  subject: [{ name: "pkg:npm/perhr@0.10.1", digest: { sha512: "e347adacf82346421975c9bafbe3782b559599d3c5fc19cf18a811b2f12f4310baadb6bda11e8ca6b10016948575c6e231c65879cd48ecfb4ddc82fd2ae44989" } }],
  predicate: { buildDefinition: { externalParameters: { workflow: { ref: "refs/tags/v0.10.1", repository: "https://github.com/per-hr/cli", path: ".github/workflows/publish.yml", ...over } } } },
});

test("an update installs only per.hr's own release", () => {
  assert.ok(fromOurRelease(statement(), "0.10.1", integrity));
  assert.ok(!fromOurRelease(statement({ repository: "https://github.com/someone/cli" }), "0.10.1", integrity), "another repo");
  assert.ok(!fromOurRelease(statement({ path: ".github/workflows/other.yml" }), "0.10.1", integrity), "another workflow");
  assert.ok(!fromOurRelease(statement({ ref: "refs/heads/main" }), "0.10.1", integrity), "not the version's tag");
  assert.ok(!fromOurRelease(statement(), "0.10.2", integrity), "another version");
  assert.ok(!fromOurRelease(statement(), "0.10.1", "sha512-AAAA"), "other contents");
  assert.ok(!fromOurRelease(null, "0.10.1", integrity));
});

test("a confirmation email needs a keyboard", () => {
  const bin = fileURLToPath(new URL("../bin/perhr.js", import.meta.url));
  writeFileSync(join(home, "credentials.json"), JSON.stringify({ key: "perhr_sk_test" }));
  // No terminal here (stdin is a pipe), and per.hr is a closed port: the refusal comes before any call
  const r = spawnSync(process.execPath, [bin, "client", "emails", "Northline Outfitters", "--send"], {
    env: { ...process.env, PERHR_HOME: home, PERHR_API: "http://127.0.0.1:9", PERHR_DEV: "1", PERHR_NO_UPDATE: "1" },
    encoding: "utf8",
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /only when you run this yourself in a terminal/);
});

test("the Codex hook's version is perhr's own (A290-095)", async () => {
  const { HOOK_VERSION } = await import("../lib/codex-hook.js");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(HOOK_VERSION, pkg.version);
});

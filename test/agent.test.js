// AUD-422: perhr agent start, note, end and status, with a temporary ~/.perhr, made-up keys and a stand-in
// server on this computer (PERHR_DEV=1). Never per.hr, never the real ~/.perhr.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "perhr-agent-"));
writeFileSync(join(home, "credentials.json"), JSON.stringify({ key: "perhr_sk_test_agentagentagentagent" }));
writeFileSync(join(home, "config.json"), JSON.stringify({ workspace: "ws_marigold" }));
const bin = fileURLToPath(new URL("../bin/perhr.js", import.meta.url));
// Outside any git repo, so nothing routes by repo
const away = mkdtempSync(join(tmpdir(), "agent-away-"));

let n = 0;
const ended = new Set();
const got = [];
const srv = http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    const body = JSON.parse(b || "{}");
    got.push({ path: req.url, body, auth: req.headers.authorization, ws: req.headers["x-perhr-workspace"] });
    res.setHeader("Content-Type", "application/json");
    const reply = (status, v) => {
      res.statusCode = status;
      res.end(JSON.stringify(v));
    };
    if (req.url !== "/api/agent/report") return reply(404, { ok: false, text: "Not here" });
    if (body.action === "start") return reply(200, { ok: true, id: `agent-task${++n}`, text: `Recording ${body.title} on Marigold Studio in per.hr.` });
    if (body.action === "note" || body.action === "end") {
      if (ended.has(body.id)) return reply(409, { ok: false, text: "This task already ended and is waiting in Work → Review in per.hr." });
      if (body.action === "end") ended.add(body.id);
      return reply(200, { ok: true, id: body.id, text: body.action === "note" ? "Noted in per.hr." : "Sent to per.hr for your review (Work → Review)." });
    }
    if (body.action === "status") return reply(200, { ok: true, tasks: [{ id: "agent-task2", title: "Sort the inbox", agent: "Chief of Staff", project: "Marigold Studio", ref: null, status: "recording", startedAt: new Date().toISOString(), lastEventAt: new Date().toISOString(), note: null }], text: "1 open task." });
    reply(400, { ok: false, text: "Unknown command" });
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const env = { ...process.env, PERHR_HOME: home, PERHR_KEY: "", PERHR_API: `http://127.0.0.1:${srv.address().port}`, PERHR_DEV: "1", PERHR_NO_UPDATE: "1" };
const perhr = (args, extra = {}) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [bin, ...args], { cwd: away, env: { ...env, ...extra }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("exit", (code) => resolve({ code, out, err }));
  });
const last = () => got[got.length - 1];

test.after(() => srv.close());

test("start, note and end one task, with --json", async () => {
  const s = await perhr(["agent", "start", "--title", "Draft the Q3 board memo", "--project", "Marigold Studio", "--agent", "Chief of Staff (Grok Bot)", "--ref", "MAR-12", "--json"]);
  assert.equal(s.code, 0, s.err);
  const started = JSON.parse(s.out);
  assert.equal(started.id, "agent-task1");
  assert.deepEqual(
    { action: last().body.action, title: last().body.title, project: last().body.project, agent: last().body.agent, ref: last().body.ref },
    { action: "start", title: "Draft the Q3 board memo", project: "Marigold Studio", agent: "Chief of Staff (Grok Bot)", ref: "MAR-12" },
  );
  assert.equal(last().auth, "Bearer perhr_sk_test_agentagentagentagent");
  // perhr workspace use's choice goes along
  assert.equal(last().ws, "ws_marigold");
  const kept = JSON.parse(readFileSync(join(home, "agent-tasks.json"), "utf8"));
  assert.equal(kept.tasks[0].id, "agent-task1");
  assert.ok(!JSON.stringify(kept).includes("perhr_sk_"), "the key itself is never kept with the tasks");

  const note = await perhr(["agent", "note", "Outline done, numbers next"]);
  assert.equal(note.code, 0, note.err);
  assert.match(note.out, /Noted in per\.hr/);
  assert.deepEqual({ action: last().body.action, id: last().body.id, text: last().body.text }, { action: "note", id: "agent-task1", text: "Outline done, numbers next" });

  const end = await perhr(["agent", "end", "--summary", "Drafted the Q3 board memo with the revenue table.", "--json"]);
  assert.equal(end.code, 0, end.err);
  assert.deepEqual({ action: last().body.action, id: last().body.id, summary: last().body.summary }, { action: "end", id: "agent-task1", summary: "Drafted the Q3 board memo with the revenue table." });
  // Nothing open from this computer now: note without --id says so, and sends nothing
  const before = got.length;
  const none = await perhr(["agent", "note", "more"]);
  assert.equal(none.code, 2);
  assert.match(none.err, /No open task started on this computer/);
  assert.equal(got.length, before);
});

test("two tasks at once: the newest by default, the other by --id", async () => {
  await perhr(["agent", "start", "--title", "Reconcile March receipts", "--project", "Marigold Studio"]);
  await perhr(["agent", "start", "--title", "Sort the inbox", "--project", "Marigold Studio"]);
  await perhr(["agent", "note", "Half the inbox sorted"]);
  assert.equal(last().body.id, "agent-task3");
  await perhr(["agent", "note", "Receipts matched to February too", "--id", "agent-task2"]);
  assert.equal(last().body.id, "agent-task2");
  await perhr(["agent", "end", "--summary", "Inbox sorted."]);
  assert.equal(last().body.id, "agent-task3");
  // The other is now the newest open one
  await perhr(["agent", "note", "Receipts done"]);
  assert.equal(last().body.id, "agent-task2");
});

test("a task per.hr already ended: the reply says so, and it's no longer open here", async () => {
  ended.add("agent-task2");
  const r = await perhr(["agent", "end", "--summary", "Receipts reconciled."]);
  assert.notEqual(r.code, 0);
  assert.match(r.err, /already ended/);
  const kept = JSON.parse(readFileSync(join(home, "agent-tasks.json"), "utf8"));
  assert.ok(kept.tasks.find((t) => t.id === "agent-task2").endedAt);
});

test("status lists the open tasks; a key from another computer doesn't pick up this one's", async () => {
  const s = await perhr(["agent", "status", "--json"]);
  assert.equal(s.code, 0, s.err);
  assert.equal(JSON.parse(s.out).tasks[0].title, "Sort the inbox");
  await perhr(["agent", "start", "--title", "Plan the offsite", "--project", "Marigold Studio"]);
  const other = await perhr(["agent", "note", "Venue shortlist"], { PERHR_KEY: "perhr_sk_test_otherotherotherother" });
  assert.equal(other.code, 2);
  assert.match(other.err, /No open task/);
});

test("start needs a title; an unknown subcommand is a usage error", async () => {
  const a = await perhr(["agent", "start"]);
  assert.equal(a.code, 2);
  assert.match(a.err, /--title/);
  const b = await perhr(["agent", "launch"]);
  assert.equal(b.code, 2);
});

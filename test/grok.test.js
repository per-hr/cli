// AUD-421: Grok Build's hook and setup, with fixture payloads shaped as Grok Build sends them (xai-org/grok-build
// 2bdd1d6: camelCase fields with snake_case copies, hookEventName "session_start"), a temporary ~/.perhr and
// ~/.grok, a made-up key and a stand-in server on this computer (PERHR_DEV=1). Never per.hr, never the real
// ~/.grok, ~/.perhr, ~/.claude or ~/.codex.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "perhr-grok-"));
const grokHome = mkdtempSync(join(tmpdir(), "grok-home-"));
process.env.PERHR_HOME = home;
process.env.GROK_HOME = grokHome;
process.env.PERHR_NO_UPDATE = "1";
writeFileSync(join(home, "credentials.json"), JSON.stringify({ key: "perhr_sk_test_grokgrokgrokgrokgrok" }));
const bin = fileURLToPath(new URL("../bin/perhr.js", import.meta.url));
const SECRET = "secret stand-in prompt about the Halvorsen account";

// The stand-in server: records every body; replies to a session start the way per.hr does when recording
let up = true;
const got = [];
const srv = http.createServer((req, res) => {
  let b = "";
  req.on("data", (c) => (b += c));
  req.on("end", () => {
    if (!up) {
      res.statusCode = 503;
      return res.end("");
    }
    const body = JSON.parse(b || "{}");
    got.push({ path: req.url, body });
    if (body.event?.hook_event_name === "SessionStart") return res.end('per.hr is recording this session for Harbor Lights.\nrun {{PERHR}} note "<summary>"');
    if (body.event?.hook_event_name === "UserPromptSubmit" && body.loop) return res.end("per.hr: loop noted");
    res.end("");
  });
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const api = `http://127.0.0.1:${srv.address().port}`;
const env = { ...process.env, PERHR_HOME: home, GROK_HOME: grokHome, PERHR_API: api, PERHR_DEV: "1", PERHR_NO_UPDATE: "1" };

const repo = mkdtempSync(join(tmpdir(), "grok-repo-"));
const fire = (payload, extraEnv = {}) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [bin, "hook", "grok"], { env: { ...env, GROK_SESSION_ID: payload.sessionId, GROK_HOOK_EVENT: payload.hookEventName, ...extraEnv }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    p.stdin.end(JSON.stringify(payload));
    p.on("exit", () => resolve(out));
  });
const env0 = (event, pascal, sid, extra = {}) => ({ hookEventName: event, hook_event_name: pascal, sessionId: sid, session_id: sid, cwd: repo, workspaceRoot: repo, timestamp: new Date().toISOString(), ...extra });
const waitFor = async (pred, ms = 8000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
};
const of = (sid, name) => got.filter((g) => g.body.event?.session_id === sid && g.body.event?.hook_event_name === name);

test("event names: Grok Build's snake_case and Claude Code's PascalCase", async () => {
  const { eventOf } = await import("../lib/grok-hook.js");
  assert.equal(eventOf({ hookEventName: "session_start" }), "SessionStart");
  assert.equal(eventOf({ hookEventName: "post_tool_use_failure" }), "PostToolUseFailure");
  assert.equal(eventOf({ hookEventName: "user_prompt_submit", hook_event_name: "UserPromptSubmit" }), "UserPromptSubmit");
});

test("a loop's own prompts are told apart; typed ones aren't", async () => {
  const { loopSent } = await import("../lib/grok-hook.js");
  assert.equal(loopSent({ promptId: "scheduler-fired-abc" }), true);
  assert.equal(loopSent({ prompt: "<system-reminder>\nScheduled task 3 (every 10m)." }), true);
  assert.equal(loopSent({ prompt: "/loop 10m run the checks" }), false);
  assert.equal(loopSent({ prompt: "fix the header" }), false);
});

test("a Grok Build session: prompts, tools, a subagent, a loop and tokens, recorded once as Grok Build", async () => {
  const sid = "0193f1a2-grok-4000-8000-000000000001";
  const startOut = await fire(env0("session_start", "SessionStart", sid, { source: "new" }));
  assert.equal(startOut.trim(), "", "a recording session start says nothing to the person");
  assert.equal(of(sid, "SessionStart").length, 1);

  // The first prompt (a /loop): per.hr's note for the agent comes with it, with the perhr command filled in
  const promptOut = await fire(env0("user_prompt_submit", "UserPromptSubmit", sid, { prompt: `/loop 10m ${SECRET}`, promptId: "p-1" }));
  const ctx = JSON.parse(promptOut).hookSpecificOutput;
  assert.equal(ctx.hookEventName, "UserPromptSubmit");
  assert.match(ctx.additionalContext, /recording this session for Harbor Lights/);
  assert.match(ctx.additionalContext, /run perhr note/);
  assert.match(ctx.additionalContext, /loop noted/);
  const prompt = of(sid, "UserPromptSubmit")[0].body;
  assert.equal(prompt.loop, true);
  assert.equal(prompt.tool, "grok");

  // The second prompt: no note again
  assert.equal((await fire(env0("user_prompt_submit", "UserPromptSubmit", sid, { prompt: "and the footer" }))).trim(), "");

  // Tools: the /loop prompt started a pass, so the heartbeat's clock started again: counted, sent with the turn's end
  await fire(env0("post_tool_use", "PostToolUse", sid, { toolName: "run_terminal_command", toolInput: { command: "cat secret.env" }, toolResult: "SECRET-OUTPUT" }));
  await fire(env0("post_tool_use", "PostToolUse", sid, { toolName: "read_file", toolInput: { path: "a.ts" } }));

  // A subagent (a run of /loop is one): its own session's tool calls count on the parent, as a subagent's
  await fire(env0("subagent_start", "SubagentStart", sid, { subagentId: "sub-7", subagentType: "general-purpose", description: "loop: run the checks (every 10m)" }));
  await fire(env0("post_tool_use", "PostToolUse", "sub-7", { subagentType: "general-purpose", toolName: "read_file", toolInput: { path: "b.ts" } }));
  await fire(env0("user_prompt_submit", "UserPromptSubmit", "sub-7", { subagentType: "general-purpose", prompt: "<system-reminder>\nScheduled task 1 (every 10m)." }));
  await fire(env0("stop", "Stop", "sub-7", { subagentType: "general-purpose", reason: "end_turn" }));
  await fire(env0("subagent_stop", "SubagentStop", sid, { subagentId: "sub-7", subagentType: "general-purpose", phase: "completed" }));
  assert.ok(await waitFor(() => of(sid, "SubagentStart").length === 1 && of(sid, "SubagentStop").length === 1));
  assert.equal(of(sid, "SubagentStart")[0].body.event.agent_id, "sub-7");
  assert.equal(got.filter((g) => g.body.event?.session_id === "sub-7").length, 0, "nothing goes out under the subagent's own session id");

  // Grok Build's usage file: running totals per model (input includes cached; output includes reasoning)
  const sdir = join(grokHome, "sessions", encodeURIComponent(repo), sid);
  mkdirSync(sdir, { recursive: true });
  const usage = (input, cached, output) => writeFileSync(join(sdir, "usage.json"), JSON.stringify({ sessionId: sid, session: { inputTokens: input, outputTokens: output, modelUsage: { "grok-4.6": { inputTokens: input, cachedReadTokens: cached, outputTokens: output, reasoningTokens: 10 } } } }));
  usage(12000, 8000, 900);
  await fire(env0("stop", "Stop", sid, { reason: "end_turn", backgroundTasks: [{ id: "t1", type: "subagent", status: "running" }, { id: "t2", type: "shell", status: "completed" }] }));
  assert.ok(await waitFor(() => of(sid, "Stop").length === 1));
  const stop = of(sid, "Stop")[0].body;
  assert.equal(stop.event.background, 1);
  assert.deepEqual(stop.usage, { "grok-4.6": { input: 4000, cached: 8000, output: 900 } });
  assert.equal(of(sid, "PostToolUse").length, 0, "no heartbeat within the pass's first minute");
  assert.equal(stop.activity.reduce((n, [, c]) => n + c, 0), 3, "the turn's end carries the calls: two of the parent's and the subagent's");
  assert.equal(stop.activity.reduce((n, [, , s = 0]) => n + s, 0), 1);

  // Only what was added since: the next turn's end carries the difference
  usage(15000, 9000, 1000);
  await fire(env0("stop_failure", "StopFailure", sid, { error: "rate limited" }));
  assert.ok(await waitFor(() => of(sid, "Stop").length === 2));
  assert.deepEqual(of(sid, "Stop")[1].body.usage, { "grok-4.6": { input: 2000, cached: 1000, output: 100 } });

  // The session's end: saved first, then sent in the background
  await fire(env0("session_end", "SessionEnd", sid, { reason: "shutdown" }));
  assert.ok(await waitFor(() => of(sid, "SessionEnd").length === 1));

  const all = JSON.stringify(got);
  for (const s of [SECRET, "cat secret.env", "SECRET-OUTPUT", "a.ts", "b.ts", "Scheduled task", "rate limited"]) assert.ok(!all.includes(s), `never sent: ${s}`);
  assert.ok(got.every((g) => g.path === "/api/agent/hooks" && g.body.tool === "grok"));
  assert.ok(existsSync(join(home, "grok", "heard.json")));
});

test("a resumed session (grok --resume) keeps its id; perhr's state names Grok Build", async () => {
  const sid = "0193f1a2-grok-4000-8000-000000000002";
  await fire(env0("session_start", "SessionStart", sid, { source: "new" }));
  await fire(env0("session_start", "SessionStart", sid, { source: "load" }));
  assert.equal(of(sid, "SessionStart").length, 2);
  const { repoState } = await import("../lib/config.js");
  const { gitRemote } = await import("../lib/git.js");
  const st = repoState(gitRemote(repo)?.root ?? repo);
  assert.equal(st.session, sid);
  assert.equal(st.tool, "grok");
});

test("offline: events wait in the queue and go out in order when per.hr is back", async () => {
  const sid = "0193f1a2-grok-4000-8000-000000000003";
  up = false;
  const out = await fire(env0("session_start", "SessionStart", sid, { source: "new" }));
  assert.match(JSON.parse(out).systemMessage, /can't be reached/);
  await fire(env0("user_prompt_submit", "UserPromptSubmit", sid, { prompt: "hello" }));
  const waiting = readdirSync(home).filter((f) => /^queue.*\.jsonl$/.test(f)).map((f) => readFileSync(join(home, f), "utf8")).join("");
  assert.equal(waiting.split("\n").filter((l) => l.includes(sid)).length, 2);
  assert.ok(!waiting.includes("perhr_sk_"), "the queue never holds the key");
  up = true;
  await fire(env0("user_prompt_submit", "UserPromptSubmit", sid, { prompt: "again" }));
  const names = got.filter((g) => g.body.event?.session_id === sid).map((g) => g.body.event.hook_event_name);
  assert.deepEqual(names, ["SessionStart", "UserPromptSubmit", "UserPromptSubmit"]);
});

test("setup writes per.hr's own hooks file, commands and skill; remove takes only per.hr's", async () => {
  const g = await import("../lib/grok.js");
  // Someone else's /perhr-status is left alone
  mkdirSync(join(grokHome, "commands"), { recursive: true });
  writeFileSync(join(grokHome, "commands", "perhr-status.md"), "mine");
  g.installHook();
  const skipped = g.addHooks();
  assert.deepEqual(skipped, ["/perhr-status"]);
  const file = JSON.parse(readFileSync(g.HOOKS, "utf8"));
  assert.deepEqual(Object.keys(file.hooks).sort(), [...g.EVENTS].sort());
  assert.equal(file.hooks.SessionStart[0].hooks[0].timeout, 10);
  assert.equal(file.hooks.Stop[0].hooks[0].command, g.COMMAND);
  assert.match(readFileSync(join(grokHome, "commands", "perhr-start.md"), "utf8"), /\$ARGUMENTS/);
  assert.ok(existsSync(join(grokHome, "skills", "perhr", "SKILL.md")));
  assert.ok(existsSync(g.ENTRY));
  const here = g.grokHere();
  assert.equal(here.installed, true);
  assert.equal(g.removeHooks(), g.EVENTS.length);
  assert.ok(!existsSync(g.HOOKS));
  assert.ok(!existsSync(join(grokHome, "commands", "perhr-start.md")));
  assert.equal(readFileSync(join(grokHome, "commands", "perhr-status.md"), "utf8"), "mine");
  assert.ok(!existsSync(join(grokHome, "skills", "perhr")));
});

test("the Grok Build hook's version is perhr's own", async () => {
  const { HOOK_VERSION } = await import("../lib/grok-hook.js");
  const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(HOOK_VERSION, pkg.version);
});

test.after(() => srv.close());

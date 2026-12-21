// perhr invoice list: the Balance column (what's still owed, once invoices can be partly paid), with a
// temporary ~/.perhr, a made-up key and a stand-in server on this computer. Never per.hr.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const home = mkdtempSync(join(tmpdir(), "perhr-invoices-"));
writeFileSync(join(home, "credentials.json"), JSON.stringify({ key: "perhr_sk_test_invoicesinvoicesinvoices" }));
const bin = fileURLToPath(new URL("../bin/perhr.js", import.meta.url));
const away = mkdtempSync(join(tmpdir(), "invoices-away-"));

const client = { id: "c1", name: "Harbor Lane Studio" };
const invoices = [
  { id: "i1", invoiceNumber: "INV-0101", status: "partial", issueDate: "2026-09-01T12:00:00Z", total: 2500, amountPaid: 1000, balanceDue: 1500, customer: client },
  { id: "i2", invoiceNumber: "INV-0102", status: "sent", issueDate: "2026-10-01T12:00:00Z", total: 1800, amountPaid: 0, balanceDue: 1800, customer: client },
  { id: "i3", invoiceNumber: "INV-0100", status: "paid", issueDate: "2026-08-01T12:00:00Z", total: 725, amountPaid: 725, balanceDue: 0, customer: client },
  { id: "i4", invoiceNumber: "INV-0103", status: "draft", issueDate: "2026-11-01T12:00:00Z", total: 900, amountPaid: 0, balanceDue: 0, customer: client },
  // An older per.hr that sends no balance: the total is what's owed
  { id: "i5", invoiceNumber: "INV-0099", status: "viewed", issueDate: "2026-07-01T12:00:00Z", total: 410.5, customer: client },
];
const srv = http.createServer((req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.method === "GET" && /\/invoices(\?|$)/.test(req.url)) return res.end(JSON.stringify(invoices));
  res.statusCode = 404;
  res.end(JSON.stringify({ error: { code: "not_found", message: "Not here" } }));
});
await new Promise((r) => srv.listen(0, "127.0.0.1", r));
const env = { ...process.env, PERHR_HOME: home, PERHR_KEY: "", PERHR_API: `http://127.0.0.1:${srv.address().port}`, PERHR_DEV: "1", PERHR_NO_UPDATE: "1", NO_COLOR: "1" };
const perhr = (args) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, [bin, ...args], { cwd: away, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    p.stdout.on("data", (c) => (out += c));
    p.stderr.on("data", (c) => (err += c));
    p.on("exit", (code) => resolve({ code, out, err }));
  });
const row = (out, number) => out.split("\n").find((l) => l.includes(number)) ?? "";

test.after(() => srv.close());

test("invoice list shows what's still owed", async () => {
  const r = await perhr(["invoice", "list"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /Balance/);
  assert.match(row(r.out, "INV-0101"), /partially paid.*2,500\.00.*1,500\.00/);
  assert.match(row(r.out, "INV-0102"), /sent.*1,800\.00.*1,800\.00/);
  assert.match(row(r.out, "INV-0099"), /410\.50.*410\.50/);
  // Paid and draft invoices owe nothing: the Balance cell is empty, not $0.00
  assert.doesNotMatch(row(r.out, "INV-0100"), /0\.00\s*$/);
  assert.doesNotMatch(row(r.out, "INV-0103"), /900\.00.*900\.00/);
});

test("--status partial and --json keep per.hr's fields", async () => {
  const r = await perhr(["invoice", "list", "--status", "partial", "--json"]);
  assert.equal(r.code, 0, r.err);
  const list = JSON.parse(r.out);
  assert.deepEqual(list.map((i) => [i.invoiceNumber, i.balanceDue]), [["INV-0101", 1500]]);
});

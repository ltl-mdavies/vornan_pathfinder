import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntakeDiagnosticDetails, IntakeDiagnostics, readIntakeDiagnosticsPage, readIntakeWindow, type IntakeDiagnosticRow } from "../src/IntakeDiagnostics";
import { configurePathfinderApiAuth } from "../src/api-client";
const row: IntakeDiagnosticRow = { customer_id: "284619", diagnostic_id: "id", import_method_id: "method", task_id: "task", contract_number: "C317112", task_url: "https://www.wrike.com/open.htm?id=4585490590", state: "open", stage: "preparation", reason_code: "file_too_large", message: "Reference PDF exceeds the file-size limit.", first_seen_at: "2026-10-28T20:00:00Z", last_seen_at: "2026-10-28T20:01:00Z", resolved_at: null, occurrences: 2, attachment: { kind: "reference_pdf", file_name: "Reference.pdf", observed_bytes: 27673344, size_source: "content_length", limit_bytes: 25 * 1024 * 1024 } };
test("pre-job issue exposes reason, declared size, bounded limit and task link without requiring a job", () => {
  const html = renderToStaticMarkup(<IntakeDiagnosticDetails row={row} customerName="Momentara"/>);
  for (const text of ["C317112", "Momentara", "Intake blocked", "Reference.pdf", "Declared size", "26.39 MiB", "25.00 MiB", "First seen", "Last failure", "2 observations", "4585490590"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("Review job"));
  const recovered = renderToStaticMarkup(<IntakeDiagnosticDetails row={{ ...row, state: "resolved", resolved_at: "2026-10-28T20:05:00Z" }}/>);
  assert.ok(recovered.includes("Order confirmation and source updates are tracked separately"));
});
test("unloaded diagnostic state is unknown, never zero-success and provides history filter", () => {
  const html = renderToStaticMarkup(<IntakeDiagnostics apiBaseUrl="https://api.example.test"/>);
  assert.ok(html.includes("Loading intake checks")); assert.ok(html.includes("All recorded issues"));
  assert.ok(html.includes("some intake methods and requests excluded before preparation are not captured"));
  assert.ok(html.includes("earlier issues are not included")); assert.ok(!html.includes("0 open"));
  assert.ok(!html.includes("No open intake issues recorded")); assert.ok(!html.includes(">Previous</button>"));
  assert.ok(!html.includes("Wrike"));
});
test("skips filtered pages, preserves scope and stops at the first issue or bounded continuation", async t => {
  const requests: URL[] = [];
  const checked_at = new Date().toISOString();
  const result = { checked_at, coverage: "recorded_preparation_observations" };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(new URL(url));
    return Response.json({ ...result, items: requests.length === 6 ? [row] : [], next_cursor: String(requests.length) });
  });
  const read = (cursor?: string) => readIntakeWindow("https://example.test", "284619", cursor, new AbortController().signal, "all");
  const partial = await read();
  assert.equal(partial.next_cursor, "5");
  const found = await read(partial.next_cursor!);
  assert.deepEqual(found.items, [row]);
  assert.equal(found.next_cursor, "6");
  assert.deepEqual(requests.map(url => url.searchParams.get("cursor")), [null, "1", "2", "3", "4", "5"]);
  assert.ok(requests.every(url => url.searchParams.get("state") === "all" && url.searchParams.get("customer") === "284619"));
});
test("stale, incomplete, failed, cyclic or superseded reads cannot establish an empty dashboard", async t => {
  const controller = new AbortController();
  const read = () => readIntakeWindow("https://example.test", "", undefined, controller.signal, "open");
  const page = { items: [], checked_at: new Date().toISOString(), coverage: "recorded_preparation_observations", next_cursor: null };
  let response = () => Response.json(page);
  t.mock.method(globalThis, "fetch", async () => response());
  assert.equal((await read()).next_cursor, null);
  for (const change of [{ checked_at: "2020-01-01T00:00:00Z" }, { checked_at: "invalid" }, { next_cursor: undefined }, { next_cursor: "loop" }]) {
    response = () => Response.json({ ...page, ...change });
    await assert.rejects(read());
  }
  let calls = 0;
  response = () => ++calls === 1 ? Response.json({ ...page, next_cursor: "more" }) : new Response(null, { status: 503 });
  await assert.rejects(read(), /unknown/);
  response = () => { controller.abort(); return Response.json(page); };
  await assert.rejects(read(), { name: "AbortError" });
});
test("diagnostic fetch is authenticated, no-store, bounded and passes pagination without provider action", async () => {
  const original = globalThis.fetch; const calls: Array<{ url: string; init: RequestInit }> = [];
  configurePathfinderApiAuth({ apiBaseUrl: "https://api.example.test", token: "test-token" });
  globalThis.fetch = async (input, init = {}) => { calls.push({ url: String(input), init }); return new Response(JSON.stringify({ items: [row], next_cursor: "next", checked_at: "2026-10-28T20:00:00Z", coverage: "recorded_preparation_observations" })); };
  try {
    const signal = new AbortController().signal;
    assert.equal((await readIntakeDiagnosticsPage("https://api.example.test", "284619", "prior", signal)).next_cursor, "next");
    assert.equal(calls.length, 1); assert.equal(calls[0].init.cache, "no-store"); assert.equal(calls[0].init.signal, signal);
    assert.match(calls[0].url, /customer=284619&cursor=prior&state=open/);
    assert.equal(new Headers(calls[0].init.headers).get("Authorization"), "Bearer test-token");
    globalThis.fetch = async () => new Response("{}", { status: 503 });
    await assert.rejects(() => readIntakeDiagnosticsPage("https://api.example.test", "", undefined, signal), /unknown/);
  } finally { globalThis.fetch = original; configurePathfinderApiAuth({ apiBaseUrl: "", token: null }); }
});

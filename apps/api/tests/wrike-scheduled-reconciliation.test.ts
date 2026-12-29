import assert from "node:assert/strict";
import test from "node:test";
import { createWrikeTimeoutRecovery } from "../src/wrike-timeout-recovery.js";

import {
  resolveScheduledUncertainProviderOrderNumber,
  ScheduledUncertainReconciliationError,
  selectScheduledUncertainAttempt,
  verifyScheduledUncertainProviderOrder
} from "../src/wrike-scheduled-reconciliation.js";

function job(contract = "C316981", lineCount = 11) {
  return {
    job_id: "job_20260826165801_4e2284",
    customer_id: "284619",
    submit_customer_id: "284619",
    import_method_id: "method-momentara",
    target_order_number: null,
    updated_at: "2026-08-26T16:58:16.000Z",
    scheduled_wrike_intake: {
      source: "scheduled_polling" as const,
      task_id: "MAAAAAEOLm3h",
      import_method_id: "method-momentara"
    },
    source_evidence: { provider: "wrike", task_id: "MAAAAAEOLm3h" },
    lift_payload: {
      order: {
        ext_id: "PFMTAC7UY1272E",
        order_title: `${contract} - Momentara Web Order - 20260826`,
        po_number: contract,
        contract_number: contract,
        order_type: "High End Work"
      },
      lines: Array.from({ length: lineCount }, (_, index) => ({
        line_number: index + 1,
        unit_number: `UNIT-${index + 1}`,
        product_id: `PRODUCT-${index + 1}`,
        product_name: `Placard ${index + 1}`,
        quantity: index + 1,
        dimensions: { final_height: 10 + index, final_width: 20 + index }
      }))
    }
  };
}

function attempt() {
  return {
    attempt_id: "submit_b5d039",
    job_id: "job_20260826165801_4e2284",
    customer_id: "284619",
    state: "Submission Uncertain",
    transport_mode: "live",
    external_submit_enabled: true,
    ext_id: "PFMTAC7UY1272E",
    company_id: "91",
    idempotency_key: "submit-key",
    request_fingerprint: "request-fingerprint",
    response: { lift_order_id: null }
  };
}

function providerOrder(contract = "C316981", lineCount = 11) {
  return {
    rowset: [{
      ORDER_NUMBER: "A0229496",
      EXT_ID: "PFMTAC7UY1272E",
      COMPANY_ID: "91",
      CUSTOMER_ID: "284619",
      CUSTOMER_NAME: "Momentara",
      ORDER_TITLE: contract,
      PO_NUMBER: contract,
      CONTRACT_NUMBER: contract,
      CREATED_BY: "PATHFINDER",
      ORDER_TYPE_NAME: "High End Work",
      ORDER_STATUS: "Pending Art",
      LINES: Array.from({ length: lineCount }, (_, index) => ({
        LINE_NUMBER: index + 1,
        QUANTITY: index + 1,
        UNIT_NUMBER: `UNIT-${index + 1}`,
        PRODUCT_ID: `PRODUCT-${index + 1}`,
        PRODUCT_NAME: `Placard ${index + 1}`,
        PRINT_H_IN: 10 + index,
        PRINT_W_IN: 20 + index
      }))
    }]
  };
}

function cycle() {
  let clock = Date.parse("2026-08-26T16:58:16.000Z");
  let remaining = 275_000;
  const logs: object[] = [];
  const delays: number[] = [];
  const timeout = {
    created_at: new Date(clock - 15_018).toISOString(),
    updated_at: new Date(clock).toISOString(),
    response: {
      status: "error" as const, message: "private provider text", received_at: new Date(clock).toISOString(),
      error_translation: { category: "timeout" as const, operator_message: "", suggested_action: "", retryable: false, source_message: "" }
    }
  };
  const readResult = (payload: unknown) => ({ ok: true, payload, fetched_at: new Date(clock).toISOString() });
  const recover = createWrikeTimeoutRecovery({
    now: () => clock, remainingTimeMs: () => remaining,
    sleep: async ms => { delays.push(ms); clock += ms; remaining -= ms; },
    log: record => logs.push(record)
  });
  return { recover, logs, delays, timeout, readResult, remaining: (ms: number) => { remaining = ms; } };
}

for (const count of [15, 58]) {
  test(`scheduled timeout: delayed ${count}-line read still requires exact Ext_ID and all lines`, async () => {
    const c = cycle();
    const limits: number[] = [];
    const lookup = await c.recover(c.timeout, async limit => {
      limits.push(limit);
      return c.readResult(limits.length < 4 ? { rowset: [] } : providerOrder("C316981", count));
    });
    assert.ok(lookup);
    assert.deepEqual(limits, [15_000, 4000, 4000, 4000]);
    assert.deepEqual(c.delays, [2000, 5000, 10000]);
    assert.deepEqual(c.logs, [{ event: "wrike_lift_timeout_lookup", reads: 4, result: "verify",
      attempt_ms: 15018, lookup_elapsed_ms: 17000 }]);
    const order_number = resolveScheduledUncertainProviderOrderNumber({
      external_id: attempt().ext_id, provider_payload: lookup.payload
    });
    const verify = () => verifyScheduledUncertainProviderOrder({
      job: job("C316981", count), attempt: attempt(), order_number, provider_payload: lookup.payload,
      provider_company_id: "91", expected_order_type: "High End Work", fetched_at: lookup.fetched_at
    });
    assert.equal(verify().line_count, count);
    (lookup.payload as ReturnType<typeof providerOrder>).rowset[0]!.LINES.at(-1)!.QUANTITY++;
    assert.throws(verify, { code: "line_identity_mismatch" });
  });
}

test("no polling through mismatched, ambiguous, malformed or failed reads", async () => {
  const duplicate = providerOrder();
  duplicate.rowset.push(structuredClone(duplicate.rowset[0]!));
  const c = cycle();
  for (const payload of [duplicate, null, {}, [{ EXT_ID: "OTHER" }]]) {
    const found = await c.recover(c.timeout, async () => c.readResult(payload));
    assert.throws(() => resolveScheduledUncertainProviderOrderNumber({
      external_id: attempt().ext_id, provider_payload: found?.payload
    }), ScheduledUncertainReconciliationError);
  }
  await c.recover(c.timeout, async () => ({ ...c.readResult([]), ok: false }));
  await assert.rejects(c.recover(c.timeout, async () => { throw new Error("private"); }));
  assert.deepEqual(c.delays, []);
  assert.doesNotMatch(JSON.stringify(c.logs), /private|OTHER|A0229496|PFMTAC/);
});

test("fresh reservation waits, interrupted or historical transports get one lookup, never a retry loop", async () => {
  const c = cycle();
  let reads = 0;
  const read = async () => { reads++; return c.readResult([]); };
  const reservation = { ...c.timeout, response: { ...c.timeout.response, status: "not_sent" as const, error_translation: null } };
  const old = "2026-08-26T16:43:16.000Z";
  assert.equal(await c.recover(reservation, read), null);
  assert.equal(reads, 0);
  await c.recover({ ...reservation, updated_at: old }, read);
  await c.recover({ ...c.timeout, updated_at: old }, read);
  await c.recover({ ...c.timeout, response: { ...c.timeout.response, error_translation: null } }, read);
  assert.equal(reads, 3);
  assert.deepEqual(c.delays, []);
});

test("cycle shares the extra budget and keeps Lambda headroom even after the first read", async () => {
  const c = cycle();
  const read = async () => c.readResult([]);
  for (let i = 0; i < 3; i++) await c.recover(c.timeout, read);
  assert.deepEqual(c.delays, [2000, 5000, 10000, 2000, 5000, 2000]);
  c.remaining(91_000);
  assert.equal(await c.recover(c.timeout, async () => assert.fail()), null);
  const short = cycle();
  await short.recover(short.timeout, async () => { short.remaining(92_500); return short.readResult([]); });
  assert.deepEqual(short.delays, []);
});

test("selects only the one exact live uncertain attempt and never a second transport", () => {
  assert.equal(
    selectScheduledUncertainAttempt({
      job: job(),
      attempts: [attempt()],
      expected_attempt_id: "submit_b5d039"
    }).attempt_id,
    "submit_b5d039"
  );
  assert.throws(
    () => selectScheduledUncertainAttempt({
      job: job(),
      attempts: [attempt(), { ...attempt(), attempt_id: "submit-second" }]
    }),
    (error) =>
      error instanceof ScheduledUncertainReconciliationError &&
      error.code === "attempt_ambiguous"
  );
});

test("resolves one Lift order number from the exact Ext_ID returned by a p3 lookup", () => {
  assert.equal(
    resolveScheduledUncertainProviderOrderNumber({
      provider_payload: providerOrder(),
      external_id: "pfmtac7uy1272e"
    }),
    "A0229496"
  );
});

test("fails closed when an Ext_ID lookup is missing, ambiguous, or lacks an order number", () => {
  assert.throws(
    () => resolveScheduledUncertainProviderOrderNumber({
      provider_payload: { rowset: [] },
      external_id: "PFMTAC7UY1272E"
    }),
    (error) =>
      error instanceof ScheduledUncertainReconciliationError &&
      error.code === "provider_order_missing"
  );

  const ambiguous = providerOrder();
  ambiguous.rowset.push(structuredClone(ambiguous.rowset[0]!));
  assert.throws(
    () => resolveScheduledUncertainProviderOrderNumber({
      provider_payload: ambiguous,
      external_id: "PFMTAC7UY1272E"
    }),
    (error) =>
      error instanceof ScheduledUncertainReconciliationError &&
      error.code === "provider_order_ambiguous"
  );

  const missingNumber = providerOrder();
  delete (missingNumber.rowset[0] as Record<string, unknown>).ORDER_NUMBER;
  assert.throws(
    () => resolveScheduledUncertainProviderOrderNumber({
      provider_payload: missingNumber,
      external_id: "PFMTAC7UY1272E"
    }),
    (error) =>
      error instanceof ScheduledUncertainReconciliationError &&
      error.code === "provider_order_number_missing"
  );
});

test("strictly verifies the exact C316981 incident order and Lift's contract-title normalization", () => {
  const verified = verifyScheduledUncertainProviderOrder({
    job: job(),
    attempt: attempt(),
    order_number: "A0229496",
    provider_payload: providerOrder(),
    provider_company_id: "91",
    expected_order_type: "High End Work",
    fetched_at: "2026-08-26T17:10:00.000Z"
  });
  assert.equal(verified.order_number, "A0229496");
  assert.equal(verified.external_order_id, "PFMTAC7UY1272E");
  assert.equal(verified.customer_id, "284619");
  assert.equal(verified.line_count, 11);
  assert.equal(verified.submit_attempt_id, "submit_b5d039");
  assert.match(verified.line_fingerprint, /^[a-f0-9]{64}$/);
});

test("requires Lift Ext_ID while retaining company and contract compatibility fallbacks", () => {
  const payload = providerOrder();
  delete (payload.rowset[0] as Record<string, unknown>).COMPANY_ID;
  delete (payload.rowset[0] as Record<string, unknown>).CONTRACT_NUMBER;
  const verified = verifyScheduledUncertainProviderOrder({
    job: job(),
    attempt: attempt(),
    order_number: "A0229496",
    provider_payload: payload,
    provider_company_id: "91",
    expected_order_type: "High End Work",
    fetched_at: "2026-08-26T23:50:00.000Z"
  });
  assert.equal(verified.external_order_id, "PFMTAC7UY1272E");
  assert.equal(verified.company_id, "91");
  assert.equal(verified.contract_number, "C316981");
});

test("reconciles AS360Orders product names with their rendered dimension suffix", () => {
  const payload = providerOrder();
  for (const line of payload.rowset[0]!.LINES) {
    line.PRODUCT_NAME = `${line.PRODUCT_NAME}-${line.PRINT_W_IN}x${line.PRINT_H_IN}`;
  }
  const verified = verifyScheduledUncertainProviderOrder({
    job: job(),
    attempt: attempt(),
    order_number: "A0229496",
    provider_payload: payload,
    provider_company_id: "91",
    expected_order_type: "High End Work",
    fetched_at: "2026-08-28T18:35:00.000Z"
  });
  assert.equal(verified.line_count, 11);
});

test("normalizes only spacing around Lift product-name hyphens", () => {
  const spacedJob = job();
  spacedJob.lift_payload.lines[0]!.product_name = "Ice Box - SL 40 Right Side (Aligned)";
  const payload = providerOrder();
  payload.rowset[0]!.LINES[0]!.PRODUCT_NAME = "Ice Box- SL 40 Right Side (Aligned)-20x10";
  const verified = verifyScheduledUncertainProviderOrder({
    job: spacedJob,
    attempt: attempt(),
    order_number: "A0229496",
    provider_payload: payload,
    provider_company_id: "91",
    expected_order_type: "High End Work",
    fetched_at: "2026-08-28T18:48:00.000Z"
  });
  assert.equal(verified.line_count, 11);
});

test("supports the exact C317014 six-line fixture without weakening its identity", () => {
  const secondJob = {
    ...job("C317014", 6),
    job_id: "job_20260826211301_b60000",
    source_evidence: { provider: "wrike", task_id: "MAAAAAEOhfy9" },
    scheduled_wrike_intake: {
      source: "scheduled_polling" as const,
      task_id: "MAAAAAEOhfy9",
      import_method_id: "method-momentara"
    },
    lift_payload: {
      ...job("C317014", 6).lift_payload,
      order: {
        ...job("C317014", 6).lift_payload.order,
        ext_id: "PFMTALBSP726F8"
      }
    }
  };
  const secondAttempt = {
    ...attempt(),
    attempt_id: "submit_a39831",
    job_id: secondJob.job_id,
    ext_id: "PFMTALBSP726F8"
  };
  const payload = providerOrder("C317014", 6);
  payload.rowset[0]!.ORDER_NUMBER = "A0229542";
  payload.rowset[0]!.EXT_ID = "PFMTALBSP726F8";
  const verified = verifyScheduledUncertainProviderOrder({
    job: secondJob,
    attempt: secondAttempt,
    order_number: "A0229542",
    provider_payload: payload,
    provider_company_id: "91",
    expected_order_type: "High End Work",
    fetched_at: "2026-08-26T21:20:00.000Z"
  });
  assert.equal(verified.line_count, 6);
  assert.equal(verified.external_order_id, "PFMTALBSP726F8");
});

test("fails closed for Ext_ID, customer, contract, line, missing, and ambiguous matches", () => {
  const cases: Array<[string, (payload: ReturnType<typeof providerOrder>) => void]> = [
    ["external_id_missing", (payload) => { delete (payload.rowset[0] as Record<string, unknown>).EXT_ID; }],
    ["external_id_mismatch", (payload) => { payload.rowset[0]!.EXT_ID = "OTHER"; }],
    ["customer_mismatch", (payload) => { payload.rowset[0]!.CUSTOMER_ID = "1249"; }],
    ["order_title_mismatch", (payload) => { payload.rowset[0]!.ORDER_TITLE = "OTHER"; }],
    ["contract_mismatch", (payload) => { payload.rowset[0]!.CONTRACT_NUMBER = "C000000"; }],
    ["line_identity_mismatch", (payload) => { payload.rowset[0]!.LINES[0]!.PRODUCT_NAME = "Different product-20x10"; }],
    ["line_identity_mismatch", (payload) => { payload.rowset[0]!.LINES[0]!.QUANTITY = 999; }]
  ];
  for (const [code, mutate] of cases) {
    const payload = providerOrder();
    mutate(payload);
    assert.throws(
      () => verifyScheduledUncertainProviderOrder({
        job: job(),
        attempt: attempt(),
        order_number: "A0229496",
        provider_payload: payload,
        provider_company_id: "91",
        expected_order_type: "High End Work",
        fetched_at: "2026-08-26T17:10:00.000Z"
      }),
      (error) => error instanceof ScheduledUncertainReconciliationError && error.code === code
    );
  }
  assert.throws(
    () => verifyScheduledUncertainProviderOrder({
      job: job(), attempt: attempt(), order_number: "A0229496",
      provider_payload: { rowset: [] }, provider_company_id: "91",
      expected_order_type: "High End Work", fetched_at: "2026-08-26T17:10:00.000Z"
    }),
    (error) => error instanceof ScheduledUncertainReconciliationError && error.code === "provider_order_missing"
  );
  const duplicate = providerOrder();
  duplicate.rowset.push(structuredClone(duplicate.rowset[0]!));
  assert.throws(
    () => verifyScheduledUncertainProviderOrder({
      job: job(), attempt: attempt(), order_number: "A0229496",
      provider_payload: duplicate, provider_company_id: "91",
      expected_order_type: "High End Work", fetched_at: "2026-08-26T17:10:00.000Z"
    }),
    (error) => error instanceof ScheduledUncertainReconciliationError && error.code === "provider_order_ambiguous"
  );
});

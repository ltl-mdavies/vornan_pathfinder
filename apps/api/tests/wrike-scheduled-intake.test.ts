import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fetchQualifiedWrikeWorkbookSources, normalizeWrikeSourceConfig, WrikeConnectionError } from "@pathfinder/wrike-adapter";
import { observeWrikePreparation } from "../src/wrike-preparation-observer.js";
import { applyIntakeObservation, type IntakeDiagnostic } from "../src/intake-diagnostics.js";
import {
  buildWrikeScheduledCandidatePreparationError,
  filterPreviouslyConfirmedWrikeScheduledCandidates,
  findWrikeSourceTaskSiblingJobs,
  getWrikeScheduledIntakeConfig,
  runWrikeScheduledIntake,
  runWrikeScheduledSubmits,
  runWrikeScheduledStatusWritebacks,
  WrikeScheduledCandidatePreparationError,
  wrikeScheduledDuplicateNameRecoveryTitle,
  wrikeScheduledOrderTitleForTask,
  wrikeMappingReevaluationBlockReason
} from "../src/wrike-scheduled-intake.js";

test("numbered follow-on tasks receive distinct deterministic Lift order titles", () => {
  const base = "C234567 - Momentara Web Order - 20260828";
  assert.equal(wrikeScheduledOrderTitleForTask({
    order_title: base,
    task_title: "Placard Order"
  }), base);
  for (const taskTitle of ["Placard Order 2", "Placard Order 02", "Placard Order #2", "Placard Order #02"]) {
    assert.equal(wrikeScheduledOrderTitleForTask({
      order_title: base,
      task_title: taskTitle
    }), "C234567 - Momentara Web Order 02 - 20260828");
  }
  assert.equal(wrikeScheduledOrderTitleForTask({
    order_title: "C234567 - Momentara Web Order 02 - 20260828",
    task_title: "Placard Order #2"
  }), "C234567 - Momentara Web Order 02 - 20260828");
  assert.equal(wrikeScheduledOrderTitleForTask({
    order_title: base,
    task_title: "Placard Order 01"
  }), base);
});

test("only a deterministic duplicate-name rejection can recover a numbered scheduled title", () => {
  const input = {
    order_title: "C234567 - Momentara Web Order - 20260828",
    task_title: "Placard Order #2",
    attempts: [{
      state: "Failed",
      response: { error_translation: { category: "duplicate_order_name" } }
    }]
  };
  assert.equal(
    wrikeScheduledDuplicateNameRecoveryTitle(input),
    "C234567 - Momentara Web Order 02 - 20260828"
  );
  assert.equal(wrikeScheduledDuplicateNameRecoveryTitle({
    ...input,
    attempts: [{
      state: "Failed",
      response: {
        error_translation: {
          category: "unknown",
          source_message: "GENERIC.ERROR.ORDER_TITLE_ALREADY_EXISTS"
        }
      }
    }]
  }), "C234567 - Momentara Web Order 02 - 20260828");
  assert.equal(wrikeScheduledDuplicateNameRecoveryTitle({
    ...input,
    target_order_number: "A0229686"
  }), null);
  assert.equal(wrikeScheduledDuplicateNameRecoveryTitle({
    ...input,
    attempts: [{ state: "Submission Uncertain", response: null }]
  }), null);
  assert.equal(wrikeScheduledDuplicateNameRecoveryTitle({
    ...input,
    attempts: [{
      state: "Failed",
      response: { error_translation: { category: "validation_error" } }
    }]
  }), null);
  assert.equal(wrikeScheduledDuplicateNameRecoveryTitle({
    ...input,
    task_title: "Placard Order"
  }), null);
});

test("scheduled intake removes only already-confirmed tasks before applying its bounded budget", () => {
  const candidates = [
    { task_id: "TASK-CONFIRMED", contract_number: "C1", trigger_status_id: "READY" },
    { task_id: "TASK-UNRESOLVED", contract_number: "C2", trigger_status_id: "READY" },
    { task_id: "TASK-NEW", contract_number: "C3", trigger_status_id: "READY" }
  ];
  const completed = {
    customer_id: "284619",
    job_id: "confirmed-job",
    import_method_id: "method-1",
    target_order_number: "A0229999",
    source_evidence: { provider: "wrike", task_id: "TASK-CONFIRMED" },
    scheduled_wrike_intake: {
      source: "scheduled_polling",
      task_id: "TASK-CONFIRMED",
      import_method_id: "method-1"
    }
  };
  const unresolved = {
    ...completed,
    job_id: "unresolved-job",
    target_order_number: null,
    source_evidence: { provider: "wrike", task_id: "TASK-UNRESOLVED" },
    scheduled_wrike_intake: {
      source: "scheduled_polling" as const,
      task_id: "TASK-UNRESOLVED",
      import_method_id: "method-1"
    }
  };
  const otherMethod = {
    ...completed,
    job_id: "other-method-job",
    import_method_id: "method-2"
  };

  assert.deepEqual(
    filterPreviouslyConfirmedWrikeScheduledCandidates({
      candidates,
      jobs: [completed, unresolved, otherMethod],
      customer_id: "284619",
      import_method_id: "method-1"
    }).map((candidate) => candidate.task_id),
    ["TASK-UNRESOLVED", "TASK-NEW"]
  );
});

test("scheduled submit finds an earlier manual job for the same Wrike task", () => {
  const current = {
    customer_id: "284619",
    job_id: "scheduled-preview",
    import_method_id: "method-1",
    source_evidence: { provider: "wrike", task_id: "TASK-1" },
    scheduled_wrike_intake: { source: "scheduled_polling" }
  };
  const manualSubmitted = {
    customer_id: "284619",
    job_id: "manual-submitted",
    import_method_id: "method-1",
    source_evidence: { provider: "wrike", task_id: "TASK-1" }
  };
  const unrelated = {
    customer_id: "284619",
    job_id: "other-task",
    import_method_id: "method-1",
    source_evidence: { provider: "wrike", task_id: "TASK-2" }
  };

  assert.deepEqual(
    findWrikeSourceTaskSiblingJobs({ current, jobs: [current, manualSubmitted, unrelated] }),
    [manualSubmitted]
  );
});

test("Wrike source-task siblings stay isolated by customer, method, and provider", () => {
  const current = {
    customer_id: "284619",
    job_id: "current",
    import_method_id: "method-1",
    source_evidence: { provider: "wrike", task_id: "TASK-1" }
  };
  const candidates = [
    { ...current, job_id: "other-customer", customer_id: "1249" },
    { ...current, job_id: "other-method", import_method_id: "method-2" },
    {
      ...current,
      job_id: "other-provider",
      source_evidence: { provider: "manual", task_id: "TASK-1" }
    }
  ];

  assert.deepEqual(findWrikeSourceTaskSiblingJobs({ current, jobs: candidates }), []);
});

test("mapping re-evaluation is safe only before any possible Lift transport", () => {
  const current = {
    customer_id: "284619",
    job_id: "current",
    import_method_id: "method-1",
    state: "Needs Mapping",
    target_order_number: null,
    source_evidence: { provider: "wrike", task_id: "TASK-1" }
  };
  assert.equal(
    wrikeMappingReevaluationBlockReason({
      current,
      siblings: [],
      attemptsByJobId: new Map([[current.job_id, [{ state: "Blocked" }, { state: "Gate Locked" }]]])
    }),
    null
  );

  const uncertainReason = wrikeMappingReevaluationBlockReason({
    current,
    siblings: [],
    attemptsByJobId: new Map([[current.job_id, [{ state: "Submission Uncertain" }]]])
  });
  assert.match(uncertainReason ?? "", /will not retry it automatically/);
});

test("mapping re-evaluation refuses a sibling order for the same Wrike source task", () => {
  const current = {
    customer_id: "284619",
    job_id: "current",
    import_method_id: "method-1",
    state: "Failed",
    target_order_number: null,
    source_evidence: { provider: "wrike", task_id: "TASK-1" }
  };
  const sibling = {
    ...current,
    job_id: "earlier",
    target_order_number: "A0219609"
  };
  assert.match(
    wrikeMappingReevaluationBlockReason({
      current,
      siblings: [sibling],
      attemptsByJobId: new Map()
    }) ?? "",
    /already associated/
  );
});

test("scheduled intake and each mutating capability are default-disabled", () => {
  assert.deepEqual(getWrikeScheduledIntakeConfig({}), {
    enabled: false,
    lift_submit_enabled: false,
    status_writeback_enabled: false,
    customer_id: "",
    import_method_id: "",
    max_candidates: 25
  });
});

test("scheduled intake accepts the bounded packed deployment configuration", () => {
  assert.deepEqual(
    getWrikeScheduledIntakeConfig({
      PATHFINDER_WRIKE_SCHEDULED_INTAKE:
        "true|284619|method-1784901795973|4|true|true"
    }),
    {
      enabled: true,
      lift_submit_enabled: true,
      status_writeback_enabled: true,
      customer_id: "284619",
      import_method_id: "method-1784901795973",
      max_candidates: 4
    }
  );
});

test("scheduled intake prepares every candidate independently in deterministic order", async () => {
  const prepared: string[] = [];
  const result = await runWrikeScheduledIntake({
    config: {
      enabled: true,
      lift_submit_enabled: false,
      status_writeback_enabled: false,
      customer_id: "284619",
      import_method_id: "method-1784901795973",
      max_candidates: 4
    },
    discover: async () => [
      { task_id: "TASK-B", contract_number: "C2", trigger_status_id: "STATUS-B" },
      { task_id: "TASK-A", contract_number: "C1", trigger_status_id: "STATUS-A" }
    ],
    prepare: async (candidate) => {
      prepared.push(`${candidate.task_id}:${candidate.trigger_status_id}`);
      if (candidate.task_id === "TASK-A") {
        return { task_id: candidate.task_id, status: "Created", job_ids: ["job-a"] };
      }
      return { task_id: candidate.task_id, status: "Replayed", job_ids: ["job-b"] };
    },
    now: () => new Date("2026-08-05T20:00:00.000Z")
  });

  assert.deepEqual(prepared, ["TASK-A:STATUS-A", "TASK-B:STATUS-B"]);
  assert.equal(result.prepared_count, 1);
  assert.equal(result.replayed_count, 1);
  assert.equal(result.failed_count, 0);
  assert.equal(result.capabilities.wrike_writes, false);
  assert.equal(result.capabilities.lift_actions, false);
});

test("one candidate failure does not block another order", async () => {
  const result = await runWrikeScheduledIntake({
    config: {
      enabled: true,
      lift_submit_enabled: false,
      status_writeback_enabled: false,
      customer_id: "284619",
      import_method_id: "method-1784901795973",
      max_candidates: 4
    },
    discover: async () => [
      { task_id: "TASK-A", contract_number: "C1", trigger_status_id: "STATUS-A" },
      { task_id: "TASK-B", contract_number: "C2", trigger_status_id: "STATUS-B" }
    ],
    prepare: async (candidate) => {
      if (candidate.task_id === "TASK-A") throw new TypeError("private provider detail");
      return { task_id: candidate.task_id, status: "Created", job_ids: ["job-b"] };
    }
  });

  assert.equal(result.prepared_count, 1);
  assert.equal(result.failed_count, 1);
  assert.deepEqual(result.results[0], {
    task_id: "TASK-A",
    contract_number: "C1",
    outcome: "failed",
    job_count: 0,
    job_ids: [],
    failure_category: "TypeError",
    failure_details: [{
      failure_stage: "prepare",
      reason_code: "TypeError",
      evidence_ids: [],
      job_ids: []
    }]
  });
});

test("scheduled intake keeps only sanitized preparation failure identities and reason codes", async () => {
  const result = await runWrikeScheduledIntake({
    config: {
      enabled: true,
      lift_submit_enabled: false,
      status_writeback_enabled: false,
      customer_id: "284619",
      import_method_id: "method-1784901795973",
      max_candidates: 1
    },
    discover: async () => [
      { task_id: "TASK-A", contract_number: "C1", trigger_status_id: "STATUS-A" }
    ],
    prepare: async () => {
      throw new WrikeScheduledCandidatePreparationError([{
        failure_stage: "preview_creation",
        reason_code: "preview_failed",
        evidence_ids: ["evidence-safe", "unsafe evidence value"],
        job_ids: ["job-safe", "unsafe job value"]
      }]);
    }
  });

  assert.equal(result.results[0]?.failure_category, "preview_failed");
  assert.deepEqual(result.results[0]?.failure_details, [{
    failure_stage: "preview_creation",
    reason_code: "preview_failed",
    evidence_ids: ["evidence-safe"],
    job_ids: ["job-safe"]
  }]);
});

test("scheduled artwork field rejection reaches Intake checks without disclosing inputs or mislabeling attachments", async () => {
  const identity = { customer_id: "284619", import_method_id: "method-A", task_id: "IEAPPROVEDTASK",
    contract_number: "C123456", observed_at: "2026-12-15T12:00:00Z" };
  const config = normalizeWrikeSourceConfig({
    folder_id: "IEAPPROVEDFOLDER", approved_discovery_task_id: identity.task_id, trigger_status_id: "IEORDEREDSTATUS",
    contract_number_custom_field_id: "IECONTRACT", artwork_folder_custom_field_id: "IEART", attachment_extensions: ["xlsx"]
  });
  for (const [value, status, expected] of [
    ["private campaign", "IEORDEREDSTATUS", "artwork_folder_url_invalid"],
    ["http://private.invalid/?token=secret", "IEORDEREDSTATUS", "artwork_folder_url_invalid"],
    ["private campaign", "OTHER", "attachment_validation_failed"],
    ["", "IEORDEREDSTATUS", "attachment_validation_failed"],
    ["https://private.invalid/art", "IEORDEREDSTATUS", "attachment_validation_failed"]
  ]) {
    const observations: IntakeDiagnostic[] = [];
    let downloadLookup = false;
    const result = await runWrikeScheduledIntake({
      config: { enabled: true, lift_submit_enabled: false, status_writeback_enabled: false,
        customer_id: identity.customer_id, import_method_id: identity.import_method_id, max_candidates: 1 },
      discover: async () => [{ ...identity, trigger_status_id: "IEORDEREDSTATUS" }],
      prepare: async () => {
        await observeWrikePreparation(identity, async () => {
          await fetchQualifiedWrikeWorkbookSources({
            client_id: "client", client_secret: "secret", refresh_token: "secret", host: "www.wrike.com"
          }, config, { fetch_impl: async input => {
            const url = new URL(String(input));
            if (url.pathname.endsWith("/oauth2/token")) return Response.json({
              access_token: "secret", refresh_token: "secret", expires_in: 3600, host: "app-us2.wrike.com"
            });
            if (url.pathname.endsWith("/attachments")) {
              downloadLookup ||= url.searchParams.get("withUrls") === "true";
              return Response.json({ data: [{ id: "IEATTACHMENT", name: "wrong.txt" }] });
            }
            assert.ok(url.pathname.endsWith("/tasks/IEAPPROVEDTASK"));
            return Response.json({ data: [{ id: identity.task_id, accountId: "IEACCOUNT", parentIds: ["IEAPPROVEDFOLDER"],
              superParentIds: [], customStatusId: status, attachmentCount: 1, title: "Placard Order",
              customFields: [{ id: "IECONTRACT", value: identity.contract_number }, { id: "IEART", value }] }] });
          } });
          throw new Error("Unexpected success");
        }, async input => {
          assert.ok(input.error instanceof WrikeConnectionError);
          observations.push(applyIntakeObservation(null, input)!);
        });
        throw new Error("Unexpected success");
      }
    });
    assert.equal(result.results[0]?.failure_details[0]?.reason_code, expected);
    assert.equal(observations[0]?.reason_code, expected);
    assert.doesNotMatch(JSON.stringify({ result, observations }), /secret|private|https?:\/\//i);
    if (expected === "artwork_folder_url_invalid") {
      assert.match(observations[0].message, /LTL Artwork Folder URL.*HTTPS/);
      assert.equal(observations[0].attachment, null);
      assert.equal(downloadLookup, false);
    } else assert.doesNotMatch(observations[0].message, /artwork folder/i);
  }
});

test("scheduled intake prefers a bounded provider error code without retaining its message", async () => {
  const providerError = new Error("private provider detail") as Error & { code: string };
  providerError.name = "WrikeConnectionError";
  providerError.code = "attachment_validation_failed";
  const result = await runWrikeScheduledIntake({
    config: {
      enabled: true,
      lift_submit_enabled: false,
      status_writeback_enabled: false,
      customer_id: "284619",
      import_method_id: "method-1784901795973",
      max_candidates: 1
    },
    discover: async () => [
      { task_id: "TASK-A", contract_number: "C1", trigger_status_id: "STATUS-A" }
    ],
    prepare: async () => {
      throw providerError;
    }
  });

  assert.equal(result.results[0]?.failure_category, "attachment_validation_failed");
  assert.equal(result.results[0]?.failure_details[0]?.reason_code, "attachment_validation_failed");
  assert.doesNotMatch(JSON.stringify(result.results[0]), /private provider detail/);
});

test("blocked workbook telemetry retains only its evidence and existing candidate jobs", () => {
  const error = buildWrikeScheduledCandidatePreparationError([
    {
      evidence_id: "evidence-blocked",
      preview_status: "Blocked",
      failure_stage: "preview_creation",
      failure_code: "preview_failed",
      reason_code: "ValidationError"
    },
    {
      evidence_id: "evidence-ready",
      preview_status: "Created",
      job_id: "job-ready"
    }
  ]);

  assert.deepEqual(error.failure_details, [{
    failure_stage: "preview_creation",
    reason_code: "ValidationError",
    evidence_ids: ["evidence-blocked"],
    job_ids: ["job-ready"]
  }]);
});

test("bounded discovery stops before preparing an oversized batch", async () => {
  let prepares = 0;
  await assert.rejects(
    runWrikeScheduledIntake({
      config: {
        enabled: true,
        lift_submit_enabled: false,
        status_writeback_enabled: false,
        customer_id: "284619",
        import_method_id: "method-1784901795973",
        max_candidates: 1
      },
      discover: async () => [
        { task_id: "TASK-A", contract_number: "C1", trigger_status_id: "STATUS-A" },
        { task_id: "TASK-B", contract_number: "C2", trigger_status_id: "STATUS-B" }
      ],
      prepare: async (candidate) => {
        prepares += 1;
        return { task_id: candidate.task_id, status: "Created", job_ids: [] };
      }
    }),
    /bounded candidate limit/
  );
  assert.equal(prepares, 0);
});

test("scheduled submit processes each certified job independently with replay safety", async () => {
  const calls: string[] = [];
  const result = await runWrikeScheduledSubmits({
    candidates: [{ job_id: "JOB-B" }, { job_id: "JOB-A" }, { job_id: "JOB-C" }],
    submit: async ({ job_id }) => {
      calls.push(job_id);
      if (job_id === "JOB-B") return { reused: true };
      if (job_id === "JOB-C") throw new TypeError("private transport detail");
      return { reused: false };
    }
  });

  assert.deepEqual(calls, ["JOB-A", "JOB-B", "JOB-C"]);
  assert.equal(result.submitted_count, 1);
  assert.equal(result.replayed_count, 1);
  assert.equal(result.reconciliation_needed_count, 0);
  assert.equal(result.reconciled_count, 0);
  assert.equal(result.failed_count, 1);
  assert.equal(result.outcomes[2]?.failure_category, "TypeError");
});

test("scheduled submit classifies an uncertain attempt as reconciliation-needed, not failed", async () => {
  const result = await runWrikeScheduledSubmits({
    candidates: [{ job_id: "JOB-UNCERTAIN" }],
    submit: async () => ({ outcome: "reconciliation_needed" })
  });
  assert.equal(result.reconciliation_needed_count, 1);
  assert.equal(result.failed_count, 0);
  assert.deepEqual(result.outcomes, [{
    job_id: "JOB-UNCERTAIN",
    outcome: "reconciliation_needed",
    failure_category: null
  }]);
});

test("a changed Wrike status inhibits scheduled submit with only an aggregate-safe code", async () => {
  const statusError = new Error("private task status detail") as Error & { code: string };
  statusError.name = "WrikeConnectionError";
  statusError.code = "trigger_status_mismatch";
  const result = await runWrikeScheduledSubmits({
    candidates: [{ job_id: "JOB-STATUS-CHANGED" }],
    submit: async () => {
      throw statusError;
    }
  });

  assert.equal(result.submitted_count, 0);
  assert.equal(result.failed_count, 1);
  assert.equal(result.outcomes[0]?.failure_category, "trigger_status_mismatch");
  assert.doesNotMatch(JSON.stringify(result), /private task status detail/);
});

test("scheduled submit rechecks the exact Wrike status before reservation and Lift transport", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function submitScheduledWrikeJobOnce");
  const end = source.indexOf("async function runConfiguredWrikeIntakeCore", start);
  assert.ok(start >= 0 && end > start);
  const submit = source.slice(start, end);

  const preflight = submit.indexOf("preflightSubmitDocuments");
  const statusCheck = submit.indexOf("verifyWrikeTaskTriggerStatus");
  const reservation = submit.indexOf("reserveSubmitAttempt");
  const transport = submit.indexOf("submitLiftOrder");
  assert.ok(preflight >= 0);
  assert.ok(statusCheck > preflight);
  assert.ok(reservation > statusCheck);
  assert.ok(transport > reservation);
  assert.match(submit, /task_id:\s*marker\.task_id/);
  assert.match(submit, /trigger_status_id:\s*sourceConfig\.trigger_status_id/);
});

test("scheduled submit reconciles an uncertain Lift response by Ext_ID without another transport", async () => {
  const source = await readFile(new URL("../src/server.ts", import.meta.url), "utf8");
  const reconcileStart = source.indexOf("async function reconcileScheduledWrikeUncertainJob");
  const submitStart = source.indexOf("async function submitScheduledWrikeJobOnce", reconcileStart);
  assert.ok(reconcileStart >= 0 && submitStart > reconcileStart);
  const reconcile = source.slice(reconcileStart, submitStart);
  assert.match(reconcile, /externalId:\s*attempt\.ext_id/);
  assert.match(reconcile, /resolveScheduledUncertainProviderOrderNumber/);
  assert.match(reconcile, /verifyScheduledUncertainProviderOrder/);
  assert.match(reconcile, /associateJobWithLiftOrder/);
  assert.doesNotMatch(reconcile, /submitLiftOrder/);

  const runnerStart = source.indexOf("export async function runConfiguredWrikeScheduledIntake");
  const runnerEnd = source.indexOf("export async function recordConfiguredWrikeScheduledIntakeFailure", runnerStart);
  const runner = source.slice(runnerStart, runnerEnd);
  assert.match(runner, /uncertainReconciliationJobIds/);
  assert.match(runner, /attempt\.state === "Submission Uncertain"/);
});

test("scheduled status writeback posts each confirmed job independently and replays safely", async () => {
  const calls: string[] = [];
  const result = await runWrikeScheduledStatusWritebacks({
    candidates: [{ job_id: "JOB-B" }, { job_id: "JOB-A" }, { job_id: "JOB-C" }],
    writeBack: async ({ job_id }) => {
      calls.push(job_id);
      if (job_id === "JOB-B") return { reused: true };
      if (job_id === "JOB-C") throw new Error("private provider detail");
      return { reused: false };
    }
  });

  assert.deepEqual(calls, ["JOB-A", "JOB-B", "JOB-C"]);
  assert.equal(result.posted_count, 1);
  assert.equal(result.replayed_count, 1);
  assert.equal(result.failed_count, 1);
  assert.equal(result.outcomes[2]?.failure_category, "Error");
});

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");

test("Lift target settings expose four-digit order date formats", () => {
  assert.match(source, /Order Date Format/);
  assert.match(source, /order_date_format: event\.target\.value/);
  assert.match(source, /<option value="MM\/DD\/YYYY">MM\/DD\/YYYY<\/option>/);
  assert.match(source, /prepareLiftOrderDateFormat/);
});

test("Jobs and dashboard intake share the visible 15s timer and return refresh", () => {
  assert.match(source, /const isJobViewVisible/);
  assert.match(source, /document\.visibilityState !== "visible"/);
  const pulse = source.slice(source.indexOf("const refreshVisible = () =>"), source.indexOf("const intervalId = window.setInterval(refreshVisible"));
  assert.match(pulse, /if \(disposed \|\| document\.visibilityState !== "visible"\) return;/);
  assert.match(pulse, /if \(activeGlobalView === "Dashboard"\) setIntakeRefresh\(value => value \+ 1\);/);
  assert.match(pulse, /void refresh\(\);/);
  assert.match(source, /window\.setInterval\(refreshVisible, 15_000\)/);
  assert.match(source, /document\.addEventListener\("visibilitychange", refreshVisible\)/);
  assert.match(source, /document\.removeEventListener\("visibilitychange", refreshVisible\)/);
  assert.match(source, /<OperationsDashboard [^>]*intakeRefresh=\{intakeRefresh\}/);
  assert.match(source, /Auto-refreshing while visible/);
});

test("Wrike Import Method exposes safe discovery and actionable pending intake", () => {
  assert.match(source, /Run discovery now/);
  assert.match(source, /\/wrike\/discovery-runs/);
  assert.match(source, /same saved folders, qualification rules, evidence capture, document publication/);
  assert.match(source, /Pending intake/);
  assert.match(source, /candidate\.reasons\.map/);
  assert.match(source, /Likely candidates/);
  assert.match(source, /All Placard Orders/);
  assert.match(source, /candidate\.readiness_score/);
  assert.match(source, /wrikePendingPageSize = 25/);
  assert.match(source, /No Lift order was submitted and no Wrike status was changed/);
});

test("customer onboarding requires an explicit no-submit workspace setup confirmation", async () => {
  const loadingSource = await readFile(new URL("../src/WorkspaceLoading.tsx", import.meta.url), "utf8");
  assert.match(source, /workspaceSetupRequiredCustomerId/);
  assert.match(source, /method: "POST"/);
  assert.match(source, /Set up workspace/);
  assert.match(source, /No preview or Lift order will be submitted/);
  assert.match(loadingSource, /actionLabel/);
});

test("Jobs presents one source-order identity with nontechnical state filters", () => {
  assert.match(source, /Current orders/);
  assert.match(source, /Ready to submit/);
  assert.match(source, /Confirmation needed/);
  assert.match(source, /Order confirmed/);
  assert.match(source, /Wrike Order/);
  assert.match(source, /jobContractNumber/);
  assert.match(source, /jobCampaignName/);
  assert.match(source, /Source order activity/);
  assert.match(source, /Historical record/);
});

test("blocked Wrike jobs expose in-place mapping recovery and audit history", () => {
  assert.match(source, /Check current mappings/);
  assert.match(source, /\/re-evaluate-mappings/);
  assert.match(source, /Recovery history/);
  assert.match(source, /No Lift order was created or retried/);
});

test("Jobs remembers separate views and explains operational timestamps", () => {
  assert.match(source, /pathfinder\.jobs\.view\.global\.v1/);
  assert.match(source, /pathfinder\.jobs\.view\.customer\.v1/);
  assert.match(source, /window\.localStorage\.setItem/);
  assert.match(source, /Reset view/);
  assert.match(source, /Pathfinder Intake/);
  assert.match(source, /Last Activity/);
  assert.match(source, /Lift created/);
});

test("Jobs exposes compact triage signals and durable Wrike candidate review", () => {
  assert.match(source, /OperationsTriageStrip/);
  assert.match(source, /Orders confirmed/);
  assert.match(source, /Intake review/);
  assert.match(source, /Waiting to submit/);
  assert.match(source, /Confirmation needed/);
  assert.match(source, /Failed or blocked/);
  assert.match(source, /Latest durable discovery evidence/);
  assert.match(source, /wrike_operations_snapshots/);
});

test("Jobs exposes aggregate-only scheduler inhibition and failure health without a submit control", () => {
  assert.match(source, /ScheduledSubmissionHealthNotice/);
  assert.match(source, /scheduled_submission_health/);
  assert.match(source, /Scheduled Lift submission is inhibited/);
  assert.match(source, /No submission was attempted from this dashboard/);
  assert.match(source, /Scheduled intake needs attention/);
  assert.match(source, /Scheduled intake is healthy/);
  assert.match(source, /Last completed cycle/);
});

test("confirmed jobs compare source, prepared, and current Lift lines without retrying", () => {
  assert.match(source, /Compare order lines/);
  assert.match(source, /Input order/);
  assert.match(source, /Prepared for Lift/);
  assert.match(source, /Current in Lift/);
  assert.match(source, /This read-only view aligns product and quantity by line number/);
  assert.match(source, /No retry is required/);
  assert.match(source, /Historical timeout retained for audit/);
});

test("Jobs shows durable Lift order-header status and the line comparison uses the full width", async () => {
  const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(source, /<th>Order Status<\/th>/);
  assert.match(source, /job\.target_order_status\.label/);
  assert.match(source, /Lift order header last checked/);
  assert.match(source, /job\.target_order_number \? "Not checked" : "Not confirmed"/);
  assert.match(styles, /\.order-line-comparison table \{[\s\S]*?width: 100%;[\s\S]*?table-layout: fixed;/);
});

test("Customer overview uses unique order KPIs and explicit durable Lift columns", async () => {
  const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(source, /label: "Tracked Orders"/);
  assert.match(source, /label: "Confirmed in Lift"/);
  assert.match(source, /label: "Ready to Submit"/);
  assert.match(source, /label: "Needs Attention"/);
  assert.doesNotMatch(source, /label: "Previewed Orders"/);
  assert.doesNotMatch(source, /label: "Workspace State"/);
  assert.match(source, /<th>Pathfinder State<\/th>/);
  assert.match(source, /<th>Lift Order<\/th>/);
  assert.match(source, /<th>Lift Status<\/th>/);
  assert.match(source, /<th>Lift Created<\/th>/);
  assert.match(source, /<th>Pathfinder Intake<\/th>/);
  assert.match(source, /target_order_created_at/);
  assert.match(source, /rankRecentOperationalJobs/);
  assert.match(source, /Issues first, then newest Lift orders/);
  assert.match(source, /Open Pending Intake/);
  assert.doesNotMatch(source, /aria-label="Success trend"/);
  assert.match(styles, /\.metric-strip \{[\s\S]*?repeat\(4,/);
  assert.match(styles, /\.overview-grid-two \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\)/);
});

test("Customer overview distinguishes data provenance and hides technical target transport details", () => {
  assert.match(source, /Lift directory/);
  assert.match(source, /Saved Pathfinder record/);
  assert.match(source, /View target setup/);
  const overviewStart = source.indexOf('{activeCustomerView === "Overview"');
  const overviewEnd = source.indexOf('{activeCustomerView === "Import Methods"', overviewStart);
  const overview = source.slice(overviewStart, overviewEnd);
  assert.doesNotMatch(overview, /label="Endpoint"/);
  assert.doesNotMatch(overview, /label="Auth"/);
  assert.doesNotMatch(overview, /label="Format"/);
  assert.doesNotMatch(overview, /Product Key Resolver/);
});

test("Job detail prioritizes order identity, attention, and progressive disclosure", async () => {
  const styles = await readFile(new URL("../src/styles.css", import.meta.url), "utf8");
  assert.match(source, /selectedJobDetail.import_method_name \|\| "Order"/);
  assert.match(source, /displayJobId\(selectedJobDetail\.job_id\)/);
  assert.doesNotMatch(source, /Wrike order · \{displayJobId/);
  assert.match(source, /\{selectedJobContractNumber\} · \{selectedJobCampaignName\}/);
  assert.match(source, /aria-labelledby="source-review-title"/);
  assert.match(source, /No Lift update needed/);
  assert.match(source, /Mark reviewed/);
  assert.match(source, /No Lift or Wrike action will occur/);
  assert.match(source, /source_order_review_dispositions/);
  assert.match(source, /Refresh Lift status/);
  assert.match(source, /aria-label="Job actions"/);
  assert.match(source, /Current Lift order/);
  assert.match(source, /Technical evidence/);
  assert.match(source, /Snapshot diagnostics/);
  assert.doesNotMatch(source, /<details className="job-recovery-history" open>/);
  assert.match(styles, /\.job-detail-primary-summary \{[\s\S]*?grid-template-columns: repeat\(4,/);
  assert.match(styles, /\.job-detail-technical-evidence-body \{/);
});

test("Job line comparison summarizes matches and shows resolved Lift product identity", () => {
  assert.match(source, /matchingLineCount/);
  assert.match(source, /of \$\{lineNumbers\.length\} lines match/);
  assert.match(source, /resolution\?\.product_name \|\| prepared\?\.product_name/);
  assert.match(source, /Lift ID \{preparedIdentifier\}/);
});

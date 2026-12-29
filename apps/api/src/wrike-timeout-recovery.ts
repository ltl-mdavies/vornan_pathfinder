import type { SubmitAttempt } from "./store.js";

type Lookup = { ok: boolean; payload: unknown; fetched_at: string };
type Attempt = Pick<SubmitAttempt, "response" | "updated_at" | "created_at">;

// One budget per serial scheduled cycle, not per job. The original POST and
// the HTTP submit handler never enter this loop. Reserve time for finalization,
// other candidates, writeback and telemetry.
const delaysMs = [2_000, 5_000, 10_000];
const reserveMs = 90_000;

export function createWrikeTimeoutRecovery(options: {
  remainingTimeMs?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (record: object) => void;
}) {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const log = options.log ?? (record => console.log(JSON.stringify(record)));
  let extraMs = 30_000;
  const headroom = () => {
    const ms = options.remainingTimeMs?.();
    return ms !== undefined && Number.isFinite(ms) ? Math.max(0, Math.floor(ms) - reserveMs) : 0;
  };

  return async (attempt: Attempt, read: (timeoutMs: number) => Promise<Lookup>): Promise<Lookup | null> => {
    const timeout = attempt.response.error_translation?.category === "timeout";
    const age = now() - Date.parse(attempt.updated_at);
    // A live reservation can still be sending. After the maximum invocation
    // lifetime allow the original single lookup (crash after POST, before save).
    if (attempt.response.status === "not_sent" && !(age > 300_000)) return null;
    const freshTimeout = timeout && age >= 0 && age <= 60_000;
    const start = now();
    let reads = 0;
    let result = "lookup_failed";
    try {
      if (options.remainingTimeMs && headroom() < 15_000) {
        result = "deferred";
        return null;
      }
      reads++;
      let lookup = await read(15_000);
      for (const delay of delaysMs) {
        if (!freshTimeout || !lookup.ok || !emptyOrderResult(lookup.payload)) break;
        if (Math.min(extraMs, headroom()) < delay + 1_000) break;
        const before = now();
        try {
          await sleep(delay);
          const limit = Math.floor(Math.min(4_000, extraMs - (now() - before), headroom()));
          if (limit < 1_000) break;
          reads++;
          lookup = await read(limit);
        } finally {
          extraMs -= Math.max(delay, now() - before);
        }
      }
      // A nonempty result is NOT a confirmation. The existing exact Ext_ID,
      // customer, order, line and atomic association checks still run next.
      result = !lookup.ok ? "lookup_failed" : emptyOrderResult(lookup.payload) ? "empty" : "verify";
      return lookup;
    } finally {
      if (timeout) log({
        event: "wrike_lift_timeout_lookup", result, reads,
        attempt_ms: Date.parse(attempt.updated_at) - Date.parse(attempt.created_at),
        lookup_elapsed_ms: now() - start
      });
    }
  };
}

function emptyOrderResult(payload: unknown): boolean {
  const rows = payload && typeof payload === "object" && "rowset" in payload
    ? payload.rowset : payload;
  return Array.isArray(rows) && rows.length === 0;
}

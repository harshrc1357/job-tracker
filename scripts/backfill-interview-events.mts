// Labels stored mail with its interview event (src/lib/interview/events.ts) and recounts the
// interviews of every application that holds some. No LLM calls: the rules read each stored
// subject and body. Mail stored from now on gets the classifier's own answer at sync time.
//
//   1. Label: every row whose interview_event is still null gets one ("none" when it is not about
//      an interview). Rows already labelled, including the classifier's answers, are left alone.
//   2. Rebuild: every application holding an email with an interview event, or filed as
//      Interview, has its stage and round recomputed from its emails (as an owner's correction
//      would), so receipts filed as Interview stop counting and AI interviews filed as Assessment
//      start counting. A manually set stage is left as it is.
//   3. Retry: interview reminders, reschedules, completions and post-interview rejections waiting
//      in Review get the Linker's second look, as the sync gives them.
//
// Safe to rerun. Prerequisite: npm run migrate:interview-events
// Usage:
//   npm run backfill:interviews -- --dry-run    what would change, nothing written
//   npm run backfill:interviews

import { and, eq, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { applications } from "../src/db/schema.js";
import { INTERVIEW_EVENTS, NO_INTERVIEW, detectInterviewEvent, toStoredEvent } from "../src/lib/interview/events.js";
import { loadInterviewStats } from "../src/lib/interview/load.js";
import { rebuild } from "../src/lib/link/actions.js";
import { retryReviewedRejections } from "../src/lib/link/retry.js";

const isDryRun = process.argv.includes("--dry-run");
const owner = process.env.OWNER_EMAIL?.trim().toLowerCase() || null;
const log = (m: string) => process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${m}\n`);
const addressOf = (from: string | null) => (from?.match(/<([^<>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

async function label(): Promise<number> {
  const rows = await db
    .select({ id: applications.id, category: applications.category, subject: applications.subject, body: applications.body, fromEmail: applications.fromEmail })
    .from(applications)
    .where(isNull(applications.interviewEvent));
  const tally = new Map<string, number>();
  const updates = rows.map((r) => {
    const value = toStoredEvent(detectInterviewEvent({ category: r.category, subject: r.subject, body: r.body, fromMe: owner !== null && addressOf(r.fromEmail) === owner }));
    tally.set(`${r.category} → ${value}`, (tally.get(`${r.category} → ${value}`) ?? 0) + 1);
    return { id: r.id, value };
  });
  log(`phase 1: ${rows.length} unlabelled emails`);
  for (const [k, n] of [...tally].filter(([k]) => !k.endsWith(NO_INTERVIEW)).sort()) log(`  ${k}: ${n}`);
  if (isDryRun) return rows.length;

  // One statement per event value, not one per row.
  for (const value of [...INTERVIEW_EVENTS, NO_INTERVIEW]) {
    const ids = updates.filter((u) => u.value === value).map((u) => u.id);
    for (let i = 0; i < ids.length; i += 1000) {
      await db.update(applications).set({ interviewEvent: value }).where(and(inArray(applications.id, ids.slice(i, i + 1000)), isNull(applications.interviewEvent)));
    }
  }
  return rows.length;
}

async function rebuildAffected(): Promise<number> {
  const rows = await db
    .selectDistinct({ appId: applications.jobApplicationId })
    .from(applications)
    .where(
      and(
        eq(applications.linkState, "linked"),
        isNotNull(applications.jobApplicationId),
        or(eq(applications.category, "Interview"), and(isNotNull(applications.interviewEvent), ne(applications.interviewEvent, NO_INTERVIEW))),
      ),
    );
  const ids = rows.flatMap((r) => (r.appId === null ? [] : [r.appId]));
  log(`phase 2: ${ids.length} applications to recount`);
  if (isDryRun) return ids.length;
  for (let i = 0; i < ids.length; i += 50) {
    await db.transaction(async (tx) => {
      for (const id of ids.slice(i, i + 50)) await rebuild(tx as never, id);
    });
  }
  return ids.length;
}

async function main() {
  const before = await loadInterviewStats(db, owner);
  log(`before: ${before.interviews} interviews across ${before.processes} roles`);
  await label();
  await rebuildAffected();
  const retried = await retryReviewedRejections(db, { ownerEmail: owner, dryRun: isDryRun, limit: 1000 });
  log(`phase 3: ${retried.considered} waiting in Review looked at again, ${retried.linked} ${isDryRun ? "would be" : ""} linked`);
  for (const d of retried.decisions) log(`  email ${d.emailId} → application ${d.applicationId} (${d.evidence})`);
  if (isDryRun) return log("dry run: nothing written.");
  const after = await loadInterviewStats(db, owner);
  log(`after: ${after.interviews} interviews across ${after.processes} roles; ${after.completed} completed, ${after.cancelled} cancelled, ${after.rejectedAfterInterview} rejected after interviewing`);
}

main()
  .catch((err) => {
    log(`fatal: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  })
  .finally(() => process.exit());

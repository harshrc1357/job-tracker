// Gives rejections that are waiting in Review another look. A rejection can reach Review while
// its Application does not exist yet (the mail that created it was still being read), or before
// the Linker knew a rule that settles it. Without a second look it stays there for good and the
// card it belongs to stays open on Pipeline.
//
// The Linker decides exactly as it did the first time. The only thing that changed is what it can
// see. A rejection it still will not decide stays in Review, untouched. One it now decides is linked
// the way the owner's tap would link it: the Application is rebuilt from its emails, so the stage,
// the dates and the flags are recomputed in time order and can never be left stale.
//
// Rejections are retried: they are what leaves a card open on Pipeline long after the employer
// said no. So is mail about an interview already under way (a reminder, a reschedule, a completion
// notice, a cancellation): it often names no role, reaches Review before the invitation it follows
// is linked, and without a second look the interview is missing from its application's rounds.
// A fresh invitation is not retried: it may be a new process, and that is the owner's call.
// Every other kind waits for the owner as before.

import { and, desc, eq, gte, inArray, isNull } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { applications, employerAliases, jobApplications, linkExamples, reviewItems } from "@/db/schema";
import type { Category } from "@/lib/categories";
import { rebuild } from "./actions";
import { kindOf } from "./kindOf";
import { eventOfRow, type InterviewEvent } from "@/lib/interview/events";
import { usableRole } from "./normalize";
import { planLinks } from "./planLinks";
import { linkableEmail, loadEmployerAliases, loadTrackedApplications } from "./store";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = PgDatabase<any, any>;

export type RetryDecision = { emailId: number; applicationId: number; confidence: number; flagged: boolean; evidence: string };

export type RetrySummary = {
  // Rejections that were waiting in Review and were looked at again.
  considered: number;
  // How many of those are now linked to an Application (on a dry run: would be).
  linked: number;
  // The Applications they now belong to.
  applicationIds: number[];
  // One line per rejection that left Review (on a dry run: would leave it).
  decisions: RetryDecision[];
};

const DEFAULT_LIMIT = 200;
// Where a rejection or a follow-up about an interview under way is filed.
const RETRIED_CATEGORIES: Category[] = ["Rejection", "Interview", "Reminder", "Assessment", "Screening"];
const FOLLOW_UPS: readonly InterviewEvent[] = ["scheduled", "rescheduled", "reminder", "completed", "cancelled", "no_show", "next_round", "rejected"];
const isInterviewFollowUp = (event: InterviewEvent | null) => event !== null && FOLLOW_UPS.includes(event);

export async function retryReviewedRejections(
  db: Db,
  opts: {
    ownerEmail: string | null;
    // Only rejections received at or after this. The live sync passes a recent window, so the
    // backlog of old rejections is left for a deliberate run of scripts/retry-rejections.mts.
    since?: Date;
    // Only these emails. For a deliberate, narrow run.
    emailIds?: readonly number[];
    limit?: number;
    // Decide, report, write nothing.
    dryRun?: boolean;
  },
): Promise<RetrySummary> {
  const none: RetrySummary = { considered: 0, linked: 0, applicationIds: [], decisions: [] };
  const owner = opts.ownerEmail?.trim().toLowerCase() || null;
  if (opts.emailIds?.length === 0) return none;

  const waiting = await db
    .select({ email: applications })
    .from(reviewItems)
    .innerJoin(applications, eq(applications.id, reviewItems.emailId))
    .where(
      and(
        isNull(reviewItems.resolvedAt),
        eq(applications.linkState, "review"),
        inArray(applications.category, RETRIED_CATEGORIES),
        opts.since ? gte(applications.receivedAt, opts.since) : undefined,
        opts.emailIds ? inArray(applications.id, [...opts.emailIds]) : undefined,
      ),
    )
    // Newest first, so a capped run always sees the rejection that just arrived instead of the
    // same oldest batch every time. planLinks puts them back in time order.
    .orderBy(desc(applications.receivedAt), desc(applications.id))
    .limit(opts.limit ?? DEFAULT_LIMIT);
  const rejections = waiting.map((w) => w.email).filter((e) => kindOf(e) === "rejection" || isInterviewFollowUp(eventOfRow(e)));
  if (rejections.length === 0) return none;

  await loadEmployerAliases(db);
  const stored = await loadTrackedApplications(db);
  const plan = planLinks(rejections.map((e) => linkableEmail(e, owner)), stored);
  // Only "attached" to a stored Application leaves Review: a retry never creates one.
  const decided = plan.results.filter((r) => r.outcome === "attached" && r.applicationId !== null && r.applicationId > 0);
  const decisionOf = (r: (typeof decided)[number]): RetryDecision => ({
    emailId: r.emailId, applicationId: r.applicationId!, confidence: r.confidence, flagged: r.flagged, evidence: r.evidence,
  });
  if (decided.length === 0) return { ...none, considered: rejections.length };
  if (opts.dryRun) {
    return { considered: rejections.length, linked: decided.length, applicationIds: [...new Set(decided.map((r) => r.applicationId!))], decisions: decided.map(decisionOf) };
  }

  const closed = new Set<number>();
  const decisions: RetryDecision[] = [];
  await db.transaction(async (tx) => {
    for (const r of decided) {
      // Still waiting? The owner may have answered it since this run read it. Theirs stands.
      const updated = await tx
        .update(applications)
        .set({
          linkState: "linked",
          jobApplicationId: r.applicationId,
          linkConfidence: r.confidence,
          linkEvidence: `linked on retry: ${r.evidence}`,
          linkFlagged: r.flagged,
        })
        .where(and(eq(applications.id, r.emailId), eq(applications.linkState, "review")))
        .returning({ id: applications.id });
      if (updated.length === 0) continue;
      await tx.update(reviewItems).set({ resolvedAt: new Date() }).where(and(eq(reviewItems.emailId, r.emailId), isNull(reviewItems.resolvedAt)));
      closed.add(r.applicationId!);
      decisions.push(decisionOf(r));
    }
    for (const id of closed) {
      // An Application with no real role takes the one its rejection names, as it would have live.
      const before = stored.find((a) => a.id === id)!;
      const after = plan.apps.find((a) => a.id === id)!;
      if (after.role && usableRole(before.role, before.employer) === null) {
        await tx.update(jobApplications).set({ role: after.role }).where(eq(jobApplications.id, id));
      }
      await rebuild(tx, id);
    }
  });

  return { considered: rejections.length, linked: decisions.length, applicationIds: [...closed], decisions };
}

// Whether a correction you made (merge, split, detach, Review answer, "not the same") or an
// alias you saved is newer than `since`. Either can let a waiting rejection link, so the sync
// retries after one even when it linked no new mail. A missing aliases table counts as no change.
export async function reviewInputsChangedSince(db: Db, since: Date): Promise<boolean> {
  const [correction] = await db.select({ id: linkExamples.id }).from(linkExamples).where(gte(linkExamples.createdAt, since)).limit(1);
  if (correction) return true;
  try {
    const [alias] = await db.select({ id: employerAliases.id }).from(employerAliases).where(gte(employerAliases.createdAt, since)).limit(1);
    return alias !== undefined;
  } catch {
    return false;
  }
}

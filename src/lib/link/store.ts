// Applies the Linker to stored emails. Reads pending emails, runs planLinks, writes the
// result in ONE transaction, so a crash leaves either nothing linked or everything
// linked, never a half-written application.
//
// Idempotency lives in emails.link_state: only rows where it is null are processed, and
// every processed row leaves with a non-null state. Running it twice is a no-op.

import { and, asc, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { applications, employerAliases, jobApplications, reviewItems } from "@/db/schema";
import { STAFFING_CATEGORY } from "@/lib/categories";
import { loadChainEmails } from "@/lib/assessment/store";
import { assessmentSignal } from "@/lib/assessment/signal";
import { planLinks, type LinkableEmail, type TrackedApplication, type WaitingJobDescription } from "./planLinks";
import { kindOf } from "./kindOf";
import { eventOfRow } from "@/lib/interview/events";
import { setOwnerAliases } from "./normalize";
import { MANUAL_STAGE_FLAG, STAGES, movesProcessForward, type Stage } from "./types";
import { timelineOfRows } from "@/lib/interview/rows";

// Any drizzle Postgres database: postgres-js in production, PGlite in tests.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = PgDatabase<any, any>;

export type LinkSummary = { processed: number; created: number; attached: number; review: number; ignored: number };

const DEFAULT_LIMIT = 500;
const ASSESSMENT_HISTORY_DAYS = 120;

// "Name <addr@x.com>" or a bare address, compared case-insensitively.
function addressOf(from: string | null): string {
  const m = from?.match(/<([^<>]+)>/);
  return (m ? m[1] : from ?? "").trim().toLowerCase();
}

// The owner's own employer aliases, from the database. Call before any employer comparison: until
// then only the built-in aliases in normalize.ts apply. Not inside a transaction: on a database
// that has not run migrate:employer-aliases yet the table is missing, and linking carries on
// with the built-in aliases alone rather than failing.
export async function loadEmployerAliases(db: Db): Promise<void> {
  try {
    setOwnerAliases(await db.select({ alias: employerAliases.alias, employer: employerAliases.employer }).from(employerAliases));
  } catch (err) {
    if (!isMissingTable(err)) throw err;
    setOwnerAliases([]);
  }
}

// Postgres "undefined_table". Drizzle wraps the driver's error, so look at its cause too.
function isMissingTable(err: unknown): boolean {
  const code = (e: unknown) => (typeof e === "object" && e !== null && "code" in e ? (e as { code: unknown }).code : undefined);
  const cause = typeof err === "object" && err !== null && "cause" in err ? (err as { cause: unknown }).cause : undefined;
  return code(err) === "42P01" || code(cause) === "42P01";
}

// Every stored application as the Linker sees it, with the Gmail threads of its linked emails.
export async function loadTrackedApplications(db: Db): Promise<TrackedApplication[]> {
  const stored = await db.select().from(jobApplications);
  const threadRows = await db
    .select({ appId: applications.jobApplicationId, threadId: applications.threadId })
    .from(applications)
    .where(and(isNotNull(applications.jobApplicationId), isNotNull(applications.threadId)));
  const threads = new Map<number, Set<string>>();
  for (const t of threadRows) {
    if (t.appId === null || t.threadId === null) continue;
    (threads.get(t.appId) ?? threads.set(t.appId, new Set()).get(t.appId)!).add(t.threadId);
  }

  return stored.map((a) => ({
    id: a.id,
    employer: a.employer,
    role: a.role,
    stage: (STAGES as readonly string[]).includes(a.stage) ? (a.stage as Stage) : "Applied",
    rejected: a.status === "rejected",
    appliedAt: a.appliedAt,
    firstSeenAt: a.firstSeenAt,
    threadIds: [...(threads.get(a.id) ?? [])],
    via: a.via,
    round: a.interviewRound,
    flags: a.flags,
    lastActivityAt: a.lastActivityAt,
  }));
}

// A stored email as the Linker sees it. `owner` is the lower-cased owner address, or null.
export function linkableEmail(r: typeof applications.$inferSelect, owner: string | null): LinkableEmail {
  const kind = kindOf(r);
  return {
    emailId: r.id,
    threadId: r.threadId,
    // Only what the classifier read. `company` is a display name with a sender fallback.
    employer: r.employer,
    role: r.role,
    via: r.via,
    kind,
    fromMe: owner !== null && addressOf(r.fromEmail) === owner,
    receivedAt: r.receivedAt,
    round: r.interviewRound,
    assessment: kind === "assessment" ? assessmentSignal(r) : null,
    interviewEvent: eventOfRow({ ...r, fromMe: owner !== null && addressOf(r.fromEmail) === owner }),
  };
}

export async function linkPendingEmails(
  db: Db,
  opts: {
    ownerEmail: string | null;
    limit?: number;
    // Restrict to these Gmail message ids. The live sync passes the emails it just stored,
    // so unlinked history is never swept up by it; the history script passes none.
    messageIds?: readonly string[];
    // Only mail received at or after this. The history script passes now-60d.
    since?: Date;
    // Only emails whose employer/role extraction has run (extracted_at set). The live sync
    // uses this so un-extracted history, whose company is a sender-based guess, is never
    // linked from that guess and left to flood Review.
    requireExtracted?: boolean;
  },
): Promise<LinkSummary> {
  const summary: LinkSummary = { processed: 0, created: 0, attached: 0, review: 0, ignored: 0 };
  const owner = opts.ownerEmail?.trim().toLowerCase() || null;

  if (opts.messageIds?.length === 0) return summary;

  const pending = await db
    .select()
    .from(applications)
    .where(
      and(
        isNull(applications.linkState),
        opts.messageIds ? inArray(applications.gmailMessageId, [...opts.messageIds]) : undefined,
        opts.since ? gte(applications.receivedAt, opts.since) : undefined,
        opts.requireExtracted ? isNotNull(applications.extractedAt) : undefined,
      ),
    )
    .orderBy(asc(applications.receivedAt), asc(applications.id))
    .limit(opts.limit ?? DEFAULT_LIMIT);
  if (pending.length === 0) return summary;

  await loadEmployerAliases(db);
  const existing = await loadTrackedApplications(db);
  const emails = pending.map((r) => linkableEmail(r, owner));

  // Job descriptions stored earlier wait, unlinked, for their thread to become an Application.
  // Only threads where something is moving forward in this batch can adopt them.
  const forwardThreads = [...new Set(emails.filter(movesProcessForward).flatMap((e) => (e.threadId ? [e.threadId] : [])))];
  const waiting: WaitingJobDescription[] = forwardThreads.length
    ? (
        await db
          .select({ emailId: applications.id, threadId: applications.threadId, receivedAt: applications.receivedAt })
          .from(applications)
          .where(
            and(
              eq(applications.linkState, "ignored"),
              eq(applications.category, STAFFING_CATEGORY),
              isNull(applications.jobApplicationId),
              inArray(applications.threadId, forwardThreads),
            ),
          )
      ).flatMap((r) => (r.threadId ? [{ emailId: r.emailId, threadId: r.threadId, receivedAt: r.receivedAt }] : []))
    : [];

  // Assessment mail already linked, so a reminder here can find the invite it follows. A test's
  // chain runs for weeks, not months (FOLLOW_UP_DAYS in group.ts), so 120 days before the oldest
  // pending email is plenty.
  const pendingIds = new Set(pending.map((r) => r.id));
  const assessmentHistory = emails.some((e) => e.kind === "assessment")
    ? (await loadChainEmails(db, { ownerEmail: owner, since: new Date(pending[0].receivedAt.getTime() - ASSESSMENT_HISTORY_DAYS * 86_400_000) })).filter(
        (e) => !pendingIds.has(e.emailId),
      )
    : [];

  const plan = planLinks(emails, existing, waiting, assessmentHistory);

  try {
    await writePlan(db, plan, pendingIds, summary, owner);
  } catch (err) {
    // Another run linked some of these emails first. Its transaction holds the result,
    // and this one rolled back whole, so nothing is duplicated and nothing is half written.
    if (err instanceof LinkedElsewhereError) return { processed: 0, created: 0, attached: 0, review: 0, ignored: 0 };
    throw err;
  }

  return summary;
}

// Two runs can read the same pending rows: the live sync and scripts/link-history.mts have
// no shared lock. Every update below therefore also checks that the row is still in the
// state this run read it in, and a row that is not makes the whole transaction roll back.
class LinkedElsewhereError extends Error {}

async function writePlan(db: Db, plan: ReturnType<typeof planLinks>, pendingIds: ReadonlySet<number>, summary: LinkSummary, owner: string | null) {
  await db.transaction(async (tx) => {
    // New applications first, so emails can point at real ids.
    const realId = new Map<number, number>();
    for (const app of plan.apps.filter((a) => a.id < 0)) {
      const [row] = await tx
        .insert(jobApplications)
        .values({
          employer: app.employer,
          role: app.role,
          via: app.via,
          stage: app.stage,
          interviewRound: app.round,
          status: app.rejected ? "rejected" : "open",
          flags: app.flags,
          appliedAt: app.appliedAt,
          firstSeenAt: app.firstSeenAt,
          lastActivityAt: app.lastActivityAt,
        })
        .returning({ id: jobApplications.id });
      realId.set(app.id, row.id);
    }

    for (const app of plan.apps.filter((a) => a.id > 0 && plan.touched.has(a.id))) {
      await tx
        .update(jobApplications)
        .set({
          role: app.role,
          via: app.via,
          stage: app.stage,
          interviewRound: app.round,
          status: app.rejected ? "rejected" : "open",
          flags: app.flags,
          appliedAt: app.appliedAt,
          firstSeenAt: app.firstSeenAt,
          lastActivityAt: app.lastActivityAt,
        })
        .where(eq(jobApplications.id, app.id));
    }

    for (const r of plan.results) {
      const state = r.outcome === "created" || r.outcome === "attached" ? "linked" : r.outcome === "review" ? "review" : "ignored";
      const applicationId = r.applicationId === null ? null : r.applicationId < 0 ? realId.get(r.applicationId)! : r.applicationId;
      // A pending email still has no link state. An adopted job description is still
      // ignored and still belongs to no Application.
      const isUnchanged = pendingIds.has(r.emailId)
        ? isNull(applications.linkState)
        : and(eq(applications.linkState, "ignored"), isNull(applications.jobApplicationId));
      const updated = await tx
        .update(applications)
        .set({
          linkState: state,
          jobApplicationId: applicationId,
          linkConfidence: r.confidence,
          linkEvidence: r.evidence,
          linkFlagged: r.flagged,
        })
        .where(and(eq(applications.id, r.emailId), isUnchanged))
        .returning({ id: applications.id });
      if (updated.length === 0) throw new LinkedElsewhereError(`email ${r.emailId} was linked by another run`);
      if (r.outcome === "review") {
        await tx
          .insert(reviewItems)
          .values({
            emailId: r.emailId,
            confidence: r.confidence,
            evidence: r.evidence,
            // Candidates may be applications created earlier in this same plan, still
            // carrying temporary negative ids.
            candidates: r.candidates.map((c) => ({ ...c, applicationId: c.applicationId < 0 ? realId.get(c.applicationId)! : c.applicationId })),
          })
          .onConflictDoNothing({ target: reviewItems.emailId });
      }
      summary.processed++;
      if (r.outcome === "created") summary.created++;
      else if (r.outcome === "attached") summary.attached++;
      else if (r.outcome === "review") summary.review++;
      else summary.ignored++;
    }

    const changed = [...plan.touched].map((id) => (id < 0 ? realId.get(id)! : id));
    await refreshInterviewRounds(tx, changed, owner);
  });
}

// The round on an application is the number of its interviews (src/lib/interview/timeline.ts),
// counted over every email it now holds. planLinks only sees the emails of one batch, so a
// reminder in this batch cannot tell from there whether the invitation it follows was round 1 or 2.
// A manually set stage keeps its round.
export async function refreshInterviewRounds(tx: Db, appIds: readonly number[], owner: string | null): Promise<void> {
  if (appIds.length === 0) return;
  const rows = await tx
    .select()
    .from(applications)
    .where(and(inArray(applications.jobApplicationId, [...appIds]), eq(applications.linkState, "linked")));
  const byApp = new Map<number, (typeof rows)[number][]>();
  for (const r of rows) (byApp.get(r.jobApplicationId!) ?? byApp.set(r.jobApplicationId!, []).get(r.jobApplicationId!)!).push(r);
  const apps = await tx.select({ id: jobApplications.id, flags: jobApplications.flags, interviewRound: jobApplications.interviewRound }).from(jobApplications).where(inArray(jobApplications.id, [...appIds]));
  for (const app of apps) {
    if (app.flags.includes(MANUAL_STAGE_FLAG)) continue;
    const round = timelineOfRows(byApp.get(app.id) ?? [], owner).currentRound;
    if (round !== app.interviewRound) await tx.update(jobApplications).set({ interviewRound: round }).where(eq(jobApplications.id, app.id));
  }
}

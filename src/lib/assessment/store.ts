// Reads assessment-chain emails from the database. Read-only: assessments are derived from the
// emails every time (see group.ts), so there is nothing of theirs to write or to drift.

import { and, gte, inArray, or, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { applications, jobApplications } from "@/db/schema";
import { kindOf } from "@/lib/link/kindOf";
import { withoutNonNames } from "@/lib/link/normalize";
import { countAssessments, groupAssessments, type AppForAssessment, type AssessmentCounts, type ChainEmail } from "./group";
import { assessmentSignal, VENDORS } from "./signal";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = PgDatabase<any, any>;

// Assessment and Reminder mail is read whole. Applied and Interview mail only from a test platform:
// those categories are large and nothing else in them is part of a chain (kindOf decides the rest).
const READ_WHOLE = ["Assessment", "Reminder"];
const READ_FROM_VENDOR = ["Applied", "Interview"];
const VENDOR_SENDER = `[@.](${VENDORS.map((v) => v.domain.replace(/\./g, "\\.")).join("|")})>?\\s*$`;

const addressOf = (from: string | null) => (from?.match(/<([^<>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

export async function loadChainEmails(db: Db, opts: { ownerEmail: string | null; since?: Date }): Promise<ChainEmail[]> {
  const owner = opts.ownerEmail?.trim().toLowerCase() || null;
  const rows = await db
    .select({
      id: applications.id,
      threadId: applications.threadId,
      category: applications.category,
      subject: applications.subject,
      body: applications.body,
      fromEmail: applications.fromEmail,
      receivedAt: applications.receivedAt,
      employer: applications.employer,
      role: applications.role,
      linkState: applications.linkState,
      jobApplicationId: applications.jobApplicationId,
    })
    .from(applications)
    .where(
      and(
        or(
          inArray(applications.category, READ_WHOLE),
          and(inArray(applications.category, READ_FROM_VENDOR), sql`lower(${applications.fromEmail}) ~ ${VENDOR_SENDER}`),
        ),
        opts.since ? gte(applications.receivedAt, opts.since) : undefined,
      ),
    );

  const out: ChainEmail[] = [];
  for (const r of rows) {
    if (kindOf(r) !== "assessment") continue;
    const signal = assessmentSignal(r);
    if (!signal) continue;
    const clean = withoutNonNames({ employer: r.employer, role: r.role });
    out.push({
      emailId: r.id,
      threadId: r.threadId,
      receivedAt: r.receivedAt,
      fromMe: owner !== null && addressOf(r.fromEmail) === owner,
      employer: clean.employer,
      role: clean.role,
      applicationId: r.linkState === "linked" ? r.jobApplicationId : null,
      signal,
    });
  }
  return out;
}

export async function loadAppsForAssessment(db: Db): Promise<(AppForAssessment & { stage: string })[]> {
  const rows = await db
    .select({ id: jobApplications.id, employer: jobApplications.employer, role: jobApplications.role, status: jobApplications.status, firstSeenAt: jobApplications.firstSeenAt, stage: jobApplications.stage })
    .from(jobApplications);
  return rows.map((a) => ({ id: a.id, employer: a.employer, role: a.role, rejected: a.status === "rejected", firstSeenAt: a.firstSeenAt, stage: a.stage }));
}

// The numbers on the Inbox's Assessment card: distinct tests, not emails.
export async function loadAssessmentCounts(db: Db, ownerEmail: string | null): Promise<AssessmentCounts> {
  const chain = await loadChainEmails(db, { ownerEmail });
  const apps = await loadAppsForAssessment(db);
  const { assessments } = groupAssessments(chain, apps);
  return countAssessments(assessments, new Set(apps.filter((a) => a.rejected).map((a) => a.id)));
}

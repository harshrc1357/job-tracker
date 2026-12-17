// The Inbox's interview figures, read from the database.

import { inArray, sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { applications } from "@/db/schema";
import { countableEmail } from "./rows";
import { interviewStats, type InterviewStats } from "./timeline";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = PgDatabase<any, any>;

// Offer and Verification mail never carries an interview event (events.ts).
const CAN_CARRY = ["Interview", "Rejection", "Reminder", "Screening", "Assessment", "Applied", "Staffing/recruiter"];

export async function loadInterviewStats(db: Db, ownerEmail: string | null): Promise<InterviewStats> {
  const owner = ownerEmail?.trim().toLowerCase() || null;
  const rows = await db
    .select({
      id: applications.id,
      category: applications.category,
      subject: applications.subject,
      // Only an unlabelled row is read by the rules, so only it needs its body.
      body: sql<string | null>`case when ${applications.interviewEvent} is null then ${applications.body} end`,
      fromEmail: applications.fromEmail,
      receivedAt: applications.receivedAt,
      threadId: applications.threadId,
      interviewRound: applications.interviewRound,
      interviewEvent: applications.interviewEvent,
      reminderDueAt: applications.reminderDueAt,
      jobApplicationId: applications.jobApplicationId,
      linkState: applications.linkState,
    })
    .from(applications)
    .where(inArray(applications.category, CAN_CARRY));
  return interviewStats(rows.map((r) => countableEmail(r, owner)));
}

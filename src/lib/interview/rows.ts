// Stored email rows into timeline input. Shared by the Linker's store, the rebuild after an
// override and the Inbox counts, so all three read an email's interview the same way.

import { kindOf } from "@/lib/link/kindOf";
import { eventOfRow } from "./events";
import { interviewTimeline, type CountableEmail, type InterviewTimeline } from "./timeline";

export type InterviewRow = {
  id: number;
  category: string;
  subject: string | null;
  body?: string | null;
  fromEmail: string | null;
  receivedAt: Date;
  threadId: string | null;
  interviewRound: number | null;
  interviewEvent?: string | null;
  // The time the sync extracted from the email: for interview mail, when the interview is.
  reminderDueAt?: Date | null;
  jobApplicationId: number | null;
  linkState: string | null;
};

const addressOf = (from: string | null) => (from?.match(/<([^<>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

// `owner` is the lower-cased owner address, or null.
export function countableEmail(row: InterviewRow, owner: string | null): CountableEmail {
  return {
    id: row.id,
    receivedAt: row.receivedAt,
    threadId: row.threadId,
    // A job alert or a survey is about no application of his, whatever it says (kindOf).
    event: kindOf(row) === "marketing" ? null : eventOfRow({ ...row, fromMe: owner !== null && addressOf(row.fromEmail) === owner }),
    statedRound: row.interviewRound,
    scheduledFor: row.reminderDueAt ?? null,
    category: row.category,
    // Only a confirmed link groups mail under an application.
    applicationId: row.linkState === "linked" ? row.jobApplicationId : null,
  };
}

export const timelineOfRows = (rows: readonly InterviewRow[], owner: string | null): InterviewTimeline =>
  interviewTimeline(rows.map((r) => countableEmail(r, owner)));

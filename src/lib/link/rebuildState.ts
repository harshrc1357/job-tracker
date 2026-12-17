// What an application's stage, round, status, flags and dates are, given every email linked to
// it. Pure, so the rebuild after an override and a bulk recount (the interview backfill) compute
// it from one copy.

import { assessmentSignal, STARTING_EVENTS } from "@/lib/assessment/signal";
import { eventOfRow } from "@/lib/interview/events";
import { timelineOfRows, type InterviewRow } from "@/lib/interview/rows";
import { kindOf } from "./kindOf";
import { nextState } from "./nextState";
import { MANUAL_STAGE_FLAG, type ApplicationState } from "./types";

export type RebuildEmail = InterviewRow & { receivedAt: Date };
export type RebuildApp = { stage: string; interviewRound: number; status: string; flags: string[] };

export type RebuiltApplication = {
  stage: string;
  interviewRound: number;
  status: string;
  flags: string[];
  appliedAt: Date | null;
  firstSeenAt: Date;
  lastActivityAt: Date;
};

const addressOf = (from: string | null) => (from?.match(/<([^<>]+)>/)?.[1] ?? from ?? "").trim().toLowerCase();

// `emails` must be non-empty. `owner` is the lower-cased owner address, or null.
export function rebuildState(emails: readonly RebuildEmail[], app: RebuildApp, owner: string | null): RebuiltApplication {
  const ordered = [...emails].sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.id - b.id);
  let state: ApplicationState = { stage: "Applied", round: 0, status: "open", flags: [] };
  let appliedAt: Date | null = null;
  for (const e of ordered) {
    const kind = kindOf(e);
    if (kind === "applied" && !appliedAt) appliedAt = e.receivedAt;
    if (owner && addressOf(e.fromEmail) === owner) continue;
    // A reminder or submission for a test already under way never reopens a rejected application.
    const signal = kind === "assessment" ? assessmentSignal({ ...e, body: e.body ?? null }) : null;
    state = nextState(state, { kind, round: e.interviewRound, interviewEvent: eventOfRow(e), reopens: !signal || STARTING_EVENTS.includes(signal.event) });
  }
  // The round is counted from the interviews themselves, not from the last email's number.
  const round = timelineOfRows(ordered, owner).currentRound;
  const manual = app.flags.includes(MANUAL_STAGE_FLAG);
  return {
    stage: manual ? app.stage : state.stage,
    interviewRound: manual ? app.interviewRound : round,
    status: manual ? app.status : state.status,
    flags: manual ? app.flags : state.flags,
    appliedAt,
    firstSeenAt: ordered[0].receivedAt,
    lastActivityAt: ordered[ordered.length - 1].receivedAt,
  };
}

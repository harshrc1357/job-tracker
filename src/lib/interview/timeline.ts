// Turns the emails of one application into its interviews. This is the one place an interview
// is counted: the round shown on a card, the number at the top of the Inbox, and (later) the
// per-round view on Pipeline all come from here, so they cannot disagree.
//
// One interview (a "round") collects every email about it: the invitation, the booking, the
// calendar acceptance, the reminders, a reschedule, the thank-you, the completion notice.
//
// What tells two interviews apart, strongest first:
//   1. the time it takes place (reminder_due_at, extracted from the booking at sync time). Two
//      bookings for the same time are one interview; two different times are two, even when the
//      ATS sent both confirmations in the same minute. And once that time has passed, the
//      interview took place: the next invitation is a new round.
//   2. a stated round number, or "next round" wording.
//   3. without either: a fresh invitation for a round not yet done with, in the same Gmail
//      thread or within two weeks, is that same round offered again.

import type { InterviewEvent } from "./events";

export type TimelineEmail = {
  id: number;
  receivedAt: Date;
  threadId: string | null;
  // The stored interview_event; null for mail that is not about an interview.
  event: InterviewEvent | null;
  // The round number the email states, if any.
  statedRound: number | null;
  // When the interview it is about takes place, if the email says (reminder_due_at). Optional:
  // callers that predate it leave it out.
  scheduledFor?: Date | null;
  // The email's category. A rejection after a round closes the process even when its own
  // wording never mentions the interview.
  category: string;
};

export type RoundStatus = "invited" | "scheduled" | "completed" | "cancelled" | "missed";

export type InterviewRound = {
  // 1-based, in the order the interviews take place. A stated round number wins.
  number: number;
  status: RoundStatus;
  // When it takes place, once a booking said so.
  scheduledFor: Date | null;
  // Every email about this round, in the order they arrived.
  emailIds: number[];
  threadIds: string[];
  startedAt: Date;
  lastActivityAt: Date;
  // How many times it was moved.
  reschedules: number;
};

export type InterviewTimeline = {
  rounds: InterviewRound[];
  // Rounds that took place or are still ahead. Cancelled and missed ones are not interviews had.
  count: number;
  // The highest round number among those counted; 0 with none.
  currentRound: number;
  // The process ended in a rejection after at least one counted round.
  rejectedAfterInterview: boolean;
  // Interview emails that belong to no round: a cancellation or reminder with nothing before it
  // and nothing to attach to. Kept so a view can still show them.
  orphanEmailIds: number[];
};

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
// A second invitation this soon after the first, for a round not yet done, is the same round:
// a booking confirmation, a calendar invitation, a nudge written as a fresh invite.
const SAME_ROUND_DAYS = 14;
// Two bookings this close in time are the same interview (time zones, a calendar's rounding).
const SAME_TIME_MS = 90 * 60_000;

const counts = (r: InterviewRound) => r.status !== "cancelled" && r.status !== "missed";
const isOpen = (r: InterviewRound) => r.status === "invited" || r.status === "scheduled";
const sameTime = (a: Date | null, b: Date | null) => !!a && !!b && Math.abs(a.getTime() - b.getTime()) <= SAME_TIME_MS;

export function interviewTimeline(emails: readonly TimelineEmail[]): InterviewTimeline {
  const ordered = [...emails].sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime() || a.id - b.id);
  const rounds: InterviewRound[] = [];
  const orphanEmailIds: number[] = [];
  let rejectedAfterInterview = false;

  const latest = () => rounds[rounds.length - 1] as InterviewRound | undefined;
  const nextNumber = () => Math.max(0, ...rounds.map((r) => r.number)) + 1;
  const openRounds = () => rounds.filter(isOpen);

  const add = (round: InterviewRound, e: TimelineEmail) => {
    if (round.emailIds.includes(e.id)) return;
    round.emailIds.push(e.id);
    if (e.threadId && !round.threadIds.includes(e.threadId)) round.threadIds.push(e.threadId);
    if (e.receivedAt.getTime() > round.lastActivityAt.getTime()) round.lastActivityAt = e.receivedAt;
  };

  const open = (e: TimelineEmail, number: number, status: RoundStatus): InterviewRound => {
    const round: InterviewRound = {
      number,
      status,
      // Only a booking states when an interview is. The date on an invitation is a deadline to
      // book or to take a recorded interview by.
      scheduledFor: status === "scheduled" ? e.scheduledFor ?? null : null,
      emailIds: [],
      threadIds: [],
      startedAt: e.receivedAt,
      lastActivityAt: e.receivedAt,
      reschedules: 0,
    };
    rounds.push(round);
    add(round, e);
    return round;
  };

  // A booked interview whose time has passed took place, unless mail said otherwise.
  const settle = (now: Date) => {
    for (const r of rounds) {
      if (r.status === "scheduled" && r.scheduledFor && r.scheduledFor.getTime() + HOUR_MS <= now.getTime()) r.status = "completed";
    }
  };

  // The round a follow-up (reminder, reschedule, completion) is about. One that names a time
  // goes to the round booked for it; otherwise the open round that comes up next, or the newest
  // open one. If every round is done, the newest one, provided it is recent.
  const current = (e: TimelineEmail): InterviewRound | undefined => {
    const when = e.scheduledFor ?? null;
    const atTime = when ? rounds.find((r) => sameTime(r.scheduledFor, when)) : undefined;
    if (atTime) return atTime;
    const live = openRounds();
    const upcoming = live
      .filter((r) => r.scheduledFor && r.scheduledFor.getTime() >= e.receivedAt.getTime())
      .sort((a, b) => a.scheduledFor!.getTime() - b.scheduledFor!.getTime())[0];
    if (upcoming) return upcoming;
    if (live.length) return live[live.length - 1];
    const last = latest();
    if (last && e.receivedAt.getTime() - last.lastActivityAt.getTime() <= SAME_ROUND_DAYS * DAY_MS) return last;
    return undefined;
  };

  // A fresh invitation or booking: the round it belongs to, or a new one.
  const roundFor = (e: TimelineEmail, status: RoundStatus): InterviewRound => {
    const when = status === "scheduled" ? e.scheduledFor ?? null : null;
    if (e.statedRound !== null) {
      const stated = rounds.find((r) => r.number === e.statedRound);
      if (stated) return stated;
      return open(e, e.statedRound, status);
    }
    if (when) {
      const atTime = rounds.find((r) => sameTime(r.scheduledFor, when));
      if (atTime) return atTime;
    }
    const last = latest();
    if (last) {
      const sameThread = !!e.threadId && last.threadIds.includes(e.threadId);
      const recent = e.receivedAt.getTime() - last.lastActivityAt.getTime() <= SAME_ROUND_DAYS * DAY_MS;
      // Booked for another time than the round already has: another interview.
      const otherTime = !!when && !!last.scheduledFor && !sameTime(when, last.scheduledFor);
      // A booking arriving for a round that is still only an invitation is that round being booked.
      if (isOpen(last) && !otherTime && (sameThread || recent)) {
        // A second invitation in a new thread, once the round was already booked, is the next one.
        if (!(status === "invited" && last.status === "scheduled" && !sameThread)) return last;
      }
      // Called off and then offered again: the same interview, rebooked.
      if (last.status === "cancelled" && (sameThread || recent)) {
        last.status = status;
        last.reschedules++;
        return last;
      }
    }
    return open(e, nextNumber(), status);
  };

  for (const e of ordered) {
    settle(e.receivedAt);

    // A cancellation filed as Rejection called off a meeting, not the application.
    if ((e.category === "Rejection" && e.event !== "cancelled") || e.event === "rejected") {
      if (rounds.some(counts)) rejectedAfterInterview = true;
      else if (e.event === "rejected") orphanEmailIds.push(e.id);
      // Attach it to the round it ends, so the round view can show the outcome.
      const last = latest();
      if (last && e.event === "rejected") add(last, e);
      continue;
    }
    if (!e.event) continue;

    switch (e.event) {
      case "invite": {
        add(roundFor(e, "invited"), e);
        break;
      }
      case "scheduled": {
        const round = roundFor(e, "scheduled");
        add(round, e);
        if (round.status === "invited") round.status = "scheduled";
        if (e.scheduledFor && !round.scheduledFor) round.scheduledFor = e.scheduledFor;
        break;
      }
      case "outline": {
        // A description of the process is no interview by itself. It belongs with one under way.
        const round = current(e);
        if (round) add(round, e);
        else orphanEmailIds.push(e.id);
        break;
      }
      case "next_round": {
        if (e.statedRound !== null) {
          add(roundFor(e, "invited"), e);
          break;
        }
        const last = latest();
        // The same announcement again, or its booking link, within a day.
        if (last && isOpen(last) && e.receivedAt.getTime() - last.startedAt.getTime() <= DAY_MS && last.number > 1) {
          add(last, e);
          break;
        }
        // Moving to the next round means the open one took place.
        if (last && isOpen(last)) last.status = "completed";
        // A "next round" with nothing before it still means a round 1 happened somewhere.
        open(e, Math.max(nextNumber(), 2), "invited");
        break;
      }
      case "rescheduled": {
        const round = current(e) ?? open(e, nextNumber(), "scheduled");
        add(round, e);
        round.status = "scheduled";
        round.reschedules++;
        if (e.scheduledFor) round.scheduledFor = e.scheduledFor;
        break;
      }
      case "reminder": {
        // A reminder for an interview whose invitation never reached us still proves the interview.
        add(current(e) ?? open(e, nextNumber(), "invited"), e);
        break;
      }
      case "completed": {
        const round = current(e) ?? open(e, nextNumber(), "completed");
        add(round, e);
        round.status = "completed";
        break;
      }
      case "cancelled": {
        const live = current(e);
        if (live && isOpen(live)) {
          add(live, e);
          live.status = "cancelled";
        } else orphanEmailIds.push(e.id);
        break;
      }
      case "no_show": {
        const live = current(e);
        if (live) {
          add(live, e);
          live.status = "missed";
        } else orphanEmailIds.push(e.id);
        break;
      }
      case "followup": {
        // His own mail never starts an interview.
        const last = current(e) ?? latest();
        if (last) add(last, e);
        else orphanEmailIds.push(e.id);
        break;
      }
    }
  }

  // Number the rounds in the order the interviews take place, unless the mail numbered them.
  if (!ordered.some((e) => e.statedRound !== null)) {
    const when = (r: InterviewRound) => (r.scheduledFor ?? r.startedAt).getTime();
    [...rounds].sort((a, b) => when(a) - when(b)).forEach((r, i) => (r.number = i + 1));
    rounds.sort((a, b) => a.number - b.number);
  }

  const counted = rounds.filter(counts);
  return {
    rounds,
    count: counted.length,
    currentRound: Math.max(0, ...counted.map((r) => r.number)),
    rejectedAfterInterview,
    orphanEmailIds,
  };
}

// The Inbox's interview figures, over every stored email. Linked mail is grouped by its
// application; mail the Linker has not placed is grouped by its Gmail thread, so an unlinked
// interview still counts once rather than once per email.
export type CountableEmail = TimelineEmail & { applicationId: number | null };

export type InterviewStats = {
  // Interviews had or ahead, across every application.
  interviews: number;
  // Applications (or unplaced threads) with at least one.
  processes: number;
  completed: number;
  cancelled: number;
  rejectedAfterInterview: number;
};

export function interviewStats(emails: readonly CountableEmail[]): InterviewStats {
  const groups = new Map<string, CountableEmail[]>();
  for (const e of emails) {
    const key = e.applicationId !== null ? `app:${e.applicationId}` : e.threadId ? `thread:${e.threadId}` : `email:${e.id}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(e);
  }
  const stats: InterviewStats = { interviews: 0, processes: 0, completed: 0, cancelled: 0, rejectedAfterInterview: 0 };
  for (const group of groups.values()) {
    const t = interviewTimeline(group);
    stats.interviews += t.count;
    if (t.count > 0) stats.processes++;
    stats.completed += t.rounds.filter((r) => r.status === "completed").length;
    stats.cancelled += t.rounds.filter((r) => r.status === "cancelled").length;
    if (t.rejectedAfterInterview) stats.rejectedAfterInterview++;
  }
  return stats;
}

import { describe, expect, test } from "vitest";
import type { InterviewEvent } from "./events";
import { interviewStats, interviewTimeline, type CountableEmail, type TimelineEmail } from "./timeline";

let n = 0;
const at = (day: number, hour = 12) => new Date(Date.UTC(2026, 8, day, hour));
function mail(day: number, event: InterviewEvent | null, over: Partial<TimelineEmail> = {}): TimelineEmail {
  n++;
  return { id: n, receivedAt: at(day), threadId: `t${n}`, event, statedRound: null, category: "Interview", scheduledFor: null, ...over };
}

describe("interviewTimeline", () => {
  test("an invitation, its booking, the reminders and a thank-you are ONE interview", () => {
    const t = interviewTimeline([
      mail(1, "invite", { threadId: "a" }),
      mail(1, "followup", { threadId: "a" }),
      mail(2, "scheduled", { scheduledFor: at(5) }),
      mail(4, "reminder", { category: "Reminder" }),
      mail(4, "reminder", { category: "Reminder" }),
      mail(6, "followup", { threadId: "a" }),
    ]);
    expect(t.count).toBe(1);
    expect(t.rounds[0]).toMatchObject({ number: 1, status: "completed" });
    expect(t.rounds[0].emailIds).toHaveLength(6);
  });

  test("two bookings for different times are two interviews, even when sent the same minute", () => {
    const t = interviewTimeline([
      mail(1, "invite"),
      mail(2, "scheduled", { scheduledFor: at(10) }),
      mail(2, "scheduled", { scheduledFor: at(6) }),
    ]);
    expect(t.count).toBe(2);
    // Numbered in the order they take place.
    expect(t.rounds.map((r) => r.scheduledFor?.getUTCDate())).toEqual([6, 10]);
  });

  test("the same booking confirmed twice (ATS mail and a calendar acceptance) is one interview", () => {
    const t = interviewTimeline([mail(2, "scheduled", { scheduledFor: at(6, 15) }), mail(2, "scheduled", { scheduledFor: at(6, 16) })]);
    expect(t.count).toBe(1);
  });

  test("a new invitation after the booked time has passed is the next round", () => {
    const t = interviewTimeline([
      mail(1, "invite"),
      mail(2, "scheduled", { scheduledFor: at(3) }),
      mail(4, "invite"),
      mail(5, "scheduled", { scheduledFor: at(8) }),
    ]);
    expect(t.count).toBe(2);
    expect(t.rounds[0].status).toBe("completed");
    expect(t.currentRound).toBe(2);
  });

  test("a deadline on an invitation is not an interview time", () => {
    const t = interviewTimeline([mail(1, "invite", { scheduledFor: at(3) }), mail(2, "invite", { scheduledFor: at(5) })]);
    expect(t.count).toBe(1);
  });

  test("a reminder goes to the booking it is about", () => {
    const t = interviewTimeline([
      mail(1, "scheduled", { scheduledFor: at(10) }),
      mail(1, "scheduled", { scheduledFor: at(5) }),
      mail(4, "reminder", { scheduledFor: at(5) }),
    ]);
    const forFifth = t.rounds.find((r) => r.scheduledFor?.getUTCDate() === 5)!;
    expect(forFifth.emailIds).toHaveLength(2);
  });

  test("a reschedule moves the round; it is not a second interview", () => {
    const t = interviewTimeline([mail(1, "scheduled", { scheduledFor: at(5) }), mail(3, "rescheduled", { scheduledFor: at(7) })]);
    expect(t.count).toBe(1);
    expect(t.rounds[0]).toMatchObject({ reschedules: 1 });
    expect(t.rounds[0].scheduledFor?.getUTCDate()).toBe(7);
  });

  test("a cancelled interview is not counted, and a later rebooking revives it", () => {
    const cancelled = interviewTimeline([mail(1, "scheduled", { scheduledFor: at(5) }), mail(2, "cancelled", { category: "Rejection" })]);
    expect(cancelled.count).toBe(0);
    expect(cancelled.rounds[0].status).toBe("cancelled");
    const rebooked = interviewTimeline([mail(1, "scheduled", { scheduledFor: at(5), threadId: "x" }), mail(2, "cancelled", { threadId: "x" }), mail(3, "invite", { threadId: "x" })]);
    expect(rebooked.count).toBe(1);
  });

  test("'next round' opens a further round and closes the open one", () => {
    const t = interviewTimeline([mail(1, "invite"), mail(9, "next_round"), mail(10, "scheduled", { scheduledFor: at(14) })]);
    expect(t.count).toBe(2);
    expect(t.rounds.map((r) => r.status)).toEqual(["completed", "scheduled"]);
  });

  test("a stated round number wins", () => {
    const t = interviewTimeline([mail(1, "invite", { statedRound: 2 })]);
    expect(t.currentRound).toBe(2);
    expect(t.count).toBe(1);
  });

  test("a reminder or completion with no invitation before it still proves an interview", () => {
    expect(interviewTimeline([mail(1, "reminder")]).count).toBe(1);
    expect(interviewTimeline([mail(1, "completed")]).rounds[0].status).toBe("completed");
  });

  test("his own mail and a process outline never start an interview", () => {
    const t = interviewTimeline([mail(1, "followup"), mail(2, "outline")]);
    expect(t.count).toBe(0);
    expect(t.orphanEmailIds).toHaveLength(2);
  });

  test("a rejection after a round marks the process as rejected after interviewing", () => {
    expect(interviewTimeline([mail(1, "invite"), mail(9, null, { category: "Rejection" })]).rejectedAfterInterview).toBe(true);
    expect(interviewTimeline([mail(9, null, { category: "Rejection" })]).rejectedAfterInterview).toBe(false);
  });
});

describe("interviewStats", () => {
  const c = (e: TimelineEmail, applicationId: number | null): CountableEmail => ({ ...e, applicationId });

  test("counts interviews, not emails, and groups unlinked mail by thread", () => {
    const stats = interviewStats([
      c(mail(1, "invite"), 1),
      c(mail(2, "scheduled", { scheduledFor: at(4) }), 1),
      c(mail(3, "reminder"), 1),
      c(mail(5, "invite", { threadId: "loose" }), null),
      c(mail(6, "reminder", { threadId: "loose" }), null),
      c(mail(7, null, { category: "Applied" }), 2),
    ]);
    expect(stats).toMatchObject({ interviews: 2, processes: 2 });
  });
});

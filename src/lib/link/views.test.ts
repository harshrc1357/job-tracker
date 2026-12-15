import { describe, expect, test } from "vitest";
import { ARCHIVE_AFTER_DAYS, applicationCounts, daysQuiet, filterApplications, isArchived, isGhosted, isStale, pipelineApps, pipelineCounts, pipelineSections, stepperStates, type AppRow } from "./views";

const NOW = new Date("2026-10-13T12:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);

let id = 0;
const row = (over: Partial<AppRow> = {}): AppRow => ({
  id: ++id,
  employer: "Alderwood",
  role: "Data Scientist",
  stage: "Applied",
  rejected: false,
  interviewRound: 0,
  flags: [],
  appliedAt: daysAgo(10),
  lastActivityAt: daysAgo(10),
  emailCount: 1,
  needsReview: false,
  ...over,
});

describe("Pipeline: a card only once it moves past Applied", () => {
  const apps = [
    row({ stage: "Applied" }),
    row({ stage: "Applied", rejected: true }),
    row({ stage: "Assessment" }),
    row({ stage: "Interview", interviewRound: 2 }),
    row({ stage: "Interview", rejected: true }),
    row({ stage: "Offer" }),
  ];

  test("Active holds progressed, open applications only", () => {
    expect(pipelineApps(apps, "active", NOW).map((a) => a.stage).sort()).toEqual(["Assessment", "Interview", "Offer"]);
  });

  test("Applied-only applications never appear on the Pipeline, open or rejected", () => {
    for (const f of ["active", "interview", "assessment", "screening", "offer", "needs-action", "closed"] as const) {
      expect(pipelineApps(apps, f, NOW).every((a) => a.stage !== "Applied")).toBe(true);
    }
  });

  test("Closed holds progressed applications that were rejected", () => {
    expect(pipelineApps(apps, "closed", NOW)).toHaveLength(1);
    expect(pipelineApps(apps, "closed", NOW)[0].stage).toBe("Interview");
  });

  test("stage filters only show open applications at that stage", () => {
    expect(pipelineApps(apps, "interview", NOW)).toHaveLength(1);
    expect(pipelineApps(apps, "assessment", NOW)).toHaveLength(1);
    expect(pipelineApps(apps, "screening", NOW)).toHaveLength(0);
  });

  test("Needs action holds open progressed applications that are flagged or waiting on review", () => {
    const flagged = row({ stage: "Interview", flags: ["reopened"] });
    const waiting = row({ stage: "Assessment", needsReview: true });
    const quiet = row({ stage: "Interview" });
    expect(pipelineApps([flagged, waiting, quiet], "needs-action", NOW).map((a) => a.id).sort()).toEqual([flagged.id, waiting.id].sort());
  });

  test("counts match the lists, and newest activity comes first", () => {
    const counts = pipelineCounts(apps, NOW);
    expect(counts.active).toBe(3);
    expect(counts.closed).toBe(1);
    const a = row({ stage: "Interview", lastActivityAt: daysAgo(5) });
    const b = row({ stage: "Interview", lastActivityAt: daysAgo(1) });
    expect(pipelineApps([a, b], "active", NOW).map((x) => x.id)).toEqual([b.id, a.id]);
  });

  test("two roles at one employer stay two entries", () => {
    const pair = [row({ role: "Gen AI Intern", stage: "Interview" }), row({ role: "Data Scientist I", stage: "Screening", rejected: true })];
    expect(pipelineApps(pair, "active", NOW)).toHaveLength(1);
    expect(pipelineApps(pair, "closed", NOW)).toHaveLength(1);
  });
});

describe("Applications table and Ghosted 30d+", () => {
  test("ghosted means still open and silent for 30 days or more", () => {
    expect(isGhosted(row({ lastActivityAt: daysAgo(30) }), NOW)).toBe(true);
    expect(isGhosted(row({ lastActivityAt: daysAgo(29) }), NOW)).toBe(false);
    expect(isGhosted(row({ lastActivityAt: daysAgo(90), rejected: true }), NOW)).toBe(false);
  });

  test.each(["Applied", "Screening", "Assessment", "Interview", "Offer"] as const)(
    "an open %s application that went quiet is ghosted, whatever stage it reached",
    (stage) => {
      expect(isGhosted(row({ stage, lastActivityAt: daysAgo(31) }), NOW)).toBe(true);
      expect(isGhosted(row({ stage, lastActivityAt: daysAgo(5) }), NOW)).toBe(false);
    },
  );

  test("a rejected application is never ghosted, at any stage", () => {
    for (const stage of ["Applied", "Interview", "Offer"] as const) {
      expect(isGhosted(row({ stage, rejected: true, lastActivityAt: daysAgo(200) }), NOW)).toBe(false);
    }
  });

  test("daysQuiet counts whole days since the last email, for the Ghosted badge", () => {
    expect(daysQuiet(row({ lastActivityAt: daysAgo(45) }), NOW)).toBe(45);
    expect(daysQuiet(row({ lastActivityAt: new Date(NOW.getTime() - 45.9 * 86_400_000) }), NOW)).toBe(45);
    expect(daysQuiet(row({ lastActivityAt: NOW }), NOW)).toBe(0);
  });

  test("a new email clears it: ghosted follows the last activity", () => {
    const quiet = row({ stage: "Interview", lastActivityAt: daysAgo(45) });
    expect(isGhosted(quiet, NOW)).toBe(true);
    expect(isGhosted({ ...quiet, lastActivityAt: NOW }, NOW)).toBe(false);
  });

  const apps = [
    row({ stage: "Applied", lastActivityAt: daysAgo(40) }),
    row({ stage: "Applied", lastActivityAt: daysAgo(2) }),
    row({ stage: "Interview" }),
    row({ stage: "Applied", rejected: true }),
  ];

  test("filters: all, applied only, progressed, rejected, ghosted", () => {
    expect(filterApplications(apps, "all", NOW)).toHaveLength(4);
    // Stage-based, as in the mockup (201 + 83 = 284): a rejected Applied-only application
    // is both Applied-only and Rejected.
    expect(filterApplications(apps, "applied-only", NOW)).toHaveLength(3);
    expect(filterApplications(apps, "progressed", NOW)).toHaveLength(1);
    expect(filterApplications(apps, "rejected", NOW)).toHaveLength(1);
    expect(filterApplications(apps, "ghosted", NOW)).toHaveLength(1);
  });

  test("the Ghosted filter and its count include applications that got past Applied", () => {
    const quiet = row({ stage: "Interview", lastActivityAt: daysAgo(60) });
    const live = row({ stage: "Interview", lastActivityAt: daysAgo(2) });
    const mixed = [...apps, quiet, live];
    expect(filterApplications(mixed, "ghosted", NOW).map((a) => a.id).sort()).toEqual(
      [apps[0].id, quiet.id].sort(),
    );
    expect(applicationCounts(mixed, NOW).ghosted).toBe(2);
  });

  test("a ghosted application stays on the live Pipeline, where the card shows it, until it is archived", () => {
    const ghosted = row({ stage: "Assessment", lastActivityAt: daysAgo(35) });
    expect(isGhosted(ghosted, NOW)).toBe(true);
    expect(pipelineApps([ghosted], "active", NOW).map((a) => a.id)).toEqual([ghosted.id]);
  });

  test("an employer filter is case-insensitive and exact on the employer", () => {
    const mixed = [row({ employer: "Brightfen" }), row({ employer: "Brightfen Computing" }), row({ employer: "Alderwood" })];
    expect(filterApplications(mixed, "all", NOW, "brightfen")).toHaveLength(1);
  });

  test("nothing is dropped: counts add up and the list is sorted by last activity", () => {
    const counts = applicationCounts(apps, NOW);
    expect(counts.all).toBe(4);
    expect(counts["applied-only"] + counts.progressed).toBe(counts.all);
    const sorted = filterApplications(apps, "all", NOW);
    const times = sorted.map((a) => a.lastActivityAt.getTime());
    expect(times).toEqual([...times].sort((x, y) => y - x));
  });
});

describe("Pipeline archive: rejected, or silent for 45 days", () => {
  test("the cut-off is 45 whole days", () => {
    expect(ARCHIVE_AFTER_DAYS).toBe(45);
    expect(isStale(row({ stage: "Interview", lastActivityAt: daysAgo(45) }), NOW)).toBe(true);
    expect(isStale(row({ stage: "Interview", lastActivityAt: daysAgo(44) }), NOW)).toBe(false);
  });

  test("a rejected application is archived the day it is rejected, but is not stale", () => {
    const rejected = row({ stage: "Interview", rejected: true, lastActivityAt: daysAgo(0) });
    expect(isArchived(rejected, NOW)).toBe(true);
    expect(isStale(rejected, NOW)).toBe(false);
  });

  test("open and recent stays active; open and quiet moves down; rejected moves down", () => {
    const live = row({ stage: "Interview", lastActivityAt: daysAgo(3) });
    const warm = row({ stage: "Assessment", lastActivityAt: daysAgo(44) });
    const quiet = row({ stage: "Offer", lastActivityAt: daysAgo(46) });
    const rejected = row({ stage: "Screening", rejected: true, lastActivityAt: daysAgo(2) });
    const { active, archived } = pipelineSections([live, warm, quiet, rejected], "active", NOW);
    expect(active.map((a) => a.id)).toEqual([live.id, warm.id]);
    expect(archived.map((a) => a.id).sort()).toEqual([quiet.id, rejected.id].sort());
  });

  test("an application never sits in both sections, and none is dropped", () => {
    const apps = [
      row({ stage: "Screening", lastActivityAt: daysAgo(1) }),
      row({ stage: "Interview", lastActivityAt: daysAgo(80) }),
      row({ stage: "Assessment", rejected: true }),
      row({ stage: "Offer", lastActivityAt: daysAgo(45) }),
    ];
    const { active, archived } = pipelineSections(apps, "active", NOW);
    expect(active.length + archived.length).toBe(apps.length);
    expect(active.filter((a) => archived.includes(a))).toEqual([]);
  });

  test("the archive is newest activity first, like the live cards", () => {
    const older = row({ stage: "Interview", lastActivityAt: daysAgo(90) });
    const newer = row({ stage: "Interview", lastActivityAt: daysAgo(50) });
    const rejected = row({ stage: "Interview", rejected: true, lastActivityAt: daysAgo(10) });
    expect(pipelineSections([older, newer, rejected], "active", NOW).archived.map((a) => a.id)).toEqual([rejected.id, newer.id, older.id]);
  });

  test("a new email brings a quiet application back from the archive by itself", () => {
    const quiet = row({ stage: "Interview", lastActivityAt: daysAgo(60) });
    expect(pipelineSections([quiet], "active", NOW).archived).toHaveLength(1);
    expect(pipelineSections([{ ...quiet, lastActivityAt: NOW }], "active", NOW).active).toHaveLength(1);
  });

  test("a reopened application is live again: open, and its last email is recent", () => {
    const reopened = row({ stage: "Interview", rejected: false, flags: ["reopened"], lastActivityAt: daysAgo(1) });
    expect(pipelineSections([reopened], "active", NOW).active).toHaveLength(1);
  });

  test("Applied-only applications stay off the Pipeline, archive included", () => {
    const apps = [row({ stage: "Applied", lastActivityAt: daysAgo(100) }), row({ stage: "Applied", rejected: true })];
    for (const f of ["active", "interview", "needs-action", "closed"] as const) {
      const { active, archived } = pipelineSections(apps, f, NOW);
      expect(active).toEqual([]);
      expect(archived).toEqual([]);
    }
  });

  test("a stage chip splits its own stage: live above, rejected and quiet in its archive", () => {
    const live = row({ stage: "Interview", lastActivityAt: daysAgo(2) });
    const quiet = row({ stage: "Interview", lastActivityAt: daysAgo(70) });
    const rejected = row({ stage: "Interview", rejected: true });
    const otherStage = row({ stage: "Offer", lastActivityAt: daysAgo(70) });
    const { active, archived } = pipelineSections([live, quiet, rejected, otherStage], "interview", NOW);
    expect(active.map((a) => a.id)).toEqual([live.id]);
    expect(archived.map((a) => a.id).sort()).toEqual([quiet.id, rejected.id].sort());
  });

  test("Needs action is for open applications: a rejected one is not in it, archived or not", () => {
    const flaggedLive = row({ stage: "Interview", flags: ["reopened"], lastActivityAt: daysAgo(2) });
    const flaggedQuiet = row({ stage: "Interview", flags: ["reopened"], lastActivityAt: daysAgo(70) });
    const flaggedRejected = row({ stage: "Offer", flags: ["offer-rescinded"], rejected: true });
    const { active, archived } = pipelineSections([flaggedLive, flaggedQuiet, flaggedRejected], "needs-action", NOW);
    expect(active.map((a) => a.id)).toEqual([flaggedLive.id]);
    expect(archived.map((a) => a.id)).toEqual([flaggedQuiet.id]);
  });

  test("Closed still lists every rejected application up front, with nothing behind a dropdown", () => {
    const recent = row({ stage: "Interview", rejected: true, lastActivityAt: daysAgo(1) });
    const old = row({ stage: "Assessment", rejected: true, lastActivityAt: daysAgo(200) });
    const open = row({ stage: "Interview" });
    const { active, archived } = pipelineSections([recent, old, open], "closed", NOW);
    expect(active.map((a) => a.id)).toEqual([recent.id, old.id]);
    expect(archived).toEqual([]);
  });

  test("chip counts are the number of cards above the archive, so Active no longer counts quiet or rejected ones", () => {
    const apps = [
      row({ stage: "Interview", lastActivityAt: daysAgo(2) }),
      row({ stage: "Interview", lastActivityAt: daysAgo(60) }),
      row({ stage: "Offer", rejected: true }),
    ];
    const counts = pipelineCounts(apps, NOW);
    expect(counts.active).toBe(1);
    expect(counts.interview).toBe(1);
    expect(counts.closed).toBe(1);
    expect(pipelineApps(apps, "active", NOW)).toHaveLength(counts.active);
  });

  test("Ghosted still starts at 30 days: an application can be ghosted and not yet archived", () => {
    const between = row({ stage: "Interview", lastActivityAt: daysAgo(40) });
    expect(isGhosted(between, NOW)).toBe(true);
    expect(isArchived(between, NOW)).toBe(false);
  });
});

describe("Pipeline stepper: a rejection stops the line where it happened", () => {
  test("an open application shows its stage as the current step and nothing past it", () => {
    expect(stepperStates("Interview", false)).toEqual(["done", "done", "done", "now", "todo"]);
    expect(stepperStates("Screening", false)).toEqual(["done", "now", "todo", "todo", "todo"]);
  });

  test("an Offer is won: every step before it is done and the Offer step is the end mark", () => {
    expect(stepperStates("Offer", false)).toEqual(["done", "done", "done", "done", "won"]);
  });

  test("a rejection is a cross on the stage it ended at, and the steps after it were never reached", () => {
    expect(stepperStates("Interview", true)).toEqual(["done", "done", "done", "lost", "skipped"]);
    expect(stepperStates("Assessment", true)).toEqual(["done", "done", "lost", "skipped", "skipped"]);
    expect(stepperStates("Applied", true)).toEqual(["lost", "skipped", "skipped", "skipped", "skipped"]);
  });

  test("a rescinded offer is a cross on the Offer step, so Offer and Rejection do not collide", () => {
    expect(stepperStates("Offer", true)).toEqual(["done", "done", "done", "done", "lost"]);
  });

  test("exactly one step is ever the current one, the end mark, or the cross", () => {
    for (const stage of ["Applied", "Screening", "Assessment", "Interview", "Offer"] as const) {
      for (const rejected of [false, true]) {
        const marks = stepperStates(stage, rejected).filter((s) => s === "now" || s === "won" || s === "lost");
        expect(marks).toHaveLength(1);
      }
    }
  });
});

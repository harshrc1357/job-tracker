// Pure view logic for the Pipeline and Applications pages. No React, no database, so the
// rules the owner cares about ("Applied-only never clutters Pipeline", "Ghosted means 30
// days", "Archived means rejected or silent for 45 days") are tested directly.

import { STAGES, type Stage } from "./types";

export type AppRow = {
  id: number;
  employer: string;
  role: string | null;
  stage: Stage;
  rejected: boolean;
  interviewRound: number;
  flags: string[];
  appliedAt: Date | null;
  lastActivityAt: Date;
  emailCount: number;
  // An email of this application is waiting in the Review queue.
  needsReview: boolean;
};

export const GHOSTED_AFTER_DAYS = 30;
// An open application this quiet leaves the live Pipeline for its Archived section.
export const ARCHIVE_AFTER_DAYS = 45;
const DAY_MS = 86_400_000;

export const PIPELINE_FILTERS = ["active", "interview", "assessment", "screening", "offer", "needs-action", "closed"] as const;
export type PipelineFilter = (typeof PIPELINE_FILTERS)[number];

export const APPLICATION_FILTERS = ["all", "applied-only", "progressed", "rejected", "ghosted"] as const;
export type ApplicationFilter = (typeof APPLICATION_FILTERS)[number];

export const isProgressed = (a: AppRow) => a.stage !== "Applied";

// Whole days since the last email on this application.
export const daysQuiet = (a: AppRow, now: Date) => Math.floor((now.getTime() - a.lastActivityAt.getTime()) / DAY_MS);

// Any open application, at any stage, with no email for 30 days. Derived from the last
// activity on every read and never stored, so a late email clears it by itself.
export function isGhosted(a: AppRow, now: Date): boolean {
  return !a.rejected && daysQuiet(a, now) >= GHOSTED_AFTER_DAYS;
}

const byRecent = (a: AppRow, b: AppRow) => b.lastActivityAt.getTime() - a.lastActivityAt.getTime();

// Open and silent for ARCHIVE_AFTER_DAYS. Like Ghosted it is derived on every read and never
// stored, so a late email brings the application back to the live Pipeline by itself.
export const isStale = (a: AppRow, now: Date) => !a.rejected && daysQuiet(a, now) >= ARCHIVE_AFTER_DAYS;

// No longer a live process: the employer said no, or has not written for 45 days.
export const isArchived = (a: AppRow, now: Date) => a.rejected || isStale(a, now);

// Which progressed applications each chip is about, rejected or not. Archived ones are split
// off afterwards, so the Archived section of a stage chip holds that stage's rejected and quiet ones.
const MATCHES: Record<PipelineFilter, (a: AppRow) => boolean> = {
  active: () => true,
  interview: (a) => a.stage === "Interview",
  assessment: (a) => a.stage === "Assessment",
  screening: (a) => a.stage === "Screening",
  offer: (a) => a.stage === "Offer",
  // Open applications that want the owner's attention. A rejected one has nothing left to do.
  "needs-action": (a) => !a.rejected && (a.flags.length > 0 || a.needsReview),
  closed: (a) => a.rejected,
};

export type PipelineSections = {
  // The cards shown on the Pipeline itself.
  active: AppRow[];
  // The cards behind the Archived dropdown, below the active ones.
  archived: AppRow[];
};

export function pipelineSections(apps: readonly AppRow[], filter: PipelineFilter, now: Date): PipelineSections {
  // Applied-only never reaches the Pipeline, whatever the filter.
  const matching = apps.filter((a) => isProgressed(a) && MATCHES[filter](a)).sort(byRecent);
  // Closed is the explicit view of rejected applications, so it lists them up front rather than
  // behind a dropdown it would otherwise be entirely inside.
  if (filter === "closed") return { active: matching, archived: [] };
  return { active: matching.filter((a) => !isArchived(a, now)), archived: matching.filter((a) => isArchived(a, now)) };
}

// The applications a chip lists on the Pipeline itself, without its Archived section.
export const pipelineApps = (apps: readonly AppRow[], filter: PipelineFilter, now: Date): AppRow[] =>
  pipelineSections(apps, filter, now).active;

// What each chip shows, so a chip's number is the number of cards under it.
export function pipelineCounts(apps: readonly AppRow[], now: Date): Record<PipelineFilter, number> {
  return Object.fromEntries(PIPELINE_FILTERS.map((f) => [f, pipelineApps(apps, f, now).length])) as Record<PipelineFilter, number>;
}

export function filterApplications(apps: readonly AppRow[], filter: ApplicationFilter, now: Date, employer?: string): AppRow[] {
  const wanted = employer?.trim().toLowerCase();
  const pick: Record<ApplicationFilter, (a: AppRow) => boolean> = {
    all: () => true,
    "applied-only": (a) => !isProgressed(a),
    progressed: isProgressed,
    rejected: (a) => a.rejected,
    ghosted: (a) => isGhosted(a, now),
  };
  return apps
    .filter((a) => pick[filter](a) && (!wanted || a.employer.toLowerCase() === wanted))
    .sort(byRecent);
}

export function applicationCounts(apps: readonly AppRow[], now: Date): Record<ApplicationFilter, number> {
  return Object.fromEntries(APPLICATION_FILTERS.map((f) => [f, filterApplications(apps, f, now).length])) as Record<ApplicationFilter, number>;
}

// How each step of a Pipeline card's stepper is drawn. "Stop where it happened": a rejected
// application shows a cross on the stage it ended at, and the steps after it fade as never
// reached, so Offer and Rejection never compete for the end of the line. An Offer that was
// then rescinded is a cross on the Offer step.
export type StepState = "done" | "now" | "won" | "lost" | "skipped" | "todo";

export function stepperStates(stage: Stage, rejected: boolean): StepState[] {
  const at = STAGES.indexOf(stage);
  return STAGES.map((_, i): StepState => {
    if (i < at) return "done";
    if (i > at) return rejected ? "skipped" : "todo";
    if (rejected) return "lost";
    return stage === "Offer" ? "won" : "now";
  });
}

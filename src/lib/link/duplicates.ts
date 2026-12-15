// Pairs of Applications that look like one application split in two, for the owner to merge or
// dismiss on the Review page. Never merges by itself: a wrong merge hides a live interview.
//
// A pair is suggested when both are at the same employer, at least one is still open, and either
//   - their roles are the same role (roleSimilarity 0.80+), or
//   - one names no usable role, is past Applied, and started within a week of the other (a line
//     from a progress email stored as the role: "Schedule an interview to move forward").
// A second application to the same role is not a duplicate: a pair is skipped when the earlier one
// was closed before the later one began, or when the later one began more than 90 days after it.
// A pair you split apart, or marked "not the same", is never suggested again.

import { and, inArray } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import { jobApplications, linkExamples } from "@/db/schema";
import { employerKeys, roleSimilarity, sameEmployer, usableRole } from "./normalize";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = PgDatabase<any, any, any>;

const SAME_ROLE = 0.8;
const ROLELESS_WINDOW_DAYS = 7;
const REAPPLY_WINDOW_DAYS = 90;
const DAY_MS = 86_400_000;

export const NOT_DUPLICATE = "not-duplicate";

export type DuplicateCard = {
  id: number;
  employer: string;
  role: string | null;
  stage: string;
  status: string;
  appliedAt: Date | null;
  firstSeenAt: Date;
  lastActivityAt: Date;
};

export type DuplicatePair = {
  // The card that stays: the one with a real role, else the older one.
  keep: DuplicateCard;
  // The card whose emails move into it.
  fold: DuplicateCard;
  reason: string;
};

const pairKey = (a: number, b: number) => (a < b ? `${a}:${b}` : `${b}:${a}`);

export function findDuplicates(cards: readonly DuplicateCard[], separated: ReadonlySet<string> = new Set()): DuplicatePair[] {
  // Only cards that share an employer name can pair, so compare within those groups.
  const byEmployer = new Map<string, DuplicateCard[]>();
  for (const card of cards) {
    for (const key of employerKeys(card.employer)) byEmployer.set(key, [...(byEmployer.get(key) ?? []), card]);
  }
  const seen = new Set<string>();
  const pairs: DuplicatePair[] = [];
  for (const group of byEmployer.values()) {
    const sorted = [...group].sort((x, y) => x.firstSeenAt.getTime() - y.firstSeenAt.getTime() || x.id - y.id);
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const pair = consider(sorted[i], sorted[j], separated, seen);
        if (pair) pairs.push(pair);
      }
    }
  }
  return pairs.sort((x, y) => x.keep.employer.localeCompare(y.keep.employer) || x.keep.id - y.keep.id || x.fold.id - y.fold.id);
}

function consider(early: DuplicateCard, late: DuplicateCard, separated: ReadonlySet<string>, seen: Set<string>): DuplicatePair | null {
  const key = pairKey(early.id, late.id);
  if (seen.has(key)) return null;
  seen.add(key);
  if (early.status !== "open" && late.status !== "open") return null;
  if (separated.has(key)) return null;
  if (!sameEmployer(early.employer, late.employer)) return null;
  // A second try, not a duplicate.
  if (early.status === "rejected" && early.lastActivityAt.getTime() < late.firstSeenAt.getTime()) return null;
  if (late.firstSeenAt.getTime() - (early.appliedAt ?? early.firstSeenAt).getTime() > REAPPLY_WINDOW_DAYS * DAY_MS) return null;

  const roleEarly = usableRole(early.role, early.employer);
  const roleLate = usableRole(late.role, late.employer);
  let reason: string | null = null;
  if (roleEarly && roleLate) {
    if (roleSimilarity(roleEarly, roleLate) >= SAME_ROLE) reason = "same role at the same employer";
  } else {
    const roleless = roleEarly ? [late] : roleLate ? [early] : [early, late];
    const close = late.firstSeenAt.getTime() - early.firstSeenAt.getTime() <= ROLELESS_WINDOW_DAYS * DAY_MS;
    if (close && roleless.every((c) => c.stage !== "Applied")) {
      reason = roleEarly || roleLate ? "one names no real role and started the same week" : "neither names a real role and they started the same week";
    }
  }
  if (!reason) return null;
  const keepLate = !roleEarly && roleLate !== null;
  return { keep: keepLate ? late : early, fold: keepLate ? early : late, reason };
}

export async function loadDuplicateSuggestions(db: Db): Promise<DuplicatePair[]> {
  const cards = await db
    .select({
      id: jobApplications.id, employer: jobApplications.employer, role: jobApplications.role, stage: jobApplications.stage,
      status: jobApplications.status, appliedAt: jobApplications.appliedAt, firstSeenAt: jobApplications.firstSeenAt,
      lastActivityAt: jobApplications.lastActivityAt,
    })
    .from(jobApplications);
  const corrections = await db
    .select({ from: linkExamples.fromApplicationId, to: linkExamples.toApplicationId })
    .from(linkExamples)
    .where(and(inArray(linkExamples.kind, ["split", NOT_DUPLICATE])));
  const separated = new Set(corrections.flatMap((c) => (c.from !== null && c.to !== null ? [pairKey(c.from, c.to)] : [])));
  return findDuplicates(cards, separated);
}

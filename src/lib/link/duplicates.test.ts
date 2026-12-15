// Which pairs of cards the Review page offers to merge, and which it must never offer.
import { PGlite } from "@electric-sql/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createRequire } from "node:module";
import { describe, expect, test } from "vitest";
import * as schema from "@/db/schema";
import { applications, jobApplications } from "@/db/schema";
import { dismissDuplicate, mergeApplications, splitApplication } from "./actions";
import { findDuplicates, loadDuplicateSuggestions, type DuplicateCard } from "./duplicates";

const { pushSchema } = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const day = (n: number) => new Date(Date.UTC(2026, 8, 1 + n, 12));
let nextId = 1;
const card = (over: Partial<DuplicateCard> = {}): DuplicateCard => {
  const first = over.firstSeenAt ?? day(0);
  return { id: nextId++, employer: "Alderwood", role: "Data Scientist", stage: "Assessment", status: "open", appliedAt: first, firstSeenAt: first, lastActivityAt: first, ...over };
};
const ids = (pairs: ReturnType<typeof findDuplicates>) => pairs.map((p) => [p.keep.id, p.fold.id]);

describe("findDuplicates", () => {
  test("the same role twice at one employer is offered, older card kept", () => {
    const a = card({ role: "2027 Kestrel Fellow", firstSeenAt: day(0) });
    const b = card({ role: "Kestrel Fellows", firstSeenAt: day(1) });
    expect(ids(findDuplicates([b, a]))).toEqual([[a.id, b.id]]);
  });

  test("a card whose role is a line from the mail folds into the real role started that week", () => {
    const real = card({ role: "Agentic Software Engineer", firstSeenAt: day(3) });
    const junk = card({ role: "Schedule an interview to move forward in the process", firstSeenAt: day(1) });
    expect(findDuplicates([real, junk])).toEqual([expect.objectContaining({ keep: real, fold: junk })]);
  });

  test("a roleless card still at Applied is not offered: you often apply to several roles at once", () => {
    expect(findDuplicates([card({ role: "ML Engineer" }), card({ role: null, stage: "Applied", firstSeenAt: day(1) })])).toEqual([]);
  });

  test("a roleless card from another month is not offered", () => {
    expect(findDuplicates([card({ role: "ML Engineer" }), card({ role: null, firstSeenAt: day(20) })])).toEqual([]);
  });

  test("applying again after a rejection is a second application, not a duplicate", () => {
    const first = card({ status: "rejected", firstSeenAt: day(0), lastActivityAt: day(10) });
    expect(findDuplicates([first, card({ firstSeenAt: day(30) })])).toEqual([]);
  });

  test("applying again more than 90 days later is a second application", () => {
    expect(findDuplicates([card({ firstSeenAt: day(0) }), card({ firstSeenAt: day(140) })])).toEqual([]);
  });

  test("two closed cards are left alone", () => {
    expect(findDuplicates([card({ status: "rejected", lastActivityAt: day(40) }), card({ status: "rejected", firstSeenAt: day(5) })])).toEqual([]);
  });

  test("an internship and a full-time job with the same title are not offered", () => {
    expect(findDuplicates([card({ role: "AI/ML Software Engineer" }), card({ role: "Software Engineer (AI/ML) Intern", firstSeenAt: day(1) })])).toEqual([]);
  });

  test("different roles, different employers and different cohorts are not offered", () => {
    expect(findDuplicates([card({ role: "Data Scientist" }), card({ role: "ML Engineer" })])).toEqual([]);
    expect(findDuplicates([card({ employer: "Alderwood" }), card({ employer: "Brightfen" })])).toEqual([]);
    expect(findDuplicates([card({ role: "SWE Intern Summer 2026" }), card({ role: "SWE Intern Summer 2027" })])).toEqual([]);
  });

  test("a pair you separated is never offered again, in either order", () => {
    const a = card();
    const b = card({ firstSeenAt: day(1) });
    expect(findDuplicates([a, b], new Set([`${a.id}:${b.id}`]))).toEqual([]);
  });
});

describe("loadDuplicateSuggestions with your corrections", () => {
  async function setup() {
    const db = drizzle(new PGlite(), { schema });
    await (await pushSchema(schema, db as never)).apply();
    const add = async (role: string, n: number) => {
      const [app] = await db.insert(jobApplications).values({ employer: "Alderwood", role, stage: "Assessment", firstSeenAt: day(n), lastActivityAt: day(n), appliedAt: day(n) }).returning();
      await db.insert(applications).values({ gmailMessageId: `m${app.id}`, company: "Alderwood", employer: "Alderwood", role, category: "Assessment", receivedAt: day(n), linkState: "linked", jobApplicationId: app.id, threadId: `t${app.id}` });
      return app;
    };
    return { db, a: await add("Data Scientist", 0), b: await add("Data Scientists", 1) };
  }

  test("offered until you say they are not the same", async () => {
    const { db, a, b } = await setup();
    expect(await loadDuplicateSuggestions(db as never)).toHaveLength(1);
    await dismissDuplicate(db as never, b.id, a.id);
    expect(await loadDuplicateSuggestions(db as never)).toEqual([]);
  });

  test("gone once merged, and the merged card keeps every email", async () => {
    const { db, a, b } = await setup();
    const [pair] = await loadDuplicateSuggestions(db as never);
    await mergeApplications(db as never, pair.fold.id, pair.keep.id);
    expect(await loadDuplicateSuggestions(db as never)).toEqual([]);
    expect((await db.select().from(applications)).every((e) => e.jobApplicationId === a.id)).toBe(true);
    expect(b.id).not.toBe(a.id);
  });

  test("a card you split off is not offered back into the card it came from", async () => {
    const { db, a } = await setup();
    const [first] = await db.select().from(applications).where(eq(applications.jobApplicationId, a.id));
    await db.insert(applications).values({ gmailMessageId: "extra", company: "Alderwood", employer: "Alderwood", role: "Data Scientist", category: "Assessment", receivedAt: day(2), linkState: "linked", jobApplicationId: a.id, threadId: "t-extra" });
    const split = await splitApplication(db as never, a.id, [first.id]);
    const offered = (await loadDuplicateSuggestions(db as never)).map((p) => [p.keep.id, p.fold.id].sort());
    expect(offered).not.toContainEqual([a.id, split].sort());
  });
});

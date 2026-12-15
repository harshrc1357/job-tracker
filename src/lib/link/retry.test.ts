// The Review retry against a real in-process Postgres (PGlite): what leaves Review, what stays,
// and what the Application looks like afterwards.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import * as schema from "@/db/schema";
import { applications, employerAliases, jobApplications, linkExamples, reviewItems } from "@/db/schema";
import { retryReviewedRejections, reviewInputsChangedSince } from "./retry";

const { pushSchema } = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

let db: ReturnType<typeof drizzle<typeof schema>>;
beforeEach(async () => {
  db = drizzle(new PGlite(), { schema });
  const { apply } = await pushSchema(schema, db as never);
  await apply();
});

const day = (n: number) => new Date(Date.UTC(2026, 8, 1 + n, 12));
let n = 0;

// A stored Application with the email that started it, already linked.
async function addApplication(over: Partial<typeof jobApplications.$inferInsert> = {}, firstEmail: Partial<typeof applications.$inferInsert> = {}) {
  const started = over.firstSeenAt ?? day(0);
  const [app] = await db
    .insert(jobApplications)
    .values({ employer: "Alderwood", role: "Data Scientist I", stage: "Screening", status: "open", firstSeenAt: started, lastActivityAt: started, appliedAt: started, ...over })
    .returning();
  n++;
  await db.insert(applications).values({
    gmailMessageId: `a${n}`, company: app.employer, employer: app.employer, role: app.role, category: "Screening",
    receivedAt: started, linkState: "linked", jobApplicationId: app.id, linkConfidence: 1, threadId: `thread-${app.id}`, ...firstEmail,
  });
  return app;
}

// An email the Linker once sent to Review, with its open Review item.
async function addWaiting(over: Partial<typeof applications.$inferInsert> = {}) {
  n++;
  const [e] = await db
    .insert(applications)
    .values({ gmailMessageId: `w${n}`, company: "Alderwood", employer: "Alderwood", role: "Data Scientist I", category: "Rejection", receivedAt: day(10), linkState: "review", linkEvidence: "asked once", ...over })
    .returning();
  const [item] = await db.insert(reviewItems).values({ emailId: e.id, confidence: 0.55, evidence: "asked once", candidates: [] }).returning();
  return { email: e, item };
}

const app = async (id: number) => (await db.select().from(jobApplications).where(eq(jobApplications.id, id)))[0];
const email = async (id: number) => (await db.select().from(applications).where(eq(applications.id, id)))[0];
const item = async (id: number) => (await db.select().from(reviewItems).where(eq(reviewItems.id, id)))[0];
const retry = (opts: Partial<Parameters<typeof retryReviewedRejections>[1]> = {}) => retryReviewedRejections(db as never, { ownerEmail: null, ...opts });

describe("retryReviewedRejections", () => {
  test("a rejection waiting in Review is linked, the Review item resolved, and the Application closed where it stood", async () => {
    const a = await addApplication({ role: "Data Platform Architect - AI Engineer", stage: "Screening" });
    const w = await addWaiting({ role: "20417 IT - NWHS - Data Platform Architect - AI Engineer" });

    const summary = await retry();

    expect(summary).toMatchObject({ considered: 1, linked: 1, applicationIds: [a.id] });
    expect(await email(w.email.id)).toMatchObject({ linkState: "linked", jobApplicationId: a.id });
    expect((await email(w.email.id)).linkEvidence).toMatch(/^linked on retry: /);
    expect((await item(w.item.id)).resolvedAt).not.toBeNull();
    // Stage stays where it was. The rejection is the last thing that happened.
    expect(await app(a.id)).toMatchObject({ status: "rejected", stage: "Screening", lastActivityAt: day(10) });
  });

  test("running it again changes nothing", async () => {
    await addApplication({ role: "Data Platform Architect - AI Engineer" });
    await addWaiting({ role: "20417 IT - NWHS - Data Platform Architect - AI Engineer" });
    await retry();
    expect(await retry()).toMatchObject({ considered: 0, linked: 0, applicationIds: [], decisions: [] });
  });

  test("a rejection the Linker still will not decide stays in Review, untouched", async () => {
    const a = await addApplication({ role: "Data Scientist I" });
    const w = await addWaiting({ role: "Quantum Engineer" });

    expect(await retry()).toMatchObject({ considered: 1, linked: 0, applicationIds: [], decisions: [] });

    expect(await email(w.email.id)).toMatchObject({ linkState: "review", jobApplicationId: null, linkEvidence: "asked once" });
    expect((await item(w.item.id)).resolvedAt).toBeNull();
    expect((await app(a.id)).status).toBe("open");
  });

  test("it never creates an Application", async () => {
    await addWaiting({ employer: "Nowhere Labs", role: "Quantum Engineer" });
    await retry();
    expect(await db.select().from(jobApplications)).toHaveLength(0);
  });

  test("only rejections are retried: an interview in Review waits for the owner even when it would now match", async () => {
    await addApplication({ role: "Data Scientist I" });
    const w = await addWaiting({ category: "Interview", role: "Data Scientist I" });
    expect(await retry()).toMatchObject({ considered: 0, linked: 0, applicationIds: [], decisions: [] });
    expect((await email(w.email.id)).linkState).toBe("review");
  });

  test("an item the owner already answered is left alone", async () => {
    await addApplication();
    const w = await addWaiting();
    await db.update(reviewItems).set({ resolvedAt: new Date() }).where(eq(reviewItems.id, w.item.id));
    expect(await retry()).toMatchObject({ considered: 0, linked: 0, applicationIds: [], decisions: [] });
  });

  test("a recent window leaves older rejections for a deliberate run", async () => {
    await addApplication();
    const old = await addWaiting({ receivedAt: day(10) });
    const fresh = await addWaiting({ receivedAt: day(40) });
    const summary = await retry({ since: day(30) });
    expect(summary.considered).toBe(1);
    expect((await email(old.email.id)).linkState).toBe("review");
    expect((await email(fresh.email.id)).linkState).toBe("linked");
  });

  test("it can be pointed at particular emails", async () => {
    await addApplication();
    const a = await addWaiting();
    const b = await addWaiting({ receivedAt: day(11) });
    await retry({ emailIds: [a.email.id] });
    expect((await email(a.email.id)).linkState).toBe("linked");
    expect((await email(b.email.id)).linkState).toBe("review");
    expect(await retry({ emailIds: [] })).toMatchObject({ considered: 0, linked: 0, applicationIds: [], decisions: [] });
  });

  test("an offer that was rejected is flagged as rescinded", async () => {
    const a = await addApplication({ stage: "Offer" }, { category: "Offer" });
    await addWaiting();
    await retry();
    expect(await app(a.id)).toMatchObject({ status: "rejected", stage: "Offer", flags: ["offer-rescinded"] });
  });

  test("time order wins: mail from after the rejection reopens the Application, as it would have live", async () => {
    const a = await addApplication({ stage: "Screening" });
    await addWaiting({ receivedAt: day(5) });
    n++;
    await db.insert(applications).values({
      gmailMessageId: `late${n}`, company: "Alderwood", employer: "Alderwood", role: "Data Scientist I", category: "Interview",
      receivedAt: day(20), linkState: "linked", jobApplicationId: a.id, linkConfidence: 1, threadId: "late-thread",
    });
    await retry();
    expect(await app(a.id)).toMatchObject({ status: "open", stage: "Interview", flags: ["reopened"] });
  });

  test("two rejections for one Application both link, and it closes once", async () => {
    const a = await addApplication();
    const first = await addWaiting({ receivedAt: day(10) });
    const second = await addWaiting({ receivedAt: day(12) });
    const summary = await retry();
    expect(summary).toMatchObject({ considered: 2, linked: 2, applicationIds: [a.id] });
    expect((await email(first.email.id)).linkState).toBe("linked");
    expect((await email(second.email.id)).linkState).toBe("linked");
    expect(await app(a.id)).toMatchObject({ status: "rejected", lastActivityAt: day(12) });
  });

  test("a dry run says what it would link and writes nothing", async () => {
    const a = await addApplication({ role: "Data Platform Architect - AI Engineer" });
    const w = await addWaiting({ role: "20417 IT - NWHS - Data Platform Architect - AI Engineer" });

    const summary = await retry({ dryRun: true });

    expect(summary).toMatchObject({ considered: 1, linked: 1, applicationIds: [a.id] });
    expect(summary.decisions).toEqual([expect.objectContaining({ emailId: w.email.id, applicationId: a.id, evidence: "employer and role match" })]);
    expect((await email(w.email.id)).linkState).toBe("review");
    expect((await item(w.item.id)).resolvedAt).toBeNull();
    expect((await app(a.id)).status).toBe("open");
  });

  test("an Application whose stored role is only a line from the mail takes the role its rejection names", async () => {
    const a = await addApplication({ employer: "Larkspur Global Hospitality", role: "Larkspur Global - Application Next Steps", stage: "Assessment" }, { category: "Assessment" });
    await addWaiting({ employer: "Larkspur Global Hospitality", role: "Full Stack AI Engineer" });
    await retry();
    expect(await app(a.id)).toMatchObject({ status: "rejected", role: "Full Stack AI Engineer", stage: "Assessment" });
  });

  test("an alias the owner saves later lets the next retry link a rejection that came under another name", async () => {
    const a = await addApplication({ employer: "Harbor Camp", role: "AI Platform Engineer" });
    const w = await addWaiting({ company: "Tidewater Roads, LLC", employer: "Tidewater Roads, LLC", role: "AI Platform Engineer" });
    expect((await retry()).linked).toBe(0);

    await db.insert(employerAliases).values({ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" });
    expect(await retry()).toMatchObject({ linked: 1, applicationIds: [a.id] });
    expect(await email(w.email.id)).toMatchObject({ linkState: "linked", jobApplicationId: a.id });
    expect((await app(a.id)).status).toBe("rejected");
  });

  test("a capped run looks at the newest rejections, so one that just arrived is never stuck behind old ones", async () => {
    const a = await addApplication({ role: "Data Scientist I" });
    const stuck = await addWaiting({ role: "Quantum Engineer", receivedAt: day(5) });
    const fresh = await addWaiting({ role: "Data Scientist I", receivedAt: day(20) });

    expect(await retry({ limit: 1 })).toMatchObject({ considered: 1, linked: 1, applicationIds: [a.id] });
    expect((await email(fresh.email.id)).linkState).toBe("linked");
    expect((await email(stuck.email.id)).linkState).toBe("review");
  });

  test("a real role on the Application is never overwritten", async () => {
    const a = await addApplication({ role: "Data Platform Architect - AI Engineer" });
    await addWaiting({ role: "20417 IT - NWHS - Data Platform Architect - AI Engineer" });
    await retry();
    expect((await app(a.id)).role).toBe("Data Platform Architect - AI Engineer");
  });
});

describe("reviewInputsChangedSince", () => {
  test("a correction or a saved alias since then is a change; older ones are not", async () => {
    const since = new Date(Date.now() - 60_000);
    expect(await reviewInputsChangedSince(db as never, since)).toBe(false);
    await db.insert(employerAliases).values({ alias: "Tidewater Roads, LLC", employer: "Harbor Camp", createdAt: new Date(Date.now() - 3_600_000) });
    expect(await reviewInputsChangedSince(db as never, since)).toBe(false);
    await db.insert(linkExamples).values({ kind: "merge", fromApplicationId: 1, toApplicationId: 2 });
    expect(await reviewInputsChangedSince(db as never, since)).toBe(true);
  });
});

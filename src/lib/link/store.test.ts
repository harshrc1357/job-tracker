// Integration test of the DB adapter against a real in-process Postgres (PGlite), so
// idempotency and "nothing half-written" are checked against actual SQL, not a mock.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createRequire } from "node:module";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, test } from "vitest";
import * as schema from "@/db/schema";
import { applications, employerAliases, jobApplications, reviewItems } from "@/db/schema";
import { linkPendingEmails } from "./store";

// drizzle-kit ships CJS; importing it through vite's ESM transform breaks its fs requires.
const { pushSchema } = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

let db: ReturnType<typeof drizzle<typeof schema>>;

beforeEach(async () => {
  db = drizzle(new PGlite(), { schema });
  const { apply } = await pushSchema(schema, db as never);
  await apply();
});

let n = 0;
async function addEmail(over: Partial<typeof applications.$inferInsert> = {}) {
  n++;
  // `employer` is what the classifier read from the email; `company` is only the display
  // name. They agree unless a test says otherwise.
  const company = over.company ?? "Alderwood";
  const [row] = await db
    .insert(applications)
    .values({
      gmailMessageId: `m${n}`,
      company,
      employer: company,
      role: "Data Scientist I",
      category: "Applied",
      receivedAt: new Date(Date.UTC(2026, 8, 1, 12, n)),
      ...over,
    })
    .returning();
  return row;
}

describe("linkPendingEmails", () => {
  test("an email with no extracted employer waits in Review, even though its display company is filled in", async () => {
    // The sender-name fallback fills `company` ("Gmail", a recruiter's name). It must never
    // be mistaken for the employer.
    const e = await addEmail({ company: "Gmail", employer: null, category: "Interview" });
    const summary = await linkPendingEmails(db as never, { ownerEmail: null });
    expect(summary).toMatchObject({ created: 0, review: 1 });
    expect(await db.select().from(jobApplications)).toHaveLength(0);
    const [item] = await db.select().from(reviewItems);
    expect(item).toMatchObject({ emailId: e.id, evidence: "employer could not be resolved" });
  });

  test("the hiring platform is stored on the application", async () => {
    await addEmail({ via: "iCIMS" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    expect((await db.select().from(jobApplications))[0]).toMatchObject({ employer: "Alderwood", via: "iCIMS" });
  });

  test("creates an application for an Applied email and links the email to it", async () => {
    const e = await addEmail({ threadId: "t1" });
    const summary = await linkPendingEmails(db as never, { ownerEmail: "me@example.com" });
    const [apps] = [await db.select().from(jobApplications)];
    const [email] = await db.select().from(applications).where(eq(applications.id, e.id));
    expect(summary).toMatchObject({ created: 1, review: 0 });
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ employer: "Alderwood", role: "Data Scientist I", stage: "Applied", status: "open" });
    expect(email).toMatchObject({ linkState: "linked", jobApplicationId: apps[0].id });
  });

  test("running it twice changes nothing the second time (scenario 42)", async () => {
    await addEmail({ threadId: "t1" });
    await addEmail({ threadId: "t1", category: "Interview", role: null, interviewRound: 2 });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const before = await db.select().from(jobApplications);
    const second = await linkPendingEmails(db as never, { ownerEmail: null });
    const after = await db.select().from(jobApplications);
    expect(second).toMatchObject({ processed: 0 });
    expect(after).toEqual(before);
    expect(after[0]).toMatchObject({ stage: "Interview", interviewRound: 2 });
  });

  test("30 Applied emails in one run make 30 applications and 0 review items (scenario 41)", async () => {
    for (let i = 0; i < 30; i++) await addEmail({ company: `Company ${i}`, role: "Software Engineer" });
    const summary = await linkPendingEmails(db as never, { ownerEmail: null });
    expect(summary).toMatchObject({ created: 30, review: 0 });
    expect(await db.select().from(jobApplications)).toHaveLength(30);
    expect(await db.select().from(reviewItems)).toHaveLength(0);
  });

  test("an ambiguous email becomes a review item pointing at its candidates, and is not relinked", async () => {
    await addEmail({ role: "Data Scientist I" });
    await addEmail({ role: "ML Engineer" });
    const e = await addEmail({ category: "Interview", role: null });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const [email] = await db.select().from(applications).where(eq(applications.id, e.id));
    const items = await db.select().from(reviewItems);
    expect(email).toMatchObject({ linkState: "review", jobApplicationId: null });
    expect(items).toHaveLength(1);
    expect(items[0].emailId).toBe(e.id);
    expect((items[0].candidates as unknown[]).length).toBe(2);

    await linkPendingEmails(db as never, { ownerEmail: null });
    expect(await db.select().from(reviewItems)).toHaveLength(1);
  });

  test("review candidates point at real application ids, even for applications created in the same run", async () => {
    await addEmail({ role: "Data Scientist I" });
    await addEmail({ role: "ML Engineer" });
    await addEmail({ category: "Interview", role: null });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const realIds = (await db.select().from(jobApplications)).map((a) => a.id).sort();
    const [item] = await db.select().from(reviewItems);
    const candidateIds = (item.candidates as { applicationId: number }[]).map((c) => c.applicationId).sort();
    expect(candidateIds).toEqual(realIds);
  });

  test("a roleless rejection with two open applications closes neither", async () => {
    await addEmail({ role: "Data Scientist I" });
    await addEmail({ role: "ML Engineer" });
    await addEmail({ category: "Rejection", role: null });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const apps = await db.select().from(jobApplications);
    expect(apps.every((a) => a.status === "open")).toBe(true);
  });

  test("an alias saved in the database lets a rejection under the company's legal name close the application", async () => {
    await addEmail({ company: "Harbor Camp", role: "Data Scientist I" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    await db.insert(employerAliases).values({ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" });
    await addEmail({ company: "Tidewater Roads, LLC", role: "Data Scientist I", category: "Rejection" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const apps = await db.select().from(jobApplications);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ employer: "Harbor Camp", status: "rejected" });
  });

  test("without that alias the same rejection does not touch the application", async () => {
    await addEmail({ company: "Harbor Camp", role: "Data Scientist I" });
    await addEmail({ company: "Tidewater Roads, LLC", role: "Data Scientist I", category: "Rejection" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const [harbor] = await db.select().from(jobApplications).where(eq(jobApplications.employer, "Harbor Camp"));
    expect(harbor.status).toBe("open");
  });

  test("a later batch links against applications created by an earlier batch", async () => {
    await addEmail({ threadId: "t9" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const e = await addEmail({ threadId: "t9", category: "Assessment", role: null });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const [email] = await db.select().from(applications).where(eq(applications.id, e.id));
    const apps = await db.select().from(jobApplications);
    expect(apps).toHaveLength(1);
    expect(email.jobApplicationId).toBe(apps[0].id);
    expect(apps[0].stage).toBe("Assessment");
  });

  test("my own reply is recognised by the owner address and never moves the stage", async () => {
    await addEmail({ threadId: "t5" });
    await addEmail({ threadId: "t5", category: "Interview", role: null, fromEmail: "Me <me@example.com>" });
    await linkPendingEmails(db as never, { ownerEmail: "me@example.com" });
    const [app] = await db.select().from(jobApplications);
    expect(app.stage).toBe("Applied");
  });

  test("a Screening email moves the application to the Screening stage", async () => {
    await addEmail({ threadId: "t7" });
    await addEmail({ threadId: "t7", category: "Screening", role: null });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const apps = await db.select().from(jobApplications);
    expect(apps).toHaveLength(1);
    expect(apps[0]).toMatchObject({ stage: "Screening", status: "open" });
  });

  test("a Screening email with no Applied email before it still creates an application, flagged", async () => {
    // A recruiter reached out first, or the Applied mail never reached the inbox.
    await addEmail({ category: "Screening", role: "Data Scientist I" });
    const summary = await linkPendingEmails(db as never, { ownerEmail: null });
    expect(summary).toMatchObject({ created: 1, review: 0 });
    const [app] = await db.select().from(jobApplications);
    expect(app).toMatchObject({ employer: "Alderwood", stage: "Screening" });
    const [email] = await db.select().from(applications);
    expect(email).toMatchObject({ linkState: "linked", linkFlagged: true });
  });

  describe("Staffing/recruiter job descriptions", () => {
    const jd = (over: Partial<typeof applications.$inferInsert> = {}) =>
      addEmail({ category: "Staffing/recruiter", company: "Sutton Systems", role: "Data Engineer", threadId: "sutton-1", ...over });
    const emailRow = async (id: number) => (await db.select().from(applications).where(eq(applications.id, id)))[0];

    test("is kept but never makes an Application or a Review item", async () => {
      const e = await jd();
      const summary = await linkPendingEmails(db as never, { ownerEmail: null });
      expect(summary).toMatchObject({ ignored: 1, created: 0, review: 0 });
      expect(await emailRow(e.id)).toMatchObject({ linkState: "ignored", jobApplicationId: null });
      expect(await db.select().from(jobApplications)).toHaveLength(0);
      expect(await db.select().from(reviewItems)).toHaveLength(0);
    });

    test("when the thread later becomes a Screening, the Application is created under the agency and adopts it", async () => {
      const first = await jd();
      await linkPendingEmails(db as never, { ownerEmail: null });

      await addEmail({ category: "Screening", company: "Sutton Systems", role: "Data Engineer", threadId: "sutton-1" });
      await linkPendingEmails(db as never, { ownerEmail: null });

      const apps = await db.select().from(jobApplications);
      expect(apps).toHaveLength(1);
      expect(apps[0]).toMatchObject({ employer: "Sutton Systems", stage: "Screening" });
      expect(await emailRow(first.id)).toMatchObject({ linkState: "linked", jobApplicationId: apps[0].id });
      // Adopting is not a decision that needs a second look.
      expect(await db.select().from(reviewItems)).toHaveLength(0);
    });

    test("adopts in the same run too, and a second run changes nothing", async () => {
      const first = await jd();
      await addEmail({ category: "Interview", company: "Sutton Systems", role: "Data Engineer", threadId: "sutton-1" });
      await linkPendingEmails(db as never, { ownerEmail: null });
      const [app] = await db.select().from(jobApplications);
      expect(await emailRow(first.id)).toMatchObject({ linkState: "linked", jobApplicationId: app.id });

      const before = await db.select().from(applications);
      expect(await linkPendingEmails(db as never, { ownerEmail: null })).toMatchObject({ processed: 0 });
      expect(await db.select().from(applications)).toEqual(before);
    });

    test("a job description in a thread that never converts stays unlinked", async () => {
      const lone = await jd({ threadId: "sutton-lonely" });
      await addEmail({ category: "Screening", company: "Sutton Systems", role: "Data Engineer", threadId: "sutton-other" });
      await linkPendingEmails(db as never, { ownerEmail: null });
      expect(await emailRow(lone.id)).toMatchObject({ linkState: "ignored", jobApplicationId: null });
    });

    test("one that arrives after its thread became an Application joins it without moving the stage", async () => {
      await addEmail({ category: "Screening", company: "Sutton Systems", role: "Data Engineer", threadId: "sutton-1" });
      await linkPendingEmails(db as never, { ownerEmail: null });
      const later = await jd();
      await linkPendingEmails(db as never, { ownerEmail: null });
      const [app] = await db.select().from(jobApplications);
      expect(await emailRow(later.id)).toMatchObject({ linkState: "linked", jobApplicationId: app.id });
      expect(app.stage).toBe("Screening");
    });

    test("the client writing later from its own name is a separate Application, for the owner to Merge", async () => {
      const first = await jd();
      await addEmail({ category: "Screening", company: "Alderwood", role: "Data Engineer", threadId: "alderwood-1" });
      await linkPendingEmails(db as never, { ownerEmail: null });
      const apps = await db.select().from(jobApplications);
      expect(apps.map((a) => a.employer)).toEqual(["Alderwood"]);
      expect(await emailRow(first.id)).toMatchObject({ linkState: "ignored", jobApplicationId: null });
    });
  });

  test("verification mail is marked ignored and never creates an application", async () => {
    await addEmail({ category: "Verification" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const [email] = await db.select().from(applications);
    expect(email.linkState).toBe("ignored");
    expect(await db.select().from(jobApplications)).toHaveLength(0);
  });

  // Real rows: a ZipRecruiter alert stored as Applied (and one as Screening) made Applications for
  // Glenmoor, Kirkwood, Lowell and others. A job board's alert is not an application of the owner.
  test.each([
    ["Applied", "Glenmoor has a Principal HWIL Software Engineer opening now"],
    ["Screening", "$145/hr Embedded Software Engineers job in Fairview, CO"],
  ])("a ZipRecruiter alert stored as %s is ignored and never creates an application", async (category, subject) => {
    await addEmail({ company: "Glenmoor", category, subject, fromEmail: "ZipRecruiter <alerts@ziprecruiter.com>" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const [email] = await db.select().from(applications);
    expect(email.linkState).toBe("ignored");
    expect(email.jobApplicationId).toBeNull();
    expect(await db.select().from(jobApplications)).toHaveLength(0);
  });

  test("a ZipRecruiter confirmation of a real application still creates one", async () => {
    await addEmail({ company: "Acme", category: "Applied", subject: 'Your "AI/ML Engineer" application is complete', fromEmail: "phil@ziprecruiter.com" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    expect(await db.select().from(jobApplications)).toHaveLength(1);
  });

  test("can be scoped to specific Gmail message ids, leaving older unlinked history alone", async () => {
    await addEmail({ gmailMessageId: "old-1", company: "Old Co" });
    await addEmail({ gmailMessageId: "new-1", company: "New Co" });
    const summary = await linkPendingEmails(db as never, { ownerEmail: null, messageIds: ["new-1"] });
    const apps = await db.select().from(jobApplications);
    expect(summary.processed).toBe(1);
    expect(apps.map((a) => a.employer)).toEqual(["New Co"]);
  });

  test("can be limited to mail received since a date, so history outside the window stays unlinked", async () => {
    await addEmail({ company: "Ancient Co", receivedAt: new Date("2026-01-01T00:00:00Z") });
    await addEmail({ company: "Recent Co", receivedAt: new Date("2026-09-20T00:00:00Z") });
    await linkPendingEmails(db as never, { ownerEmail: null, since: new Date("2026-08-01T00:00:00Z") });
    expect((await db.select().from(jobApplications)).map((a) => a.employer)).toEqual(["Recent Co"]);
  });

  test("can require that employer/role extraction has run, so un-extracted history is never linked from stale guesses", async () => {
    await addEmail({ company: "Legacy Co" }); // stored before extraction existed: extractedAt null
    await addEmail({ company: "Fresh Co", extractedAt: new Date() });
    await linkPendingEmails(db as never, { ownerEmail: null, requireExtracted: true });
    expect((await db.select().from(jobApplications)).map((a) => a.employer)).toEqual(["Fresh Co"]);
    // The legacy row stays pending, and is picked up once something extracts it.
    expect((await db.select().from(applications).where(eq(applications.company, "Legacy Co")))[0].linkState).toBeNull();
  });

  test("writes nothing when another run linked the same email after this run read it", async () => {
    // Arrange: the live sync and link-history read the same pending row. The other run
    // commits first, between this run's read and its transaction.
    const e = await addEmail({ company: "Race Co" });
    const otherRunFirst = Object.create(db) as typeof db;
    otherRunFirst.transaction = (async (run: Parameters<typeof db.transaction>[0]) => {
      await linkPendingEmails(db as never, { ownerEmail: null });
      return db.transaction(run);
    }) as typeof db.transaction;

    // Act
    const summary = await linkPendingEmails(otherRunFirst as never, { ownerEmail: null });

    // Assert: one Application, not two, and this run reports no work.
    expect(summary.processed).toBe(0);
    expect(await db.select().from(jobApplications)).toHaveLength(1);
    const [row] = await db.select().from(applications).where(eq(applications.id, e.id));
    expect(row.linkState).toBe("linked");
  });

  test("respects the batch limit and leaves the rest for the next run", async () => {
    for (let i = 0; i < 5; i++) await addEmail({ company: `C${i}` });
    const first = await linkPendingEmails(db as never, { ownerEmail: null, limit: 3 });
    const second = await linkPendingEmails(db as never, { ownerEmail: null, limit: 3 });
    expect(first.processed).toBe(3);
    expect(second.processed).toBe(2);
  });
});

describe("linkPendingEmails: interviews are counted from what the mail says happened", () => {
  test("two bookings at different times make round 2; reminders and a reschedule add none", async () => {
    const day = (d: number, h = 12) => new Date(Date.UTC(2026, 8, d, h));
    await addEmail({ category: "Applied", receivedAt: day(1) });
    await addEmail({ category: "Interview", interviewEvent: "invite", receivedAt: day(2), threadId: "i1" });
    await addEmail({ category: "Interview", interviewEvent: "scheduled", receivedAt: day(3), reminderDueAt: day(5) });
    await addEmail({ category: "Reminder", interviewEvent: "reminder", receivedAt: day(4) });
    await addEmail({ category: "Interview", interviewEvent: "invite", receivedAt: day(7) });
    await addEmail({ category: "Interview", interviewEvent: "scheduled", receivedAt: day(8), reminderDueAt: day(12) });
    await addEmail({ category: "Interview", interviewEvent: "rescheduled", receivedAt: day(9), reminderDueAt: day(13) });
    await linkPendingEmails(db as never, { ownerEmail: null });
    const [stored] = await db.select().from(jobApplications);
    expect(stored).toMatchObject({ stage: "Interview", interviewRound: 2 });
  });

  test("an AI interview filed as Assessment moves the application to Interview", async () => {
    await addEmail({ category: "Applied" });
    await addEmail({ category: "Assessment", interviewEvent: "invite", subject: "AI-Led Interview Invitation from Alderwood" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    expect((await db.select().from(jobApplications))[0]).toMatchObject({ stage: "Interview", interviewRound: 1 });
  });

  test("a receipt the classifier filed as Interview does not", async () => {
    await addEmail({ category: "Interview", interviewEvent: "none", subject: "Thank you for applying to Alderwood" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    expect((await db.select().from(jobApplications))[0]).toMatchObject({ stage: "Applied", interviewRound: 0 });
  });

  test("mail stored before the column existed is read by the rules on the spot", async () => {
    await addEmail({ category: "Applied" });
    await addEmail({ category: "Reminder", interviewEvent: null, subject: "Reminder: your Alderwood interview is tomorrow" });
    await linkPendingEmails(db as never, { ownerEmail: null });
    expect((await db.select().from(jobApplications))[0]).toMatchObject({ stage: "Interview", interviewRound: 1 });
  });
});

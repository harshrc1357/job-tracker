// The assessment loader and the live linker against a real in-process Postgres (PGlite): the
// sender regex runs in SQL, and a reminder synced later must find the invite linked earlier.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createRequire } from "node:module";
import { beforeEach, describe, expect, test } from "vitest";
import * as schema from "@/db/schema";
import { applications, jobApplications } from "@/db/schema";
import { linkPendingEmails } from "@/lib/link/store";
import { loadAssessmentCounts, loadChainEmails } from "./store";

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
  const [row] = await db
    .insert(applications)
    .values({
      gmailMessageId: `m${n}`,
      company: "Alderwood",
      employer: "Alderwood",
      role: null,
      category: "Assessment",
      receivedAt: new Date(Date.UTC(2026, 8, 1, 12, n)),
      ...over,
    })
    .returning();
  return row;
}

describe("loadChainEmails", () => {
  test("reads Assessment and Reminder mail, and Applied or Interview mail only from a test platform", async () => {
    await addEmail({ subject: "Complete your assessment for Data Engineer" });
    await addEmail({ category: "Reminder", subject: "Your Alderwood Assessments Have Expired", fromEmail: "x@email.alderwood.com" });
    await addEmail({ category: "Applied", subject: "Thanks for taking the Data Engineer Challenge", fromEmail: "HackerRank <support@hackerrankforwork.com>" });
    // A video interview is an interview, whoever sends it: not part of any assessment.
    await addEmail({ category: "Applied", subject: "Thank you for submitting your video interview", fromEmail: "Hireflix <no-reply@hireflix.com>" });
    await addEmail({ category: "Applied", subject: "Thank you for your application to AI Test Engineer", fromEmail: "jobs@alderwood.com" });
    await addEmail({ category: "Rejection", subject: "Update on your assessment", fromEmail: "no-reply@hackerrank.com" });
    const chain = await loadChainEmails(db as never, { ownerEmail: null });
    expect(chain.map((c) => c.signal.event).sort()).toEqual(["expired", "invite", "submitted"]);
  });

  test("counts tests, not emails", async () => {
    await addEmail({ threadId: "t1", subject: "Complete your assessment for Data Engineer" });
    await addEmail({ threadId: "t1", subject: "Reminder: Complete your assessment for Data Engineer" });
    await addEmail({ threadId: "t1", subject: "Thanks for taking the Data Engineer Challenge" });
    await addEmail({ threadId: "t2", employer: "Foxmoor", company: "Foxmoor", subject: "Complete your assessment for Analyst" });
    expect(await loadAssessmentCounts(db as never, null)).toMatchObject({ total: 2, submitted: 1, pending: 1, emails: 4 });
  });
});

describe("live linking", () => {
  test("a role-less vendor reminder synced later joins the invite linked earlier", async () => {
    await addEmail({ category: "Applied", role: "Data Engineer", subject: "Thanks for applying", receivedAt: new Date(Date.UTC(2026, 8, 1, 8)) });
    await addEmail({ category: "Applied", role: "Product Designer", subject: "Thanks for applying", receivedAt: new Date(Date.UTC(2026, 8, 1, 9)) });
    await addEmail({ threadId: "t-invite", fromEmail: "HackerRank <support@hackerrankforwork.com>", role: "Product Designer", subject: "Alderwood invited you to take the Product Design Challenge", receivedAt: new Date(Date.UTC(2026, 8, 2)) });
    await linkPendingEmails(db as never, { ownerEmail: null });

    const reminder = await addEmail({ threadId: "t-other", employer: null, fromEmail: "HackerRank <support@hackerrankforwork.com>", subject: "Reminder: your challenge is waiting", receivedAt: new Date(Date.UTC(2026, 8, 4)) });
    await linkPendingEmails(db as never, { ownerEmail: null });

    const designer = (await db.select().from(jobApplications)).find((a) => a.role === "Product Designer")!;
    const [stored] = (await db.select().from(applications)).filter((r) => r.id === reminder.id);
    expect(stored).toMatchObject({ linkState: "linked", jobApplicationId: designer.id, linkFlagged: true });
  });
});

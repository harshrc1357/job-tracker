// Applies the assessment rules (src/lib/assessment) to mail that is already stored. New mail gets
// them in the live sync; this brings the old mail in line.
//
//   npm run assessment:relink               dry run: what would change, nothing written
//   npm run assessment:relink -- --apply    write it
//
// What --apply does, each in its own transaction:
//   1. Links assessment emails sitting in Review or ignored that now resolve to an Application
//      (a reminder joined to its invite, a vendor's submission to its test). Weak joins are flagged.
//   2. Unlinks mass mail and role-less nudges filed as Assessment (docs/assessment-link-patterns.md
//      C1-C3). An Application left with no emails is removed by the rebuild, as with any detach.
//   3. Rebuilds every Application holding an email whose kind the new rules read differently (an
//      expiry mail filed as Reminder is now an assessment step; a receipt filed as Assessment is
//      Applied), so its stage is recomputed. A stage set by hand is kept.
// Links that the rules would place on ANOTHER Application are only listed: moving a linked email is
// the owner's call, from the application page.

import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "../src/db/client.js";
import { applications, reviewItems } from "../src/db/schema.js";
import { CATEGORIES, type Category } from "../src/lib/categories.js";
import { rebuild } from "../src/lib/link/actions.js";
import { kindOf } from "../src/lib/link/kindOf.js";
import { loadEmployerAliases } from "../src/lib/link/store.js";
import { KIND_BY_CATEGORY } from "../src/lib/link/types.js";
import { CERTAIN_RULES, countAssessments, groupAssessments } from "../src/lib/assessment/group.js";
import { loadAppsForAssessment, loadChainEmails } from "../src/lib/assessment/store.js";

const apply = process.argv.includes("--apply");
const log = (m: string) => process.stdout.write(`${m}\n`);
const owner = process.env.OWNER_EMAIL ?? null;

await loadEmployerAliases(db);
const chain = await loadChainEmails(db, { ownerEmail: owner });
const apps = await loadAppsForAssessment(db);
const rejected = new Set(apps.filter((a) => a.rejected).map((a) => a.id));
const { assessments, placements } = groupAssessments(chain, apps);
const counts = countAssessments(assessments, rejected);

log(`assessment emails: ${chain.length}`);
log(`distinct assessments: ${counts.total} (pending ${counts.pending}, submitted ${counts.submitted}, expired ${counts.expired}, cancelled ${counts.cancelled}, not tied to an application ${counts.unlinked})`);
log(`by rule: ${Object.entries(placements.reduce<Record<string, number>>((m, p) => ({ ...m, [p.rule]: (m[p.rule] ?? 0) + 1 }), {})).map(([k, v]) => `${k} ${v}`).join(", ")}`);

// The stored state of every email the rules touch.
const ids = chain.map((c) => c.emailId);
const stored = new Map(
  (ids.length
    ? await db.select({ id: applications.id, linkState: applications.linkState, appId: applications.jobApplicationId }).from(applications).where(inArray(applications.id, ids))
    : []
  ).map((r) => [r.id, r]),
);

// 1 and the listed disagreements.
const toLink: { emailId: number; applicationId: number; certain: boolean; rule: string }[] = [];
const disagreements: string[] = [];
for (const p of placements) {
  const row = stored.get(p.emailId);
  if (!row || p.applicationId === null) continue;
  if (row.linkState !== "linked") toLink.push({ emailId: p.emailId, applicationId: p.applicationId, certain: CERTAIN_RULES.includes(p.rule), rule: p.rule });
  else if (row.appId !== p.applicationId && CERTAIN_RULES.includes(p.rule) && p.rule !== "application") {
    disagreements.push(`email ${p.emailId}: linked to ${row.appId}, its assessment (${p.rule}) is on ${p.applicationId}`);
  }
}
log(`\n1. would link ${toLink.length} unlinked assessment emails:`);
for (const t of toLink) log(`   email ${t.emailId} -> application ${t.applicationId} (${t.rule}${t.certain ? "" : ", flagged"})`);
log(`\nlisted only, ${disagreements.length} linked emails whose assessment points elsewhere:`);
for (const d of disagreements) log(`   ${d}`);

// 2 and 3: every linked email in a category the rules re-read, whose kind is now different.
const reread = await db
  .select()
  .from(applications)
  .where(and(eq(applications.linkState, "linked"), inArray(applications.category, ["Assessment", "Reminder", "Applied", "Interview"])));
const toUnlink: { emailId: number; appId: number }[] = [];
const toRebuild = new Set<number>();
for (const r of reread) {
  if (r.jobApplicationId === null || !(CATEGORIES as readonly string[]).includes(r.category)) continue;
  const before = KIND_BY_CATEGORY[r.category as Category];
  const now = kindOf(r);
  if (now === before) continue;
  if (now === "marketing" && r.category === "Assessment") toUnlink.push({ emailId: r.id, appId: r.jobApplicationId });
  else toRebuild.add(r.jobApplicationId);
}
for (const u of toUnlink) toRebuild.add(u.appId);
log(`\n2. would unlink ${toUnlink.length} mass or role-less mails filed as Assessment: ${toUnlink.map((u) => u.emailId).join(", ")}`);
log(`\n3. would rebuild ${toRebuild.size} applications whose emails are read differently: ${[...toRebuild].join(", ")}`);

if (!apply) {
  log("\ndry run: nothing written. Run with --apply to write it.");
  process.exit(0);
}

for (const t of toLink) {
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(applications)
      .set({
        linkState: "linked",
        jobApplicationId: t.applicationId,
        linkConfidence: t.certain ? 0.92 : 0.78,
        linkEvidence: `assessment: joined by ${t.rule} (assessment:relink)`,
        linkFlagged: !t.certain,
      })
      .where(and(eq(applications.id, t.emailId), isNull(applications.jobApplicationId)))
      .returning({ id: applications.id });
    if (updated.length === 0) return;
    await tx.update(reviewItems).set({ resolvedAt: new Date() }).where(and(eq(reviewItems.emailId, t.emailId), isNull(reviewItems.resolvedAt)));
    await rebuild(tx, t.applicationId);
  });
}
for (const u of toUnlink) {
  await db.transaction(async (tx) => {
    await tx
      .update(applications)
      .set({ linkState: "ignored", jobApplicationId: null, linkEvidence: "mass mail or a nudge naming nothing (assessment:relink)", linkFlagged: false })
      .where(eq(applications.id, u.emailId));
  });
}
for (const appId of toRebuild) await db.transaction((tx) => rebuild(tx, appId));
log(`\nwritten: ${toLink.length} linked, ${toUnlink.length} unlinked, ${toRebuild.size} rebuilt.`);
process.exit(0);

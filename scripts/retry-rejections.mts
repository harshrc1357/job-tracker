// Gives the rejections waiting in Review another look, with the Linker's current rules, and links
// the ones it now decides. The live sync does this for the last 30 days on its own; this is for the
// older backlog, or for a narrow run after a rule changes. Nothing else in Review is touched, and a
// rejection the Linker still will not decide stays there.
//
// Usage:
//   npm run retry:rejections -- --dry-run              what would be linked, writes nothing
//   npm run retry:rejections -- --dry-run --days=90    only rejections from the last 90 days
//   npm run retry:rejections -- --email=8087,3561      only these emails (ids from the Inbox)
//   npm run retry:rejections                           link everything it now decides

import { db } from "../src/db/client.js";
import { retryReviewedRejections } from "../src/lib/link/retry.js";

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const dryRun = process.argv.includes("--dry-run");
const days = Number(arg("days")) || null;
const emailIds = arg("email")?.split(",").map(Number).filter(Number.isInteger);

const summary = await retryReviewedRejections(db, {
  ownerEmail: process.env.OWNER_EMAIL ?? null,
  since: days ? new Date(Date.now() - days * 86_400_000) : undefined,
  emailIds,
  // The whole backlog in one pass: planLinks decides them in time order against the same Applications.
  limit: 10_000,
  dryRun,
});

const verb = dryRun ? "would link" : "linked";
console.log(`${summary.considered} rejections waiting in Review were looked at; ${verb} ${summary.linked}.`);
for (const d of summary.decisions) {
  console.log(`  email ${d.emailId} -> application ${d.applicationId}  (${d.confidence.toFixed(2)}${d.flagged ? ", flagged" : ""}) ${d.evidence}`);
}
process.exit(0);

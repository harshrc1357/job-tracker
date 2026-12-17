// Adds applications.interview_event, what each email says happened to an interview
// (src/lib/interview/events.ts). Additive and idempotent, and deliberately NOT drizzle-kit push,
// for the same reason as migrate-linking.mjs. Nothing existing is dropped or rewritten.
//
// Run it BEFORE deploying the code that reads the column: every query that selects whole email
// rows names it. Then label the stored mail with: npm run backfill:interviews
//
// Usage: npm run migrate:interview-events
import postgres from "postgres";
import { STATEMENTS } from "./lib/interviewEventStatements.mjs";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, connect_timeout: 15 });

try {
  for (const statement of STATEMENTS) {
    await sql.unsafe(statement);
    console.log("ok:", statement.split("\n")[0].trim());
  }
  const [row] = await sql`SELECT count(*)::int AS total, count(interview_event)::int AS labelled FROM applications`;
  console.log(`\napplications: ${row.total} rows, ${row.labelled} with an interview event`);
} finally {
  await sql.end();
}

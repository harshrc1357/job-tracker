// Adds employer_aliases: the owner's own "this name is that company" pairs, such as a legal
// entity that sends the rejections for a brand you applied to. They live in the database,
// not in normalize.ts, because the repository is public and they name real companies.
// Additive and idempotent, and deliberately NOT drizzle-kit push, for the same reason as
// migrate-linking.mjs. Nothing existing is dropped or rewritten.
//
// The code runs without the table too: the Linker then uses only the built-in aliases. So the
// order of deploy and migration does not matter.
//
// Usage: npm run migrate:employer-aliases, then npm run db:secure
// Add an alias:  INSERT INTO employer_aliases (alias, employer) VALUES ('Legal Name, LLC', 'Brand');
import postgres from "postgres";
import { STATEMENTS } from "./lib/employerAliasesStatements.mjs";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, connect_timeout: 15 });

try {
  for (const statement of STATEMENTS) {
    await sql.unsafe(statement);
    console.log("ok:", statement.split("\n")[0].trim());
  }
  const [row] = await sql`SELECT count(*)::int AS total FROM employer_aliases`;
  console.log(`\nemployer_aliases rows: ${row.total}`);
  console.log("Now run: npm run db:secure   (revokes anon/authenticated grants on the new table)");
} finally {
  await sql.end();
}

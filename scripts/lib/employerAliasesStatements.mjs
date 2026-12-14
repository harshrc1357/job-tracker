// SQL for the owner's employer aliases (employer_aliases in src/db/schema.ts). Kept apart from
// the runner so a test can apply exactly these statements. Additive and idempotent.
export const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS employer_aliases (
     id serial PRIMARY KEY,
     alias text NOT NULL,
     employer text NOT NULL,
     created_at timestamptz NOT NULL DEFAULT now(),
     CONSTRAINT employer_aliases_alias_unique UNIQUE (alias)
   )`,
  // Same lockdown as every other table (see secure-database.mjs). The app connects as the
  // owner and bypasses Row Level Security; the anon key gets nothing.
  `ALTER TABLE employer_aliases ENABLE ROW LEVEL SECURITY`,
];

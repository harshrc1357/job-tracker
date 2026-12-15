// The owner's employer aliases: the hand-written migration matches the schema, the Linker
// reads the table on every run, and a database without the table still links.
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createRequire } from "node:module";
import { afterEach, describe, expect, test } from "vitest";
import * as schema from "@/db/schema";
import { employerAliases } from "@/db/schema";
import { STATEMENTS } from "../../../scripts/lib/employerAliasesStatements.mjs";
import { sameEmployer, setOwnerAliases } from "./normalize";
import { loadEmployerAliases } from "./store";

const { pushSchema } = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");

afterEach(() => setOwnerAliases([]));

async function migrated() {
  const pg = new PGlite();
  for (const statement of [...STATEMENTS, ...STATEMENTS] as string[]) await pg.exec(statement);
  return { pg, db: drizzle(pg, { schema }) };
}

const shape = async (pg: PGlite) => ({
  columns: (await pg.query(`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
                            WHERE table_name = 'employer_aliases' ORDER BY column_name`)).rows,
  constraints: (await pg.query(`SELECT conname, contype FROM pg_constraint
                                WHERE conrelid = 'employer_aliases'::regclass ORDER BY conname`)).rows,
});

describe("employer_aliases", () => {
  test("the migration, run twice, builds the same table as the schema", async () => {
    const pushed = new PGlite();
    await (await pushSchema(schema, drizzle(pushed, { schema }) as never)).apply();
    const { pg } = await migrated();
    expect(await shape(pg)).toEqual(await shape(pushed));
  });

  test("a saved alias is read on the next load, and one alias cannot point at two employers", async () => {
    const { db } = await migrated();
    await db.insert(employerAliases).values({ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" });
    expect(sameEmployer("Tidewater Roads, LLC", "Harbor Camp")).toBe(false);

    await loadEmployerAliases(db as never);
    expect(sameEmployer("Tidewater Roads, LLC", "Harbor Camp")).toBe(true);

    await expect(db.insert(employerAliases).values({ alias: "Tidewater Roads, LLC", employer: "Elsewhere" })).rejects.toThrow();
  });

  test("removing the row removes the alias on the next load", async () => {
    const { db } = await migrated();
    await db.insert(employerAliases).values({ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" });
    await loadEmployerAliases(db as never);
    await db.delete(employerAliases);
    await loadEmployerAliases(db as never);
    expect(sameEmployer("Tidewater Roads, LLC", "Harbor Camp")).toBe(false);
  });

  test("before the migration has run, loading falls back to the built-in aliases instead of failing", async () => {
    setOwnerAliases([{ alias: "Tidewater Roads, LLC", employer: "Harbor Camp" }]);
    await expect(loadEmployerAliases(drizzle(new PGlite(), { schema }) as never)).resolves.toBeUndefined();
    expect(sameEmployer("Tidewater Roads, LLC", "Harbor Camp")).toBe(false);
  });

  test("any other database error is not swallowed", async () => {
    const broken = { select: () => ({ from: () => Promise.reject(Object.assign(new Error("connection lost"), { code: "57P01" })) }) };
    await expect(loadEmployerAliases(broken as never)).rejects.toThrow("connection lost");
  });
});

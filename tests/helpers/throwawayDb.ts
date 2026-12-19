// A throwaway database next to the configured one, migrated and seeded, for tests that write or need the full seed.
// The demo database is never touched. `available` is false when Postgres is not reachable (tests then skip).
import { spawnSync } from "node:child_process";
import postgres from "postgres";

const base = process.env.DATABASE_URL ?? "postgres://cpr:cpr@localhost:5433/cpr";

export async function throwawayDb(tag: string, opts: { lite: boolean }) {
  const name = `cpr_${tag}_${process.pid}_${Date.now() % 100000}`;
  const url = Object.assign(new URL(base), { pathname: `/${name}` }).toString();
  const admin = postgres(base, { max: 1, connect_timeout: 3, onnotice: () => {} });
  const available = await admin`select 1`.then(() => true, () => false);
  let sql: postgres.Sql | null = null;

  const run = (script: string) => {
    // SEED_LITE=1: no sales rows. Full seeds also skip rewriting docs/demo-data.md (SEED_NO_DOC=1).
    const env = { ...process.env, DATABASE_URL: url, SEED_LITE: opts.lite ? "1" : "0", SEED_NO_DOC: "1" };
    const r = spawnSync(process.execPath, ["node_modules/tsx/dist/cli.mjs", script], { env, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`${script} failed: ${r.stderr || r.stdout}`);
  };

  return {
    available,
    /** Creates, migrates and seeds the database, and points the app's db client at it (call before importing app modules). */
    async setUp() {
      // the app's db client connects when its module is first imported: if a test file imported app code at the top,
      // the client already points at the configured (demo) database and the test would write there. Refuse.
      if ((globalThis as { __cprSql?: unknown }).__cprSql) {
        throw new Error("The app's db client was loaded before setUp() and points at the configured database. Import app modules only after setUp() (use await import(...)).");
      }
      await admin.unsafe(`create database ${name}`);
      run("scripts/migrate.ts");
      run("scripts/seed.ts");
      process.env.DATABASE_URL = url;
      sql = postgres(url, { max: 2, onnotice: () => {} });
      return sql;
    },
    async tearDown() {
      if (available) {
        await (await import("@/db/client")).sql.end().catch(() => {});
        await sql?.end();
        await admin.unsafe(`drop database if exists ${name} with (force)`);
      }
      await admin.end();
    },
  };
}

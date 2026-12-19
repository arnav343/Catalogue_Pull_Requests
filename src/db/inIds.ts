import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * `column = any($1::int[])`: one array parameter instead of one parameter per ID. `inArray` expands to `in ($1, $2, …)`
 * and Postgres accepts at most 65,535 parameters, so a revert, merge or bisect over a large catalogue would fail.
 */
export function inIds(column: AnyColumn, ids: Iterable<number>): SQL {
  return sql`${column} = any(${sql.param([...ids])}::int[])`;
}

import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

export const DATABASE_URL = process.env.DATABASE_URL ?? "postgres://cpr:cpr@localhost:5433/cpr";

// Reuse one connection pool across hot reloads in development.
const globalForDb = globalThis as unknown as { __cprSql?: ReturnType<typeof postgres> };
export const sql = globalForDb.__cprSql ?? postgres(DATABASE_URL, { max: 10, onnotice: () => {} });
if (process.env.NODE_ENV !== "production") globalForDb.__cprSql = sql;

export const db = drizzle(sql, { schema });
export type Database = typeof db;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type Executor = Database | Transaction;

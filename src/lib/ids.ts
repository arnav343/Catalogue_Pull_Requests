// Page IDs come from the URL: anything that is not a positive whole number (fits a Postgres integer) is a 404,
// not a database error.
import { notFound } from "next/navigation";

export function parseId(raw: string): number | null {
  if (!/^\d{1,10}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 && n <= 2_147_483_647 ? n : null;
}

export function validId(raw: string): number {
  return parseId(raw) ?? notFound();
}

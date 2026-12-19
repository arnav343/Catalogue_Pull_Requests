// The client's Intershop names for our fields. Without config/intershop-mapping.json every field keeps its own key
// (fine for a demo, and the export says so). For a real client, copy config/intershop-mapping.example.json, rename
// the attributes to the client's ICM attribute names and add their length limits.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { INTERSHOP_LOCALES, OWN_ELEMENTS } from "./intershop";
import type { IntershopMapping } from "./intershopCheck";

const fileSchema = z.object({
  attributes: z.record(z.string(), z.object({ name: z.string().min(1), maxLength: z.number().int().positive().optional() })),
  locales: z.record(z.string(), z.string()).optional(),
});

export function loadIntershopMapping(attributeKeys: string[], dir = process.cwd()): { mapping: IntershopMapping; source: "file" | "default" } {
  const file = join(dir, "config", "intershop-mapping.json");
  if (!existsSync(file)) {
    return { source: "default", mapping: { attributes: Object.fromEntries(attributeKeys.map((k) => [k, { name: k }])), locales: INTERSHOP_LOCALES, elements: OWN_ELEMENTS } };
  }
  const parsed = fileSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  return { source: "file", mapping: { attributes: parsed.attributes, locales: { ...INTERSHOP_LOCALES, ...parsed.locales }, elements: OWN_ELEMENTS } };
}

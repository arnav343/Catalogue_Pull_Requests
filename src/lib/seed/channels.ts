// Channel configuration: how product fields map to each channel's output, and the rules each output must pass.
import { COLOURS, LEAVES } from "./catalogue";

export type ChannelKey = "marketplace" | "b2b_shop" | "ads" | "pdf_catalogue" | "translations";
export type Transform = "text" | "number" | "enum_map" | "concat";
export type RuleType = "required" | "allowed_values" | "max_length" | "regex" | "range" | "not_empty_facet" | "gte_field" | "all_locales";

export interface MappingDef { attributeKey: string; outputField: string; transform: Transform; params: Record<string, unknown> }
export interface RuleDef { ruleType: RuleType; field: string; params: Record<string, unknown>; severity: "error" | "warning"; description: string }
export interface ChannelDef { key: ChannelKey; name: string; mappings: MappingDef[]; rules: RuleDef[] }

/** Marketplace taxonomy: every seeded category path except the one created by the day-62 remap. */
export const MARKETPLACE_TAXONOMY: Record<string, string> = Object.fromEntries(
  LEAVES.filter((l) => l.marketplacePath).map((l) => [l.path, l.marketplacePath as string]),
);

/** B2B shop colour facet: exact (case-sensitive) colour values become facet values. */
const COLOUR_FACET: Record<string, string> = Object.fromEntries(COLOURS.map((c) => [c, c]));

const m = (attributeKey: string, outputField: string, transform: Transform = "text", params: Record<string, unknown> = {}): MappingDef =>
  ({ attributeKey, outputField, transform, params });

export const CHANNELS: ChannelDef[] = [
  {
    key: "marketplace", name: "Marketplace",
    mappings: [
      m("name", "title", "text", { locale: "en", override: "title_marketplace" }), m("gtin", "gtin"), m("colour", "colour"),
      m("category_path", "category", "enum_map", { map: MARKETPLACE_TAXONOMY }),
      m("list_price", "price", "number"), m("images_count", "images", "number"), m("brand", "brand"), m("image_url", "image"),
    ],
    rules: [
      { ruleType: "required", field: "gtin", params: {}, severity: "error", description: "GTIN is required" },
      { ruleType: "max_length", field: "title", params: { max: 150 }, severity: "error", description: "Title must be at most 150 characters" },
      { ruleType: "allowed_values", field: "colour", params: { values: [...COLOURS] }, severity: "error", description: "Colour must be one of the marketplace's allowed values" },
      { ruleType: "required", field: "category", params: {}, severity: "error", description: "Category must map to the marketplace taxonomy" },
    ],
  },
  {
    key: "b2b_shop", name: "B2B shop",
    mappings: [
      m("name", "name", "text", { locale: "en" }), m("category_path", "category"), m("net_price", "price", "number"),
      m("colour", "facet_colour", "enum_map", { map: COLOUR_FACET }), m("material", "facet_material"), m("size", "facet_size"),
    ],
    rules: [
      { ruleType: "not_empty_facet", field: "facet_colour", params: { groupBy: "category" }, severity: "error", description: "Colour filter must not be empty in any category" },
      { ruleType: "not_empty_facet", field: "facet_material", params: { groupBy: "category" }, severity: "error", description: "Material filter must not be empty in any category" },
      { ruleType: "not_empty_facet", field: "facet_size", params: { groupBy: "category" }, severity: "error", description: "Size filter must not be empty in any category" },
    ],
  },
  {
    key: "ads", name: "Shopping ads",
    mappings: [
      m("name", "title", "text", { locale: "en" }), m("list_price", "price", "number"),
      m("min_advertised_price", "min_advertised_price", "number"), m("images_count", "images", "number"),
    ],
    rules: [
      { ruleType: "range", field: "price", params: { min: 0.01 }, severity: "error", description: "Price must be greater than 0" },
      { ruleType: "gte_field", field: "price", params: { other: "min_advertised_price" }, severity: "error", description: "Price must not be below the minimum advertised price" },
      { ruleType: "range", field: "images", params: { min: 1 }, severity: "error", description: "At least one image is required" },
    ],
  },
  {
    key: "pdf_catalogue", name: "PDF catalogue",
    mappings: [
      m("name", "name", "text", { locale: "en" }), m("description", "description", "text", { locale: "en" }),
      m("pack_qty", "pack_qty", "number"), m("weight_kg", "weight_kg", "number"), m("net_price", "price", "number"), m("image_url", "image"),
    ],
    rules: [
      { ruleType: "max_length", field: "description", params: { max: 400 }, severity: "error", description: "Description must be at most 400 characters" },
      { ruleType: "required", field: "pack_qty", params: {}, severity: "error", description: "Pack quantity is required" },
    ],
  },
  {
    key: "translations", name: "Translations (en/fr/es)",
    mappings: (["en", "fr", "es"] as const).flatMap((loc) => [
      m("name", `name_${loc}`, "text", { locale: loc }), m("description", `description_${loc}`, "text", { locale: loc }),
    ]),
    rules: [
      { ruleType: "all_locales", field: "name", params: { locales: ["en", "fr", "es"] }, severity: "error", description: "Name must exist in en, fr and es" },
      { ruleType: "all_locales", field: "description", params: { locales: ["en", "fr", "es"] }, severity: "error", description: "Description must exist in en, fr and es" },
    ],
  },
];

/** Channels that report sales (the PDF catalogue and translations do not sell). */
export const SELLING_CHANNELS: ChannelKey[] = ["marketplace", "b2b_shop", "ads"];

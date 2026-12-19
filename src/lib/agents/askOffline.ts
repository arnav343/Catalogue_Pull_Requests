// Ask without a model: recognises the common kinds of question by their words, calls the same tools as the AI path
// and writes the answer from a template. Used when there is no API key, and as a fallback when the model call fails.
// It understands less (no free-form questions), but every number in its answers comes from the app's own tools.
import { loadChannels } from "../pr/service";
import type { AnyTool } from "./runtime";

type Json = Record<string, unknown>;

export const OFFLINE_HELP = [
  "“Why did paper sales drop on the marketplace?” (bisect)",
  "“Where are we losing sales?” (scan for drops)",
  "“Which supplier A products have no GTIN?” (product search)",
  "“What is the marketplace rejecting?” (channel problems)",
  "“Raise toner prices by 5%” (opens a price-rule PR)",
  "“Where did the 2.5 kg weight of VTA-1003 come from?” (blame)",
  "“What did PR #28 do to sales?” / “Revert PR #28”",
];

const words = (s: string) => s.toLowerCase().match(/[a-z0-9]+/g)?.map((w) => w.replace(/(?<=..)s$/, "")) ?? [];
const pct = (n: unknown) => `${Math.round(Number(n))}%`;
const eur = (n: unknown) => `€${Math.round(Math.abs(Number(n))).toLocaleString("en")}`;

/** The category whose last part best matches the question ("paper" → Office > Paper, "toner" → … > Toner Cartridges). */
export function matchCategory(question: string, categories: string[]): string | null {
  const q = new Set(words(question));
  // parents count too: products sit in "Office > Paper > Copy Paper", the question may mean "Office > Paper"
  const all = new Set(categories.flatMap((c) => c.split(" > ").map((_, i, parts) => parts.slice(0, i + 1).join(" > "))));
  let best: { c: string; score: number } | null = null;
  for (const c of all) {
    const leaf = words(c.split(">").at(-1)!);
    const hit = leaf.filter((w) => q.has(w)).length;
    if (!hit) continue;
    // most matched words first, then a fully matched name, then the broader category
    const score = hit * 10 + hit / leaf.length - c.split(">").length * 0.01;
    if (!best || score > best.score) best = { c, score };
  }
  return best?.c ?? null;
}

export function matchChannel(question: string, channels: Array<{ key: string; name: string }>): string | null {
  const q = question.toLowerCase();
  const hit = channels.find((c) => q.includes(c.key.replace(/_/g, " ")) || q.includes(c.name.toLowerCase()))
    ?? channels.find((c) => words(c.name).some((w) => w.length > 3 && words(q).includes(w)));
  return hit?.key ?? null;
}

export async function offlineAnswer(question: string, tools: AnyTool[]): Promise<string> {
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const call = async (name: string, input: Json): Promise<Json | string> => {
    const out = (await tool(name).run(tool(name).input.parse(input))).content;
    try { return JSON.parse(out) as Json; } catch { return out; }
  };
  const opts = (await call("list_options", {})) as { channels: Array<{ key: string; name: string }>; categories: string[]; suppliers: string[]; attributes: string[] };
  const q = question.toLowerCase();
  const category = matchCategory(question, opts.categories);
  const channel = matchChannel(question, opts.channels);
  const channelName = (k: unknown) => opts.channels.find((c) => c.key === k)?.name ?? String(k);
  const prNum = /(?:pr\s*#?|#)(\d+)/i.exec(question)?.[1];
  const sku = /\b[A-Z]{3}-\d{4}\b/i.exec(question)?.[0]?.toUpperCase();

  // revert PR #N
  if (prNum && /\brevert|undo\b/.test(q)) {
    const r = await call("propose_revert", { prId: Number(prNum) });
    if (typeof r === "string") return r;
    return `Opened [PR #${r.prId}](${r.link}) that reverts PR #${prNum}${r.alreadyOpen ? " (it was already open)" : ""}. ${impactLine(r, channelName)} Nothing is published until a person merges it.`;
  }
  // what did PR #N do
  if (prNum) {
    const r = await call("release_results", { prId: Number(prNum) });
    if (typeof r === "string") return r;
    const lines = (r.channels as Json[]).map((c) => `- ${channelName(c.channel)}: **${String(c.verdict).replace(/_/g, " ")}**${c.liftPct !== null ? ` (${Number(c.liftPct) > 0 ? "+" : ""}${c.liftPct}%${c.eurPerDay !== null ? `, about ${eur(c.eurPerDay)} a day` : ""})` : ""}`);
    return `${r.release}, released ${r.date}:\n${lines.join("\n")}\n\n[See the full results](${r.link})`;
  }
  // price rule: raise / lower … by N%
  const price = /\b(raise|increase|lift|lower|reduce|cut|decrease|discount|drop)\b[^%€\d-]*?(-?\d+(?:[.,]\d+)?)\s*(%|percent|€|eur)/i.exec(question);
  if (price) {
    if (!category) return `Which category? I couldn't find one in your question. Categories: ${opts.categories.slice(0, 12).join(", ")}, …`;
    const down = /lower|reduce|cut|decrease|discount|drop/i.test(price[1]);
    const amount = Math.abs(Number(price[2].replace(",", "."))) * (down ? -1 : 1);
    const r = await call("propose_price_rule", { category, amount, mode: /%|percent/i.test(price[3]) ? "percent" : "fixed" });
    if (typeof r === "string") return r;
    return `Opened [PR #${r.prId}](${r.link}): list price ${amount > 0 ? "+" : "−"}${Math.abs(amount)}${/%|percent/i.test(price[3]) ? "%" : " €"} in ${category}. ${impactLine(r, channelName)} It is waiting for review: nothing is published until a person merges it.`;
  }
  // blame: where did X come from
  if (sku && /come from|where did|why is|why does|blame|who (set|changed)/.test(q)) {
    const channels = await loadChannels();
    const qw = new Set(words(question));
    const mappings = channels.flatMap((c) => c.mappings.map((m) => ({ channel: c.key, m })));
    const pick = mappings.find((x) => (!channel || x.channel === channel) && words(x.m.attributeKey).some((w) => w.length > 3 && qw.has(w)))
      ?? mappings.find((x) => words(x.m.attributeKey).some((w) => w.length > 3 && qw.has(w)));
    if (!pick) return `Which value of ${sku}? Name the field, e.g. “the weight of ${sku}” or “the title of ${sku}”.`;
    const r = await call("blame_value", { sku, channel: pick.channel, outputField: pick.m.outputField });
    if (typeof r === "string") return r;
    const copies = (r.copiedInto as Json[]).map((c) => `${c.field}${c.writtenBy ? ` (${c.writtenBy})` : ""}`);
    return `${sku} shows **${r.value}** as ${pick.m.outputField} in ${channelName(pick.channel)}. It comes from ${r.source}, introduced by **${r.introducedBy ?? "the first import"}**.${copies.length ? `\n\nThe same value was copied into: ${copies.join("; ")}.` : ""}\n\n[Open blame](${r.link})`;
  }
  // missing attribute: products with no GTIN …
  const missing = /\b(?:no|missing|without|lack(?:ing)?)\s+(?:an?\s+)?([a-z_]+)/i.exec(question)?.[1];
  const supplier = /\bsupplier\s+([a-z0-9]+)\b/i.exec(question)?.[1];
  if (missing && !/\bsales?\b/.test(q)) {
    const key = opts.attributes.map((a) => a.split(" ")[0]).find((k) => k === missing.toLowerCase() || k.startsWith(missing.toLowerCase().replace(/s$/, "")));
    if (!key) return `I don't know an attribute called “${missing}”. Attributes: ${opts.attributes.map((a) => a.split(" ")[0]).join(", ")}.`;
    const r = (await call("find_products", { missingAttribute: key, ...(supplier ? { supplier: supplier.toUpperCase() } : {}), ...(category ? { category } : {}) })) as Json;
    const items = (r.products as Json[]).slice(0, 10).map((p) => `- [${p.sku}](${p.link}) ${p.name} (supplier ${p.supplier})`);
    return `**${r.count}** live product${r.count === 1 ? "" : "s"}${supplier ? ` from supplier ${supplier.toUpperCase()}` : ""}${category ? ` in ${category}` : ""} ${r.count === 1 ? "has" : "have"} no ${key}${r.count ? ":" : "."}\n${items.join("\n")}${Number(r.count) > 10 ? `\n- … and ${Number(r.count) - 10} more` : ""}${r.count ? "\n\nAn agent must not invent these values: ask the supplier to send them in the next feed." : ""}`;
  }
  // sales drops
  if (/\b(drop|dropp|fell|fall|declin|lose|losing|lost|down)\w*\b/.test(q) && /\bsales?|revenue\b/.test(q + " sales")) {
    if (category) {
      const ch = channel ?? "marketplace";
      const r = (await call("run_bisect", { channel: ch, category })) as Json;
      const cp = r.changePoint as Json | null;
      const top = (r.candidates as Json[])[0];
      if (!cp) return `I found no clear drop in ${category} on ${channelName(ch)} in the last 7 weeks. [Open bisect](${r.link})`;
      const cause = top ? `Most likely cause: ${top.link ? `[${top.cause}](${top.link})` : `**${top.cause}**`} (${top.confidence} confidence, explains ${pct(top.explainsPct)} of the drop)${top.caveat ? `. Note: ${top.caveat}` : ""}.` : "No release explains it.";
      return `${category} revenue on ${channelName(ch)} dropped **${cp.dropPct}%** from ${cp.date}${cp.kind === "gradual" ? " (gradually)" : ""}. ${cause}${top?.prId ? ` You can ask me to “revert PR #${top.prId}”.` : ""}\n\n[Open the bisect](${r.link})`;
    }
    const r = (await call("find_sales_drops", {})) as Json;
    const drops = r.drops as Json[];
    if (!drops.length) return "No unexplained sales drops in the last 14 days.";
    return `Where sales dropped in the last 14 days:\n${drops.map((d) => `- ${d.category} on ${channelName(d.channel)}: −${d.dropPct}%, about ${eur(d.lostPerDayEur)} a day`).join("\n")}\n\nAsk “why did ${String(drops[0].category).split(">").at(-1)!.trim().toLowerCase()} sales drop on ${channelName(drops[0].channel).toLowerCase()}?” to find the cause.`;
  }
  // channel problems
  if (/\b(reject|error|problem|fail|issue|wrong|broken)\w*\b/.test(q)) {
    const r = (await call("channel_problems", channel ? { channel } : {})) as Json;
    const probs = (r.problems as Json[]).sort((a, b) => Number(b.failing) - Number(a.failing));
    if (!probs.length) return `Nothing is failing${channel ? ` on ${channelName(channel)}` : ""} right now.`;
    return `What ${channel ? channelName(channel) : "the channels"} reject${channel ? "s" : ""} on main right now:\n${probs.slice(0, 8).map((p) => `- ${p.channelName}: ${p.rule}: **${p.failing}** product${p.failing === 1 ? "" : "s"}`).join("\n")}\n\n[Open Channels](${r.link}) to run the Fix-it agent on a rule.`;
  }
  return `Without an API key I understand a few kinds of question:\n${OFFLINE_HELP.map((h) => `- ${h}`).join("\n")}`;
}

function impactLine(r: Json, channelName: (k: unknown) => string): string {
  const chs = (r.channels as Json[] | undefined) ?? [];
  const parts = chs.filter((c) => Number(c.newErrors) || Number(c.listingsRejected) || Number(c.listingsRestored) || Number(c.fixedErrors))
    .map((c) => `${channelName(c.channel)}: ${[Number(c.listingsRejected) && `${c.listingsRejected} listings rejected`, Number(c.listingsRestored) && `${c.listingsRestored} listings restored`, Number(c.newErrors) && `${c.newErrors} new errors`, Number(c.fixedErrors) && `${c.fixedErrors} errors fixed`].filter(Boolean).join(", ")}`);
  const breaking = Number(r.breakingProducts ?? 0);
  return `Impact preview: ${breaking ? `**${breaking} products would break**` : "no product breaks"}${parts.length ? ` (${parts.join("; ")})` : ""}.`;
}

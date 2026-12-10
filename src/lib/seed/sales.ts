// 90 days of daily sales per product × selling channel, with weekly seasonality and noise.
// Incident 4: products remapped out of the marketplace taxonomy on day 62 stop selling on the
// marketplace from day 63. Their share is calibrated to ~30% of their top category's marketplace revenue.
// Incident 6: listings rejected by the marketplace's 60-character title limit (day 74) stop selling there from day 75.
import { Rng, round2 } from "./rng";
import { SELLING_CHANNELS, type ChannelKey } from "./channels";
import { LAST_DAY, dayToIso, type Dataset } from "./dataset";

export interface SalesRow { date: string; productId: number; channel: ChannelKey; units: number; revenue: number; rank: number | null }

const SHARE: Record<string, number> = { marketplace: 0.45, b2b_shop: 0.4, ads: 0.15 };
// Monday..Sunday multipliers (B2B buyers order on weekdays)
const WEEKLY: Record<string, number[]> = {
  marketplace: [1.0, 1.05, 1.05, 1.0, 0.95, 0.85, 0.8],
  b2b_shop: [1.25, 1.2, 1.15, 1.1, 1.0, 0.2, 0.1],
  ads: [1.0, 1.05, 1.05, 1.0, 0.95, 0.85, 0.8],
};
// Expected revenue share used for calibration; with this seed's noise it produces a ~30% observed drop.
export const MARKETPLACE_DROP_SHARE = 0.35;

export function generateSales(ds: Dataset, seed = 7): SalesRow[] {
  const rng = new Rng(seed);
  const { products, incidents } = ds;
  const remapped = new Set(incidents.categoryRemap.skus);
  const titleOff = new Map(incidents.titleLimit.delisted.map((d) => [d.productId, (day: number) => day >= d.fromDay && (d.toDay === null || day < d.toDay)]));
  const price = (id: number, ch: string) => {
    const p = products[id - 1];
    return (ch === "b2b_shop" ? p.values.net_price : p.values.list_price) as number;
  };

  // base daily demand (units/day across all channels), log-normal
  const demand = products.map(() => Math.exp(rng.normal(0.6, 0.8)));

  // calibrate: remapped products = ~30% of the top category's marketplace revenue
  const top = products.filter((p) => p.leaf.path.startsWith(incidents.categoryRemap.topCategory));
  const rev = (ps: typeof products) => ps.reduce((s, p) => s + demand[p.id - 1] * price(p.id, "marketplace"), 0);
  const inSet = top.filter((p) => remapped.has(p.sku)), others = top.filter((p) => !remapped.has(p.sku));
  const scale = (MARKETPLACE_DROP_SHARE / (1 - MARKETPLACE_DROP_SHARE)) * rev(others) / rev(inSet);
  for (const p of inSet) demand[p.id - 1] *= scale;

  const rows: SalesRow[] = [];
  for (let day = 1; day <= LAST_DAY; day++) {
    const date = dayToIso(day);
    const weekday = (new Date(date + "T00:00:00Z").getUTCDay() + 6) % 7;
    for (const ch of SELLING_CHANNELS) {
      const dayRows: SalesRow[] = [];
      for (const p of products) {
        const delisted = ch === "marketplace" && remapped.has(p.sku) && day >= incidents.categoryRemap.day + 1;
        const lambda = delisted ? 0 : demand[p.id - 1] * SHARE[ch] * WEEKLY[ch][weekday] * Math.exp(rng.normal(0, 0.15));
        // incident 6: listings rejected by the marketplace's new title limit. Units are drawn first and then zeroed,
        // so the random stream (and every other sales row) stays exactly as it was before this incident existed.
        const rejected = ch === "marketplace" && (titleOff.get(p.id)?.(day) ?? false);
        const drawn = rng.poisson(lambda);
        const units = rejected ? 0 : drawn;
        dayRows.push({ date, productId: p.id, channel: ch, units, revenue: round2(units * price(p.id, ch)), rank: delisted || rejected ? null : 0 });
      }
      if (ch === "marketplace") {
        // daily rank within each category leaf (1 = best seller); delisted products have no rank
        const byLeaf = new Map<string, SalesRow[]>();
        for (const r of dayRows) {
          if (r.rank === null) continue;
          const leaf = products[r.productId - 1].leaf.code;
          (byLeaf.get(leaf) ?? byLeaf.set(leaf, []).get(leaf)!).push(r);
        }
        for (const group of byLeaf.values()) {
          group.sort((a, b) => b.units - a.units || demand[b.productId - 1] - demand[a.productId - 1]);
          group.forEach((r, i) => { r.rank = i + 1; });
        }
      } else {
        for (const r of dayRows) r.rank = null;
      }
      rows.push(...dayRows);
    }
  }
  return rows;
}

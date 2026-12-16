import type { Metadata } from "next";
import { connection } from "next/server";
import { asc, count, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { channels, pullRequests, supplierFeeds } from "@/db/schema";
import { liveProductCount } from "@/lib/queries/catalogue";
import { loadMetrics } from "@/lib/metrics";
import { Pitch, type PitchStats } from "./pitch";

export const metadata: Metadata = {
  title: { absolute: "Catalogue Pull Requests · GitHub for product data" },
  description: "A scroll-through tour of Catalogue Pull Requests, with live numbers from this catalogue.",
};

// Homepage: full-screen, scroll-driven 3D tour for demos. The numbers are read live from the database;
// the particle scene is illustrative (one particle per product).
export default async function PitchPage() {
  await connection();
  const [[p], [merged], [feeds], channelRows, m] = await Promise.all([
    liveProductCount().then((n) => [{ n }]), // live products only, not new SKUs waiting in a feed PR
    db.select({ n: count() }).from(pullRequests).where(eq(pullRequests.status, "merged")),
    db.select({ n: count() }).from(supplierFeeds),
    db.select({ key: channels.key, name: channels.name }).from(channels).orderBy(asc(channels.id)),
    loadMetrics(),
  ]);

  const stats: PitchStats = {
    products: p.n,
    merged: merged.n,
    feeds: feeds.n,
    channels: channelRows,
    caught: m.caught.count,
    manualOverwritten: m.manualOverwritten.total,
    medianBisectMs: m.timeToCause.runs ? m.timeToCause.medianMs : null,
  };
  return <Pitch stats={stats} />;
}

"use client";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowDown, ArrowRight, GitPullRequestArrow } from "lucide-react";
import type { SceneLabel } from "./scene";

export interface PitchStats {
  products: number; merged: number; feeds: number;
  channels: Array<{ key: string; name: string }>;
  caught: number; manualOverwritten: number; medianBisectMs: number | null;
}

function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-white/5 px-4 py-3 backdrop-blur-sm">
      <div className="text-2xl font-semibold tabular-nums tracking-tight text-white">{value}</div>
      <div className="text-xs text-white/60">{label}</div>
    </div>
  );
}

function Section({ kicker, title, children }: { kicker: string; title: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-h-screen items-center px-6 sm:px-16">
      <div className="max-w-xl">
        <div className="mb-3 text-sm font-medium text-white/50">{kicker}</div>
        <h2 className="text-3xl font-semibold leading-tight tracking-tight text-white sm:text-5xl">{title}</h2>
        <div className="mt-5 space-y-4 text-base leading-relaxed text-white/75 sm:text-lg">{children}</div>
      </div>
    </section>
  );
}

const SECTIONS = ["Intro", "Pull requests", "Channel preview", "Three-way merge", "Bisect", "Better every day"];

export function Pitch({ stats }: { stats: PitchStats }) {
  const scroller = useRef<HTMLDivElement>(null);
  const canvasHost = useRef<HTMLDivElement>(null);
  const labelLayer = useRef<HTMLDivElement>(null);
  const [webgl, setWebgl] = useState<"loading" | "on" | "off">("loading");
  const [active, setActive] = useState(0);

  const channelNames = stats.channels.map((c) => c.name);
  const rejectChannel = Math.max(0, stats.channels.findIndex((c) => c.key === "ads"));

  useEffect(() => {
    const host = canvasHost.current, scroll = scroller.current, layer = labelLayer.current;
    if (!host || !scroll || !layer) return;
    let dispose: (() => void) | undefined;
    let cancelled = false;

    const labels: SceneLabel[] = [...layer.querySelectorAll<HTMLElement>("[data-label]")].map((el) => ({
      el, formation: Number(el.dataset.formation), anchor: el.dataset.anchor ?? "",
    }));
    const progress = () => scroll.scrollTop / Math.max(1, scroll.clientHeight);

    // three.js is only downloaded for this page, and only in the browser
    import("./scene").then(({ createScene }) => {
      if (cancelled) return;
      const scene = createScene({
        host, labels, progress,
        particles: Math.min(2000, Math.max(200, stats.products)),
        channels: Math.max(1, stats.channels.length), rejectChannel,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      });
      if (!scene) { setWebgl("off"); return; }
      dispose = scene.dispose;
      setWebgl("on");
    }, () => setWebgl("off"));

    const onScroll = () => setActive(Math.min(SECTIONS.length - 1, Math.round(progress())));
    scroll.addEventListener("scroll", onScroll, { passive: true });
    return () => { cancelled = true; dispose?.(); scroll.removeEventListener("scroll", onScroll); };
  }, [stats.products, stats.channels.length, rejectChannel]);

  const goTo = (i: number) => scroller.current?.scrollTo({ top: i * scroller.current.clientHeight, behavior: "smooth" });

  return (
    // Covers the app chrome: this page is a full-screen tour, not a working screen.
    <div ref={scroller} className="fixed inset-0 z-50 overflow-y-auto bg-[radial-gradient(ellipse_at_top,#1b2350_0%,#0b0f1e_55%,#05060c_100%)] text-white">
      <div ref={canvasHost} aria-hidden className={`fixed inset-0 transition-opacity duration-1000 ${webgl === "on" ? "opacity-100" : "opacity-0"}`} />
      {webgl === "off" && (
        // no WebGL: soft static glow instead of the particle scene; the story still reads top to bottom
        <div aria-hidden className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_75%_40%,rgba(88,166,255,0.25),transparent_45%),radial-gradient(circle_at_85%_75%,rgba(253,140,115,0.18),transparent_40%)]" />
      )}

      {/* labels positioned by the scene each frame (projected from 3D) */}
      <div ref={labelLayer} aria-hidden className="pointer-events-none fixed inset-0 z-[5] overflow-hidden">
        {channelNames.map((name, i) => (
          <span key={name} data-label data-formation="2" data-anchor={`channel:${i}`}
            className={`absolute left-0 top-0 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs opacity-0 ${i === rejectChannel ? "border-[#ff5c6c]/50 bg-[#ff5c6c]/15 text-[#ffb3ba]" : "border-white/15 bg-black/40 text-white/80"}`}>{name}</span>
        ))}
        {[["merge:supplier", "Supplier feed"], ["merge:base", "Base"], ["merge:ours", "Your manual fixes"], ["merge:merged", "Merged, fixes kept"]].map(([anchor, text]) => (
          <span key={anchor} data-label data-formation="3" data-anchor={anchor}
            className="absolute left-0 top-0 whitespace-nowrap rounded-full border border-white/15 bg-black/40 px-2.5 py-0.5 text-xs text-white/80 opacity-0">{text}</span>
        ))}
        <span data-label data-formation="4" data-anchor="bisect:cause"
          className="absolute left-0 top-0 whitespace-nowrap rounded-full border border-[#ff5c6c]/50 bg-[#ff5c6c]/15 px-2.5 py-0.5 text-xs text-[#ffb3ba] opacity-0">cause found here</span>
      </div>

      <nav aria-label="Sections" className="fixed right-4 top-1/2 z-20 hidden -translate-y-1/2 flex-col gap-3 sm:flex">
        {SECTIONS.map((s, i) => (
          <button key={s} onClick={() => goTo(i)} aria-label={s} aria-current={active === i ? "step" : undefined}
            className={`h-2.5 w-2.5 rounded-full transition-all ${active === i ? "scale-125 bg-white" : "bg-white/30 hover:bg-white/60"}`} />
        ))}
      </nav>

      <header className="fixed left-0 right-0 top-0 z-20 flex items-center gap-3 px-6 py-4 sm:px-16">
        <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white text-[#1b1f24]"><GitPullRequestArrow size={16} strokeWidth={2} aria-hidden /></span>
        <span className="font-semibold tracking-tight">Catalogue Pull Requests</span>
        <Link href="/pull-requests" className="ml-auto inline-flex items-center gap-1.5 rounded-md border border-white/20 px-3 py-1.5 text-sm text-white/90 hover:bg-white/10">Open the app <ArrowRight size={14} aria-hidden /></Link>
      </header>

      <main className="relative z-10">
        <section className="flex min-h-screen items-center px-6 sm:px-16">
          <div className="max-w-2xl">
            <div className="mb-4 text-sm font-medium text-white/50">Catalogue Pull Requests</div>
            <h1 className="text-5xl font-semibold leading-[1.05] tracking-tight sm:text-7xl">GitHub for<br />product data.</h1>
            <p className="mt-6 max-w-lg text-lg text-white/75">
              Every dot is one of the {stats.products.toLocaleString("en")} products in this catalogue. Scroll to see what happens when someone changes them.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <button onClick={() => goTo(1)} className="inline-flex items-center gap-2 rounded-md bg-white px-5 py-2.5 font-semibold text-[#1b1f24] hover:bg-white/90">Take the tour <ArrowDown size={16} aria-hidden /></button>
              <Link href="/pull-requests" className="rounded-md border border-white/20 px-5 py-2.5 text-white/90 hover:bg-white/10">Open the app</Link>
            </div>
          </div>
        </section>

        <Section kicker="1 · Review" title="Every change becomes a pull request.">
          <p>Price rules, CSV imports, category remaps and value renames don&apos;t go live straight away. They open a pull request with a field-level diff. The orange dots are the products one change touches.</p>
          <div className="grid max-w-sm grid-cols-2 gap-3 pt-2">
            <Stat value={stats.merged} label="changes merged through review" />
            <Stat value={stats.products.toLocaleString("en")} label="products under version control" />
          </div>
        </Section>

        <Section kicker="2 · Impact preview" title="See what breaks on every channel, before it ships.">
          <p>Each pull request is checked against all {stats.channels.length} channel contracts{channelNames.length ? ` (${channelNames.join(", ")})` : ""}. Red dots are listings a channel would reject. You can leave those products out and merge the rest.</p>
          <div className="grid max-w-sm grid-cols-2 gap-3 pt-2">
            <Stat value={stats.caught} label="bad changes caught before publishing" />
            <Stat value={stats.channels.length} label="channel contracts checked" />
          </div>
        </Section>

        <Section kicker="3 · Supplier feeds" title="Supplier feeds merge three ways.">
          <p>The supplier&apos;s update, the base version and your team&apos;s manual fixes meet in a three-way merge, so an import never silently overwrites a fix. Real conflicts are shown side by side.</p>
          <div className="grid max-w-sm grid-cols-2 gap-3 pt-2">
            <Stat value={stats.feeds} label="supplier feeds received" />
            <Stat value={stats.manualOverwritten} label="manual fixes overwritten by imports" />
          </div>
        </Section>

        <Section kicker="4 · Bisect" title="Sales dropped? Bisect finds the release.">
          <p>Bisect searches the release history against daily sales, halving the candidates at each step until it finds the change behind the drop. It also tells you when the channel changed its rules and not you.</p>
          <div className="grid max-w-sm grid-cols-2 gap-3 pt-2">
            <Stat value={stats.medianBisectMs === null ? <span className="text-lg text-white/60">Not measured yet</span> : `${stats.medianBisectMs} ms`} label={stats.medianBisectMs === null ? "no bisect run yet" : "median time to find the cause"} />
          </div>
        </Section>

        <Section kicker="5 · Better every day" title="AI proposes. Checks verify. A person merges.">
          <p>Agents draft fixes as pull requests, deterministic checks verify them, and nothing ships without a human merge. After every release, Catalogue Pull Requests measures what the change really did to sales.</p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link href="/pull-requests" className="rounded-md bg-white px-5 py-2.5 font-semibold text-[#1b1f24] hover:bg-white/90">Open pull requests</Link>
            <Link href="/bisect" className="rounded-md border border-white/20 px-5 py-2.5 text-white/90 hover:bg-white/10">Run a bisect</Link>
            <Link href="/releases" className="rounded-md border border-white/20 px-5 py-2.5 text-white/90 hover:bg-white/10">Release results</Link>
          </div>
          <p className="pt-6 text-xs text-white/40">The particle scene is illustrative. The numbers are live from this catalogue.</p>
        </Section>
      </main>
    </div>
  );
}

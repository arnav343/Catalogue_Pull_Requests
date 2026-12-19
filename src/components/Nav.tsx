"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, ArrowLeftRight, Bot, ChartLine, Compass, Crosshair, GitPullRequest, Import, LayoutGrid, Menu, MessageCircleQuestion, Network, Sparkles, Gauge, type LucideIcon } from "lucide-react";

interface Item { href: string; label: string; icon: LucideIcon }

// Core: works on product data and channel rules alone. Optional: needs daily sales data (API or CSV upload).
const GROUPS: Array<{ title?: string; hint?: string; items: Item[] }> = [
  { items: [
    { href: "/pull-requests", label: "Pull requests", icon: GitPullRequest },
    { href: "/supplier-feeds", label: "Supplier feeds", icon: Import },
    { href: "/learned-fixes", label: "Learned fixes", icon: Sparkles },
    { href: "/catalogue", label: "Catalogue", icon: LayoutGrid },
    { href: "/channels", label: "Channels", icon: Network },
    { href: "/ask", label: "Ask", icon: MessageCircleQuestion },
    { href: "/agents", label: "Agents", icon: Bot },
    { href: "/activity", label: "Activity", icon: Activity },
    { href: "/metrics", label: "Metrics", icon: Gauge },
  ] },
  { title: "Add-ons · need daily sales data", hint: "These use daily sales from your shop and channels", items: [
    { href: "/sales-data", label: "Sales data", icon: ArrowLeftRight },
    { href: "/bisect", label: "Bisect", icon: Crosshair },
    { href: "/releases", label: "Release results", icon: ChartLine },
  ] },
  { items: [{ href: "/", label: "Product tour", icon: Compass }] },
];

/** Every page in the sidebar, for the command palette. */
export const NAV_ITEMS = GROUPS.flatMap((g) => g.items);

/** The links themselves; `path` is null in the prerendered fallback (no active item yet). */
export function NavItems({ path }: { path: string | null }) {
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5">
      {GROUPS.map((g, gi) => (
        <div key={gi} className={`flex flex-col gap-0.5 ${gi ? "mt-3 border-t border-border pt-3" : ""}`}>
          {g.title && <div title={g.hint} className="px-2.5 pb-1 text-[11px] font-medium text-faint">{g.title}</div>}
          {g.items.map((item) => {
            // "/" is only active on the tour itself, not on every page
            const active = !!path && (path === item.href || (item.href !== "/" && path.startsWith(item.href + "/")));
            const Icon = item.icon;
            return (
              <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined}
                className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 transition-colors ${active ? "bg-canvas font-medium text-fg shadow-card ring-1 ring-border" : "text-muted hover:bg-hover hover:text-fg"}`}>
                <Icon size={16} strokeWidth={1.75} className={active ? "text-accent" : "text-faint"} aria-hidden />{item.label}
              </Link>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

export function Nav() {
  return <NavItems path={usePathname()} />;
}

/** Small screens: the same links behind a menu button. Keyed by path so it closes after every navigation. */
export function MobileNav() {
  const path = usePathname();
  return (
    <details key={path} className="md:hidden">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-border px-2 py-1 text-sm text-muted hover:bg-subtle [&::-webkit-details-marker]:hidden">
        <Menu size={16} aria-hidden />Menu
      </summary>
      <div className="absolute inset-x-0 top-full z-40 border-b border-border bg-subtle p-3 shadow-pop"><NavItems path={path} /></div>
    </details>
  );
}

"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

interface Item { href: string; label: string; icon: string }

// Core: works on product data and channel rules alone. Optional: needs daily sales data (API or CSV upload).
const GROUPS: Array<{ title?: string; hint?: string; items: Item[] }> = [
  { items: [
    { href: "/pull-requests", label: "Pull requests", icon: "⇅" },
    { href: "/supplier-feeds", label: "Supplier feeds", icon: "⤓" },
    { href: "/learned-fixes", label: "Learned fixes", icon: "✨" },
    { href: "/catalogue", label: "Catalogue", icon: "▦" },
    { href: "/channels", label: "Channels", icon: "⇶" },
    { href: "/agents", label: "Agents", icon: "🤖" },
    { href: "/activity", label: "Activity", icon: "◷" },
    { href: "/metrics", label: "Metrics", icon: "◔" },
  ] },
  { title: "Add-ons · need daily sales data", hint: "These use daily sales from your shop and channels", items: [
    { href: "/sales-data", label: "Sales data", icon: "⇄" },
    { href: "/bisect", label: "Bisect", icon: "⌖" },
    { href: "/releases", label: "Release results", icon: "📈" },
  ] },
  { items: [{ href: "/", label: "Product tour", icon: "✦" }] },
];

/** The links themselves; `path` is null in the prerendered fallback (no active item yet). */
export function NavItems({ path }: { path: string | null }) {
  return (
    <nav className="flex flex-col gap-0.5">
      {GROUPS.map((g, gi) => (
        <div key={gi} className={`flex flex-col gap-0.5 ${gi ? "mt-3 border-t border-border pt-3" : ""}`}>
          {g.title && <div title={g.hint} className="px-2.5 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">{g.title}</div>}
          {g.items.map((item) => {
            // "/" is only active on the tour itself, not on every page
            const active = !!path && (path === item.href || (item.href !== "/" && path.startsWith(item.href + "/")));
            return (
              <Link key={item.href} href={item.href}
                className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 ${active ? "bg-canvas font-semibold shadow-[inset_2px_0_0_#fd8c73]" : "text-fg hover:bg-[#eaeef2]"}`}>
                <span className="w-4 text-center text-muted">{item.icon}</span>{item.label}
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

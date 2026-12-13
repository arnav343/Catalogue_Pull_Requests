"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const ITEMS = [
  { href: "/pull-requests", label: "Pull requests", icon: "⇅" },
  { href: "/supplier-feeds", label: "Supplier feeds", icon: "⤓" },
  { href: "/catalogue", label: "Catalogue", icon: "▦" },
  { href: "/bisect", label: "Bisect", icon: "⌖" },
  { href: "/releases", label: "Release results", icon: "📈" },
  { href: "/channels", label: "Channels", icon: "⇶" },
  { href: "/agents", label: "Agents", icon: "🤖" },
  { href: "/activity", label: "Activity", icon: "◷" },
  { href: "/metrics", label: "Metrics", icon: "◔" },
  { href: "/", label: "Product tour", icon: "✦" },
];

/** The links themselves; `path` is null in the prerendered fallback (no active item yet). */
export function NavItems({ path }: { path: string | null }) {
  return (
    <nav className="flex flex-col gap-0.5">
      {ITEMS.map((item) => {
        const active = !!path && (path === item.href || path.startsWith(item.href + "/"));
        return (
          <Link key={item.href} href={item.href}
            className={`flex items-center gap-2 rounded-md px-2.5 py-1.5 ${active ? "bg-canvas font-semibold shadow-[inset_2px_0_0_#fd8c73]" : "text-fg hover:bg-[#eaeef2]"}`}>
            <span className="w-4 text-center text-muted">{item.icon}</span>{item.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function Nav() {
  return <NavItems path={usePathname()} />;
}

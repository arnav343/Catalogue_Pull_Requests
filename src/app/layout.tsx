import type { Metadata } from "next";
import "./globals.css";
import { Suspense } from "react";
import Link from "next/link";
import { GitPullRequestArrow } from "lucide-react";
import { MobileNav, Nav, NavItems } from "@/components/Nav";
import { UserSwitcher } from "@/components/UserSwitcher";
import { CommandPalette } from "@/components/CommandPalette";

export const metadata: Metadata = {
  title: { default: "Catalogue Pull Requests", template: "%s · Catalogue PRs" },
  description: "GitHub for product data: review, merge and trace every catalogue change.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-canvas/90 px-4 backdrop-blur">
          <Suspense fallback={null}><MobileNav /></Suspense>
          <Link href="/pull-requests" aria-label="Catalogue Pull Requests" className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-primary text-white"><GitPullRequestArrow size={16} strokeWidth={2} aria-hidden /></span>
            <span className="hidden font-semibold tracking-tight sm:inline">Catalogue Pull Requests</span>
          </Link>
          <span className="hidden text-xs text-faint lg:inline">GitHub for product data</span>
          <div className="ml-auto flex items-center gap-3"><CommandPalette /><UserSwitcher /></div>
        </header>
        <div className="flex flex-1">
          <aside className="hidden w-60 shrink-0 border-r border-border bg-subtle md:block">
            <div className="sticky top-14 p-3"><Suspense fallback={<NavItems path={null} />}><Nav /></Suspense></div>
          </aside>
          <main className="min-w-0 flex-1 px-4 py-5 md:px-8 md:py-7">{children}</main>
        </div>
      </body>
    </html>
  );
}

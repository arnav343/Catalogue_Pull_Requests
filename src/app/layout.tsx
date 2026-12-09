import type { Metadata } from "next";
import "./globals.css";
import { Suspense } from "react";
import { Nav, NavItems } from "@/components/Nav";
import { UserSwitcher } from "@/components/UserSwitcher";

export const metadata: Metadata = {
  title: "Catalogue Pull Requests",
  description: "GitHub for product data: review, merge and trace every catalogue change.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full flex flex-col">
        <header className="flex items-center gap-3 border-b border-border bg-[#24292f] px-4 py-2.5 text-white">
          <span className="text-lg">📦</span>
          <span className="font-semibold">Catalogue Pull Requests</span>
          <span className="text-xs text-white/60">GitHub for product data</span>
          <div className="ml-auto"><UserSwitcher /></div>
        </header>
        <div className="flex flex-1">
          <aside className="w-56 shrink-0 border-r border-border bg-subtle p-3"><Suspense fallback={<NavItems path={null} />}><Nav /></Suspense></aside>
          <main className="min-w-0 flex-1 p-6">{children}</main>
        </div>
      </body>
    </html>
  );
}

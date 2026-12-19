"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { CornerDownLeft, GitMerge, GitPullRequest, GitPullRequestClosed, Package, Plus, Search, type LucideIcon } from "lucide-react";
import { NAV_ITEMS } from "@/components/Nav";
import type { SearchResults } from "@/lib/queries/search";

interface Entry { id: string; group: string; label: string; hint?: string; href: string; icon: LucideIcon }

const ACTIONS: Entry[] = [
  { id: "a-ask", group: "Actions", label: "Ask a question about the catalogue", href: "/ask", icon: Plus },
  { id: "a-csv", group: "Actions", label: "New pull request: CSV import", href: "/pull-requests/new?kind=bulk_import", icon: Plus },
  { id: "a-price", group: "Actions", label: "New pull request: price rule", href: "/pull-requests/new?kind=price_rule", icon: Plus },
  { id: "a-cat", group: "Actions", label: "New pull request: category remap", href: "/pull-requests/new?kind=category_change", icon: Plus },
  { id: "a-rename", group: "Actions", label: "New pull request: value rename", href: "/pull-requests/new?kind=value_rename", icon: Plus },
  { id: "a-edit", group: "Actions", label: "Edit a single product", href: "/pull-requests/new?kind=manual_edit", icon: Plus },
];
const PAGES: Entry[] = NAV_ITEMS.map((n) => ({ id: `p-${n.href}`, group: "Pages", label: n.label, href: n.href, icon: n.icon }));
const NONE: SearchResults = { products: [], pullRequests: [] };
const PR_ICON: Record<string, LucideIcon> = { open: GitPullRequest, merged: GitMerge, rejected: GitPullRequestClosed };

/** Ctrl+K / ⌘K: jump to any product, pull request, page or action. Read only; it only navigates. */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [remote, setRemote] = useState<SearchResults>(NONE);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  function show() {
    returnFocus.current = document.activeElement as HTMLElement | null;
    setQuery(""); setRemote(NONE); setActive(0); setOpen(true);
  }
  function hide() {
    setOpen(false);
    returnFocus.current?.focus();
  }

  // global shortcut
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) hide(); else show();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // products and pull requests come from the server, debounced
  useEffect(() => {
    const term = query.trim();
    if (!open || !term) return;
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(term)}`, { signal: ctl.signal })
        .then((r) => (r.ok ? r.json() : NONE))
        .then((r: SearchResults) => { setRemote(r); setActive(0); })
        .catch(() => {});
    }, 120);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [query, open]);

  const entries = useMemo<Entry[]>(() => {
    const q = query.trim().toLowerCase();
    const match = (e: Entry) => !q || e.label.toLowerCase().includes(q);
    const products: Entry[] = remote.products.map((p) => ({ id: `s-${p.sku}`, group: "Products", label: p.sku, hint: p.name ?? "not merged yet", href: `/catalogue/${encodeURIComponent(p.sku)}`, icon: Package }));
    const prs: Entry[] = remote.pullRequests.map((p) => ({ id: `r-${p.id}`, group: "Pull requests", label: `#${p.id} ${p.title}`, hint: p.status, href: `/pull-requests/${p.id}`, icon: PR_ICON[p.status] ?? GitPullRequest }));
    return q ? [...products, ...prs, ...PAGES.filter(match), ...ACTIONS.filter(match)] : [...PAGES, ...ACTIONS];
  }, [query, remote]);

  const current = Math.min(active, Math.max(0, entries.length - 1));

  // keep the highlighted row in view
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function go(e: Entry | undefined) {
    if (!e) return;
    setOpen(false);
    router.push(e.href);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((current + 1) % Math.max(1, entries.length)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((current - 1 + entries.length) % Math.max(1, entries.length)); }
    else if (e.key === "Enter") { e.preventDefault(); go(entries[current]); }
    else if (e.key === "Escape") { e.preventDefault(); hide(); }
  }

  let lastGroup = "";
  return (
    <>
      <button type="button" onClick={show} aria-label="Search (Ctrl+K)"
        className="flex items-center gap-2 whitespace-nowrap rounded-md border border-border bg-subtle px-2.5 py-1 text-sm text-muted transition-colors hover:bg-hover hover:text-fg md:w-64">
        <Search size={15} aria-hidden />
        <span className="hidden truncate md:inline">Search…</span>
        <kbd className="ml-auto hidden rounded border border-border bg-canvas px-1.5 font-sans text-[11px] text-faint md:inline">Ctrl K</kbd>
      </button>

      {open && createPortal(
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-fg/20 px-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={hide}>
          <div role="dialog" aria-modal="true" aria-label="Search" onMouseDown={(e) => e.stopPropagation()}
            className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-canvas shadow-pop">
            <div className="flex items-center gap-2 border-b border-border px-4">
              <Search size={16} className="text-faint" aria-hidden />
              <input ref={inputRef} autoFocus value={query} onKeyDown={onKeyDown}
                onChange={(e) => { setQuery(e.target.value); setActive(0); if (!e.target.value.trim()) setRemote(NONE); }}
                placeholder="Type a SKU, product name, PR number or page…"
                role="combobox" aria-expanded="true" aria-controls="cmdk-list" aria-activedescendant={entries[current] ? `cmdk-${entries[current].id}` : undefined}
                className="h-12 w-full bg-transparent text-[15px] outline-none placeholder:text-faint focus-visible:outline-none" />
              <kbd className="rounded border border-border px-1.5 text-[11px] text-faint">Esc</kbd>
            </div>
            <div ref={listRef} id="cmdk-list" role="listbox" aria-label="Results" className="max-h-[60vh] overflow-y-auto p-2">
              {entries.length === 0 && <p className="px-3 py-8 text-center text-muted">No matches for “{query.trim()}”.</p>}
              {entries.map((e, i) => {
                const heading = e.group !== lastGroup ? (lastGroup = e.group) : null;
                const Icon = e.icon;
                return (
                  <div key={e.id}>
                    {heading && <div className="px-3 pt-2 pb-1 text-[11px] font-medium text-faint">{heading}</div>}
                    <div id={`cmdk-${e.id}`} role="option" aria-selected={i === current} data-index={i}
                      onMouseMove={() => i !== current && setActive(i)} onClick={() => go(e)}
                      className={`flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 ${i === current ? "bg-accent-bg text-fg" : "text-fg"}`}>
                      <Icon size={16} className={i === current ? "text-accent" : "text-faint"} aria-hidden />
                      <span className={`min-w-0 truncate ${e.group === "Products" ? "font-mono" : ""}`}>{e.label}</span>
                      {e.hint && <span className="min-w-0 flex-1 truncate text-sm text-muted">{e.hint}</span>}
                      {i === current && <CornerDownLeft size={14} className="ml-auto shrink-0 text-faint" aria-hidden />}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex gap-4 border-t border-border bg-subtle px-4 py-2 text-xs text-faint">
              <span>↑↓ move</span><span>Enter open</span><span>Esc close</span>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

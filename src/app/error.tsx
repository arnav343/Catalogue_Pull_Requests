"use client"; // error boundaries must be Client Components

import Link from "next/link";
import { useEffect } from "react";
import { RotateCw, TriangleAlert } from "lucide-react";

/** Shown instead of a page that failed (most often: the database is not running). The layout and navigation stay. */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => { console.error(error); }, [error]);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;
  return (
    <div role="alert" className="flex flex-col items-center rounded-lg border border-danger-border bg-danger-bg px-6 py-10 text-center">
      <span className="mb-3 inline-flex h-10 w-10 items-center justify-center rounded-full border border-danger-border bg-canvas text-danger"><TriangleAlert size={18} aria-hidden /></span>
      <h2 className="text-base font-semibold">This page could not be loaded</h2>
      <p className="mt-1 max-w-md text-muted">Nothing was changed. If it keeps happening, check that the database is running (<code>npm run db:up</code>).{digest && <> Reference: <code>{digest}</code>.</>}</p>
      <div className="mt-4 flex gap-2">
        <button type="button" onClick={() => retry()} className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-white hover:bg-primary-hover"><RotateCw size={14} aria-hidden />Try again</button>
        <Link href="/pull-requests" className="inline-flex items-center rounded-md border border-border bg-canvas px-3 py-1.5 text-sm font-medium hover:bg-hover">Pull requests</Link>
      </div>
    </div>
  );
}

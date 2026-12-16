"use client";
import { useEffect, useSyncExternalStore } from "react";

/**
 * Removes ?notice= / ?error= from the address bar once the banner is on screen,
 * so a refresh or a shared link doesn't show "Merged…" again. The banner itself stays.
 */
export function FlashCleaner() {
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("notice") && !url.searchParams.has("error")) return;
    url.searchParams.delete("notice");
    url.searchParams.delete("error");
    window.history.replaceState(window.history.state, "", url.pathname + (url.search || "") + url.hash);
  }, []);
  return null;
}

const UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [["year", 31536e6], ["month", 2592e6], ["week", 6048e5], ["day", 864e5], ["hour", 36e5], ["minute", 6e4]];
const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const noop = () => () => {};

function relative(iso: string): string {
  const diff = new Date(iso).getTime() - Date.now();
  for (const [unit, ms] of UNITS) if (Math.abs(diff) >= ms) return rtf.format(Math.round(diff / ms), unit);
  return "just now";
}

/** "3 hours ago" in the browser, with the exact UTC time on hover. The server renders the exact time (no hydration mismatch). */
export function When({ iso, exact }: { iso: string; exact: string }) {
  const text = useSyncExternalStore(noop, () => relative(iso), () => exact);
  return <time dateTime={iso} title={`${exact} UTC`}>{text}</time>;
}

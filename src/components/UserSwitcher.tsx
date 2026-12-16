"use client";
import { useSyncExternalStore } from "react";
import { USERS } from "@/lib/users";


// No auth in the MVP: the chosen user is kept in a cookie so server actions can read it later.
const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };
const readCookie = () => {
  const m = document.cookie.match(/(?:^|; )cpr_user=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : USERS[0].id;
};

export function UserSwitcher() {
  const user = useSyncExternalStore(subscribe, readCookie, () => USERS[0].id);

  function change(id: string) {
    document.cookie = `cpr_user=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax`;
    listeners.forEach((l) => l());
  }

  return (
    <label className="flex items-center gap-2 text-xs text-muted"><span className="hidden sm:inline">
      Acting as</span>
      <select value={user} onChange={(e) => change(e.target.value)}
        aria-label="Acting as" className="rounded-md border border-border bg-canvas px-2 py-1 text-sm text-fg shadow-card">
        {USERS.map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
      </select>
    </label>
  );
}

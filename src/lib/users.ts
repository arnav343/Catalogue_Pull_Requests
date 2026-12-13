// Demo users (no auth in the MVP). Shared by the user switcher (client) and server actions.
export const USERS = [
  { id: "arnav", label: "Arnav, PIM manager", name: "Arnav" },
  { id: "supplier-bot", label: "Supplier bot", name: "Supplier bot" },
  { id: "price-rules", label: "Price rule engine", name: "Price rule engine" },
] as const;

export const USER_COOKIE = "cpr_user";

export function userName(id: string | undefined): string {
  return USERS.find((u) => u.id === id)?.name ?? USERS[0].name;
}

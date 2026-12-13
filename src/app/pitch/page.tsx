import { redirect } from "next/navigation";

// The tour moved to the homepage; keep old /pitch links working.
export default function Pitch() {
  redirect("/");
}

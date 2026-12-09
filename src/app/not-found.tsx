import Link from "next/link";
import { EmptyState } from "@/components/ui";

export default function NotFound() {
  return <EmptyState title="Not found"><Link href="/catalogue" className="link">Back to the catalogue</Link></EmptyState>;
}

"use server";
// Upload daily sales as CSV from the Sales data page (same validation and import as POST /api/sales).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { importSalesCsv } from "@/lib/sales/service";

export async function uploadSalesCsv(form: FormData) {
  const file = form.get("file");
  const text = file instanceof File && file.size > 0 ? await file.text() : String(form.get("csv") ?? "");
  if (!text.trim()) redirect(`/sales-data?error=${encodeURIComponent("Choose a CSV file or paste rows first.")}`);
  if (text.length > 10 * 1024 * 1024) redirect(`/sales-data?error=${encodeURIComponent("The file is too large (max 10 MB): upload one day or one week at a time.")}`);
  const res = await importSalesCsv(text);
  if (res.errors.length) redirect(`/sales-data?error=${encodeURIComponent(res.errors.slice(0, 5).join(" "))}`);
  revalidatePath("/", "layout");
  const range = res.days.length > 1 ? `${res.days[0]} to ${res.days.at(-1)}` : res.days[0];
  redirect(`/sales-data?notice=${encodeURIComponent(`Imported ${res.written} row${res.written === 1 ? "" : "s"} for ${range}. Rows for the same day, product and channel were replaced.`)}`);
}

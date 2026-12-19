"use client";
import Link from "next/link";
import { Fragment, useState, type ReactNode } from "react";
import { GitPullRequest, LoaderCircle, Send } from "lucide-react";
import { Box, Notice, btn } from "@/components/ui";

interface Step { kind: string; title: string; detail?: string; at: number }
interface Answer { answer: string; mode: "llm" | "offline"; note?: string; steps: Step[]; prIds: number[]; ms: number; tokensIn: number; tokensOut: number }

/** Inline Markdown the model may use: [text](/relative-link) and **bold**. Only links inside the app are made clickable. */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\[([^\]]+)\]\((\/[^)\s]*)\)|\*\*([^*]+)\*\*/g;
  let last = 0, m: RegExpExecArray | null, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(m[1] ? <Link key={k++} href={m[2]} className="link">{m[1]}</Link> : <b key={k++}>{m[3]}</b>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function Rendered({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let items: string[] = [];
  const flush = () => { if (items.length) blocks.push(<ul key={blocks.length} className="list-disc space-y-1 pl-5">{items.map((t, i) => <li key={i}>{inline(t)}</li>)}</ul>); items = []; };
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const li = /^([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (li) { items.push(li[2]); continue; }
    flush();
    if (!line) continue;
    const h = /^#{1,4}\s+(.*)$/.exec(line);
    blocks.push(h ? <p key={blocks.length} className="font-semibold">{inline(h[1])}</p> : <p key={blocks.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="space-y-2">{blocks}</div>;
}

export function AskBox({ examples, enabled, offlineHelp }: { examples: string[]; enabled: boolean; offlineHelp: string[] }) {
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<Array<{ q: string; a?: Answer; error?: string }>>([]);

  async function submit(q: string) {
    if (!q.trim() || busy) return;
    setBusy(true);
    setQuestion("");
    setHistory((h) => [{ q }, ...h]);
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q }) });
      const data = await res.json();
      setHistory((h) => [res.ok ? { q, a: data as Answer } : { q, error: data.error ?? `HTTP ${res.status}` }, ...h.slice(1)]);
    } catch (e) {
      setHistory((h) => [{ q, error: e instanceof Error ? e.message : String(e) }, ...h.slice(1)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {!enabled && (
        <Notice tone="info">
          <b>Offline mode</b> (no API key): I recognise these kinds of question and answer them with the app&apos;s own tools. With <code>LLM_API_KEY</code> set, any question works.
          <ul className="mt-1 list-disc pl-5 text-xs">{offlineHelp.map((h) => <li key={h}>{h}</li>)}</ul>
        </Notice>
      )}
      <form onSubmit={(e) => { e.preventDefault(); submit(question); }} className="flex gap-2">
        <input value={question} onChange={(e) => setQuestion(e.target.value)} disabled={busy} maxLength={2000} aria-label="Your question"
          placeholder="e.g. Why did paper sales drop on the marketplace?" className="min-w-0 flex-1 rounded-md border border-border bg-canvas px-3 py-2" />
        <button type="submit" disabled={busy || !question.trim()} className={btn("primary")}>
          {busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : <Send size={15} aria-hidden />}{busy ? "Thinking…" : "Ask"}
        </button>
      </form>
      <div className="flex flex-wrap gap-2">
        {examples.map((q) => <button key={q} type="button" disabled={busy} onClick={() => submit(q)} className={btn("secondary", "sm")}>{q}</button>)}
      </div>
      {history.map((h, i) => (
        <Box key={history.length - i} title={<span>{h.q}</span>}>
          <div className="space-y-3 p-4">
            {!h.a && !h.error && <p className="flex items-center gap-2 text-muted"><LoaderCircle size={15} className="animate-spin" aria-hidden />Looking it up with the app&apos;s tools… (usually 10–30 s)</p>}
            {h.error && <Notice tone="danger">{h.error}</Notice>}
            {h.a && (
              <>
                {h.a.note && <Notice tone="attention">{h.a.note}</Notice>}
                <Rendered text={h.a.answer} />
                {h.a.prIds.length > 0 && (
                  <Notice tone="info"><span className="flex flex-wrap items-center gap-2"><GitPullRequest size={14} aria-hidden />Opened for review: {h.a.prIds.map((id, j) => <Fragment key={id}>{j > 0 && ", "}<Link href={`/pull-requests/${id}`} className="link">PR #{id}</Link></Fragment>)}. Nothing is published until a person merges it.</span></Notice>
                )}
                <details className="text-xs text-muted">
                  <summary className="cursor-pointer">How it got there: {h.a.mode === "llm" ? "AI model" : "offline (keyword matching)"} · {h.a.steps.filter((s) => s.kind === "tool").length} tool calls · {(h.a.ms / 1000).toFixed(1)} s</summary>
                  <ol className="mt-2 list-decimal space-y-1 pl-5">
                    {h.a.steps.filter((s) => s.kind === "tool" || s.kind === "error").map((s, j) => <li key={j}><span className="font-mono">{s.title.replace(/^Calls /, "")}</span> {s.detail && <span className="break-all">{s.detail.slice(0, 200)}</span>}</li>)}
                  </ol>
                </details>
              </>
            )}
          </div>
        </Box>
      ))}
    </div>
  );
}

// Small server-rendered SVG line chart with release markers.
export interface Marker { date: string; label: string; tone: "danger" | "muted" | "accent" }

export function LineChart({ series, markers = [], highlight, height = 220, format = (v: number) => v.toFixed(0) }: {
  series: Array<{ date: string; value: number }>; markers?: Marker[]; highlight?: string; height?: number; format?: (v: number) => string;
}) {
  if (!series.length) return null;
  const W = 960, H = height, L = 56, R = 12, T = 12, B = 28;
  const max = Math.max(...series.map((p) => p.value)) * 1.08 || 1;
  const x = (i: number) => L + (i / Math.max(1, series.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const idx = new Map(series.map((p, i) => [p.date, i]));
  const path = series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  const color = { danger: "#cf222e", muted: "#8c939d", accent: "#3451d1" };
  const hi = highlight ? idx.get(highlight) : undefined;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Metric over time with release markers">
      {ticks.map((t) => (
        <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#eef0f3" /><text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5e6672">{format(t)}</text></g>
      ))}
      {hi !== undefined && <rect x={x(hi)} y={T} width={W - R - x(hi)} height={H - T - B} fill="#fdefef" opacity="0.6" />}
      {markers.map((m) => {
        const i = idx.get(m.date);
        if (i === undefined) return null;
        return (
          <g key={m.date + m.label}>
            <line x1={x(i)} x2={x(i)} y1={T} y2={H - B} stroke={color[m.tone]} strokeWidth={m.tone === "danger" ? 2 : 1} strokeDasharray={m.tone === "danger" ? "0" : "3 3"} />
            <text x={x(i) + 3} y={T + 10} fontSize="10" fill={color[m.tone]}>{m.label}</text>
          </g>
        );
      })}
      <path d={path} fill="none" stroke="#3451d1" strokeWidth="2" />
      {series.filter((_, i) => i % 7 === 0).map((p) => (
        <text key={p.date} x={x(idx.get(p.date)!)} y={H - 8} fontSize="10" textAnchor="middle" fill="#5e6672">{p.date.slice(5)}</text>
      ))}
    </svg>
  );
}

// Server-rendered SVG chart: changed products vs comparable untouched products, both indexed to 100 before the release.
export function IndexChart({ series, releaseDate, height = 200 }: {
  series: Array<{ date: string; treated: number; control: number }>; releaseDate: string; height?: number;
}) {
  if (series.length < 2) return null;
  const W = 960, H = height, L = 44, R = 12, T = 14, B = 26;
  const max = Math.max(120, ...series.flatMap((p) => [p.treated, p.control])) * 1.05;
  const x = (i: number) => L + (i / (series.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const path = (k: "treated" | "control") => series.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(" ");
  const ri = series.findIndex((p) => p.date > releaseDate);
  const rx = ri < 0 ? null : x(Math.max(0, ri - 0.5));
  const ticks = [0, 50, 100].filter((t) => t <= max);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Revenue of the changed products against comparable untouched products, indexed to 100 before the release">
      {ticks.map((t) => (
        <g key={t}><line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke={t === 100 ? "#e1e4e8" : "#eef0f3"} strokeDasharray={t === 100 ? "4 3" : "0"} />
          <text x={L - 6} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#5e6672">{t}</text></g>
      ))}
      {rx !== null && (
        <g>
          <rect x={rx} y={T} width={W - R - rx} height={H - T - B} fill="#f7f8fa" />
          <line x1={rx} x2={rx} y1={T} y2={H - B} stroke="#cf222e" strokeWidth={2} />
          <text x={rx + 4} y={T + 10} fontSize="11" fill="#cf222e">release {releaseDate.slice(5)}</text>
        </g>
      )}
      <path d={path("control")} fill="none" stroke="#8c939d" strokeWidth="2" strokeDasharray="5 4" />
      <path d={path("treated")} fill="none" stroke="#3451d1" strokeWidth="2.5" />
      {series.map((p, i) => (i % 7 === 0 ? <text key={p.date} x={x(i)} y={H - 8} fontSize="10" textAnchor="middle" fill="#5e6672">{p.date.slice(5)}</text> : null))}
    </svg>
  );
}

/** Horizontal interval: point estimate with its range, on a −100%…+100% axis, with the "no loss" band shaded. */
export function IntervalBar({ lift, lo, hi, tone, band = 0.15, width = 180 }: { lift: number; lo: number; hi: number; tone: "danger" | "success" | "muted"; band?: number; width?: number }) {
  const W = width, H = 22, min = -1, max = 1;
  const x = (v: number) => 6 + ((Math.min(max, Math.max(min, v)) - min) / (max - min)) * (W - 12);
  const color = { danger: "#cf222e", success: "#1a7f37", muted: "#5e6672" }[tone];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`${Math.round(lift * 100)}% (${Math.round(lo * 100)}% to ${Math.round(hi * 100)}%)`}>
      <rect x={x(-band)} y={3} width={x(band) - x(-band)} height={H - 6} fill="#e9f6ed" />
      <line x1={6} x2={W - 6} y1={H / 2} y2={H / 2} stroke="#e1e4e8" />
      <line x1={x(0)} x2={x(0)} y1={2} y2={H - 2} stroke="#8c939d" />
      <line x1={x(lo)} x2={x(hi)} y1={H / 2} y2={H / 2} stroke={color} strokeWidth={3} strokeLinecap="round" />
      <circle cx={x(lift)} cy={H / 2} r={4.5} fill={color} />
    </svg>
  );
}

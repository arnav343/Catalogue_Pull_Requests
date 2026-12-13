// Dark placeholder so the tour doesn't flash the light app layout while live numbers load.
export default function Loading() {
  return <div className="fixed inset-0 z-50 bg-[radial-gradient(ellipse_at_top,#1b2350_0%,#0b0f1e_55%,#05060c_100%)]" />;
}

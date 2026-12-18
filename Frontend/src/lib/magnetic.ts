/**
 * Magnetic buttons: elements marked with `data-magnetic` (value = pull strength,
 * e.g. "0.3") lean toward the pointer while it is near them and spring back
 * when it leaves.
 *
 * Pointer-only — skipped for touch devices and prefers-reduced-motion.
 */
type Point = { x: number; y: number };

const MAX_SHIFT = 16;
const PAD = 36;
const LERP = 0.18;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export function attachMagnetic(root: HTMLElement): () => void {
  if (typeof window === "undefined") return () => {};
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return () => {};
  if (window.matchMedia?.("(hover: none)").matches) return () => {};

  const els = Array.from(root.querySelectorAll<HTMLElement>("[data-magnetic]"));
  // A single button can be its own root: include it when it carries the attribute.
  if (root.hasAttribute("data-magnetic")) els.unshift(root);
  if (els.length === 0) return () => {};

  const cur = new Map<HTMLElement, Point>();
  for (const el of els) cur.set(el, { x: 0, y: 0 });

  let raf = 0;
  let stopped = false;
  let hasPointer = false;
  let px = 0;
  let py = 0;

  const tick = () => {
    raf = 0;
    if (stopped) return;
    let moving = false;
    for (const el of els) {
      const c = cur.get(el);
      if (!c) continue;
      let tx = 0;
      let ty = 0;
      if (hasPointer) {
        const r = el.getBoundingClientRect();
        // The rect includes the current translate; subtract it so the pull is
        // measured from the element's resting centre (no feedback jitter).
        const cx = r.left + r.width / 2 - c.x;
        const cy = r.top + r.height / 2 - c.y;
        const dx = px - cx;
        const dy = py - cy;
        if (Math.abs(dx) < r.width / 2 + PAD && Math.abs(dy) < r.height / 2 + PAD) {
          const strength = Number(el.dataset["magnetic"]) || 0.3;
          tx = clamp(dx * strength, -MAX_SHIFT, MAX_SHIFT);
          ty = clamp(dy * strength, -MAX_SHIFT, MAX_SHIFT);
        }
      }
      c.x += (tx - c.x) * LERP;
      c.y += (ty - c.y) * LERP;
      if (Math.abs(tx - c.x) < 0.05) c.x = tx;
      if (Math.abs(ty - c.y) < 0.05) c.y = ty;
      if (c.x === 0 && c.y === 0) {
        if (el.style.transform) el.style.transform = "";
      } else {
        el.style.transform = `translate3d(${c.x.toFixed(2)}px, ${c.y.toFixed(2)}px, 0)`;
      }
      if (c.x !== tx || c.y !== ty) moving = true;
    }
    if (moving) raf = requestAnimationFrame(tick);
  };

  const kick = () => {
    if (!raf && !stopped) raf = requestAnimationFrame(tick);
  };

  const onMove = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    hasPointer = true;
    px = e.clientX;
    py = e.clientY;
    kick();
  };

  const onLeave = () => {
    hasPointer = false;
    kick();
  };

  window.addEventListener("pointermove", onMove, { passive: true });
  window.addEventListener("pointerdown", onMove, { passive: true });
  window.addEventListener("blur", onLeave);
  document.documentElement.addEventListener("pointerleave", onLeave);

  return () => {
    stopped = true;
    if (raf) cancelAnimationFrame(raf);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", onMove);
    window.removeEventListener("blur", onLeave);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    for (const el of els) {
      el.style.transform = "";
    }
    cur.clear();
  };
}

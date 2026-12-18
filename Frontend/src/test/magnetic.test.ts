import { afterEach, describe, expect, it, vi } from "vitest";

import { attachMagnetic } from "@/lib/magnetic";

const nextFrame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

function setup() {
  const root = document.createElement("div");
  const button = document.createElement("button");
  button.setAttribute("data-magnetic", "0.5");
  // 100x40 resting rect centred at (150, 120).
  button.getBoundingClientRect = () =>
    ({ left: 100, top: 100, width: 100, height: 40, right: 200, bottom: 140, x: 100, y: 100, toJSON: () => ({}) }) as DOMRect;
  root.appendChild(button);
  document.body.appendChild(root);
  return { root, button };
}

describe("attachMagnetic", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("pulls a button toward the pointer while it is near and releases it when the pointer leaves", async () => {
    const { root, button } = setup();
    const detach = attachMagnetic(root);

    // Pointer 20px right of the button's resting centre: 20 * 0.5 = 10px pull, eased in by LERP.
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 170, clientY: 120 }));
    await nextFrame();
    await nextFrame();
    const match = button.style.transform.match(/translate3d\(([-\d.]+)px, ([-\d.]+)px/);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeGreaterThan(0);
    expect(Number(match![2])).toBeCloseTo(0, 1);

    // Pointer leaves the window: the button springs back and its inline transform is cleared.
    window.dispatchEvent(new Event("blur"));
    for (let i = 0; i < 80 && button.style.transform; i++) await nextFrame();
    expect(button.style.transform).toBe("");

    detach();
  });

  it("ignores touch pointers and returns a no-op cleanup when motion is reduced", async () => {
    const { root, button } = setup();
    const detach = attachMagnetic(root);
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 170, clientY: 120, buttons: 1 }));
    const touch = new MouseEvent("pointermove", { clientX: 175, clientY: 120 });
    Object.defineProperty(touch, "pointerType", { value: "touch" });
    window.dispatchEvent(touch);
    detach();
    expect(button.style.transform).toBe("");

    const reduced = vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    const noop = attachMagnetic(root);
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 170, clientY: 120 }));
    await nextFrame();
    expect(button.style.transform).toBe("");
    noop();
    reduced.mockRestore();
  });
});

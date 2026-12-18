import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HoldButton, MagneticButton, ProgressButton } from "@/components/action-buttons";

describe("HoldButton", () => {
  it("fires only after the press is held for the full duration", async () => {
    const onHold = vi.fn();
    render(
      <HoldButton holdMs={40} onHold={onHold} holdingLabel="Keep holding…">
        Hold to sign out
      </HoldButton>,
    );
    const button = screen.getByRole("button", { name: /Hold to sign out/ });
    fireEvent.pointerDown(button, { button: 0 });
    expect(button).toHaveAttribute("data-holding", "true");
    await waitFor(() => expect(onHold).toHaveBeenCalledTimes(1));
  });

  it("cancels when the pointer is released early", async () => {
    const onHold = vi.fn();
    render(
      <HoldButton holdMs={60} onHold={onHold}>
        Hold to sign out
      </HoldButton>,
    );
    const button = screen.getByRole("button", { name: /Hold to sign out/ });
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.pointerUp(button);
    expect(button).toHaveAttribute("data-holding", "false");
    await new Promise((r) => setTimeout(r, 120));
    expect(onHold).not.toHaveBeenCalled();
  });
});

describe("ProgressButton", () => {
  it("shows the filled progress bar while loading and keeps the label accessible", () => {
    render(
      <ProgressButton loading progress={0.5} loadingLabel="Publishing…">
        Publish now
      </ProgressButton>,
    );
    const button = screen.getByRole("button", { name: /Publishing…/ });
    expect(button).toHaveAttribute("aria-busy", "true");
    const fill = screen.getByTestId("progress-fill");
    expect(fill).toHaveStyle({ width: "50%" });
  });

  it("shows an indeterminate sweep when no measured progress is available", () => {
    render(
      <ProgressButton loading loadingLabel="Publishing…">
        Publish now
      </ProgressButton>,
    );
    expect(screen.getByTestId("progress-fill")).toBeInTheDocument();
  });
});

describe("MagneticButton", () => {
  it("marks the button for the magnetic effect", () => {
    render(<MagneticButton>Create</MagneticButton>);
    expect(screen.getByRole("button", { name: "Create" })).toHaveAttribute("data-magnetic");
  });
});

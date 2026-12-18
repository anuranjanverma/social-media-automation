import { forwardRef, useEffect, useRef, useState } from "react";
import type { MutableRefObject, ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { attachMagnetic } from "@/lib/magnetic";
import { cn } from "@/lib/utils";

/**
 * Magnetic CTA: leans toward the pointer while it is near (powered by the same
 * attachMagnetic helper the landing page uses). Honours reduced-motion and
 * touch devices — it simply stays still there.
 */
export const MagneticButton = forwardRef<HTMLButtonElement, ButtonProps & { strength?: number }>(
  ({ strength = 0.25, className, ...props }, forwarded) => {
    const own = useRef<HTMLButtonElement | null>(null);
    useEffect(() => {
      const el = own.current;
      if (!el) return;
      return attachMagnetic(el);
    }, []);
    const setRef = (node: HTMLButtonElement | null) => {
      own.current = node;
      if (typeof forwarded === "function") forwarded(node);
      else if (forwarded) (forwarded as MutableRefObject<HTMLButtonElement | null>).current = node;
    };
    return (
      <Button
        ref={setRef}
        data-magnetic={String(strength)}
        className={cn("will-change-transform", className)}
        {...props}
      />
    );
  },
);
MagneticButton.displayName = "MagneticButton";

type HoldButtonProps = Omit<ButtonProps, "onClick" | "asChild"> & {
  /** Fired once the hold completes. */
  onHold: () => void | Promise<void>;
  /** How long the press must be held, in ms. */
  holdMs?: number;
  /** Text shown while the hold is in progress. */
  holdingLabel?: ReactNode;
};

/**
 * Hold-to-confirm button. A destructive action only fires after the user keeps
 * the button pressed for `holdMs`; releasing early cancels it. Works with
 * pointer and keyboard (Space/Enter) and announces progress to assistive tech.
 */
export const HoldButton = ({
  onHold,
  holdMs = 900,
  holdingLabel,
  children,
  disabled,
  className,
  ...props
}: HoldButtonProps) => {
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const [busy, setBusy] = useState(false);
  const raf = useRef(0);
  const startedAt = useRef(0);
  const fired = useRef(false);

  const stop = () => {
    if (raf.current) cancelAnimationFrame(raf.current);
    raf.current = 0;
    setHolding(false);
    setProgress(0);
  };

  useEffect(
    () => () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    },
    [],
  );

  const tick = () => {
    if (!startedAt.current) return;
    const p = Math.min(1, (performance.now() - startedAt.current) / holdMs);
    setProgress(p);
    if (p >= 1) {
      if (fired.current) return;
      fired.current = true;
      if (raf.current) cancelAnimationFrame(raf.current);
      raf.current = 0;
      startedAt.current = 0;
      setHolding(false);
      setBusy(true);
      setProgress(1);
      void Promise.resolve(onHold()).finally(() => {
        fired.current = false;
        setBusy(false);
        setProgress(0);
      });
      return;
    }
    raf.current = requestAnimationFrame(tick);
  };

  const start = () => {
    if (disabled || busy || startedAt.current) return;
    startedAt.current = performance.now();
    fired.current = false;
    setHolding(true);
    setProgress(0);
    raf.current = requestAnimationFrame(tick);
  };

  const cancel = () => {
    if (fired.current) return;
    startedAt.current = 0;
    stop();
  };

  const pct = Math.round(progress * 100);

  return (
    <Button
      type="button"
      disabled={disabled || busy}
      aria-label={holding && holdingLabel ? String(holdingLabel) : undefined}
      data-holding={holding ? "true" : "false"}
      className={cn("hold-btn relative isolate overflow-hidden select-none", holding && "ring-2 ring-destructive/50", className)}
      onPointerDown={(e) => {
        if (e.button !== undefined && e.button !== 0) return;
        start();
      }}
      onPointerUp={cancel}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onKeyDown={(e) => {
        if (e.key === " " || e.key === "Enter") {
          e.preventDefault();
          start();
        }
      }}
      onKeyUp={(e) => {
        if (e.key === " " || e.key === "Enter") cancel();
      }}
      onBlur={cancel}
      onContextMenu={(e) => e.preventDefault()}
      {...props}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 left-0 -z-10 bg-destructive/25"
        style={{ width: `${pct}%`, transition: "width 60ms linear" }}
      />
      <span className="relative inline-flex items-center gap-2">
        {busy ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
        {holding && holdingLabel ? holdingLabel : children}
      </span>
      <span className="sr-only" role="status" aria-live="polite">
        {holding ? `${pct}% — keep holding to confirm` : ""}
      </span>
    </Button>
  );
};
HoldButton.displayName = "HoldButton";

type ProgressButtonProps = Omit<ButtonProps, "asChild"> & {
  /** True while the action is running; shows an indeterminate sweep if no numeric progress. */
  loading?: boolean;
  /** 0..1 when the action can report real progress. */
  progress?: number;
  /** Label while running; falls back to children. */
  loadingLabel?: ReactNode;
};

/**
 * Progress-style action button: fills left-to-right while the action runs.
 * Pass an explicit `progress` (0..1) for measured work; omit it for an
 * indeterminate sweep until the request resolves.
 */
export const ProgressButton = ({
  loading = false,
  progress,
  loadingLabel,
  children,
  disabled,
  className,
  ...props
}: ProgressButtonProps) => {
  const measured = loading && typeof progress === "number";
  const pct = measured ? Math.max(0, Math.min(1, progress)) * 100 : 0;
  return (
    <Button
      type="button"
      disabled={disabled || loading}
      aria-busy={loading}
      data-loading={loading ? "true" : "false"}
      className={cn("progress-btn relative isolate overflow-hidden", className)}
      {...props}
    >
      {loading && (
        <span
          aria-hidden="true"
          data-testid="progress-fill"
          className={cn(
            "pointer-events-none absolute inset-y-0 left-0 -z-10 bg-highlight/35",
            measured ? "transition-[width] duration-200 ease-out" : "progress-btn-indeterminate",
          )}
          style={measured ? { width: `${pct}%` } : undefined}
        />
      )}
      <span className="relative inline-flex items-center gap-2">
        {loading ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
        {loading && loadingLabel ? loadingLabel : children}
      </span>
    </Button>
  );
};
ProgressButton.displayName = "ProgressButton";

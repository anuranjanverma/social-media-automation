import { Link } from "@tanstack/react-router";
import { ArrowRight, CalendarDays, Check, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Top hero shown above the "Plan in Motion" ribbon.
 *
 * The calendar is an illustrative sample: the month grid and the event chips
 * are static demo content, clearly labelled as such. No live studio data.
 */

const MONTH = "December";
const YEAR = 2026;
const TODAY = 22;
const FIRST_WEEKDAY = 1; // Monday = 0; 1 Dec 2026 is a Tuesday.
const DAYS_IN_MONTH = 31;
const WEEKDAYS = ["M", "T", "W", "T", "F", "S", "S"];

type EventItem = {
  day: number;
  kind: string;
  title: string;
  tone: "a" | "b" | "c" | "d";
  /** Which pop-out slot the chip uses (index into the positioned chips). */
  pop?: 0 | 1 | 2 | 3;
};

const EVENTS: EventItem[] = [
  { day: 5, kind: "Awareness day", title: "World Soil Day", tone: "a", pop: 0 },
  { day: 10, kind: "Campaign", title: "Human Rights Day series", tone: "b" },
  { day: 15, kind: "Client · Northwind", title: "Winter launch", tone: "c", pop: 1 },
  { day: 21, kind: "Article", title: "Year in review", tone: "d", pop: 2 },
  { day: 25, kind: "Post", title: "Holiday greeting", tone: "a", pop: 3 },
];

const POP_POSITIONS = [
  { x: -34, y: 8, r: -5, delay: 0 },
  { x: 72, y: -16, r: 4, delay: 0.12 },
  { x: -40, y: 70, r: 3, delay: 0.24 },
  { x: 64, y: 78, r: -4, delay: 0.36 },
] as const;

const TONES: Record<EventItem["tone"], string> = {
  a: "ht-tone-a",
  b: "ht-tone-b",
  c: "ht-tone-c",
  d: "ht-tone-d",
};

function buildCells(): (number | null)[] {
  const cells: (number | null)[] = Array.from({ length: FIRST_WEEKDAY }, () => null);
  for (let d = 1; d <= DAYS_IN_MONTH; d++) cells.push(d);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

const CELLS = buildCells();
const EVENTS_BY_DAY = new Map(EVENTS.map((e) => [e.day, e]));

export function HomeTop() {
  const [active, setActive] = useState<number | null>(null);
  const activeEvent = active != null ? (EVENTS_BY_DAY.get(active) ?? null) : null;
  const rootRef = useRef<HTMLElement | null>(null);

  // Scroll-linked parallax: --ht-p runs 0 → 1 as the hero scrolls out of view.
  // Skipped when the user prefers reduced motion.
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    let raf = 0;
    let lastP = "";
    const update = () => {
      raf = 0;
      const rect = el.getBoundingClientRect();
      // Past the hero: pin the end state and let CSS pause its idle animations.
      const past = rect.bottom <= 0;
      el.classList.toggle("is-past", past);
      if (past) {
        if (lastP !== "1") {
          lastP = "1";
          el.style.setProperty("--ht-p", "1");
        }
        return;
      }
      const p = Math.min(1, Math.max(0, -rect.top / Math.max(1, rect.height)));
      const next = p.toFixed(3);
      if (next !== lastP) {
        lastP = next;
        el.style.setProperty("--ht-p", next);
      }
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      el.style.removeProperty("--ht-p");
      el.classList.remove("is-past");
    };
  }, []);

  return (
    <section ref={rootRef} className="ht-hero" aria-labelledby="ht-title">
      <div className="ht-glow" aria-hidden="true" />
      <div className="ht-inner">
        <div className="ht-copy">
          <p className="ht-eyebrow">
            <Sparkles className="ht-eyebrow-icon" aria-hidden="true" />
            Local-first social planning
          </p>
          <h1 id="ht-title" className="ht-title">
            Your calendar, already planned.
            <span> You decide what ships.</span>
          </h1>
          <p className="ht-lede">
            SocialAI Studio fills a season of awareness days, client campaigns, posts and articles — then waits for your
            approval before anything is scheduled or published. Everything stays on your own PC.
          </p>
          <div className="ht-actions">
            <Link to="/dashboard" className="ht-btn ht-btn-primary" data-magnetic="0.25">
              Open the studio
              <ArrowRight className="ht-btn-icon" aria-hidden="true" />
            </Link>
            <Link to="/contact" className="ht-btn ht-btn-ghost" data-magnetic="0.25">
              Let&apos;s talk
            </Link>
          </div>
          <ul className="ht-points">
            <li>
              <Check className="ht-check" aria-hidden="true" /> AI drafts — you approve every item
            </li>
            <li>
              <Check className="ht-check" aria-hidden="true" /> Nothing leaves your computer without review
            </li>
          </ul>
          <p className="ht-note">Illustrative preview · sample calendar, not live data</p>
        </div>

        <div className="ht-visual">
          <div className="ht-cal-wrap">
            <div className="ht-cal">
              <div className="ht-cal-head">
                <div>
                  <p className="ht-cal-month">{MONTH}</p>
                  <p className="ht-cal-year">{YEAR}</p>
                </div>
                <div className="ht-cal-badge">
                  <CalendarDays className="ht-cal-badge-icon" aria-hidden="true" />
                  <span>{EVENTS.length} planned</span>
                </div>
              </div>

              <div className="ht-grid" role="grid" aria-label={`${MONTH} ${YEAR} sample calendar`}>
                <div className="ht-row ht-row-head" role="row">
                  {WEEKDAYS.map((wd, i) => (
                    <span key={i} className="ht-wd" role="columnheader" aria-label={["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][i]}>
                      {wd}
                    </span>
                  ))}
                </div>
                {Array.from({ length: CELLS.length / 7 }, (_, row) => (
                  <div key={row} className="ht-row" role="row">
                    {CELLS.slice(row * 7, row * 7 + 7).map((day, col) => {
                      const ev = day != null ? EVENTS_BY_DAY.get(day) : undefined;
                      const isActive = ev != null && active === day;
                      return (
                        <span
                          key={col}
                          role="gridcell"
                          style={{ "--i": row * 7 + col } as React.CSSProperties}
                          className={cn(
                            "ht-day",
                            day == null && "ht-day-empty",
                            day === TODAY && "ht-day-today",
                            ev && "ht-day-event",
                            ev && TONES[ev.tone],
                            isActive && "is-active",
                          )}
                        >
                          {day != null && <span className="ht-day-num">{day}</span>}
                          {day === TODAY && <span className="ht-today-tag">today</span>}
                          {ev && <i className="ht-dot" aria-hidden="true" />}
                        </span>
                      );
                    })}
                  </div>
                ))}
              </div>

              <div className="ht-cal-foot" aria-live="polite">
                {activeEvent ? (
                  <>
                    <span className={cn("ht-foot-tag", TONES[activeEvent.tone])}>{activeEvent.kind}</span>
                    <span className="ht-foot-title">
                      {MONTH.slice(0, 3)} {activeEvent.day} · {activeEvent.title}
                    </span>
                  </>
                ) : (
                  <span className="ht-foot-hint">Select an event to see it on the calendar</span>
                )}
              </div>
            </div>

            <ul className="ht-pops" aria-label="Sample planned events">
              {EVENTS.filter((e) => e.pop != null).map((ev) => {
                const pos = POP_POSITIONS[ev.pop as 0 | 1 | 2 | 3];
                const isActive = active === ev.day;
                return (
                  <li
                    key={ev.day}
                    className="ht-pop-item"
                    style={
                      {
                        "--ht-x": `${pos.x}%`,
                        "--ht-y": `${pos.y}%`,
                        "--ht-r": `${pos.r}deg`,
                        "--ht-delay": `${pos.delay}s`,
                      } as React.CSSProperties
                    }
                  >
                    <button
                      type="button"
                      className={cn("ht-pop", TONES[ev.tone], isActive && "is-active")}
                      aria-pressed={isActive}
                      onMouseEnter={() => setActive(ev.day)}
                      onMouseLeave={() => setActive((cur) => (cur === ev.day ? null : cur))}
                      onFocus={() => setActive(ev.day)}
                      onBlur={() => setActive((cur) => (cur === ev.day ? null : cur))}
                      onClick={() => setActive((cur) => (cur === ev.day ? null : ev.day))}
                    >
                      <span className="ht-pop-kind">{ev.kind}</span>
                      <span className="ht-pop-title">{ev.title}</span>
                      <span className="ht-pop-day">
                        {MONTH.slice(0, 3)} {ev.day}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

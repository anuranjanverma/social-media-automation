import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState, type ReactNode } from "react";

export const PUBLIC_LINKS = [
  { to: "/about", label: "About" },
  { to: "/privacy", label: "Privacy Policy" },
  { to: "/terms", label: "Terms & Conditions" },
  { to: "/contact", label: "Contact" },
] as const;

/** Google Fonts used by the dark public pages (Inter Tight + IBM Plex Mono). */
export const PUBLIC_FONT_LINKS = [
  { rel: "preconnect", href: "https://fonts.googleapis.com" },
  { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" as const },
  {
    rel: "stylesheet",
    href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter+Tight:wght@400;500;600&display=swap",
  },
];

/**
 * Header actions for the dark public pages: the contact pill and the
 * public-pages menu (keyboard accessible, closes on outside click or Escape).
 */
export function PublicHeaderActions({ magnetic = false }: { magnetic?: boolean } = {}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const actsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!actsRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  return (
    <div className="hr-acts" ref={actsRef}>
      <Link to="/login" className="hr-pill hr-signin" data-magnetic={magnetic ? "0.3" : undefined}>
        SIGN IN
      </Link>
      <Link to="/contact" className="hr-pill hr-talk" data-magnetic={magnetic ? "0.3" : undefined}>
        <i className="hr-dot" aria-hidden="true" />
        LET&apos;S TALK
      </Link>
      <button
        type="button"
        className="hr-pill"
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls="public-menu"
        data-magnetic={magnetic ? "0.3" : undefined}
        onClick={() => setMenuOpen((open) => !open)}
      >
        MENU
        <b className="hr-menu-icon" aria-hidden="true" />
      </button>
      {menuOpen && (
        <nav id="public-menu" className="hr-menu" role="menu" aria-label="Public pages">
          {PUBLIC_LINKS.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              role="menuitem"
              activeProps={{ className: "is-active" }}
              onClick={() => setMenuOpen(false)}
            >
              {item.label}
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}

/**
 * Shared dark layout for the public content pages (About, Privacy, Terms, Contact).
 * Matches the home page's "Plan in Motion" palette, header and footer; the private
 * studio keeps its own light Field Planner shell.
 */
export function PublicChrome({ children }: { children: ReactNode }) {
  return (
    <div className="public-dark">
      <div className="pd-shell">
        <header className="pd-top">
          <Link to="/" className="hr-logo" aria-label="Social AI home">
            <img src="/logo-light.svg" alt="Social AI" width={502} height={106} />
          </Link>
          <PublicHeaderActions />
        </header>

        <main className="pd-main">{children}</main>

        <footer className="pd-foot">
          <div className="pd-foot-inner">
            <div>
              <p className="pd-foot-title">SocialAI Studio</p>
              <p className="pd-foot-copy">Local-first AI event calendars and social planning on your own PC.</p>
            </div>
            <nav aria-label="Footer" className="pd-foot-links">
              {PUBLIC_LINKS.map((n) => (
                <Link key={n.to} to={n.to} activeProps={{ className: "is-active" }}>
                  {n.label}
                </Link>
              ))}
            </nav>
          </div>
          <div className="pd-foot-bottom">
            <span>© {new Date().getFullYear()} SocialAI Studio. Your data stays on your computer.</span>
            <Link to="/dashboard" className="hr-cta">
              OPEN THE STUDIO
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}

export function Prose({
  eyebrow,
  title,
  intro,
  updated,
  children,
}: {
  eyebrow?: string;
  title: string;
  intro: string;
  updated?: string;
  children: ReactNode;
}) {
  return (
    <div className="pd-page pd-prose">
      {eyebrow && <p className="pd-eyebrow">{eyebrow}</p>}
      <h1 className="pd-title">{title}</h1>
      {intro && <p className="pd-intro">{intro}</p>}
      {updated && <p className="pd-updated">Last updated {updated}</p>}
      <div className="pd-prose-body">{children}</div>
    </div>
  );
}

export function Section({ heading, children }: { heading: string; children: ReactNode }) {
  return (
    <section className="pd-section">
      <h2>{heading}</h2>
      <div className="pd-section-body">{children}</div>
    </section>
  );
}

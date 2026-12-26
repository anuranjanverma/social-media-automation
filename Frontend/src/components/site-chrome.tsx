import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";

const PUBLIC_NAV = [
  { to: "/about", label: "About" },
  { to: "/privacy", label: "Privacy Policy" },
  { to: "/terms", label: "Terms & Conditions" },
  { to: "/contact", label: "Contact" },
] as const;

/**
 * Light Field Planner shell used by the sign-in page (the studio's own pages
 * use AppShell). The public marketing pages use PublicChrome instead.
 * Deliberately has no sign-in button: the studio portal is reached only by
 * opening /dashboard (or /login) directly.
 */
export function SiteChrome({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background">
      <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
          <Link to="/" className="flex items-center gap-2.5" aria-label="Social AI home">
            <img src="/logo-light.svg" alt="Social AI" width={502} height={106} className="hidden h-9 w-auto dark:block" />
            <img src="/logo-ink.svg" alt="Social AI" width={502} height={106} className="h-9 w-auto dark:hidden" />
          </Link>
          <nav aria-label="Public pages" className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-medium text-muted-foreground">
            {PUBLIC_NAV.map((n) => (
              <Link key={n.to} to={n.to} className="hover:text-foreground" activeProps={{ className: "text-foreground" }}>
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

      <main className="flex-1">{children}</main>

      <footer className="border-t bg-card/60">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8 sm:px-6 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-display text-lg font-semibold">SocialAI Studio</p>
            <p className="mt-1 text-sm text-muted-foreground">Local-first AI event calendars and social planning on your own PC.</p>
          </div>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {PUBLIC_NAV.map((n) => (
              <Link key={n.to} to={n.to} className="hover:text-foreground">
                {n.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="border-t">
          <p className="mx-auto w-full max-w-6xl px-4 py-4 text-xs text-muted-foreground sm:px-6">
            © {new Date().getFullYear()} SocialAI Studio. Your data stays on your computer.
          </p>
        </div>
      </footer>
    </div>
  );
}

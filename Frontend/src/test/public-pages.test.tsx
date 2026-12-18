import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Route as AboutRoute } from "@/routes/about";
import { Route as ContactRoute } from "@/routes/contact";
import { Route as PrivacyRoute } from "@/routes/privacy";
import { Route as TermsRoute } from "@/routes/terms";

type PageComponent = (props: Record<string, never>) => React.ReactNode;

function renderAt(path: string, Page: PageComponent) {
  const rootRoute = createRootRoute({ component: () => <Page /> });
  const placeholder = createRoute({ getParentRoute: () => rootRoute, path: "/$" });
  const router = createRouter({
    routeTree: rootRoute.addChildren([placeholder]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { queryClient: new QueryClient() },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

const PAGES = [
  { path: "/about", Route: AboutRoute, heading: /A social content studio that lives on your PC/i },
  { path: "/privacy", Route: PrivacyRoute, heading: /^Privacy Policy$/i },
  { path: "/terms", Route: TermsRoute, heading: /^Terms & Conditions$/i },
  { path: "/contact", Route: ContactRoute, heading: /How can we help\?/i },
] as const;

describe.each(PAGES)("dark public page $path", ({ path, Route, heading }) => {
  const Page = Route.options.component as unknown as PageComponent;

  it("renders the shared dark header, footer and real links", async () => {
    renderAt(path, Page);
    expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();

    // Shared dark identity wrapper, not the light Field Planner shell.
    expect(document.querySelector(".public-dark")).not.toBeNull();
    expect(document.querySelector(".site-chrome, .bg-background")).toBeNull();

    // Header: logo home link, contact pill, menu button. No sign-in link in the header.
    expect(screen.getByRole("link", { name: /Social AI home/i })).toHaveAttribute("href", "/");
    expect(screen.queryByRole("link", { name: /SIGN IN/i })).toBeNull();
    expect(screen.getByRole("link", { name: /LET'S TALK/i })).toHaveAttribute("href", "/contact");
    expect(screen.getByRole("button", { name: /MENU/i })).toBeInTheDocument();

    // Footer: public nav + studio entry.
    for (const [label, href] of [
      ["Privacy Policy", "/privacy"],
      ["Terms & Conditions", "/terms"],
      ["About", "/about"],
      ["OPEN THE STUDIO", "/dashboard"],
    ] as const) {
      const links = screen.getAllByRole("link", { name: label });
      expect(links.some((a) => a.getAttribute("href") === href)).toBe(true);
    }

    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("href")).not.toBe("#");
      expect(link.getAttribute("href")).toBeTruthy();
    }
  });

  it("opens the shared public menu with the four public destinations", async () => {
    renderAt(path, Page);
    await screen.findByRole("heading", { name: heading });

    const menuButton = screen.getByRole("button", { name: /MENU/i });
    expect(menuButton).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menuButton);
    expect(menuButton).toHaveAttribute("aria-expanded", "true");

    const menu = screen.getByRole("menu", { name: "Public pages" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("href")),
    ).toEqual(["/about", "/privacy", "/terms", "/contact"]);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Public pages" })).toBeNull();
  });
});

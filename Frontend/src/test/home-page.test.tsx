import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from "@tanstack/react-router";
import { render, screen, within, fireEvent } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { HomeRibbon } from "@/components/home-ribbon";

// jsdom has no WebGL; the page must stay on its static illustrative stage.
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});

function renderHome() {
  const rootRoute = createRootRoute({ component: () => <HomeRibbon /> });
  const placeholder = createRoute({ getParentRoute: () => rootRoute, path: "/$" });
  const router = createRouter({
    routeTree: rootRoute.addChildren([placeholder]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { queryClient: new QueryClient() },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return router;
}

describe("public home page (Plan in Motion)", () => {
  it("renders the headline and a static illustrative stage before WebGL starts", async () => {
    renderHome();
    expect(await screen.findByRole("heading", { name: "Plan in motion" })).toBeInTheDocument();
    expect(screen.getByTestId("home-static-stage")).toBeInTheDocument();
    expect(screen.getAllByText(/Illustrative preview/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Illustrative visuals/)).toBeInTheDocument();
  });

  it("renders the calendar hero above the ribbon with sample events that select a day", async () => {
    renderHome();
    expect(
      await screen.findByRole("heading", { name: /Your calendar, already planned/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("grid", { name: /sample calendar/i })).toBeInTheDocument();

    const chip = screen.getByRole("button", { name: /World Soil Day/i });
    expect(chip).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/Dec 5 · World Soil Day/i)).toBeInTheDocument();
  });

  it("links every action to a real destination and never to a dead href", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Plan in motion" });

    const links = screen.getAllByRole("link");
    for (const link of links) {
      expect(link.getAttribute("href")).not.toBe("#");
      expect(link.getAttribute("href")).toBeTruthy();
    }

    const openStudio = screen.getAllByRole("link", { name: /Open the studio/i });
    expect(openStudio.length).toBeGreaterThanOrEqual(1);
    for (const link of openStudio) expect(link.getAttribute("href")).toBe("/dashboard");

    const talkLinks = screen.getAllByRole("link", { name: /Let's talk/i });
    expect(talkLinks.length).toBeGreaterThanOrEqual(1);
    for (const link of talkLinks) expect(link.getAttribute("href")).toBe("/contact");
  });

  it("opens the public menu with About, Privacy, Terms and Contact", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Plan in motion" });

    const menuButton = screen.getByRole("button", { name: /Menu/i });
    expect(menuButton).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menuButton);
    expect(menuButton).toHaveAttribute("aria-expanded", "true");

    const menu = screen.getByRole("menu", { name: "Public pages" });
    const hrefs = within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.getAttribute("href"));
    expect(hrefs).toEqual(["/about", "/privacy", "/terms", "/contact"]);
  });

  it("renders the header before the static stage content", async () => {
    renderHome();
    const heading = await screen.findByRole("heading", { name: "Plan in motion" });
    const header = screen.getByRole("banner");
    // In static mode the stage is a flex column: header first, hero next, footer last.
    expect(header.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not present fabricated publishing or connection statuses", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Plan in motion" });
    expect(screen.queryByText(/publishing verified/i)).toBeNull();
    expect(screen.queryByText(/connected · scheduled/i)).toBeNull();
  });

  it("adds the information section after the ribbon with real feature and step content", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Plan in motion" });

    const info = document.getElementById("features");
    expect(info).not.toBeNull();
    expect(within(info!).getByRole("heading", { name: /A season of content, planned and published/i })).toBeInTheDocument();

    for (const title of [
      "Global & client calendars",
      "AI Content Studio",
      "Brand voices",
      "Approve before publishing",
      "Campaigns & posts",
      "Background automation",
      "Blog & WordPress",
      "Private by design",
      "Backups & export",
    ]) {
      expect(within(info!).getByRole("heading", { name: title })).toBeInTheDocument();
    }

    for (const step of ["Plan", "Create", "Approve", "Publish"]) {
      expect(within(info!).getByRole("heading", { name: step })).toBeInTheDocument();
    }

    // The info section's own links point to real destinations and close the page.
    const links = within(info!).getAllByRole("link");
    for (const link of links) expect(link.getAttribute("href")).not.toBe("#");
    const footer = within(info!).getByRole("navigation", { name: "Public pages" });
    expect(within(footer).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      "/about",
      "/privacy",
      "/terms",
      "/contact",
    ]);
  });

  it("drives the info section reveal from scroll progress", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Plan in motion" });

    const info = document.getElementById("features")!;
    expect(info).toHaveClass("hr-reveal-armed");
    const revealEls = info.querySelectorAll<HTMLElement>("[data-reveal]");
    expect(revealEls.length).toBeGreaterThanOrEqual(9 + 4);
    // jsdom rects are zero-height at the top: progress is 1, so nothing is hidden.
    for (const el of revealEls) expect(Number(el.style.getPropertyValue("--rv"))).toBeGreaterThan(0.99);

    // Cards enter horizontally: left column from the left, right column from the right.
    const features = info.querySelectorAll<HTMLElement>(".hr-feature");
    expect(features[0]?.style.getPropertyValue("--rvx")).toBe("-92px");
    expect(features[2]?.style.getPropertyValue("--rvx")).toBe("92px");
    const steps = info.querySelectorAll<HTMLElement>(".hr-step");
    expect(steps[0]?.style.getPropertyValue("--rvx")).toBe("-92px");
    expect(steps[1]?.style.getPropertyValue("--rvx")).toBe("92px");
  });

  it("marks the buttons as magnetic", async () => {
    renderHome();
    await screen.findByRole("heading", { name: "Plan in motion" });
    for (const link of screen.getAllByRole("link", { name: /Open the studio|Let's talk/i })) {
      expect(link).toHaveAttribute("data-magnetic");
    }
  });
});

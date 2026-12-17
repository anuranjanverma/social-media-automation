import { QueryClient } from "@tanstack/react-query";
import { createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/");

    expect(matches.at(-1)?.routeId).not.toBe(rootRouteId);
  });

  it("exposes the WordPress blog page", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    const matches = router.matchRoutes("/blog");

    expect(matches.at(-1)?.routeId).toBe("/_app/blog");
  });

  it("exposes the public pages and the sign-in page outside the private studio layout", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    expect(router.matchRoutes("/").at(-1)?.routeId).toBe("/");
    for (const [path, routeId] of [
      ["/about", "/about"],
      ["/privacy", "/privacy"],
      ["/terms", "/terms"],
      ["/contact", "/contact"],
      ["/login", "/login"],
    ] as const) {
      expect(router.matchRoutes(path).at(-1)?.routeId).toBe(routeId);
    }
  });

  it("keeps the private studio pages under the guarded /_app layout", () => {
    const router = createRouter({ routeTree, context: { queryClient: new QueryClient() } });

    for (const path of ["/dashboard", "/settings", "/posts"]) {
      expect(router.matchRoutes(path).some((m) => m.routeId === "/_app")).toBe(true);
    }
  });
});

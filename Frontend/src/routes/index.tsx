import { createFileRoute } from "@tanstack/react-router";
import { HomeRibbon } from "@/components/home-ribbon";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "SocialAI Studio — Plan in Motion" },
      {
        name: "description",
        content:
          "A social content studio where a ribbon of illustrative client work sweeps into a grid of connected stages. AI drafts, you approve, publishing runs on schedule.",
      },
      { property: "og:title", content: "SocialAI Studio — Plan in Motion" },
      {
        property: "og:description",
        content:
          "Plan, draft, review and approve every client's calendar in one studio. Your data stays on your own PC.",
      },
      { property: "og:type", content: "website" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter+Tight:wght@400;500;600&display=swap",
      },
    ],
  }),
  component: HomePage,
});

function HomePage() {
  return <HomeRibbon />;
}

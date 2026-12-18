import { createFileRoute } from "@tanstack/react-router";
import { HomeRibbon } from "@/components/home-ribbon";
import { PUBLIC_FONT_LINKS } from "@/components/public-chrome";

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
    links: [...PUBLIC_FONT_LINKS],
  }),
  component: HomePage,
});

function HomePage() {
  return <HomeRibbon />;
}

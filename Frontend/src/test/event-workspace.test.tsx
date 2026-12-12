import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventWorkspace } from "@/components/event-workspace";
import type * as Repo from "@/lib/repo";

const mocks = vi.hoisted(() => ({
  savePost: vi.fn(),
  getSettings: vi.fn(),
  listClientSocialHandles: vi.fn(),
}));

vi.mock("@/lib/repo", async (importOriginal) => {
  const actual = await importOriginal<typeof Repo>();
  return { ...actual, ...mocks };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const calendar: Repo.Calendar = {
  id: "cal1",
  name: "Global Calendar",
  industry: "Health",
  region: "Global",
  theme: "",
  default_time: "10:00",
  timezone: "Asia/Kolkata",
  client_id: null,
  is_global: 1,
  scope: "GLOBAL",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const event: Repo.EventRow = {
  id: "ev1",
  calendar_id: "cal1",
  client_id: null,
  name: "World AIDS Day",
  short_description: "Raise awareness and share prevention resources.",
  detailed_description: "",
  category: "Health",
  industry: "Health",
  region: "Global",
  start_date: "2026-12-01",
  end_date: "2026-12-01",
  importance: "high",
  event_kind: "official_observance",
  source_url: "",
  verification_status: "unverified",
  campaign_topic: "Awareness",
  content_format: "Post",
  hashtags: '["#WorldAIDSDay"]',
  image_prompt: "",
  video_prompt: "",
  platforms: '["instagram"]',
  time_override: null,
  event_status: "active",
  approval_status: "approved",
  publish_status: "not_scheduled",
  approved_at: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
};

const post: Repo.PostRow = {
  id: "p1",
  body: "A calm holiday caption",
  platform: "instagram",
  status: "draft",
  scheduled_at: "2026-12-01T10:00",
  fail_reason: null,
  campaign_id: null,
  client_id: null,
  topic: "Holiday post",
  pillar: "",
  content_format: "Post",
  hashtags: "[]",
  media_asset_id: null,
  media_required: 0,
  external_post_id: null,
  external_status: "",
  external_checked_at: null,
  privacy: "private",
  title: "",
  description: "",
  tags: "[]",
};

function renderWorkspace(posts: Repo.PostRow[] = []) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <EventWorkspace calendar={calendar} events={[event]} posts={posts} />
    </QueryClientProvider>,
  );
}

function openWithKeyboard(element: HTMLElement) {
  element.focus();
  fireEvent.keyDown(element, { key: "Enter" });
}

describe("EventWorkspace draft posts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.savePost.mockResolvedValue(undefined);
    mocks.getSettings.mockResolvedValue({});
    mocks.listClientSocialHandles.mockResolvedValue([]);
  });

  it("creates a draft post from an event", async () => {
    renderWorkspace();

    openWithKeyboard(screen.getByRole("combobox", { name: "Show As" }));
    fireEvent.click(await screen.findByRole("option", { name: "List View" }));

    fireEvent.click(await screen.findByRole("button", { name: "Create draft post" }));

    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({
          status: "draft",
          platform: "instagram",
          topic: "World AIDS Day",
          body: "Raise awareness and share prevention resources.",
          client_id: null,
          scheduled_at: "2026-12-01T10:00",
        }),
      ),
    );
  });

  it("opens the post editor from list view", async () => {
    renderWorkspace([post]);

    openWithKeyboard(screen.getByRole("combobox", { name: "Show As" }));
    fireEvent.click(await screen.findByRole("option", { name: "List View" }));

    fireEvent.click(await screen.findByRole("button", { name: "Edit post Holiday post" }));
    expect(await screen.findByLabelText("Edit post body")).toHaveValue("A calm holiday caption");
  });
});

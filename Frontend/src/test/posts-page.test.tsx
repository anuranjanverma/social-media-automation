import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { PostsPage } from "@/routes/_app/posts";
import type * as Repo from "@/lib/repo";

const mocks = vi.hoisted(() => ({
  listPosts: vi.fn(),
  listClients: vi.fn(),
  savePost: vi.fn(),
  uploadMedia: vi.fn(),
}));

vi.mock("@/lib/repo", async (importOriginal) => {
  const actual = await importOriginal<typeof Repo>();
  return { ...actual, ...mocks };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

const clients = [
  { id: "cl1", name: "Acme" },
  { id: "cl2", name: "Beta" },
] as Repo.Client[];

const post = (id: string, client_id: string, body: string, overrides: Partial<Repo.PostRow> = {}): Repo.PostRow => ({
  id,
  body,
  platform: "instagram",
  status: "pending_approval",
  scheduled_at: "2026-12-01T10:00",
  fail_reason: null,
  campaign_id: null,
  client_id,
  topic: "",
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
  ...overrides,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <PostsPage />
    </QueryClientProvider>,
  );
}

function openWithKeyboard(element: HTMLElement) {
  element.focus();
  fireEvent.keyDown(element, { key: "Enter" });
}

describe("PostsPage client filter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.listClients.mockResolvedValue(clients);
    mocks.listPosts.mockResolvedValue([post("p1", "cl1", "Acme launch post"), post("p2", "cl2", "Beta launch post")]);
    mocks.savePost.mockResolvedValue(undefined);
    mocks.uploadMedia.mockResolvedValue({ id: "media1", filename: "clip.mp4", mime: "video/mp4", bytes: 10, tags: "", folder: "", path: "videos/x.mp4", sha256: null });
  });

  it("shows only the selected client's posts", async () => {
    renderPage();
    expect(await screen.findByText("Acme launch post")).toBeInTheDocument();
    expect(screen.getByText("Beta launch post")).toBeInTheDocument();

    openWithKeyboard(screen.getByRole("combobox", { name: "Client view" }));
    fireEvent.click(await screen.findByRole("option", { name: "Acme" }));

    expect(await screen.findByText("Acme launch post")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText("Beta launch post")).not.toBeInTheDocument());
  });

  it("saves a new post to the selected client", async () => {
    renderPage();
    await screen.findByText("Acme launch post");

    openWithKeyboard(screen.getByRole("combobox", { name: "Client view" }));
    fireEvent.click(await screen.findByRole("option", { name: "Acme" }));
    await screen.findByText(/New posts are saved to this client/);

    fireEvent.change(screen.getByPlaceholderText("Post body"), { target: { value: "New Acme post" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(expect.objectContaining({ body: "New Acme post", client_id: "cl1", status: "draft" })),
    );
  });

  it("uploads a YouTube video and saves its media reference", async () => {
    renderPage();
    await screen.findByText("Acme launch post");

    openWithKeyboard(screen.getByRole("combobox", { name: "Client view" }));
    fireEvent.click(await screen.findByRole("option", { name: "Acme" }));
    await screen.findByText(/New posts are saved to this client/);

    openWithKeyboard(screen.getByRole("combobox", { name: "Platform" }));
    fireEvent.click(await screen.findByRole("option", { name: "YouTube" }));

    fireEvent.change(screen.getByLabelText("YouTube video"), {
      target: { files: [new File(["video"], "clip.mp4", { type: "video/mp4" })] },
    });
    fireEvent.change(screen.getByLabelText("YouTube title"), { target: { value: "Launch video" } });
    fireEvent.change(screen.getByLabelText("Scheduled date and time"), { target: { value: "2026-12-03T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Schedule post" }));

    await waitFor(() => expect(mocks.uploadMedia).toHaveBeenCalled());
    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({
          platform: "youtube",
          status: "scheduled",
          title: "Launch video",
          media_asset_id: "media1",
          scheduled_at: "2026-12-03T10:00",
        }),
      ),
    );
  });

  it("blocks scheduling a YouTube post without media", async () => {
    mocks.listPosts.mockResolvedValue([
      post("yt1", "cl1", "", { platform: "youtube", status: "approved", title: "Ready video", topic: "Ready video" }),
    ]);
    renderPage();

    await screen.findByText("Ready video");
    fireEvent.click(screen.getByRole("button", { name: "Mark scheduled" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Attach a YouTube video before scheduling this post."),
    );
    expect(mocks.savePost).not.toHaveBeenCalled();
  });

  it("attaches media to an AI-created YouTube post and schedules it", async () => {
    let rows = [
      post("ai1", "cl1", "AI caption", {
        platform: "youtube",
        status: "approved",
        topic: "AI topic",
        title: "",
        media_asset_id: null,
        scheduled_at: "2026-12-05T10:00",
        hashtags: '["#ai"]',
      }),
    ];
    mocks.listPosts.mockImplementation(async () => rows);
    mocks.savePost.mockImplementation(async (p: Partial<Repo.PostRow> & { body: string }) => {
      rows = rows.map((row) => (row.id === p.id ? ({ ...row, ...p } as Repo.PostRow) : row));
    });
    renderPage();

    await screen.findByText("AI topic");
    fireEvent.click(screen.getByRole("button", { name: "Edit / attach video" }));

    const title = await screen.findByLabelText("Edit YouTube title");
    expect(title).toHaveValue("AI topic");
    fireEvent.change(screen.getByLabelText("YouTube video file"), {
      target: { files: [new File(["video"], "clip.mp4", { type: "video/mp4" })] },
    });
    fireEvent.change(title, { target: { value: "AI topic video" } });
    fireEvent.change(screen.getByLabelText("Edit scheduled date and time"), {
      target: { value: "2026-12-06T09:30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.uploadMedia).toHaveBeenCalledWith(expect.any(File)));
    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "ai1",
          platform: "youtube",
          status: "approved",
          title: "AI topic video",
          media_asset_id: "media1",
          scheduled_at: "2026-12-06T09:30",
        }),
      ),
    );

    await screen.findByText("AI topic video");
    fireEvent.click(screen.getByRole("button", { name: "Mark scheduled" }));
    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "ai1",
          status: "scheduled",
          title: "AI topic video",
          media_asset_id: "media1",
        }),
      ),
    );
  });

  it("edits a non-YouTube post from the list", async () => {
    renderPage();
    await screen.findByText("Acme launch post");

    fireEvent.click(screen.getAllByRole("button", { name: "Edit post" })[0]!);
    fireEvent.change(await screen.findByLabelText("Edit post body"), { target: { value: "Updated Acme launch post" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({ id: "p1", platform: "instagram", body: "Updated Acme launch post", media_required: 0 }),
      ),
    );
  });

  it("attaches media and marks it required", async () => {
    renderPage();
    await screen.findByText("Acme launch post");

    fireEvent.click(screen.getAllByRole("button", { name: "Edit post" })[0]!);
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByLabelText("Media is required"));
    fireEvent.change(within(dialog).getByLabelText("Post media file"), {
      target: { files: [new File(["image"], "cover.png", { type: "image/png" })] },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.uploadMedia).toHaveBeenCalled());
    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({ id: "p1", media_asset_id: "media1", media_required: 1 }),
      ),
    );
  });

  it("blocks scheduling a media-required post without media", async () => {
    mocks.listPosts.mockResolvedValue([post("m1", "cl1", "Needs media", { status: "approved", media_required: 1 })]);
    renderPage();

    await screen.findByText("Needs media");
    fireEvent.click(screen.getByRole("button", { name: "Mark scheduled" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Attach media before scheduling this post."));
    expect(mocks.savePost).not.toHaveBeenCalled();
  });

  it("reschedules a failed post", async () => {
    mocks.listPosts.mockResolvedValue([
      post("f1", "cl1", "Failed launch", { status: "failed", fail_reason: "quota", scheduled_at: "2026-12-01T09:00" }),
    ]);
    renderPage();

    await screen.findByText("Failed launch");
    fireEvent.click(screen.getByRole("button", { name: "Reschedule" }));
    fireEvent.change(await screen.findByLabelText("Edit scheduled date and time"), {
      target: { value: "2026-12-09T11:30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reschedule post" }));

    await waitFor(() =>
      expect(mocks.savePost).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "f1",
          status: "scheduled",
          scheduled_at: "2026-12-09T11:30",
          fail_reason: null,
          external_status: "",
        }),
      ),
    );
  });
});

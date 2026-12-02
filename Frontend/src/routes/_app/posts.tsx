import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ALL_CLIENTS } from "@/lib/client-view";
import { PLATFORM_LABEL, PLATFORMS } from "@/lib/platforms";
import * as repo from "@/lib/repo";

export const Route = createFileRoute("/_app/posts")({
  head: () => ({ meta: [{ title: "Posts — SocialAI Studio" }] }),
  component: PostsPage,
});

function parseTags(raw: string): string[] {
  try {
    const value = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

type EditPost = {
  post: repo.PostRow;
  title: string;
  description: string;
  tags: string;
  privacy: string;
  scheduledAt: string;
  videoFile: File | null;
};

export function PostsPage() {
  const qc = useQueryClient();
  const { data: posts = [] } = useQuery({ queryKey: ["posts"], queryFn: () => repo.listPosts() });
  const { data: clients = [] } = useQuery({ queryKey: ["clients"], queryFn: repo.listClients });
  const [clientFilter, setClientFilter] = useState(ALL_CLIENTS);
  const [body, setBody] = useState("");
  const [platform, setPlatform] = useState("instagram");
  const [scheduledAt, setScheduledAt] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [privacy, setPrivacy] = useState("private");
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [editingPost, setEditingPost] = useState<EditPost | null>(null);
  const [editingUploading, setEditingUploading] = useState(false);
  const selectedClient = clients.find((c) => c.id === clientFilter) ?? null;
  const visiblePosts = selectedClient ? posts.filter((p) => p.client_id === selectedClient.id) : posts;
  const isYouTube = platform === "youtube";
  const refresh = () => qc.invalidateQueries({ queryKey: ["posts"] });

  const openEdit = (p: repo.PostRow) => {
    const existingTags = parseTags(p.tags);
    const fallbackTags = parseTags(p.hashtags);
    setEditingPost({
      post: p,
      title: p.title || p.topic || "",
      description: p.description || p.body || "",
      tags: (existingTags.length ? existingTags : fallbackTags).join(", "),
      privacy: p.privacy || "private",
      scheduledAt: p.scheduled_at ? p.scheduled_at.slice(0, 16) : "",
      videoFile: null,
    });
  };

  const saveEdit = async () => {
    const current = editingPost;
    if (!current) return;
    setEditingUploading(true);
    try {
      let mediaAssetId = current.post.media_asset_id;
      if (current.videoFile) {
        const asset = await repo.uploadMedia(current.videoFile);
        mediaAssetId = asset.id;
      }
      const tagList = current.tags.split(",").map((t) => t.trim()).filter(Boolean);
      await repo.savePost({
        ...current.post,
        platform: "youtube",
        body: current.description,
        title: current.title.trim(),
        description: current.description,
        tags: JSON.stringify(tagList),
        privacy: current.privacy,
        scheduled_at: current.scheduledAt || null,
        media_asset_id: mediaAssetId,
      });
      setEditingPost(null);
      toast.success("YouTube post updated");
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update the YouTube post.");
    } finally {
      setEditingUploading(false);
    }
  };

  const create = async (status: string) => {
    if (isYouTube) {
      if (!videoFile) return void toast.error("Choose a YouTube video file first.");
      if (!title.trim()) return void toast.error("Add a YouTube title first.");
    } else if (!body.trim()) {
      return void toast.error("Write the post first.");
    }
    if (status === "scheduled" && !scheduledAt) return void toast.error("Choose the scheduled date and time.");
    if (!selectedClient && clients.length) {
      return void toast.error("Choose a client first so the post appears in the right client view.");
    }
    let mediaAssetId: string | null = null;
    if (isYouTube && videoFile) {
      setUploading(true);
      try {
        const asset = await repo.uploadMedia(videoFile);
        mediaAssetId = asset.id;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Could not upload the video.");
        return;
      } finally {
        setUploading(false);
      }
    }
    const tagList = tags.split(",").map((t) => t.trim()).filter(Boolean);
    await repo.savePost({
      body: isYouTube ? description.trim() || body : body,
      platform,
      status,
      client_id: selectedClient?.id ?? null,
      scheduled_at: scheduledAt || null,
      title: isYouTube ? title.trim() : "",
      description: isYouTube ? description : "",
      tags: JSON.stringify(tagList),
      privacy,
      media_asset_id: mediaAssetId,
    });
    setBody("");
    setScheduledAt("");
    setTitle("");
    setDescription("");
    setTags("");
    setVideoFile(null);
    toast.success(`Saved as ${status}${selectedClient ? ` for ${selectedClient.name}` : ""}`);
    refresh();
  };

  const setStatus = async (p: repo.PostRow, status: string) => {
    if (status === "scheduled") {
      if (p.platform === "youtube" && !p.media_asset_id) {
        return void toast.error("Attach a YouTube video before scheduling this post.");
      }
      if (p.platform === "youtube" && !p.title.trim()) {
        return void toast.error("Add a YouTube title before scheduling this post.");
      }
      if (!p.scheduled_at) {
        return void toast.error("Choose a scheduled date and time before scheduling.");
      }
    }
    await repo.savePost({ ...p, status });
    refresh();
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Posts & approvals"
        subtitle="Draft → pending → approved → scheduled. YouTube posts publish through the connected channel."
        actions={
          <Select value={clientFilter} onValueChange={setClientFilter}>
            <SelectTrigger className="w-52" aria-label="Client view">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_CLIENTS}>All clients</SelectItem>
              {clients.map((client) => (
                <SelectItem key={client.id} value={client.id}>{client.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {selectedClient && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border bg-card px-4 py-3 text-sm">
          <p>
            Showing <strong>{selectedClient.name}</strong> · {visiblePosts.length} post{visiblePosts.length === 1 ? "" : "s"}
          </p>
          <span className="text-muted-foreground">New posts are saved to this client.</span>
        </div>
      )}
      <section className="space-y-3 rounded-2xl border bg-card p-5 shadow-soft">
        <div className="flex flex-wrap gap-2">
          <Select value={platform} onValueChange={setPlatform}>
            <SelectTrigger className="w-44" aria-label="Platform">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PLATFORMS.map((p) => (
                <SelectItem key={p} value={p}>{PLATFORM_LABEL[p] ?? p}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="datetime-local"
            aria-label="Scheduled date and time"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            className="w-60"
          />
        </div>
        {isYouTube ? (
          <div className="space-y-3 rounded-xl border bg-muted/30 p-3">
            <Input
              type="file"
              accept="video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv"
              aria-label="YouTube video"
              onChange={(e) => setVideoFile(e.target.files?.[0] ?? null)}
            />
            {videoFile && <p className="text-xs text-muted-foreground">Selected: {videoFile.name}</p>}
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Video title" aria-label="YouTube title" maxLength={100} />
            <Textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={4} placeholder="Video description" maxLength={5000} />
            <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags, comma separated" aria-label="YouTube tags" />
            <Select value={privacy} onValueChange={setPrivacy}>
              <SelectTrigger className="w-44" aria-label="Privacy">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="private">Private</SelectItem>
                <SelectItem value="unlisted">Unlisted</SelectItem>
                <SelectItem value="public">Public</SelectItem>
              </SelectContent>
            </Select>
          </div>
        ) : (
          <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} placeholder="Post body" />
        )}
        {!selectedClient && clients.length > 0 && (
          <p className="text-xs text-muted-foreground">Choose a client above to assign new posts to that client.</p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button disabled={uploading} onClick={() => void create("draft")}>{uploading ? "Uploading…" : "Save draft"}</Button>
          <Button disabled={uploading} variant="outline" onClick={() => void create("pending_approval")}>Submit for approval</Button>
          <Button disabled={uploading} variant="outline" onClick={() => void create("scheduled")}>Schedule post</Button>
        </div>
      </section>
      <ul className="space-y-3">
        {visiblePosts.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {selectedClient ? `No posts for ${selectedClient.name} yet.` : "No posts yet."}
          </p>
        )}
        {visiblePosts.map((p) => {
          const postTags = parseTags(p.tags);
          const hashtags = parseTags(p.hashtags);
          const clientName = clients.find((c) => c.id === p.client_id)?.name;
          return (
            <li key={p.id} className="rounded-2xl border bg-card p-4 shadow-soft">
              <p className="text-xs uppercase tracking-wide text-muted-foreground">
                {p.status} · {p.platform || "no platform"}
                {clientName ? ` · ${clientName}` : ""}
                {p.scheduled_at ? ` · ${p.scheduled_at.replace("T", " ").slice(0, 16)}` : ""}
                {p.external_status ? ` · ${p.external_status}` : ""}
              </p>
              {(p.title || p.topic) && (
                <p className="mt-2 text-sm font-semibold">
                  {p.title || p.topic}
                  {p.pillar ? <span className="font-normal text-muted-foreground"> · {p.pillar}</span> : null}
                  {p.content_format ? <span className="font-normal text-muted-foreground"> · {p.content_format}</span> : null}
                </p>
              )}
              <p className="mt-2 whitespace-pre-wrap text-sm">{p.description || p.body}</p>
              {postTags.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{postTags.join(" ")}</p>}
              {postTags.length === 0 && hashtags.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{hashtags.join(" ")}</p>}
              {p.media_asset_id && (
                <video className="mt-3 max-h-64 w-full rounded-xl bg-black" controls preload="metadata" src={repo.mediaUrl(p.media_asset_id)} />
              )}
              {p.external_post_id && (
                <p className="mt-2 text-sm">
                  YouTube video:{" "}
                  <a
                    className="underline underline-offset-2"
                    href={`https://www.youtube.com/watch?v=${encodeURIComponent(p.external_post_id)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {p.external_post_id}
                  </a>
                  {p.privacy ? <span className="text-muted-foreground"> · {p.privacy}</span> : null}
                </p>
              )}
              {p.fail_reason && <p className="mt-2 text-sm text-destructive">{p.fail_reason}</p>}
              <div className="mt-3 flex flex-wrap gap-2">
                {p.status === "draft" && (
                  <Button size="sm" variant="outline" onClick={() => void setStatus(p, "pending_approval")}>Submit for approval</Button>
                )}
                {p.status === "pending_approval" && (
                  <>
                    <Button size="sm" onClick={() => void setStatus(p, "approved")}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => void setStatus(p, "rejected")}>Reject</Button>
                  </>
                )}
                {p.status === "approved" && (
                  <Button size="sm" onClick={() => void setStatus(p, "scheduled")}>Mark scheduled</Button>
                )}
                {p.platform === "youtube" && p.status !== "published" && (
                  <Button size="sm" variant="outline" onClick={() => openEdit(p)}>
                    <Pencil /> Edit / attach video
                  </Button>
                )}
                {p.status === "rejected" && <p className="text-xs text-muted-foreground">Rejected posts cannot be published automatically.</p>}
              </div>
            </li>
          );
        })}
      </ul>

      <Dialog
        open={!!editingPost}
        onOpenChange={(open) => {
          if (!open && !editingUploading) setEditingPost(null);
        }}
      >
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Edit YouTube post</DialogTitle>
            <DialogDescription>Attach or replace the video and update what will be sent to YouTube.</DialogDescription>
          </DialogHeader>
          {editingPost && (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="edit-post-video">Video</Label>
                <Input
                  id="edit-post-video"
                  type="file"
                  accept="video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv"
                  aria-label="YouTube video file"
                  onChange={(e) =>
                    setEditingPost((current) => (current ? { ...current, videoFile: e.target.files?.[0] ?? null } : current))
                  }
                />
                {editingPost.videoFile ? (
                  <p className="text-xs text-muted-foreground">Selected: {editingPost.videoFile.name}</p>
                ) : editingPost.post.media_asset_id ? (
                  <video
                    className="max-h-40 w-full rounded-xl bg-black"
                    controls
                    preload="metadata"
                    src={repo.mediaUrl(editingPost.post.media_asset_id)}
                  />
                ) : (
                  <p className="text-xs text-destructive">No video attached yet. Choose a file before scheduling.</p>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-post-title">Title</Label>
                <Input
                  id="edit-post-title"
                  aria-label="Edit YouTube title"
                  value={editingPost.title}
                  maxLength={100}
                  onChange={(e) => setEditingPost((current) => (current ? { ...current, title: e.target.value } : current))}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-post-description">Description</Label>
                <Textarea
                  id="edit-post-description"
                  aria-label="Edit YouTube description"
                  rows={4}
                  maxLength={5000}
                  value={editingPost.description}
                  onChange={(e) =>
                    setEditingPost((current) => (current ? { ...current, description: e.target.value } : current))
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-post-tags">Tags</Label>
                <Input
                  id="edit-post-tags"
                  aria-label="Edit YouTube tags"
                  value={editingPost.tags}
                  placeholder="Tags, comma separated"
                  onChange={(e) => setEditingPost((current) => (current ? { ...current, tags: e.target.value } : current))}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="edit-post-scheduled">Scheduled date and time</Label>
                  <Input
                    id="edit-post-scheduled"
                    type="datetime-local"
                    aria-label="Edit scheduled date and time"
                    value={editingPost.scheduledAt}
                    onChange={(e) =>
                      setEditingPost((current) => (current ? { ...current, scheduledAt: e.target.value } : current))
                    }
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>Privacy</Label>
                  <Select
                    value={editingPost.privacy}
                    onValueChange={(value) =>
                      setEditingPost((current) => (current ? { ...current, privacy: value } : current))
                    }
                  >
                    <SelectTrigger aria-label="Edit privacy">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="private">Private</SelectItem>
                      <SelectItem value="unlisted">Unlisted</SelectItem>
                      <SelectItem value="public">Public</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              {editingPost.post.external_post_id && (
                <p className="text-xs text-muted-foreground">
                  This video is already on YouTube. Changes here update the app copy only.
                </p>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => setEditingPost(null)} disabled={editingUploading}>
                  Cancel
                </Button>
                <Button onClick={() => void saveEdit()} disabled={editingUploading}>
                  {editingUploading ? "Uploading…" : "Save changes"}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Send } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app-shell";
import { ProgressButton } from "@/components/action-buttons";
import { PostEditDialog, type PostEditMode } from "@/components/post-edit-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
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

type EditingPost = { post: repo.PostRow; mode: PostEditMode };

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
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [mediaRequired, setMediaRequired] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [editingPost, setEditingPost] = useState<EditingPost | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [publishProgress, setPublishProgress] = useState(0);
  const selectedClient = clients.find((c) => c.id === clientFilter) ?? null;
  const visiblePosts = selectedClient ? posts.filter((p) => p.client_id === selectedClient.id) : posts;
  const isYouTube = platform === "youtube";
  const refresh = () => qc.invalidateQueries({ queryKey: ["posts"] });
  const publishable = visiblePosts.filter((p) => p.status !== "published" && p.status !== "rejected");

  /** Publish every visible post to its platform. Only YouTube and WordPress really publish; others are reported as skipped. */
  const publishAll = async () => {
    if (!publishable.length) return void toast.error("No posts to publish in this view.");
    setPublishing(true);
    setPublishProgress(0.05);
    const timer = window.setInterval(() => setPublishProgress((p) => Math.min(0.9, p + 0.06)), 300);
    try {
      const { results } = await repo.publishAllPosts(publishable.map((p) => p.id));
      setPublishProgress(1);
      const done = results.filter((r) => r.status === "published" || r.status === "uploaded");
      const skipped = results.filter((r) => r.status === "skipped");
      const failed = results.filter((r) => r.status === "failed");
      if (done.length) {
        toast.success(`Published ${done.length} of ${results.length} post${results.length === 1 ? "" : "s"}`, {
          description: skipped[0]?.message,
        });
      }
      if (failed.length) {
        toast.error(`${failed.length} post${failed.length === 1 ? "" : "s"} failed to publish`, {
          description: failed[0]?.message,
        });
      }
      if (skipped.length && !done.length) {
        toast.info(`${skipped.length} post${skipped.length === 1 ? "" : "s"} skipped`, { description: skipped[0]?.message });
      }
      refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not publish the posts.");
    } finally {
      window.clearInterval(timer);
      setPublishing(false);
      setPublishProgress(0);
    }
  };

  const create = async (status: string) => {
    if (isYouTube) {
      if (!videoFile) return void toast.error("Choose a YouTube video file first.");
      if (!title.trim()) return void toast.error("Add a YouTube title first.");
    } else if (!body.trim()) {
      return void toast.error("Write the post first.");
    }
    if (status === "scheduled" && !isYouTube && mediaRequired && !mediaFile) {
      return void toast.error("Attach media or turn off Media is required.");
    }
    if (status === "scheduled" && !scheduledAt) return void toast.error("Choose the scheduled date and time.");
    if (!selectedClient && clients.length) {
      return void toast.error("Choose a client first so the post appears in the right client view.");
    }
    let mediaAssetId: string | null = null;
    const file = isYouTube ? videoFile : mediaFile;
    if (file) {
      setUploading(true);
      try {
        const asset = await repo.uploadMedia(file);
        mediaAssetId = asset.id;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : "Could not upload the media.");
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
      media_required: isYouTube || mediaRequired ? 1 : 0,
    });
    setBody("");
    setScheduledAt("");
    setTitle("");
    setDescription("");
    setTags("");
    setVideoFile(null);
    setMediaFile(null);
    setMediaRequired(false);
    toast.success(`Saved as ${status}${selectedClient ? ` for ${selectedClient.name}` : ""}`);
    refresh();
  };

  const setStatus = async (p: repo.PostRow, status: string) => {
    if (status === "scheduled") {
      const needsMedia = p.platform === "youtube" || p.media_required === 1;
      if (needsMedia && !p.media_asset_id) {
        return void toast.error(p.platform === "youtube" ? "Attach a YouTube video before scheduling this post." : "Attach media before scheduling this post.");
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
          <div className="flex flex-wrap items-center gap-2">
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
            <ProgressButton
              variant="highlight"
              onClick={() => void publishAll()}
              loading={publishing}
              progress={publishProgress}
              loadingLabel="Publishing…"
              disabled={publishable.length === 0}
            >
              <Send /> Publish content
            </ProgressButton>
          </div>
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
          <div className="space-y-3">
            <Textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} placeholder="Post body" />
            <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Checkbox checked={mediaRequired} onCheckedChange={(value) => setMediaRequired(value === true)} aria-label="Media is required" />
                Media is required
              </label>
              <div className="space-y-1.5">
                <Label htmlFor="post-media">Attach media</Label>
                <Input
                  id="post-media"
                  type="file"
                  accept="image/*,video/*"
                  aria-label="Post media"
                  onChange={(e) => setMediaFile(e.target.files?.[0] ?? null)}
                />
                {mediaFile && <p className="text-xs text-muted-foreground">Selected: {mediaFile.name}</p>}
              </div>
            </div>
          </div>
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
                {p.platform === "youtube" || p.media_required ? " · media required" : ""}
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
              {p.media_asset_id && (p.media_mime?.startsWith("image/") ? (
                <img className="mt-3 max-h-64 w-full rounded-xl object-contain" src={repo.mediaUrl(p.media_asset_id)} alt="Post media" />
              ) : (
                <video className="mt-3 max-h-64 w-full rounded-xl bg-black" controls preload="metadata" src={repo.mediaUrl(p.media_asset_id)} />
              ))}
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
                {p.status !== "published" && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setEditingPost({ post: p, mode: p.status === "failed" ? "reschedule" : "edit" })}
                  >
                    <Pencil /> {p.status === "failed" ? "Reschedule" : p.platform === "youtube" ? "Edit / attach video" : "Edit post"}
                  </Button>
                )}
                {p.status === "rejected" && <p className="text-xs text-muted-foreground">Rejected posts cannot be published automatically.</p>}
              </div>
            </li>
          );
        })}
      </ul>

      <PostEditDialog
        post={editingPost?.post ?? null}
        mode={editingPost?.mode ?? "edit"}
        open={!!editingPost}
        onOpenChange={(open) => !open && setEditingPost(null)}
        onSaved={refresh}
      />
    </div>
  );
}

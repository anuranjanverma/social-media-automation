import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { PLATFORM_LABEL, PLATFORMS } from "@/lib/platforms";
import * as repo from "@/lib/repo";

export type PostEditMode = "edit" | "reschedule";

function parseTags(raw: string): string[] {
  try {
    const value = JSON.parse(raw || "[]") as unknown;
    return Array.isArray(value) ? value.map(String) : [];
  } catch {
    return [];
  }
}

function MediaPreview({ post, file }: { post: repo.PostRow; file: File | null }) {
  if (file) return <p className="text-xs text-muted-foreground">Selected: {file.name}</p>;
  if (!post.media_asset_id) return null;
  if (post.media_mime?.startsWith("image/")) {
    return <img className="max-h-40 w-full rounded-xl object-contain" src={repo.mediaUrl(post.media_asset_id)} alt="Attached media" />;
  }
  return <video className="max-h-40 w-full rounded-xl bg-black" controls preload="metadata" src={repo.mediaUrl(post.media_asset_id)} />;
}

export function PostEditDialog({
  post,
  mode = "edit",
  open,
  onOpenChange,
  onSaved,
}: {
  post: repo.PostRow | null;
  mode?: PostEditMode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved?: () => void;
}) {
  const [platform, setPlatform] = useState("instagram");
  const [body, setBody] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [privacy, setPrivacy] = useState("private");
  const [scheduledAt, setScheduledAt] = useState("");
  const [mediaRequired, setMediaRequired] = useState(false);
  const [mediaFile, setMediaFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!post) return;
    const existingTags = parseTags(post.tags);
    const fallbackTags = parseTags(post.hashtags);
    setPlatform(post.platform || "instagram");
    setBody(post.body || "");
    setTitle(post.title || post.topic || "");
    setDescription(post.description || post.body || "");
    setTags((existingTags.length ? existingTags : fallbackTags).join(", "));
    setPrivacy(post.privacy || "private");
    setScheduledAt(post.scheduled_at ? post.scheduled_at.slice(0, 16) : "");
    setMediaRequired(post.platform === "youtube" || post.media_required === 1);
    setMediaFile(null);
    setSaving(false);
  }, [post]);

  const isYouTube = platform === "youtube";
  const requiresMedia = isYouTube || mediaRequired;
  const hasMedia = !!post?.media_asset_id || !!mediaFile;
  const scheduling = mode === "reschedule" || post?.status === "scheduled";

  const save = async () => {
    if (!post) return;
    if (mode === "reschedule" && !scheduledAt) {
      return void toast.error("Choose a new date and time.");
    }
    if (scheduling && requiresMedia && !hasMedia) {
      return void toast.error(isYouTube ? "Attach a YouTube video before scheduling this post." : "Attach media before scheduling this post.");
    }
    if (scheduling && isYouTube && !title.trim()) {
      return void toast.error("Add a YouTube title before scheduling this post.");
    }
    if (post.status === "scheduled" && !scheduledAt) {
      return void toast.error("Choose a scheduled date and time before scheduling.");
    }
    setSaving(true);
    try {
      let mediaAssetId = post.media_asset_id;
      if (mediaFile) {
        const asset = await repo.uploadMedia(mediaFile);
        mediaAssetId = asset.id;
      }
      const tagList = tags.split(",").map((t) => t.trim()).filter(Boolean);
      await repo.savePost({
        ...post,
        platform,
        body: isYouTube ? description : body,
        title: isYouTube ? title.trim() : post.title,
        description: isYouTube ? description : post.description,
        tags: JSON.stringify(tagList),
        privacy,
        scheduled_at: scheduledAt || null,
        media_asset_id: mediaAssetId,
        media_required: requiresMedia ? 1 : 0,
        ...(mode === "reschedule" ? { status: "scheduled", fail_reason: null, external_status: "" } : {}),
      });
      toast.success(mode === "reschedule" ? "Post rescheduled" : "Post updated");
      onOpenChange(false);
      onSaved?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update the post.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(value) => !saving && onOpenChange(value)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{mode === "reschedule" ? "Reschedule failed post" : isYouTube ? "Edit YouTube post" : "Edit post"}</DialogTitle>
          <DialogDescription>
            {mode === "reschedule"
              ? "Choose a new date and time, then send this failed post back to the scheduler."
              : isYouTube
                ? "Attach or replace the video and update what will be sent to YouTube."
                : "Update the caption, schedule, and media for this post."}
          </DialogDescription>
        </DialogHeader>
        {post && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label>Platform</Label>
              <Select
                value={platform}
                onValueChange={(value) => {
                  setPlatform(value);
                  if (value === "youtube") setMediaRequired(true);
                }}
              >
                <SelectTrigger aria-label="Edit platform"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PLATFORMS.map((p) => <SelectItem key={p} value={p}>{PLATFORM_LABEL[p] ?? p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>

            {isYouTube ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-post-media">Video</Label>
                  <Input
                    id="edit-post-media"
                    type="file"
                    accept="video/*,.mp4,.mov,.m4v,.webm,.avi,.mkv"
                    aria-label="YouTube video file"
                    onChange={(e) => setMediaFile(e.target.files?.[0] ?? null)}
                  />
                  <MediaPreview post={post} file={mediaFile} />
                  {!post.media_asset_id && !mediaFile && (
                    <p className="text-xs text-destructive">No video attached yet. Choose a file before scheduling.</p>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-post-title">Title</Label>
                  <Input
                    id="edit-post-title"
                    aria-label="Edit YouTube title"
                    value={title}
                    maxLength={100}
                    onChange={(e) => setTitle(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-post-description">Description</Label>
                  <Textarea
                    id="edit-post-description"
                    aria-label="Edit YouTube description"
                    rows={4}
                    maxLength={5000}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-post-tags">Tags</Label>
                  <Input
                    id="edit-post-tags"
                    aria-label="Edit YouTube tags"
                    value={tags}
                    placeholder="Tags, comma separated"
                    onChange={(e) => setTags(e.target.value)}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="edit-post-body">Caption</Label>
                  <Textarea
                    id="edit-post-body"
                    aria-label="Edit post body"
                    rows={4}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                  />
                </div>
                <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox
                      checked={mediaRequired}
                      onCheckedChange={(value) => setMediaRequired(value === true)}
                      aria-label="Media is required"
                    />
                    Media is required
                  </label>
                  <div className="space-y-1.5">
                    <Label htmlFor="edit-post-media">Media</Label>
                    <Input
                      id="edit-post-media"
                      type="file"
                      accept="image/*,video/*"
                      aria-label="Post media file"
                      onChange={(e) => setMediaFile(e.target.files?.[0] ?? null)}
                    />
                    <MediaPreview post={post} file={mediaFile} />
                  </div>
                </div>
              </>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="edit-post-scheduled">Scheduled date and time</Label>
                <Input
                  id="edit-post-scheduled"
                  type="datetime-local"
                  aria-label="Edit scheduled date and time"
                  value={scheduledAt}
                  onChange={(e) => setScheduledAt(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label>Privacy</Label>
                <Select value={privacy} onValueChange={setPrivacy}>
                  <SelectTrigger aria-label="Edit privacy"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="private">Private</SelectItem>
                    <SelectItem value="unlisted">Unlisted</SelectItem>
                    <SelectItem value="public">Public</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            {isYouTube && (
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <Checkbox checked disabled aria-label="Media is required" />
                YouTube posts always require a video.
              </label>
            )}
            {post.external_post_id && (
              <p className="text-xs text-muted-foreground">
                This video is already on YouTube. Changes here update the app copy only.
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
              <Button onClick={() => void save()} disabled={saving}>
                {saving ? "Saving…" : mode === "reschedule" ? "Reschedule post" : "Save changes"}
              </Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

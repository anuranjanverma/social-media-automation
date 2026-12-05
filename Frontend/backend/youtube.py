"""YouTube video publishing (upload + native schedule + status read-back).

Only the YouTube adapter is implemented. OAuth tokens come from
backend.oauth.valid_youtube_access and are never stored or logged here.
"""
from __future__ import annotations

import json
import mimetypes
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:  # Windows Python often needs the optional tzdata package for IANA names.
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
except ImportError:  # pragma: no cover - Python 3.9 fallback
    ZoneInfo = None  # type: ignore[assignment]
    ZoneInfoNotFoundError = Exception  # type: ignore[assignment,misc]

from . import config

API_BASE = "https://www.googleapis.com/youtube/v3"
UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos"
HTTP_TIMEOUT = 60
UPLOAD_TIMEOUT = 600
MIN_NATIVE_SCHEDULE_LEAD = timedelta(minutes=10)
MAX_TITLE = 100
MAX_DESCRIPTION = 5000
MAX_TAGS_CHARS = 500
PRIVACY_VALUES = {"public", "unlisted", "private"}

QUOTA_REASONS = {
    "quotaExceeded",
    "dailyLimitExceeded",
    "uploadLimitExceeded",
    "rateLimitExceeded",
    "userRateLimitExceeded",
}
AUTH_REASONS = {"authError", "unauthorized", "forbidden", "insufficientPermissions"}

# Fixed-offset zones used when Python has no IANA tz database (common on Windows).
_FIXED_OFFSETS_MINUTES = {
    "UTC": 0,
    "Etc/UTC": 0,
    "GMT": 0,
    "Asia/Kolkata": 330,
    "Asia/Calcutta": 330,
    "Asia/Dubai": 240,
    "Asia/Karachi": 300,
    "Asia/Dhaka": 360,
    "Asia/Kathmandu": 345,
    "Asia/Colombo": 330,
    "Asia/Singapore": 480,
    "Asia/Hong_Kong": 480,
    "Asia/Tokyo": 540,
    "Asia/Seoul": 540,
    "Australia/Perth": 480,
}


class PublishError(Exception):
    """A safe, user-facing publishing failure. Never contains tokens."""

    def __init__(self, kind: str, message: str, http_status: int | None = None):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.http_status = http_status


def _local_timezone(name: str | None):
    if name and ZoneInfo is not None:
        try:
            return ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError, OSError):
            pass
    if name in _FIXED_OFFSETS_MINUTES:
        return timezone(timedelta(minutes=_FIXED_OFFSETS_MINUTES[name]))
    return datetime.now().astimezone().tzinfo or timezone.utc


def scheduled_utc(scheduled_at: str | None, timezone_name: str | None) -> datetime:
    """Convert the post's local wall-clock value to an aware UTC datetime."""
    raw = (scheduled_at or "").strip()
    if not raw:
        raise PublishError("permanent", "Set a scheduled date and time before publishing.")
    try:
        naive = datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise PublishError("permanent", "The scheduled date and time is not valid.") from None
    if naive.tzinfo is None:
        naive = naive.replace(tzinfo=_local_timezone(timezone_name))
    return naive.astimezone(timezone.utc)


def native_schedule_time(scheduled: datetime, now: datetime | None = None) -> datetime | None:
    """Return publishAt when the time is far enough ahead; otherwise upload now."""
    current = now or datetime.now(timezone.utc)
    return scheduled if scheduled >= current + MIN_NATIVE_SCHEDULE_LEAD else None


def _safe_filename(name: str) -> str:
    name = (name or "").strip()
    if not name or "\x00" in name:
        raise PublishError("permanent", "Choose a video file to upload.")
    if Path(name).name != name or "/" in name or "\\" in name or ".." in name:
        raise PublishError("permanent", "The video filename is not safe.")
    return name


def store_media(filename: str, mime: str, data: bytes) -> tuple[str, str]:
    """Write an uploaded image or video under MEDIA_DIR and return (id, relative path)."""
    safe = _safe_filename(filename)
    suffix = Path(safe).suffix.lower()
    video_suffixes = {".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"}
    image_suffixes = {".png", ".jpg", ".jpeg", ".gif", ".webp"}
    mime = mime.lower()
    if mime.startswith("video/") and suffix in video_suffixes:
        folder = "videos"
    elif mime.startswith("image/") and suffix in image_suffixes:
        folder = "images"
    else:
        raise PublishError("permanent", "Upload a supported image (PNG, JPG, GIF, WebP) or video (MP4, MOV, M4V, WebM, AVI, MKV) file.")
    if not data:
        raise PublishError("permanent", "The uploaded media file is empty.")
    config.ensure_dirs()
    media_id = uuid.uuid4().hex
    rel = Path(folder) / f"{media_id}{suffix}"
    full = (config.MEDIA_DIR / rel).resolve()
    root = config.MEDIA_DIR.resolve()
    if not full.is_relative_to(root):
        raise PublishError("permanent", "The media path is not allowed.")
    full.parent.mkdir(parents=True, exist_ok=True)
    full.write_bytes(data)
    return media_id, rel.as_posix()


def store_video(filename: str, mime: str, data: bytes) -> tuple[str, str]:
    """Write an uploaded video under the app data directory and return (id, relative path)."""
    if not mime.lower().startswith("video/"):
        raise PublishError("permanent", "The uploaded file must be a video.")
    return store_media(filename, mime, data)


def media_path(relative: str | None) -> Path:
    """Resolve a stored relative media path, refusing anything outside MEDIA_DIR."""
    raw = (relative or "").strip()
    if not raw:
        raise PublishError("permanent", "This post has no video file. Add one before scheduling.")
    root = config.MEDIA_DIR.resolve()
    path = (config.MEDIA_DIR / raw).resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise PublishError("permanent", "The stored video file is missing or outside the media folder.")
    return path


def validate_metadata(title: str, description: str, tags: list[str], privacy: str) -> dict:
    clean_title = (title or "").strip()
    clean_description = (description or "").strip()
    clean_tags = [str(t).strip() for t in tags if str(t).strip()]
    if not clean_title:
        raise PublishError("permanent", "Add a YouTube title before scheduling.")
    if len(clean_title) > MAX_TITLE:
        raise PublishError("permanent", f"The YouTube title is limited to {MAX_TITLE} characters.")
    if len(clean_description) > MAX_DESCRIPTION:
        raise PublishError("permanent", f"The YouTube description is limited to {MAX_DESCRIPTION} characters.")
    if sum(len(t) + 1 for t in clean_tags) > MAX_TAGS_CHARS:
        raise PublishError("permanent", f"Keep YouTube tags under {MAX_TAGS_CHARS} characters in total.")
    if privacy not in PRIVACY_VALUES:
        raise PublishError("permanent", "Choose public, unlisted, or private privacy.")
    return {"title": clean_title, "description": clean_description, "tags": clean_tags, "privacy": privacy}


def build_metadata(
    channel_id: str,
    title: str,
    description: str,
    tags: list[str],
    privacy: str,
    publish_at: datetime | None,
) -> dict:
    if not str(channel_id or "").strip():
        raise PublishError("auth", "This YouTube connection has no channel. Reconnect the account and choose a channel.")
    meta = validate_metadata(title, description, tags, privacy)
    status: dict = {"privacyStatus": "private" if publish_at else meta["privacy"]}
    if publish_at is not None:
        status["publishAt"] = publish_at.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    snippet: dict = {
        "title": meta["title"],
        "description": meta["description"],
    }
    if meta["tags"]:
        snippet["tags"] = meta["tags"]
    return {"snippet": snippet, "status": status}


def _error_payload(raw: bytes) -> dict:
    try:
        value = json.loads(raw.decode("utf-8", errors="replace") or "{}")
        return value if isinstance(value, dict) else {}
    except ValueError:
        return {}


def _classify_http(status: int, raw: bytes) -> PublishError:
    payload = _error_payload(raw)
    error = payload.get("error") if isinstance(payload.get("error"), dict) else {}
    reasons = {
        str(item.get("reason"))
        for item in (error.get("errors") or [])
        if isinstance(item, dict) and item.get("reason")
    }
    detail = str(error.get("message") or "").strip()
    if status == 401 or (status == 403 and reasons & AUTH_REASONS):
        return PublishError("auth", "YouTube authorization failed. Reconnect the account.", status)
    if status in (429,) or (status == 403 and reasons & QUOTA_REASONS):
        return PublishError("quota", "YouTube upload quota is exhausted. Try again after the quota resets.", status)
    if status == 403:
        return PublishError("auth", "YouTube refused this upload. Reconnect the account or check channel permissions.", status)
    if status == 400:
        return PublishError("permanent", detail or "YouTube rejected the video metadata.", status)
    if status == 404:
        return PublishError("permanent", "YouTube no longer has this video.", status)
    if status >= 500 or status == 409:
        return PublishError("transient", "YouTube is temporarily unavailable. This will be retried.", status)
    return PublishError("permanent", detail or f"YouTube rejected the request (HTTP {status}).", status)


def _request(
    url: str,
    *,
    access_token: str,
    data: bytes | None = None,
    headers: dict | None = None,
    method: str = "GET",
    timeout: int = HTTP_TIMEOUT,
) -> dict:
    request_headers = {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/json",
        "User-Agent": "SocialAI-Studio/1.0",
    }
    request_headers.update(headers or {})
    req = urllib.request.Request(url, data=data, method=method, headers=request_headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            raw = response.read()
    except urllib.error.HTTPError as e:
        raise _classify_http(e.code, e.read()[:20000]) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise PublishError("transient", "Could not reach YouTube. This will be retried.") from None
    try:
        value = json.loads(raw.decode("utf-8"))
    except ValueError:
        raise PublishError("transient", "YouTube returned an unreadable response. This will be retried.") from None
    if not isinstance(value, dict):
        raise PublishError("transient", "YouTube returned an unexpected response. This will be retried.")
    return value


def upload_video(
    access_token: str,
    video_path: Path,
    channel_id: str,
    title: str,
    description: str,
    tags: list[str],
    privacy: str,
    publish_at: datetime | None,
) -> dict:
    """Upload once. Returns {video_id, publish_at, native_scheduled}."""
    metadata = build_metadata(channel_id, title, description, tags, privacy, publish_at)
    mime = mimetypes.guess_type(video_path.name)[0] or "application/octet-stream"
    boundary = f"socialai-{uuid.uuid4().hex}"
    body = bytearray()
    body.extend(f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".encode())
    body.extend(json.dumps(metadata).encode())
    body.extend(f"\r\n--{boundary}\r\nContent-Type: {mime}\r\n\r\n".encode())
    body.extend(video_path.read_bytes())
    body.extend(f"\r\n--{boundary}--\r\n".encode())
    url = f"{UPLOAD_URL}?uploadType=multipart&part=snippet,status"
    result = _request(
        url,
        access_token=access_token,
        data=bytes(body),
        method="POST",
        headers={"Content-Type": f"multipart/related; boundary={boundary}"},
        timeout=UPLOAD_TIMEOUT,
    )
    video_id = str(result.get("id") or "").strip()
    if not video_id:
        raise PublishError("permanent", "YouTube did not return a video id.")
    return {"video_id": video_id, "native_scheduled": publish_at is not None, "publish_at": publish_at}


def fetch_video_status(access_token: str, video_id: str) -> dict:
    query = urllib.parse.urlencode({"part": "status,processingDetails", "id": video_id})
    result = _request(f"{API_BASE}/videos?{query}", access_token=access_token)
    items = result.get("items") if isinstance(result.get("items"), list) else []
    if not items:
        raise PublishError("permanent", "YouTube no longer has this video.")
    first = items[0] if isinstance(items[0], dict) else {}
    status = first.get("status") if isinstance(first.get("status"), dict) else {}
    processing = first.get("processingDetails") if isinstance(first.get("processingDetails"), dict) else {}
    return {
        "upload_status": str(status.get("uploadStatus") or ""),
        "privacy_status": str(status.get("privacyStatus") or ""),
        "publish_at": str(status.get("publishAt") or ""),
        "failure_reason": str(status.get("failureReason") or ""),
        "rejection_reason": str(status.get("rejectionReason") or ""),
        "processing_status": str(processing.get("processingStatus") or ""),
    }

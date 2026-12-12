"""WordPress.com REST API adapter.

Everything here talks only to https://public-api.wordpress.com. Tokens are
received from backend.oauth (encrypted store) and are never logged or stored in
SQLite. Publishing is deliberately conservative: a post is created once and its
external id is persisted so a restart cannot create a duplicate.
"""

from __future__ import annotations

import json
import mimetypes
import re
import uuid
import urllib.error
import urllib.parse
import urllib.request
from datetime import timezone
from pathlib import Path

from . import config

API_BASE = "https://public-api.wordpress.com/rest/v1.1"
USER_AGENT = "SocialAI-Studio/1.0"
HTTP_TIMEOUT_SECONDS = 30
MAX_TAGS = 10
MAX_CATEGORIES = 5
IMAGE_MIMES = {"image/jpeg", "image/png", "image/gif", "image/webp"}


class PublishError(Exception):
    """A safe, user-facing WordPress failure.

    kind is one of: auth, permission, permanent, transient.
    """

    def __init__(self, kind: str, message: str, http_status: int | None = None):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.http_status = http_status


def _short(raw: bytes) -> str:
    text = raw.decode("utf-8", "replace").strip().replace("\n", " ")
    return text[:300] + ("…" if len(text) > 300 else "")


def _classify_http(status: int, raw: bytes = b"") -> PublishError:
    detail = _short(raw)
    suffix = f" {detail}" if detail and detail not in {"{}", "[]"} else ""
    if status == 401:
        return PublishError(
            "auth",
            "WordPress.com rejected the access token. Reconnect the WordPress.com account." + suffix,
            status,
        )
    if status == 403:
        return PublishError(
            "permission",
            "WordPress.com refused permission. The connected account needs permission to publish posts and media on this site."
            + suffix,
            status,
        )
    if status == 404:
        return PublishError(
            "permanent",
            "WordPress.com could not find that site or post. Choose the site again in the connection settings."
            + suffix,
            status,
        )
    if status == 429 or status >= 500 or status in {408, 425}:
        return PublishError(
            "transient",
            "WordPress.com is temporarily unavailable or rate-limited. This will be retried." + suffix,
            status,
        )
    return PublishError("permanent", f"WordPress.com rejected the request (HTTP {status})." + suffix, status)


def _api_error(payload: dict, status: int) -> PublishError | None:
    if not payload.get("error"):
        return None
    code = str(payload.get("error") or "").lower()
    message = str(payload.get("message") or payload.get("error_description") or code or "Unknown error")
    if code in {"unauthorized", "authorization_required", "invalid_token"}:
        return PublishError("auth", f"WordPress.com authorization failed: {message}", status)
    if code in {"forbidden", "insufficient_scope", "unauthorized_access"}:
        return PublishError("permission", f"WordPress.com permission was denied: {message}", status)
    if status == 429 or status >= 500:
        return PublishError("transient", f"WordPress.com is temporarily unavailable: {message}", status)
    return PublishError("permanent", f"WordPress.com rejected the request: {message}", status)


def _request(
    url: str,
    access_token: str,
    *,
    data: bytes | None = None,
    content_type: str | None = None,
    method: str = "GET",
) -> dict:
    headers = {
        "Authorization": f"Bearer {access_token}",
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }
    if content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SECONDS) as response:
            raw = response.read(4_000_000)
    except urllib.error.HTTPError as e:
        raise _classify_http(e.code, e.read(4000)) from None
    except urllib.error.URLError as e:
        raise PublishError("transient", f"Could not reach WordPress.com: {e.reason}. This will be retried.") from None
    except TimeoutError:
        raise PublishError("transient", "WordPress.com did not answer in time. This will be retried.") from None
    text = raw.decode("utf-8", "replace")
    try:
        payload = json.loads(text)
    except ValueError:
        raise PublishError("permanent", "WordPress.com returned a response that was not JSON.") from None
    if not isinstance(payload, dict):
        raise PublishError("permanent", "WordPress.com returned an unexpected response.")
    api_error = _api_error(payload, 200)
    if api_error:
        raise api_error
    return payload


def _request_form(url: str, access_token: str, form: dict[str, str], method: str = "POST") -> dict:
    return _request(
        url,
        access_token,
        data=urllib.parse.urlencode(form).encode("utf-8"),
        content_type="application/x-www-form-urlencoded; charset=utf-8",
        method=method,
    )


def _site_url(site: str, suffix: str) -> str:
    return f"{API_BASE}/sites/{urllib.parse.quote(str(site), safe='')}/{suffix}"


def domain_of(url: str) -> str:
    try:
        return (urllib.parse.urlsplit(url).hostname or url).lower()
    except ValueError:
        return url


def normalize_sites(payload: dict) -> list[dict]:
    """Return a stable, deduplicated [{site_id, url, name}] list."""
    raw = payload.get("sites") if isinstance(payload.get("sites"), list) else []
    seen: set[str] = set()
    sites: list[dict] = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        site_id = str(item.get("ID") or item.get("id") or "").strip()
        url = str(item.get("URL") or item.get("url") or "").strip()
        name = str(item.get("name") or "").strip()
        if not site_id or not url or site_id in seen:
            continue
        seen.add(site_id)
        sites.append({"site_id": site_id, "url": url, "name": name or domain_of(url), "domain": domain_of(url)})
    sites.sort(key=lambda s: s["name"].lower())
    return sites


def list_sites(access_token: str) -> list[dict]:
    data = _request(f"{API_BASE}/me/sites?fields=ID,URL,name", access_token)
    return normalize_sites(data)


def _clean_names(values) -> list[str]:
    if isinstance(values, str):
        raw = re.split(r"[,;]", values)
    elif isinstance(values, (list, tuple)):
        raw = [str(v) for v in values]
    else:
        raw = []
    names: list[str] = []
    seen: set[str] = set()
    for value in raw:
        name = re.sub(r"\s+", " ", str(value)).strip().lstrip("#").strip()
        key = name.casefold()
        if not name or key in seen:
            continue
        seen.add(key)
        names.append(name)
    return names


def term_names(values, limit: int) -> list[str]:
    return _clean_names(values)[:limit]


def _resolve_kind(access_token: str, site: str, kind: str, names: list[str]) -> list[str]:
    """Resolve term names to ids, creating missing terms on the site.

    WordPress.com stores tags and categories by id, so a publish needs this
    lookup. Limits are enforced by the caller (10 tags, 5 categories).
    """
    if not names:
        return []
    data = _request(_site_url(site, f"{kind}?number=100"), access_token)
    rows = data.get(kind) if isinstance(data.get(kind), list) else []
    by_name: dict[str, str] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or "").strip()
        term_id = row.get("ID") or row.get("id")
        if name and term_id not in (None, ""):
            by_name[name.casefold()] = str(term_id)

    ids: list[str] = []
    singular = "tag" if kind == "tags" else "category"
    for name in names:
        term_id = by_name.get(name.casefold())
        if not term_id:
            created = _request_form(_site_url(site, f"{kind}/new"), access_token, {"name": name})
            term = created.get(singular) if isinstance(created.get(singular), dict) else created
            term_id = str((term or {}).get("ID") or (term or {}).get("id") or "").strip()
            if not term_id:
                raise PublishError("permanent", f"WordPress.com did not return an id for the {singular} “{name}”.")
            by_name[name.casefold()] = term_id
        ids.append(term_id)
    return ids


def create_post(
    access_token: str,
    site: str,
    *,
    title: str,
    content: str,
    excerpt: str = "",
    slug: str = "",
    tags=None,
    categories=None,
    status: str = "publish",
    date_gmt: str | None = None,
    featured_media: str | None = None,
) -> dict:
    """Create one WordPress.com post and return {post_id, status, url}."""
    title = (title or "").strip()
    content = (content or "").strip()
    if not title:
        raise PublishError("permanent", "Add an article title before publishing.")
    if not content:
        raise PublishError("permanent", "Add article content before publishing.")
    if status not in {"publish", "future", "draft"}:
        raise PublishError("permanent", "Unsupported WordPress post status.")
    if status == "future" and not date_gmt:
        raise PublishError("permanent", "A future WordPress post needs a scheduled time.")

    tag_ids = _resolve_kind(access_token, site, "tags", term_names(tags, MAX_TAGS))
    category_ids = _resolve_kind(access_token, site, "categories", term_names(categories, MAX_CATEGORIES))
    form: dict[str, str] = {
        "title": title,
        "content": content,
        "excerpt": (excerpt or "").strip(),
        "status": status,
    }
    if slug:
        form["slug"] = slug
    if tag_ids:
        form["tags"] = ",".join(tag_ids)
    if category_ids:
        form["categories"] = ",".join(category_ids)
    if status == "future" and date_gmt:
        form["date_gmt"] = date_gmt
    if featured_media:
        form["featured_media"] = str(featured_media)

    data = _request_form(_site_url(site, "posts/new"), access_token, form)
    post = data.get("post") if isinstance(data.get("post"), dict) else data
    post_id = str((post or {}).get("ID") or (post or {}).get("id") or "").strip()
    if not post_id:
        raise PublishError("permanent", "WordPress.com created a post but did not return its id.")
    return {
        "post_id": post_id,
        "status": str((post or {}).get("status") or status),
        "url": str((post or {}).get("URL") or (post or {}).get("url") or ""),
    }


def update_post(
    access_token: str,
    site: str,
    post_id: str,
    *,
    status: str,
    title: str | None = None,
    content: str | None = None,
    excerpt: str | None = None,
    slug: str | None = None,
    tags=None,
    categories=None,
    date_gmt: str | None = None,
    featured_media: str | None = None,
) -> dict:
    """Update an existing WordPress.com post without creating a second one."""
    form: dict[str, str] = {"status": status}
    if title is not None:
        form["title"] = title
    if content is not None:
        form["content"] = content
    if excerpt is not None:
        form["excerpt"] = excerpt
    if slug is not None:
        form["slug"] = slug
    if date_gmt:
        form["date_gmt"] = date_gmt
    if featured_media:
        form["featured_media"] = str(featured_media)
    if tags is not None:
        ids = _resolve_kind(access_token, site, "tags", term_names(tags, MAX_TAGS))
        if ids:
            form["tags"] = ",".join(ids)
    if categories is not None:
        ids = _resolve_kind(access_token, site, "categories", term_names(categories, MAX_CATEGORIES))
        if ids:
            form["categories"] = ",".join(ids)
    data = _request_form(_site_url(site, f"posts/{urllib.parse.quote(str(post_id), safe='')}"), access_token, form)
    post = data.get("post") if isinstance(data.get("post"), dict) else data
    return {
        "post_id": str((post or {}).get("ID") or (post or {}).get("id") or post_id),
        "status": str((post or {}).get("status") or status),
        "url": str((post or {}).get("URL") or (post or {}).get("url") or ""),
    }


def fetch_post_status(access_token: str, site: str, post_id: str) -> dict:
    data = _request(_site_url(site, f"posts/{urllib.parse.quote(str(post_id), safe='')}?fields=ID,status,URL"), access_token)
    raw = str(data.get("status") or "").strip().lower()
    mapped = {
        "publish": "published",
        "future": "future",
        "draft": "draft",
        "pending": "pending",
        "private": "published",
        "trash": "deleted",
        "deleted": "deleted",
    }.get(raw, raw or "unknown")
    return {
        "status": mapped,
        "raw_status": raw,
        "url": str(data.get("URL") or data.get("url") or ""),
    }


def upload_media(access_token: str, site: str, path: Path, mime: str = "") -> dict:
    """Upload one image and return {media_id, url}."""
    file_path = Path(path)
    if not file_path.is_file():
        raise PublishError("permanent", "The featured image file is missing from local storage.")
    mime = (mime or mimetypes.guess_type(file_path.name)[0] or "").lower()
    if mime not in IMAGE_MIMES:
        raise PublishError("permanent", "WordPress featured media must be a JPEG, PNG, GIF or WebP image.")
    data = file_path.read_bytes()
    if not data:
        raise PublishError("permanent", "The featured image file is empty.")
    boundary = f"----SocialAI{uuid.uuid4().hex}"
    safe_name = re.sub(r'[^A-Za-z0-9._-]+', "_", file_path.name) or "image"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="media[]"; filename="{safe_name}"\r\n'
        f"Content-Type: {mime}\r\n\r\n"
    ).encode("utf-8") + data + f"\r\n--{boundary}--\r\n".encode("utf-8")
    payload = _request(
        _site_url(site, "media/new"),
        access_token,
        data=body,
        content_type=f"multipart/form-data; boundary={boundary}",
        method="POST",
    )
    media = payload.get("media")
    item = media[0] if isinstance(media, list) and media else media if isinstance(media, dict) else payload
    media_id = str((item or {}).get("ID") or (item or {}).get("id") or "").strip()
    if not media_id:
        raise PublishError("permission", "WordPress.com did not accept the featured image. Check media upload permission for this site.")
    return {
        "media_id": media_id,
        "url": str((item or {}).get("URL") or (item or {}).get("url") or ""),
    }


def media_path(relative: str | None) -> Path:
    """Confine a stored media path to the app's media directory."""
    if not relative:
        raise PublishError("permanent", "This post has no media file.")
    root = config.MEDIA_DIR.resolve()
    candidate = (root / relative.replace("\\", "/")).resolve()
    try:
        candidate.relative_to(root)
    except ValueError:
        raise PublishError("permanent", "The media path is invalid.") from None
    if not candidate.is_file():
        raise PublishError("permanent", "The featured image file is missing from local storage.")
    return candidate


def date_gmt_for(scheduled) -> str:
    """WordPress accepts a UTC timestamp without a timezone suffix."""
    return scheduled.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

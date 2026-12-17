"""WordPress REST API adapter for WordPress.com and self-hosted sites.

Two auth kinds share one publisher:

* ``oauth`` - WordPress.com Bearer token, base
  ``https://public-api.wordpress.com/wp/v2/sites/{site_id}``
* ``basic`` - self-hosted Application Password, base discovered from
  ``/wp-json/wp/v2`` or ``/?rest_route=/wp/v2``.

Credentials are supplied by backend.oauth from secrets_store. They are never
logged or written to SQLite. A created post id is persisted by the caller so a
restart cannot create a duplicate.
"""

from __future__ import annotations

import base64
import html
import ipaddress
import json
import mimetypes
import re
import socket
import urllib.error
import urllib.parse
import urllib.request
from datetime import timezone
from pathlib import Path

from . import config, secrets_store

WPCOM_API = "https://public-api.wordpress.com"
WPCOM_V11 = f"{WPCOM_API}/rest/v1.1"
WPCOM_V2 = f"{WPCOM_API}/wp/v2"
USER_AGENT = "SocialAI-Studio/1.0"
HTTP_TIMEOUT_SECONDS = 30
MAX_TAGS = 10
MAX_CATEGORIES = 5
IMAGE_MIMES = {"image/jpeg", "image/png", "image/gif", "image/webp"}
LOCAL_HOSTS = {"localhost", "127.0.0.1", "::1"}


class PublishError(Exception):
    """A safe, user-facing WordPress failure.

    kind is one of: auth, permission, permanent, transient.
    """

    def __init__(self, kind: str, message: str, http_status: int | None = None):
        super().__init__(message)
        self.kind = kind
        self.message = message
        self.http_status = http_status


# ---------- connection secrets / auth ----------

def basic_secret_key(connection_id: str) -> str:
    return f"wp-basic:{connection_id}"


def save_basic_credentials(connection_id: str, username: str, app_password: str) -> None:
    secrets_store.set_key(
        basic_secret_key(connection_id),
        json.dumps({"username": username, "app_password": app_password}),
    )


def load_basic_credentials(connection_id: str) -> dict:
    raw = secrets_store.get_key(basic_secret_key(connection_id))
    if not raw:
        raise PublishError("auth", "The WordPress Application Password is missing on this PC. Connect the site again.")
    try:
        data = json.loads(raw)
    except ValueError:
        raise PublishError("auth", "The stored WordPress credentials are unreadable. Connect the site again.") from None
    username = str(data.get("username") or "").strip()
    password = str(data.get("app_password") or "").strip()
    if not username or not password:
        raise PublishError("auth", "The stored WordPress credentials are incomplete. Connect the site again.")
    return {"username": username, "app_password": password}


def clear_basic_credentials(connection_id: str) -> None:
    secrets_store.set_key(basic_secret_key(connection_id), "")


def _basic_header(username: str, app_password: str) -> str:
    token = base64.b64encode(f"{username}:{app_password}".encode("utf-8")).decode("ascii")
    return f"Basic {token}"


def _headers(auth: dict) -> dict:
    kind = str(auth.get("kind") or "oauth")
    if kind == "basic":
        username = str(auth.get("username") or "")
        password = str(auth.get("app_password") or "")
        if not username or not password:
            raise PublishError("auth", "The WordPress Application Password is missing. Connect the site again.")
        authorization = _basic_header(username, password)
    else:
        token = str(auth.get("access_token") or "")
        if not token:
            raise PublishError("auth", "The WordPress.com token is missing. Reconnect the account.")
        authorization = f"Bearer {token}"
    return {
        "Authorization": authorization,
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }


def _short(raw: bytes) -> str:
    text = raw.decode("utf-8", "replace").strip().replace("\n", " ")
    return text[:300] + ("…" if len(text) > 300 else "")


def _classify_http(status: int, raw: bytes = b"", context: str = "request") -> PublishError:
    detail = _short(raw)
    suffix = f" {detail}" if detail and detail not in {"{}", "[]"} else ""
    if status == 401:
        return PublishError(
            "auth",
            "WordPress rejected the credentials. Reconnect WordPress.com or re-enter the Application Password."
            + suffix,
            status,
        )
    if status == 403:
        return PublishError(
            "permission",
            "WordPress refused permission. Use an Editor/Author account that can publish posts and upload media."
            + suffix,
            status,
        )
    if status == 404:
        if context == "base":
            message = "WordPress REST API is disabled or blocked."
        elif context == "post":
            message = "That post no longer exists on WordPress."
        else:
            message = "WordPress could not find that site or resource."
        return PublishError("permanent", message + suffix, status)
    if status == 413:
        return PublishError(
            "permanent",
            "WordPress rejected the image because it is too large for this site or its hosting plan." + suffix,
            status,
        )
    if status == 429 or status >= 500 or status in {408, 425}:
        return PublishError(
            "transient",
            "WordPress is temporarily unavailable or rate-limited. This will be retried." + suffix,
            status,
        )
    return PublishError("permanent", f"WordPress rejected the request (HTTP {status})." + suffix, status)


def _api_error(payload: dict, status: int) -> PublishError | None:
    code = str(payload.get("code") or payload.get("error") or "").strip().lower()
    if not code:
        return None
    message = str(payload.get("message") or payload.get("error_description") or code or "Unknown error")
    if code in {"rest_forbidden", "forbidden", "insufficient_scope", "unauthorized_access"}:
        return PublishError("permission", f"WordPress permission was denied: {message}", status)
    if code in {"rest_cannot_create", "rest_cannot_edit", "rest_cannot_publish"}:
        return PublishError("permission", f"WordPress permission was denied: {message}", status)
    if code in {"unauthorized", "authorization_required", "invalid_token", "rest_not_logged_in"}:
        return PublishError("auth", f"WordPress authorization failed: {message}", status)
    if code in {"rest_no_route", "rest_invalid_handler"}:
        return PublishError("permanent", f"WordPress REST API is disabled or blocked: {message}", status)
    if code in {"rest_post_invalid_id"}:
        return PublishError("permanent", f"That post no longer exists on WordPress: {message}", status)
    if status == 429 or status >= 500:
        return PublishError("transient", f"WordPress is temporarily unavailable: {message}", status)
    return PublishError("permanent", f"WordPress rejected the request: {message}", status)


def _request_json(
    url: str,
    auth: dict,
    *,
    data: bytes | None = None,
    content_type: str | None = None,
    method: str = "GET",
    context: str = "request",
    extra_headers: dict | None = None,
) -> dict | list:
    headers = _headers(auth)
    if content_type:
        headers["Content-Type"] = content_type
    if extra_headers:
        headers.update(extra_headers)
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT_SECONDS) as response:
            raw = response.read(4_000_000)
    except urllib.error.HTTPError as e:
        raw = e.read(4000)
        api_error = _api_error_from_raw(raw, e.code)
        if api_error:
            raise api_error from None
        raise _classify_http(e.code, raw, context) from None
    except urllib.error.URLError as e:
        raise PublishError("transient", f"Could not reach WordPress: {e.reason}. This will be retried.") from None
    except TimeoutError:
        raise PublishError("transient", "WordPress did not answer in time. This will be retried.") from None
    text = raw.decode("utf-8", "replace")
    if not text.strip():
        return {}
    try:
        payload = json.loads(text)
    except ValueError:
        raise PublishError("permanent", "WordPress returned a response that was not JSON.") from None
    if not isinstance(payload, dict):
        if isinstance(payload, list):
            return payload
        raise PublishError("permanent", "WordPress returned an unexpected response.")
    api_error = _api_error(payload, 200)
    if api_error:
        raise api_error
    return payload


def _api_error_from_raw(raw: bytes, status: int) -> PublishError | None:
    try:
        payload = json.loads(raw.decode("utf-8", "replace"))
    except ValueError:
        return None
    return _api_error(payload, status) if isinstance(payload, dict) else None


def _json_request(url: str, auth: dict, payload: dict, method: str = "POST", context: str = "request") -> dict:
    return _request_json(
        url,
        auth,
        data=json.dumps(payload).encode("utf-8"),
        content_type="application/json; charset=utf-8",
        method=method,
        context=context,
    )


def auth_base(auth: dict) -> str:
    base = str(auth.get("base") or auth.get("rest_base") or "").rstrip("/")
    if base:
        return base
    if str(auth.get("kind") or "oauth") == "oauth":
        site_id = str(auth.get("site_id") or "").strip()
        if not site_id:
            raise PublishError("permanent", "Choose a WordPress.com site before publishing.")
        return f"{WPCOM_V2}/sites/{urllib.parse.quote(site_id, safe='')}"
    site_url = normalize_site_url(str(auth.get("site_url") or ""))
    return site_url + "/wp-json/wp/v2"


def domain_of(url: str) -> str:
    try:
        return (urllib.parse.urlsplit(url).hostname or url).lower()
    except ValueError:
        return url


# ---------- self-hosted discovery ----------

def normalize_site_url(raw: str) -> str:
    value = (raw or "").strip()
    if not value:
        raise PublishError("permanent", "Enter the site URL.")
    if "://" not in value:
        value = "https://" + value
    try:
        parts = urllib.parse.urlsplit(value)
    except ValueError:
        raise PublishError("permanent", "Enter a valid site URL.") from None
    if parts.scheme not in {"http", "https"} or not parts.netloc:
        raise PublishError("permanent", "Enter a valid http(s) site URL.")
    if parts.username or parts.password:
        raise PublishError("permanent", "Do not put credentials in the site URL.")
    host = (parts.hostname or "").lower()
    if not host:
        raise PublishError("permanent", "Enter a valid site URL.")
    if parts.scheme == "http" and host not in LOCAL_HOSTS:
        raise PublishError("permanent", "Self-hosted WordPress needs HTTPS. HTTP is allowed only for localhost development.")
    if host not in LOCAL_HOSTS:
        try:
            infos = socket.getaddrinfo(host, None)
        except OSError:
            infos = []
        for info in infos:
            address = info[4][0]
            try:
                ip = ipaddress.ip_address(address)
            except ValueError:
                continue
            if ip.is_link_local or str(ip) == "169.254.169.254":
                raise PublishError("permanent", "That host is not allowed. Use the site's public hostname.")
    path = parts.path.rstrip("/")
    lowered = path.lower()
    for suffix in ("/wp-json/wp/v2", "/wp-json", "/wp/v2"):
        if lowered.endswith(suffix):
            path = path[: -len(suffix)].rstrip("/")
            break
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc.lower(), path, "", ""))


def rest_base_candidates(site_url: str) -> list[str]:
    return [f"{site_url}/wp-json/wp/v2", f"{site_url}/?rest_route=/wp/v2"]


def _api_url(base: str, path: str, query: dict | None = None) -> str:
    """Join a REST base and path, keeping ?rest_route= bases valid."""
    url = f"{base.rstrip('/')}/{path.lstrip('/')}"
    if query:
        url += ("&" if "?" in url else "?") + urllib.parse.urlencode(query)
    return url


def _rest_root(base: str) -> str:
    if "rest_route=" in base:
        before, _, _ = base.partition("?rest_route=")
        return before + "?rest_route=/"
    return base.rsplit("/wp/v2", 1)[0] + "/wp-json/"


def site_name_for(site_url: str, base: str, username: str, app_password: str) -> str:
    auth = {"kind": "basic", "username": username, "app_password": app_password, "base": base}
    try:
        payload = _request_json(_rest_root(base), auth)
        name = str(payload.get("name") or "").strip()
        if name:
            return name
    except PublishError:
        pass
    return domain_of(site_url)


def discover_basic(site_url_raw: str, username: str, app_password: str) -> dict:
    """Verify Application Password credentials and find the REST base."""
    site_url = normalize_site_url(site_url_raw)
    username = (username or "").strip()
    app_password = (app_password or "").strip()
    if not username:
        raise PublishError("permanent", "Enter the WordPress username.")
    if not app_password:
        raise PublishError("permanent", "Enter the WordPress Application Password.")
    last: PublishError | None = None
    for base in rest_base_candidates(site_url):
        auth = {"kind": "basic", "username": username, "app_password": app_password, "base": base}
        try:
            me = _request_json(_api_url(base, "users/me", {"context": "edit"}), auth, context="base")
        except PublishError as e:
            last = e
            if e.http_status == 404:
                continue
            if e.kind == "auth":
                raise PublishError(
                    "auth",
                    "WordPress rejected these credentials. Enter the WordPress username with an "
                    "Application Password from Users → Profile → Application Passwords — not your "
                    "normal login password. If you already used one, create a new Application "
                    "Password and try again.",
                    e.http_status,
                ) from None
            raise
        user_id = str(me.get("id") or "").strip()
        slug = str(me.get("slug") or username).strip()
        if not user_id:
            raise PublishError("permission", "WordPress did not return the authenticated user. Use an Editor or Author account.")
        return {
            "site_url": site_url,
            "rest_base": base,
            "site_name": site_name_for(site_url, base, username, app_password),
            "user_id": user_id,
            "username": str(me.get("name") or slug or username),
        }
    if last and last.kind in {"auth", "permission"}:
        raise last
    raise PublishError("permanent", "WordPress REST API is disabled or blocked.", 404)


def test_basic(site_url: str, username: str, app_password: str) -> dict:
    found = discover_basic(site_url, username, app_password)
    return {
        "site_name": found["site_name"],
        "user": found["username"],
        "rest_base": found["rest_base"],
        "site_url": found["site_url"],
    }


# ---------- WordPress.com site listing ----------

def normalize_sites(payload: dict) -> list[dict]:
    """Return a stable, deduplicated [{site_id, url, name, domain}] list."""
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
    data = _request_json(f"{WPCOM_V11}/me/sites?fields=ID,URL,name", {"kind": "oauth", "access_token": access_token})
    return normalize_sites(data)


# ---------- terms ----------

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


def _resolve_kind(auth: dict, kind: str, names: list[str]) -> list[str]:
    """Resolve term names to ids, creating missing terms on the site."""
    if not names:
        return []
    base = auth_base(auth)
    ids: list[str] = []
    singular = "tag" if kind == "tags" else "category"
    for name in names:
        query = {"search": name, "per_page": 100}
        rows = _request_json(_api_url(base, kind, query), auth)
        found = rows.get(kind) if isinstance(rows, dict) else rows
        match = None
        for row in found if isinstance(found, list) else []:
            if isinstance(row, dict) and str(row.get("name") or "").casefold() == name.casefold():
                match = row
                break
        if match is None:
            try:
                match = _json_request(_api_url(base, kind), auth, {"name": name})
            except PublishError as e:
                if e.kind == "permission":
                    raise PublishError(
                        "permission",
                        f"WordPress refused permission to create the {singular} “{name}”.",
                        e.http_status,
                    ) from None
                raise
        term_id = str((match or {}).get("id") or (match or {}).get("ID") or "").strip()
        if not term_id:
            raise PublishError("permanent", f"WordPress did not return an id for the {singular} “{name}”.")
        if term_id not in ids:
            ids.append(term_id)
    return ids


# ---------- posts ----------

def _post_payload(
    *,
    title: str,
    content: str,
    excerpt: str = "",
    slug: str = "",
    status: str = "publish",
    date_gmt: str | None = None,
    featured_media: str | None = None,
    tag_ids: list[str] | None = None,
    category_ids: list[str] | None = None,
) -> dict:
    payload: dict = {
        "title": title,
        "content": content,
        "excerpt": (excerpt or "").strip(),
        "status": status,
    }
    if slug:
        payload["slug"] = slug
    if status == "future" and date_gmt:
        payload["date_gmt"] = date_gmt
    if featured_media:
        payload["featured_media"] = int(featured_media) if str(featured_media).isdigit() else featured_media
    if tag_ids:
        payload["tags"] = [int(v) if str(v).isdigit() else v for v in tag_ids]
    if category_ids:
        payload["categories"] = [int(v) if str(v).isdigit() else v for v in category_ids]
    return payload


def _with_inline_image(content: str, image_url: str | None) -> str:
    """Keep one copy of the uploaded image inside the article body."""
    with_image = html.escape(str(image_url or "").strip(), quote=True)
    if not with_image:
        return content
    pattern = re.compile(
        r'<img\b[^>]*\bsrc\s*=\s*["\']' + re.escape(with_image) + r'["\'][^>]*>',
        re.IGNORECASE,
    )
    if pattern.search(content):
        return content
    figure = f'<figure class="wp-block-image"><img src="{with_image}" alt="" /></figure>'
    return f"{figure}\n{content}" if content else figure


_IMG_SRC_RE = re.compile(r'<img\b[^>]*\bsrc\s*=\s*["\']([^"\']+)["\']', re.IGNORECASE)


def _content_text(payload: dict) -> str:
    content = payload.get("content")
    if isinstance(content, dict):
        return str(content.get("raw") or content.get("rendered") or "")
    return str(content or "")


def existing_post_media(access: dict, post_id: str) -> dict:
    """Return existing inline image URL and featured media id, if any."""
    try:
        data = _fetch_post_raw(access, post_id)
    except PublishError:
        return {"image_url": "", "featured_media": None}
    match = _IMG_SRC_RE.search(_content_text(data))
    image_url = html.unescape(match.group(1)) if match else ""
    featured = str(data.get("featured_media") or "").strip()
    if not image_url and featured.isdigit():
        try:
            media = _request_json(_api_url(auth_base(access), f"media/{featured}"), access)
        except PublishError:
            media = {}
        image_url = str(media.get("source_url") or media.get("URL") or media.get("url") or "")
    return {"image_url": image_url, "featured_media": featured or None}


def _post_result(post: dict, fallback_status: str, fallback_id: str = "") -> dict:
    post_id = str(post.get("id") or post.get("ID") or fallback_id).strip()
    if not post_id:
        raise PublishError("permanent", "WordPress created a post but did not return its id.")
    return {
        "post_id": post_id,
        "status": str(post.get("status") or fallback_status),
        "url": str(post.get("link") or post.get("URL") or post.get("url") or ""),
        "date_gmt": str(post.get("date_gmt") or ""),
    }


def create_post(
    auth: dict,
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
    featured_image_url: str = "",
) -> dict:
    """Create one WordPress post and return {post_id, status, url, date_gmt}."""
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
    tag_ids = _resolve_kind(auth, "tags", term_names(tags, MAX_TAGS))
    category_ids = _resolve_kind(auth, "categories", term_names(categories, MAX_CATEGORIES))
    payload = _post_payload(
        title=title,
        content=_with_inline_image(content, featured_image_url),
        excerpt=excerpt,
        slug=slug,
        status=status,
        date_gmt=date_gmt,
        featured_media=featured_media,
        tag_ids=tag_ids,
        category_ids=category_ids,
    )
    post = _json_request(_api_url(auth_base(auth), "posts"), auth, payload)
    return _post_result(post, status)


def update_post(
    auth: dict,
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
    featured_image_url: str = "",
) -> dict:
    """Update an existing WordPress post without creating a second one."""
    payload: dict = {"status": status}
    if title is not None:
        payload["title"] = title
    if content is not None:
        payload["content"] = _with_inline_image(content, featured_image_url)
    if excerpt is not None:
        payload["excerpt"] = excerpt
    if slug is not None:
        payload["slug"] = slug
    if date_gmt:
        payload["date_gmt"] = date_gmt
    if featured_media:
        payload["featured_media"] = int(featured_media) if str(featured_media).isdigit() else featured_media
    if tags is not None:
        ids = _resolve_kind(auth, "tags", term_names(tags, MAX_TAGS))
        if ids:
            payload["tags"] = [int(v) if str(v).isdigit() else v for v in ids]
    if categories is not None:
        ids = _resolve_kind(auth, "categories", term_names(categories, MAX_CATEGORIES))
        if ids:
            payload["categories"] = [int(v) if str(v).isdigit() else v for v in ids]
    url = _api_url(auth_base(auth), f"posts/{urllib.parse.quote(str(post_id), safe='')}")
    post = _json_request(url, auth, payload, context="post")
    return _post_result(post, status, str(post_id))


def _fetch_post_raw(auth: dict, post_id: str) -> dict:
    url = _api_url(auth_base(auth), f"posts/{urllib.parse.quote(str(post_id), safe='')}", {"context": "edit"})
    return _request_json(url, auth, context="post")


def fetch_post_status(auth: dict, post_id: str) -> dict:
    data = _fetch_post_raw(auth, post_id)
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
        "url": str(data.get("link") or data.get("URL") or data.get("url") or ""),
        "date_gmt": str(data.get("date_gmt") or ""),
    }


# ---------- media ----------

def upload_media(auth: dict, path: Path, mime: str = "") -> dict:
    """Upload one image as raw binary and return {media_id, url}."""
    file_path = Path(path)
    if not file_path.is_file():
        raise PublishError("permanent", "The featured image file is missing from local storage.")
    mime = (mime or mimetypes.guess_type(file_path.name)[0] or "").lower()
    if mime not in IMAGE_MIMES:
        raise PublishError("permanent", "WordPress featured media must be a JPEG, PNG, GIF or WebP image.")
    data = file_path.read_bytes()
    if not data:
        raise PublishError("permanent", "The featured image file is empty.")
    safe_name = re.sub(r'[^A-Za-z0-9._-]+', "_", file_path.name) or "image"
    payload = _request_json(
        _api_url(auth_base(auth), "media"),
        auth,
        data=data,
        content_type=mime,
        method="POST",
        extra_headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
    )
    media_id = str(payload.get("id") or payload.get("ID") or "").strip()
    if not media_id:
        raise PublishError("permission", "WordPress did not accept the featured image. Check media upload permission for this site.")
    return {
        "media_id": media_id,
        "url": str(payload.get("source_url") or payload.get("URL") or payload.get("url") or ""),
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

"""On-demand disk cache for the public game thumbnails used by the planner."""

import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock
from urllib.request import HTTPRedirectHandler, Request, build_opener

from flask import abort, send_file


_IMAGE_PATH = re.compile(r"(?:CN|JP)/(?:Faces|EquipFaces)/f_[0-9]{1,12}\.png\Z")
_ATLAS_IMAGES = "https://static.atlasacademy.io/"
_PNG_HEADER = b"\x89PNG\r\n\x1a\n"
_MAX_THUMBNAIL = 1024 * 1024
_LOCKS = tuple(Lock() for _ in range(32))


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def _download(path):
    url = _ATLAS_IMAGES + path
    opener = build_opener(_NoRedirect())
    with opener.open(Request(url, headers={"User-Agent": "FGO Bond Planner"}), timeout=8) as response:
        content = response.read(_MAX_THUMBNAIL + 1)
    if not content.startswith(_PNG_HEADER) or len(content) > _MAX_THUMBNAIL:
        raise ValueError("Invalid PNG thumbnail")
    return content


def _write_atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
            temporary = Path(tmp.name)
            tmp.write(content)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def thumbnail_path(url):
    if isinstance(url, str) and url.startswith(_ATLAS_IMAGES):
        path = url.removeprefix(_ATLAS_IMAGES)
        if _IMAGE_PATH.fullmatch(path):
            return path
    return None


def cache_thumbnail(cache, relative):
    if not _IMAGE_PATH.fullmatch(relative):
        raise ValueError("Invalid thumbnail path")
    path = cache / relative
    if not path.is_file():
        with _LOCKS[hash(relative) % len(_LOCKS)]:
            if not path.is_file():
                _write_atomic(path, _download(relative))
    return path


def serve_thumbnail(cache, region, kind, filename):
    relative = f"{region}/{kind}/{filename}"
    if not _IMAGE_PATH.fullmatch(relative):
        abort(404)
    try:
        path = cache_thumbnail(cache, relative)
        return send_file(path, mimetype="image/png", max_age=86400, conditional=True)
    except (OSError, ValueError):
        abort(502)

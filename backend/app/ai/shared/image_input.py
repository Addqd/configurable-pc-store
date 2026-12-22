"""Bounded, in-memory validation of one customer component photograph.

The uploaded photograph belongs to exactly one request: it is validated,
decoded with explicit pixel/dimension limits, normalized (EXIF orientation
applied, metadata removed, re-encoded) and kept in a request-scoped object that
is cleared when the run finishes, fails, is cancelled or the client
disconnects. Nothing is ever written to disk, a database, a cache, a log or the
conversation history. Error codes are safe identifiers and never include raw
image bytes.
"""

from __future__ import annotations

import asyncio
import io
import threading
import warnings
import weakref
from collections.abc import Callable
from dataclasses import dataclass

import anyio
from PIL import Image, ImageOps, UnidentifiedImageError

# Process-local bound on concurrent CPU-heavy Pillow work. Image processing
# never runs on the event loop and never occupies more than this many worker
# threads, so expensive decoding cannot monopolize request handling.
IMAGE_PROCESSING_CONCURRENCY = 4
_IMAGE_PROCESSING_CONCURRENCY = threading.BoundedSemaphore(IMAGE_PROCESSING_CONCURRENCY)
_LIMITER_LOCK = threading.Lock()
_limiters: weakref.WeakKeyDictionary[object, anyio.CapacityLimiter] = (
    weakref.WeakKeyDictionary()
)


def _event_loop_limiter() -> anyio.CapacityLimiter:
    """One capacity limiter per running event loop (bounded image workers)."""
    loop = asyncio.get_running_loop()
    with _LIMITER_LOCK:
        limiter = _limiters.get(loop)
        if limiter is None:
            limiter = anyio.CapacityLimiter(IMAGE_PROCESSING_CONCURRENCY)
            _limiters[loop] = limiter
        return limiter


def _bounded_image_call[T](func: Callable[..., T], args: tuple[object, ...]) -> T:
    # The thread-side semaphore is a second, loop-independent guard.
    with _IMAGE_PROCESSING_CONCURRENCY:
        return func(*args)


async def run_image_processing[T](func: Callable[..., T], *args: object) -> T:
    """Run synchronous Pillow work in a bounded worker thread.

    Uses AnyIO's worker threads with an explicit per-loop ``CapacityLimiter``.
    ``abandon_on_cancel`` stays False: a cancelled host task waits for the
    worker to finish, so application-owned resources are never released while
    that worker is still processing them.
    """
    return await anyio.to_thread.run_sync(
        _bounded_image_call,
        func,
        args,
        abandon_on_cancel=False,
        limiter=_event_loop_limiter(),
    )


# Raw upload limit (5 MiB) and explicit decoded limits against bombs.
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_DIMENSION = 8192
MAX_DECODED_PIXELS = 24_000_000
# Normalized image forwarded to the vision provider (bounded payload).
NORMALIZED_MAX_DIMENSION = 1600
NORMALIZED_MAX_BYTES = 4 * 1024 * 1024
# Candidate catalog covers are compared at a smaller bounded size.
CANDIDATE_MAX_DIMENSION = 768

ALLOWED_FORMATS: dict[str, str] = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "WEBP": "image/webp",
}


class ImageValidationError(ValueError):
    """Safe, code-only validation failure (never contains image bytes)."""

    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


@dataclass
class RequestImage:
    """Validated, normalized image owned by exactly one request."""

    data: bytes
    media_type: str
    width: int
    height: int

    def clear(self) -> None:
        """Drop the application-owned buffer reference immediately."""
        self.data = b""


def _magic_media_type(raw: bytes) -> str | None:
    if len(raw) >= 3 and raw[:3] == b"\xff\xd8\xff":
        return "image/jpeg"
    if len(raw) >= 8 and raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


def _clean_rgb_or_rgba(image: Image.Image) -> Image.Image:
    has_alpha = image.mode in ("RGBA", "LA", "PA") or "transparency" in image.info
    mode = "RGBA" if has_alpha else "RGB"
    converted = image.convert(mode)
    # New canvas drops EXIF/XMP/ICC and every other metadata attachment.
    clean = Image.new(mode, converted.size)
    clean.paste(converted)
    return clean


def _encode(clean: Image.Image, max_dimension: int) -> tuple[bytes, str, int, int]:
    copy = clean.copy()
    copy.thumbnail((max_dimension, max_dimension), Image.Resampling.LANCZOS)
    buffer = io.BytesIO()
    if copy.mode == "RGBA":
        copy.save(buffer, format="PNG", optimize=True)
        return buffer.getvalue(), "image/png", copy.width, copy.height
    copy.save(buffer, format="JPEG", quality=88, optimize=True)
    return buffer.getvalue(), "image/jpeg", copy.width, copy.height


def _decode_checked(raw: bytes, max_pixels: int) -> Image.Image:
    detected = _magic_media_type(raw)
    if detected is None:
        raise ImageValidationError("image_unsupported_format")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as probe:
                fmt = (probe.format or "").upper()
                if fmt not in ALLOWED_FORMATS:
                    raise ImageValidationError("image_unsupported_format")
                if ALLOWED_FORMATS[fmt] != detected:
                    raise ImageValidationError("image_format_mismatch")
                if (
                    getattr(probe, "is_animated", False)
                    or getattr(probe, "n_frames", 1) > 1
                ):
                    raise ImageValidationError("image_animated")
                width, height = probe.size
                if width < 8 or height < 8:
                    raise ImageValidationError("image_invalid")
                if (
                    width > MAX_DIMENSION
                    or height > MAX_DIMENSION
                    or width * height > max_pixels
                ):
                    raise ImageValidationError("image_dimensions_too_large")
                probe.verify()
            with Image.open(io.BytesIO(raw)) as image:
                if (
                    getattr(image, "is_animated", False)
                    or getattr(image, "n_frames", 1) > 1
                ):
                    raise ImageValidationError("image_animated")
                image.load()
                return ImageOps.exif_transpose(image)
    except ImageValidationError:
        raise
    except Image.DecompressionBombError, Image.DecompressionBombWarning:
        raise ImageValidationError("image_decompression_bomb") from None
    except UnidentifiedImageError, OSError, SyntaxError, ValueError, EOFError:
        raise ImageValidationError("image_invalid") from None


def validate_image_bytes(raw: bytes) -> RequestImage:
    """Validate and normalize one customer photograph strictly in memory."""
    if not isinstance(raw, (bytes, bytearray)) or len(raw) == 0:
        raise ImageValidationError("image_empty")
    payload = bytes(raw)
    if len(payload) > MAX_IMAGE_BYTES:
        raise ImageValidationError("image_too_large")
    oriented = _decode_checked(payload, MAX_DECODED_PIXELS)
    clean = _clean_rgb_or_rgba(oriented)
    data, media_type, width, height = _encode(clean, NORMALIZED_MAX_DIMENSION)
    if len(data) > NORMALIZED_MAX_BYTES and clean.mode == "RGBA":
        # Transparent screenshots can stay large as PNG; flatten deterministically.
        flattened = Image.new("RGB", clean.size, (255, 255, 255))
        flattened.paste(clean, mask=clean.split()[-1])
        data, media_type, width, height = _encode(flattened, 1024)
    if len(data) > NORMALIZED_MAX_BYTES:
        raise ImageValidationError("image_too_large")
    return RequestImage(data=data, media_type=media_type, width=width, height=height)


def normalize_catalog_image(
    raw: bytes, *, max_dimension: int = CANDIDATE_MAX_DIMENSION
) -> RequestImage | None:
    """Bounded normalization of a trusted catalog cover; failures are skipped."""
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        return None
    try:
        oriented = _decode_checked(raw, MAX_DECODED_PIXELS)
        clean = _clean_rgb_or_rgba(oriented)
        data, media_type, width, height = _encode(clean, max_dimension)
    except ImageValidationError:
        return None
    return RequestImage(data=data, media_type=media_type, width=width, height=height)

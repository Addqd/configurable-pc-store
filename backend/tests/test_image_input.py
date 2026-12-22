"""Backend image validation: safe decode, limits, normalization, cleanup."""

from __future__ import annotations

import io
import struct
import zlib

import pytest
from PIL import Image, PngImagePlugin

from app.ai.shared import image_input
from app.ai.shared.image_input import (
    ImageValidationError,
    RequestImage,
    normalize_catalog_image,
    validate_image_bytes,
)
from app.ai.uxo.dependencies import UserIdentity, UXODeps
from app.ai.uxo.guards import RunBudget
from app.ai.uxo.schemas import ChatRequestContext
from tests.ai.fakes import RecordingSessionFactory


def _png(size=(64, 64), color=(200, 10, 10), *, text: bool = False) -> bytes:
    image = Image.new("RGB", size, color)
    buffer = io.BytesIO()
    if text:
        info = PngImagePlugin.PngInfo()
        info.add_text("Comment", "secret-metadata")
        info.add_text("Author", "customer")
        image.save(buffer, format="PNG", pnginfo=info)
    else:
        image.save(buffer, format="PNG")
    return buffer.getvalue()


def _jpeg(
    size=(64, 48), *, orientation: int | None = None, tag: str | None = None
) -> bytes:
    image = Image.new("RGB", size, (10, 200, 10))
    buffer = io.BytesIO()
    if orientation is not None or tag is not None:
        exif = image.getexif()
        if orientation is not None:
            exif[274] = orientation
        if tag is not None:
            exif[270] = tag
        image.save(buffer, format="JPEG", exif=exif)
    else:
        image.save(buffer, format="JPEG")
    return buffer.getvalue()


def _webp(size=(64, 64)) -> bytes:
    image = Image.new("RGB", size, (10, 10, 200))
    buffer = io.BytesIO()
    image.save(buffer, format="WEBP")
    return buffer.getvalue()


def _animated_png() -> bytes:
    frames = [Image.new("RGB", (32, 32), (i * 40, 0, 0)) for i in range(3)]
    buffer = io.BytesIO()
    frames[0].save(
        buffer,
        format="PNG",
        save_all=True,
        append_images=frames[1:],
        duration=100,
        loop=0,
    )
    return buffer.getvalue()


def _animated_webp() -> bytes:
    frames = [Image.new("RGB", (32, 32), (0, i * 40, 0)) for i in range(3)]
    buffer = io.BytesIO()
    frames[0].save(
        buffer,
        format="WEBP",
        save_all=True,
        append_images=frames[1:],
        duration=100,
        loop=0,
    )
    return buffer.getvalue()


def _png_chunk(kind: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + kind
        + data
        + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    )


def _png_with_header_dimensions(width: int, height: int) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(b""))
        + _png_chunk(b"IEND", b"")
    )


def test_accepts_png_jpeg_webp_and_normalizes_in_memory() -> None:
    for raw in (_png(), _jpeg(), _webp()):
        result = validate_image_bytes(raw)
        assert isinstance(result, RequestImage)
        assert result.data
        assert result.media_type in ("image/jpeg", "image/png")
        assert result.width > 0 and result.height > 0
        # Re-encoded output is decodable and clean.
        with Image.open(io.BytesIO(result.data)) as decoded:
            assert decoded.size == (result.width, result.height)
            assert not decoded.getexif()


def test_exif_orientation_is_applied_and_metadata_removed() -> None:
    result = validate_image_bytes(
        _jpeg((64, 48), orientation=6, tag="PrivateCustomerData")
    )
    # Orientation 6 rotates 90°: the normalized image is 48x64.
    assert (result.width, result.height) == (48, 64)
    with Image.open(io.BytesIO(result.data)) as decoded:
        assert decoded.size == (48, 64)
        assert not decoded.getexif()
        assert "exif" not in decoded.info
    assert b"PrivateCustomerData" not in result.data

    png = validate_image_bytes(_png((40, 30), text=True))
    assert b"secret-metadata" not in png.data
    with Image.open(io.BytesIO(png.data)) as decoded:
        assert "Comment" not in decoded.info


def test_rejects_unsupported_and_disguised_formats() -> None:
    gif = io.BytesIO()
    Image.new("RGB", (8, 8), (1, 2, 3)).save(gif, format="GIF")
    with pytest.raises(ImageValidationError) as gif_error:
        validate_image_bytes(gif.getvalue())
    assert gif_error.value.code == "image_unsupported_format"

    with pytest.raises(ImageValidationError) as svg_error:
        validate_image_bytes(b"<svg xmlns='http://www.w3.org/2000/svg'></svg>")
    assert svg_error.value.code == "image_unsupported_format"

    # JPEG magic with garbage content: signature passes, decoding fails.
    with pytest.raises(ImageValidationError) as fake_error:
        validate_image_bytes(b"\xff\xd8\xff" + b"not really a jpeg")
    assert fake_error.value.code == "image_invalid"

    # WebP container header wrapping PNG bytes: rejected honestly.
    disguised = b"RIFF" + struct.pack("<I", 100) + b"WEBP" + _png()
    with pytest.raises(ImageValidationError) as mismatch:
        validate_image_bytes(disguised)
    assert mismatch.value.code in ("image_format_mismatch", "image_invalid")

    with pytest.raises(ImageValidationError) as empty_error:
        validate_image_bytes(b"")
    assert empty_error.value.code == "image_empty"


def test_enforces_size_and_decoded_dimension_limits(monkeypatch) -> None:
    raw = _png()
    monkeypatch.setattr(image_input, "MAX_IMAGE_BYTES", len(raw) - 1)
    with pytest.raises(ImageValidationError) as too_large:
        validate_image_bytes(raw)
    assert too_large.value.code == "image_too_large"
    monkeypatch.undo()

    monkeypatch.setattr(image_input, "MAX_DECODED_PIXELS", 1_000)
    with pytest.raises(ImageValidationError) as pixels:
        validate_image_bytes(_png((100, 100)))
    assert pixels.value.code == "image_dimensions_too_large"
    monkeypatch.undo()

    monkeypatch.setattr(image_input, "MAX_DIMENSION", 32)
    with pytest.raises(ImageValidationError) as dimension:
        validate_image_bytes(_png((64, 8)))
    assert dimension.value.code == "image_dimensions_too_large"
    monkeypatch.undo()

    # Decompression bomb: header claims 200M pixels (> 2x Pillow's default).
    with pytest.raises(ImageValidationError) as bomb:
        validate_image_bytes(_png_with_header_dimensions(20000, 10000))
    assert bomb.value.code == "image_decompression_bomb"


def test_rejects_animated_content() -> None:
    with pytest.raises(ImageValidationError) as png_error:
        validate_image_bytes(_animated_png())
    assert png_error.value.code == "image_animated"

    with pytest.raises(ImageValidationError) as webp_error:
        validate_image_bytes(_animated_webp())
    assert webp_error.value.code == "image_animated"


def test_error_never_contains_raw_bytes() -> None:
    marker = b"SECRET-MARKER-BYTES-1234567890"
    with pytest.raises(ImageValidationError) as error:
        validate_image_bytes(b"\xff\xd8\xff" + marker)
    assert "SECRET-MARKER" not in str(error.value)
    assert marker not in error.value.code.encode()


def test_catalog_image_normalization_is_bounded_and_skips_invalid() -> None:
    normalized = normalize_catalog_image(_png((1200, 600)))
    assert normalized is not None
    assert (
        max(normalized.width, normalized.height) <= image_input.CANDIDATE_MAX_DIMENSION
    )
    assert normalize_catalog_image(b"") is None
    assert normalize_catalog_image(b"not an image") is None


def test_request_image_cleanup_is_idempotent() -> None:
    result = validate_image_bytes(_png())
    assert result.data
    result.clear()
    assert result.data == b""
    result.clear()

    deps = UXODeps(
        user=UserIdentity(id=1),
        locale="ru",
        thread_id="t1",
        run_id="r1",
        request_context=ChatRequestContext(thread_id="t1", run_id="r1", message="hi"),
        budget=RunBudget(),
        session_factory=RecordingSessionFactory(),
        image=validate_image_bytes(_png()),
    )
    assert deps.image is not None and deps.image.data
    deps.release_image()
    assert deps.image is None
    deps.release_image()

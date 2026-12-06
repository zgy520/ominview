"""Deterministic pure-stdlib QA image dataset generator for OmniView Slice 2."""

from __future__ import annotations

import hashlib
import random
import struct
import zlib
from pathlib import Path


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def _build_rgba_png(width: int, height: int, row_fn) -> bytes:
    ihdr = _png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    compressor = zlib.compressobj(level=6)
    idat_parts: list[bytes] = []
    for y in range(height):
        idat_parts.append(compressor.compress(b"\x00" + row_fn(y)))
    idat_parts.append(compressor.flush())
    idat = _png_chunk(b"IDAT", b"".join(idat_parts))
    iend = _png_chunk(b"IEND", b"")
    return b"\x89PNG\r\n\x1a\n" + ihdr + idat + iend


def _build_huge_rgb_png(path: Path, width: int, height: int) -> None:
    """Streams an uncompressed-filter striped RGB PNG without allocating full image RGBA."""
    ihdr = _png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
    compressor = zlib.compressobj(level=1)
    # Build two repeating scanlines so compression stays tiny (~300 KB) and fast (<1s)
    row_a = bytearray(1 + width * 3)
    row_b = bytearray(1 + width * 3)
    for x in range(width):
        base = 1 + x * 3
        block = (x // 256) % 2
        row_a[base] = 40 if block == 0 else 210
        row_a[base + 1] = (x * 255 // width) & 0xFF
        row_a[base + 2] = 190
        row_b[base] = 220 if block == 0 else 50
        row_b[base + 1] = 180
        row_b[base + 2] = (x * 255 // width) & 0xFF
    row_a_bytes = bytes(row_a)
    row_b_bytes = bytes(row_b)

    chunks: list[bytes] = []
    for y in range(height):
        band = (y // 256) % 2
        chunks.append(compressor.compress(row_a_bytes if band == 0 else row_b_bytes))
    chunks.append(compressor.flush())
    idat = _png_chunk(b"IDAT", b"".join(chunks))
    iend = _png_chunk(b"IEND", b"")
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + ihdr + idat + iend)


def _build_exif_app1() -> bytes:
    """Builds a minimal valid little-endian EXIF APP1 payload with Orientation=6 and camera tags."""
    # TIFF header (8 bytes): II + 42 + offset 8
    tiff_header = b"II" + struct.pack("<HI", 42, 8)
    # IFD0: 5 entries -> Make, Model, Orientation, DateTime, ExifIFDPointer
    ifd0_count = 5
    ifd0_size = 2 + ifd0_count * 12 + 4
    data_cursor = 8 + ifd0_size

    make_bytes = b"OmniCam\x00"
    make_off = data_cursor
    data_cursor += len(make_bytes)

    model_bytes = b"OV-1\x00\x00"
    model_off = data_cursor
    data_cursor += len(model_bytes)

    dt_bytes = b"2026:12:01 12:00:00\x00"
    dt_off = data_cursor
    data_cursor += len(dt_bytes)

    exif_ifd_off = data_cursor
    exif_count = 4
    exif_ifd_size = 2 + exif_count * 12 + 4
    exif_data_cursor = exif_ifd_off + exif_ifd_size

    exp_off = exif_data_cursor
    exif_data_cursor += 8
    fnum_off = exif_data_cursor
    exif_data_cursor += 8
    focal_off = exif_data_cursor
    exif_data_cursor += 8

    # Tags must appear in ascending tag order within each IFD.
    ifd0_entries = b"".join(
        [
            struct.pack("<HHII", 0x010F, 2, len(make_bytes), make_off),  # Make
            struct.pack("<HHII", 0x0110, 2, len(model_bytes), model_off),  # Model
            struct.pack("<HHII", 0x0112, 3, 1, 6),  # Orientation = 6 (Rotate 90 CW)
            struct.pack("<HHII", 0x0132, 2, len(dt_bytes), dt_off),  # DateTime
            struct.pack("<HHII", 0x8769, 4, 1, exif_ifd_off),  # ExifIFDPointer
        ]
    )
    ifd0 = struct.pack("<H", ifd0_count) + ifd0_entries + struct.pack("<I", 0)

    exif_entries = b"".join(
        [
            struct.pack("<HHII", 0x829A, 5, 1, exp_off),  # ExposureTime
            struct.pack("<HHII", 0x829D, 5, 1, fnum_off),  # FNumber
            struct.pack("<HHII", 0x8827, 3, 1, 200),  # ISOSpeedRatings
            struct.pack("<HHII", 0x920A, 5, 1, focal_off),  # FocalLength
        ]
    )
    exif_ifd = struct.pack("<H", exif_count) + exif_entries + struct.pack("<I", 0)
    exif_rationals = (
        struct.pack("<II", 1, 125)  # 1/125 s
        + struct.pack("<II", 28, 10)  # f/2.8
        + struct.pack("<II", 35, 1)  # 35 mm
    )

    payload = (
        b"Exif\x00\x00"
        + tiff_header
        + ifd0
        + make_bytes
        + model_bytes
        + dt_bytes
        + exif_ifd
        + exif_rationals
    )
    return b"\xff\xe1" + struct.pack(">H", len(payload) + 2) + payload


def _build_exif_jpeg(width: int, height: int) -> bytes:
    """Builds a minimal spec-compliant baseline grayscale JPEG (16x8) with APP1 EXIF Orientation=6."""
    dqt_table = bytes([16] * 64)
    dqt = b"\xff\xdb" + struct.pack(">H", 2 + 1 + 64) + b"\x00" + dqt_table
    sof0 = b"\xff\xc0" + struct.pack(">H", 2 + 6 + 3) + struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00"

    # DC table 0: 1 symbol of bit-length 1 (symbol 0 -> codeword '0')
    dc_counts = bytes([1] + [0] * 15)
    dht_dc = b"\xff\xc4" + struct.pack(">H", 2 + 1 + 16 + 1) + b"\x00" + dc_counts + b"\x00"
    # AC table 0: 1 symbol of bit-length 1 (symbol 0x00 = EOB -> codeword '0')
    ac_counts = bytes([1] + [0] * 15)
    dht_ac = b"\xff\xc4" + struct.pack(">H", 2 + 1 + 16 + 1) + b"\x10" + ac_counts + b"\x00"

    sos = b"\xff\xda" + struct.pack(">H", 2 + 1 + 2 + 3) + b"\x01\x01\x00\x00\x3f\x00"
    mcu_cols = (width + 7) // 8
    mcu_rows = (height + 7) // 8
    # Each 8x8 block needs 2 zero bits (DC diff=0 + AC EOB=0).
    total_bits = mcu_cols * mcu_rows * 2
    scan_bytes = bytes((total_bits + 7) // 8)
    return b"\xff\xd8" + _build_exif_app1() + dqt + sof0 + dht_dc + dht_ac + sos + scan_bytes + b"\xff\xd9"


def _gif_lzw_uncompressed(pixels: list[int], min_code_size: int = 2) -> bytes:
    """Encodes GIF LZW stream using clear codes + literal codes (no dictionary overflow)."""
    clear_code = 1 << min_code_size
    eoi_code = clear_code + 1
    code_bits = min_code_size + 1

    bit_buf = 0
    bit_count = 0
    out = bytearray()

    def write_code(code: int) -> None:
        nonlocal bit_buf, bit_count
        bit_buf |= code << bit_count
        bit_count += code_bits
        while bit_count >= 8:
            out.append(bit_buf & 0xFF)
            bit_buf >>= 8
            bit_count -= 8

    write_code(clear_code)
    for idx, p in enumerate(pixels):
        write_code(p)
        # Emit periodic clear code before 3-bit code table fills (max code < 8)
        if (idx + 1) % 2 == 0 and idx + 1 < len(pixels):
            write_code(clear_code)
    write_code(eoi_code)
    if bit_count > 0:
        out.append(bit_buf & 0xFF)

    blocks = bytearray([min_code_size])
    for i in range(0, len(out), 255):
        sub = out[i : i + 255]
        blocks.append(len(sub))
        blocks.extend(sub)
    blocks.append(0)
    return bytes(blocks)


def _build_animated_gif(width: int, height: int) -> bytes:
    header = b"GIF89a" + struct.pack("<HHBBB", width, height, 0x91, 0, 0)
    palette = bytes([
        37, 99, 235,    # index 0: blue
        245, 158, 11,   # index 1: amber
        16, 185, 129,   # index 2: green
        255, 255, 255,  # index 3: white
    ])
    netscape = b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00"

    frames = bytearray()
    for frame_idx in range(2):
        gce = b"\x21\xf9\x04\x04" + struct.pack("<HB", 35, 0) + b"\x00"
        desc = b"\x2c" + struct.pack("<HHHHB", 0, 0, width, height, 0)
        pixels = [frame_idx if ((x // 8 + y // 8) % 2 == 0) else 3 for y in range(height) for x in range(width)]
        lzw = _gif_lzw_uncompressed(pixels, 2)
        frames.extend(gce + desc + lzw)

    return header + palette + netscape + bytes(frames) + b"\x3b"


def _build_lossless_webp(width: int, height: int) -> bytes:
    """Builds a minimal valid single-color lossless RIFF/WEBP (VP8L) image."""
    bits = 0
    bit_pos = 0

    def push_bits(val: int, n: int) -> None:
        nonlocal bits, bit_pos
        bits |= (val & ((1 << n) - 1)) << bit_pos
        bit_pos += n

    # 14-bit width-1, 14-bit height-1, 1-bit alpha_is_used=1, 3-bit version=0
    header_word = ((width - 1) & 0x3FFF) | (((height - 1) & 0x3FFF) << 14) | (1 << 28)
    push_bits(header_word, 32)
    push_bits(0, 1)  # transform_present = 0
    push_bits(0, 1)  # color_cache_used = 0
    push_bits(0, 1)  # meta_huffman = 0

    # Five simple single-symbol prefix trees (Green, Red, Blue, Alpha, Distance)
    for sym in (150, 40, 230, 255, 0):
        push_bits(1, 1)    # is_simple = 1
        push_bits(0, 1)    # num_symbols - 1 = 0 (1 symbol)
        push_bits(1, 1)    # is_8bit = 1
        push_bits(sym, 8)  # symbol value (0-bit codeword => all pixels cost 0 bits!)

    raw_bytes = bytearray([0x2F])
    while bit_pos > 0:
        raw_bytes.append(bits & 0xFF)
        bits >>= 8
        bit_pos -= 8

    vp8l_chunk = b"VP8L" + struct.pack("<I", len(raw_bytes)) + bytes(raw_bytes)
    if len(vp8l_chunk) % 2 == 1:
        vp8l_chunk += b"\x00"
    riff_size = 4 + len(vp8l_chunk)
    return b"RIFF" + struct.pack("<I", riff_size) + b"WEBP" + vp8l_chunk


def _build_bmp(width: int, height: int) -> bytes:
    row_stride = (width * 3 + 3) & ~3
    pixel_size = row_stride * height
    file_header = struct.pack("<2sIHHI", b"BM", 54 + pixel_size, 0, 0, 54)
    dib_header = struct.pack("<IiiHHIIiiII", 40, width, height, 1, 24, 0, pixel_size, 2835, 2835, 0, 0)
    rows = bytearray()
    for y in range(height):
        row = bytearray(row_stride)
        for x in range(width):
            off = x * 3
            row[off] = (x * 4) & 0xFF
            row[off + 1] = (y * 4) & 0xFF
            row[off + 2] = 180
        rows.extend(row)
    return file_header + dib_header + bytes(rows)


def _build_ico_from_png(png_bytes: bytes, width: int, height: int) -> bytes:
    header = struct.pack("<HHH", 0, 1, 1)
    entry = struct.pack("<BBBBHHII", width, height, 0, 0, 1, 32, len(png_bytes), 22)
    return header + entry + png_bytes


def _build_rgba_tiff(width: int, height: int) -> bytes:
    """Builds an uncompressed little-endian 64x64 RGBA TIFF."""
    pixels = bytearray(width * height * 4)
    for y in range(height):
        for x in range(width):
            i = (y * width + x) * 4
            pixels[i] = (x * 4) & 0xFF
            pixels[i + 1] = (y * 4) & 0xFF
            pixels[i + 2] = 200
            pixels[i + 3] = 255

    header = b"II" + struct.pack("<HI", 42, 8)
    num_entries = 10
    ifd_size = 2 + num_entries * 12 + 4
    bps_off = 8 + ifd_size
    pixel_off = bps_off + 8
    entries = b"".join(
        [
            struct.pack("<HHII", 256, 4, 1, width),  # ImageWidth
            struct.pack("<HHII", 257, 4, 1, height),  # ImageLength
            struct.pack("<HHII", 258, 3, 4, bps_off),  # BitsPerSample = [8,8,8,8]
            struct.pack("<HHII", 259, 3, 1, 1),  # Compression = None
            struct.pack("<HHII", 262, 3, 1, 2),  # PhotometricInterpretation = RGB
            struct.pack("<HHII", 273, 4, 1, pixel_off),  # StripOffsets
            struct.pack("<HHII", 277, 3, 1, 4),  # SamplesPerPixel = 4
            struct.pack("<HHII", 278, 4, 1, height),  # RowsPerStrip
            struct.pack("<HHII", 279, 4, 1, len(pixels)),  # StripByteCounts
            struct.pack("<HHII", 338, 3, 1, 2),  # ExtraSamples = unassociated alpha
        ]
    )
    ifd = struct.pack("<H", num_entries) + entries + struct.pack("<I", 0)
    bps = struct.pack("<HHHH", 8, 8, 8, 8)
    return header + ifd + bps + bytes(pixels)


def generate_image_suite(out_dir: Path, profile: str, seed: int) -> list[dict]:
    rng = random.Random(seed)
    img_dir = out_dir / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    records: list[dict] = []

    def record(name: str, fmt: str, data: bytes | None = None, path: Path | None = None) -> None:
        target = path if path is not None else img_dir / name
        if data is not None:
            target.write_bytes(data)
        records.append(
            {
                "file": f"images/{name}",
                "format": fmt,
                "bytes": target.stat().st_size,
                "sha256": _sha256_file(target),
            }
        )

    # 1. Standard 256x256 RGBA PNG
    png_256 = _build_rgba_png(
        256,
        256,
        lambda y: b"".join(
            bytes([(x ^ rng.randint(0, 3)) & 0xFF, y & 0xFF, 220, (x + y) // 2 & 0xFF])
            for x in range(256)
        ),
    )
    record("sample.png", "png", png_256)

    # 2. Baseline JPEG 16x8 with EXIF Orientation=6 (displayed as 8x16)
    record("sample_exif_rot6.jpg", "jpeg", _build_exif_jpeg(16, 8))

    # 3. Animated 2-frame GIF 64x64
    record("sample_anim.gif", "gif", _build_animated_gif(64, 64))

    # 4. Lossless WebP 16x16
    record("sample.webp", "webp", _build_lossless_webp(16, 16))

    # 5. 24-bit BMP 64x64
    record("sample.bmp", "bmp", _build_bmp(64, 64))

    # 6. 32x32 PNG-in-ICO
    ico_png = _build_rgba_png(32, 32, lambda y: bytes([37, 99, 235, 255] * 32))
    record("sample.ico", "ico", _build_ico_from_png(ico_png, 32, 32))

    # 7. 64x64 RGBA TIFF
    record("sample.tiff", "tiff", _build_rgba_tiff(64, 64))

    # 8. Clean SVG
    clean_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 400 240">\n'
        '  <rect width="400" height="240" rx="16" fill="#1e293b"/>\n'
        '  <circle cx="120" cy="120" r="64" fill="#38bdf8"/>\n'
        '  <text x="210" y="130" font-size="28" fill="#f8fafc">OmniView SVG</text>\n'
        "</svg>\n"
    ).encode("utf-8")
    record("sample.svg", "svg", clean_svg)

    # 9. Malicious SVG with script, onload, foreignObject, and javascript URI
    malicious_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" onload="alert(2)">\n'
        '  <script>alert(1)</script>\n'
        '  <foreignObject width="100" height="50"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(4)</script></body></foreignObject>\n'
        '  <a href="javascript:alert(3)"><rect x="20" y="20" width="120" height="60" fill="#ef4444"/></a>\n'
        "</svg>\n"
    ).encode("utf-8")
    record("malicious.svg", "svg", malicious_svg)

    # 10. Intentionally corrupted PNG
    record("corrupted.png", "png", b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDRcorrupted-payload")

    # 11. 8000x8000 huge tiled PNG in bench profile
    if profile == "bench":
        huge_path = img_dir / "huge_8000x8000.png"
        _build_huge_rgb_png(huge_path, 8000, 8000)
        record("huge_8000x8000.png", "png", path=huge_path)

    return records

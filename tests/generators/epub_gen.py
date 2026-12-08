"""Deterministic pure-stdlib QA EPUB dataset generator for OmniView Slice 3."""

from __future__ import annotations

import hashlib
import struct
import zipfile
import zlib
from pathlib import Path

FIXED_ZIP_TIME = (2026, 12, 1, 0, 0, 0)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)


def _sample_cover_png(width: int = 96, height: int = 96) -> bytes:
    ihdr = _png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0))
    rows = bytearray()
    for y in range(height):
        rows.append(0)
        for x in range(width):
            rows.extend([(x * 2) & 0xFF, (y * 2) & 0xFF, 210, 255])
    idat = _png_chunk(b"IDAT", zlib.compress(bytes(rows), level=6))
    iend = _png_chunk(b"IEND", b"")
    return b"\x89PNG\r\n\x1a\n" + ihdr + idat + iend


def _write_deterministic_epub(path: Path, files: list[tuple[str, bytes]]) -> None:
    with zipfile.ZipFile(path, "w") as zf:
        # Store EPUB mimetype first & uncompressed per OCF spec
        mime_info = zipfile.ZipInfo("mimetype", date_time=FIXED_ZIP_TIME)
        mime_info.compress_type = zipfile.ZIP_STORED
        zf.writestr(mime_info, b"application/epub+zip")

        for name, content in files:
            info = zipfile.ZipInfo(name, date_time=FIXED_ZIP_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            zf.writestr(info, content)


CONTAINER_XML = b"""<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""


def _build_standard_multichapter(path: Path) -> None:
    opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">omniview-qa-standard-1</dc:identifier>
    <dc:title>OmniView Engineering Handbook</dc:title>
    <dc:creator>OmniView QA Studio</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch3" href="text/ch3.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch4" href="text/ch4.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx" page-progression-direction="ltr">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
    <itemref idref="ch3"/>
    <itemref idref="ch4"/>
  </spine>
</package>
""".encode("utf-8")

    nav = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <nav epub:type="toc">
    <ol>
      <li><a href="text/ch1.xhtml">Chapter 1: Architecture</a></li>
      <li><a href="text/ch2.xhtml">Chapter 2: Performance</a>
        <ol><li><a href="text/ch2.xhtml#sec-latency">2.1 Zero-Copy Latency</a></li></ol>
      </li>
      <li><a href="text/ch3.xhtml">Chapter 3: Typography &amp; Themes</a></li>
      <li><a href="text/ch4.xhtml">Chapter 4: Verification</a></li>
    </ol>
  </nav>
</body>
</html>
""".encode("utf-8")

    ncx = """<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="n1" playOrder="1"><navLabel><text>Chapter 1: Architecture</text></navLabel><content src="text/ch1.xhtml"/></navPoint>
    <navPoint id="n2" playOrder="2"><navLabel><text>Chapter 2: Performance</text></navLabel><content src="text/ch2.xhtml"/></navPoint>
  </navMap>
</ncx>
""".encode("utf-8")

    ch1 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>Chapter 1: Architecture</h1>
  <p>Welcome to the OmniView multi-chapter EPUB fixture.</p>
  <figure><img src="../images/cover.png" alt="Cover diagram"/><figcaption>Embedded cover PNG</figcaption></figure>
  <p>Jump directly to <a href="ch2.xhtml#sec-latency">Chapter 2 Zero-Copy Latency</a>.</p>
  <blockquote><p>Headless core engines never depend on UI shells.</p></blockquote>
</body>
</html>
""".encode("utf-8")

    paras_ch2 = "\n".join(
        f"  <p>Paragraph {i}: Pagination and column balance verification across viewport widths.</p>"
        for i in range(1, 24)
    )
    ch2 = f"""<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>Chapter 2: Performance</h1>
  <h2 id="sec-latency">2.1 Zero-Copy Latency</h2>
{paras_ch2}
</body>
</html>
""".encode("utf-8")

    ch3 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>Chapter 3: Typography &amp; Themes</h1>
  <p>Paragraph A for CFI checkpoint testing.</p>
  <p>Paragraph B: Supports Light, Paper, Sepia, and Dark themes cleanly.</p>
  <table><thead><tr><th>Metric</th><th>Budget</th></tr></thead><tbody><tr><td>Cold Start</td><td>&lt; 300 ms</td></tr><tr><td>RSS</td><td>&lt; 70 MB</td></tr></tbody></table>
</body>
</html>
""".encode("utf-8")

    ch4 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>Chapter 4: Verification</h1>
  <p>Final chapter reached cleanly via TOC or keyboard navigation.</p>
</body>
</html>
""".encode("utf-8")

    _write_deterministic_epub(
        path,
        [
            ("META-INF/container.xml", CONTAINER_XML),
            ("OEBPS/content.opf", opf),
            ("OEBPS/nav.xhtml", nav),
            ("OEBPS/toc.ncx", ncx),
            ("OEBPS/images/cover.png", _sample_cover_png()),
            ("OEBPS/text/ch1.xhtml", ch1),
            ("OEBPS/text/ch2.xhtml", ch2),
            ("OEBPS/text/ch3.xhtml", ch3),
            ("OEBPS/text/ch4.xhtml", ch4),
        ],
    )


def _build_malicious_xss(path: Path) -> None:
    opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">omniview-qa-xss-1</dc:identifier>
    <dc:title>XSS &amp; Zip-Slip Security Probe</dc:title>
    <dc:creator>Security QA</dc:creator>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/></spine>
</package>
""".encode("utf-8")

    ch1 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>Safe Heading Remains Visible</h1>
  <script>alert(1)</script>
  <img src="x" onerror="alert(2)" alt="xss"/>
  <iframe src="https://evil.example/frame"></iframe>
  <a href="javascript:alert(3)">Malicious Link</a>
  <img src="https://tracker.example/pixel.gif" alt="tracker"/>
  <img src="../../etc/passwd" alt="zipslip"/>
  <p>Normal sanitized paragraph content must still appear cleanly.</p>
</body>
</html>
""".encode("utf-8")

    _write_deterministic_epub(
        path,
        [
            ("META-INF/container.xml", CONTAINER_XML),
            ("OEBPS/content.opf", opf),
            ("OEBPS/ch1.xhtml", ch1),
        ],
    )


def _build_vertical_ruby_cjk(path: Path) -> None:
    opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">omniview-qa-vertical-1</dc:identifier>
    <dc:title>縱書注音測試集</dc:title>
    <dc:creator>東亞排版組</dc:creator>
    <dc:language>ja</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="v1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="v2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine page-progression-direction="rtl">
    <itemref idref="ch1"/>
    <itemref idref="ch2"/>
  </spine>
</package>
""".encode("utf-8")

    nav = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body><nav epub:type="toc"><ol>
  <li><a href="v1.xhtml">第一幕・漢字とルビ</a></li>
  <li><a href="v2.xhtml">第二幕・繁體注音</a></li>
</ol></nav></body>
</html>
""".encode("utf-8")

    v1 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>第一幕・漢字とルビ</h1>
  <p><ruby>日本語<rt>にほんご</rt></ruby>の<ruby>縦書<rt>たてが</rt></ruby>きと<ruby>漢字<rt>かんじ</rt></ruby>表示を確認します。</p>
  <p><ruby>電子書籍<rt>でんししょせき</rt></ruby>の読みやすさを重視します。</p>
</body>
</html>
""".encode("utf-8")

    v2 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<body>
  <h1>第二幕・繁體注音</h1>
  <p>繁體中文直排與<ruby>閱讀<rt>ㄩㄝˋ ㄉㄨˊ</rt></ruby>標音測試段落。</p>
</body>
</html>
""".encode("utf-8")

    _write_deterministic_epub(
        path,
        [
            ("META-INF/container.xml", CONTAINER_XML),
            ("OEBPS/content.opf", opf),
            ("OEBPS/nav.xhtml", nav),
            ("OEBPS/v1.xhtml", v1),
            ("OEBPS/v2.xhtml", v2),
        ],
    )


def _idpf_obfuscate_font(uid: str, raw: bytes) -> bytes:
    stripped = "".join(uid.split()).encode("utf-8")
    key = hashlib.sha1(stripped).digest()
    out = bytearray(raw)
    for i in range(min(1040, len(out))):
        out[i] ^= key[i % len(key)]
    return bytes(out)


def _build_oreilly_style_rich(path: Path) -> None:
    uid = "urn:uuid:9781098117603-omniview-rich"
    opf = f"""<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="uid">{uid}</dc:identifier>
    <dc:title>Systems Design with Rich CSS &amp; SVG</dc:title>
    <dc:creator>Ada Lovelace</dc:creator>
    <dc:creator>Grace Hopper</dc:creator>
    <dc:publisher>O'Reilly Technical QA</dc:publisher>
    <dc:language>en</dc:language>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover-img" href="images/cover.png" media-type="image/png" properties="cover-image"/>
    <item id="style-main" href="styles/book.css" media-type="text/css"/>
    <item id="font-serif" href="fonts/book.woff2" media-type="font/woff2"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine page-progression-direction="ltr">
    <itemref idref="ch1"/>
  </spine>
</package>
""".encode("utf-8")

    encryption_xml = """<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
            xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/>
    <enc:CipherData>
      <enc:CipherReference URI="OEBPS/fonts/book.woff2"/>
    </enc:CipherData>
  </enc:EncryptedData>
</encryption>
""".encode("utf-8")

    nav = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<body>
  <nav epub:type="toc landmarks">
    <ol>
      <li><span>Part I · Foundations</span>
        <ol>
          <li><a href="text/ch1.xhtml"><span>Ch</span>apter 1: Rich Formatting</a></li>
        </ol>
      </li>
    </ol>
  </nav>
</body>
</html>
""".encode("utf-8")

    book_css = """
@import url("https://tracker.example/external.css");
@font-face {
  font-family: "QAEditorial";
  src: url("../fonts/book.woff2") format("woff2");
}
body {
  background-color: #ffffff;
  color: #000000;
  font-family: "QAEditorial", Georgia, serif;
}
.callout {
  border-left: 4px solid #2563eb;
  background-color: #eff6ff;
  padding: 0.75rem 1rem;
}
pre.programlisting {
  font-family: monospace;
  background-color: #f8fafc;
}
""".encode("utf-8")

    ch1 = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
</head>
<body>
  <h1 class="chapter-title">Chapter 1: Rich Formatting</h1>
  <div class="callout"><p>O'Reilly-style callout box preserved cleanly.</p></div>
  <pre class="programlisting">fn zero_copy_slice() -&gt; bool { true }</pre>
  <svg viewBox="0 0 120 60" width="120" height="60">
    <rect x="4" y="4" width="112" height="52" fill="#e2e8f0" stroke="#334155"/>
    <text x="16" y="34">VFS Core</text>
  </svg>
</body>
</html>
""".encode("utf-8")

    plain_woff2_stub = b"wOF2" + b"\x00\x01\x00\x00" + b"OMNIVIEW-QA-FONT-PAYLOAD" * 8
    obf_font = _idpf_obfuscate_font(uid, plain_woff2_stub)

    _write_deterministic_epub(
        path,
        [
            ("META-INF/container.xml", CONTAINER_XML),
            ("META-INF/encryption.xml", encryption_xml),
            ("OEBPS/content.opf", opf),
            ("OEBPS/nav.xhtml", nav),
            ("OEBPS/images/cover.png", _sample_cover_png()),
            ("OEBPS/styles/book.css", book_css),
            ("OEBPS/fonts/book.woff2", obf_font),
            ("OEBPS/text/ch1.xhtml", ch1),
        ],
    )


def generate_epub_suite(out_dir: Path, profile: str, seed: int) -> list[dict]:
    _ = (profile, seed)
    epub_dir = out_dir / "epubs"
    epub_dir.mkdir(parents=True, exist_ok=True)
    records: list[dict] = []

    builders = [
        ("standard_multichapter.epub", _build_standard_multichapter),
        ("malicious_xss.epub", _build_malicious_xss),
        ("vertical_ruby_cjk.epub", _build_vertical_ruby_cjk),
        ("oreilly_style_rich.epub", _build_oreilly_style_rich),
    ]
    for name, fn in builders:
        target = epub_dir / name
        fn(target)
        records.append(
            {
                "file": f"epubs/{name}",
                "format": "epub",
                "bytes": target.stat().st_size,
                "sha256": _sha256_file(target),
            }
        )

    corrupted = epub_dir / "corrupted.epub"
    corrupted.write_bytes(b"PK\x03\x04corrupted-epub-truncated-payload")
    records.append(
        {
            "file": "epubs/corrupted.epub",
            "format": "epub",
            "bytes": corrupted.stat().st_size,
            "sha256": _sha256_file(corrupted),
        }
    )

    return records

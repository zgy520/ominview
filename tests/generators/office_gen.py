"""Deterministic pure-stdlib QA Office (XLSX, DOCX, PPTX, legacy & corrupted) generator for OmniView Slice 5."""

from __future__ import annotations

import hashlib
import struct
import zipfile
import zlib
from pathlib import Path
from xml.sax.saxutils import escape

FIXED_ZIP_DT = (2026, 1, 1, 0, 0, 0)


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _make_png_16x16(r: int, g: int, b: int) -> bytes:
    """Builds a minimal valid 16x16 RGB PNG using pure stdlib."""
    width, height = 16, 16
    row = b"\x00" + bytes([r, g, b]) * width
    raw = row * height

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(raw, level=6)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def _write_deterministic_zip(target: Path, entries: list[tuple[str, bytes]]) -> None:
    with zipfile.ZipFile(target, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for arcname, payload in entries:
            zi = zipfile.ZipInfo(filename=arcname, date_time=FIXED_ZIP_DT)
            zi.compress_type = zipfile.ZIP_DEFLATED
            zi.external_attr = 0o644 << 16
            zf.writestr(zi, payload)


def _col_letter(col_idx_zero_based: int) -> str:
    return chr(ord("A") + col_idx_zero_based)


def _sheet_xml_from_rows(rows: list[list[str | int | float]]) -> bytes:
    parts = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
    ]
    for r_idx, row in enumerate(rows, start=1):
        parts.append(f'<row r="{r_idx}">')
        for c_idx, val in enumerate(row):
            ref = f"{_col_letter(c_idx)}{r_idx}"
            if isinstance(val, (int, float)):
                parts.append(f'<c r="{ref}"><v>{val}</v></c>')
            else:
                parts.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(str(val))}</t></is></c>')
        parts.append("</row>")
    parts.append("</sheetData></worksheet>")
    return "".join(parts).encode("utf-8")


def _build_xlsx(target: Path, sheets: list[tuple[str, bytes]]) -> None:
    content_types = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    ]
    workbook_sheets = []
    wb_rels = []
    entries: list[tuple[str, bytes]] = [
        (
            "_rels/.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
                "</Relationships>"
            ).encode("utf-8"),
        )
    ]

    for idx, (name, xml_bytes) in enumerate(sheets, start=1):
        part = f"/xl/worksheets/sheet{idx}.xml"
        content_types.append(
            f'<Override PartName="{part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        )
        workbook_sheets.append(f'<sheet name="{escape(name)}" sheetId="{idx}" r:id="rId{idx}"/>')
        wb_rels.append(
            f'<Relationship Id="rId{idx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet{idx}.xml"/>'
        )
        entries.append((f"xl/worksheets/sheet{idx}.xml", xml_bytes))

    content_types.append("</Types>")
    entries.append(("[Content_Types].xml", "".join(content_types).encode("utf-8")))
    entries.append(
        (
            "xl/workbook.xml",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                f'<sheets>{"".join(workbook_sheets)}</sheets>'
                "</workbook>"
            ).encode("utf-8"),
        )
    )
    entries.append(
        (
            "xl/_rels/workbook.xml.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                f'{"".join(wb_rels)}'
                "</Relationships>"
            ).encode("utf-8"),
        )
    )
    _write_deterministic_zip(target, entries)


def _build_large_100k_xlsx(target: Path) -> None:
    row_count = 100_000
    lines = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n',
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>\n',
        '<row r="1"><c r="A1" t="inlineStr"><is><t>RowID</t></is></c><c r="B1" t="inlineStr"><is><t>Code</t></is></c><c r="C1" t="inlineStr"><is><t>Amount</t></is></c><c r="D1" t="inlineStr"><is><t>Score</t></is></c><c r="E1" t="inlineStr"><is><t>Region</t></is></c><c r="F1" t="inlineStr"><is><t>Status</t></is></c></row>\n',
    ]
    regions = ("APAC", "EMEA", "AMER", "CN")
    statuses = ("OK", "WARN", "HOLD")
    for r in range(2, row_count + 1):
        reg = regions[r % 4]
        st = statuses[r % 3]
        lines.append(
            f'<row r="{r}"><c r="A{r}"><v>{r - 1}</v></c>'
            f'<c r="B{r}" t="inlineStr"><is><t>ITEM-{r:06d}</t></is></c>'
            f'<c r="C{r}"><v>{(r * 17) % 10000}</v></c>'
            f'<c r="D{r}"><v>{((r * 7) % 1000) / 10.0:.1f}</v></c>'
            f'<c r="E{r}" t="inlineStr"><is><t>{reg}</t></is></c>'
            f'<c r="F{r}" t="inlineStr"><is><t>{st}</t></is></c></row>\n'
        )
    lines.append("</sheetData></worksheet>")
    sheet_bytes = "".join(lines).encode("utf-8")
    _build_xlsx(target, [("Bench100K", sheet_bytes)])


def _build_sample_docx(target: Path) -> None:
    png_bytes = _make_png_16x16(36, 128, 224)
    doc_xml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>OmniView Office Preview Overview</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:jc w:val="left"/></w:pPr>
      <w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Bold </w:t></w:r>
      <w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">Italic </w:t></w:r>
      <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">Underline </w:t></w:r>
      <w:r><w:t>and sanitized text &lt;script&gt;alert(1)&lt;/script&gt;</w:t></w:r>
      <w:hyperlink r:id="rIdBadLink"><w:r><w:t>UnsafeLink</w:t></w:r></w:hyperlink>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Bullet Points &amp; Embedded Media</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>
      <w:r><w:t>First list item with CJK: 中文排版支持</w:t></w:r>
    </w:p>
    <w:p>
      <w:r>
        <w:drawing>
          <wp:inline>
            <a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:blipFill><a:blip r:embed="rIdImg1"/></pic:blipFill>
            </pic:pic></a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Metric</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Target</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Cold Start</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>&lt; 300 ms</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>
""".encode("utf-8")

    entries = [
        (
            "[Content_Types].xml",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                '<Default Extension="png" ContentType="image/png"/>'
                '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
                "</Types>"
            ).encode("utf-8"),
        ),
        (
            "_rels/.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
                "</Relationships>"
            ).encode("utf-8"),
        ),
        ("word/document.xml", doc_xml),
        (
            "word/_rels/document.xml.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/sample.png"/>'
                '<Relationship Id="rIdBadLink" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="javascript:alert(1)" TargetMode="External"/>'
                "</Relationships>"
            ).encode("utf-8"),
        ),
        ("word/media/sample.png", png_bytes),
    ]
    _write_deterministic_zip(target, entries)


def _build_sample_pptx(target: Path) -> None:
    png_bytes = _make_png_16x16(220, 88, 64)
    slide1 = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
       xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:txBody>
          <a:p><a:r><a:t>OmniView Architecture Deck</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Body"/><p:nvPr><p:ph type="body"/></p:nvPr></p:nvSpPr>
        <p:txBody>
          <a:p><a:r><a:t>Zero-copy asset streaming protocol</a:t></a:r></a:p>
          <a:p><a:r><a:t>Canvas virtualized spreadsheets</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:pic>
        <p:blipFill><a:blip r:embed="rIdSlideImg1"/></p:blipFill>
      </p:pic>
    </p:spTree>
  </p:cSld>
</p:sld>
""".encode("utf-8")

    slide2 = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
       xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title2"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:txBody>
          <a:p><a:r><a:t>Slide 2 - Bilingual CJK &amp; EN Summary</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:nvPr/></p:nvSpPr>
        <p:txBody>
          <a:p><a:r><a:t>支持左右方向键切换幻灯片</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:sld>
""".encode("utf-8")

    entries = [
        (
            "[Content_Types].xml",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                '<Default Extension="png" ContentType="image/png"/>'
                '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
                '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
                '<Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>'
                "</Types>"
            ).encode("utf-8"),
        ),
        (
            "_rels/.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'
                "</Relationships>"
            ).encode("utf-8"),
        ),
        (
            "ppt/presentation.xml",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
                'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                '<p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst>'
                '<p:sldSz cx="12192000" cy="6858000"/>'
                "</p:presentation>"
            ).encode("utf-8"),
        ),
        (
            "ppt/_rels/presentation.xml.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>'
                '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/>'
                "</Relationships>"
            ).encode("utf-8"),
        ),
        ("ppt/slides/slide1.xml", slide1),
        (
            "ppt/slides/_rels/slide1.xml.rels",
            (
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                '<Relationship Id="rIdSlideImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/banner.png"/>'
                "</Relationships>"
            ).encode("utf-8"),
        ),
        ("ppt/slides/slide2.xml", slide2),
        ("ppt/media/banner.png", png_bytes),
    ]
    _write_deterministic_zip(target, entries)


def generate_office_suite(out_dir: Path, profile: str, seed: int) -> list[dict]:
    _ = seed
    office_dir = out_dir / "offices"
    office_dir.mkdir(parents=True, exist_ok=True)
    records: list[dict] = []

    def record(name: str) -> None:
        p = office_dir / name
        records.append(
            {
                "file": f"offices/{name}",
                "format": p.suffix.lstrip("."),
                "bytes": p.stat().st_size,
                "sha256": _sha256_file(p),
            }
        )

    _build_xlsx(
        office_dir / "workbook_sample.xlsx",
        [
            (
                "Summary",
                _sheet_xml_from_rows(
                    [
                        ["Category", "Title", "Count", "Ratio"],
                        ["Finance", "财务概览", 1280, 0.96],
                        ["Engineering", "LatencyTargetMs", 200, 1.0],
                    ]
                ),
            ),
            (
                "Metrics",
                _sheet_xml_from_rows(
                    [
                        ["Metric", "Value"],
                        ["ColdStartMs", 180],
                        ["RSS_MB", 52.5],
                    ]
                ),
            ),
        ],
    )
    record("workbook_sample.xlsx")

    _build_sample_docx(office_dir / "document_sample.docx")
    record("document_sample.docx")

    _build_sample_pptx(office_dir / "slides_sample.pptx")
    record("slides_sample.pptx")

    (office_dir / "corrupted.xlsx").write_bytes(b"PK\x03\x04CORRUPT-XLSX-TRUNCATED")
    record("corrupted.xlsx")

    (office_dir / "corrupted.docx").write_bytes(b"NOT-A-VALID-DOCX-ARCHIVE")
    record("corrupted.docx")

    (office_dir / "legacy_sample.doc").write_bytes(
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\x00" * 504
    )
    record("legacy_sample.doc")

    if profile == "bench":
        _build_large_100k_xlsx(office_dir / "large_100k.xlsx")
        record("large_100k.xlsx")

    return records

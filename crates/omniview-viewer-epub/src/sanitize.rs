use crate::archive::{decode_text_bytes, resolve_relative_archive_path, EpubArchive};
pub use crate::cfi::{
    format_epub_cfi, format_epub_cfi_offset, parse_epub_cfi, parse_epub_cfi_full,
};
use crate::css::{sanitize_and_scope_css_with_imports, sanitize_inline_style};
use ammonia::{Builder, UrlRelative};
use std::borrow::Cow;
use std::collections::HashSet;

const RES_PREFIX: &str = "omniview-epub://res/";

#[derive(Debug, Clone)]
pub struct ProcessedChapter {
    pub html: String,
    pub css: String,
    pub viewport: Option<[u32; 2]>,
}

fn has_scheme_or_protocol_rel(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.starts_with("//") {
        return true;
    }
    if let Some(colon) = trimmed.find(':') {
        let before = &trimmed[..colon];
        if !before.contains('/') && !before.contains('#') && !before.contains('?') {
            return true;
        }
    }
    false
}

/// Processes a full chapter XHTML document: extracts & sanitizes linked `<link rel="stylesheet">`
/// and `<style>` CSS into scoped `.ov-epub-publisher` rules, extracts fixed-layout viewport
/// dimensions if declared, and sanitizes body HTML/SVG/MathML.
pub fn process_chapter_xhtml(
    raw_xhtml: &str,
    chapter_path: &str,
    archive: &EpubArchive,
) -> ProcessedChapter {
    let css = extract_and_sanitize_chapter_css(raw_xhtml, chapter_path, archive);
    let viewport = extract_viewport_dimensions(raw_xhtml);
    let html = sanitize_chapter_html(raw_xhtml, chapter_path);
    ProcessedChapter {
        html,
        css,
        viewport,
    }
}

/// Extracts fixed-layout `<meta name="viewport" content="width=..., height=...">` dimensions.
pub fn extract_viewport_dimensions(raw_xhtml: &str) -> Option<[u32; 2]> {
    let lower = raw_xhtml.to_ascii_lowercase();
    let head_slice = if let Some(h_start) = lower.find("<head") {
        let end = lower[h_start..]
            .find("</head>")
            .map(|e| h_start + e)
            .unwrap_or(raw_xhtml.len().min(h_start + 8192));
        &raw_xhtml[h_start..end]
    } else {
        let end = lower.find("<body").unwrap_or(raw_xhtml.len().min(8192));
        &raw_xhtml[..end]
    };

    for tag in scan_tags(head_slice, "meta") {
        let name = extract_attr(tag, "name").unwrap_or_default();
        if !name.eq_ignore_ascii_case("viewport") {
            continue;
        }
        let Some(content) = extract_attr(tag, "content") else {
            continue;
        };
        let mut width: Option<u32> = None;
        let mut height: Option<u32> = None;
        for part in content.split([',', ';']) {
            let Some((k_raw, v_raw)) = part.split_once('=') else {
                continue;
            };
            let k = k_raw.trim().to_ascii_lowercase();
            let v_str = v_raw.trim().trim_end_matches("px").trim();
            if let Ok(num) = v_str.parse::<f32>() {
                if num.is_finite() && (50.0..=10_000.0).contains(&num) {
                    let rounded = num.round() as u32;
                    if k == "width" {
                        width = Some(rounded);
                    } else if k == "height" {
                        height = Some(rounded);
                    }
                }
            }
        }
        if let (Some(w), Some(h)) = (width, height) {
            return Some([w, h]);
        }
    }
    None
}

fn extract_and_sanitize_chapter_css(
    raw_xhtml: &str,
    chapter_path: &str,
    archive: &EpubArchive,
) -> String {
    let mut combined = String::new();
    let lower = raw_xhtml.to_ascii_lowercase();

    // 1. Linked stylesheets (<link rel="stylesheet" href="...">) in <head>
    let head_slice = if let Some(h_start) = lower.find("<head") {
        let end = lower[h_start..]
            .find("</head>")
            .map(|e| h_start + e)
            .unwrap_or(raw_xhtml.len());
        &raw_xhtml[h_start..end]
    } else {
        let end = lower.find("<body").unwrap_or(raw_xhtml.len().min(8192));
        &raw_xhtml[..end]
    };

    let resolver = |path: &str| -> Option<String> {
        archive
            .read_entry_arc(path)
            .ok()
            .map(|bytes| decode_text_bytes(&bytes))
    };

    let mut seen_css = HashSet::new();
    for tag in scan_tags(head_slice, "link") {
        let rel = extract_attr(tag, "rel").unwrap_or_default();
        let type_attr = extract_attr(tag, "type").unwrap_or_default();
        let is_stylesheet = rel
            .split_whitespace()
            .any(|r| r.eq_ignore_ascii_case("stylesheet"))
            || type_attr.eq_ignore_ascii_case("text/css");
        if !is_stylesheet {
            continue;
        }
        let Some(href) = extract_attr(tag, "href") else {
            continue;
        };
        if has_scheme_or_protocol_rel(&href) {
            continue;
        }
        let Some(resolved) = resolve_relative_archive_path(chapter_path, &href) else {
            continue;
        };
        if !seen_css.insert(resolved.to_ascii_lowercase()) {
            continue;
        }
        if let Ok(css_bytes) = archive.read_entry_arc(&resolved) {
            let css_text = decode_text_bytes(&css_bytes);
            let scoped = sanitize_and_scope_css_with_imports(&css_text, &resolved, Some(&resolver));
            if !scoped.trim().is_empty() {
                combined.push_str(&scoped);
            }
        }
    }

    // 2. Inline <style>...</style> blocks
    let mut cursor = 0usize;
    while let Some(rel_open) = lower[cursor..].find("<style") {
        let abs_open = cursor + rel_open;
        let Some(gt_rel) = lower[abs_open..].find('>') else {
            break;
        };
        let content_start = abs_open + gt_rel + 1;
        let Some(close_rel) = lower[content_start..].find("</style>") else {
            break;
        };
        let style_raw = &raw_xhtml[content_start..content_start + close_rel];
        let scoped = sanitize_and_scope_css_with_imports(style_raw, chapter_path, Some(&resolver));
        if !scoped.trim().is_empty() {
            combined.push_str(&scoped);
        }
        cursor = content_start + close_rel + "</style>".len();
    }

    combined
}

fn scan_tags<'a>(html: &'a str, tag_name: &str) -> Vec<&'a str> {
    let mut tags = Vec::new();
    let lower = html.to_ascii_lowercase();
    let needle = format!("<{}", tag_name.to_ascii_lowercase());
    let mut cursor = 0usize;
    while let Some(rel) = lower[cursor..].find(&needle) {
        let start = cursor + rel;
        let after = start + needle.len();
        let next_b = html.as_bytes().get(after).copied();
        if !matches!(next_b, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
            cursor = after;
            continue;
        }
        if let Some(gt_rel) = html[after..].find('>') {
            let end = after + gt_rel + 1;
            tags.push(&html[start..end]);
            cursor = end;
        } else {
            break;
        }
    }
    tags
}

fn extract_attr(tag: &str, attr_name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let needle = attr_name.to_ascii_lowercase();
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(&needle) {
        let idx = search_from + rel;
        let prev = idx
            .checked_sub(1)
            .and_then(|p| lower.as_bytes().get(p).copied());
        if !matches!(prev, Some(b' ' | b'\t' | b'\r' | b'\n')) {
            search_from = idx + needle.len();
            continue;
        }
        let rest = tag[idx + needle.len()..].trim_start();
        let Some(after_eq) = rest.strip_prefix('=') else {
            search_from = idx + needle.len();
            continue;
        };
        let after_eq = after_eq.trim_start();
        if let Some(quote) = after_eq.chars().next().filter(|c| *c == '"' || *c == '\'') {
            let inner = &after_eq[1..];
            if let Some(end) = inner.find(quote) {
                return Some(inner[..end].replace("&amp;", "&"));
            }
        } else {
            let end = after_eq
                .find(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
                .unwrap_or(after_eq.len());
            return Some(after_eq[..end].replace("&amp;", "&"));
        }
        break;
    }
    None
}

/// MathML Core elements allowed inside EPUB chapters (`annotation-xml` is excluded
/// because it can embed arbitrary HTML).
const MATHML_TAGS: &[&str] = &[
    "math",
    "semantics",
    "annotation",
    "mrow",
    "mi",
    "mn",
    "mo",
    "ms",
    "mtext",
    "mspace",
    "msub",
    "msup",
    "msubsup",
    "munder",
    "mover",
    "munderover",
    "mmultiscripts",
    "mprescripts",
    "none",
    "mfrac",
    "msqrt",
    "mroot",
    "mstyle",
    "mpadded",
    "mphantom",
    "menclose",
    "merror",
    "mtable",
    "mtr",
    "mtd",
];

const MATHML_ATTRIBUTES: &[&str] = &[
    "xmlns",
    "display",
    "displaystyle",
    "scriptlevel",
    "mathvariant",
    "mathcolor",
    "mathbackground",
    "mathsize",
    "stretchy",
    "symmetric",
    "largeop",
    "movablelimits",
    "accent",
    "accentunder",
    "lspace",
    "rspace",
    "minsize",
    "maxsize",
    "form",
    "fence",
    "separator",
    "linethickness",
    "width",
    "height",
    "depth",
    "voffset",
    "notation",
    "columnspan",
    "rowspan",
    "columnalign",
    "rowalign",
    "encoding",
];

/// Sanitizes chapter XHTML strictly via `ammonia`, blocks all scripts/event handlers and
/// external tracking images, preserves safe semantics/CSS classes/inline styles/SVG/MathML,
/// rewrites internal links/assets, and annotates blocks for CFI.
pub fn sanitize_chapter_html(raw_xhtml: &str, chapter_path: &str) -> String {
    let body = extract_body_inner(raw_xhtml);
    let mut builder = Builder::default();

    builder.add_tags([
        "ruby",
        "rt",
        "rp",
        "rb",
        "rtc",
        "section",
        "article",
        "header",
        "footer",
        "aside",
        "nav",
        "figure",
        "figcaption",
        "main",
        "mark",
        "time",
        // Safe inline SVG subset for diagrams, callouts & cover wrappers
        "svg",
        "g",
        "path",
        "rect",
        "circle",
        "ellipse",
        "line",
        "polyline",
        "polygon",
        "text",
        "tspan",
        "defs",
        "use",
        "image",
        "symbol",
        "desc",
        "title",
        "lineargradient",
        "linearGradient",
        "radialgradient",
        "radialGradient",
        "stop",
        "clippath",
        "clipPath",
        "marker",
        "pattern",
        "mask",
        // HTML5 archive-internal audio/video playback (no autoplay, no external URLs)
        "audio",
        "video",
        "source",
        "track",
    ]);
    builder.add_tags(MATHML_TAGS.iter().copied());

    builder.add_generic_attributes([
        "id",
        "class",
        "style",
        "lang",
        "dir",
        "title",
        "role",
        "epub:type",
        "data-ov-block",
    ]);

    for &tag in MATHML_TAGS {
        builder.add_tag_attributes(tag, MATHML_ATTRIBUTES.iter().copied());
    }

    builder.add_tag_attributes(
        "svg",
        [
            "viewbox",
            "viewBox",
            "width",
            "height",
            "preserveaspectratio",
            "preserveAspectRatio",
            "xmlns",
        ],
    );
    builder.add_tag_attributes(
        "image",
        [
            "href",
            "xlink:href",
            "x",
            "y",
            "width",
            "height",
            "preserveaspectratio",
            "preserveAspectRatio",
            "opacity",
        ],
    );
    builder.add_tag_attributes("use", ["href", "xlink:href", "x", "y", "width", "height"]);
    builder.add_tag_attributes(
        "path",
        [
            "d",
            "fill",
            "fill-opacity",
            "fill-rule",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "stroke-dashoffset",
            "stroke-opacity",
            "stroke-linecap",
            "stroke-linejoin",
            "opacity",
            "marker-start",
            "marker-mid",
            "marker-end",
            "clip-path",
            "mask",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "rect",
        [
            "x",
            "y",
            "rx",
            "ry",
            "width",
            "height",
            "fill",
            "fill-opacity",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "stroke-opacity",
            "opacity",
            "clip-path",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "circle",
        [
            "cx",
            "cy",
            "r",
            "fill",
            "fill-opacity",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "opacity",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "ellipse",
        [
            "cx",
            "cy",
            "rx",
            "ry",
            "fill",
            "fill-opacity",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "opacity",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "line",
        [
            "x1",
            "y1",
            "x2",
            "y2",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "stroke-dashoffset",
            "stroke-linecap",
            "stroke-opacity",
            "opacity",
            "marker-start",
            "marker-mid",
            "marker-end",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "polyline",
        [
            "points",
            "fill",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "opacity",
            "marker-start",
            "marker-mid",
            "marker-end",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "polygon",
        [
            "points",
            "fill",
            "fill-opacity",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "opacity",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "g",
        [
            "fill",
            "fill-opacity",
            "stroke",
            "stroke-width",
            "stroke-dasharray",
            "opacity",
            "clip-path",
            "mask",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "text",
        [
            "x",
            "y",
            "dx",
            "dy",
            "text-anchor",
            "dominant-baseline",
            "alignment-baseline",
            "fill",
            "opacity",
            "font-size",
            "font-family",
            "font-weight",
            "font-style",
            "text-decoration",
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "tspan",
        [
            "x",
            "y",
            "dx",
            "dy",
            "fill",
            "font-size",
            "font-weight",
            "font-style",
        ],
    );
    builder.add_tag_attributes(
        "symbol",
        [
            "viewbox",
            "viewBox",
            "preserveaspectratio",
            "preserveAspectRatio",
        ],
    );
    builder.add_tag_attributes(
        "linearGradient",
        [
            "x1",
            "y1",
            "x2",
            "y2",
            "gradientunits",
            "gradientUnits",
            "gradienttransform",
            "gradientTransform",
            "spreadmethod",
            "spreadMethod",
        ],
    );
    builder.add_tag_attributes(
        "radialGradient",
        [
            "cx",
            "cy",
            "r",
            "fx",
            "fy",
            "gradientunits",
            "gradientUnits",
            "gradienttransform",
            "gradientTransform",
            "spreadmethod",
            "spreadMethod",
        ],
    );
    builder.add_tag_attributes("stop", ["offset", "stop-color", "stop-opacity"]);
    builder.add_tag_attributes("clipPath", ["clippathunits", "clipPathUnits", "transform"]);
    builder.add_tag_attributes(
        "mask",
        ["maskunits", "maskUnits", "x", "y", "width", "height"],
    );
    builder.add_tag_attributes(
        "pattern",
        [
            "x",
            "y",
            "width",
            "height",
            "patternunits",
            "patternUnits",
            "patterntransform",
            "patternTransform",
            "viewbox",
            "viewBox",
        ],
    );
    builder.add_tag_attributes(
        "marker",
        [
            "viewbox",
            "viewBox",
            "refx",
            "refX",
            "refy",
            "refY",
            "markerwidth",
            "markerWidth",
            "markerheight",
            "markerHeight",
            "markerunits",
            "markerUnits",
            "orient",
            "preserveaspectratio",
            "preserveAspectRatio",
        ],
    );

    builder.add_tag_attributes("img", ["decoding"]);
    builder.add_tag_attributes("audio", ["controls", "preload", "loop", "muted", "src"]);
    builder.add_tag_attributes(
        "video",
        [
            "controls",
            "preload",
            "loop",
            "muted",
            "poster",
            "width",
            "height",
            "src",
            "playsinline",
        ],
    );
    builder.add_tag_attributes("source", ["src", "type"]);
    builder.add_tag_attributes("track", ["src", "kind", "srclang", "label", "default"]);

    let mut schemes = HashSet::new();
    for s in ["omniview-epub", "http", "https", "mailto"] {
        schemes.insert(s);
    }
    builder.url_schemes(schemes);
    builder.link_rel(Some("noopener noreferrer"));
    builder.url_relative(UrlRelative::PassThrough);

    let base_path = chapter_path.to_string();
    builder.attribute_filter(move |element, attribute, value| {
        if attribute == "style" {
            return sanitize_inline_style(value, &base_path).map(Cow::Owned);
        }
        if matches!(
            attribute,
            "fill" | "stroke" | "clip-path" | "mask" | "marker-start" | "marker-mid" | "marker-end"
        ) {
            let trimmed = value.trim();
            let lower = trimmed.to_ascii_lowercase();
            if lower.contains("url(") && !is_local_fragment_url_only(&lower) {
                return None;
            }
            return Some(Cow::Borrowed(value));
        }
        if (element == "img" && attribute == "src")
            || (element == "image" && (attribute == "href" || attribute == "xlink:href"))
            || ((element == "audio"
                || element == "video"
                || element == "source"
                || element == "track")
                && attribute == "src")
            || (element == "video" && attribute == "poster")
        {
            let trimmed = value.trim();
            if trimmed.is_empty() || has_scheme_or_protocol_rel(trimmed) {
                return None;
            }
            let path_part = trimmed.split(['#', '?']).next().unwrap_or("");
            let resolved = resolve_relative_archive_path(&base_path, path_part)?;
            return Some(Cow::Owned(format!("{RES_PREFIX}{resolved}")));
        }
        if element == "use" && (attribute == "href" || attribute == "xlink:href") {
            let trimmed = value.trim();
            return trimmed.starts_with('#').then_some(Cow::Borrowed(trimmed));
        }
        if element == "a" && attribute == "href" {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return None;
            }
            if trimmed.starts_with('#') {
                return Some(Cow::Borrowed(trimmed));
            }
            let lower = trimmed.to_ascii_lowercase();
            if lower.starts_with("http://")
                || lower.starts_with("https://")
                || lower.starts_with("mailto:")
            {
                return Some(Cow::Borrowed(trimmed));
            }
            if has_scheme_or_protocol_rel(trimmed) {
                return None;
            }
            let (path_part, frag_part) = match trimmed.split_once('#') {
                Some((p, f)) => (p, Some(f)),
                None => (trimmed, None),
            };
            let resolved = resolve_relative_archive_path(&base_path, path_part)?;
            let link = match frag_part {
                Some(frag) if !frag.is_empty() => format!("#ov-epub-link:{resolved}#{frag}"),
                _ => format!("#ov-epub-link:{resolved}"),
            };
            return Some(Cow::Owned(link));
        }
        Some(Cow::Borrowed(value))
    });

    let sanitized = builder.clean(body).to_string();
    let with_async_img = inject_img_async_decoding(&sanitized);
    annotate_blocks_for_cfi(&with_async_img)
}

fn inject_img_async_decoding(html: &str) -> String {
    if !html.contains("<img") {
        return html.to_string();
    }
    let mut out = String::with_capacity(html.len() + 64);
    let mut cursor = 0usize;
    while let Some(rel) = html[cursor..].find("<img") {
        let start = cursor + rel;
        let after = start + 4;
        let next_b = html.as_bytes().get(after).copied();
        if !matches!(next_b, Some(b' ' | b'\t' | b'\r' | b'\n' | b'>' | b'/')) {
            out.push_str(&html[cursor..after]);
            cursor = after;
            continue;
        }
        let Some(gt_rel) = html[after..].find('>') else {
            break;
        };
        let tag_end = after + gt_rel + 1;
        let tag_slice = &html[start..tag_end];
        out.push_str(&html[cursor..start]);
        if tag_slice.to_ascii_lowercase().contains("decoding=") {
            out.push_str(tag_slice);
        } else {
            out.push_str("<img decoding=\"async\"");
            out.push_str(&html[after..tag_end]);
        }
        cursor = tag_end;
    }
    out.push_str(&html[cursor..]);
    out
}

fn is_local_fragment_url_only(lower_val: &str) -> bool {
    let mut cursor = 0usize;
    let mut found = false;
    while let Some(rel) = lower_val[cursor..].find("url(") {
        let after = cursor + rel + 4;
        let Some(close_rel) = lower_val[after..].find(')') else {
            return false;
        };
        let inner = lower_val[after..after + close_rel]
            .trim()
            .trim_matches(|c| c == '"' || c == '\'')
            .trim();
        if !inner.starts_with('#') || inner.len() <= 1 {
            return false;
        }
        found = true;
        cursor = after + close_rel + 1;
    }
    found
}

fn extract_body_inner(raw: &str) -> &str {
    let lower = raw.to_ascii_lowercase();
    if let Some(body_open) = lower.find("<body") {
        if let Some(gt_rel) = lower[body_open..].find('>') {
            let start = body_open + gt_rel + 1;
            if let Some(close_rel) = lower[start..].rfind("</body>") {
                return &raw[start..start + close_rel];
            }
            return &raw[start..];
        }
    }
    raw
}

fn annotate_blocks_for_cfi(html: &str) -> String {
    const BLOCK_PREFIXES: &[&str] = &[
        "<p",
        "<h1",
        "<h2",
        "<h3",
        "<h4",
        "<h5",
        "<h6",
        "<blockquote",
        "<pre",
        "<figure",
        "<table",
        "<li",
    ];
    let mut out = String::with_capacity(html.len() + 256);
    let mut cursor = 0usize;
    let mut block_idx = 0usize;

    while let Some(rel_lt) = html[cursor..].find('<') {
        let abs_lt = cursor + rel_lt;
        out.push_str(&html[cursor..abs_lt]);
        let rest_bytes = html.as_bytes();
        let matched = BLOCK_PREFIXES.iter().find(|&&prefix| {
            let p_bytes = prefix.as_bytes();
            rest_bytes.len() > abs_lt + p_bytes.len()
                && rest_bytes[abs_lt..abs_lt + p_bytes.len()].eq_ignore_ascii_case(p_bytes)
                && matches!(
                    rest_bytes[abs_lt + p_bytes.len()],
                    b'>' | b' ' | b'\t' | b'\n' | b'\r'
                )
        });
        if let Some(&prefix) = matched {
            out.push_str(prefix);
            out.push_str(&format!(" data-ov-block=\"{block_idx}\""));
            block_idx += 1;
            cursor = abs_lt + prefix.len();
        } else {
            out.push('<');
            cursor = abs_lt + 1;
        }
    }
    out.push_str(&html[cursor..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_xss_external_trackers_zip_slip_while_keeping_ruby_svg_and_classes() {
        let dirty = r#"<html><body>
            <h1 class="chapter-title" style="text-align: center; position: fixed;">Heading</h1>
            <script>alert(1)</script>
            <img src="x" onerror="alert(2)"/>
            <iframe src="https://evil.example"></iframe>
            <a href="javascript:alert(3)">bad</a>
            <img src="https://tracker.example/pixel.gif"/>
            <img src="../../../etc/passwd"/>
            <img src="../images/cover.png" alt="ok"/>
            <svg viewBox="0 0 100 100"><image xlink:href="../images/cover.png" width="100" height="100"/><script>alert(4)</script></svg>
            <p class="callout"><ruby>漢字<rt>かんじ</rt></ruby> <a href="ch2.xhtml#sec">Next</a></p>
        </body></html>"#;

        let clean = sanitize_chapter_html(dirty, "OEBPS/text/ch1.xhtml");
        let lower = clean.to_ascii_lowercase();
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("onerror"));
        assert!(!lower.contains("<iframe"));
        assert!(!lower.contains("javascript:"));
        assert!(!lower.contains("tracker.example"));
        assert!(!lower.contains("etc/passwd"));
        assert!(!lower.contains("position: fixed"));
        assert!(clean.contains("class=\"chapter-title\""));
        assert!(clean.contains("text-align: center;"));
        assert!(clean.contains("omniview-epub://res/OEBPS/images/cover.png"));
        assert!(clean.contains("<svg"));
        assert!(clean.contains("#ov-epub-link:OEBPS/text/ch2.xhtml#sec"));
        assert!(clean.contains("<ruby>漢字<rt>かんじ</rt></ruby>"));
        assert!(clean.contains("data-ov-block=\"0\""));
    }

    #[test]
    fn preserves_epub_type_and_role_for_noteref_footnotes() {
        let html = r##"<body><p>Text<a epub:type="noteref" role="doc-noteref" href="#fn1">1</a></p><aside id="fn1" epub:type="footnote"><p>Note body</p></aside></body>"##;
        let clean = sanitize_chapter_html(html, "OEBPS/ch1.xhtml");
        assert!(clean.contains("epub:type=\"noteref\""));
        assert!(clean.contains("role=\"doc-noteref\""));
        assert!(clean.contains("epub:type=\"footnote\""));
    }

    #[test]
    fn round_trips_epub_cfi() {
        let cfi = format_epub_cfi(2, 14);
        assert_eq!(cfi, "epubcfi(/6/6!/4/14)");
        assert_eq!(parse_epub_cfi(&cfi), Some((2, 14)));
    }

    #[test]
    fn preserves_mathml_and_extended_svg_while_stripping_annotation_xml() {
        let html = r##"<body>
            <p>Formula:
                <math display="block" xmlns="http://www.w3.org/1998/Math/MathML">
                    <semantics>
                        <mrow><mi>E</mi><mo>=</mo><mfrac><mrow><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></mrow><mn>1</mn></mfrac></mrow>
                        <annotation-xml encoding="application/xhtml+xml"><script>alert(1)</script></annotation-xml>
                    </semantics>
                </math>
            </p>
            <svg viewBox="0 0 120 80">
                <title>Architecture Flow</title>
                <defs>
                    <linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="0%">
                        <stop offset="0%" stop-color="#3b82f6" stop-opacity="0.8" />
                        <stop offset="100%" stop-color="#1d4ed8" />
                    </linearGradient>
                    <marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="6" markerHeight="6" orient="auto">
                        <path d="M 0 0 L 10 5 L 0 10 z" fill="#1d4ed8" />
                    </marker>
                </defs>
                <rect x="10" y="10" width="40" height="20" fill="url(#g1)" />
                <line x1="50" y1="20" x2="100" y2="20" stroke="#1d4ed8" stroke-dasharray="4 2" marker-end="url(#arrow)" />
                <path d="M 0 0 L 10 10" marker-end="url(https://evil.example/a.svg)" />
            </svg>
        </body>"##;

        let clean = sanitize_chapter_html(html, "OEBPS/ch1.xhtml");
        let lower = clean.to_ascii_lowercase();
        assert!(lower.contains("<math"));
        assert!(lower.contains("<mfrac>"));
        assert!(lower.contains("<msup>"));
        assert!(!lower.contains("annotation-xml"));
        assert!(!lower.contains("<script"));
        assert!(lower.contains("<title>architecture flow</title>"));
        assert!(lower.contains("<lineargradient"));
        assert!(lower.contains("<marker"));
        assert!(lower.contains("stroke-dasharray=\"4 2\""));
        assert!(lower.contains("marker-end=\"url(#arrow)\""));
        assert!(!lower.contains("evil.example"));
    }

    #[test]
    fn extracts_fixed_layout_viewport_dimensions() {
        let html = r#"<html><head><meta name="viewport" content="width=1200, height=1600" /></head><body></body></html>"#;
        assert_eq!(extract_viewport_dimensions(html), Some([1200, 1600]));

        let invalid = r#"<html><head><meta name="viewport" content="width=device-width, initial-scale=1.0" /></head><body></body></html>"#;
        assert_eq!(extract_viewport_dimensions(invalid), None);
    }

    #[test]
    fn sanitizes_audio_video_blocks_autoplay_external_media_and_adds_async_decoding() {
        let html = r#"<body>
            <img src="../images/diag.png" alt="Diagram" />
            <audio controls autoplay src="../media/clip.mp3"></audio>
            <video controls autoplay poster="../images/poster.jpg">
                <source src="../media/demo.mp4" type="video/mp4" />
                <source src="https://evil.example/tracker.mp4" type="video/mp4" />
                <track src="../media/sub.vtt" kind="subtitles" srclang="en" label="English" />
            </video>
        </body>"#;

        let clean = sanitize_chapter_html(html, "OEBPS/text/ch1.xhtml");
        let lower = clean.to_ascii_lowercase();
        assert!(lower.contains("<img decoding=\"async\""));
        assert!(lower.contains("omniview-epub://res/oebps/images/diag.png"));
        assert!(lower.contains("<audio"));
        assert!(lower.contains("omniview-epub://res/oebps/media/clip.mp3"));
        assert!(lower.contains("omniview-epub://res/oebps/media/demo.mp4"));
        assert!(lower.contains("omniview-epub://res/oebps/media/sub.vtt"));
        assert!(!lower.contains("autoplay"));
        assert!(!lower.contains("evil.example"));
    }
}

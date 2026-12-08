use crate::archive::{decode_text_bytes, resolve_relative_archive_path, EpubArchive};
pub use crate::cfi::{
    format_epub_cfi, format_epub_cfi_offset, parse_epub_cfi, parse_epub_cfi_full,
};
use crate::css::{sanitize_and_scope_css, sanitize_inline_style};
use ammonia::{Builder, UrlRelative};
use std::borrow::Cow;
use std::collections::HashSet;

const RES_PREFIX: &str = "omniview-epub://res/";

#[derive(Debug, Clone)]
pub struct ProcessedChapter {
    pub html: String,
    pub css: String,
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
/// and `<style>` CSS into scoped `.ov-epub-publisher` rules, and sanitizes body HTML/SVG.
pub fn process_chapter_xhtml(
    raw_xhtml: &str,
    chapter_path: &str,
    archive: &EpubArchive,
) -> ProcessedChapter {
    let css = extract_and_sanitize_chapter_css(raw_xhtml, chapter_path, archive);
    let html = sanitize_chapter_html(raw_xhtml, chapter_path);
    ProcessedChapter { html, css }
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
            let scoped = sanitize_and_scope_css(&css_text, &resolved);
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
        let scoped = sanitize_and_scope_css(style_raw, chapter_path);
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

/// Sanitizes chapter XHTML strictly via `ammonia`, blocks all scripts/event handlers and
/// external tracking images, preserves safe semantics/CSS classes/inline styles/SVG diagrams,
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
        // Safe inline SVG subset for diagrams & cover wrappers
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
    ]);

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

    builder.add_tag_attributes(
        "svg",
        ["viewbox", "width", "height", "preserveaspectratio", "xmlns"],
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
        ],
    );
    builder.add_tag_attributes("use", ["href", "xlink:href", "x", "y", "width", "height"]);
    builder.add_tag_attributes(
        "path",
        [
            "d",
            "fill",
            "stroke",
            "stroke-width",
            "stroke-linecap",
            "stroke-linejoin",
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
            "stroke",
            "transform",
        ],
    );
    builder.add_tag_attributes("circle", ["cx", "cy", "r", "fill", "stroke", "transform"]);
    builder.add_tag_attributes(
        "ellipse",
        ["cx", "cy", "rx", "ry", "fill", "stroke", "transform"],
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
            "transform",
        ],
    );
    builder.add_tag_attributes(
        "polyline",
        ["points", "fill", "stroke", "stroke-width", "transform"],
    );
    builder.add_tag_attributes(
        "polygon",
        ["points", "fill", "stroke", "stroke-width", "transform"],
    );
    builder.add_tag_attributes("g", ["fill", "stroke", "stroke-width", "transform"]);
    builder.add_tag_attributes(
        "text",
        [
            "x",
            "y",
            "dx",
            "dy",
            "text-anchor",
            "fill",
            "font-size",
            "transform",
        ],
    );
    builder.add_tag_attributes("tspan", ["x", "y", "dx", "dy", "fill"]);
    builder.add_tag_attributes("symbol", ["viewbox", "preserveaspectratio"]);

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
        if (element == "img" && attribute == "src")
            || (element == "image" && (attribute == "href" || attribute == "xlink:href"))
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
    annotate_blocks_for_cfi(&sanitized)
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
}

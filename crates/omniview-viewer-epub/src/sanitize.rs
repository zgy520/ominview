use crate::archive::resolve_relative_archive_path;
use ammonia::{Builder, UrlRelative};
use std::borrow::Cow;
use std::collections::HashSet;

const RES_PREFIX: &str = "omniview-epub://res/";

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

/// Sanitizes chapter XHTML strictly via `ammonia`, blocks all scripts/event handlers and
/// external tracking images, rewrites internal links/assets, and annotates blocks for CFI.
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
    ]);
    builder.add_generic_attributes(["id", "lang", "dir", "title", "data-ov-block"]);

    let mut schemes = HashSet::new();
    for s in ["omniview-epub", "http", "https", "mailto"] {
        schemes.insert(s);
    }
    builder.url_schemes(schemes);
    builder.link_rel(Some("noopener noreferrer"));
    builder.url_relative(UrlRelative::PassThrough);

    let base_path = chapter_path.to_string();
    builder.attribute_filter(move |element, attribute, value| {
        if element == "img" && attribute == "src" {
            let trimmed = value.trim();
            if trimmed.is_empty() || has_scheme_or_protocol_rel(trimmed) {
                return None;
            }
            let path_part = trimmed.split(['#', '?']).next().unwrap_or("");
            let resolved = resolve_relative_archive_path(&base_path, path_part)?;
            return Some(Cow::Owned(format!("{RES_PREFIX}{resolved}")));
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

pub fn format_epub_cfi(spine_index: usize, block_index: usize) -> String {
    let step = (spine_index + 1) * 2;
    format!("epubcfi(/6/{step}!/4/{block_index})")
}

pub fn parse_epub_cfi(cfi: &str) -> Option<(usize, usize)> {
    let trimmed = cfi.trim();
    let inner = trimmed.strip_prefix("epubcfi(")?.strip_suffix(')')?;
    let (spine_part, loc_part) = inner.split_once('!')?;
    let step = spine_part
        .trim_start_matches("/6/")
        .split('/')
        .next()?
        .parse::<usize>()
        .ok()?;
    if step < 2 || step % 2 != 0 {
        return None;
    }
    let spine_index = (step / 2) - 1;
    let block_index = loc_part
        .trim_start_matches("/4/")
        .split(['/', '[', ':'])
        .next()?
        .parse::<usize>()
        .ok()?;
    Some((spine_index, block_index))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_xss_external_trackers_zip_slip_while_keeping_ruby_and_blocks() {
        let dirty = r#"<html><body>
            <h1>Heading</h1>
            <script>alert(1)</script>
            <img src="x" onerror="alert(2)"/>
            <iframe src="https://evil.example"></iframe>
            <a href="javascript:alert(3)">bad</a>
            <img src="https://tracker.example/pixel.gif"/>
            <img src="../../../etc/passwd"/>
            <img src="../images/cover.png" alt="ok"/>
            <p><ruby>漢字<rt>かんじ</rt></ruby> <a href="ch2.xhtml#sec">Next</a></p>
        </body></html>"#;

        let clean = sanitize_chapter_html(dirty, "OEBPS/text/ch1.xhtml");
        let lower = clean.to_ascii_lowercase();
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("onerror"));
        assert!(!lower.contains("<iframe"));
        assert!(!lower.contains("javascript:"));
        assert!(!lower.contains("tracker.example"));
        assert!(!lower.contains("etc/passwd"));
        assert!(clean.contains("omniview-epub://res/OEBPS/images/cover.png"));
        assert!(clean.contains("#ov-epub-link:OEBPS/text/ch2.xhtml#sec"));
        assert!(clean.contains("<ruby>漢字<rt>かんじ</rt></ruby>"));
        assert!(clean.contains("data-ov-block=\"0\""));
    }

    #[test]
    fn round_trips_epub_cfi() {
        let cfi = format_epub_cfi(2, 14);
        assert_eq!(cfi, "epubcfi(/6/6!/4/14)");
        assert_eq!(parse_epub_cfi(&cfi), Some((2, 14)));
    }
}

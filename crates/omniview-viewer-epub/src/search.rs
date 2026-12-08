use crate::archive::{decode_text_bytes, EpubArchive};
use crate::cfi::format_epub_cfi_offset;
use crate::opf::EpubPackage;
use crate::sanitize::sanitize_chapter_html;
use memchr::memmem;
use omniview_core::CancelToken;
use serde::{Deserialize, Serialize};

const DEFAULT_MAX_HITS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubSearchHit {
    pub spine_index: usize,
    pub chapter_title: String,
    pub block_index: usize,
    pub occurrence_in_block: usize,
    pub char_offset: usize,
    pub snippet: String,
    pub match_text: String,
    pub cfi: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EpubSearchResponse {
    pub hits: Vec<EpubSearchHit>,
    pub truncated: bool,
    pub scanned_chapters: usize,
    pub cancelled: bool,
}

/// Extracts `(block_index, normalized_plain_text)` pairs from sanitized chapter HTML
/// containing `data-ov-block="{n}"` attributes, omitting ruby reading `<rt>/<rp>` text.
pub fn extract_block_texts(sanitized_html: &str) -> Vec<(usize, String)> {
    let mut blocks = Vec::new();
    let needle = "data-ov-block=\"";
    let mut positions = Vec::new();

    for idx in memmem::find_iter(sanitized_html.as_bytes(), needle.as_bytes()) {
        let num_start = idx + needle.len();
        if let Some(quote_rel) = sanitized_html[num_start..].find('"') {
            if let Ok(block_idx) = sanitized_html[num_start..num_start + quote_rel].parse::<usize>()
            {
                if let Some(gt_rel) = sanitized_html[num_start + quote_rel..].find('>') {
                    let content_start = num_start + quote_rel + gt_rel + 1;
                    positions.push((idx, block_idx, content_start));
                }
            }
        }
    }

    for (pos_i, &(_, block_idx, content_start)) in positions.iter().enumerate() {
        let slice_end = positions
            .get(pos_i + 1)
            .and_then(|&(next_attr_idx, _, _)| sanitized_html[..next_attr_idx].rfind('<'))
            .unwrap_or(sanitized_html.len());
        if content_start >= slice_end {
            continue;
        }
        let text = strip_html_to_plain_text(&sanitized_html[content_start..slice_end]);
        if !text.is_empty() {
            blocks.push((block_idx, text));
        }
    }

    if blocks.is_empty() {
        let fallback = strip_html_to_plain_text(sanitized_html);
        if !fallback.is_empty() {
            blocks.push((0, fallback));
        }
    }
    blocks
}

pub fn extract_chapter_plain_text(sanitized_html: &str) -> String {
    let blocks = extract_block_texts(sanitized_html);
    blocks
        .into_iter()
        .map(|(_, text)| text)
        .collect::<Vec<_>>()
        .join("\n")
}

pub fn search_epub_book(
    archive: &EpubArchive,
    package: &EpubPackage,
    query: &str,
    case_sensitive: bool,
    max_hits: Option<usize>,
    cancel: &CancelToken,
) -> EpubSearchResponse {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return EpubSearchResponse {
            hits: Vec::new(),
            truncated: false,
            scanned_chapters: 0,
            cancelled: false,
        };
    }

    let cap = max_hits.unwrap_or(DEFAULT_MAX_HITS).clamp(1, 1000);
    let mut hits = Vec::new();
    let mut truncated = false;
    let mut scanned_chapters = 0usize;
    let mut cancelled = false;

    for (spine_index, spine_item) in package.spine.iter().enumerate() {
        if cancel.is_cancelled() {
            cancelled = true;
            break;
        }
        if hits.len() >= cap {
            truncated = true;
            break;
        }
        scanned_chapters += 1;

        let Ok(raw_bytes) = archive.read_entry_arc(&spine_item.href) else {
            continue;
        };
        let raw_text = decode_text_bytes(&raw_bytes);
        let sanitized = sanitize_chapter_html(&raw_text, &spine_item.href);
        let blocks = extract_block_texts(&sanitized);

        let chapter_title = package
            .toc
            .iter()
            .find(|t| t.spine_index == spine_index)
            .map(|t| t.title.clone())
            .unwrap_or_else(|| spine_item.id.clone());

        for (block_index, block_text) in blocks {
            if cancel.is_cancelled() {
                cancelled = true;
                break;
            }
            let matches = find_matches_in_text(&block_text, trimmed, case_sensitive);
            for (occ_idx, (byte_start, byte_end)) in matches.into_iter().enumerate() {
                if hits.len() >= cap {
                    truncated = true;
                    break;
                }
                let char_offset = block_text[..byte_start].chars().count();
                let match_text = block_text[byte_start..byte_end].to_string();
                let snippet = build_context_snippet(&block_text, byte_start, byte_end, 44);
                hits.push(EpubSearchHit {
                    spine_index,
                    chapter_title: chapter_title.clone(),
                    block_index,
                    occurrence_in_block: occ_idx,
                    char_offset,
                    snippet,
                    match_text,
                    cfi: format_epub_cfi_offset(spine_index, block_index, Some(char_offset)),
                });
            }
            if truncated || cancelled {
                break;
            }
        }
        if truncated || cancelled {
            break;
        }
    }

    EpubSearchResponse {
        hits,
        truncated,
        scanned_chapters,
        cancelled,
    }
}

fn find_matches_in_text(text: &str, query: &str, case_sensitive: bool) -> Vec<(usize, usize)> {
    let mut out = Vec::new();
    if case_sensitive {
        let finder = memmem::Finder::new(query.as_bytes());
        let mut cursor = 0usize;
        while cursor <= text.len() {
            let Some(rel) = finder.find(&text.as_bytes()[cursor..]) else {
                break;
            };
            let start = cursor + rel;
            let end = start + query.len();
            out.push((start, end));
            cursor = end.max(cursor + 1);
        }
        return out;
    }

    // Unicode-aware case-insensitive match mapping lowered byte offsets back to original byte indices
    let mut lower_buf = String::with_capacity(text.len());
    let mut byte_map: Vec<usize> = Vec::with_capacity(text.len() + 1);
    for (orig_byte, ch) in text.char_indices() {
        for lc in ch.to_lowercase() {
            let lc_len = lc.len_utf8();
            lower_buf.push(lc);
            for _ in 0..lc_len {
                byte_map.push(orig_byte);
            }
        }
    }
    byte_map.push(text.len());

    let query_lower = query.to_lowercase();
    if query_lower.is_empty() {
        return out;
    }
    let finder = memmem::Finder::new(query_lower.as_bytes());
    let mut cursor = 0usize;
    while cursor <= lower_buf.len() {
        let Some(rel) = finder.find(&lower_buf.as_bytes()[cursor..]) else {
            break;
        };
        let l_start = cursor + rel;
        let l_end = l_start + query_lower.len();
        if l_start < byte_map.len() && l_end < byte_map.len() {
            let orig_start = byte_map[l_start];
            let orig_end = byte_map[l_end];
            if orig_start < orig_end
                && text.is_char_boundary(orig_start)
                && text.is_char_boundary(orig_end)
            {
                out.push((orig_start, orig_end));
            }
        }
        cursor = l_end.max(cursor + 1);
    }
    out
}

pub fn build_context_snippet(
    text: &str,
    match_start: usize,
    match_end: usize,
    radius_chars: usize,
) -> String {
    let prefix_chars: Vec<(usize, char)> = text[..match_start].char_indices().collect();
    let snippet_start = if prefix_chars.len() > radius_chars {
        prefix_chars[prefix_chars.len() - radius_chars].0
    } else {
        0
    };
    let suffix_end = text[match_end..]
        .char_indices()
        .nth(radius_chars)
        .map(|(idx, _)| match_end + idx)
        .unwrap_or(text.len());

    let mut out = String::new();
    if snippet_start > 0 {
        out.push('…');
    }
    out.push_str(text[snippet_start..suffix_end].trim());
    if suffix_end < text.len() {
        out.push('…');
    }
    out
}

pub fn strip_html_to_plain_text(html: &str) -> String {
    let mut raw = String::with_capacity(html.len() / 2 + 16);
    let bytes = html.as_bytes();
    let mut i = 0usize;
    let mut skip_ruby_depth = 0usize;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            let Some(gt_rel) = html[i..].find('>') else {
                break;
            };
            let tag_inner = html[i + 1..i + gt_rel].trim();
            let lower_tag = tag_inner.to_ascii_lowercase();
            let tag_name = lower_tag
                .trim_start_matches('/')
                .split(|c: char| c.is_ascii_whitespace() || c == '/')
                .next()
                .unwrap_or("");
            let is_closing = lower_tag.starts_with('/');

            if tag_name == "rt" || tag_name == "rp" {
                if is_closing {
                    skip_ruby_depth = skip_ruby_depth.saturating_sub(1);
                } else if !lower_tag.ends_with('/') {
                    skip_ruby_depth += 1;
                }
            } else if skip_ruby_depth == 0
                && matches!(
                    tag_name,
                    "p" | "br"
                        | "div"
                        | "li"
                        | "h1"
                        | "h2"
                        | "h3"
                        | "h4"
                        | "h5"
                        | "h6"
                        | "tr"
                        | "td"
                        | "th"
                        | "blockquote"
                        | "pre"
                )
            {
                raw.push(' ');
            }
            i += gt_rel + 1;
            continue;
        }
        if skip_ruby_depth == 0 {
            if bytes[i] == b'&' {
                if let Some(semi_rel) = html[i..html.len().min(i + 12)].find(';') {
                    let entity = &html[i + 1..i + semi_rel];
                    if let Some(decoded) = decode_html_entity(entity) {
                        raw.push(decoded);
                        i += semi_rel + 1;
                        continue;
                    }
                }
            }
            if let Some(ch) = html[i..].chars().next() {
                raw.push(ch);
                i += ch.len_utf8();
                continue;
            }
        }
        i += 1;
    }

    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn decode_html_entity(entity: &str) -> Option<char> {
    match entity {
        "amp" => Some('&'),
        "lt" => Some('<'),
        "gt" => Some('>'),
        "quot" => Some('"'),
        "apos" | "#39" => Some('\''),
        "nbsp" => Some(' '),
        _ if entity.starts_with("#x") || entity.starts_with("#X") => {
            u32::from_str_radix(&entity[2..], 16)
                .ok()
                .and_then(char::from_u32)
        }
        _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_blocks_stripping_ruby_annotations_and_entities() {
        let html = r#"<h1 data-ov-block="0">Rust &amp; EPUB</h1><p data-ov-block="1"><ruby>日本語<rt>にほんご</rt></ruby> &lt;streaming&gt; search</p>"#;
        let blocks = extract_block_texts(html);
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0], (0, "Rust & EPUB".to_string()));
        assert_eq!(blocks[1], (1, "日本語 <streaming> search".to_string()));
    }

    #[test]
    fn finds_case_insensitive_unicode_matches() {
        let matches =
            find_matches_in_text("Zero-Copy Streaming and zero-copy I/O", "zero-copy", false);
        assert_eq!(matches.len(), 2);
        assert_eq!(
            &"Zero-Copy Streaming and zero-copy I/O"[matches[0].0..matches[0].1],
            "Zero-Copy"
        );
    }
}

use pulldown_cmark::{html, BlockQuoteKind, CowStr, Event, Options, Parser, Tag, TagEnd};

/// Renders Markdown to XSS-safe HTML:
/// - Strips all raw HTML blocks/inlines and unsafe URL schemes.
/// - Parses leading YAML frontmatter into a clean read-only metadata card.
/// - Enables GFM tables, strikethrough, tasklists, footnotes, and GitHub Alerts (`> [!NOTE]`).
/// - Injects deterministic heading IDs (`ov-md-h-{n}`) for client-side TOC & anchor navigation.
/// - Rewrites safe local relative image paths to `omniview-md-rel://` for `omniview-asset://` hydration.
pub fn render_markdown_safe(source: &str) -> String {
    let clean_source = source.strip_prefix('\u{FEFF}').unwrap_or(source);
    let (frontmatter_html, body) = extract_yaml_frontmatter(clean_source);

    let options = Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_GFM;

    let mut heading_idx: usize = 0;
    let mut alert_stack: Vec<Option<BlockQuoteKind>> = Vec::new();
    let mut transformed: Vec<Event<'_>> = Vec::new();

    for event in Parser::new_ext(body, options) {
        match event {
            Event::Html(_) | Event::InlineHtml(_) => {}
            Event::Start(Tag::BlockQuote(kind)) => {
                alert_stack.push(kind);
                if let Some(alert_kind) = kind {
                    let (cls, label) = alert_kind_meta(alert_kind);
                    transformed.push(Event::Html(CowStr::from(format!(
                        r#"<div class="ov-md-alert ov-md-alert-{cls}" data-testid="md-alert-{cls}"><div class="ov-md-alert-title">{label}</div>"#
                    ))));
                } else {
                    transformed.push(Event::Start(Tag::BlockQuote(None)));
                }
            }
            Event::End(TagEnd::BlockQuote(_)) => {
                let kind = alert_stack.pop().flatten();
                if kind.is_some() {
                    transformed.push(Event::Html(CowStr::from("</div>")));
                } else {
                    transformed.push(Event::End(TagEnd::BlockQuote(None)));
                }
            }
            Event::Start(Tag::Heading {
                level,
                classes,
                attrs,
                ..
            }) => {
                let assigned_id = format!("ov-md-h-{heading_idx}");
                heading_idx += 1;
                transformed.push(Event::Start(Tag::Heading {
                    level,
                    id: Some(CowStr::from(assigned_id)),
                    classes,
                    attrs,
                }));
            }
            Event::Start(Tag::Link {
                link_type,
                dest_url,
                title,
                id,
            }) => {
                let safe_dest = if is_safe_url(&dest_url) {
                    dest_url
                } else {
                    "#blocked-unsafe-url".into()
                };
                transformed.push(Event::Start(Tag::Link {
                    link_type,
                    dest_url: safe_dest,
                    title,
                    id,
                }));
            }
            Event::Start(Tag::Image {
                link_type,
                dest_url,
                title,
                id,
            }) => {
                if let Some(resolved_dest) = resolve_safe_image_url(&dest_url) {
                    transformed.push(Event::Start(Tag::Image {
                        link_type,
                        dest_url: resolved_dest,
                        title,
                        id,
                    }));
                }
            }
            other => transformed.push(other),
        }
    }

    let mut html_out = String::with_capacity(
        frontmatter_html.len() + body.len().saturating_mul(2).min(512 * 1024),
    );
    html_out.push_str(&frontmatter_html);
    html::push_html(&mut html_out, transformed.into_iter());
    html_out
}

fn alert_kind_meta(kind: BlockQuoteKind) -> (&'static str, &'static str) {
    match kind {
        BlockQuoteKind::Note => ("note", "NOTE"),
        BlockQuoteKind::Tip => ("tip", "TIP"),
        BlockQuoteKind::Important => ("important", "IMPORTANT"),
        BlockQuoteKind::Warning => ("warning", "WARNING"),
        BlockQuoteKind::Caution => ("caution", "CAUTION"),
    }
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn extract_yaml_frontmatter(source: &str) -> (String, &str) {
    let rest = if let Some(r) = source.strip_prefix("---\r\n") {
        r
    } else if let Some(r) = source.strip_prefix("---\n") {
        r
    } else {
        return (String::new(), source);
    };

    // Find closing `---` delimiter within first 8 KiB
    let search_cap = rest.len().min(8192);
    let mut cursor = 0usize;
    let mut end_delim_start = None;
    let mut body_start = None;
    while cursor < search_cap {
        let line_end = rest[cursor..search_cap]
            .find('\n')
            .map(|rel| cursor + rel)
            .unwrap_or(search_cap);
        let line = rest[cursor..line_end].trim_end_matches('\r').trim();
        if line == "---" || line == "..." {
            end_delim_start = Some(cursor);
            body_start = Some(if line_end < rest.len() {
                line_end + 1
            } else {
                rest.len()
            });
            break;
        }
        if line_end >= search_cap {
            break;
        }
        cursor = line_end + 1;
    }

    let (Some(fm_end), Some(b_start)) = (end_delim_start, body_start) else {
        return (String::new(), source);
    };

    let fm_block = &rest[..fm_end];
    let mut pairs: Vec<(String, String)> = Vec::new();
    for raw_line in fm_block.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(item) = trimmed.strip_prefix("- ") {
            if let Some(last) = pairs.last_mut() {
                if !last.1.is_empty() {
                    last.1.push_str(", ");
                }
                last.1
                    .push_str(item.trim().trim_matches('"').trim_matches('\''));
            }
            continue;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            let key = k.trim();
            if key.is_empty() || key.len() > 64 {
                continue;
            }
            let val = v.trim().trim_matches('"').trim_matches('\'');
            pairs.push((key.to_string(), val.to_string()));
        }
    }

    if pairs.is_empty() {
        return (String::new(), &rest[b_start..]);
    }

    let mut card =
        String::from(r#"<aside class="ov-md-frontmatter" data-testid="md-frontmatter">"#);
    for (k, v) in pairs.into_iter().take(24) {
        if v.is_empty() {
            continue;
        }
        card.push_str(r#"<span class="ov-md-fm-item"><span class="ov-md-fm-key">"#);
        card.push_str(&escape_html(&k));
        card.push_str(r#"</span><span class="ov-md-fm-val">"#);
        card.push_str(&escape_html(&v));
        card.push_str("</span></span>");
    }
    card.push_str("</aside>");
    (card, &rest[b_start..])
}

fn is_safe_url(url: &str) -> bool {
    let trimmed = url.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('/') {
        return true;
    }
    if let Some((scheme, _)) = trimmed.split_once(':') {
        // Relative path containing ':' in query/fragment without scheme-like prefix is safe if '/' precedes ':'
        if scheme.contains('/') {
            return true;
        }
        return matches!(scheme, "http" | "https" | "mailto");
    }
    true
}

fn resolve_safe_image_url<'a>(url: &CowStr<'a>) -> Option<CowStr<'a>> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Some(url.clone());
    }
    // Block javascript:, data:, file:, etc.
    if let Some((scheme, _)) = lower.split_once(':') {
        if !scheme.contains('/') && !scheme.contains('\\') {
            return None;
        }
    }
    // Reject absolute paths and directory traversal (`..`)
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return None;
    }
    let normalized = trimmed.replace('\\', "/");
    let cleaned = normalized.trim_start_matches("./");
    if cleaned.is_empty() {
        return None;
    }
    for seg in cleaned.split('/') {
        if seg == ".." || seg.contains('\0') {
            return None;
        }
    }
    Some(CowStr::from(format!("omniview-md-rel://{cleaned}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_raw_html_and_javascript_urls() {
        let md = "# Title\n\n## Section A\n\n<script>alert(1)</script>\n\n[xss](javascript:alert(1)) [ok](https://example.com)\n";
        let html = render_markdown_safe(md);
        assert!(!html.contains("<script>"));
        assert!(!html.contains("javascript:"));
        assert!(html.contains(r#"<h1 id="ov-md-h-0">Title</h1>"#));
        assert!(html.contains(r#"<h2 id="ov-md-h-1">Section A</h2>"#));
        assert!(html.contains("https://example.com"));
    }

    #[test]
    fn parses_frontmatter_github_alerts_footnotes_and_safe_local_images() {
        let md = concat!(
            "---\n",
            "title: Architecture Guide\n",
            "author: OmniView\n",
            "tags:\n",
            "  - rust\n",
            "  - tauri\n",
            "---\n\n",
            "# Overview\n\n",
            "> [!WARNING]\n",
            "> Do not bypass security checks.\n\n",
            "![Local](./images/arch.png) ![Traversal](../secret.png) ![Web](https://example.com/a.png)\n\n",
            "Ref[^1]\n\n",
            "[^1]: Footnote detail.\n"
        );
        let html = render_markdown_safe(md);
        assert!(html.contains(r#"data-testid="md-frontmatter""#));
        assert!(html.contains("Architecture Guide"));
        assert!(html.contains("rust, tauri"));
        assert!(html.contains(r#"data-testid="md-alert-warning""#));
        assert!(html.contains("Do not bypass security checks."));
        assert!(html.contains("omniview-md-rel://images/arch.png"));
        assert!(!html.contains("secret.png"));
        assert!(html.contains("https://example.com/a.png"));
        assert!(html.contains("Footnote detail."));
    }
}

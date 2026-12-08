use pulldown_cmark::{html, BlockQuoteKind, CowStr, Event, Options, Parser, Tag, TagEnd};

mod footnotes;
mod slug;

/// Renders Markdown to XSS-safe HTML:
/// - Strips all raw HTML blocks/inlines and unsafe URL schemes.
/// - Parses leading YAML frontmatter into a clean read-only metadata card.
/// - Enables GFM tables, strikethrough, tasklists, footnotes, and GitHub Alerts (`> [!NOTE]`).
/// - Injects deterministic heading IDs (`ov-md-h-{n}`) plus GitHub-compatible slugs
///   (`data-md-slug`) for client-side TOC & anchor navigation.
/// - Emits alerts as structure only (`data-md-alert`); the UI fills in localized titles.
/// - Moves footnotes into a GitHub-style end section with namespaced ids and back-links.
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
    let mut slugs = slug::SlugRegistry::default();
    // Index of the open heading's start event in `transformed`, plus its collected text.
    let mut open_heading: Option<(usize, String)> = None;
    let mut alert_stack: Vec<Option<BlockQuoteKind>> = Vec::new();
    let mut transformed: Vec<Event<'_>> = Vec::new();

    for event in Parser::new_ext(body, options) {
        match event {
            Event::Html(_) | Event::InlineHtml(_) => {}
            Event::Text(text) => {
                if let Some((_, heading_text)) = open_heading.as_mut() {
                    heading_text.push_str(&text);
                }
                transformed.push(Event::Text(text));
            }
            Event::Code(code) => {
                if let Some((_, heading_text)) = open_heading.as_mut() {
                    heading_text.push_str(&code);
                }
                transformed.push(Event::Code(code));
            }
            Event::SoftBreak => {
                if let Some((_, heading_text)) = open_heading.as_mut() {
                    heading_text.push('\n');
                }
                transformed.push(Event::SoftBreak);
            }
            Event::Start(Tag::BlockQuote(kind)) => {
                alert_stack.push(kind);
                if let Some(alert_kind) = kind {
                    let cls = alert_kind_class(alert_kind);
                    transformed.push(Event::Html(CowStr::from(format!(
                        r#"<div class="ov-md-alert ov-md-alert-{cls}" data-testid="md-alert-{cls}" data-md-alert="{cls}" role="note"><div class="ov-md-alert-title" data-md-alert-title="{cls}"></div>"#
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
                open_heading = Some((transformed.len(), String::new()));
                transformed.push(Event::Start(Tag::Heading {
                    level,
                    id: Some(CowStr::from(assigned_id)),
                    classes,
                    attrs,
                }));
            }
            Event::End(TagEnd::Heading(level)) => {
                if let Some((start_idx, heading_text)) = open_heading.take() {
                    let slug = slugs.unique(&heading_text);
                    if let Some(Event::Start(Tag::Heading { attrs, .. })) =
                        transformed.get_mut(start_idx)
                    {
                        attrs.push((CowStr::from("data-md-slug"), Some(CowStr::from(slug))));
                    }
                }
                transformed.push(Event::End(TagEnd::Heading(level)));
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

    let (transformed, footnotes_html) = footnotes::relocate_footnotes(transformed);

    let mut html_out = String::with_capacity(
        frontmatter_html.len()
            + footnotes_html.len()
            + body.len().saturating_mul(2).min(512 * 1024),
    );
    html_out.push_str(&frontmatter_html);
    html::push_html(&mut html_out, transformed.into_iter());
    html_out.push_str(&footnotes_html);
    html_out
}

fn alert_kind_class(kind: BlockQuoteKind) -> &'static str {
    match kind {
        BlockQuoteKind::Note => "note",
        BlockQuoteKind::Tip => "tip",
        BlockQuoteKind::Important => "important",
        BlockQuoteKind::Warning => "warning",
        BlockQuoteKind::Caution => "caution",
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
    // Reject absolute paths and directory traversal (`..`), including percent-encoded separators
    // that a local adapter would later decode into real ones (`..%5C..%5Csecret.png`).
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return None;
    }
    if lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00") {
        return None;
    }
    let normalized = trimmed.replace('\\', "/");
    let cleaned = normalized.trim_start_matches("./");
    if cleaned.is_empty() {
        return None;
    }
    for seg in cleaned.split('/') {
        let seg = seg.to_ascii_lowercase();
        if seg == ".." || seg == "%2e%2e" || seg == "%2e." || seg == ".%2e" {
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
        assert!(html.contains(r#"<h1 id="ov-md-h-0" data-md-slug="title">Title</h1>"#));
        assert!(html.contains(r#"<h2 id="ov-md-h-1" data-md-slug="section-a">Section A</h2>"#));
        assert!(html.contains("https://example.com"));
    }

    #[test]
    fn alerts_carry_kind_only_and_no_english_title() {
        let md = "> [!NOTE]\n> a\n\n> [!TIP]\n> b\n\n> [!IMPORTANT]\n> c\n\n> [!WARNING]\n> d\n\n> [!CAUTION]\n> e\n";
        let html = render_markdown_safe(md);
        for kind in ["note", "tip", "important", "warning", "caution"] {
            assert!(
                html.contains(&format!(
                    r#"data-md-alert="{kind}" role="note"><div class="ov-md-alert-title" data-md-alert-title="{kind}"></div>"#
                )),
                "kind: {kind}\n{html}"
            );
        }
        for label in ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"] {
            assert!(!html.contains(label), "english title leaked: {label}");
        }
    }

    #[test]
    fn headings_get_github_slugs_with_duplicate_suffixes() {
        let md = "# Usage\n\n## my_section\n\n## Usage\n\n### `code` *and* text\n\nSetext\nheading\n---\n";
        let html = render_markdown_safe(md);
        assert!(html.contains(r#"id="ov-md-h-0" data-md-slug="usage""#));
        assert!(html.contains(r#"id="ov-md-h-1" data-md-slug="my_section""#));
        assert!(html.contains(r#"id="ov-md-h-2" data-md-slug="usage-1""#));
        assert!(html.contains(r#"id="ov-md-h-3" data-md-slug="code-and-text""#));
        assert!(html.contains(r#"id="ov-md-h-4" data-md-slug="setextheading""#));
    }

    #[test]
    fn footnotes_move_to_a_numbered_end_section_with_back_links() {
        let md = concat!(
            "Intro[^root] and[^b] again[^ROOT] missing[^nope].\n\n",
            "[^b]: Second note cites[^c].\n\n",
            "[^root]: First note.\n\n",
            "[^c]: Nested note.\n\n",
            "[^orphan]: Never referenced.\n\n",
            "# After\n"
        );
        let html = render_markdown_safe(md);

        // Namespaced ids only: an author label must never become a raw element id.
        assert!(!html.contains(r#"id="root""#));
        assert!(!html.contains("footnote-definition"));
        assert!(html.contains(
            r##"<sup class="ov-md-fnref"><a href="#ov-md-fn-1" id="ov-md-fnref-1" data-md-fnref="1">1</a></sup>"##
        ));
        assert!(html.contains(r#"id="ov-md-fnref-2" data-md-fnref="2">2</a>"#));
        // Second reference to the same (case-insensitive) label reuses the number.
        assert!(html.contains(r#"id="ov-md-fnref-1-2" data-md-fnref="1">1</a>"#));
        assert!(html.contains("missing[^nope]."));

        // Definitions leave the flow and land after the last block, in reference order.
        let section_at = html
            .find(r#"data-testid="md-footnotes""#)
            .expect("footnote section");
        assert!(html.find("After</h1>").expect("heading") < section_at);
        let first = html
            .find(r#"<li id="ov-md-fn-1"><p>First note."#)
            .expect("fn 1");
        let second = html
            .find(r#"<li id="ov-md-fn-2"><p>Second note cites"#)
            .expect("fn 2");
        let nested = html
            .find(r#"<li id="ov-md-fn-3"><p>Nested note."#)
            .expect("fn 3");
        let orphan = html
            .find(r#"<li id="ov-md-fn-4"><p>Never referenced.</p>"#)
            .expect("fn 4");
        assert!(section_at < first && first < second && second < nested && nested < orphan);

        // One back-link per reference, inside the last paragraph.
        assert!(html.contains(
            r##"First note. <a href="#ov-md-fnref-1" class="ov-md-fn-backref" data-md-fn-backref="">↩&#xFE0E;</a> <a href="#ov-md-fnref-1-2" class="ov-md-fn-backref" data-md-fn-backref="">↩&#xFE0E;<sup>2</sup></a></p>"##
        ));
        assert!(html.contains(r#"id="ov-md-fnref-3" data-md-fnref="3">3</a>"#));
        assert!(!html[orphan..].contains("ov-md-fn-backref"));
    }

    #[test]
    fn documents_without_footnotes_have_no_footnote_section() {
        let html = render_markdown_safe("# Plain\n\nNo notes here.\n");
        assert!(!html.contains("md-footnotes"));
    }

    #[test]
    fn rejects_images_with_encoded_separators_or_traversal() {
        let md = concat!(
            "![a](..%5C..%5Csecret.png) ![b](a%2F..%2F..%2Fsecret.png) ",
            "![c](img%5csecret.png) ![d](%2e%2e/secret.png) ![e](x%00.png) ",
            "![ok](100%25%20done.png)\n"
        );
        let html = render_markdown_safe(md);
        assert!(!html.contains("secret.png"), "{html}");
        assert!(!html.contains("x%00.png"));
        assert!(html.contains("omniview-md-rel://100%25%20done.png"));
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

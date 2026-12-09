use crate::archive::resolve_relative_archive_path;

const RES_PREFIX: &str = "omniview-epub://res/";
pub const PUBLISHER_SCOPE_CLASS: &str = ".ov-epub-publisher";

/// Sanitizes an EPUB CSS stylesheet, rewrites internal `url(...)` references to `omniview-epub://res/`,
/// strips external URLs/dangerous expressions, adds `font-display: swap` to `@font-face`, and scopes
/// all style rules under `.ov-epub-publisher` so publisher styles never leak into the app shell.
pub fn sanitize_and_scope_css(raw_css: &str, css_base_path: &str) -> String {
    let no_comments = strip_css_comments(raw_css);
    let mut top_level = String::new();
    let mut layered_rules = String::with_capacity(no_comments.len() + 128);
    process_stylesheet_block(
        &no_comments,
        css_base_path,
        false,
        &mut top_level,
        &mut layered_rules,
    );
    let mut out = String::with_capacity(top_level.len() + layered_rules.len() + 32);
    if !top_level.trim().is_empty() {
        out.push_str(&top_level);
    }
    if !layered_rules.trim().is_empty() {
        out.push_str("@layer ov-epub-pub {\n");
        out.push_str(&layered_rules);
        out.push_str("}\n");
    }
    out
}

/// Sanitizes an inline `style="..."` attribute value from EPUB XHTML.
pub fn sanitize_inline_style(raw_style: &str, chapter_base_path: &str) -> Option<String> {
    let cleaned = sanitize_declarations(raw_style, chapter_base_path, false);
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn process_stylesheet_block(
    src: &str,
    base_path: &str,
    inside_conditional: bool,
    top_level: &mut String,
    out: &mut String,
) {
    let bytes = src.as_bytes();
    let mut i = 0usize;
    let mut prelude_start = 0usize;

    while i < bytes.len() {
        let ch = bytes[i];
        if ch == b'"' || ch == b'\'' {
            i = skip_quoted(src, i);
            continue;
        }
        if ch == b';' {
            // Standalone at-rule statement like `@import ...;` or `@charset ...;` — strip external imports safely.
            prelude_start = i + 1;
            i += 1;
            continue;
        }
        if ch == b'{' {
            let prelude = src[prelude_start..i].trim();
            let block_end = find_matching_brace(src, i);
            let body = &src[i + 1..block_end];

            if prelude.starts_with('@') {
                handle_at_rule(prelude, body, base_path, top_level, out);
            } else {
                let is_root_selector = is_document_root_selector(prelude);
                let scoped = scope_selector_list(prelude);
                let decls = sanitize_declarations(body, base_path, is_root_selector);
                if !scoped.is_empty() && !decls.trim().is_empty() {
                    if inside_conditional {
                        out.push_str("  ");
                    }
                    out.push_str(&scoped);
                    out.push_str(" { ");
                    out.push_str(decls.trim());
                    out.push_str(" }\n");
                }
            }
            i = block_end + 1;
            prelude_start = i;
            continue;
        }
        i += 1;
    }
}

fn handle_at_rule(
    prelude: &str,
    body: &str,
    base_path: &str,
    top_level: &mut String,
    out: &mut String,
) {
    let lower = prelude.to_ascii_lowercase();
    if lower.starts_with("@font-face") {
        let mut decls = sanitize_font_face_declarations(body, base_path);
        if !decls.trim().is_empty() {
            if !decls.to_ascii_lowercase().contains("font-display") {
                decls.push_str(" font-display: swap;");
            }
            top_level.push_str("@font-face { ");
            top_level.push_str(decls.trim());
            top_level.push_str(" }\n");
        }
        return;
    }
    if lower.starts_with("@media") || lower.starts_with("@supports") {
        let mut inner = String::new();
        process_stylesheet_block(body, base_path, true, top_level, &mut inner);
        if !inner.trim().is_empty() {
            out.push_str(prelude);
            out.push_str(" {\n");
            out.push_str(&inner);
            out.push_str("}\n");
        }
        return;
    }
    if lower.starts_with("@keyframes") || lower.starts_with("@-webkit-keyframes") {
        let mut inner = String::new();
        let bytes = body.as_bytes();
        let mut i = 0usize;
        let mut p_start = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'{' {
                let stop_sel = body[p_start..i].trim();
                let end = find_matching_brace(body, i);
                let decls = sanitize_declarations(&body[i + 1..end], base_path, false);
                if !stop_sel.is_empty() && !decls.trim().is_empty() {
                    inner.push_str("  ");
                    inner.push_str(stop_sel);
                    inner.push_str(" { ");
                    inner.push_str(decls.trim());
                    inner.push_str(" }\n");
                }
                i = end + 1;
                p_start = i;
                continue;
            }
            i += 1;
        }
        if !inner.trim().is_empty() {
            top_level.push_str(prelude);
            top_level.push_str(" {\n");
            top_level.push_str(&inner);
            top_level.push_str("}\n");
        }
    }
}

fn is_document_root_selector(prelude: &str) -> bool {
    prelude.split(',').any(|sel| {
        let trimmed = sel.trim().to_ascii_lowercase();
        matches!(trimmed.as_str(), "html" | "body" | ":root")
    })
}

fn scope_selector_list(prelude: &str) -> String {
    let mut scoped = Vec::new();
    for raw_sel in prelude.split(',') {
        let trimmed = raw_sel.trim();
        if trimmed.is_empty() {
            continue;
        }
        // Strip `@namespace` prefix if present (e.g. `epub|type` -> ignore safely)
        if trimmed.contains('|') {
            continue;
        }
        let mapped = map_root_tokens(trimmed);
        if mapped == PUBLISHER_SCOPE_CLASS
            || mapped.starts_with(&format!("{PUBLISHER_SCOPE_CLASS} "))
            || mapped.starts_with(&format!("{PUBLISHER_SCOPE_CLASS}."))
            || mapped.starts_with(&format!("{PUBLISHER_SCOPE_CLASS}:"))
        {
            scoped.push(mapped);
        } else {
            scoped.push(format!("{PUBLISHER_SCOPE_CLASS} {mapped}"));
        }
    }
    scoped.join(", ")
}

fn map_root_tokens(selector: &str) -> String {
    let parts: Vec<&str> = selector.split_whitespace().collect();
    if parts.is_empty() {
        return String::new();
    }
    let mut out = Vec::with_capacity(parts.len());
    for (idx, part) in parts.iter().enumerate() {
        let lower = part.to_ascii_lowercase();
        if idx == 0 && (lower == "html" || lower == "body" || lower == ":root") {
            out.push(PUBLISHER_SCOPE_CLASS.to_string());
        } else if idx == 0
            && (lower.starts_with("body.")
                || lower.starts_with("body#")
                || lower.starts_with("body:")
                || lower.starts_with("html.")
                || lower.starts_with("html:"))
        {
            let rest = &part[4..];
            out.push(format!("{PUBLISHER_SCOPE_CLASS}{rest}"));
        } else if lower == "html" || lower == "body" {
            // Subsequent descendant `html body` collapses to scope root
            continue;
        } else {
            out.push((*part).to_string());
        }
    }
    if out.is_empty() {
        PUBLISHER_SCOPE_CLASS.to_string()
    } else {
        out.join(" ")
    }
}

fn sanitize_font_face_declarations(body: &str, base_path: &str) -> String {
    let mut out = String::new();
    for decl in split_declarations(body) {
        let Some((prop_raw, val_raw)) = decl.split_once(':') else {
            continue;
        };
        let prop = prop_raw.trim().to_ascii_lowercase();
        let val = val_raw.trim();
        if val.is_empty() {
            continue;
        }
        if matches!(
            prop.as_str(),
            "font-family"
                | "font-style"
                | "font-weight"
                | "font-stretch"
                | "font-display"
                | "unicode-range"
        ) {
            if !has_unsafe_css_value(val) {
                out.push_str(&format!("{prop}: {val}; "));
            }
        } else if prop == "src" {
            let rewritten = rewrite_css_urls(val, base_path, true);
            if !rewritten.trim().is_empty() && !has_unsafe_css_value(&rewritten) {
                out.push_str(&format!("src: {rewritten}; "));
            }
        }
    }
    out
}

fn sanitize_declarations(body: &str, base_path: &str, is_root_selector: bool) -> String {
    let mut out = String::new();
    for decl in split_declarations(body) {
        let Some((prop_raw, val_raw)) = decl.split_once(':') else {
            continue;
        };
        let prop = prop_raw.trim().to_ascii_lowercase();
        let val = val_raw.trim();
        if prop.is_empty() || val.is_empty() || has_unsafe_css_value(val) {
            continue;
        }
        if !is_allowed_css_property(&prop, is_root_selector) {
            continue;
        }
        if is_neutral_canvas_override(&prop, val) {
            continue;
        }
        let rewritten = rewrite_css_urls(val, base_path, false);
        if rewritten.trim().is_empty() {
            continue;
        }
        out.push_str(&format!("{prop}: {rewritten}; "));
    }
    out
}

fn is_neutral_canvas_override(prop: &str, val: &str) -> bool {
    let norm: String = val
        .to_ascii_lowercase()
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let v = norm.trim_end_matches("!important");
    if prop == "background-color" || prop == "background" {
        return matches!(v, "#fff" | "#ffffff" | "white" | "rgb(255,255,255)");
    }
    if prop == "color" {
        return matches!(v, "#000" | "#000000" | "black" | "rgb(0,0,0)");
    }
    false
}

fn is_allowed_css_property(prop: &str, is_root_selector: bool) -> bool {
    // Document root selectors (`body`, `html`, `:root`) must never override OmniView's
    // reading canvas background, theme foreground, viewport dimensions, or scroll/column geometry.
    if is_root_selector
        && matches!(
            prop,
            "background"
                | "background-color"
                | "background-image"
                | "color"
                | "width"
                | "height"
                | "min-width"
                | "max-width"
                | "min-height"
                | "max-height"
                | "margin"
                | "margin-top"
                | "margin-bottom"
                | "margin-left"
                | "margin-right"
                | "margin-inline"
                | "margin-block"
                | "padding"
                | "padding-top"
                | "padding-bottom"
                | "padding-left"
                | "padding-right"
                | "overflow"
                | "overflow-x"
                | "overflow-y"
                | "position"
                | "column-count"
                | "columns"
        )
    {
        return false;
    }

    // Disallow shell-escaping positioning & layout hijacking
    if matches!(prop, "position" | "z-index" | "behavior" | "-moz-binding") {
        return false;
    }

    // Explicitly disallow external resource/frame injection vectors; allow standard EPUB styling
    prop.starts_with("font")
        || prop.starts_with("text-")
        || prop.starts_with("line-")
        || prop.starts_with("letter-")
        || prop.starts_with("word-")
        || prop.starts_with("margin")
        || prop.starts_with("padding")
        || prop.starts_with("border")
        || prop.starts_with("background")
        || prop.starts_with("list-")
        || prop.starts_with("break-")
        || prop.starts_with("page-break-")
        || prop.starts_with("ruby-")
        || prop.starts_with("-webkit-ruby-")
        || prop.starts_with("-webkit-writing-mode")
        || prop.starts_with("-epub-")
        || matches!(
            prop,
            "color"
                | "opacity"
                | "display"
                | "visibility"
                | "float"
                | "clear"
                | "vertical-align"
                | "white-space"
                | "overflow-wrap"
                | "overflow-x"
                | "hyphens"
                | "width"
                | "min-width"
                | "max-width"
                | "height"
                | "min-height"
                | "max-height"
                | "inline-size"
                | "max-inline-size"
                | "block-size"
                | "max-block-size"
                | "box-sizing"
                | "box-shadow"
                | "orphans"
                | "widows"
                | "writing-mode"
                | "direction"
                | "unicode-bidi"
                | "table-layout"
                | "border-collapse"
                | "border-spacing"
                | "caption-side"
                | "empty-cells"
                | "quotes"
                | "counter-reset"
                | "counter-increment"
                | "content"
                | "object-fit"
                | "flex"
                | "flex-direction"
                | "flex-wrap"
                | "align-items"
                | "justify-content"
                | "gap"
                | "grid-template-columns"
                | "fill"
                | "stroke"
                | "stroke-width"
        )
}

fn has_unsafe_css_value(val: &str) -> bool {
    let lower = val.to_ascii_lowercase();
    lower.contains("expression(")
        || lower.contains("javascript:")
        || lower.contains("vbscript:")
        || lower.contains("-moz-binding")
        || lower.contains("</style")
}

/// Rewrites `url(...)` tokens to `omniview-epub://res/<archive_path>` and strips any external
/// `http://`, `https://`, `//`, or unsafe `data:` URLs.
fn rewrite_css_urls(val: &str, base_path: &str, allow_fonts: bool) -> String {
    let lower = val.to_ascii_lowercase();
    if !lower.contains("url(") {
        return val.to_string();
    }
    let mut out = String::with_capacity(val.len() + 32);
    let mut cursor = 0usize;

    while let Some(rel) = lower[cursor..].find("url(") {
        let start = cursor + rel;
        out.push_str(&val[cursor..start]);

        let after_paren = start + 4;
        let Some(close_rel) = find_closing_paren(&val[after_paren..]) else {
            return String::new();
        };
        let raw_inner = val[after_paren..after_paren + close_rel].trim();
        let unquoted = raw_inner.trim_matches(|c| c == '"' || c == '\'').trim();
        let inner_lower = unquoted.to_ascii_lowercase();

        if unquoted.is_empty()
            || inner_lower.starts_with("http://")
            || inner_lower.starts_with("https://")
            || inner_lower.starts_with("//")
            || inner_lower.starts_with("javascript:")
        {
            return String::new();
        }
        if inner_lower.starts_with("data:") {
            let safe_data = inner_lower.starts_with("data:image/png;")
                || inner_lower.starts_with("data:image/jpeg;")
                || inner_lower.starts_with("data:image/gif;")
                || inner_lower.starts_with("data:image/webp;")
                || (allow_fonts && inner_lower.starts_with("data:font/"));
            if !safe_data {
                return String::new();
            }
            out.push_str("url(\"");
            out.push_str(unquoted);
            out.push_str("\")");
        } else {
            let path_part = unquoted.split(['#', '?']).next().unwrap_or("");
            let Some(resolved) = resolve_relative_archive_path(base_path, path_part) else {
                return String::new();
            };
            out.push_str("url(\"");
            out.push_str(RES_PREFIX);
            out.push_str(&resolved);
            out.push_str("\")");
        }

        cursor = after_paren + close_rel + 1;
    }
    out.push_str(&val[cursor..]);
    out
}

fn strip_css_comments(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            let end = skip_quoted(input, i);
            out.push_str(&input[i..end]);
            i = end;
            continue;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            if let Some(close) = input[i + 2..].find("*/") {
                i = i + 2 + close + 2;
                continue;
            }
            break;
        }
        if let Some(ch) = input[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

fn skip_quoted(src: &str, start: usize) -> usize {
    let quote = src.as_bytes()[start];
    let bytes = src.as_bytes();
    let mut i = start + 1;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 1 < bytes.len() {
            i += 2;
            continue;
        }
        if bytes[i] == quote {
            return i + 1;
        }
        i += 1;
    }
    bytes.len()
}

fn find_matching_brace(src: &str, open_idx: usize) -> usize {
    let bytes = src.as_bytes();
    let mut depth = 0usize;
    let mut i = open_idx;
    while i < bytes.len() {
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            i = skip_quoted(src, i);
            continue;
        }
        if bytes[i] == b'{' {
            depth += 1;
        } else if bytes[i] == b'}' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return i;
            }
        }
        i += 1;
    }
    bytes.len().saturating_sub(1)
}

fn find_closing_paren(src: &str) -> Option<usize> {
    let bytes = src.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            i = skip_quoted(src, i);
            continue;
        }
        if bytes[i] == b')' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn split_declarations(body: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let bytes = body.as_bytes();
    let mut i = 0usize;
    let mut start = 0usize;
    let mut paren_depth = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            i = skip_quoted(body, i);
            continue;
        }
        if bytes[i] == b'(' {
            paren_depth += 1;
        } else if bytes[i] == b')' {
            paren_depth = paren_depth.saturating_sub(1);
        } else if bytes[i] == b';' && paren_depth == 0 {
            out.push(&body[start..i]);
            start = i + 1;
        }
        i += 1;
    }
    if start < body.len() {
        out.push(&body[start..]);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_publisher_css_rewrites_urls_and_strips_external_trackers() {
        let raw = r#"
            @import url("https://evil.example/track.css");
            @font-face {
                font-family: "BookSerif";
                src: url("../fonts/book.woff2") format("woff2");
            }
            body { background-color: #ffffff; color: #000000; font-family: "BookSerif", serif; }
            .callout, div.note > p { border-left: 4px solid #3b82f6; background: #eff6ff; }
            .tracker { background-image: url("https://tracker.example/px.gif"); }
            .evil { width: expression(alert(1)); position: fixed; }
        "#;

        let scoped = sanitize_and_scope_css(raw, "OEBPS/styles/main.css");
        assert!(!scoped.contains("evil.example"));
        assert!(!scoped.contains("tracker.example"));
        assert!(!scoped.contains("expression("));
        assert!(!scoped.contains("position: fixed"));
        assert!(scoped.contains("url(\"omniview-epub://res/OEBPS/fonts/book.woff2\")"));
        assert!(scoped.contains("font-display: swap;"));
        // body must not override canvas bg/fg, but font-family survives scoped to .ov-epub-publisher
        assert!(scoped.contains(".ov-epub-publisher { font-family: \"BookSerif\", serif; }"));
        assert!(!scoped.contains("background-color: #ffffff"));
        assert!(scoped.contains(".ov-epub-publisher .callout, .ov-epub-publisher div.note > p"));
    }

    #[test]
    fn sanitizes_inline_style_attributes() {
        let clean = sanitize_inline_style(
            "text-align: center; position: fixed; color: #b91c1c; background-image: url(https://evil.test/x.png)",
            "OEBPS/text/ch1.xhtml",
        )
        .unwrap();
        assert!(clean.contains("text-align: center;"));
        assert!(clean.contains("color: #b91c1c;"));
        assert!(!clean.contains("position"));
        assert!(!clean.contains("evil.test"));
    }
}

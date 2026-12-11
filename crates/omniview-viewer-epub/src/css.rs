use crate::archive::resolve_relative_archive_path;
use std::collections::HashSet;

const RES_PREFIX: &str = "omniview-epub://res/";
const MAX_IMPORT_DEPTH: usize = 8;
pub const PUBLISHER_SCOPE_CLASS: &str = ".ov-epub-publisher";

pub type CssImportResolver<'a> = dyn Fn(&str) -> Option<String> + 'a;

/// Sanitizes an EPUB CSS stylesheet, rewrites internal `url(...)` references to `omniview-epub://res/`,
/// strips external URLs/dangerous expressions, adds `font-display: swap` to `@font-face`, and scopes
/// all style rules under `.ov-epub-publisher` so publisher styles never leak into the app shell.
pub fn sanitize_and_scope_css(raw_css: &str, css_base_path: &str) -> String {
    sanitize_and_scope_css_with_imports(raw_css, css_base_path, None)
}

/// Sanitizes an EPUB CSS stylesheet and expands relative archive-internal `@import` rules
/// via `resolver` (up to `MAX_IMPORT_DEPTH`, with cycle & duplicate protection).
pub fn sanitize_and_scope_css_with_imports(
    raw_css: &str,
    css_base_path: &str,
    resolver: Option<&CssImportResolver<'_>>,
) -> String {
    let no_comments = strip_css_comments(raw_css);
    let mut top_level = String::new();
    let mut layered_rules = String::with_capacity(no_comments.len() + 128);
    let mut active_stack = HashSet::new();
    active_stack.insert(css_base_path.to_ascii_lowercase());
    let mut seen_imports = HashSet::new();
    let mut ctx = ImportCtx {
        resolver,
        depth: 0,
        active_stack: &mut active_stack,
        seen_imports: &mut seen_imports,
    };
    process_stylesheet_block(
        &no_comments,
        css_base_path,
        false,
        &mut ctx,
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

struct ImportCtx<'a> {
    resolver: Option<&'a CssImportResolver<'a>>,
    depth: usize,
    active_stack: &'a mut HashSet<String>,
    seen_imports: &'a mut HashSet<String>,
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

/// Raw top-level structure of a stylesheet for light inspection (no sanitizing or scoping).
#[derive(Debug, Default)]
pub(crate) struct StylesheetOutline {
    /// `@import` targets in source order (unresolved, as written).
    pub imports: Vec<String>,
    /// `(selector list, declaration block)` of top-level style rules in source order.
    /// Rules nested in `@media` / `@supports` are not included.
    pub rules: Vec<(String, String)>,
}

pub(crate) fn outline_stylesheet(raw_css: &str) -> StylesheetOutline {
    let src = strip_css_comments(raw_css);
    let bytes = src.as_bytes();
    let mut outline = StylesheetOutline::default();
    let mut i = 0usize;
    let mut prelude_start = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'"' | b'\'' => {
                i = skip_quoted(&src, i);
                continue;
            }
            b';' => {
                if let Some((href, _)) = parse_css_import(&src[prelude_start..i]) {
                    outline.imports.push(href);
                }
                prelude_start = i + 1;
            }
            b'{' => {
                let end = find_matching_brace(&src, i);
                let prelude = src[prelude_start..i].trim();
                if !prelude.starts_with('@') {
                    outline
                        .rules
                        .push((prelude.to_string(), src[i + 1..end].to_string()));
                }
                i = end + 1;
                prelude_start = i;
                continue;
            }
            _ => {}
        }
        i += 1;
    }
    outline
}

fn process_stylesheet_block(
    src: &str,
    base_path: &str,
    inside_conditional: bool,
    ctx: &mut ImportCtx<'_>,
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
            let stmt = src[prelude_start..i].trim();
            if !inside_conditional {
                try_expand_import(stmt, base_path, ctx, top_level, out);
            }
            prelude_start = i + 1;
            i += 1;
            continue;
        }
        if ch == b'{' {
            let prelude = src[prelude_start..i].trim();
            let block_end = find_matching_brace(src, i);
            let body = &src[i + 1..block_end];

            if prelude.starts_with('@') {
                handle_at_rule(prelude, body, base_path, ctx, top_level, out);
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

fn try_expand_import(
    stmt: &str,
    base_path: &str,
    ctx: &mut ImportCtx<'_>,
    top_level: &mut String,
    out: &mut String,
) {
    let Some(resolver) = ctx.resolver else {
        return;
    };
    if ctx.depth >= MAX_IMPORT_DEPTH {
        return;
    }
    let Some((raw_href, media_query)) = parse_css_import(stmt) else {
        return;
    };
    let lower_href = raw_href.to_ascii_lowercase();
    if lower_href.is_empty()
        || lower_href.starts_with("http://")
        || lower_href.starts_with("https://")
        || lower_href.starts_with("//")
        || lower_href.starts_with("data:")
        || lower_href.starts_with("javascript:")
        || lower_href.starts_with("vbscript:")
    {
        return;
    }
    let Some(resolved) = resolve_relative_archive_path(base_path, &raw_href) else {
        return;
    };
    let resolved_lower = resolved.to_ascii_lowercase();
    if ctx.active_stack.contains(&resolved_lower) {
        return;
    }
    let dedup_key = match &media_query {
        Some(mq) => format!("{resolved_lower}::{mq}"),
        None => resolved_lower.clone(),
    };
    if !ctx.seen_imports.insert(dedup_key) {
        return;
    }
    let Some(imported_raw) = resolver(&resolved) else {
        return;
    };
    let imported_clean = strip_css_comments(&imported_raw);
    ctx.active_stack.insert(resolved_lower.clone());
    ctx.depth += 1;
    if let Some(mq) = media_query {
        let mut inner = String::new();
        process_stylesheet_block(&imported_clean, &resolved, true, ctx, top_level, &mut inner);
        if !inner.trim().is_empty() {
            out.push_str("@media ");
            out.push_str(&mq);
            out.push_str(" {\n");
            out.push_str(&inner);
            out.push_str("}\n");
        }
    } else {
        process_stylesheet_block(&imported_clean, &resolved, false, ctx, top_level, out);
    }
    ctx.depth -= 1;
    ctx.active_stack.remove(&resolved_lower);
}

fn parse_css_import(stmt: &str) -> Option<(String, Option<String>)> {
    let trimmed = stmt.trim();
    if !trimmed
        .get(..7)
        .is_some_and(|s| s.eq_ignore_ascii_case("@import"))
    {
        return None;
    }
    let after_kw = trimmed[7..].trim_start();
    if after_kw.is_empty() {
        return None;
    }

    let (href, rest) = if after_kw
        .get(..4)
        .is_some_and(|s| s.eq_ignore_ascii_case("url("))
    {
        let inner_start = 4;
        let close_rel = find_closing_paren(&after_kw[inner_start..])?;
        let raw = after_kw[inner_start..inner_start + close_rel].trim();
        let unquoted = raw.trim_matches(|c| c == '"' || c == '\'').trim();
        (
            unquoted.to_string(),
            after_kw[inner_start + close_rel + 1..].trim(),
        )
    } else {
        let quote = after_kw
            .chars()
            .next()
            .filter(|c| *c == '"' || *c == '\'')?;
        let end = skip_quoted(after_kw, 0);
        if end < 2 || after_kw.as_bytes()[end - 1] != quote as u8 {
            return None;
        }
        let unquoted = after_kw[1..end - 1].trim();
        (unquoted.to_string(), after_kw[end..].trim())
    };

    if href.is_empty() {
        return None;
    }
    let media_query = if rest.is_empty() || has_unsafe_css_value(rest) || rest.contains('{') {
        None
    } else {
        Some(rest.to_string())
    };
    Some((href, media_query))
}

fn handle_at_rule(
    prelude: &str,
    body: &str,
    base_path: &str,
    ctx: &mut ImportCtx<'_>,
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
        process_stylesheet_block(body, base_path, true, ctx, top_level, &mut inner);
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
        if !is_allowed_css_declaration(&prop, val, is_root_selector) {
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

fn is_allowed_css_declaration(prop: &str, val: &str, is_root_selector: bool) -> bool {
    if prop.starts_with("--") {
        return prop.len() > 2
            && prop
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    }

    if prop == "position" {
        if is_root_selector {
            return false;
        }
        let norm = val
            .to_ascii_lowercase()
            .trim()
            .trim_end_matches("!important")
            .trim()
            .to_string();
        return matches!(norm.as_str(), "relative" | "static");
    }

    is_allowed_css_property(prop, is_root_selector)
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
                | "row-gap"
                | "column-gap"
                | "grid-template-columns"
                | "transform"
                | "transform-origin"
                | "fill"
                | "stroke"
                | "stroke-width"
                | "stroke-dasharray"
                | "stroke-dashoffset"
                | "stroke-linecap"
                | "stroke-linejoin"
                | "fill-opacity"
                | "stroke-opacity"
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

/// Rewrites every resource reference in a declaration value to `omniview-epub://res/<archive_path>`
/// and drops the whole declaration (empty result) when any reference points outside the book.
///
/// Besides `url(...)` tokens this covers the forms a browser also fetches: bare string arguments of
/// `image-set()` / `-webkit-image-set()`, `image()` / `src()`, and function names spelled with CSS
/// escapes (`\75 rl(` is a real `url(` to the CSS tokenizer).
fn rewrite_css_urls(val: &str, base_path: &str, allow_fonts: bool) -> String {
    let Some(normalized) = normalize_resource_references(val) else {
        return String::new();
    };
    rewrite_url_tokens(&normalized, base_path, allow_fonts)
}

/// Pre-pass over a declaration value before `url(...)` rewriting.
///
/// Returns `None` when the declaration must be dropped. Bare strings passed to `image-set()` are
/// wrapped as `url(<string>)`, so the single `url()` rule set decides whether they stay.
fn normalize_resource_references(val: &str) -> Option<String> {
    let bytes = val.as_bytes();
    let mut out = String::with_capacity(val.len() + 16);
    let mut depth = 0usize;
    // Paren depths at which an `image-set(` argument list is open.
    let mut image_set_depths: Vec<usize> = Vec::new();
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b == b'"' || b == b'\'' {
            let end = skip_quoted(val, i);
            let raw = &val[i..end];
            if string_references_remote(&decode_css_escapes(string_token_inner(raw))) {
                return None;
            }
            if image_set_depths.last() == Some(&depth) {
                out.push_str("url(");
                out.push_str(raw);
                out.push(')');
            } else {
                out.push_str(raw);
            }
            i = end;
            continue;
        }
        if is_css_ident_start(val, i) {
            let (end, has_escape) = scan_css_ident(val, i);
            let name_raw = &val[i..end];
            if bytes.get(end) != Some(&b'(') {
                out.push_str(name_raw);
                i = end;
                continue;
            }
            // Legitimate stylesheets never escape function names; an escaped one only serves to
            // hide `url(` / `image-set(` from naive scanners.
            if has_escape {
                return None;
            }
            let name = name_raw.to_ascii_lowercase();
            if name == "url" {
                let close = find_closing_paren(&val[end + 1..])?;
                let token_end = end + 1 + close + 1;
                out.push_str(&val[i..token_end]);
                i = token_end;
                continue;
            }
            if matches!(name.as_str(), "src" | "image" | "element" | "-moz-element") {
                return None;
            }
            let in_image_set = image_set_depths.last() == Some(&depth);
            if in_image_set && name != "type" && !name.ends_with("gradient") {
                // `var()` / `attr()` / `env()` could smuggle an unchecked string into image-set().
                return None;
            }
            out.push_str(name_raw);
            out.push('(');
            depth += 1;
            if name == "image-set" || name == "-webkit-image-set" {
                image_set_depths.push(depth);
            }
            i = end + 1;
            continue;
        }
        if b == b'(' {
            depth += 1;
        } else if b == b')' {
            if image_set_depths.last() == Some(&depth) {
                image_set_depths.pop();
            }
            depth = depth.saturating_sub(1);
        }
        let Some(ch) = val[i..].chars().next() else {
            break;
        };
        out.push(ch);
        i += ch.len_utf8();
    }
    Some(out)
}

fn string_token_inner(raw: &str) -> &str {
    let Some(quote) = raw.chars().next() else {
        return raw;
    };
    let body = &raw[quote.len_utf8()..];
    body.strip_suffix(quote).unwrap_or(body)
}

/// Whether a CSS string would resolve to another origin if a browser used it as a URL.
///
/// Mirrors the WHATWG URL parser's leniency: tabs/newlines are removed, `\` counts as `/`, and
/// leading/trailing C0 controls and spaces are trimmed.
fn string_references_remote(decoded: &str) -> bool {
    let cleaned: String = decoded
        .chars()
        .filter(|c| !matches!(c, '\t' | '\n' | '\r'))
        .map(|c| if c == '\\' { '/' } else { c })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c <= ' ');
    trimmed.starts_with("//") || trimmed.contains("://")
}

/// Decodes CSS escapes (`\HEX{1,6}` + optional whitespace, `\<newline>`, `\<char>`).
fn decode_css_escapes(src: &str) -> String {
    if !src.contains('\\') {
        return src.to_string();
    }
    let mut out = String::with_capacity(src.len());
    let mut chars = src.chars().peekable();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        let Some(&next) = chars.peek() else {
            break;
        };
        if next.is_ascii_hexdigit() {
            let mut code = 0u32;
            let mut digits = 0;
            while digits < 6 {
                match chars.peek().and_then(|h| h.to_digit(16)) {
                    Some(d) => {
                        code = code * 16 + d;
                        digits += 1;
                        chars.next();
                    }
                    None => break,
                }
            }
            if matches!(chars.peek(), Some(' ' | '\t' | '\n' | '\r' | '\u{c}')) {
                chars.next();
            }
            out.push(
                char::from_u32(code)
                    .filter(|&ch| ch != '\0')
                    .unwrap_or('\u{fffd}'),
            );
        } else if next == '\n' {
            chars.next();
        } else {
            out.push(next);
            chars.next();
        }
    }
    out
}

fn is_css_ident_start(src: &str, i: usize) -> bool {
    let bytes = src.as_bytes();
    match bytes[i] {
        b'a'..=b'z' | b'A'..=b'Z' | b'_' | b'-' => true,
        b'\\' => bytes.get(i + 1).is_some_and(|&n| n != b'\n'),
        b if b >= 0x80 => true,
        _ => false,
    }
}

/// Scans an identifier starting at `start`; returns its end and whether it used escapes.
fn scan_css_ident(src: &str, start: usize) -> (usize, bool) {
    let bytes = src.as_bytes();
    let mut i = start;
    let mut has_escape = false;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'-' {
            i += 1;
        } else if b == b'\\' {
            if bytes.get(i + 1).is_none_or(|&n| n == b'\n') {
                break;
            }
            has_escape = true;
            i += 1;
            if bytes[i].is_ascii_hexdigit() {
                let mut digits = 0;
                while i < bytes.len() && digits < 6 && bytes[i].is_ascii_hexdigit() {
                    i += 1;
                    digits += 1;
                }
                if i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r' | 0x0c) {
                    i += 1;
                }
            } else if let Some(ch) = src[i..].chars().next() {
                i += ch.len_utf8();
            }
        } else if b >= 0x80 {
            match src[i..].chars().next() {
                Some(ch) => i += ch.len_utf8(),
                None => break,
            }
        } else {
            break;
        }
    }
    (i, has_escape)
}

/// Rewrites `url(...)` tokens to `omniview-epub://res/<archive_path>` and strips any external
/// `http://`, `https://`, `//`, or unsafe `data:` URLs.
fn rewrite_url_tokens(val: &str, base_path: &str, allow_fonts: bool) -> String {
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
        } else if unquoted.starts_with('#') {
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

/// Returns the byte index of the `}` closing the block opened at `open_idx`.
///
/// An unclosed block runs to the end of the stylesheet (CSS Syntax Level 3 §5.4.8 auto-closes
/// blocks at EOF), so the result is then `src.len()`. Callers slice the body as
/// `&src[open_idx + 1..end]`, which stays in bounds and on a character boundary either way.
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
    bytes.len()
}

fn find_closing_paren(src: &str) -> Option<usize> {
    let bytes = src.as_bytes();
    let mut i = 0usize;
    let mut depth = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            i = skip_quoted(src, i);
            continue;
        }
        if bytes[i] == b'(' {
            depth += 1;
        } else if bytes[i] == b')' {
            if depth == 0 {
                return Some(i);
            }
            depth -= 1;
        }
        i += 1;
    }
    None
}

pub(crate) fn split_declarations(body: &str) -> Vec<&str> {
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

    #[test]
    fn expands_relative_css_imports_preserves_vars_and_relative_position() {
        let main_css = r#"
            @import "base.css";
            @import url("https://tracker.example/ext.css");
            :root { --note-bg: #eef2ff; }
            .note {
                position: relative;
                background-color: var(--note-bg);
                fill: url(#grad1);
            }
            .pinned { position: fixed; }
        "#;
        let base_css = r#"
            @import "main.css";
            p { line-height: 1.65; }
        "#;
        let out = sanitize_and_scope_css_with_imports(
            main_css,
            "OEBPS/styles/main.css",
            Some(&|path| {
                if path == "OEBPS/styles/base.css" {
                    Some(base_css.to_string())
                } else {
                    None
                }
            }),
        );
        assert!(out.contains("line-height: 1.65;"));
        assert!(!out.contains("tracker.example"));
        assert!(out.contains("--note-bg: #eef2ff;"));
        assert!(out.contains("background-color: var(--note-bg);"));
        assert!(out.contains("position: relative;"));
        assert!(!out.contains("position: fixed;"));
        assert!(out.contains("url(\"#grad1\")"));
    }

    #[test]
    fn preserves_nested_parens_in_unquoted_urls_and_handles_multibyte_import_prefix() {
        let css = r#"
            @import "中文样式.css";
            @规则_非ASCII {};
            .badge { background-image: url(../images/epub_(2).png); }
        "#;
        let out = sanitize_and_scope_css(css, "OEBPS/styles/main.css");
        assert!(out.contains("omniview-epub://res/OEBPS/images/epub_(2).png"));
        assert!(parse_css_import("@中文").is_none());
    }

    #[test]
    fn auto_closes_unterminated_blocks_at_end_of_stylesheet_without_panicking() {
        // `{` as the very last byte used to produce a reversed slice range.
        assert_eq!(sanitize_and_scope_css("p {", "OEBPS/s.css"), "");
        let ascii_tail = sanitize_and_scope_css("p { color: #b91c1c", "OEBPS/s.css");
        assert!(ascii_tail.contains(".ov-epub-publisher p { color: #b91c1c; }"));
        // A multibyte final character used to split a UTF-8 sequence.
        let cjk_tail = sanitize_and_scope_css("p { font-family: 宋体", "OEBPS/s.css");
        assert!(cjk_tail.contains("font-family: 宋体;"));
        let nested = sanitize_and_scope_css("@media screen { p { text-indent: 2em", "OEBPS/s.css");
        assert!(nested.contains("text-indent: 2em;"));
        let keyframes =
            sanitize_and_scope_css("@keyframes fade { from { opacity: 0", "OEBPS/s.css");
        assert!(keyframes.contains("opacity: 0;"));
        let keyframes_cjk = sanitize_and_scope_css("@keyframes 淡 { from {", "OEBPS/s.css");
        assert!(!keyframes_cjk.contains("from {"));
        assert_eq!(sanitize_and_scope_css("{", "OEBPS/s.css"), "");
        assert_eq!(sanitize_and_scope_css("a{b{c{", "OEBPS/s.css"), "");
    }

    #[test]
    fn drops_remote_image_set_strings_and_escaped_resource_functions() {
        let hostile = [
            r#".a { background-image: image-set("https://t.example/a.png" 1x); }"#,
            r#".a { background-image: -webkit-image-set('//t.example/a.png' 1x); }"#,
            r#".a { background-image: image-set("\68 ttps://t.example/a.png" 1x); }"#,
            r#".a { background-image: image-set("https:\\\\t.example/a.png" 1x); }"#,
            r#".a { background: \75 rl(https://t.example/a.png); }"#,
            r#".a { background: u\72l("https://t.example/a.png"); }"#,
            r#".a { background-image: image-s\65t("a.png" 1x); }"#,
            r#".a { background-image: src("https://t.example/a.png"); }"#,
            r#".a { background-image: image("https://t.example/a.png"); }"#,
            r#".a { --bg: "https://t.example/a.png"; }"#,
            r#".a { background-image: image-set(var(--bg) 1x); }"#,
            r#".a { --bg: image-set("//t.example/a.png" 1x); }"#,
        ];
        for css in hostile {
            let out = sanitize_and_scope_css(css, "OEBPS/styles/main.css");
            assert!(
                !out.contains("t.example"),
                "leaked remote reference: {css} -> {out}"
            );
            assert!(
                !out.contains("image-set(var"),
                "kept unchecked image-set: {css} -> {out}"
            );
            assert!(
                !out.contains("a.png"),
                "kept hostile declaration: {css} -> {out}"
            );
        }

        let inline = sanitize_inline_style(
            r#"color: #b91c1c; background-image: image-set("https://t.example/a.png" 1x)"#,
            "OEBPS/text/ch1.xhtml",
        )
        .unwrap();
        assert_eq!(inline, "color: #b91c1c;");
        assert!(
            sanitize_inline_style(r"background: \75 rl(//t.example/x)", "OEBPS/ch.xhtml").is_none()
        );
    }

    #[test]
    fn rewrites_local_image_set_strings_and_keeps_escaped_text() {
        let css = r#"
            .hero { background-image: image-set("../img/a.png" 1x, url("../img/a@2x.png") 2x, "../img/a.avif" type("image/avif") 1x); }
            .q::before { content: "\201C"; }
            .song { font-family: "\5B8B\4F53", serif; }
            .plain { font-family: \5B8B\4F53; }
            .grad { background-image: image-set(linear-gradient(red, blue) 1x); }
        "#;
        let out = sanitize_and_scope_css(css, "OEBPS/styles/main.css");
        assert!(out.contains(
            r#"image-set(url("omniview-epub://res/OEBPS/img/a.png") 1x, url("omniview-epub://res/OEBPS/img/a@2x.png") 2x, url("omniview-epub://res/OEBPS/img/a.avif") type("image/avif") 1x)"#
        ));
        assert!(out.contains(r#"content: "\201C";"#));
        assert!(out.contains(r#"font-family: "\5B8B\4F53", serif;"#));
        assert!(out.contains(r"font-family: \5B8B\4F53;"));
        assert!(out.contains("image-set(linear-gradient(red, blue) 1x)"));
    }
}

use omniview_core::AppError;
use roxmltree::{Document, Node};

const DANGEROUS_ELEMENTS: &[&str] = &[
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "audio",
    "video",
    "canvas",
    "link",
    "meta",
    "base",
];

const URI_ATTRS: &[&str] = &["href", "src", "action", "formaction", "poster"];
const XLINK_NS: &str = "http://www.w3.org/1999/xlink";

/// Sanitizes SVG markup via structured XML DOM parsing (`roxmltree`), removing active scripts,
/// dangerous elements, `on*` event handlers, external network URLs, and unsafe CSS `@import`/`url(...)`.
pub fn sanitize_svg(raw: &[u8]) -> Result<(Vec<u8>, u32, u32), AppError> {
    let text = std::str::from_utf8(raw)
        .map_err(|_| AppError::corrupted_document("invalid UTF-8 in SVG document"))?;

    let doc = Document::parse(text)
        .map_err(|e| AppError::corrupted_document(format!("malformed SVG XML: {e}")))?;
    let root = doc.root_element();
    if !root.tag_name().name().eq_ignore_ascii_case("svg") {
        return Err(AppError::corrupted_document("missing <svg> root element"));
    }

    let (width, height) = parse_svg_dimensions_from_root(root);
    let mut out = String::with_capacity(text.len());
    serialize_safe_node(root, &mut out, true);
    Ok((out.into_bytes(), width, height))
}

fn serialize_safe_node(node: Node<'_, '_>, out: &mut String, is_root: bool) {
    if node.is_text() {
        if let Some(txt) = node.text() {
            push_escaped_text(txt, out);
        }
        return;
    }
    if !node.is_element() {
        return;
    }

    let tag_name = node.tag_name().name();
    let tag_lower = tag_name.to_ascii_lowercase();
    if DANGEROUS_ELEMENTS.contains(&tag_lower.as_str()) {
        return;
    }

    out.push('<');
    out.push_str(tag_name);

    if is_root {
        let mut has_default_ns = false;
        let mut has_xlink_ns = false;
        for ns in node.namespaces() {
            match ns.name() {
                None => {
                    has_default_ns = true;
                    out.push_str(" xmlns=\"");
                    push_escaped_attr(ns.uri(), out);
                    out.push('"');
                }
                Some(prefix) => {
                    if prefix == "xlink" {
                        has_xlink_ns = true;
                    }
                    out.push_str(" xmlns:");
                    out.push_str(prefix);
                    out.push_str("=\"");
                    push_escaped_attr(ns.uri(), out);
                    out.push('"');
                }
            }
        }
        if !has_default_ns {
            out.push_str(" xmlns=\"http://www.w3.org/2000/svg\"");
        }
        if !has_xlink_ns && doc_uses_xlink(node) {
            out.push_str(" xmlns:xlink=\"http://www.w3.org/1999/xlink\"");
        }
    }

    for attr in node.attributes() {
        let attr_local = attr.name();
        let attr_lower = attr_local.to_ascii_lowercase();
        if attr_lower.starts_with("on") {
            continue;
        }
        let is_xlink_attr = attr.namespace() == Some(XLINK_NS);
        let full_attr_name = if is_xlink_attr {
            format!("xlink:{attr_local}")
        } else {
            attr_local.to_string()
        };

        let value = if URI_ATTRS.contains(&attr_lower.as_str()) {
            sanitize_uri_value(attr.value())
        } else if attr_lower == "style" {
            sanitize_css_text(attr.value())
        } else {
            sanitize_css_urls_only(attr.value())
        };

        out.push(' ');
        out.push_str(&full_attr_name);
        out.push_str("=\"");
        push_escaped_attr(&value, out);
        out.push('"');
    }

    if !node.has_children() {
        out.push_str("/>");
        return;
    }

    out.push('>');
    if tag_lower == "style" {
        let mut css_buf = String::new();
        for child in node.children() {
            if let Some(txt) = child.text() {
                css_buf.push_str(txt);
            }
        }
        let safe_css = sanitize_css_text(&css_buf);
        push_escaped_text(&safe_css, out);
    } else {
        for child in node.children() {
            serialize_safe_node(child, out, false);
        }
    }
    out.push_str("</");
    out.push_str(tag_name);
    out.push('>');
}

fn doc_uses_xlink(root: Node<'_, '_>) -> bool {
    root.descendants()
        .any(|n| n.is_element() && n.attributes().any(|a| a.namespace() == Some(XLINK_NS)))
}

fn sanitize_uri_value(raw: &str) -> String {
    let norm: String = raw
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .collect::<String>()
        .to_ascii_lowercase();

    if norm.is_empty() || norm.starts_with('#') {
        return raw.trim().to_string();
    }
    if norm.starts_with("data:image/png;")
        || norm.starts_with("data:image/jpeg;")
        || norm.starts_with("data:image/jpg;")
        || norm.starts_with("data:image/webp;")
        || norm.starts_with("data:image/gif;")
    {
        return raw.trim().to_string();
    }
    // Block javascript:, vbscript:, data:text/html, data:image/svg+xml, and external http(s)/ftp/file URIs
    "#".to_string()
}

fn is_dangerous_css_url(inner: &str) -> bool {
    let trimmed = inner
        .trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .chars()
        .filter(|c| !c.is_whitespace() && !c.is_control())
        .collect::<String>()
        .to_ascii_lowercase();

    if trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    if trimmed.starts_with("data:image/png;")
        || trimmed.starts_with("data:image/jpeg;")
        || trimmed.starts_with("data:image/jpg;")
        || trimmed.starts_with("data:image/webp;")
        || trimmed.starts_with("data:image/gif;")
    {
        return false;
    }
    true
}

fn sanitize_css_urls_only(input: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        if let Some(rel) = lower[i..].find("url(") {
            let abs = i + rel;
            out.push_str(&input[i..abs]);
            if let Some(close_rel) = input[abs + 4..].find(')') {
                let inner = &input[abs + 4..abs + 4 + close_rel];
                if is_dangerous_css_url(inner) {
                    out.push_str("none");
                } else {
                    out.push_str(&input[abs..abs + 4 + close_rel + 1]);
                }
                i = abs + 4 + close_rel + 1;
            } else {
                out.push_str("none");
                break;
            }
        } else {
            out.push_str(&input[i..]);
            break;
        }
    }
    out
}

fn sanitize_css_text(input: &str) -> String {
    let mut cleaned = sanitize_css_urls_only(input);
    // Strip @import rules completely
    while let Some(pos) = cleaned.to_ascii_lowercase().find("@import") {
        let end = cleaned[pos..]
            .find(';')
            .map(|r| pos + r + 1)
            .unwrap_or(cleaned.len());
        cleaned.replace_range(pos..end, "");
    }
    // Neutralize legacy expression(...) and -moz-binding
    for needle in ["expression(", "-moz-binding"] {
        while let Some(pos) = cleaned.to_ascii_lowercase().find(needle) {
            let end = cleaned[pos..]
                .find(';')
                .map(|r| pos + r + 1)
                .unwrap_or(pos + needle.len());
            cleaned.replace_range(pos..end, "");
        }
    }
    cleaned
}

fn push_escaped_text(s: &str, out: &mut String) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
}

fn push_escaped_attr(s: &str, out: &mut String) {
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
}

fn parse_svg_dimensions_from_root(root: Node<'_, '_>) -> (u32, u32) {
    let w = root.attribute("width").and_then(parse_numeric_dim);
    let h = root.attribute("height").and_then(parse_numeric_dim);
    if let (Some(wv), Some(hv)) = (w, h) {
        return (wv.max(1), hv.max(1));
    }

    if let Some(vb) = root
        .attribute("viewBox")
        .or_else(|| root.attribute("viewbox"))
    {
        let nums: Vec<f64> = vb
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<f64>().ok())
            .collect();
        if nums.len() == 4 && nums[2] > 0.0 && nums[3] > 0.0 {
            return (nums[2].round() as u32, nums[3].round() as u32);
        }
    }

    (800, 600)
}

fn parse_numeric_dim(raw: &str) -> Option<u32> {
    let trimmed = raw.trim();
    if trimmed.ends_with('%') {
        return None;
    }
    let digits: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    digits.parse::<f64>().ok().map(|v| v.round() as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strips_scripts_event_handlers_foreign_objects_and_javascript_hrefs() {
        let dirty = br#"<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="320" height="200" onload="alert(2)">
            <!-- comment -->
            <script>alert(1)</script>
            <foreignObject width="100" height="50"><body>bad</body></foreignObject>
            <style>@import url('https://evil.com/leak.css'); .a { fill: url(#grad1); background: url(https://evil.com/bg.png); }</style>
            <a href="javascript:alert(3)"><rect fill="url(#grad1)" width="10" height="10"/></a>
            <image xlink:href="https://evil.com/track.png" width="20" height="20"/>
        </svg>"#;
        let (clean_bytes, w, h) = sanitize_svg(dirty).expect("valid svg");
        assert_eq!((w, h), (320, 200));
        let clean = String::from_utf8(clean_bytes).expect("utf8");
        let lower = clean.to_ascii_lowercase();
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("foreignobject"));
        assert!(!lower.contains("onload"));
        assert!(!lower.contains("javascript:"));
        assert!(!lower.contains("@import"));
        assert!(!lower.contains("https://evil.com"));
        assert!(lower.contains("url(#grad1)"));
        assert!(lower.contains("<rect"));
    }
}

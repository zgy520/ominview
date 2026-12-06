use omniview_core::AppError;

const DANGEROUS_ELEMENTS: &[&str] = &["script", "foreignobject", "iframe", "object", "embed"];

/// Sanitizes SVG markup by removing active script/foreignObject elements, `on*` event
/// attributes, and unsafe URI schemes, and extracts intrinsic display dimensions.
pub fn sanitize_svg(raw: &[u8]) -> Result<(Vec<u8>, u32, u32), AppError> {
    let text = std::str::from_utf8(raw)
        .map_err(|_| AppError::corrupted_document("invalid UTF-8 in SVG document"))?;
    let lower_init = text.to_ascii_lowercase();
    if !lower_init.contains("<svg") {
        return Err(AppError::corrupted_document("missing <svg> root element"));
    }

    let mut cleaned = text.to_string();
    for tag in DANGEROUS_ELEMENTS {
        cleaned = strip_tag_blocks(&cleaned, tag);
        cleaned = strip_self_closing_tags(&cleaned, tag);
    }
    cleaned = strip_event_attributes(&cleaned);
    cleaned = strip_dangerous_uris(&cleaned);

    let (width, height) = parse_svg_dimensions(&cleaned);
    Ok((cleaned.into_bytes(), width, height))
}

fn strip_tag_blocks(input: &str, tag_lower: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let open_needle = format!("<{tag_lower}");
    let close_needle = format!("</{tag_lower}>");

    while cursor < input.len() {
        let lower_rest = input[cursor..].to_ascii_lowercase();
        let Some(rel_start) = find_tag_start(&lower_rest, &open_needle) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let abs_start = cursor + rel_start;
        out.push_str(&input[cursor..abs_start]);

        let after_open_lower = &lower_rest[rel_start..];
        if let Some(gt_rel) = after_open_lower.find('>') {
            // If self-closing `<tag ... />`, skip only the tag itself.
            let is_self_closing = after_open_lower[..gt_rel].trim_end().ends_with('/');
            if is_self_closing {
                cursor = abs_start + gt_rel + 1;
                continue;
            }
            if let Some(close_rel) = after_open_lower[gt_rel + 1..].find(&close_needle) {
                cursor = abs_start + gt_rel + 1 + close_rel + close_needle.len();
                continue;
            }
        }
        // Unclosed dangerous element: drop remainder defensively.
        break;
    }
    out
}

fn strip_self_closing_tags(input: &str, tag_lower: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    let open_needle = format!("<{tag_lower}");

    while cursor < input.len() {
        let lower_rest = input[cursor..].to_ascii_lowercase();
        let Some(rel_start) = find_tag_start(&lower_rest, &open_needle) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let abs_start = cursor + rel_start;
        out.push_str(&input[cursor..abs_start]);
        if let Some(gt_rel) = input[abs_start..].find('>') {
            cursor = abs_start + gt_rel + 1;
        } else {
            break;
        }
    }
    out
}

fn find_tag_start(lower_haystack: &str, open_needle: &str) -> Option<usize> {
    let mut offset = 0usize;
    while let Some(pos) = lower_haystack[offset..].find(open_needle) {
        let candidate = offset + pos;
        let next_byte = lower_haystack.as_bytes().get(candidate + open_needle.len());
        let is_boundary = matches!(
            next_byte,
            None | Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>')
        );
        if is_boundary {
            return Some(candidate);
        }
        offset = candidate + open_needle.len();
    }
    None
}

fn strip_event_attributes(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if (bytes[i] as char).is_ascii_whitespace()
            && i + 3 < bytes.len()
            && bytes[i + 1..].to_ascii_lowercase().starts_with(b"on")
        {
            let mut j = i + 3;
            while j < bytes.len()
                && (bytes[j].is_ascii_alphanumeric() || bytes[j] == b'_' || bytes[j] == b'-')
            {
                j += 1;
            }
            let mut k = j;
            while k < bytes.len() && (bytes[k] as char).is_ascii_whitespace() {
                k += 1;
            }
            if j > i + 3 && k < bytes.len() && bytes[k] == b'=' {
                k += 1;
                while k < bytes.len() && (bytes[k] as char).is_ascii_whitespace() {
                    k += 1;
                }
                if k < bytes.len() && (bytes[k] == b'"' || bytes[k] == b'\'') {
                    let quote = bytes[k];
                    k += 1;
                    while k < bytes.len() && bytes[k] != quote {
                        k += 1;
                    }
                    if k < bytes.len() {
                        k += 1;
                    }
                } else {
                    while k < bytes.len()
                        && !(bytes[k] as char).is_ascii_whitespace()
                        && bytes[k] != b'>'
                    {
                        k += 1;
                    }
                }
                i = k;
                continue;
            }
        }
        let ch = input[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn strip_dangerous_uris(input: &str) -> String {
    let mut cleaned = input.to_string();
    for attr in ["href", "xlink:href", "src"] {
        cleaned = neutralize_attr_schemes(&cleaned, attr);
    }
    cleaned
}

fn neutralize_attr_schemes(input: &str, attr_name: &str) -> String {
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut i = 0usize;
    while i < input.len() {
        if let Some(pos) = lower[i..].find(attr_name) {
            let abs = i + pos;
            let before_ok = abs == 0 || input.as_bytes()[abs - 1].is_ascii_whitespace();
            let after_start = abs + attr_name.len();
            if before_ok {
                let mut k = after_start;
                let bytes = input.as_bytes();
                while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                    k += 1;
                }
                if k < bytes.len() && bytes[k] == b'=' {
                    k += 1;
                    while k < bytes.len() && bytes[k].is_ascii_whitespace() {
                        k += 1;
                    }
                    if k < bytes.len() && (bytes[k] == b'"' || bytes[k] == b'\'') {
                        let quote = bytes[k];
                        let val_start = k + 1;
                        if let Some(end_rel) = input[val_start..].find(quote as char) {
                            let val = &input[val_start..val_start + end_rel];
                            let norm: String = val
                                .chars()
                                .filter(|c| !c.is_whitespace() && !c.is_control())
                                .collect::<String>()
                                .to_ascii_lowercase();
                            if norm.starts_with("javascript:")
                                || norm.starts_with("vbscript:")
                                || norm.starts_with("data:text/html")
                            {
                                out.push_str(&input[i..val_start]);
                                out.push('#');
                                i = val_start + end_rel;
                                continue;
                            }
                        }
                    }
                }
            }
            out.push_str(&input[i..after_start]);
            i = after_start;
        } else {
            out.push_str(&input[i..]);
            break;
        }
    }
    out
}

fn parse_svg_dimensions(svg: &str) -> (u32, u32) {
    let svg_tag = svg
        .find("<svg")
        .or_else(|| svg.to_ascii_lowercase().find("<svg"))
        .and_then(|start| svg[start..].find('>').map(|end| &svg[start..start + end]))
        .unwrap_or("");

    let w = extract_numeric_attr(svg_tag, "width");
    let h = extract_numeric_attr(svg_tag, "height");
    if let (Some(wv), Some(hv)) = (w, h) {
        return (wv.max(1), hv.max(1));
    }

    if let Some(vb) = extract_str_attr(svg_tag, "viewbox") {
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

fn extract_str_attr<'a>(tag: &'a str, name: &str) -> Option<&'a str> {
    let lower = tag.to_ascii_lowercase();
    let idx = lower.find(name)?;
    let rest = &tag[idx + name.len()..];
    let eq = rest.find('=')?;
    let after_eq = rest[eq + 1..].trim_start();
    let quote = after_eq.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let val_start = &after_eq[1..];
    let end = val_start.find(quote)?;
    Some(&val_start[..end])
}

fn extract_numeric_attr(tag: &str, name: &str) -> Option<u32> {
    let raw = extract_str_attr(tag, name)?.trim();
    if raw.ends_with('%') {
        return None;
    }
    let digits: String = raw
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
        let dirty =
            br#"<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" onload="alert(2)">
            <script>alert(1)</script>
            <foreignObject width="100" height="50"><body>bad</body></foreignObject>
            <a href="javascript:alert(3)"><rect width="10" height="10"/></a>
        </svg>"#;
        let (clean_bytes, w, h) = sanitize_svg(dirty).expect("valid svg");
        assert_eq!((w, h), (320, 200));
        let clean = String::from_utf8(clean_bytes).expect("utf8");
        let lower = clean.to_ascii_lowercase();
        assert!(!lower.contains("<script"));
        assert!(!lower.contains("foreignobject"));
        assert!(!lower.contains("onload"));
        assert!(!lower.contains("javascript:"));
        assert!(lower.contains("<rect"));
    }
}

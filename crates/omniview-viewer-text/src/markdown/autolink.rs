//! Autolink literals: bare `http(s)://` URLs, `www.` hosts and e-mail addresses in plain text
//! become links, following GitHub's extended autolink rules plus one CJK refinement: a URL also
//! ends at CJK / full-width punctuation, so `详见 https://a.com/x，谢谢` does not swallow `，谢谢`.

/// A piece of a text run, in order.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Segment<'a> {
    Text(&'a str),
    /// Link with the visible text and its target.
    Url {
        text: &'a str,
        href: String,
    },
    /// E-mail address (the link target is `mailto:` + the address).
    Email(&'a str),
}

/// Splits `text` into plain text and autolinks. Returns `None` when it contains no autolink.
pub(super) fn split(text: &str) -> Option<Vec<Segment<'_>>> {
    let bytes = text.as_bytes();
    let mut segments = Vec::new();
    let mut emitted = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        let found = match bytes[i] {
            b'h' | b'H' => url_at(text, i),
            b'w' | b'W' => www_at(text, i),
            b'@' => email_at(text, i, emitted),
            _ => None,
        };
        match found {
            Some((start, end, segment)) => {
                if start > emitted {
                    segments.push(Segment::Text(&text[emitted..start]));
                }
                segments.push(segment);
                emitted = end;
                i = end;
            }
            None => i += 1,
        }
    }
    if segments.is_empty() {
        return None;
    }
    if emitted < text.len() {
        segments.push(Segment::Text(&text[emitted..]));
    }
    Some(segments)
}

type Found<'a> = Option<(usize, usize, Segment<'a>)>;

fn url_at(text: &str, start: usize) -> Found<'_> {
    let rest = &text[start..];
    let scheme_len = if starts_with_ignore_case(rest, "https://") {
        8
    } else if starts_with_ignore_case(rest, "http://") {
        7
    } else {
        return None;
    };
    if !boundary_before(text, start) {
        return None;
    }
    let host_start = start + scheme_len;
    let (host_end, end) = host_and_path(text, host_start);
    // An explicit scheme may name a single-label host such as `localhost`.
    let domain = &text[host_start..host_end.min(end)];
    if !valid_domain(domain, false) {
        return None;
    }
    let link = &text[start..end];
    Some((
        start,
        end,
        Segment::Url {
            text: link,
            href: link.to_string(),
        },
    ))
}

fn www_at(text: &str, start: usize) -> Found<'_> {
    if !starts_with_ignore_case(&text[start..], "www.") || !boundary_before(text, start) {
        return None;
    }
    let (host_end, end) = host_and_path(text, start);
    if !valid_domain(&text[start..host_end.min(end)], true) {
        return None;
    }
    let link = &text[start..end];
    Some((
        start,
        end,
        Segment::Url {
            text: link,
            href: format!("https://{link}"),
        },
    ))
}

fn email_at(text: &str, at: usize, floor: usize) -> Found<'_> {
    let bytes = text.as_bytes();
    let mut local_start = at;
    while local_start > floor && is_email_local_byte(bytes[local_start - 1]) {
        local_start -= 1;
    }
    if local_start == at {
        return None;
    }
    let domain_start = at + 1;
    let mut end = domain_start;
    while end < bytes.len() && is_email_domain_byte(bytes[end]) {
        end += 1;
    }
    if end > domain_start && bytes[end - 1] == b'.' {
        end -= 1;
    }
    let domain = &text[domain_start..end];
    if domain.ends_with(['-', '_']) || !domain.contains('.') || domain.split('.').any(str::is_empty)
    {
        return None;
    }
    Some((local_start, end, Segment::Email(&text[local_start..end])))
}

/// Scans a host from `host_start`, then a path when one follows. Returns the host end and the
/// link end after trailing punctuation is dropped.
fn host_and_path(text: &str, host_start: usize) -> (usize, usize) {
    let bytes = text.as_bytes();
    let mut host_end = host_start;
    while host_end < bytes.len()
        && (bytes[host_end].is_ascii_alphanumeric()
            || matches!(bytes[host_end], b'-' | b'_' | b'.'))
    {
        host_end += 1;
    }
    let mut end = host_end;
    // A host directly followed by other letters (e.g. CJK text) ends the link at the host.
    if matches!(bytes.get(host_end), Some(b'/' | b'?' | b'#' | b':')) {
        end = text[host_end..]
            .char_indices()
            .find(|&(_, c)| c.is_whitespace() || c == '<' || is_cjk_punctuation(c))
            .map_or(text.len(), |(offset, _)| host_end + offset);
    }
    (host_end, trim_trailing(text, host_start, end))
}

/// Drops trailing punctuation that belongs to the sentence rather than to the link.
fn trim_trailing(text: &str, floor: usize, mut end: usize) -> usize {
    loop {
        let link = &text[floor..end];
        let Some(last) = link.chars().next_back() else {
            return end;
        };
        let drop = match last {
            '?' | '!' | '.' | ',' | ':' | '*' | '_' | '~' | '\'' | '"' => true,
            ')' => link.matches('(').count() < link.matches(')').count(),
            ']' => link.matches('[').count() < link.matches(']').count(),
            ';' => {
                // `&amp;`-like entity references at the end stay outside the link.
                if let Some(amp) = link.rfind('&') {
                    let name = &link[amp + 1..link.len() - 1];
                    if !name.is_empty() && name.bytes().all(|b| b.is_ascii_alphanumeric()) {
                        end = floor + amp;
                        continue;
                    }
                }
                false
            }
            _ => false,
        };
        if !drop {
            return end;
        }
        end -= last.len_utf8();
    }
}

/// Segments of letters, digits, `-` and `_` separated by `.`; no underscore in the last two
/// segments (as in GFM).
fn valid_domain(domain: &str, require_dot: bool) -> bool {
    if domain.is_empty() {
        return false;
    }
    let segments: Vec<&str> = domain.split('.').collect();
    if segments.iter().any(|s| s.is_empty()) || (require_dot && segments.len() < 2) {
        return false;
    }
    !segments.iter().rev().take(2).any(|s| s.contains('_'))
}

/// A link may start at the beginning of a text run, after whitespace, after CJK or other
/// non-ASCII text, or after opening/delimiting punctuation — never inside an ASCII word.
fn boundary_before(text: &str, start: usize) -> bool {
    match text[..start].chars().next_back() {
        None => true,
        Some(c) => {
            c.is_whitespace()
                || !c.is_ascii()
                || matches!(
                    c,
                    '*' | '_' | '~' | '(' | '[' | '"' | '\'' | ':' | ';' | ',' | '>'
                )
        }
    }
}

fn is_cjk_punctuation(c: char) -> bool {
    matches!(c,
        '\u{3000}'..='\u{303F}'   // CJK symbols and punctuation (、。「」【】…)
        | '\u{FF00}'..='\u{FFEF}' // full-width forms (，：；！？（）)
        | '\u{2018}'..='\u{201F}' // curly quotes
        | '\u{2026}'              // ellipsis
        | '\u{2014}') // em dash
}

fn is_email_local_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'+' | b'_' | b'-')
}

fn is_email_domain_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-')
}

fn starts_with_ignore_case(text: &str, prefix: &str) -> bool {
    text.len() >= prefix.len()
        && text.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Visible text and target of every link in `text`.
    fn links(text: &str) -> Vec<(String, String)> {
        split(text)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|s| match s {
                Segment::Text(_) => None,
                Segment::Url { text, href } => Some((text.to_string(), href)),
                Segment::Email(addr) => Some((addr.to_string(), format!("mailto:{addr}"))),
            })
            .collect()
    }

    fn one(text: &str) -> String {
        let found = links(text);
        assert_eq!(found.len(), 1, "{text}: {found:?}");
        found[0].0.clone()
    }

    #[test]
    fn keeps_plain_text_untouched() {
        for text in [
            "no links here",
            "http:// alone",
            "www.",
            "a@b",
            "@mention",
            "xhttps://a.com",
        ] {
            assert_eq!(split(text), None, "{text}");
        }
    }

    #[test]
    fn splits_text_around_links_in_order() {
        assert_eq!(
            split("see https://a.com/x and www.b.org, or c@d.io."),
            Some(vec![
                Segment::Text("see "),
                Segment::Url {
                    text: "https://a.com/x",
                    href: "https://a.com/x".into()
                },
                Segment::Text(" and "),
                Segment::Url {
                    text: "www.b.org",
                    href: "https://www.b.org".into()
                },
                Segment::Text(", or "),
                Segment::Email("c@d.io"),
                Segment::Text("."),
            ])
        );
    }

    #[test]
    fn drops_trailing_sentence_punctuation_and_unbalanced_brackets() {
        assert_eq!(one("Go to https://example.com."), "https://example.com");
        assert_eq!(
            one("(see https://example.com/path)."),
            "https://example.com/path"
        );
        assert_eq!(
            one("https://en.wikipedia.org/wiki/Rust_(programming_language)"),
            "https://en.wikipedia.org/wiki/Rust_(programming_language)"
        );
        assert_eq!(one("[https://a.com/x]"), "https://a.com/x");
        assert_eq!(one("\"https://a.com/q?x=1\""), "https://a.com/q?x=1");
        assert_eq!(one("https://a.com/?a=1&amp;"), "https://a.com/?a=1");
        assert_eq!(one("what about https://a.com/x?!"), "https://a.com/x");
    }

    #[test]
    fn ends_urls_at_cjk_punctuation_and_cjk_text_after_the_host() {
        assert_eq!(one("详见 https://a.com/x，谢谢"), "https://a.com/x");
        assert_eq!(one("访问https://a.com即可"), "https://a.com");
        assert_eq!(
            one("文档：https://a.com/文档/指南。"),
            "https://a.com/文档/指南"
        );
        assert_eq!(one("「https://a.com/x」"), "https://a.com/x");
    }

    #[test]
    fn accepts_ports_localhost_and_mixed_case_schemes() {
        assert_eq!(
            one("http://localhost:8080/api"),
            "http://localhost:8080/api"
        );
        assert_eq!(one("HTTPS://Example.COM"), "HTTPS://Example.COM");
        assert_eq!(links("WWW.Example.com")[0].1, "https://WWW.Example.com");
    }

    #[test]
    fn rejects_invalid_domains() {
        for text in [
            "www.a_b.com",
            "https://a..b",
            "https://.com",
            "www.",
            "www..com",
        ] {
            assert_eq!(split(text), None, "{text}");
        }
        // Underscores are fine outside the last two labels.
        assert_eq!(one("www.my_site.example.com"), "www.my_site.example.com");
    }

    #[test]
    fn links_email_addresses_with_gfm_rules() {
        assert_eq!(
            one("mail first.last+tag@mail.example.org now"),
            "first.last+tag@mail.example.org"
        );
        assert_eq!(one("mailto:a@b.co"), "a@b.co");
        for text in ["a@b.c-", "a@b.c_", "a@localhost", "a@.com"] {
            assert_eq!(split(text), None, "{text}");
        }
    }

    #[test]
    fn does_not_relink_addresses_inside_a_url() {
        assert_eq!(one("https://a.com/u@b.com"), "https://a.com/u@b.com");
    }
}

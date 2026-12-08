use std::collections::HashMap;

/// Hands out GitHub-compatible heading anchor slugs (`github-slugger` semantics), including the
/// `-1`, `-2` suffixes for repeated headings.
#[derive(Debug, Default)]
pub(super) struct SlugRegistry {
    occurrences: HashMap<String, usize>,
}

impl SlugRegistry {
    pub(super) fn unique(&mut self, heading_text: &str) -> String {
        let base = github_slug(heading_text);
        let mut result = base.clone();
        while self.occurrences.contains_key(&result) {
            let count = self.occurrences.entry(base.clone()).or_insert(0);
            *count += 1;
            result = format!("{base}-{count}");
        }
        self.occurrences.insert(result.clone(), 0);
        result
    }
}

/// Lower-cases the text, keeps letters, numbers, combining marks, connector punctuation (`_`)
/// and `-`, turns each space into `-`, and drops everything else (punctuation, symbols, emoji).
pub(super) fn github_slug(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.trim().chars().flat_map(char::to_lowercase) {
        if ch == ' ' {
            out.push('-');
        } else if ch == '-' || is_slug_char(ch) {
            out.push(ch);
        }
    }
    out
}

fn is_slug_char(ch: char) -> bool {
    ch.is_alphanumeric() || is_combining_mark(ch) || is_connector_punctuation(ch)
}

fn is_combining_mark(ch: char) -> bool {
    matches!(
        ch,
        '\u{0300}'..='\u{036F}'
            | '\u{1AB0}'..='\u{1AFF}'
            | '\u{1DC0}'..='\u{1DFF}'
            | '\u{20D0}'..='\u{20FF}'
            | '\u{3099}'..='\u{309A}'
            | '\u{FE20}'..='\u{FE2F}'
    )
}

fn is_connector_punctuation(ch: char) -> bool {
    const SINGLES: [char; 7] = [
        '_', '\u{203F}', '\u{2040}', '\u{2054}', '\u{FE33}', '\u{FE34}', '\u{FF3F}',
    ];
    SINGLES.contains(&ch) || ('\u{FE4D}'..='\u{FE4F}').contains(&ch)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_github_slug_rules() {
        assert_eq!(github_slug("Section A"), "section-a");
        assert_eq!(github_slug("my_section"), "my_section");
        assert_eq!(github_slug("What's new? (v2.0)"), "whats-new-v20");
        assert_eq!(github_slug("API -- Overview"), "api----overview");
        assert_eq!(github_slug("配置 说明"), "配置-说明");
        assert_eq!(github_slug("設定と使い方"), "設定と使い方");
        assert_eq!(github_slug("🚀 Launch"), "-launch");
        assert_eq!(github_slug("Café Ünïcode"), "café-ünïcode");
        assert_eq!(github_slug("  Trimmed  "), "trimmed");
    }

    #[test]
    fn numbers_repeated_headings_like_github() {
        let mut reg = SlugRegistry::default();
        assert_eq!(reg.unique("Usage"), "usage");
        assert_eq!(reg.unique("Usage"), "usage-1");
        assert_eq!(reg.unique("Usage 1"), "usage-1-1");
        assert_eq!(reg.unique("Usage"), "usage-2");
        assert_eq!(reg.unique("!!!"), "");
        assert_eq!(reg.unique("???"), "-1");
    }
}

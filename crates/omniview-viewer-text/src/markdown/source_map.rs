use pulldown_cmark::{CodeBlockKind, Tag};

/// Maps byte offsets of the rendered Markdown text to 0-based line numbers. Lines end at `\n`,
/// exactly like the source viewer's line index, so `data-source-line` values can be used as
/// source-view line numbers.
pub(super) struct LineIndex {
    newlines: Vec<usize>,
}

impl LineIndex {
    pub(super) fn new(text: &str) -> Self {
        Self {
            newlines: memchr::memchr_iter(b'\n', text.as_bytes()).collect(),
        }
    }

    /// Line containing `byte` (a byte offset into the indexed text).
    pub(super) fn line_of(&self, byte: usize) -> usize {
        self.newlines.partition_point(|&nl| nl < byte)
    }
}

/// Opening HTML of a block tag carrying `data-source-line`, written exactly like
/// `pulldown_cmark::html` would write the bare tag. Returns `None` for tags whose start must stay
/// a real event (headings carry attributes; tables keep writer state for cell alignment).
pub(super) fn open_block_with_line(tag: &Tag<'_>, line: usize) -> Option<String> {
    let attr = format!(r#" data-source-line="{line}""#);
    let html = match tag {
        Tag::Paragraph => format!("<p{attr}>"),
        Tag::BlockQuote(None) => format!("<blockquote{attr}>\n"),
        Tag::List(None) => format!("<ul{attr}>\n"),
        Tag::List(Some(1)) => format!("<ol{attr}>\n"),
        Tag::List(Some(start)) => format!(r#"<ol start="{start}"{attr}>"#) + "\n",
        Tag::Item => format!("<li{attr}>"),
        Tag::CodeBlock(CodeBlockKind::Fenced(info)) => {
            let lang = info.split(' ').next().unwrap_or("");
            if lang.is_empty() {
                format!("<pre{attr}><code>")
            } else {
                format!(
                    r#"<pre{attr}><code class="language-{}">"#,
                    super::escape_html(lang)
                )
            }
        }
        Tag::CodeBlock(CodeBlockKind::Indented) => format!("<pre{attr}><code>"),
        _ => return None,
    };
    Some(html)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_bytes_to_zero_based_lines() {
        let idx = LineIndex::new("a\nbb\r\n\nccc");
        assert_eq!(idx.line_of(0), 0);
        assert_eq!(idx.line_of(1), 0); // the `\n` itself belongs to its line
        assert_eq!(idx.line_of(2), 1);
        assert_eq!(idx.line_of(6), 2);
        assert_eq!(idx.line_of(7), 3);
        assert_eq!(idx.line_of(100), 3);
        assert_eq!(LineIndex::new("").line_of(0), 0);
    }

    #[test]
    fn writes_block_tags_like_the_html_writer() {
        let fenced = Tag::CodeBlock(CodeBlockKind::Fenced("rust ignore".into()));
        assert_eq!(
            open_block_with_line(&fenced, 4).as_deref(),
            Some(r#"<pre data-source-line="4"><code class="language-rust">"#)
        );
        let odd = Tag::CodeBlock(CodeBlockKind::Fenced(r#"x"><script>"#.into()));
        assert_eq!(
            open_block_with_line(&odd, 0).as_deref(),
            Some(r#"<pre data-source-line="0"><code class="language-x&quot;&gt;&lt;script&gt;">"#)
        );
        assert_eq!(
            open_block_with_line(&Tag::List(Some(3)), 9).as_deref(),
            Some("<ol start=\"3\" data-source-line=\"9\">\n")
        );
        assert_eq!(open_block_with_line(&Tag::TableRow, 1), None);
    }
}

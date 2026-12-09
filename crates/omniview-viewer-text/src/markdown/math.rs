//! LaTeX math (`$…$`, `$$…$$`, ```` ```math ```` blocks) rendered to MathML Core with
//! `math-core`; the browser typesets it natively, so no script runs in the reader.

use std::sync::OnceLock;

use math_core::{LatexToMathML, MathCoreConfig, MathDisplay};

use super::{escape_html, sanitize};

/// Longer formulas are shown as source: they are almost certainly not meant as math, and a
/// pathological input must not stall rendering.
const MAX_TEX_BYTES: usize = 4096;

/// Wrapper class of every formula; `ov-md-math-display` adds block layout with its own
/// horizontal scrolling.
const MATH_CLASS: &str = "ov-md-math";
const DISPLAY_CLASS: &str = "ov-md-math-display";

/// Inline math whose content reads like prose rather than a formula: CJK text without any
/// command. `价格$5和$10元` must stay a price, not become the formula `5和`.
pub(super) fn is_prose(tex: &str) -> bool {
    !tex.contains('\\') && tex.chars().any(is_cjk)
}

/// `$…$` inline math. GitHub's `` $`…`$ `` form arrives with the backticks inside.
pub(super) fn inline_html(tex: &str) -> String {
    let tex = tex
        .strip_prefix('`')
        .and_then(|rest| rest.strip_suffix('`'))
        .unwrap_or(tex);
    formula_html("span", MATH_CLASS, None, tex, MathDisplay::Inline)
}

/// `$$…$$` display math inside a paragraph.
pub(super) fn display_html(tex: &str) -> String {
    formula_html(
        "span",
        &format!("{MATH_CLASS} {DISPLAY_CLASS}"),
        None,
        tex,
        MathDisplay::Block,
    )
}

/// A ```` ```math ```` fenced block, tagged with its source line like other blocks.
pub(super) fn block_html(tex: &str, source_line: Option<usize>) -> String {
    formula_html(
        "div",
        &format!("{MATH_CLASS} {DISPLAY_CLASS}"),
        source_line,
        tex,
        MathDisplay::Block,
    )
}

/// The formula wrapped in `<{tag} class=… data-md-tex=…>`. A formula that can not be
/// converted keeps its source in a `<code>` and is marked `data-md-math-error`; the reader adds
/// a localized hint.
fn formula_html(
    tag: &str,
    class: &str,
    source_line: Option<usize>,
    tex: &str,
    display: MathDisplay,
) -> String {
    let tex = tex.trim();
    let line_attr = source_line
        .map(|line| format!(r#" data-source-line="{line}""#))
        .unwrap_or_default();
    let source = escape_html(tex);
    match to_mathml(tex, display) {
        Some(mathml) => {
            format!(r#"<{tag} class="{class}"{line_attr} data-md-tex="{source}">{mathml}</{tag}>"#)
        }
        None => format!(
            r#"<{tag} class="{class}"{line_attr} data-md-tex="{source}" data-md-math-error=""><code>{source}</code></{tag}>"#
        ),
    }
}

/// MathML for `tex`, or `None` when it is too long or not valid LaTeX math. The converter
/// escapes text, and its output still goes through the HTML whitelist (it can emit links via
/// `\href`, for instance).
fn to_mathml(tex: &str, display: MathDisplay) -> Option<String> {
    if tex.is_empty() || tex.len() > MAX_TEX_BYTES {
        return None;
    }
    let result = converter().convert_with_local_state(tex, display).ok()?;
    Some(sanitize::sanitize_fragment(&result.mathml))
}

fn converter() -> &'static LatexToMathML {
    static CONVERTER: OnceLock<LatexToMathML> = OnceLock::new();
    CONVERTER.get_or_init(|| {
        let config = MathCoreConfig {
            // Equation tags get ids; keep them inside the renderer's namespace.
            id_prefix: "ov-md-math-".to_string(),
            ..Default::default()
        };
        LatexToMathML::new(config, Vec::new()).unwrap_or_default()
    })
}

fn is_cjk(c: char) -> bool {
    matches!(c,
        '\u{3000}'..='\u{30FF}'   // CJK punctuation, hiragana, katakana
        | '\u{3400}'..='\u{4DBF}' // CJK extension A
        | '\u{4E00}'..='\u{9FFF}' // CJK unified ideographs
        | '\u{AC00}'..='\u{D7AF}' // Hangul syllables
        | '\u{F900}'..='\u{FAFF}' // CJK compatibility ideographs
        | '\u{FF00}'..='\u{FFEF}') // full-width forms
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_inline_and_display_formulas_to_mathml() {
        let inline = inline_html("x^2");
        assert!(
            inline.starts_with(r#"<span class="ov-md-math" data-md-tex="x^2"><math>"#),
            "{inline}"
        );
        assert!(inline.contains("<msup><mi>x</mi><mn>2</mn></msup>"));
        let display = display_html(r"\frac{a}{b}");
        assert!(display.contains(r#"class="ov-md-math ov-md-math-display""#));
        assert!(display.contains(r#"<math display="block">"#));
        assert!(display.contains("<mfrac>"));
        let block = block_html("\\sum_{i=0}^N x_i\n", Some(7));
        assert!(block.starts_with(
            r#"<div class="ov-md-math ov-md-math-display" data-source-line="7" data-md-tex="\sum_{i=0}^N x_i">"#
        ), "{block}");
    }

    #[test]
    fn accepts_github_backtick_inline_math() {
        let html = inline_html(r"`\sqrt{2}`");
        assert!(html.contains(r#"data-md-tex="\sqrt{2}""#));
        assert!(html.contains("<msqrt>"));
    }

    #[test]
    fn falls_back_to_marked_source_for_invalid_or_oversized_formulas() {
        let unknown = inline_html(r"\unknowncommand{x}");
        assert_eq!(
            unknown,
            r#"<span class="ov-md-math" data-md-tex="\unknowncommand{x}" data-md-math-error=""><code>\unknowncommand{x}</code></span>"#
        );
        let unbalanced = display_html(r"\frac{a}{");
        assert!(unbalanced.contains("data-md-math-error"));
        let huge = inline_html(&"x+".repeat(3000));
        assert!(huge.contains("data-md-math-error") && !huge.contains("<math"));
    }

    #[test]
    fn escapes_text_and_drops_unsafe_links_from_formulas() {
        let html = display_html(r#"\text{<script>alert(1)</script> & "q"} < y"#);
        assert!(!html.contains("<script"), "{html}");
        assert!(html.contains("&lt;script&gt;"));
        let link = inline_html(r"\href{javascript:alert(1)}{click}");
        assert!(!link.contains(r#"href="javascript"#), "{link}");
        let source = inline_html(r#"\badcmd{"><img src=x onerror=alert(1)>}"#);
        assert!(!source.contains("<img"), "{source}");
    }

    #[test]
    fn detects_prose_between_dollar_signs() {
        assert!(is_prose("5和"));
        assert!(is_prose("価格"));
        assert!(!is_prose(r"\text{面积} = a^2"));
        assert!(!is_prose("x+y"));
    }
}

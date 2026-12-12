pub mod drawing;
pub mod numbering;
pub mod styles;
pub mod table;

use crate::archive::{
    normalize_ooxml_target, read_zip_text_limited, sanitize_office_html, validate_zip_archive,
    LazyMediaStore, MAX_TEXT_ENTRY_BYTES,
};
use crate::docx::numbering::{ListStack, NumberingRegistry};
use crate::docx::styles::{
    attr_local, child_named, parse_ppr, parse_rpr, RunStyle, StyleRegistry, VertAlign,
};
use crate::docx::table::render_table;
use crate::{BoxedReadSeek, DocxOutlineItem, DocxPageLayout};
use omniview_core::{AppError, ResourceHandle};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::{BufReader, Read, Seek};
use std::sync::Arc;
use zip::ZipArchive;

pub struct DocxDoc {
    pub html: Arc<[u8]>,
    pub outline: Vec<DocxOutlineItem>,
    pub page_layout: Option<DocxPageLayout>,
    pub has_complex_elements: bool,
    pub media: LazyMediaStore,
}

pub struct DocxRenderCtx<'a> {
    pub styles: &'a StyleRegistry,
    pub numbering: &'a NumberingRegistry,
    pub rels_map: &'a HashMap<String, String>,
    pub used_media_ids: &'a mut HashMap<String, String>,
    pub footnotes: &'a HashMap<String, String>,
    pub endnotes: &'a HashMap<String, String>,
    pub used_footnotes: &'a mut Vec<(String, String)>,
    pub para_idx: u32,
    pub emit_empty_paragraphs: bool,
    pub in_shape_textbox: bool,
    pub next_grad_id: u32,
}

impl DocxDoc {
    pub fn open(resource: Arc<dyn ResourceHandle>) -> Result<Self, AppError> {
        let reader = resource.open_seekable_reader()?;
        let mut archive = ZipArchive::new(BufReader::new(BoxedReadSeek(reader)))
            .map_err(|_| AppError::corrupted_document("invalid docx zip archive"))?;

        validate_zip_archive(&mut archive)?;

        let doc_xml =
            read_zip_text_limited(&mut archive, "word/document.xml", MAX_TEXT_ENTRY_BYTES)?;
        let rels_map = read_rels_map(&mut archive, "word/_rels/document.xml.rels", "word");
        let styles = StyleRegistry::load(&mut archive);
        let numbering = NumberingRegistry::load(&mut archive);
        let footnotes = read_notes_map(&mut archive, "word/footnotes.xml", "footnote");
        let endnotes = read_notes_map(&mut archive, "word/endnotes.xml", "endnote");

        let parsed = Document::parse(&doc_xml)
            .map_err(|_| AppError::corrupted_document("malformed word/document.xml"))?;

        let Some(body) = parsed
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "body")
        else {
            return Err(AppError::corrupted_document("missing word/body"));
        };

        let has_complex_elements = parsed.descendants().any(|node| {
            node.is_element()
                && matches!(
                    node.tag_name().name(),
                    "txbxContent" | "AlternateContent" | "oMath" | "oMathPara"
                )
        });

        let sect_pr = find_sect_pr(body);
        let page_layout = sect_pr.and_then(parse_page_layout);
        let (header_rel_id, footer_rel_id) = sect_pr
            .map(extract_header_footer_refs)
            .unwrap_or((None, None));

        let mut used_media_ids: HashMap<String, String> = HashMap::new();
        let mut used_footnotes: Vec<(String, String)> = Vec::new();
        let mut outline = Vec::new();
        let mut raw_html = String::with_capacity(doc_xml.len().min(65536));

        // Optional header
        if let Some(hdr_rid) = header_rel_id {
            if let Some(hdr_part) = rels_map.get(&hdr_rid) {
                if let Some(hdr_html) = render_header_footer_part(
                    &mut archive,
                    hdr_part,
                    &styles,
                    &numbering,
                    &mut used_media_ids,
                ) {
                    raw_html.push_str("<header class=\"ov-docx-header\">");
                    raw_html.push_str(&hdr_html);
                    raw_html.push_str("</header>");
                }
            }
        }

        let mut ctx = DocxRenderCtx {
            styles: &styles,
            numbering: &numbering,
            rels_map: &rels_map,
            used_media_ids: &mut used_media_ids,
            footnotes: &footnotes,
            endnotes: &endnotes,
            used_footnotes: &mut used_footnotes,
            para_idx: 0,
            emit_empty_paragraphs: true,
            in_shape_textbox: false,
            next_grad_id: 1,
        };

        let mut list_stack = ListStack::default();
        for child in body.children().filter(|n| n.is_element()) {
            render_body_element(
                child,
                &mut list_stack,
                &mut outline,
                &mut ctx,
                &mut raw_html,
            );
        }
        list_stack.close_all(&mut raw_html);

        if !ctx.used_footnotes.is_empty() {
            raw_html.push_str("<section class=\"ov-docx-footnotes\"><hr/><ol>");
            for (note_id, note_text) in ctx.used_footnotes.iter() {
                raw_html.push_str(&format!(
                    "<li id=\"ov-fn-{}\">{}</li>",
                    escape_html_text(note_id),
                    escape_html_text(note_text)
                ));
            }
            raw_html.push_str("</ol></section>");
        }

        // Optional footer
        if let Some(ftr_rid) = footer_rel_id {
            if let Some(ftr_part) = rels_map.get(&ftr_rid) {
                if let Some(ftr_html) = render_header_footer_part(
                    &mut archive,
                    ftr_part,
                    &styles,
                    &numbering,
                    &mut used_media_ids,
                ) {
                    raw_html.push_str("<footer class=\"ov-docx-footer\">");
                    raw_html.push_str(&ftr_html);
                    raw_html.push_str("</footer>");
                }
            }
        }

        let media = LazyMediaStore::new(resource, used_media_ids);
        let clean_html = sanitize_office_html(&raw_html);
        Ok(Self {
            html: Arc::from(clean_html.into_bytes().into_boxed_slice()),
            outline,
            page_layout,
            has_complex_elements,
            media,
        })
    }
}

fn render_body_element(
    node: Node<'_, '_>,
    list_stack: &mut ListStack,
    outline: &mut Vec<DocxOutlineItem>,
    ctx: &mut DocxRenderCtx<'_>,
    out: &mut String,
) {
    match node.tag_name().name() {
        "p" => render_paragraph_in_ctx(node, list_stack, outline, ctx, out),
        "tbl" => {
            list_stack.close_all(out);
            render_table(node, ctx, out);
        }
        "sdt" => {
            if let Some(content) = child_named(node, "sdtContent") {
                for inner in content.children().filter(|n| n.is_element()) {
                    render_body_element(inner, list_stack, outline, ctx, out);
                }
            }
        }
        "ins" => {
            for inner in node.children().filter(|n| n.is_element()) {
                render_body_element(inner, list_stack, outline, ctx, out);
            }
        }
        _ => {}
    }
}

fn find_sect_pr<'a>(body: Node<'a, 'a>) -> Option<Node<'a, 'a>> {
    if let Some(direct) = child_named(body, "sectPr") {
        return Some(direct);
    }
    body.descendants()
        .rfind(|n| n.is_element() && n.tag_name().name() == "sectPr")
}

fn twips_to_px(twips: f64) -> f64 {
    (twips * 96.0) / 1440.0
}

fn parse_page_layout(sect_pr: Node<'_, '_>) -> Option<DocxPageLayout> {
    let pg_sz = child_named(sect_pr, "pgSz");
    let pg_mar = child_named(sect_pr, "pgMar");
    if pg_sz.is_none() && pg_mar.is_none() {
        return None;
    }
    let w_twips = pg_sz
        .and_then(|n| attr_local(n, "w"))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(11906.0);
    let h_twips = pg_sz
        .and_then(|n| attr_local(n, "h"))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(16838.0);
    let landscape = pg_sz
        .and_then(|n| attr_local(n, "orient"))
        .is_some_and(|o| o.eq_ignore_ascii_case("landscape"));

    let margin_top_px = twips_to_px(
        pg_mar
            .and_then(|n| attr_local(n, "top"))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(1440.0),
    )
    .clamp(12.0, 240.0);
    let margin_right_px = twips_to_px(
        pg_mar
            .and_then(|n| attr_local(n, "right"))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(1440.0),
    )
    .clamp(12.0, 240.0);
    let margin_bottom_px = twips_to_px(
        pg_mar
            .and_then(|n| attr_local(n, "bottom"))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(1440.0),
    )
    .clamp(12.0, 240.0);
    let margin_left_px = twips_to_px(
        pg_mar
            .and_then(|n| attr_local(n, "left"))
            .and_then(|s| s.parse::<f64>().ok())
            .unwrap_or(1440.0),
    )
    .clamp(12.0, 240.0);

    Some(DocxPageLayout {
        width_px: twips_to_px(w_twips).clamp(360.0, 1800.0),
        height_px: twips_to_px(h_twips).clamp(360.0, 2400.0),
        margin_top_px,
        margin_right_px,
        margin_bottom_px,
        margin_left_px,
        landscape,
    })
}

fn extract_header_footer_refs(sect_pr: Node<'_, '_>) -> (Option<String>, Option<String>) {
    let mut header_rid = None;
    let mut footer_rid = None;
    for child in sect_pr.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "headerReference" => {
                let kind = attr_local(child, "type").unwrap_or("default");
                if kind == "default" || header_rid.is_none() {
                    header_rid = attr_local(child, "id").map(ToString::to_string);
                }
            }
            "footerReference" => {
                let kind = attr_local(child, "type").unwrap_or("default");
                if kind == "default" || footer_rid.is_none() {
                    footer_rid = attr_local(child, "id").map(ToString::to_string);
                }
            }
            _ => {}
        }
    }
    (header_rid, footer_rid)
}

fn render_header_footer_part<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    part_path: &str,
    styles: &StyleRegistry,
    numbering: &NumberingRegistry,
    used_media_ids: &mut HashMap<String, String>,
) -> Option<String> {
    let xml = read_zip_text_limited(archive, part_path, MAX_TEXT_ENTRY_BYTES).ok()?;
    let doc = Document::parse(&xml).ok()?;
    let part_dir = part_path.rsplit_once('/').map(|(d, _)| d).unwrap_or("word");
    let part_file = part_path
        .rsplit_once('/')
        .map(|(_, f)| f)
        .unwrap_or(part_path);
    let rels_path = format!("{part_dir}/_rels/{part_file}.rels");
    let rels_map = read_rels_map(archive, &rels_path, part_dir);

    let empty_notes = HashMap::new();
    let mut used_notes = Vec::new();
    let mut ctx = DocxRenderCtx {
        styles,
        numbering,
        rels_map: &rels_map,
        used_media_ids,
        footnotes: &empty_notes,
        endnotes: &empty_notes,
        used_footnotes: &mut used_notes,
        para_idx: 100_000,
        emit_empty_paragraphs: false,
        in_shape_textbox: false,
        next_grad_id: 100_000,
    };
    let mut list_stack = ListStack::default();
    let mut dummy_outline = Vec::new();
    let mut out = String::new();
    for child in doc.root_element().children().filter(|n| n.is_element()) {
        render_body_element(
            child,
            &mut list_stack,
            &mut dummy_outline,
            &mut ctx,
            &mut out,
        );
    }
    list_stack.close_all(&mut out);
    if out.trim().is_empty() {
        None
    } else {
        Some(out)
    }
}

fn read_rels_map<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    rels_path: &str,
    base_dir: &str,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(xml) = read_zip_text_limited(archive, rels_path, MAX_TEXT_ENTRY_BYTES) else {
        return map;
    };
    let Ok(doc) = Document::parse(&xml) else {
        return map;
    };
    for node in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "Relationship")
    {
        if let (Some(id), Some(target)) = (node.attribute("Id"), node.attribute("Target")) {
            let mode = node.attribute("TargetMode").unwrap_or("");
            if mode.eq_ignore_ascii_case("External") {
                map.insert(id.to_string(), format!("external:{target}"));
            } else if let Some(resolved) = normalize_ooxml_target(base_dir, target) {
                map.insert(id.to_string(), resolved);
            }
        }
    }
    map
}

fn read_notes_map<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    path: &str,
    item_tag: &str,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(xml) = read_zip_text_limited(archive, path, MAX_TEXT_ENTRY_BYTES) else {
        return map;
    };
    let Ok(doc) = Document::parse(&xml) else {
        return map;
    };
    for note in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == item_tag)
    {
        let kind = attr_local(note, "type").unwrap_or("");
        if matches!(kind, "separator" | "continuationSeparator") {
            continue;
        }
        let Some(id) = attr_local(note, "id") else {
            continue;
        };
        let mut txt = String::new();
        for t in note
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "t")
        {
            if let Some(s) = t.text() {
                txt.push_str(s);
            }
        }
        let trimmed = txt.trim();
        if !trimmed.is_empty() {
            map.insert(id.to_string(), trimmed.to_string());
        }
    }
    map
}

pub(crate) fn escape_html_text(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            c => out.push(c),
        }
    }
    out
}

fn escape_docx_text_preserving_spaces(input: &str, preserve_all_spaces: bool) -> String {
    let chars: Vec<char> = input.chars().collect();
    let len = chars.len();
    let mut out = String::with_capacity(input.len());
    for (idx, &ch) in chars.iter().enumerate() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            ' ' => {
                let prev_space = idx > 0 && chars[idx - 1] == ' ';
                let at_edge = idx == 0 || idx + 1 == len;
                if preserve_all_spaces || prev_space || at_edge {
                    out.push('\u{00A0}');
                } else {
                    out.push(' ');
                }
            }
            c => out.push(c),
        }
    }
    out
}

fn render_alternate_content(
    alt_node: Node<'_, '_>,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out_has_anchor: &mut bool,
    out: &mut String,
) {
    let mut rendered = false;
    for choice in alt_node
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "Choice")
    {
        let mut choice_buf = String::new();
        for ch in choice.children().filter(|n| n.is_element()) {
            match ch.tag_name().name() {
                "drawing" => drawing::render_drawing_element(
                    ch,
                    ctx,
                    plain_accum,
                    out_has_anchor,
                    &mut choice_buf,
                ),
                "pict" => drawing::render_pict_fallback(ch, ctx, plain_accum, &mut choice_buf),
                _ => {}
            }
        }
        if !choice_buf.is_empty() {
            out.push_str(&choice_buf);
            rendered = true;
            break;
        }
    }

    if !rendered {
        if let Some(fb) = child_named(alt_node, "Fallback") {
            for ch in fb.children().filter(|n| n.is_element()) {
                match ch.tag_name().name() {
                    "drawing" => {
                        drawing::render_drawing_element(ch, ctx, plain_accum, out_has_anchor, out)
                    }
                    "pict" => drawing::render_pict_fallback(ch, ctx, plain_accum, out),
                    _ => {}
                }
            }
        }
    }
}

fn render_run(
    run_node: Node<'_, '_>,
    base_run: &RunStyle,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out_had_page_break: &mut bool,
    out_has_anchor: &mut bool,
    out: &mut String,
) {
    let mut effective = base_run.clone();
    if let Some(rpr) = child_named(run_node, "rPr") {
        if let Some(rstyle_id) = child_named(rpr, "rStyle").and_then(|n| attr_local(n, "val")) {
            effective.apply_overlay(&ctx.styles.resolve_char_style(Some(rstyle_id)));
        }
        effective.apply_overlay(&parse_rpr(rpr, &ctx.styles.theme));
    }

    let bold = effective.bold.unwrap_or(false);
    let italic = effective.italic.unwrap_or(false);
    let underline = effective.underline.unwrap_or(false);
    let strike = effective.strike.unwrap_or(false);

    let mut inner = String::new();
    let mut block_drawing = String::new();
    let mut has_page_break = false;

    for child in run_node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "t" => {
                if let Some(txt) = child.text() {
                    plain_accum.push_str(txt);
                    let preserve_all = underline || txt.trim().is_empty();
                    inner.push_str(&escape_docx_text_preserving_spaces(txt, preserve_all));
                }
            }
            "br" => {
                if attr_local(child, "type").is_some_and(|t| t == "page") {
                    has_page_break = true;
                } else {
                    inner.push_str("<br/>");
                }
            }
            "tab" => {
                plain_accum.push(' ');
                inner.push_str("\u{00A0}\u{00A0}\u{00A0}\u{00A0}");
            }
            "footnoteReference" | "endnoteReference" => {
                if let Some(note_id) = attr_local(child, "id") {
                    let note_map = if child.tag_name().name() == "endnoteReference" {
                        ctx.endnotes
                    } else {
                        ctx.footnotes
                    };
                    if let Some(note_text) = note_map.get(note_id) {
                        let key = if child.tag_name().name() == "endnoteReference" {
                            format!("end-{note_id}")
                        } else {
                            note_id.to_string()
                        };
                        if !ctx.used_footnotes.iter().any(|(k, _)| k == &key) {
                            ctx.used_footnotes.push((key.clone(), note_text.clone()));
                        }
                        let disp_num = ctx
                            .used_footnotes
                            .iter()
                            .position(|(k, _)| k == &key)
                            .map(|i| i + 1)
                            .unwrap_or(1);
                        inner.push_str(&format!(
                            "<a class=\"ov-docx-fn-ref\" href=\"#ov-fn-{}\"><sup>[{disp_num}]</sup></a>",
                            escape_html_text(&key)
                        ));
                    }
                }
            }
            "AlternateContent" => {
                render_alternate_content(
                    child,
                    ctx,
                    plain_accum,
                    out_has_anchor,
                    &mut block_drawing,
                );
            }
            "drawing" => {
                drawing::render_drawing_element(
                    child,
                    ctx,
                    plain_accum,
                    out_has_anchor,
                    &mut block_drawing,
                );
            }
            "pict" => {
                drawing::render_pict_fallback(child, ctx, plain_accum, &mut block_drawing);
            }
            _ => {}
        }
    }

    if has_page_break {
        *out_had_page_break = true;
        out.push_str("<hr class=\"ov-docx-page-break\"/>");
    }
    if !inner.is_empty() {
        match effective.vert_align {
            Some(VertAlign::Superscript) => inner = format!("<sup>{inner}</sup>"),
            Some(VertAlign::Subscript) => inner = format!("<sub>{inner}</sub>"),
            _ => {}
        }
        if bold {
            inner = format!("<strong>{inner}</strong>");
        }
        if italic {
            inner = format!("<em>{inner}</em>");
        }
        if underline {
            inner = format!("<u>{inner}</u>");
        }
        if strike {
            inner = format!("<s>{inner}</s>");
        }

        let css = effective.to_inline_css(base_run);
        if !css.is_empty() {
            inner = format!("<span style=\"{css}\">{inner}</span>");
        }
        out.push_str(&inner);
    }
    if !block_drawing.is_empty() {
        out.push_str(&block_drawing);
    }
}

fn render_p_children(
    node: Node<'_, '_>,
    base_run: &RunStyle,
    ctx: &mut DocxRenderCtx<'_>,
    plain_text: &mut String,
    out_had_page_break: &mut bool,
    out_has_anchor: &mut bool,
    body_html: &mut String,
) {
    for child in node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "r" => render_run(
                child,
                base_run,
                ctx,
                plain_text,
                out_had_page_break,
                out_has_anchor,
                body_html,
            ),
            "hyperlink" => {
                let mut link_html = String::new();
                for inner in child.children().filter(|n| n.is_element()) {
                    if inner.tag_name().name() == "r" {
                        render_run(
                            inner,
                            base_run,
                            ctx,
                            plain_text,
                            out_had_page_break,
                            out_has_anchor,
                            &mut link_html,
                        );
                    }
                }
                let href = attr_local(child, "id")
                    .and_then(|id| ctx.rels_map.get(id))
                    .and_then(|t| t.strip_prefix("external:"))
                    .unwrap_or("");
                if !href.is_empty() {
                    body_html.push_str(&format!(
                        "<a href=\"{}\">{link_html}</a>",
                        escape_html_text(href)
                    ));
                } else {
                    body_html.push_str(&link_html);
                }
            }
            "AlternateContent" => {
                render_alternate_content(child, ctx, plain_text, out_has_anchor, body_html);
            }
            "ins" => render_p_children(
                child,
                base_run,
                ctx,
                plain_text,
                out_had_page_break,
                out_has_anchor,
                body_html,
            ),
            "sdt" => {
                if let Some(content) = child_named(child, "sdtContent") {
                    render_p_children(
                        content,
                        base_run,
                        ctx,
                        plain_text,
                        out_had_page_break,
                        out_has_anchor,
                        body_html,
                    );
                }
            }
            _ => {}
        }
    }
}

pub fn render_paragraph_in_ctx(
    p_node: Node<'_, '_>,
    list_stack: &mut ListStack,
    outline: &mut Vec<DocxOutlineItem>,
    ctx: &mut DocxRenderCtx<'_>,
    out: &mut String,
) {
    let idx = ctx.para_idx;
    ctx.para_idx += 1;

    let ppr = child_named(p_node, "pPr");
    let pstyle_id = ppr
        .and_then(|p| child_named(p, "pStyle"))
        .and_then(|n| attr_local(n, "val"));
    let mut para_style = ctx.styles.resolve_para_style(pstyle_id);
    if ctx.in_shape_textbox {
        para_style.space_before_pt = None;
        para_style.space_after_pt = None;
        para_style.space_before_lines = None;
        para_style.space_after_lines = None;
        para_style.indent_left_pt = None;
        para_style.indent_left_chars = None;
        para_style.indent_first_pt = None;
        para_style.indent_first_chars = None;
    }
    if let Some(ppr_node) = ppr {
        para_style.apply_overlay(&parse_ppr(ppr_node, &ctx.styles.theme));
    }

    if para_style.page_break_before {
        list_stack.close_all(out);
        out.push_str("<hr class=\"ov-docx-page-break\"/>");
    }

    let mut body_html = String::new();
    let mut plain_text = String::new();
    let mut had_page_break = false;
    let mut has_anchor = false;
    let base_run = para_style.run.clone();
    render_p_children(
        p_node,
        &base_run,
        ctx,
        &mut plain_text,
        &mut had_page_break,
        &mut has_anchor,
        &mut body_html,
    );

    if body_html.is_empty() {
        if para_style.page_break_before || had_page_break || !ctx.emit_empty_paragraphs {
            return;
        }
        list_stack.close_all(out);
        let mut empty_style = para_style;
        if empty_style.run.font_size_pt.is_none() {
            empty_style.run.font_size_pt = empty_style.mark_run.font_size_pt;
        }
        let empty_css = empty_style.to_inline_css(false);
        let empty_attr = if empty_css.is_empty() {
            String::new()
        } else {
            format!(" style=\"{empty_css}\"")
        };
        out.push_str(&format!(
            "<p id=\"ov-p-{idx}\" class=\"ov-docx-empty\"{empty_attr}>&nbsp;</p>"
        ));
        return;
    }

    let is_list_item = para_style.heading_level.is_none() && para_style.num_id.is_some();
    if is_list_item {
        let num_id = para_style.num_id.unwrap_or(1);
        let ilvl = para_style.ilvl.unwrap_or(0);
        let level_def = ctx.numbering.level_for(num_id, ilvl);
        list_stack.enter(ilvl, level_def, out);
    } else {
        list_stack.close_all(out);
    }

    let align_class = match para_style.align {
        Some("center") => " class=\"ov-align-center\"",
        Some("end") => " class=\"ov-align-end\"",
        Some("justify") => " class=\"ov-align-justify\"",
        Some("distribute") => " class=\"ov-align-distribute\"",
        _ => "",
    };
    let mut inline_css = para_style.to_inline_css(is_list_item);
    if has_anchor {
        if !inline_css.is_empty() {
            inline_css.push(';');
        }
        inline_css.push_str("position:relative");
    }
    let style_attr = if inline_css.is_empty() {
        String::new()
    } else {
        format!(" style=\"{inline_css}\"")
    };

    if let Some(level) = para_style.heading_level {
        let lvl = level.clamp(1, 6);
        let title_trimmed = plain_text.trim().to_string();
        if !title_trimmed.is_empty() {
            outline.push(DocxOutlineItem {
                title: title_trimmed,
                level: lvl,
                paragraph_index: idx,
            });
        }
        out.push_str(&format!(
            "<h{lvl} id=\"ov-p-{idx}\"{align_class}{style_attr}>{body_html}</h{lvl}>"
        ));
    } else if is_list_item {
        out.push_str(&format!(
            "<li id=\"ov-p-{idx}\"{style_attr}>{body_html}</li>"
        ));
    } else {
        out.push_str(&format!(
            "<p id=\"ov-p-{idx}\"{align_class}{style_attr}>{body_html}</p>"
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use omniview_core::{ReadSeek, ResourceUri};
    use std::io::{Cursor, Write};
    use std::path::Path;

    struct MemHandle {
        uri: ResourceUri,
        bytes: Vec<u8>,
    }

    impl ResourceHandle for MemHandle {
        fn uri(&self) -> &ResourceUri {
            &self.uri
        }
        fn try_local_path(&self) -> Option<&Path> {
            None
        }
        fn size_bytes(&self) -> Option<u64> {
            Some(self.bytes.len() as u64)
        }
        fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
            Ok(Box::new(Cursor::new(self.bytes.clone())))
        }
        fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
            Ok(Box::new(Cursor::new(self.bytes.clone())))
        }
    }

    fn build_docx_zip(entries: &[(&str, &[u8])]) -> Arc<dyn ResourceHandle> {
        let mut cursor = Cursor::new(Vec::new());
        {
            let mut zw = zip::ZipWriter::new(&mut cursor);
            let opts = zip::write::SimpleFileOptions::default();
            for (name, data) in entries {
                zw.start_file(*name, opts).expect("start");
                zw.write_all(data).expect("write");
            }
            zw.finish().expect("finish");
        }
        Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/offices/rich.docx").expect("uri"),
            bytes: cursor.into_inner(),
        })
    }

    #[test]
    fn renders_inherited_styles_toggle_override_nested_lists_merged_tables_sdt_and_footnotes() {
        let styles_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:styleId="StrongPara">
    <w:name w:val="StrongPara"/>
    <w:rPr><w:b/><w:color w:val="1D4ED8"/><w:sz w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="CustomH1">
    <w:name w:val="Custom Heading"/>
    <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
  </w:style>
</w:styles>"#;

        let numbering_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>
    <w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/></w:lvl>
  </w:abstractNum>
  <w:num w:numId="10"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>"#;

        let footnotes_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:footnote w:id="1"><w:p><w:r><w:t>Footnote explanation</w:t></w:r></w:p></w:footnote>
</w:footnotes>"#;

        let doc_xml = br#"<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="CustomH1"/></w:pPr>
      <w:r><w:t>Section Title</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="StrongPara"/></w:pPr>
      <w:r><w:t>InheritedBold</w:t></w:r>
      <w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t>NotBold</w:t></w:r>
      <w:r><w:footnoteReference w:id="1"/></w:r>
    </w:p>
    <w:sdt><w:sdtContent>
      <w:p><w:r><w:t>InsideSDT</w:t></w:r></w:p>
    </w:sdtContent></w:sdt>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>
      <w:r><w:t>Step 1</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="10"/></w:numPr></w:pPr>
      <w:r><w:t>Substep a</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>
      <w:tr>
        <w:trPr><w:tblHeader/></w:trPr>
        <w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>MergedHeader</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>RowSpan2</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>R1C2</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc>
        <w:tc><w:p><w:r><w:t>R2C2</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/>
    </w:sectPr>
  </w:body>
</w:document>"#;

        let handle = build_docx_zip(&[
            ("word/document.xml", doc_xml),
            ("word/styles.xml", styles_xml),
            ("word/numbering.xml", numbering_xml),
            ("word/footnotes.xml", footnotes_xml),
        ]);
        let doc = DocxDoc::open(handle).expect("open rich docx");
        let html = std::str::from_utf8(&doc.html).expect("utf8");

        assert_eq!(doc.outline.len(), 1);
        assert_eq!(doc.outline[0].title, "Section Title");
        assert!(doc.page_layout.is_some());
        assert!(html.contains("<h1 id=\"ov-p-0\""));
        assert!(html.contains("<strong>InheritedBold</strong>"));
        assert!(!html.contains("<strong>NotBold</strong>"));
        assert!(html.contains("InsideSDT"));
        assert!(html.contains("<ol"));
        assert!(html.contains("lower-alpha"));
        assert!(html.contains("colspan=\"2\""));
        assert!(html.contains("rowspan=\"2\""));
        assert!(html.contains("<thead>"));
        assert!(html.contains("Footnote explanation"));
        assert!(html.contains("href=\"#ov-fn-1\""));
    }

    #[test]
    fn preserves_cn_cover_spaces_tabs_char_indents_ea_fonts_empty_paras_and_isolates_ppr_rpr() {
        let styles_xml =
            r##"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="仿宋_GB2312"/><w:sz w:val="28"/></w:rPr>
  </w:style>
</w:styles>"##
                .as_bytes();

        let doc_xml = r##"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr>
        <w:ind w:leftChars="400"/>
        <w:rPr><w:u w:val="single"/></w:rPr>
      </w:pPr>
      <w:r><w:t>选题指南编号</w:t></w:r>
      <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">        28        </w:t></w:r>
    </w:p>
    <w:p><w:pPr><w:jc w:val="distribute"/></w:pPr><w:r><w:t>责任单位</w:t></w:r></w:p>
    <w:p/>
    <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>2026年1月</w:t></w:r></w:p>
  </w:body>
</w:document>"##.as_bytes();

        let handle = build_docx_zip(&[
            ("word/document.xml", doc_xml),
            ("word/styles.xml", styles_xml),
        ]);
        let doc = DocxDoc::open(handle).expect("open cn cover docx");
        let html = std::str::from_utf8(&doc.html).expect("utf8");

        // Paragraph-mark <w:pPr><w:rPr><w:u/> must NOT underline the label run
        assert!(!html.contains("<u>选题指南编号</u>"));
        assert!(html.contains("选题指南编号<u>"));
        // Underlined fill spaces are preserved as non-breaking spaces
        assert!(html.contains("&nbsp;28&nbsp;") || html.contains("\u{00A0}28\u{00A0}"));
        // leftChars=400 resolves with base 14pt -> 56.0pt indent
        assert!(html.contains("margin-inline-start:56.0pt"));
        // Dual CJK font stack preserves Times New Roman + FangSong fallback
        assert!(html.contains("FangSong"));
        assert!(html.contains("仿宋_GB2312"));
        // Distribute justification and empty spacer paragraph are preserved
        assert!(html.contains("text-align-last:justify"));
        assert!(html.contains("ov-docx-empty"));
    }

    #[test]
    fn renders_alternate_content_wpc_canvas_shapes_connectors_vertical_text_and_anchors() {
        let doc_xml = r##"<w:document
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
  xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas"
  xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
  xmlns:v="urn:schemas-microsoft-com:vml">
  <w:body>
    <w:p>
      <w:r>
        <mc:AlternateContent>
          <mc:Choice Requires="wps">
            <w:drawing>
              <wp:anchor>
                <wp:positionH relativeFrom="column"><wp:posOffset>952500</wp:posOffset></wp:positionH>
                <wp:positionV relativeFrom="paragraph"><wp:posOffset>190500</wp:posOffset></wp:positionV>
                <wp:extent cx="952500" cy="476250"/>
                <a:graphic><a:graphicData><wps:wsp>
                  <wps:spPr><a:prstGeom prst="roundRect"/><a:solidFill><a:srgbClr val="EFF6FF"/></a:solidFill></wps:spPr>
                  <wps:bodyPr anchor="ctr"/>
                  <wps:txbx><w:txbxContent><w:p><w:r><w:t>FloatingBadge</w:t></w:r></w:p></w:txbxContent></wps:txbx>
                </wps:wsp></a:graphicData></a:graphic>
              </wp:anchor>
            </w:drawing>
          </mc:Choice>
          <mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent><w:p><w:r><w:t>DuplicateFallbackShouldSkip</w:t></w:r></w:p></w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback>
        </mc:AlternateContent>
      </w:r>
      <w:r>
        <mc:AlternateContent>
          <mc:Choice Requires="wpc">
            <w:drawing>
              <wp:inline>
                <wp:extent cx="4762500" cy="2857500"/>
                <a:graphic><a:graphicData><wpc:wpc>
                  <wps:wsp>
                    <wps:spPr><a:xfrm><a:off x="95250" y="95250"/><a:ext cx="1905000" cy="952500"/></a:xfrm><a:prstGeom prst="rect"/><a:noFill/><a:ln w="12700"><a:prstDash val="lgDash"/><a:solidFill><a:srgbClr val="1D4ED8"/></a:solidFill></a:ln></wps:spPr>
                    <wps:bodyPr anchor="ctr" vert="eaVert"/>
                    <wps:txbx><w:txbxContent><w:p><w:r><w:t>纵向框</w:t></w:r></w:p></w:txbxContent></wps:txbx>
                  </wps:wsp>
                  <wps:wsp>
                    <wps:spPr><a:xfrm flipH="1"><a:off x="2000250" y="571500"/><a:ext cx="952500" cy="19050"/></a:xfrm><a:prstGeom prst="straightConnector1"/><a:ln w="12700"><a:solidFill><a:srgbClr val="1D4ED8"/></a:solidFill><a:tailEnd type="triangle"/></a:ln></wps:spPr>
                  </wps:wsp>
                  <wps:wsp>
                    <wps:spPr>
                      <a:xfrm><a:off x="3048000" y="95250"/><a:ext cx="952500" cy="600000"/></a:xfrm>
                      <a:prstGeom prst="downArrow"/>
                      <a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="FDE68A"/></a:gs><a:gs pos="100000"><a:srgbClr val="D97706"><a:alpha val="50000"/></a:srgbClr></a:gs></a:gsLst><a:lin ang="5400000"/></a:gradFill>
                    </wps:spPr>
                  </wps:wsp>
                </wpc:wpc></a:graphicData></a:graphic>
              </wp:inline>
            </w:drawing>
          </mc:Choice>
        </mc:AlternateContent>
      </w:r>
    </w:p>
  </w:body>
</w:document>"##.as_bytes();

        let handle = build_docx_zip(&[("word/document.xml", doc_xml)]);
        let doc = DocxDoc::open(handle).expect("open wpc docx");
        let html = std::str::from_utf8(&doc.html).expect("utf8");

        assert!(html.contains("ov-docx-canvas"));
        assert!(html.contains("<svg"));
        assert!(html.contains("stroke-dasharray=\"9 4\""));
        assert!(html.contains("<polygon"));
        assert!(html.contains("linearGradient"));
        assert!(html.contains("url(#ov-dg-"));
        assert!(html.contains("stop-opacity=\"0.500\""));
        assert!(html.contains("writing-mode:vertical-rl"));
        assert!(html.contains("纵向框"));
        assert!(html.contains("FloatingBadge"));
        assert!(!html.contains("DuplicateFallbackShouldSkip"));
    }
}

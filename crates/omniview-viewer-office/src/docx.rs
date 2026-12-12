use crate::archive::{
    normalize_ooxml_target, read_zip_text_limited, validate_zip_archive, LazyMediaStore,
    MAX_TEXT_ENTRY_BYTES,
};
use crate::{BoxedReadSeek, DocxOutlineItem};
use ammonia::Builder;
use omniview_core::{AppError, ResourceHandle};
use roxmltree::{Document, Node};
use std::collections::{HashMap, HashSet};
use std::io::{BufReader, Read};
use std::sync::Arc;
use zip::ZipArchive;

pub struct DocxDoc {
    pub html: Arc<[u8]>,
    pub outline: Vec<DocxOutlineItem>,
    pub has_complex_elements: bool,
    pub media: LazyMediaStore,
}

impl DocxDoc {
    pub fn open(resource: Arc<dyn ResourceHandle>) -> Result<Self, AppError> {
        let reader = resource.open_seekable_reader()?;
        let mut archive = ZipArchive::new(BufReader::new(BoxedReadSeek(reader)))
            .map_err(|_| AppError::corrupted_document("invalid docx zip archive"))?;

        validate_zip_archive(&mut archive)?;

        let doc_xml =
            read_zip_text_limited(&mut archive, "word/document.xml", MAX_TEXT_ENTRY_BYTES)?;
        let rels_map = read_word_rels(&mut archive);

        let parsed = Document::parse(&doc_xml)
            .map_err(|_| AppError::corrupted_document("malformed word/document.xml"))?;

        let mut outline = Vec::new();
        let mut raw_html = String::with_capacity(doc_xml.len().min(65536));
        let mut used_media_ids: HashMap<String, String> = HashMap::new();
        let mut has_complex_elements = false;
        let mut para_idx: u32 = 0;

        let Some(body) = parsed
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "body")
        else {
            return Err(AppError::corrupted_document("missing word/body"));
        };

        for node in parsed.descendants() {
            if node.is_element()
                && matches!(
                    node.tag_name().name(),
                    "txbxContent" | "AlternateContent" | "oMath" | "oMathPara"
                )
            {
                has_complex_elements = true;
                break;
            }
        }

        let mut in_list = false;
        for child in body.children().filter(|n| n.is_element()) {
            match child.tag_name().name() {
                "p" => {
                    let is_list_item = has_child_named(child, "pPr")
                        .and_then(|ppr| has_child_named(ppr, "numPr"))
                        .is_some();

                    if is_list_item && !in_list {
                        raw_html.push_str("<ul>");
                        in_list = true;
                    } else if !is_list_item && in_list {
                        raw_html.push_str("</ul>");
                        in_list = false;
                    }

                    render_paragraph(
                        child,
                        &mut para_idx,
                        is_list_item,
                        &rels_map,
                        &mut used_media_ids,
                        &mut outline,
                        &mut raw_html,
                    );
                }
                "tbl" => {
                    if in_list {
                        raw_html.push_str("</ul>");
                        in_list = false;
                    }
                    render_table(
                        child,
                        &mut para_idx,
                        &rels_map,
                        &mut used_media_ids,
                        &mut raw_html,
                    );
                }
                _ => {}
            }
        }
        if in_list {
            raw_html.push_str("</ul>");
        }

        let media = LazyMediaStore::new(resource, used_media_ids);
        let clean_html = sanitize_office_html(&raw_html);
        Ok(Self {
            html: Arc::from(clean_html.into_bytes().into_boxed_slice()),
            outline,
            has_complex_elements,
            media,
        })
    }
}

pub(crate) fn sanitize_office_html(raw: &str) -> String {
    let mut tags: HashSet<&'static str> = HashSet::from([
        "h1", "h2", "h3", "h4", "h5", "h6", "p", "div", "span", "strong", "em", "u", "s", "ul",
        "ol", "li", "table", "thead", "tbody", "tr", "th", "td", "img", "br", "a",
    ]);
    let _ = &mut tags;
    Builder::new()
        .tags(tags)
        .add_generic_attributes(&["id", "class"])
        .add_tag_attributes("img", &["data-ov-media", "alt"])
        .add_tag_attributes("a", &["href"])
        .link_rel(Some("noopener noreferrer"))
        .clean(raw)
        .to_string()
}

fn read_word_rels<R: Read + std::io::Seek>(archive: &mut ZipArchive<R>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(xml) = read_zip_text_limited(
        archive,
        "word/_rels/document.xml.rels",
        MAX_TEXT_ENTRY_BYTES,
    ) else {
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
            } else if let Some(resolved) = normalize_ooxml_target("word", target) {
                map.insert(id.to_string(), resolved);
            }
        }
    }
    map
}

fn has_child_named<'a>(node: Node<'a, 'a>, local_name: &str) -> Option<Node<'a, 'a>> {
    node.children()
        .find(|n| n.is_element() && n.tag_name().name() == local_name)
}

fn heading_level(p_node: Node<'_, '_>) -> Option<u16> {
    let ppr = has_child_named(p_node, "pPr")?;
    let pstyle = has_child_named(ppr, "pStyle")?;
    let val = pstyle
        .attributes()
        .find(|a| a.name() == "val")
        .map(|a| a.value())?;
    let lower = val.to_ascii_lowercase();
    for lvl in 1u16..=6 {
        if lower == format!("heading{lvl}")
            || lower == format!("heading {lvl}")
            || lower == format!("{lvl}")
        {
            return Some(lvl);
        }
    }
    None
}

fn paragraph_align_class(p_node: Node<'_, '_>) -> &'static str {
    let Some(ppr) = has_child_named(p_node, "pPr") else {
        return "";
    };
    let Some(jc) = has_child_named(ppr, "jc") else {
        return "";
    };
    let val = jc
        .attributes()
        .find(|a| a.name() == "val")
        .map(|a| a.value())
        .unwrap_or("");
    match val {
        "center" => " class=\"ov-align-center\"",
        "right" | "end" => " class=\"ov-align-end\"",
        "both" => " class=\"ov-align-justify\"",
        _ => "",
    }
}

fn escape_html_text(input: &str) -> String {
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

fn render_run(
    run_node: Node<'_, '_>,
    rels_map: &HashMap<String, String>,
    used_media_ids: &mut HashMap<String, String>,
    plain_accum: &mut String,
    out: &mut String,
) {
    let rpr = has_child_named(run_node, "rPr");
    let bold = rpr.is_some_and(|r| has_child_named(r, "b").is_some());
    let italic = rpr.is_some_and(|r| has_child_named(r, "i").is_some());
    let underline = rpr.is_some_and(|r| has_child_named(r, "u").is_some());
    let strike = rpr.is_some_and(|r| has_child_named(r, "strike").is_some());

    let mut inner = String::new();
    for desc in run_node.descendants().filter(|n| n.is_element()) {
        match desc.tag_name().name() {
            "t" => {
                if let Some(txt) = desc.text() {
                    plain_accum.push_str(txt);
                    inner.push_str(&escape_html_text(txt));
                }
            }
            "br" => inner.push_str("<br/>"),
            "tab" => inner.push(' '),
            "blip" => {
                if let Some(embed_id) = desc
                    .attributes()
                    .find(|a| a.name() == "embed")
                    .map(|a| a.value())
                {
                    if let Some(target) = rels_map.get(embed_id) {
                        if !target.starts_with("external:") {
                            let media_id = format!("img_{embed_id}");
                            used_media_ids.insert(media_id.clone(), target.clone());
                            inner.push_str(&format!(
                                "<img data-ov-media=\"{}\" alt=\"\"/>",
                                escape_html_text(&media_id)
                            ));
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if inner.is_empty() {
        return;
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
    out.push_str(&inner);
}

fn render_paragraph(
    p_node: Node<'_, '_>,
    para_idx: &mut u32,
    is_list_item: bool,
    rels_map: &HashMap<String, String>,
    used_media_ids: &mut HashMap<String, String>,
    outline: &mut Vec<DocxOutlineItem>,
    out: &mut String,
) {
    let idx = *para_idx;
    *para_idx += 1;

    let mut body_html = String::new();
    let mut plain_text = String::new();

    for child in p_node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "r" => render_run(
                child,
                rels_map,
                used_media_ids,
                &mut plain_text,
                &mut body_html,
            ),
            "hyperlink" => {
                let mut link_html = String::new();
                for r in child
                    .children()
                    .filter(|n| n.is_element() && n.tag_name().name() == "r")
                {
                    render_run(r, rels_map, used_media_ids, &mut plain_text, &mut link_html);
                }
                let href = child
                    .attributes()
                    .find(|a| a.name() == "id")
                    .and_then(|a| rels_map.get(a.value()))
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
            _ => {}
        }
    }

    if body_html.is_empty() {
        return;
    }

    if let Some(level) = heading_level(p_node) {
        let title_trimmed = plain_text.trim().to_string();
        if !title_trimmed.is_empty() {
            outline.push(DocxOutlineItem {
                title: title_trimmed,
                level,
                paragraph_index: idx,
            });
        }
        out.push_str(&format!(
            "<h{level} id=\"ov-p-{idx}\"{}>{body_html}</h{level}>",
            paragraph_align_class(p_node)
        ));
    } else if is_list_item {
        out.push_str(&format!("<li id=\"ov-p-{idx}\">{body_html}</li>"));
    } else {
        out.push_str(&format!(
            "<p id=\"ov-p-{idx}\"{}>{body_html}</p>",
            paragraph_align_class(p_node)
        ));
    }
}

fn render_table(
    tbl_node: Node<'_, '_>,
    para_idx: &mut u32,
    rels_map: &HashMap<String, String>,
    used_media_ids: &mut HashMap<String, String>,
    out: &mut String,
) {
    out.push_str("<table><tbody>");
    for row in tbl_node
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "tr")
    {
        out.push_str("<tr>");
        for cell in row
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "tc")
        {
            out.push_str("<td>");
            let mut dummy_outline = Vec::new();
            for p in cell
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "p")
            {
                render_paragraph(
                    p,
                    para_idx,
                    false,
                    rels_map,
                    used_media_ids,
                    &mut dummy_outline,
                    out,
                );
            }
            out.push_str("</td>");
        }
        out.push_str("</tr>");
    }
    out.push_str("</tbody></table>");
}

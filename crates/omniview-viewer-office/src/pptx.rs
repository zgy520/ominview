use crate::docx::{
    guess_media_mime, normalize_ooxml_target, read_zip_bytes_opt, read_zip_text,
    sanitize_office_html, validate_zip_paths,
};
use crate::{BoxedReadSeek, PptxSlideContent, PptxSlideSummary};
use omniview_core::{AppError, ResourceHandle};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::BufReader;
use zip::ZipArchive;

pub struct PptxDoc {
    pub slides: Vec<PptxSlideContent>,
    pub summaries: Vec<PptxSlideSummary>,
    pub aspect_ratio: f64,
    pub has_complex_elements: bool,
    pub media: HashMap<String, (Vec<u8>, &'static str)>,
}

impl PptxDoc {
    pub fn open(resource: &dyn ResourceHandle) -> Result<Self, AppError> {
        let reader = resource.open_seekable_reader()?;
        let mut archive = ZipArchive::new(BufReader::new(BoxedReadSeek(reader)))
            .map_err(|_| AppError::corrupted_document("invalid pptx zip archive"))?;
        validate_zip_paths(&mut archive)?;

        let pres_xml = read_zip_text(&mut archive, "ppt/presentation.xml")?;
        let pres_doc = Document::parse(&pres_xml)
            .map_err(|_| AppError::corrupted_document("malformed ppt/presentation.xml"))?;

        let aspect_ratio = parse_aspect_ratio(&pres_doc);
        let pres_rels = read_rels_for(&mut archive, "ppt/_rels/presentation.xml.rels", "ppt");

        let mut slide_paths: Vec<String> = Vec::new();
        for sld_id in pres_doc
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "sldId")
        {
            if let Some(r_id) = sld_id
                .attributes()
                .find(|a| a.name() == "id")
                .map(|a| a.value())
            {
                // `sldId` has both numeric `id` and `r:id`; pick the one present in rels_map.
                let rid_attr = sld_id
                    .attributes()
                    .find(|a| a.name() == "id" && pres_rels.contains_key(a.value()))
                    .map(|a| a.value())
                    .unwrap_or(r_id);
                if let Some(target) = pres_rels.get(rid_attr) {
                    slide_paths.push(target.clone());
                }
            }
        }

        if slide_paths.is_empty() {
            // Fallback: scan ordered `ppt/slides/slide*.xml` in archive
            let mut names: Vec<String> = Vec::new();
            for i in 0..archive.len() {
                if let Ok(entry) = archive.by_index(i) {
                    let n = entry.name().to_string();
                    if n.starts_with("ppt/slides/slide") && n.ends_with(".xml") {
                        names.push(n);
                    }
                }
            }
            names.sort();
            slide_paths = names;
        }

        if slide_paths.is_empty() {
            return Err(AppError::corrupted_document("pptx has no slides"));
        }

        let mut slides = Vec::with_capacity(slide_paths.len());
        let mut summaries = Vec::with_capacity(slide_paths.len());
        let mut media = HashMap::new();
        let mut has_complex_elements = false;

        for (idx, slide_path) in slide_paths.iter().enumerate() {
            let slide_xml = read_zip_text(&mut archive, slide_path)?;
            let slide_doc = Document::parse(&slide_xml)
                .map_err(|_| AppError::corrupted_document("malformed slide xml"))?;

            if slide_doc.descendants().any(|n| {
                n.is_element()
                    && matches!(
                        n.tag_name().name(),
                        "chart" | "dgm" | "oleObj" | "AlternateContent"
                    )
            }) {
                has_complex_elements = true;
            }

            let slide_rels_path = rels_path_for_part(slide_path);
            let slide_dir = slide_path
                .rsplit_once('/')
                .map(|(d, _)| d)
                .unwrap_or("ppt/slides");
            let slide_rels = read_rels_for(&mut archive, &slide_rels_path, slide_dir);

            let mut used_media = HashMap::new();
            let mut title_candidate = String::new();
            let mut raw_html = String::new();

            render_slide_dom(
                &slide_doc,
                idx as u32,
                &slide_rels,
                &mut used_media,
                &mut title_candidate,
                &mut raw_html,
            );

            for (media_id, archive_path) in used_media {
                if let std::collections::hash_map::Entry::Vacant(e) = media.entry(media_id) {
                    if let Some(bytes) = read_zip_bytes_opt(&mut archive, &archive_path) {
                        e.insert((bytes, guess_media_mime(&archive_path)));
                    }
                }
            }

            let final_title = if title_candidate.trim().is_empty() {
                format!("Slide {}", idx + 1)
            } else {
                title_candidate.trim().to_string()
            };

            summaries.push(PptxSlideSummary {
                slide_index: idx as u32,
                title: final_title.clone(),
            });
            slides.push(PptxSlideContent {
                slide_index: idx as u32,
                title: final_title,
                html: sanitize_office_html(&raw_html),
                aspect_ratio,
            });
        }

        Ok(Self {
            slides,
            summaries,
            aspect_ratio,
            has_complex_elements,
            media,
        })
    }
}

fn parse_aspect_ratio(pres_doc: &Document<'_>) -> f64 {
    if let Some(sz) = pres_doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "sldSz")
    {
        let cx = sz.attribute("cx").and_then(|v| v.parse::<f64>().ok());
        let cy = sz.attribute("cy").and_then(|v| v.parse::<f64>().ok());
        if let (Some(w), Some(h)) = (cx, cy) {
            if w > 0.0 && h > 0.0 {
                return w / h;
            }
        }
    }
    16.0 / 9.0
}

fn rels_path_for_part(part_path: &str) -> String {
    match part_path.rsplit_once('/') {
        Some((dir, file)) => format!("{dir}/_rels/{file}.rels"),
        None => format!("_rels/{part_path}.rels"),
    }
}

fn read_rels_for<R: std::io::Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    rels_path: &str,
    base_dir: &str,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let Ok(xml) = read_zip_text(archive, rels_path) else {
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
            if !mode.eq_ignore_ascii_case("External") {
                if let Some(resolved) = normalize_ooxml_target(base_dir, target) {
                    map.insert(id.to_string(), resolved);
                }
            }
        }
    }
    map
}

fn escape_text(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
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

fn shape_is_title(sp: Node<'_, '_>) -> bool {
    sp.descendants().any(|n| {
        n.is_element()
            && n.tag_name().name() == "ph"
            && matches!(
                n.attribute("type"),
                Some("title") | Some("ctrTitle") | Some("subTitle")
            )
    })
}

fn render_slide_dom(
    doc: &Document<'_>,
    slide_index: u32,
    rels: &HashMap<String, String>,
    used_media: &mut HashMap<String, String>,
    title_out: &mut String,
    html_out: &mut String,
) {
    let Some(sp_tree) = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "spTree")
    else {
        return;
    };

    for child in sp_tree.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "sp" => {
                let is_title = shape_is_title(child);
                let mut paragraphs = Vec::new();
                for p in child
                    .descendants()
                    .filter(|n| n.is_element() && n.tag_name().name() == "p")
                {
                    let mut p_text = String::new();
                    for t in p
                        .descendants()
                        .filter(|n| n.is_element() && n.tag_name().name() == "t")
                    {
                        if let Some(txt) = t.text() {
                            p_text.push_str(txt);
                        }
                    }
                    if !p_text.trim().is_empty() {
                        paragraphs.push(p_text);
                    }
                }
                if paragraphs.is_empty() {
                    continue;
                }
                if is_title {
                    if title_out.is_empty() {
                        *title_out = paragraphs[0].clone();
                    }
                    for line in &paragraphs {
                        html_out.push_str(&format!(
                            "<h2 class=\"ov-slide-title\">{}</h2>",
                            escape_text(line)
                        ));
                    }
                } else {
                    html_out.push_str("<ul class=\"ov-slide-bullets\">");
                    for line in &paragraphs {
                        html_out.push_str(&format!("<li>{}</li>", escape_text(line)));
                    }
                    html_out.push_str("</ul>");
                }
            }
            "pic" => {
                for blip in child
                    .descendants()
                    .filter(|n| n.is_element() && n.tag_name().name() == "blip")
                {
                    if let Some(embed_id) = blip
                        .attributes()
                        .find(|a| a.name() == "embed")
                        .map(|a| a.value())
                    {
                        if let Some(target) = rels.get(embed_id) {
                            let media_id = format!("slide_{slide_index}_{embed_id}");
                            used_media.insert(media_id.clone(), target.clone());
                            html_out.push_str(&format!(
                                "<div class=\"ov-slide-media\"><img data-ov-media=\"{}\" alt=\"\"/></div>",
                                escape_text(&media_id)
                            ));
                        }
                    }
                }
            }
            _ => {}
        }
    }
}

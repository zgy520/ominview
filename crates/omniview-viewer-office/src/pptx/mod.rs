pub mod shapes;
pub mod theme;

use self::shapes::{render_sp_tree, PlaceholderDefaults, SlideRenderCtx};
use self::theme::{resolve_bg_css, PptxTheme};
use crate::archive::{
    normalize_ooxml_target, read_zip_text_limited, sanitize_slide_html, validate_zip_archive,
    LazyMediaStore, MAX_TEXT_ENTRY_BYTES,
};
use crate::docx::styles::attr_local;
use crate::{BoxedReadSeek, PptxSearchHit, PptxSearchResponse, PptxSlideContent, PptxSlideSummary};
use omniview_core::{AppError, CancelToken, ResourceHandle};
use roxmltree::Document;
use std::collections::{HashMap, VecDeque};
use std::io::BufReader;
use std::sync::{Arc, Mutex};
use zip::ZipArchive;

const MAX_CACHED_SLIDES: usize = 16;
const LOGICAL_CANVAS_W: f64 = 960.0;

struct SlideCache {
    order: VecDeque<u32>,
    slides: HashMap<u32, PptxSlideContent>,
}

impl SlideCache {
    fn new() -> Self {
        Self {
            order: VecDeque::new(),
            slides: HashMap::new(),
        }
    }

    fn get(&mut self, idx: u32) -> Option<PptxSlideContent> {
        let slide = self.slides.get(&idx)?.clone();
        if let Some(pos) = self.order.iter().position(|&x| x == idx) {
            self.order.remove(pos);
        }
        self.order.push_back(idx);
        Some(slide)
    }

    fn insert(&mut self, idx: u32, slide: PptxSlideContent) {
        if !self.slides.contains_key(&idx) && self.slides.len() >= MAX_CACHED_SLIDES {
            if let Some(oldest) = self.order.pop_front() {
                self.slides.remove(&oldest);
            }
        }
        self.slides.insert(idx, slide);
        if let Some(pos) = self.order.iter().position(|&x| x == idx) {
            self.order.remove(pos);
        }
        self.order.push_back(idx);
    }
}

pub struct PptxDoc {
    resource: Arc<dyn ResourceHandle>,
    slide_paths: Vec<String>,
    pub summaries: Vec<PptxSlideSummary>,
    pub aspect_ratio: f64,
    pub canvas_width: f64,
    pub canvas_height: f64,
    slide_emu_w: f64,
    slide_emu_h: f64,
    theme: PptxTheme,
    pub has_complex_elements: bool,
    pub media: LazyMediaStore,
    cache: Mutex<SlideCache>,
}

impl PptxDoc {
    pub fn open(resource: Arc<dyn ResourceHandle>) -> Result<Self, AppError> {
        let reader = resource.open_seekable_reader()?;
        let mut archive = ZipArchive::new(BufReader::new(BoxedReadSeek(reader)))
            .map_err(|_| AppError::corrupted_document("invalid pptx zip archive"))?;
        validate_zip_archive(&mut archive)?;

        let pres_xml =
            read_zip_text_limited(&mut archive, "ppt/presentation.xml", MAX_TEXT_ENTRY_BYTES)?;
        let pres_doc = Document::parse(&pres_xml)
            .map_err(|_| AppError::corrupted_document("malformed ppt/presentation.xml"))?;

        let (slide_emu_w, slide_emu_h) = parse_slide_emu_size(&pres_doc);
        let aspect_ratio = slide_emu_w / slide_emu_h;
        let canvas_width = LOGICAL_CANVAS_W;
        let canvas_height = (LOGICAL_CANVAS_W / aspect_ratio).round().max(240.0);
        let theme = PptxTheme::load(&mut archive);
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

        // Fast lightweight title & complexity scan only (shapes/layouts/notes are parsed lazily on get_slide).
        let mut summaries = Vec::with_capacity(slide_paths.len());
        let mut has_complex_elements = false;
        for (idx, slide_path) in slide_paths.iter().enumerate() {
            let slide_xml = read_zip_text_limited(&mut archive, slide_path, MAX_TEXT_ENTRY_BYTES)?;
            if !has_complex_elements
                && (slide_xml.contains("<c:chart")
                    || slide_xml.contains(":chart")
                    || slide_xml.contains("<dgm:")
                    || slide_xml.contains("oleObj")
                    || slide_xml.contains("AlternateContent"))
            {
                has_complex_elements = true;
            }
            let title = extract_quick_slide_title(&slide_xml)
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("Slide {}", idx + 1));
            summaries.push(PptxSlideSummary {
                slide_index: idx as u32,
                title,
            });
        }

        let media = LazyMediaStore::new(Arc::clone(&resource), HashMap::new());
        Ok(Self {
            resource,
            slide_paths,
            summaries,
            aspect_ratio,
            canvas_width,
            canvas_height,
            slide_emu_w,
            slide_emu_h,
            theme,
            has_complex_elements,
            media,
            cache: Mutex::new(SlideCache::new()),
        })
    }

    pub fn slide_count(&self) -> u32 {
        self.slide_paths.len() as u32
    }

    pub fn get_slide(&self, slide_index: u32) -> Result<PptxSlideContent, AppError> {
        {
            let mut guard = self.cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(hit) = guard.get(slide_index) {
                return Ok(hit);
            }
        }

        let slide_path = self
            .slide_paths
            .get(slide_index as usize)
            .ok_or_else(|| AppError::internal(format!("slide {slide_index} out of bounds")))?;

        let reader = self.resource.open_seekable_reader()?;
        let mut archive = ZipArchive::new(BufReader::new(BoxedReadSeek(reader)))
            .map_err(|_| AppError::corrupted_document("invalid pptx zip archive"))?;

        let slide_xml = read_zip_text_limited(&mut archive, slide_path, MAX_TEXT_ENTRY_BYTES)?;
        let slide_doc = Document::parse(&slide_xml)
            .map_err(|_| AppError::corrupted_document("malformed slide xml"))?;

        let slide_rels_path = rels_path_for_part(slide_path);
        let slide_dir = slide_path
            .rsplit_once('/')
            .map(|(d, _)| d)
            .unwrap_or("ppt/slides");
        let slide_rels = read_rels_for_all(&mut archive, &slide_rels_path, slide_dir);

        // Load layout + master placeholders & background inheritance
        let mut placeholders = PlaceholderDefaults::default();
        let mut inherited_bg: Option<String> = None;

        if let Some(layout_path) = slide_rels
            .iter()
            .find(|(_, target)| target.contains("slideLayouts/"))
            .map(|(_, target)| target.as_str())
        {
            let layout_dir = layout_path
                .rsplit_once('/')
                .map(|(d, _)| d)
                .unwrap_or("ppt/slideLayouts");
            let layout_rels =
                read_rels_for_all(&mut archive, &rels_path_for_part(layout_path), layout_dir);

            if let Some(master_path) = layout_rels
                .iter()
                .find(|(_, target)| target.contains("slideMasters/"))
                .map(|(_, target)| target.as_str())
            {
                if let Ok(master_xml) =
                    read_zip_text_limited(&mut archive, master_path, MAX_TEXT_ENTRY_BYTES)
                {
                    if let Ok(master_doc) = Document::parse(&master_xml) {
                        placeholders.collect_from(
                            &master_doc,
                            self.slide_emu_w,
                            self.slide_emu_h,
                            self.canvas_width,
                            self.canvas_height,
                        );
                        inherited_bg = resolve_bg_css(&master_doc, &self.theme);
                    }
                }
            }

            if let Ok(layout_xml) =
                read_zip_text_limited(&mut archive, layout_path, MAX_TEXT_ENTRY_BYTES)
            {
                if let Ok(layout_doc) = Document::parse(&layout_xml) {
                    placeholders.collect_from(
                        &layout_doc,
                        self.slide_emu_w,
                        self.slide_emu_h,
                        self.canvas_width,
                        self.canvas_height,
                    );
                    if let Some(l_bg) = resolve_bg_css(&layout_doc, &self.theme) {
                        inherited_bg = Some(l_bg);
                    }
                }
            }
        }

        let slide_bg = resolve_bg_css(&slide_doc, &self.theme).or(inherited_bg);

        let notes = slide_rels
            .iter()
            .find(|(_, target)| target.contains("notesSlides/"))
            .and_then(|(_, target)| {
                read_zip_text_limited(&mut archive, target, MAX_TEXT_ENTRY_BYTES).ok()
            })
            .and_then(|xml| extract_notes_text(&xml));

        let mut used_media = HashMap::new();
        let mut title_candidate = String::new();
        let mut inner_html = String::new();

        if let Some(bg_css) = slide_bg {
            inner_html.push_str(&format!(
                "<div class=\"ov-slide-bg\" style=\"position:absolute;left:0;top:0;width:{:.1}px;height:{:.1}px;background:{bg_css}\"></div>",
                self.canvas_width, self.canvas_height
            ));
        }

        if let Some(sp_tree) = slide_doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "spTree")
        {
            let mut ctx = SlideRenderCtx {
                slide_index,
                slide_emu_w: self.slide_emu_w,
                slide_emu_h: self.slide_emu_h,
                canvas_w: self.canvas_width,
                canvas_h: self.canvas_height,
                rels: &slide_rels,
                theme: &self.theme,
                placeholders: &placeholders,
                used_media: &mut used_media,
                title_out: &mut title_candidate,
            };
            render_sp_tree(sp_tree, &mut ctx, None, &mut inner_html);
        }

        self.media.register_media_paths(used_media);

        let final_title = if !title_candidate.trim().is_empty() {
            title_candidate.trim().to_string()
        } else {
            self.summaries
                .get(slide_index as usize)
                .map(|s| s.title.clone())
                .unwrap_or_else(|| format!("Slide {}", slide_index + 1))
        };

        let slide = PptxSlideContent {
            slide_index,
            title: final_title,
            html: sanitize_slide_html(&inner_html),
            aspect_ratio: self.aspect_ratio,
            canvas_width: self.canvas_width,
            canvas_height: self.canvas_height,
            notes,
        };

        let mut guard = self.cache.lock().unwrap_or_else(|p| p.into_inner());
        guard.insert(slide_index, slide.clone());
        Ok(slide)
    }

    pub fn search_pptx(
        &self,
        query: &str,
        case_sensitive: bool,
        max_hits: usize,
        cancel: &CancelToken,
    ) -> Result<PptxSearchResponse, AppError> {
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(PptxSearchResponse {
                hits: Vec::new(),
                total_hits: 0,
                truncated: false,
            });
        }
        let needle = if case_sensitive {
            trimmed.to_string()
        } else {
            trimmed.to_lowercase()
        };
        let cap = max_hits.clamp(1, 500);

        let reader = self.resource.open_seekable_reader()?;
        let mut archive = ZipArchive::new(BufReader::new(BoxedReadSeek(reader)))
            .map_err(|_| AppError::corrupted_document("invalid pptx zip archive"))?;

        let mut hits = Vec::new();
        let mut total_hits: u32 = 0;
        let mut truncated = false;

        for (idx, path) in self.slide_paths.iter().enumerate() {
            if cancel.is_cancelled() {
                return Err(AppError::internal("pptx search cancelled"));
            }
            let Ok(xml) = read_zip_text_limited(&mut archive, path, MAX_TEXT_ENTRY_BYTES) else {
                continue;
            };
            let plain = extract_all_slide_text(&xml);
            let hay = if case_sensitive {
                plain.clone()
            } else {
                plain.to_lowercase()
            };
            if let Some(byte_pos) = hay.find(&needle) {
                total_hits = total_hits.saturating_add(1);
                if hits.len() < cap {
                    let snippet = build_snippet(&plain, byte_pos, needle.len());
                    let title = self
                        .summaries
                        .get(idx)
                        .map(|s| s.title.clone())
                        .unwrap_or_else(|| format!("Slide {}", idx + 1));
                    hits.push(PptxSearchHit {
                        slide_index: idx as u32,
                        title,
                        snippet,
                    });
                } else {
                    truncated = true;
                }
            }
        }

        Ok(PptxSearchResponse {
            hits,
            total_hits,
            truncated,
        })
    }
}

fn parse_slide_emu_size(pres_doc: &Document<'_>) -> (f64, f64) {
    if let Some(sz) = pres_doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "sldSz")
    {
        let cx = sz.attribute("cx").and_then(|v| v.parse::<f64>().ok());
        let cy = sz.attribute("cy").and_then(|v| v.parse::<f64>().ok());
        if let (Some(w), Some(h)) = (cx, cy) {
            if w > 0.0 && h > 0.0 {
                return (w, h);
            }
        }
    }
    (12_192_000.0, 6_858_000.0)
}

fn extract_quick_slide_title(slide_xml: &str) -> Option<String> {
    let doc = Document::parse(slide_xml).ok()?;
    for sp in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "sp")
    {
        let is_title = sp.descendants().any(|n| {
            n.is_element()
                && n.tag_name().name() == "ph"
                && matches!(
                    n.attribute("type"),
                    Some("title") | Some("ctrTitle") | Some("subTitle")
                )
        });
        if !is_title {
            continue;
        }
        let mut out = String::new();
        for t in sp
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "t")
        {
            if let Some(s) = t.text() {
                out.push_str(s);
            }
        }
        let trimmed = out.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    None
}

fn extract_all_slide_text(xml: &str) -> String {
    let Ok(doc) = Document::parse(xml) else {
        return String::new();
    };
    let mut parts = Vec::new();
    for t in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "t")
    {
        if let Some(s) = t.text() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                parts.push(trimmed);
            }
        }
    }
    parts.join(" ")
}

fn extract_notes_text(xml: &str) -> Option<String> {
    let doc = Document::parse(xml).ok()?;
    let mut lines = Vec::new();
    for sp in doc
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "sp")
    {
        // Skip slide number placeholder in notes
        let is_sld_num = sp.descendants().any(|n| {
            n.is_element() && n.tag_name().name() == "ph" && attr_local(n, "type") == Some("sldNum")
        });
        if is_sld_num {
            continue;
        }
        for p in sp
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "p")
        {
            let mut line = String::new();
            for t in p
                .descendants()
                .filter(|n| n.is_element() && n.tag_name().name() == "t")
            {
                if let Some(s) = t.text() {
                    line.push_str(s);
                }
            }
            if !line.trim().is_empty() {
                lines.push(line.trim().to_string());
            }
        }
    }
    if lines.is_empty() {
        None
    } else {
        Some(lines.join("\n"))
    }
}

fn build_snippet(hay: &str, byte_pos: usize, match_len: usize) -> String {
    let start = hay
        .char_indices()
        .take_while(|(idx, _)| *idx <= byte_pos.saturating_sub(24))
        .last()
        .map(|(idx, _)| idx)
        .unwrap_or(0);
    let end = hay
        .char_indices()
        .find(|(idx, _)| *idx >= (byte_pos + match_len + 36).min(hay.len()))
        .map(|(idx, _)| idx)
        .unwrap_or(hay.len());
    let slice = hay[start..end].trim();
    if start > 0 {
        format!("…{slice}")
    } else {
        slice.to_string()
    }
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
            if !mode.eq_ignore_ascii_case("External") {
                if let Some(resolved) = normalize_ooxml_target(base_dir, target) {
                    map.insert(id.to_string(), resolved);
                }
            }
        }
    }
    map
}

fn read_rels_for_all<R: std::io::Read + std::io::Seek>(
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
                map.insert(id.to_string(), target.to_string());
            } else if let Some(resolved) = normalize_ooxml_target(base_dir, target) {
                map.insert(id.to_string(), resolved);
            }
        }
    }
    map
}

#[cfg(test)]
mod tests {
    use super::*;
    use omniview_core::{ReadSeek, ResourceUri};
    use std::io::{Cursor, Read, Write};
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

    #[test]
    fn renders_positioned_canvas_shapes_tables_notes_and_searches_lazily() {
        let entries: &[(&str, &[u8])] = &[
            (
                "ppt/presentation.xml",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
  <p:sldSz cx="12192000" cy="6858000"/>
</p:presentation>"#,
            ),
            (
                "ppt/_rels/presentation.xml.rels",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
</Relationships>"#,
            ),
            (
                "ppt/theme/theme1.xml",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <a:themeElements><a:clrScheme name="Office">
    <a:dk1><a:srgbClr val="111827"/></a:dk1>
    <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
    <a:accent1><a:srgbClr val="2563EB"/></a:accent1>
  </a:clrScheme></a:themeElements>
</a:theme>"#,
            ),
            (
                "ppt/slides/_rels/slide1.xml.rels",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/>
</Relationships>"#,
            ),
            (
                "ppt/notesSlides/notesSlide1.xml",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Speaker talking point</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld>
</p:notes>"#,
            ),
            (
                "ppt/slides/slide1.xml",
                br#"<?xml version="1.0" encoding="UTF-8"?>
<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="F8FAFC"/></a:solidFill></p:bgPr></p:bg>
    <p:spTree>
      <p:sp>
        <p:nvSpPr><p:cNvPr id="2" name="Title"/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>
        <p:spPr>
          <a:xfrm><a:off x="609600" y="342900"/><a:ext cx="9144000" cy="914400"/></a:xfrm>
          <a:prstGeom prst="roundRect"/>
          <a:solidFill><a:schemeClr val="accent1"/></a:solidFill>
        </p:spPr>
        <p:txBody><a:p><a:r><a:rPr sz="2400" b="1"/><a:t>Canvas Title</a:t></a:r></a:p></p:txBody>
      </p:sp>
      <p:graphicFrame>
        <p:xfrm><a:off x="609600" y="1800000"/><a:ext cx="6000000" cy="1800000"/></p:xfrm>
        <a:graphic><a:graphicData><a:tbl>
          <a:tr><a:tc><a:txBody><a:p><a:r><a:t>MetricCell</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
        </a:tbl></a:graphicData></a:graphic>
      </p:graphicFrame>
    </p:spTree>
  </p:cSld>
</p:sld>"#,
            ),
        ];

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
        let handle: Arc<dyn ResourceHandle> = Arc::new(MemHandle {
            uri: ResourceUri::parse("file:///D:/offices/canvas.pptx").expect("uri"),
            bytes: cursor.into_inner(),
        });

        let doc = PptxDoc::open(handle).expect("open pptx");
        assert_eq!(doc.slide_count(), 1);
        assert_eq!(doc.summaries[0].title, "Canvas Title");

        let slide = doc.get_slide(0).expect("slide 0");
        assert_eq!(slide.canvas_width, 960.0);
        assert_eq!(slide.notes.as_deref(), Some("Speaker talking point"));
        assert!(
            slide.html.contains("position:absolute") || slide.html.contains("position: absolute")
        );
        assert!(slide.html.contains("<svg"));
        assert!(slide.html.contains("#2563EB") || slide.html.contains("#2563eb"));
        assert!(slide.html.contains("MetricCell"));

        let search = doc
            .search_pptx("metriccell", false, 20, &CancelToken::new())
            .expect("search");
        assert_eq!(search.total_hits, 1);
        assert_eq!(search.hits[0].slide_index, 0);
    }
}

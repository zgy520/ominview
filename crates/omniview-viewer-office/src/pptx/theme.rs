use crate::archive::{read_zip_text_limited, MAX_TEXT_ENTRY_BYTES};
use crate::docx::styles::{
    apply_ooxml_hsl_color_mods, attr_local, child_named, normalize_hex_6, ThemeData,
};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::{Read, Seek};
use zip::ZipArchive;

#[derive(Debug, Clone)]
pub enum SlideBackground {
    Css(String),
    ImageRel(String),
}

#[derive(Debug, Clone, Default)]
pub struct PptxTheme {
    pub canonical_colors: HashMap<String, String>,
    pub data: ThemeData,
    pub raw_xml: String,
}

impl PptxTheme {
    pub fn load<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Self {
        Self::load_path(archive, "ppt/theme/theme1.xml")
    }

    pub fn load_path<R: Read + Seek>(archive: &mut ZipArchive<R>, theme_path: &str) -> Self {
        let Ok(xml) = read_zip_text_limited(archive, theme_path, MAX_TEXT_ENTRY_BYTES) else {
            return Self::default();
        };
        Self::from_xml(&xml)
    }

    pub fn from_xml(xml: &str) -> Self {
        let data = ThemeData::parse(xml);
        let canonical_colors = data.colors.clone();
        Self {
            canonical_colors,
            data,
            raw_xml: xml.to_string(),
        }
    }

    pub fn with_clr_map(&self, doc: &Document<'_>) -> Self {
        let map_node = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "clrMap")
            .or_else(|| {
                doc.descendants()
                    .find(|n| n.is_element() && n.tag_name().name() == "overrideClrMapping")
            });
        let Some(node) = map_node else {
            return self.clone();
        };

        let mut next = self.clone();
        for slot in [
            "bg1", "tx1", "bg2", "tx2", "accent1", "accent2", "accent3", "accent4", "accent5",
            "accent6", "hlink", "folHlink",
        ] {
            if let Some(target) = node.attribute(slot) {
                if let Some(hex) = self.canonical_colors.get(target).cloned() {
                    next.data.colors.insert(slot.to_string(), hex);
                }
            }
        }
        if let Some(bg1) = next.data.colors.get("bg1").cloned() {
            next.data.colors.insert("background1".to_string(), bg1);
        }
        if let Some(bg2) = next.data.colors.get("bg2").cloned() {
            next.data.colors.insert("background2".to_string(), bg2);
        }
        if let Some(tx1) = next.data.colors.get("tx1").cloned() {
            next.data.colors.insert("text1".to_string(), tx1);
        }
        if let Some(tx2) = next.data.colors.get("tx2").cloned() {
            next.data.colors.insert("text2".to_string(), tx2);
        }
        next
    }

    pub fn resolve_color_node(&self, color_node: Node<'_, '_>) -> Option<String> {
        let base_hex = match color_node.tag_name().name() {
            "srgbClr" => attr_local(color_node, "val").and_then(normalize_hex_6)?,
            "schemeClr" => {
                let val = attr_local(color_node, "val")?;
                self.data.colors.get(val).cloned()?
            }
            "sysClr" => attr_local(color_node, "lastClr")
                .or_else(|| attr_local(color_node, "val"))
                .and_then(normalize_hex_6)?,
            _ => return None,
        };
        Some(apply_ooxml_color_mods(&base_hex, color_node))
    }

    pub fn resolve_fill_css(&self, parent: Node<'_, '_>) -> Option<String> {
        if let Some(solid) = child_named(parent, "solidFill") {
            return self.resolve_solid_node(solid);
        }
        if let Some(grad) = child_named(parent, "gradFill") {
            return self.resolve_grad_node(grad);
        }
        if parent.tag_name().name() == "solidFill" {
            return self.resolve_solid_node(parent);
        }
        if parent.tag_name().name() == "gradFill" {
            return self.resolve_grad_node(parent);
        }
        None
    }

    fn resolve_solid_node(&self, solid: Node<'_, '_>) -> Option<String> {
        for child in solid.children().filter(|n| n.is_element()) {
            if let Some(c) = self.resolve_color_node(child) {
                return Some(c);
            }
        }
        None
    }

    fn resolve_grad_node(&self, grad: Node<'_, '_>) -> Option<String> {
        let mut stop_items: Vec<(f64, String)> = Vec::new();
        if let Some(gs_lst) = child_named(grad, "gsLst") {
            for gs in gs_lst
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "gs")
            {
                let pos = attr_local(gs, "pos")
                    .and_then(|s| s.parse::<f64>().ok())
                    .map(|v| (v / 1000.0).clamp(0.0, 100.0))
                    .unwrap_or(0.0);
                for child in gs.children().filter(|n| n.is_element()) {
                    if let Some(c) = self.resolve_color_node(child) {
                        stop_items.push((pos, c));
                        break;
                    }
                }
            }
        }
        if stop_items.is_empty() {
            return None;
        }
        stop_items.sort_by(|a, b| a.0.total_cmp(&b.0));
        if stop_items.len() == 1 {
            return Some(stop_items.remove(0).1);
        }
        let stops: Vec<String> = stop_items
            .into_iter()
            .map(|(pos, c)| format!("{c} {pos:.0}%"))
            .collect();
        if child_named(grad, "path").is_some() {
            return Some(format!("radial-gradient(circle, {})", stops.join(", ")));
        }
        let angle_deg = child_named(grad, "lin")
            .and_then(|lin| attr_local(lin, "ang"))
            .and_then(|s| s.parse::<f64>().ok())
            .map(|v| ((v / 60000.0) + 90.0) % 360.0)
            .unwrap_or(180.0);
        Some(format!(
            "linear-gradient({angle_deg:.0}deg, {})",
            stops.join(", ")
        ))
    }

    fn with_ph_clr(&self, ph_hex: &str) -> Self {
        let mut next = self.clone();
        next.data
            .colors
            .insert("phClr".to_string(), ph_hex.to_string());
        next
    }
}

pub fn resolve_bg(doc: &Document<'_>, theme: &PptxTheme) -> Option<SlideBackground> {
    let bg = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "bg")?;
    if let Some(bg_pr) = child_named(bg, "bgPr") {
        if let Some(embed_id) = child_named(bg_pr, "blipFill")
            .and_then(|bf| child_named(bf, "blip"))
            .and_then(|b| attr_local(b, "embed"))
        {
            return Some(SlideBackground::ImageRel(embed_id.to_string()));
        }
        if let Some(css) = theme.resolve_fill_css(bg_pr) {
            return Some(SlideBackground::Css(css));
        }
    }
    if let Some(bg_ref) = child_named(bg, "bgRef") {
        let idx = attr_local(bg_ref, "idx")
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0);
        let mut ph_css: Option<String> = None;
        for child in bg_ref.children().filter(|n| n.is_element()) {
            if let Some(c) = theme.resolve_color_node(child) {
                ph_css = Some(c);
                break;
            }
        }
        if idx >= 1001 && !theme.raw_xml.is_empty() {
            if let (Some(ref ph_val), Ok(theme_doc)) = (&ph_css, Document::parse(&theme.raw_xml)) {
                if let Some(fill_node) = theme_doc
                    .descendants()
                    .find(|n| n.is_element() && n.tag_name().name() == "bgFillStyleLst")
                    .and_then(|lst| lst.children().filter(|n| n.is_element()).nth(idx - 1001))
                {
                    if ph_val.starts_with('#') {
                        let ph_theme = theme.with_ph_clr(ph_val);
                        if let Some(css) = ph_theme.resolve_fill_css(fill_node) {
                            return Some(SlideBackground::Css(css));
                        }
                    }
                }
            }
        }
        if let Some(css) = ph_css {
            return Some(SlideBackground::Css(css));
        }
    }
    None
}

fn apply_ooxml_color_mods(hex: &str, node: Node<'_, '_>) -> String {
    let (rgb_hex, alpha) = apply_ooxml_hsl_color_mods(hex, node);
    if alpha < 0.999 {
        if let Some(clean) = rgb_hex.strip_prefix('#') {
            if clean.len() == 6 {
                let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(0);
                let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(0);
                let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(0);
                return format!("rgba({r},{g},{b},{alpha:.2})");
            }
        }
    }
    rgb_hex
}

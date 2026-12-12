use crate::archive::{read_zip_text_limited, MAX_TEXT_ENTRY_BYTES};
use crate::docx::styles::{attr_local, child_named, normalize_hex_6, ThemeData};
use roxmltree::{Document, Node};
use std::io::{Read, Seek};
use zip::ZipArchive;

#[derive(Debug, Clone, Default)]
pub struct PptxTheme {
    pub data: ThemeData,
}

impl PptxTheme {
    pub fn load<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Self {
        let Ok(xml) = read_zip_text_limited(archive, "ppt/theme/theme1.xml", MAX_TEXT_ENTRY_BYTES)
        else {
            return Self::default();
        };
        Self {
            data: ThemeData::parse(&xml),
        }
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
            for child in solid.children().filter(|n| n.is_element()) {
                if let Some(c) = self.resolve_color_node(child) {
                    return Some(c);
                }
            }
        }
        if let Some(grad) = child_named(parent, "gradFill") {
            let mut stops = Vec::new();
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
                            stops.push(format!("{c} {pos:.0}%"));
                            break;
                        }
                    }
                }
            }
            if stops.len() >= 2 {
                let angle_deg = child_named(grad, "lin")
                    .and_then(|lin| attr_local(lin, "ang"))
                    .and_then(|s| s.parse::<f64>().ok())
                    .map(|v| ((v / 60000.0) + 90.0) % 360.0)
                    .unwrap_or(180.0);
                return Some(format!(
                    "linear-gradient({angle_deg:.0}deg, {})",
                    stops.join(", ")
                ));
            }
        }
        None
    }
}

pub fn resolve_bg_css(doc: &Document<'_>, theme: &PptxTheme) -> Option<String> {
    let bg = doc
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "bg")?;
    if let Some(bg_pr) = child_named(bg, "bgPr") {
        if let Some(css) = theme.resolve_fill_css(bg_pr) {
            return Some(css);
        }
    }
    if let Some(bg_ref) = child_named(bg, "bgRef") {
        for child in bg_ref.children().filter(|n| n.is_element()) {
            if let Some(c) = theme.resolve_color_node(child) {
                return Some(c);
            }
        }
    }
    None
}

fn apply_ooxml_color_mods(hex: &str, node: Node<'_, '_>) -> String {
    let Some(clean) = hex.strip_prefix('#') else {
        return hex.to_string();
    };
    if clean.len() != 6 {
        return hex.to_string();
    }
    let mut r = f64::from(u8::from_str_radix(&clean[0..2], 16).unwrap_or(0));
    let mut g = f64::from(u8::from_str_radix(&clean[2..4], 16).unwrap_or(0));
    let mut b = f64::from(u8::from_str_radix(&clean[4..6], 16).unwrap_or(0));
    let mut alpha: Option<f64> = None;

    for mod_node in node.children().filter(|n| n.is_element()) {
        let val = attr_local(mod_node, "val")
            .and_then(|s| s.parse::<f64>().ok())
            .map(|v| v / 100_000.0);
        let Some(v) = val else { continue };
        match mod_node.tag_name().name() {
            "tint" => {
                let factor = v.clamp(0.0, 1.0);
                r = 255.0 - (255.0 - r) * factor;
                g = 255.0 - (255.0 - g) * factor;
                b = 255.0 - (255.0 - b) * factor;
            }
            "shade" => {
                let factor = v.clamp(0.0, 1.0);
                r *= factor;
                g *= factor;
                b *= factor;
            }
            "lumMod" => {
                let factor = v.clamp(0.0, 2.0);
                r *= factor;
                g *= factor;
                b *= factor;
            }
            "lumOff" => {
                let offset = v * 255.0;
                r += offset;
                g += offset;
                b += offset;
            }
            "alpha" => {
                alpha = Some(v.clamp(0.0, 1.0));
            }
            _ => {}
        }
    }

    let ri = r.round().clamp(0.0, 255.0) as u8;
    let gi = g.round().clamp(0.0, 255.0) as u8;
    let bi = b.round().clamp(0.0, 255.0) as u8;
    if let Some(a) = alpha {
        if a < 0.999 {
            return format!("rgba({ri},{gi},{bi},{a:.2})");
        }
    }
    format!("#{ri:02X}{gi:02X}{bi:02X}")
}

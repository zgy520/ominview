use crate::archive::{read_zip_text_limited, MAX_TEXT_ENTRY_BYTES};
use roxmltree::{Document, Node};
use std::collections::HashMap;
use std::io::{Read, Seek};
use zip::ZipArchive;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VertAlign {
    Baseline,
    Superscript,
    Subscript,
}

#[derive(Debug, Clone, Default)]
pub struct ThemeData {
    pub colors: HashMap<String, String>,
    pub major_font: Option<String>,
    pub minor_font: Option<String>,
    pub major_ea_font: Option<String>,
    pub minor_ea_font: Option<String>,
}

fn extract_theme_ea_font(group: Node<'_, '_>) -> Option<String> {
    group
        .children()
        .find(|n| n.is_element() && n.tag_name().name() == "ea")
        .and_then(|n| n.attribute("typeface"))
        .filter(|s| !s.is_empty())
        .or_else(|| {
            group
                .children()
                .find(|n| {
                    n.is_element()
                        && n.tag_name().name() == "font"
                        && n.attribute("script") == Some("Hans")
                })
                .and_then(|n| n.attribute("typeface"))
                .filter(|s| !s.is_empty())
        })
        .map(ToString::to_string)
}

impl ThemeData {
    pub fn load<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Self {
        let Ok(xml) = read_zip_text_limited(archive, "word/theme/theme1.xml", MAX_TEXT_ENTRY_BYTES)
        else {
            return Self::default();
        };
        Self::parse(&xml)
    }

    pub fn parse(xml: &str) -> Self {
        let Ok(doc) = Document::parse(xml) else {
            return Self::default();
        };
        let mut data = Self::default();
        if let Some(scheme) = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "clrScheme")
        {
            for child in scheme.children().filter(|n| n.is_element()) {
                let slot = child.tag_name().name().to_string();
                if let Some(hex) = extract_theme_color_hex(child) {
                    data.colors.insert(slot, hex);
                }
            }
        }
        // Standard OOXML aliases
        for (alias, target) in [
            ("text1", "dk1"),
            ("tx1", "dk1"),
            ("background1", "lt1"),
            ("bg1", "lt1"),
            ("text2", "dk2"),
            ("tx2", "dk2"),
            ("background2", "lt2"),
            ("bg2", "lt2"),
        ] {
            if let Some(hex) = data.colors.get(target).cloned() {
                data.colors.entry(alias.to_string()).or_insert(hex);
            }
        }

        if let Some(maj) = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "majorFont")
        {
            data.major_font = maj
                .children()
                .find(|n| n.is_element() && n.tag_name().name() == "latin")
                .and_then(|n| n.attribute("typeface"))
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            data.major_ea_font = extract_theme_ea_font(maj);
        }
        if let Some(min) = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "minorFont")
        {
            data.minor_font = min
                .children()
                .find(|n| n.is_element() && n.tag_name().name() == "latin")
                .and_then(|n| n.attribute("typeface"))
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            data.minor_ea_font = extract_theme_ea_font(min);
        }
        data
    }

    pub fn resolve_font(&self, name: &str) -> Option<String> {
        let lower = name.to_ascii_lowercase();
        if lower.contains("major") {
            return self.major_font.clone();
        }
        if lower.contains("minor") {
            return self.minor_font.clone();
        }
        None
    }

    pub fn resolve_ea_font(&self, name: &str) -> Option<String> {
        let lower = name.to_ascii_lowercase();
        if lower.contains("major") {
            return self.major_ea_font.clone();
        }
        if lower.contains("minor") {
            return self.minor_ea_font.clone();
        }
        None
    }
}

fn extract_theme_color_hex(node: Node<'_, '_>) -> Option<String> {
    for child in node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "srgbClr" => {
                if let Some(v) = child.attribute("val").and_then(normalize_hex_6) {
                    return Some(v);
                }
            }
            "sysClr" => {
                if let Some(v) = child
                    .attribute("lastClr")
                    .or_else(|| child.attribute("val"))
                    .and_then(normalize_hex_6)
                {
                    return Some(v);
                }
            }
            _ => {}
        }
    }
    None
}

#[derive(Debug, Clone, Default)]
pub struct RunStyle {
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub color: Option<String>,
    pub bg_color: Option<String>,
    pub font_size_pt: Option<f32>,
    pub font_ascii: Option<String>,
    pub font_east_asia: Option<String>,
    pub vert_align: Option<VertAlign>,
}

fn sanitize_font_token(raw: &str) -> Option<String> {
    let clean: String = raw
        .chars()
        .filter(|c| c.is_alphanumeric() || matches!(c, ' ' | '-' | '_'))
        .take(48)
        .collect();
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn push_unique_font(stack: &mut Vec<String>, name: &str) {
    let quoted = format!("'{name}'");
    if !stack.contains(&quoted) {
        stack.push(quoted);
    }
}

fn expand_east_asia_aliases(ea: &str, stack: &mut Vec<String>) -> bool {
    push_unique_font(stack, ea);
    let lower = ea.to_ascii_lowercase();
    if ea.contains("仿宋") || lower.contains("fangsong") {
        for alias in ["仿宋_GB2312", "仿宋", "FangSong", "STFangsong"] {
            push_unique_font(stack, alias);
        }
        return true;
    }
    if ea.contains("楷体") || lower.contains("kaiti") {
        for alias in ["楷体_GB2312", "楷体", "KaiTi", "STKaiti"] {
            push_unique_font(stack, alias);
        }
        return true;
    }
    if ea.contains("宋体")
        || ea.contains("新宋体")
        || ea.contains("小标宋")
        || lower.contains("simsun")
    {
        for alias in ["SimSun", "Songti SC"] {
            push_unique_font(stack, alias);
        }
        return true;
    }
    if ea.contains("黑体") || lower.contains("simhei") {
        for alias in ["SimHei", "Heiti SC"] {
            push_unique_font(stack, alias);
        }
        return false;
    }
    if ea.contains("微软雅黑") {
        push_unique_font(stack, "Microsoft YaHei");
        return false;
    }
    if ea.contains("等线") {
        push_unique_font(stack, "DengXian");
        return false;
    }
    ea.contains('宋') || ea.contains('楷') || lower.contains("mincho") || lower.contains("batang")
}

impl RunStyle {
    pub fn apply_overlay(&mut self, other: &Self) {
        if other.bold.is_some() {
            self.bold = other.bold;
        }
        if other.italic.is_some() {
            self.italic = other.italic;
        }
        if other.underline.is_some() {
            self.underline = other.underline;
        }
        if other.strike.is_some() {
            self.strike = other.strike;
        }
        if other.color.is_some() {
            self.color = other.color.clone();
        }
        if other.bg_color.is_some() {
            self.bg_color = other.bg_color.clone();
        }
        if other.font_size_pt.is_some() {
            self.font_size_pt = other.font_size_pt;
        }
        if other.font_ascii.is_some() {
            self.font_ascii = other.font_ascii.clone();
        }
        if other.font_east_asia.is_some() {
            self.font_east_asia = other.font_east_asia.clone();
        }
        if other.vert_align.is_some() {
            self.vert_align = other.vert_align;
        }
    }

    pub fn resolved_font_family_css(&self) -> Option<String> {
        let mut stack = Vec::new();
        let mut prefer_serif = false;
        if let Some(ref ascii) = self.font_ascii {
            if let Some(clean) = sanitize_font_token(ascii) {
                let lower = clean.to_ascii_lowercase();
                if lower.contains("times") || lower.contains("georgia") || lower.contains("song") {
                    prefer_serif = true;
                }
                push_unique_font(&mut stack, &clean);
            }
        }
        if let Some(ref ea) = self.font_east_asia {
            if let Some(clean) = sanitize_font_token(ea) {
                if expand_east_asia_aliases(&clean, &mut stack) {
                    prefer_serif = true;
                }
            }
        }
        if stack.is_empty() {
            return None;
        }
        stack.push(if prefer_serif {
            "serif".to_string()
        } else {
            "sans-serif".to_string()
        });
        Some(stack.join(","))
    }

    pub fn to_inline_css(&self, base: &RunStyle) -> String {
        let mut parts = Vec::new();
        if let Some(ref c) = self.color {
            if base.color.as_ref() != Some(c) {
                parts.push(format!("color:{c}"));
            }
        }
        if let Some(ref bg) = self.bg_color {
            parts.push(format!("background-color:{bg}"));
        }
        if let Some(sz) = self.font_size_pt {
            let diff = base.font_size_pt.map(|b| (b - sz).abs()).unwrap_or(99.0);
            if diff > 0.2 && (6.0..=96.0).contains(&sz) {
                parts.push(format!("font-size:{sz:.1}pt"));
            }
        }
        if let Some(ff_css) = self.resolved_font_family_css() {
            if base.resolved_font_family_css().as_ref() != Some(&ff_css) {
                parts.push(format!("font-family:{ff_css}"));
            }
        }
        parts.join(";")
    }
}

#[derive(Debug, Clone, Default)]
pub struct ParaStyle {
    pub heading_level: Option<u16>,
    pub align: Option<&'static str>,
    pub space_before_pt: Option<f32>,
    pub space_after_pt: Option<f32>,
    pub space_before_lines: Option<f32>,
    pub space_after_lines: Option<f32>,
    pub line_height: Option<f32>,
    pub line_height_pt: Option<f32>,
    pub indent_left_pt: Option<f32>,
    pub indent_right_pt: Option<f32>,
    pub indent_first_pt: Option<f32>,
    pub indent_left_chars: Option<f32>,
    pub indent_right_chars: Option<f32>,
    pub indent_first_chars: Option<f32>,
    pub page_break_before: bool,
    pub bg_color: Option<String>,
    pub bottom_border: Option<String>,
    pub num_id: Option<u32>,
    pub ilvl: Option<u32>,
    pub run: RunStyle,
    /// Paragraph-mark run properties (`<w:pPr><w:rPr>`): applies to empty spacer height / list mark, never body runs.
    pub mark_run: RunStyle,
}

impl ParaStyle {
    pub fn apply_overlay(&mut self, other: &Self) {
        if other.heading_level.is_some() {
            self.heading_level = other.heading_level;
        }
        if other.align.is_some() {
            self.align = other.align;
        }
        if other.space_before_pt.is_some() {
            self.space_before_pt = other.space_before_pt;
        }
        if other.space_after_pt.is_some() {
            self.space_after_pt = other.space_after_pt;
        }
        if other.space_before_lines.is_some() {
            self.space_before_lines = other.space_before_lines;
        }
        if other.space_after_lines.is_some() {
            self.space_after_lines = other.space_after_lines;
        }
        if other.line_height.is_some() {
            self.line_height = other.line_height;
            self.line_height_pt = None;
        }
        if other.line_height_pt.is_some() {
            self.line_height_pt = other.line_height_pt;
            self.line_height = None;
        }
        if other.indent_left_pt.is_some() {
            self.indent_left_pt = other.indent_left_pt;
        }
        if other.indent_right_pt.is_some() {
            self.indent_right_pt = other.indent_right_pt;
        }
        if other.indent_first_pt.is_some() {
            self.indent_first_pt = other.indent_first_pt;
        }
        if other.indent_left_chars.is_some() {
            self.indent_left_chars = other.indent_left_chars;
        }
        if other.indent_right_chars.is_some() {
            self.indent_right_chars = other.indent_right_chars;
        }
        if other.indent_first_chars.is_some() {
            self.indent_first_chars = other.indent_first_chars;
        }
        if other.page_break_before {
            self.page_break_before = true;
        }
        if other.bg_color.is_some() {
            self.bg_color = other.bg_color.clone();
        }
        if other.bottom_border.is_some() {
            self.bottom_border = other.bottom_border.clone();
        }
        if other.num_id.is_some() {
            self.num_id = other.num_id;
        }
        if other.ilvl.is_some() {
            self.ilvl = other.ilvl;
        }
        self.run.apply_overlay(&other.run);
        self.mark_run.apply_overlay(&other.mark_run);
    }

    pub fn to_inline_css(&self, is_list_item: bool) -> String {
        let mut parts = Vec::new();
        let base_font_pt = self
            .run
            .font_size_pt
            .or(self.mark_run.font_size_pt)
            .unwrap_or(10.5);

        match self.align {
            Some("distribute") => parts.push("text-align:justify;text-align-last:justify".into()),
            Some(align) => parts.push(format!("text-align:{align}")),
            None => {}
        }

        let sb = self
            .space_before_lines
            .map(|l| (l / 100.0) * base_font_pt * 1.4)
            .or(self.space_before_pt);
        if let Some(v) = sb {
            if (0.0..=160.0).contains(&v) {
                parts.push(format!("margin-top:{v:.1}pt"));
            }
        }

        let sa = self
            .space_after_lines
            .map(|l| (l / 100.0) * base_font_pt * 1.4)
            .or(self.space_after_pt);
        if let Some(v) = sa {
            if (0.0..=160.0).contains(&v) {
                parts.push(format!("margin-bottom:{v:.1}pt"));
            }
        }

        if let Some(lh_pt) = self.line_height_pt {
            if (10.0..=72.0).contains(&lh_pt) {
                parts.push(format!("line-height:{lh_pt:.1}pt"));
            }
        } else if let Some(lh) = self.line_height {
            if (1.0..=2.8).contains(&lh) {
                parts.push(format!("line-height:{lh:.2}"));
            }
        }

        if !is_list_item {
            let il = self
                .indent_left_chars
                .filter(|c| *c > 0.0)
                .map(|c| (c / 100.0) * base_font_pt)
                .or(self.indent_left_pt);
            if let Some(v) = il {
                if v > 0.5 && v <= 420.0 {
                    parts.push(format!("margin-inline-start:{v:.1}pt"));
                }
            }
            let ir = self
                .indent_right_chars
                .filter(|c| *c > 0.0)
                .map(|c| (c / 100.0) * base_font_pt)
                .or(self.indent_right_pt);
            if let Some(v) = ir {
                if v > 0.5 && v <= 420.0 {
                    parts.push(format!("margin-inline-end:{v:.1}pt"));
                }
            }
            let ind = self
                .indent_first_chars
                .filter(|c| c.abs() > 0.0)
                .map(|c| (c / 100.0) * base_font_pt)
                .or(self.indent_first_pt);
            if let Some(v) = ind {
                if v.abs() > 0.5 && v.abs() <= 360.0 {
                    parts.push(format!("text-indent:{v:.1}pt"));
                }
            }
        }
        if let Some(ref bg) = self.bg_color {
            parts.push(format!("background-color:{bg};padding:4pt 6pt"));
        }
        if let Some(ref bd) = self.bottom_border {
            parts.push(format!("border-bottom:{bd};padding-bottom:3pt"));
        }
        if let Some(sz) = self.run.font_size_pt {
            if self.heading_level.is_none() && (6.0..=72.0).contains(&sz) {
                parts.push(format!("font-size:{sz:.1}pt"));
            }
        }
        if let Some(ff_css) = self.run.resolved_font_family_css() {
            parts.push(format!("font-family:{ff_css}"));
        }
        if let Some(ref c) = self.run.color {
            parts.push(format!("color:{c}"));
        }
        parts.join(";")
    }
}

#[derive(Debug, Clone)]
struct RawStyleDef {
    based_on: Option<String>,
    name: Option<String>,
    para: ParaStyle,
}

#[derive(Debug, Clone, Default)]
pub struct StyleRegistry {
    pub theme: ThemeData,
    pub doc_default_para: ParaStyle,
    default_para_style_id: Option<String>,
    para_styles: HashMap<String, RawStyleDef>,
    char_styles: HashMap<String, RawStyleDef>,
}

impl StyleRegistry {
    pub fn load<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Self {
        let theme = ThemeData::load(archive);
        let Ok(xml) = read_zip_text_limited(archive, "word/styles.xml", MAX_TEXT_ENTRY_BYTES)
        else {
            return Self {
                theme,
                ..Self::default()
            };
        };
        Self::parse(&xml, theme)
    }

    pub fn parse(xml: &str, theme: ThemeData) -> Self {
        let mut reg = Self {
            theme,
            ..Self::default()
        };
        let Ok(doc) = Document::parse(xml) else {
            return reg;
        };

        if let Some(defs) = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "docDefaults")
        {
            if let Some(ppr) = defs
                .descendants()
                .find(|n| n.is_element() && n.tag_name().name() == "pPr")
            {
                reg.doc_default_para
                    .apply_overlay(&parse_ppr(ppr, &reg.theme));
            }
            if let Some(rpr) = defs
                .descendants()
                .find(|n| n.is_element() && n.tag_name().name() == "rPr")
            {
                reg.doc_default_para
                    .run
                    .apply_overlay(&parse_rpr(rpr, &reg.theme));
            }
        }

        for style_node in doc
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "style")
        {
            let Some(style_id) = attr_local(style_node, "styleId") else {
                continue;
            };
            let style_type = attr_local(style_node, "type").unwrap_or("paragraph");
            let based_on = child_named(style_node, "basedOn")
                .and_then(|n| attr_local(n, "val"))
                .map(ToString::to_string);
            let name = child_named(style_node, "name")
                .and_then(|n| attr_local(n, "val"))
                .map(ToString::to_string);

            let mut para = ParaStyle::default();
            if let Some(ppr) = child_named(style_node, "pPr") {
                para.apply_overlay(&parse_ppr(ppr, &reg.theme));
            }
            if let Some(rpr) = child_named(style_node, "rPr") {
                para.run.apply_overlay(&parse_rpr(rpr, &reg.theme));
            }
            if para.heading_level.is_none() {
                para.heading_level = infer_heading_from_name(style_id, name.as_deref());
            }

            let raw = RawStyleDef {
                based_on,
                name,
                para,
            };
            if style_type == "character" {
                reg.char_styles.insert(style_id.to_string(), raw);
            } else {
                if reg.default_para_style_id.is_none()
                    && attr_local(style_node, "default") == Some("1")
                {
                    reg.default_para_style_id = Some(style_id.to_string());
                }
                reg.para_styles.insert(style_id.to_string(), raw);
            }
        }
        reg
    }

    pub fn resolve_para_style(&self, style_id: Option<&str>) -> ParaStyle {
        let mut out = self.doc_default_para.clone();
        let Some(id) = style_id.or(self.default_para_style_id.as_deref()) else {
            return out;
        };
        let mut chain = Vec::new();
        let mut seen = Vec::new();
        let mut cur: Option<&str> = Some(id);
        for _ in 0..16 {
            let Some(key) = cur else { break };
            if seen.contains(&key) {
                break;
            }
            seen.push(key);
            let Some(def) = self.para_styles.get(key) else {
                break;
            };
            chain.push(def);
            cur = def.based_on.as_deref();
        }
        for def in chain.into_iter().rev() {
            out.apply_overlay(&def.para);
            if out.heading_level.is_none() {
                out.heading_level = infer_heading_from_name(id, def.name.as_deref());
            }
        }
        out
    }

    pub fn resolve_char_style(&self, style_id: Option<&str>) -> RunStyle {
        let mut out = RunStyle::default();
        let Some(id) = style_id else {
            return out;
        };
        let mut chain = Vec::new();
        let mut seen = Vec::new();
        let mut cur: Option<&str> = Some(id);
        for _ in 0..16 {
            let Some(key) = cur else { break };
            if seen.contains(&key) {
                break;
            }
            seen.push(key);
            let Some(def) = self.char_styles.get(key) else {
                break;
            };
            chain.push(def);
            cur = def.based_on.as_deref();
        }
        for def in chain.into_iter().rev() {
            out.apply_overlay(&def.para.run);
        }
        out
    }
}

pub(crate) fn child_named<'a>(node: Node<'a, 'a>, local_name: &str) -> Option<Node<'a, 'a>> {
    node.children()
        .find(|n| n.is_element() && n.tag_name().name() == local_name)
}

pub(crate) fn attr_local<'a>(node: Node<'a, 'a>, local_name: &str) -> Option<&'a str> {
    node.attributes()
        .find(|a| a.name() == local_name)
        .map(|a| a.value())
}

fn parse_toggle(node: Node<'_, '_>) -> bool {
    match attr_local(node, "val") {
        Some(v) => !matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "off"
        ),
        None => true,
    }
}

fn parse_underline(node: Node<'_, '_>) -> bool {
    match attr_local(node, "val") {
        Some(v) => !matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "none" | "0" | "false" | "off"
        ),
        None => true,
    }
}

pub(crate) fn normalize_hex_6(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.eq_ignore_ascii_case("auto") || trimmed.len() != 6 {
        return None;
    }
    if trimmed.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(format!("#{}", trimmed.to_ascii_uppercase()))
    } else {
        None
    }
}

pub(crate) fn apply_tint_shade(hex: &str, tint: Option<&str>, shade: Option<&str>) -> String {
    let Some(clean) = hex.strip_prefix('#') else {
        return hex.to_string();
    };
    if clean.len() != 6 {
        return hex.to_string();
    }
    let Ok(r0) = u8::from_str_radix(&clean[0..2], 16) else {
        return hex.to_string();
    };
    let Ok(g0) = u8::from_str_radix(&clean[2..4], 16) else {
        return hex.to_string();
    };
    let Ok(b0) = u8::from_str_radix(&clean[4..6], 16) else {
        return hex.to_string();
    };
    let (mut r, mut g, mut b) = (f64::from(r0), f64::from(g0), f64::from(b0));
    if let Some(t_hex) = tint.and_then(|s| u8::from_str_radix(s, 16).ok()) {
        let factor = f64::from(t_hex) / 255.0;
        r = 255.0 - (255.0 - r) * factor;
        g = 255.0 - (255.0 - g) * factor;
        b = 255.0 - (255.0 - b) * factor;
    }
    if let Some(s_hex) = shade.and_then(|s| u8::from_str_radix(s, 16).ok()) {
        let factor = f64::from(s_hex) / 255.0;
        r *= factor;
        g *= factor;
        b *= factor;
    }
    format!(
        "#{:02X}{:02X}{:02X}",
        r.round().clamp(0.0, 255.0) as u8,
        g.round().clamp(0.0, 255.0) as u8,
        b.round().clamp(0.0, 255.0) as u8
    )
}

fn rgb_to_hsl(r: f64, g: f64, b: f64) -> (f64, f64, f64) {
    let rf = (r / 255.0).clamp(0.0, 1.0);
    let gf = (g / 255.0).clamp(0.0, 1.0);
    let bf = (b / 255.0).clamp(0.0, 1.0);
    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let l = (max + min) * 0.5;
    if (max - min).abs() < 1e-9 {
        return (0.0, 0.0, l);
    }
    let d = max - min;
    let s = if l > 0.5 {
        d / (2.0 - max - min)
    } else {
        d / (max + min)
    };
    let mut h = if (max - rf).abs() < 1e-9 {
        (gf - bf) / d + if gf < bf { 6.0 } else { 0.0 }
    } else if (max - gf).abs() < 1e-9 {
        (bf - rf) / d + 2.0
    } else {
        (rf - gf) / d + 4.0
    };
    h /= 6.0;
    (h, s, l)
}

fn hue_to_rgb(p: f64, q: f64, mut t: f64) -> f64 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 0.5 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

fn hsl_to_rgb(h: f64, s: f64, l: f64) -> (f64, f64, f64) {
    if s <= 1e-9 {
        let v = (l * 255.0).clamp(0.0, 255.0);
        return (v, v, v);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    (
        (hue_to_rgb(p, q, h + 1.0 / 3.0) * 255.0).clamp(0.0, 255.0),
        (hue_to_rgb(p, q, h) * 255.0).clamp(0.0, 255.0),
        (hue_to_rgb(p, q, h - 1.0 / 3.0) * 255.0).clamp(0.0, 255.0),
    )
}

pub(crate) fn apply_ooxml_hsl_color_mods(
    base_hex: &str,
    color_node: Node<'_, '_>,
) -> (String, f64) {
    let Some(clean) = base_hex.strip_prefix('#') else {
        return (base_hex.to_string(), 1.0);
    };
    if clean.len() != 6 {
        return (base_hex.to_string(), 1.0);
    }
    let Ok(r0) = u8::from_str_radix(&clean[0..2], 16) else {
        return (base_hex.to_string(), 1.0);
    };
    let Ok(g0) = u8::from_str_radix(&clean[2..4], 16) else {
        return (base_hex.to_string(), 1.0);
    };
    let Ok(b0) = u8::from_str_radix(&clean[4..6], 16) else {
        return (base_hex.to_string(), 1.0);
    };

    let (mut r, mut g, mut b) = (f64::from(r0), f64::from(g0), f64::from(b0));
    let mut alpha = 1.0f64;

    for mod_node in color_node.children().filter(|n| n.is_element()) {
        let Some(val) = attr_local(mod_node, "val").and_then(|s| s.parse::<f64>().ok()) else {
            continue;
        };
        let frac = val / 100_000.0;
        match mod_node.tag_name().name() {
            "tint" => {
                let factor = frac.clamp(0.0, 1.0);
                r = 255.0 - (255.0 - r) * factor;
                g = 255.0 - (255.0 - g) * factor;
                b = 255.0 - (255.0 - b) * factor;
            }
            "shade" => {
                let factor = frac.clamp(0.0, 1.0);
                r *= factor;
                g *= factor;
                b *= factor;
            }
            "lumMod" => {
                let (h, s, l) = rgb_to_hsl(r, g, b);
                let nl = (l * frac).clamp(0.0, 1.0);
                (r, g, b) = hsl_to_rgb(h, s, nl);
            }
            "lumOff" => {
                let (h, s, l) = rgb_to_hsl(r, g, b);
                let nl = (l + frac).clamp(0.0, 1.0);
                (r, g, b) = hsl_to_rgb(h, s, nl);
            }
            "satMod" => {
                let (h, s, l) = rgb_to_hsl(r, g, b);
                let ns = (s * frac).clamp(0.0, 1.0);
                (r, g, b) = hsl_to_rgb(h, ns, l);
            }
            "satOff" => {
                let (h, s, l) = rgb_to_hsl(r, g, b);
                let ns = (s + frac).clamp(0.0, 1.0);
                (r, g, b) = hsl_to_rgb(h, ns, l);
            }
            "alpha" => {
                alpha = frac.clamp(0.0, 1.0);
            }
            "alphaMod" => {
                alpha = (alpha * frac).clamp(0.0, 1.0);
            }
            "alphaOff" => {
                alpha = (alpha + frac).clamp(0.0, 1.0);
            }
            _ => {}
        }
    }

    let hex = format!(
        "#{:02X}{:02X}{:02X}",
        r.round().clamp(0.0, 255.0) as u8,
        g.round().clamp(0.0, 255.0) as u8,
        b.round().clamp(0.0, 255.0) as u8
    );
    (hex, alpha)
}

pub(crate) fn resolve_drawingml_color_rgba(
    color_node: Node<'_, '_>,
    theme: &ThemeData,
) -> Option<(String, f64)> {
    let base_hex = match color_node.tag_name().name() {
        "srgbClr" => attr_local(color_node, "val").and_then(normalize_hex_6)?,
        "sysClr" => attr_local(color_node, "lastClr")
            .or_else(|| attr_local(color_node, "val"))
            .and_then(normalize_hex_6)?,
        "prstClr" => attr_local(color_node, "val")
            .and_then(map_highlight_color)
            .map(ToString::to_string)?,
        "schemeClr" => {
            let slot = attr_local(color_node, "val")?;
            theme.colors.get(slot).cloned()?
        }
        _ => return None,
    };
    Some(apply_ooxml_hsl_color_mods(&base_hex, color_node))
}

pub(crate) fn resolve_drawingml_color_node(
    color_node: Node<'_, '_>,
    theme: &ThemeData,
) -> Option<String> {
    let (hex, alpha) = resolve_drawingml_color_rgba(color_node, theme)?;
    if alpha < 0.999 {
        let clean = hex.strip_prefix('#').unwrap_or("000000");
        let r = u8::from_str_radix(&clean[0..2], 16).unwrap_or(0);
        let g = u8::from_str_radix(&clean[2..4], 16).unwrap_or(0);
        let b = u8::from_str_radix(&clean[4..6], 16).unwrap_or(0);
        return Some(format!("rgba({r},{g},{b},{alpha:.2})"));
    }
    Some(hex)
}

pub(crate) fn resolve_drawingml_fill_color(
    fill_parent: Node<'_, '_>,
    theme: &ThemeData,
) -> Option<String> {
    for child in fill_parent.children().filter(|n| n.is_element()) {
        if let Some(c) = resolve_drawingml_color_node(child, theme) {
            return Some(c);
        }
    }
    None
}

pub(crate) fn resolve_drawingml_fill_rgba(
    fill_parent: Node<'_, '_>,
    theme: &ThemeData,
) -> Option<(String, f64)> {
    for child in fill_parent.children().filter(|n| n.is_element()) {
        if let Some(res) = resolve_drawingml_color_rgba(child, theme) {
            return Some(res);
        }
    }
    None
}

pub(crate) fn resolve_docx_color(node: Node<'_, '_>, theme: &ThemeData) -> Option<String> {
    if let Some(val) = attr_local(node, "val").and_then(normalize_hex_6) {
        return Some(val);
    }
    if let Some(tc) = attr_local(node, "themeColor") {
        if let Some(base) = theme.colors.get(tc) {
            let tint = attr_local(node, "themeTint");
            let shade = attr_local(node, "themeShade");
            return Some(apply_tint_shade(base, tint, shade));
        }
    }
    None
}

pub(crate) fn resolve_docx_fill(node: Node<'_, '_>, theme: &ThemeData) -> Option<String> {
    if let Some(fill) = attr_local(node, "fill").and_then(normalize_hex_6) {
        if !fill.eq_ignore_ascii_case("#FFFFFF") {
            return Some(fill);
        }
        return Some(fill);
    }
    if let Some(tc) = attr_local(node, "themeFill") {
        if let Some(base) = theme.colors.get(tc) {
            return Some(apply_tint_shade(
                base,
                attr_local(node, "themeFillTint"),
                attr_local(node, "themeFillShade"),
            ));
        }
    }
    None
}

fn map_highlight_color(name: &str) -> Option<&'static str> {
    match name.trim().to_ascii_lowercase().as_str() {
        "yellow" => Some("#FEF08A"),
        "green" => Some("#BBF7D0"),
        "cyan" => Some("#A5F3FC"),
        "magenta" => Some("#F5D0FE"),
        "blue" => Some("#BFDBFE"),
        "red" => Some("#FECACA"),
        "darkblue" => Some("#1E40AF"),
        "darkcyan" => Some("#155E75"),
        "darkgreen" => Some("#166534"),
        "darkmagenta" => Some("#6B21A8"),
        "darkred" => Some("#991B1B"),
        "darkyellow" => Some("#CA8A04"),
        "darkgray" => Some("#6B7280"),
        "lightgray" => Some("#E5E7EB"),
        "black" => Some("#111827"),
        "white" => Some("#FFFFFF"),
        _ => None,
    }
}

pub fn parse_rpr(rpr: Node<'_, '_>, theme: &ThemeData) -> RunStyle {
    let mut style = RunStyle::default();
    for child in rpr.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "b" => style.bold = Some(parse_toggle(child)),
            "i" => style.italic = Some(parse_toggle(child)),
            "u" => style.underline = Some(parse_underline(child)),
            "strike" | "dstrike" => style.strike = Some(parse_toggle(child)),
            "color" => {
                if let Some(hex) = resolve_docx_color(child, theme) {
                    style.color = Some(hex);
                }
            }
            "textFill" => {
                if style.color.is_none() {
                    if let Some(sf) = child_named(child, "solidFill") {
                        if let Some(hex) = resolve_drawingml_fill_color(sf, theme) {
                            style.color = Some(hex);
                        }
                    }
                }
            }
            "highlight" => {
                if let Some(val) = attr_local(child, "val").and_then(map_highlight_color) {
                    style.bg_color = Some(val.to_string());
                }
            }
            "shd" => {
                if style.bg_color.is_none() {
                    if let Some(hex) = resolve_docx_fill(child, theme) {
                        style.bg_color = Some(hex);
                    }
                }
            }
            "sz" => {
                if let Some(half_pt) = attr_local(child, "val").and_then(|v| v.parse::<f32>().ok())
                {
                    style.font_size_pt = Some(half_pt / 2.0);
                }
            }
            "rFonts" => {
                if let Some(ascii_raw) =
                    attr_local(child, "ascii").or_else(|| attr_local(child, "hAnsi"))
                {
                    style.font_ascii = Some(ascii_raw.to_string());
                } else if let Some(theme_key) =
                    attr_local(child, "asciiTheme").or_else(|| attr_local(child, "hAnsiTheme"))
                {
                    style.font_ascii = theme.resolve_font(theme_key);
                }
                if let Some(ea_raw) = attr_local(child, "eastAsia") {
                    style.font_east_asia = Some(ea_raw.to_string());
                } else if let Some(ea_theme_key) = attr_local(child, "eastAsiaTheme") {
                    style.font_east_asia = theme.resolve_ea_font(ea_theme_key);
                }
            }
            "vertAlign" => {
                style.vert_align = match attr_local(child, "val") {
                    Some("superscript") => Some(VertAlign::Superscript),
                    Some("subscript") => Some(VertAlign::Subscript),
                    Some("baseline") => Some(VertAlign::Baseline),
                    _ => style.vert_align,
                };
            }
            _ => {}
        }
    }
    style
}

pub fn parse_ppr(ppr: Node<'_, '_>, theme: &ThemeData) -> ParaStyle {
    let mut style = ParaStyle::default();
    for child in ppr.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "pStyle" => {
                if let Some(val) = attr_local(child, "val") {
                    if style.heading_level.is_none() {
                        style.heading_level = infer_heading_from_name(val, None);
                    }
                }
            }
            "outlineLvl" => {
                if let Some(lvl) = attr_local(child, "val").and_then(|v| v.parse::<u16>().ok()) {
                    if lvl <= 5 {
                        style.heading_level = Some(lvl + 1);
                    }
                }
            }
            "jc" => {
                style.align = match attr_local(child, "val") {
                    Some("center") => Some("center"),
                    Some("right") | Some("end") => Some("end"),
                    Some("both") => Some("justify"),
                    Some("distribute") => Some("distribute"),
                    Some("left") | Some("start") => Some("start"),
                    _ => style.align,
                };
            }
            "spacing" => {
                if let Some(b) = attr_local(child, "before").and_then(|v| v.parse::<f32>().ok()) {
                    style.space_before_pt = Some(b / 20.0);
                }
                if let Some(bl) =
                    attr_local(child, "beforeLines").and_then(|v| v.parse::<f32>().ok())
                {
                    style.space_before_lines = Some(bl);
                }
                if let Some(a) = attr_local(child, "after").and_then(|v| v.parse::<f32>().ok()) {
                    style.space_after_pt = Some(a / 20.0);
                }
                if let Some(al) =
                    attr_local(child, "afterLines").and_then(|v| v.parse::<f32>().ok())
                {
                    style.space_after_lines = Some(al);
                }
                if let Some(line) = attr_local(child, "line").and_then(|v| v.parse::<f32>().ok()) {
                    let rule = attr_local(child, "lineRule").unwrap_or("auto");
                    if rule.eq_ignore_ascii_case("exact") || rule.eq_ignore_ascii_case("atLeast") {
                        style.line_height_pt = Some((line / 20.0).clamp(10.0, 72.0));
                        style.line_height = None;
                    } else if rule.eq_ignore_ascii_case("auto") {
                        style.line_height = Some((line / 240.0).clamp(1.0, 2.8));
                        style.line_height_pt = None;
                    }
                }
            }
            "ind" => {
                if let Some(l) = attr_local(child, "left")
                    .or_else(|| attr_local(child, "start"))
                    .and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_left_pt = Some(l / 20.0);
                }
                if let Some(lc) = attr_local(child, "leftChars").and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_left_chars = Some(lc);
                }
                if let Some(r) = attr_local(child, "right")
                    .or_else(|| attr_local(child, "end"))
                    .and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_right_pt = Some(r / 20.0);
                }
                if let Some(rc) =
                    attr_local(child, "rightChars").and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_right_chars = Some(rc);
                }
                if let Some(fl) = attr_local(child, "firstLine").and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_first_pt = Some(fl / 20.0);
                } else if let Some(hg) =
                    attr_local(child, "hanging").and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_first_pt = Some(-hg / 20.0);
                }
                if let Some(flc) =
                    attr_local(child, "firstLineChars").and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_first_chars = Some(flc);
                } else if let Some(hgc) =
                    attr_local(child, "hangingChars").and_then(|v| v.parse::<f32>().ok())
                {
                    style.indent_first_chars = Some(-hgc);
                }
            }
            "pageBreakBefore" => {
                style.page_break_before = parse_toggle(child);
            }
            "shd" => {
                if let Some(hex) = resolve_docx_fill(child, theme) {
                    style.bg_color = Some(hex);
                }
            }
            "pBdr" => {
                if let Some(bottom) = child_named(child, "bottom") {
                    let val = attr_local(bottom, "val").unwrap_or("");
                    if !matches!(val, "none" | "nil" | "") {
                        let color =
                            resolve_docx_color(bottom, theme).unwrap_or_else(|| "#9CA3AF".into());
                        let sz = attr_local(bottom, "sz")
                            .and_then(|s| s.parse::<f32>().ok())
                            .unwrap_or(6.0);
                        let px = (sz / 8.0).clamp(1.0, 4.0);
                        style.bottom_border = Some(format!("{px:.1}px solid {color}"));
                    }
                }
            }
            "numPr" => {
                if let Some(num_id) = child_named(child, "numId")
                    .and_then(|n| attr_local(n, "val"))
                    .and_then(|v| v.parse::<u32>().ok())
                {
                    if num_id > 0 {
                        style.num_id = Some(num_id);
                    }
                }
                if let Some(ilvl) = child_named(child, "ilvl")
                    .and_then(|n| attr_local(n, "val"))
                    .and_then(|v| v.parse::<u32>().ok())
                {
                    style.ilvl = Some(ilvl);
                }
            }
            "rPr" => {
                // In <w:pPr>, <w:rPr> only styles the paragraph mark (empty spacer height / numbering mark), not text runs.
                style.mark_run.apply_overlay(&parse_rpr(child, theme));
            }
            _ => {}
        }
    }
    style
}

pub fn infer_heading_from_name(style_id: &str, name: Option<&str>) -> Option<u16> {
    for candidate in [Some(style_id), name].into_iter().flatten() {
        let lower = candidate.trim().to_ascii_lowercase();
        for lvl in 1u16..=6 {
            if lower == format!("heading{lvl}")
                || lower == format!("heading {lvl}")
                || lower == format!("标题 {lvl}")
                || lower == format!("标题{lvl}")
                || lower == format!("h{lvl}")
                || lower == format!("{lvl}")
            {
                return Some(lvl);
            }
        }
        if lower == "title" {
            return Some(1);
        }
        if lower == "subtitle" {
            return Some(2);
        }
    }
    None
}

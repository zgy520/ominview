use crate::archive::{read_zip_text_limited, MAX_TEXT_ENTRY_BYTES};
use crate::docx::styles::{attr_local, child_named};
use roxmltree::Document;
use std::collections::HashMap;
use std::io::{Read, Seek};
use zip::ZipArchive;

#[derive(Debug, Clone, Copy)]
pub struct NumberingLevel {
    pub ordered: bool,
    pub list_style_type: &'static str,
}

#[derive(Debug, Clone, Default)]
struct AbstractNumDef {
    levels: HashMap<u32, NumberingLevel>,
}

#[derive(Debug, Clone)]
struct NumDef {
    abstract_id: u32,
    overrides: HashMap<u32, NumberingLevel>,
}

#[derive(Debug, Clone, Default)]
pub struct NumberingRegistry {
    abstracts: HashMap<u32, AbstractNumDef>,
    nums: HashMap<u32, NumDef>,
}

impl NumberingRegistry {
    pub fn load<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Self {
        let Ok(xml) = read_zip_text_limited(archive, "word/numbering.xml", MAX_TEXT_ENTRY_BYTES)
        else {
            return Self::default();
        };
        Self::parse(&xml)
    }

    pub fn parse(xml: &str) -> Self {
        let mut reg = Self::default();
        let Ok(doc) = Document::parse(xml) else {
            return reg;
        };

        for abs in doc
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "abstractNum")
        {
            let Some(abs_id) = attr_local(abs, "abstractNumId").and_then(|v| v.parse::<u32>().ok())
            else {
                continue;
            };
            let mut def = AbstractNumDef::default();
            for lvl in abs
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "lvl")
            {
                let ilvl = attr_local(lvl, "ilvl")
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(0);
                def.levels.insert(ilvl, parse_level(lvl, ilvl));
            }
            reg.abstracts.insert(abs_id, def);
        }

        for num in doc
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "num")
        {
            let Some(num_id) = attr_local(num, "numId").and_then(|v| v.parse::<u32>().ok()) else {
                continue;
            };
            let Some(abs_id) = child_named(num, "abstractNumId")
                .and_then(|n| attr_local(n, "val"))
                .and_then(|v| v.parse::<u32>().ok())
            else {
                continue;
            };
            let mut overrides = HashMap::new();
            for ov in num
                .children()
                .filter(|n| n.is_element() && n.tag_name().name() == "lvlOverride")
            {
                let ilvl = attr_local(ov, "ilvl")
                    .and_then(|v| v.parse::<u32>().ok())
                    .unwrap_or(0);
                if let Some(lvl) = child_named(ov, "lvl") {
                    overrides.insert(ilvl, parse_level(lvl, ilvl));
                }
            }
            reg.nums.insert(
                num_id,
                NumDef {
                    abstract_id: abs_id,
                    overrides,
                },
            );
        }
        reg
    }

    pub fn level_for(&self, num_id: u32, ilvl: u32) -> NumberingLevel {
        if let Some(num) = self.nums.get(&num_id) {
            if let Some(ov) = num.overrides.get(&ilvl) {
                return *ov;
            }
            if let Some(abs) = self.abstracts.get(&num.abstract_id) {
                if let Some(lvl) = abs.levels.get(&ilvl) {
                    return *lvl;
                }
            }
        }
        NumberingLevel {
            ordered: false,
            list_style_type: match ilvl % 3 {
                0 => "disc",
                1 => "circle",
                _ => "square",
            },
        }
    }
}

fn parse_level(lvl: roxmltree::Node<'_, '_>, ilvl: u32) -> NumberingLevel {
    let num_fmt = child_named(lvl, "numFmt")
        .and_then(|n| attr_local(n, "val"))
        .unwrap_or("bullet");
    match num_fmt {
        "decimal" | "decimalZero" => NumberingLevel {
            ordered: true,
            list_style_type: "decimal",
        },
        "lowerLetter" => NumberingLevel {
            ordered: true,
            list_style_type: "lower-alpha",
        },
        "upperLetter" => NumberingLevel {
            ordered: true,
            list_style_type: "upper-alpha",
        },
        "lowerRoman" => NumberingLevel {
            ordered: true,
            list_style_type: "lower-roman",
        },
        "upperRoman" => NumberingLevel {
            ordered: true,
            list_style_type: "upper-roman",
        },
        "chineseCounting"
        | "chineseCountingThousand"
        | "ideographTraditional"
        | "japaneseCounting" => NumberingLevel {
            ordered: true,
            list_style_type: "cjk-ideographic",
        },
        "none" => NumberingLevel {
            ordered: false,
            list_style_type: "none",
        },
        _ => NumberingLevel {
            ordered: false,
            list_style_type: match ilvl % 3 {
                0 => "disc",
                1 => "circle",
                _ => "square",
            },
        },
    }
}

#[derive(Default)]
pub struct ListStack {
    frames: Vec<(u32, bool)>,
}

impl ListStack {
    pub fn enter(&mut self, ilvl: u32, level: NumberingLevel, out: &mut String) {
        let depth = ilvl.min(8);
        while let Some(&(top_lvl, top_ord)) = self.frames.last() {
            if top_lvl > depth || (top_lvl == depth && top_ord != level.ordered) {
                self.frames.pop();
                out.push_str(if top_ord { "</ol>" } else { "</ul>" });
            } else {
                break;
            }
        }
        while self
            .frames
            .last()
            .is_none_or(|&(top_lvl, _)| top_lvl < depth)
        {
            let next_lvl = self.frames.last().map_or(0, |&(l, _)| l + 1);
            let tag = if level.ordered { "ol" } else { "ul" };
            out.push_str(&format!(
                "<{tag} style=\"list-style-type:{}\">",
                level.list_style_type
            ));
            self.frames.push((next_lvl, level.ordered));
            if next_lvl >= depth {
                break;
            }
        }
    }

    pub fn close_all(&mut self, out: &mut String) {
        while let Some((_, ordered)) = self.frames.pop() {
            out.push_str(if ordered { "</ol>" } else { "</ul>" });
        }
    }
}

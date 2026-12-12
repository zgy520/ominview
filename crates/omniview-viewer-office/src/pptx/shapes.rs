use crate::docx::escape_html_text;
use crate::docx::styles::{attr_local, child_named};
use crate::pptx::theme::PptxTheme;
use roxmltree::{Document, Node};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy)]
pub struct SlideRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct SlideXfrm {
    pub rect: SlideRect,
    pub rot_deg: f64,
    pub flip_h: bool,
    pub flip_v: bool,
}

#[derive(Debug, Clone, Default)]
pub struct PlaceholderDefaults {
    pub by_key: HashMap<String, SlideXfrm>,
}

impl PlaceholderDefaults {
    pub fn collect_from(
        &mut self,
        doc: &Document<'_>,
        slide_emu_w: f64,
        slide_emu_h: f64,
        canvas_w: f64,
        canvas_h: f64,
    ) {
        let Some(sp_tree) = doc
            .descendants()
            .find(|n| n.is_element() && n.tag_name().name() == "spTree")
        else {
            return;
        };
        for child in sp_tree
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "sp")
        {
            let Some(key) = placeholder_key(child) else {
                continue;
            };
            if let Some(xfrm) =
                extract_shape_xfrm(child, slide_emu_w, slide_emu_h, canvas_w, canvas_h)
            {
                self.by_key.entry(key).or_insert(xfrm);
            }
        }
    }

    pub fn lookup(&self, sp: Node<'_, '_>) -> Option<SlideXfrm> {
        let key = placeholder_key(sp)?;
        if let Some(hit) = self.by_key.get(&key) {
            return Some(*hit);
        }
        // Fallback by type only
        if let Some((ty, _)) = key.split_once(':') {
            return self.by_key.get(&format!("{ty}:")).copied();
        }
        None
    }
}

fn placeholder_key(sp: Node<'_, '_>) -> Option<String> {
    let ph = sp
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "ph")?;
    let ty = attr_local(ph, "type").unwrap_or("");
    let idx = attr_local(ph, "idx").unwrap_or("");
    if ty.is_empty() && idx.is_empty() {
        return None;
    }
    Some(format!("{ty}:{idx}"))
}

pub fn extract_shape_xfrm(
    node: Node<'_, '_>,
    slide_emu_w: f64,
    slide_emu_h: f64,
    canvas_w: f64,
    canvas_h: f64,
) -> Option<SlideXfrm> {
    let sp_pr = child_named(node, "spPr").or_else(|| child_named(node, "grpSpPr"));
    let xfrm = sp_pr
        .and_then(|p| child_named(p, "xfrm"))
        .or_else(|| child_named(node, "xfrm"))?;
    parse_xfrm_node(xfrm, slide_emu_w, slide_emu_h, canvas_w, canvas_h)
}

pub fn parse_xfrm_node(
    xfrm: Node<'_, '_>,
    emu_w: f64,
    emu_h: f64,
    canvas_w: f64,
    canvas_h: f64,
) -> Option<SlideXfrm> {
    let off = child_named(xfrm, "off")?;
    let ext = child_named(xfrm, "ext")?;
    let ox = attr_local(off, "x")?.parse::<f64>().ok()?;
    let oy = attr_local(off, "y")?.parse::<f64>().ok()?;
    let cx = attr_local(ext, "cx")?.parse::<f64>().ok()?;
    let cy = attr_local(ext, "cy")?.parse::<f64>().ok()?;
    let sx = canvas_w / emu_w.max(1.0);
    let sy = canvas_h / emu_h.max(1.0);
    let rot_deg = attr_local(xfrm, "rot")
        .and_then(|s| s.parse::<f64>().ok())
        .map(|v| v / 60_000.0)
        .unwrap_or(0.0);
    let flip_h = attr_local(xfrm, "flipH").is_some_and(|v| v == "1" || v == "true");
    let flip_v = attr_local(xfrm, "flipV").is_some_and(|v| v == "1" || v == "true");
    Some(SlideXfrm {
        rect: SlideRect {
            x: ox * sx,
            y: oy * sy,
            w: (cx * sx).max(1.0),
            h: (cy * sy).max(1.0),
        },
        rot_deg,
        flip_h,
        flip_v,
    })
}

pub struct SlideRenderCtx<'a> {
    pub slide_index: u32,
    pub slide_emu_w: f64,
    pub slide_emu_h: f64,
    pub canvas_w: f64,
    pub canvas_h: f64,
    pub rels: &'a HashMap<String, String>,
    pub theme: &'a PptxTheme,
    pub placeholders: &'a PlaceholderDefaults,
    pub used_media: &'a mut HashMap<String, String>,
    pub title_out: &'a mut String,
    pub skip_placeholders: bool,
    pub media_prefix: &'a str,
}

impl<'a> SlideRenderCtx<'a> {
    fn pt_scale(&self) -> f64 {
        let slide_pt_w = (self.slide_emu_w / 12_700.0).max(100.0);
        self.canvas_w / slide_pt_w
    }
}

pub fn render_sp_tree(
    sp_tree: Node<'_, '_>,
    ctx: &mut SlideRenderCtx<'_>,
    parent_group: Option<GroupMapping>,
    html_out: &mut String,
) {
    for child in sp_tree.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "sp" => render_sp(child, ctx, parent_group, html_out),
            "pic" => render_pic(child, ctx, parent_group, html_out),
            "grpSp" => render_group(child, ctx, parent_group, html_out),
            "graphicFrame" => render_graphic_frame(child, ctx, parent_group, html_out),
            _ => {}
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct GroupMapping {
    pub ch_off_x: f64,
    pub ch_off_y: f64,
    pub ch_ext_w: f64,
    pub ch_ext_h: f64,
    pub dst_rect: SlideRect,
}

fn map_xfrm_with_group(
    raw_xfrm: SlideXfrm,
    group: Option<GroupMapping>,
    slide_emu_w: f64,
    slide_emu_h: f64,
    canvas_w: f64,
    canvas_h: f64,
) -> SlideXfrm {
    let Some(g) = group else {
        return raw_xfrm;
    };
    // Convert canvas coords back to EMU to apply group mapping accurately
    let emu_x = raw_xfrm.rect.x * (slide_emu_w / canvas_w);
    let emu_y = raw_xfrm.rect.y * (slide_emu_h / canvas_h);
    let emu_w = raw_xfrm.rect.w * (slide_emu_w / canvas_w);
    let emu_h = raw_xfrm.rect.h * (slide_emu_h / canvas_h);
    let gx = g.dst_rect.x + ((emu_x - g.ch_off_x) / g.ch_ext_w.max(1.0)) * g.dst_rect.w;
    let gy = g.dst_rect.y + ((emu_y - g.ch_off_y) / g.ch_ext_h.max(1.0)) * g.dst_rect.h;
    let gw = (emu_w / g.ch_ext_w.max(1.0)) * g.dst_rect.w;
    let gh = (emu_h / g.ch_ext_h.max(1.0)) * g.dst_rect.h;
    SlideXfrm {
        rect: SlideRect {
            x: gx,
            y: gy,
            w: gw.max(1.0),
            h: gh.max(1.0),
        },
        rot_deg: raw_xfrm.rot_deg,
        flip_h: raw_xfrm.flip_h,
        flip_v: raw_xfrm.flip_v,
    }
}

fn xfrm_to_transform_css(xfrm: SlideXfrm) -> String {
    let mut parts = Vec::new();
    if xfrm.rot_deg.abs() > 0.1 {
        parts.push(format!("rotate({:.1}deg)", xfrm.rot_deg));
    }
    if xfrm.flip_h {
        parts.push("scaleX(-1)".to_string());
    }
    if xfrm.flip_v {
        parts.push("scaleY(-1)".to_string());
    }
    if parts.is_empty() {
        String::new()
    } else {
        format!(";transform:{}", parts.join(" "))
    }
}

fn render_group(
    grp: Node<'_, '_>,
    ctx: &mut SlideRenderCtx<'_>,
    parent_group: Option<GroupMapping>,
    html_out: &mut String,
) {
    let Some(grp_sp_pr) = child_named(grp, "grpSpPr") else {
        return;
    };
    let Some(xfrm_node) = child_named(grp_sp_pr, "xfrm") else {
        return;
    };
    let Some(base_xfrm) = parse_xfrm_node(
        xfrm_node,
        ctx.slide_emu_w,
        ctx.slide_emu_h,
        ctx.canvas_w,
        ctx.canvas_h,
    ) else {
        return;
    };
    let dst_xfrm = map_xfrm_with_group(
        base_xfrm,
        parent_group,
        ctx.slide_emu_w,
        ctx.slide_emu_h,
        ctx.canvas_w,
        ctx.canvas_h,
    );
    let ch_off = child_named(xfrm_node, "chOff");
    let ch_ext = child_named(xfrm_node, "chExt");
    let ch_off_x = ch_off
        .and_then(|n| attr_local(n, "x"))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let ch_off_y = ch_off
        .and_then(|n| attr_local(n, "y"))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let ch_ext_w = ch_ext
        .and_then(|n| attr_local(n, "cx"))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(ctx.slide_emu_w);
    let ch_ext_h = ch_ext
        .and_then(|n| attr_local(n, "cy"))
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(ctx.slide_emu_h);

    let mapping = GroupMapping {
        ch_off_x,
        ch_off_y,
        ch_ext_w,
        ch_ext_h,
        dst_rect: dst_xfrm.rect,
    };
    render_sp_tree(grp, ctx, Some(mapping), html_out);
}

fn shape_has_placeholder(sp: Node<'_, '_>) -> bool {
    sp.descendants()
        .any(|n| n.is_element() && n.tag_name().name() == "ph")
}

fn resolve_style_ref_color(ref_node: Node<'_, '_>, theme: &PptxTheme) -> Option<String> {
    for child in ref_node.children().filter(|n| n.is_element()) {
        if let Some(c) = theme.resolve_color_node(child) {
            return Some(c);
        }
    }
    None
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

fn render_sp(
    sp: Node<'_, '_>,
    ctx: &mut SlideRenderCtx<'_>,
    parent_group: Option<GroupMapping>,
    html_out: &mut String,
) {
    if ctx.skip_placeholders && shape_has_placeholder(sp) {
        return;
    }

    let raw_xfrm = extract_shape_xfrm(
        sp,
        ctx.slide_emu_w,
        ctx.slide_emu_h,
        ctx.canvas_w,
        ctx.canvas_h,
    )
    .or_else(|| ctx.placeholders.lookup(sp));

    let is_title = shape_is_title(sp);
    let sp_pr = child_named(sp, "spPr");
    let style_node = child_named(sp, "style");
    let prst = sp_pr
        .and_then(|p| child_named(p, "prstGeom"))
        .and_then(|g| attr_local(g, "prst"));
    let saw_no_fill = sp_pr.and_then(|p| child_named(p, "noFill")).is_some();
    let fill_css = sp_pr
        .and_then(|p| ctx.theme.resolve_fill_css(p))
        .or_else(|| {
            if saw_no_fill {
                None
            } else {
                style_node
                    .and_then(|s| child_named(s, "fillRef"))
                    .filter(|r| attr_local(*r, "idx").unwrap_or("0") != "0")
                    .and_then(|r| resolve_style_ref_color(r, ctx.theme))
            }
        });
    let (stroke_color, stroke_px) = sp_pr
        .and_then(|p| child_named(p, "ln"))
        .map(|ln| parse_stroke(ln, ctx.theme, ctx.pt_scale()))
        .unwrap_or_else(|| {
            let ref_col = style_node
                .and_then(|s| child_named(s, "lnRef"))
                .filter(|r| attr_local(*r, "idx").unwrap_or("0") != "0")
                .and_then(|r| resolve_style_ref_color(r, ctx.theme));
            (ref_col, 1.0)
        });

    let mut plain_lines = Vec::new();
    let tx_html = child_named(sp, "txBody")
        .map(|tx| render_tx_body(tx, is_title, ctx, &mut plain_lines))
        .unwrap_or_default();

    if is_title && ctx.title_out.is_empty() {
        if let Some(first) = plain_lines.iter().find(|l| !l.trim().is_empty()) {
            *ctx.title_out = first.trim().to_string();
        }
    }

    if let Some(base) = raw_xfrm {
        let xfrm = map_xfrm_with_group(
            base,
            parent_group,
            ctx.slide_emu_w,
            ctx.slide_emu_h,
            ctx.canvas_w,
            ctx.canvas_h,
        );
        let r = xfrm.rect;
        let tcss = xfrm_to_transform_css(xfrm);
        let shape_svg = render_shape_svg(
            prst,
            r.w,
            r.h,
            fill_css.as_deref(),
            stroke_color.as_deref(),
            stroke_px,
        );

        let bg_style = if shape_svg.is_empty() {
            fill_css
                .as_deref()
                .map(|c| format!(";background:{c}"))
                .unwrap_or_default()
        } else {
            String::new()
        };

        let box_style = format!(
            "position:absolute;left:{:.1}px;top:{:.1}px;width:{:.1}px;height:{:.1}px;box-sizing:border-box{bg_style}{tcss}",
            r.x, r.y, r.w, r.h
        );
        html_out.push_str(&format!(
            "<div class=\"ov-slide-el\" style=\"{box_style}\">"
        ));
        if !shape_svg.is_empty() {
            html_out.push_str(&shape_svg);
        }
        if !tx_html.is_empty() {
            html_out.push_str(&format!(
                "<div class=\"ov-slide-tx\" style=\"position:relative;width:100%;height:100%;box-sizing:border-box\">{tx_html}</div>"
            ));
        }
        html_out.push_str("</div>");
    } else if !tx_html.is_empty() {
        // Fallback if a shape has no coordinates even in layout/master
        html_out.push_str(&format!(
            "<div class=\"ov-slide-fallback-block\">{tx_html}</div>"
        ));
    }
}

fn parse_stroke(ln: Node<'_, '_>, theme: &PptxTheme, pt_scale: f64) -> (Option<String>, f64) {
    if child_named(ln, "noFill").is_some() {
        return (None, 0.0);
    }
    let px = attr_local(ln, "w")
        .and_then(|s| s.parse::<f64>().ok())
        .map(|emu| ((emu / 12_700.0) * pt_scale).clamp(1.0, 12.0))
        .unwrap_or(1.5);
    let color = theme
        .resolve_fill_css(ln)
        .filter(|c| c.starts_with('#') || c.starts_with("rgb"));
    (color, px)
}

fn render_shape_svg(
    prst: Option<&str>,
    w: f64,
    h: f64,
    fill_css: Option<&str>,
    stroke_color: Option<&str>,
    stroke_px: f64,
) -> String {
    let Some(shape) = prst else {
        return String::new();
    };
    let solid_fill = fill_css.filter(|f| f.starts_with('#') || f.starts_with("rgb"));
    if solid_fill.is_none() && stroke_color.is_none() {
        return String::new();
    }
    let fill_attr = solid_fill.unwrap_or("none");
    let stroke_attr = stroke_color.unwrap_or("none");
    let sw = if stroke_color.is_some() {
        stroke_px
    } else {
        0.0
    };
    let pad = (sw / 2.0).max(0.5);
    let iw = (w - sw).max(1.0);
    let ih = (h - sw).max(1.0);

    let geom = match shape {
        "rect" => format!(
            "<rect x=\"{pad:.1}\" y=\"{pad:.1}\" width=\"{iw:.1}\" height=\"{ih:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>"
        ),
        "roundRect" => {
            let rx = (w.min(h) * 0.12).clamp(4.0, 24.0);
            format!(
                "<rect x=\"{pad:.1}\" y=\"{pad:.1}\" width=\"{iw:.1}\" height=\"{ih:.1}\" rx=\"{rx:.1}\" ry=\"{rx:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>"
            )
        }
        "ellipse" => format!(
            "<ellipse cx=\"{:.1}\" cy=\"{:.1}\" rx=\"{:.1}\" ry=\"{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
            w / 2.0,
            h / 2.0,
            iw / 2.0,
            ih / 2.0
        ),
        "triangle" => format!(
            "<polygon points=\"{:.1},{pad:.1} {:.1},{:.1} {pad:.1},{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
            w / 2.0,
            w - pad,
            h - pad,
            h - pad
        ),
        "rtTriangle" => format!(
            "<polygon points=\"{pad:.1},{pad:.1} {:.1},{:.1} {pad:.1},{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
            w - pad,
            h - pad,
            h - pad
        ),
        "diamond" => format!(
            "<polygon points=\"{:.1},{pad:.1} {:.1},{:.1} {:.1},{:.1} {pad:.1},{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
            w / 2.0,
            w - pad,
            h / 2.0,
            w / 2.0,
            h - pad,
            h / 2.0
        ),
        "rightArrow" => {
            let head_x = (w * 0.65).max(w - h);
            let y1 = h * 0.25;
            let y2 = h * 0.75;
            format!(
                "<polygon points=\"{pad:.1},{y1:.1} {head_x:.1},{y1:.1} {head_x:.1},{pad:.1} {:.1},{:.1} {head_x:.1},{:.1} {head_x:.1},{y2:.1} {pad:.1},{y2:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
                w - pad,
                h / 2.0,
                h - pad
            )
        }
        "leftArrow" => {
            let head_x = (w * 0.35).min(h);
            let y1 = h * 0.25;
            let y2 = h * 0.75;
            format!(
                "<polygon points=\"{pad:.1},{:.1} {head_x:.1},{pad:.1} {head_x:.1},{y1:.1} {:.1},{y1:.1} {:.1},{y2:.1} {head_x:.1},{y2:.1} {head_x:.1},{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
                h / 2.0,
                w - pad,
                w - pad,
                h - pad
            )
        }
        "downArrow" => {
            let hy = h * 0.65;
            let x1 = w * 0.25;
            let x2 = w * 0.75;
            format!(
                "<polygon points=\"{x1:.1},{pad:.1} {x2:.1},{pad:.1} {x2:.1},{hy:.1} {:.1},{hy:.1} {:.1},{:.1} {pad:.1},{hy:.1} {x1:.1},{hy:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
                w - pad,
                w / 2.0,
                h - pad
            )
        }
        "upArrow" => {
            let hy = h * 0.35;
            let x1 = w * 0.25;
            let x2 = w * 0.75;
            format!(
                "<polygon points=\"{:.1},{pad:.1} {:.1},{hy:.1} {x2:.1},{hy:.1} {x2:.1},{:.1} {x1:.1},{:.1} {x1:.1},{hy:.1} {pad:.1},{hy:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
                w / 2.0,
                w - pad,
                h - pad,
                h - pad
            )
        }
        "chevron" => {
            let tip = (w * 0.22).min(h * 0.5);
            format!(
                "<polygon points=\"{pad:.1},{pad:.1} {:.1},{pad:.1} {:.1},{:.1} {:.1},{:.1} {pad:.1},{:.1} {tip:.1},{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
                w - tip,
                w - pad,
                h / 2.0,
                w - tip,
                h - pad,
                h - pad,
                h / 2.0
            )
        }
        "homePlate" | "pentagon" => {
            let tip = (w * 0.22).min(h * 0.5);
            format!(
                "<polygon points=\"{pad:.1},{pad:.1} {:.1},{pad:.1} {:.1},{:.1} {:.1},{:.1} {pad:.1},{:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>",
                w - tip,
                w - pad,
                h / 2.0,
                w - tip,
                h - pad,
                h - pad
            )
        }
        "line" | "straightConnector1" => {
            let sc = stroke_color.or(solid_fill).unwrap_or("#475569");
            let lsw = sw.max(1.5);
            format!(
                "<line x1=\"{pad:.1}\" y1=\"{:.1}\" x2=\"{:.1}\" y2=\"{:.1}\" stroke=\"{sc}\" stroke-width=\"{lsw:.1}\"/>",
                h / 2.0,
                w - pad,
                h / 2.0
            )
        }
        _ => format!(
            "<rect x=\"{pad:.1}\" y=\"{pad:.1}\" width=\"{iw:.1}\" height=\"{ih:.1}\" fill=\"{fill_attr}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.1}\"/>"
        ),
    };

    format!(
        "<svg viewBox=\"0 0 {w:.1} {h:.1}\" width=\"{w:.1}\" height=\"{h:.1}\" preserveAspectRatio=\"none\" style=\"position:absolute;left:0;top:0;width:100%;height:100%\">{geom}</svg>"
    )
}

fn render_tx_body(
    tx_body: Node<'_, '_>,
    is_title: bool,
    ctx: &SlideRenderCtx<'_>,
    plain_lines: &mut Vec<String>,
) -> String {
    let body_pr = child_named(tx_body, "bodyPr");
    let valign = body_pr
        .and_then(|b| attr_local(b, "anchor"))
        .map(|a| match a {
            "ctr" => "center",
            "b" => "flex-end",
            _ => "flex-start",
        })
        .unwrap_or("flex-start");

    let pt_s = ctx.pt_scale();
    let pad_l = body_pr
        .and_then(|b| attr_local(b, "lIns"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|emu| (emu / 12_700.0) * pt_s)
        .unwrap_or(6.0);
    let pad_r = body_pr
        .and_then(|b| attr_local(b, "rIns"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|emu| (emu / 12_700.0) * pt_s)
        .unwrap_or(6.0);
    let pad_t = body_pr
        .and_then(|b| attr_local(b, "tIns"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|emu| (emu / 12_700.0) * pt_s)
        .unwrap_or(4.0);
    let pad_b = body_pr
        .and_then(|b| attr_local(b, "bIns"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|emu| (emu / 12_700.0) * pt_s)
        .unwrap_or(4.0);

    let mut inner = String::new();
    let mut auto_num = 1u32;

    for p in tx_body
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "p")
    {
        let ppr = child_named(p, "pPr");
        let align = ppr
            .and_then(|pr| attr_local(pr, "algn"))
            .map(|a| match a {
                "ctr" => "center",
                "r" => "end",
                "just" => "justify",
                _ => "start",
            })
            .unwrap_or("start");
        let lvl = ppr
            .and_then(|pr| attr_local(pr, "lvl"))
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);

        let has_bu_none = ppr.and_then(|pr| child_named(pr, "buNone")).is_some();
        let bu_char = ppr
            .and_then(|pr| child_named(pr, "buChar"))
            .and_then(|b| attr_local(b, "char"));
        let has_bu_auto = ppr.and_then(|pr| child_named(pr, "buAutoNum")).is_some();

        let mut p_plain = String::new();
        let mut p_html = String::new();
        for ch in p.children().filter(|n| n.is_element()) {
            match ch.tag_name().name() {
                "r" | "fld" => render_ppt_run(ch, is_title, ctx, &mut p_plain, &mut p_html),
                "br" => p_html.push_str("<br/>"),
                _ => {}
            }
        }

        if p_plain.trim().is_empty() && p_html.is_empty() {
            continue;
        }
        plain_lines.push(p_plain);

        let prefix = if has_bu_none {
            String::new()
        } else if let Some(ch) = bu_char {
            format!("{} ", escape_html_text(ch))
        } else if has_bu_auto {
            let s = format!("{auto_num}. ");
            auto_num += 1;
            s
        } else {
            String::new()
        };

        let indent_px = f64::from(lvl) * 16.0;
        let p_style = if indent_px > 0.5 {
            format!("text-align:{align};margin:0 0 4px 0;padding-inline-start:{indent_px:.1}px")
        } else {
            format!("text-align:{align};margin:0 0 4px 0")
        };
        inner.push_str(&format!("<p style=\"{p_style}\">{prefix}{p_html}</p>"));
    }

    if inner.is_empty() {
        return String::new();
    }

    format!(
        "<div style=\"display:flex;flex-direction:column;justify-content:{valign};width:100%;height:100%;box-sizing:border-box;padding:{pad_t:.1}px {pad_r:.1}px {pad_b:.1}px {pad_l:.1}px;overflow:hidden\">{inner}</div>"
    )
}

fn render_ppt_run(
    run: Node<'_, '_>,
    is_title: bool,
    ctx: &SlideRenderCtx<'_>,
    plain_out: &mut String,
    html_out: &mut String,
) {
    let rpr = child_named(run, "rPr");
    let bold = rpr
        .and_then(|r| attr_local(r, "b"))
        .is_some_and(|v| v == "1" || v == "true");
    let italic = rpr
        .and_then(|r| attr_local(r, "i"))
        .is_some_and(|v| v == "1" || v == "true");
    let underline = rpr
        .and_then(|r| attr_local(r, "u"))
        .is_some_and(|v| v != "none" && v != "0");
    let strike = rpr
        .and_then(|r| attr_local(r, "strike"))
        .is_some_and(|v| v != "noStrike" && v != "0");
    let default_pt = if is_title { 28.0 } else { 16.0 };
    let font_pt = rpr
        .and_then(|r| attr_local(r, "sz"))
        .and_then(|v| v.parse::<f64>().ok())
        .map(|hpt| hpt / 100.0)
        .unwrap_or(default_pt);
    let font_px = (font_pt * ctx.pt_scale()).clamp(8.0, 96.0);
    let color = rpr
        .and_then(|r| ctx.theme.resolve_fill_css(r))
        .filter(|c| c.starts_with('#') || c.starts_with("rgb"));

    let mut text = String::new();
    for t in run
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "t")
    {
        if let Some(s) = t.text() {
            text.push_str(s);
        }
    }
    if text.is_empty() {
        return;
    }
    plain_out.push_str(&text);
    let mut inner = escape_html_text(&text);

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

    let mut style = format!("font-size:{font_px:.1}px;line-height:1.3");
    if let Some(c) = color {
        style.push_str(&format!(";color:{c}"));
    }

    let href = rpr
        .and_then(|r| child_named(r, "hlinkClick"))
        .and_then(|h| attr_local(h, "id"))
        .and_then(|rid| ctx.rels.get(rid))
        .filter(|t| {
            t.starts_with("http://") || t.starts_with("https://") || t.starts_with("mailto:")
        });

    if let Some(url) = href {
        html_out.push_str(&format!(
            "<a href=\"{}\" style=\"{style}\">{inner}</a>",
            escape_html_text(url)
        ));
    } else {
        html_out.push_str(&format!("<span style=\"{style}\">{inner}</span>"));
    }
}

fn render_pic(
    pic: Node<'_, '_>,
    ctx: &mut SlideRenderCtx<'_>,
    parent_group: Option<GroupMapping>,
    html_out: &mut String,
) {
    let base_xfrm = extract_shape_xfrm(
        pic,
        ctx.slide_emu_w,
        ctx.slide_emu_h,
        ctx.canvas_w,
        ctx.canvas_h,
    );
    let mut img_tag = None;
    for blip in pic
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "blip")
    {
        if let Some(embed_id) = attr_local(blip, "embed") {
            if let Some(target) = ctx.rels.get(embed_id) {
                if !target.starts_with("http://") && !target.starts_with("https://") {
                    let media_id = format!("{}_{}_{}", ctx.media_prefix, ctx.slide_index, embed_id);
                    ctx.used_media.insert(media_id.clone(), target.clone());
                    img_tag = Some(format!(
                        "<img data-ov-media=\"{}\" alt=\"\" style=\"width:100%;height:100%;display:block\"/>",
                        escape_html_text(&media_id)
                    ));
                    break;
                }
            }
        }
    }
    let Some(img_html) = img_tag else {
        return;
    };
    if let Some(base) = base_xfrm {
        let xfrm = map_xfrm_with_group(
            base,
            parent_group,
            ctx.slide_emu_w,
            ctx.slide_emu_h,
            ctx.canvas_w,
            ctx.canvas_h,
        );
        let r = xfrm.rect;
        let tcss = xfrm_to_transform_css(xfrm);
        html_out.push_str(&format!(
            "<div class=\"ov-slide-media\" style=\"position:absolute;left:{:.1}px;top:{:.1}px;width:{:.1}px;height:{:.1}px;overflow:hidden{tcss}\">{img_html}</div>",
            r.x, r.y, r.w, r.h
        ));
    } else {
        html_out.push_str(&format!("<div class=\"ov-slide-media\">{img_html}</div>"));
    }
}

fn render_graphic_frame(
    frame: Node<'_, '_>,
    ctx: &mut SlideRenderCtx<'_>,
    parent_group: Option<GroupMapping>,
    html_out: &mut String,
) {
    let Some(tbl) = frame
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "tbl")
    else {
        return;
    };
    let base_xfrm = extract_shape_xfrm(
        frame,
        ctx.slide_emu_w,
        ctx.slide_emu_h,
        ctx.canvas_w,
        ctx.canvas_h,
    );

    let mut tbl_html = String::from("<table class=\"ov-slide-tbl\" style=\"width:100%;border-collapse:collapse;table-layout:fixed\"><tbody>");
    for tr in tbl
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "tr")
    {
        tbl_html.push_str("<tr>");
        for tc in tr
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "tc")
        {
            let hmerge = attr_local(tc, "hMerge").is_some_and(|v| v == "1" || v == "true");
            let vmerge = attr_local(tc, "vMerge").is_some_and(|v| v == "1" || v == "true");
            if hmerge || vmerge {
                continue;
            }
            let colspan = attr_local(tc, "gridSpan")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(1);
            let rowspan = attr_local(tc, "rowSpan")
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(1);
            let fill = child_named(tc, "tcPr")
                .and_then(|p| ctx.theme.resolve_fill_css(p))
                .map(|c| format!(";background:{c}"))
                .unwrap_or_default();

            tbl_html.push_str("<td");
            if colspan > 1 {
                tbl_html.push_str(&format!(" colspan=\"{colspan}\""));
            }
            if rowspan > 1 {
                tbl_html.push_str(&format!(" rowspan=\"{rowspan}\""));
            }
            tbl_html.push_str(&format!(
                " style=\"border:1px solid #cbd5e1;padding:4px 6px{fill}\">"
            ));

            if let Some(tx) = child_named(tc, "txBody") {
                let mut dummy_lines = Vec::new();
                tbl_html.push_str(&render_tx_body(tx, false, ctx, &mut dummy_lines));
            }
            tbl_html.push_str("</td>");
        }
        tbl_html.push_str("</tr>");
    }
    tbl_html.push_str("</tbody></table>");

    if let Some(base) = base_xfrm {
        let xfrm = map_xfrm_with_group(
            base,
            parent_group,
            ctx.slide_emu_w,
            ctx.slide_emu_h,
            ctx.canvas_w,
            ctx.canvas_h,
        );
        let r = xfrm.rect;
        html_out.push_str(&format!(
            "<div style=\"position:absolute;left:{:.1}px;top:{:.1}px;width:{:.1}px;height:{:.1}px;overflow:hidden\">{tbl_html}</div>",
            r.x, r.y, r.w, r.h
        ));
    } else {
        html_out.push_str(&tbl_html);
    }
}

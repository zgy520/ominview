use crate::docx::numbering::ListStack;
use crate::docx::styles::{
    attr_local, child_named, resolve_drawingml_fill_color, resolve_drawingml_fill_rgba, ThemeData,
};
use crate::docx::table::render_table;
use crate::docx::{escape_html_text, render_paragraph_in_ctx, DocxRenderCtx};
use roxmltree::Node;

const EMU_PER_PX: f64 = 9525.0;

#[derive(Debug, Clone)]
enum ShapeFill {
    Solid {
        color: String,
        opacity: f64,
    },
    LinearGradient {
        angle_deg: f64,
        stops: Vec<(f64, String, f64)>,
    },
}

#[derive(Debug, Clone, Copy)]
struct RectPx {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    rot_deg: f64,
    flip_h: bool,
    flip_v: bool,
}

#[derive(Debug, Clone)]
struct StrokeSpec {
    color: String,
    width_px: f64,
    dasharray: Option<&'static str>,
    head_end: Option<String>,
    tail_end: Option<String>,
}

fn emu_to_px(raw: &str) -> Option<f64> {
    raw.parse::<f64>().ok().map(|v| v / EMU_PER_PX)
}

fn parse_xfrm(node: Node<'_, '_>) -> Option<RectPx> {
    let off = child_named(node, "off")?;
    let ext = child_named(node, "ext")?;
    let x = attr_local(off, "x").and_then(emu_to_px).unwrap_or(0.0);
    let y = attr_local(off, "y").and_then(emu_to_px).unwrap_or(0.0);
    let w = attr_local(ext, "cx").and_then(emu_to_px).unwrap_or(0.0);
    let h = attr_local(ext, "cy").and_then(emu_to_px).unwrap_or(0.0);
    let rot_deg = attr_local(node, "rot")
        .and_then(|s| s.parse::<f64>().ok())
        .map(|v| v / 60_000.0)
        .unwrap_or(0.0);
    let flip_h = attr_local(node, "flipH") == Some("1");
    let flip_v = attr_local(node, "flipV") == Some("1");
    Some(RectPx {
        x,
        y,
        w,
        h,
        rot_deg,
        flip_h,
        flip_v,
    })
}

fn parse_grad_fill(grad_node: Node<'_, '_>, theme: &ThemeData) -> Option<ShapeFill> {
    let mut stops = Vec::new();
    if let Some(gs_lst) = child_named(grad_node, "gsLst") {
        for gs in gs_lst
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "gs")
        {
            let pos = attr_local(gs, "pos")
                .and_then(|s| s.parse::<f64>().ok())
                .map(|v| (v / 1000.0).clamp(0.0, 100.0))
                .unwrap_or(0.0);
            if let Some((hex, alpha)) = resolve_drawingml_fill_rgba(gs, theme) {
                stops.push((pos, hex, alpha));
            }
        }
    }
    if stops.is_empty() {
        return None;
    }
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    if stops.len() == 1 {
        let (_, color, opacity) = stops.remove(0);
        return Some(ShapeFill::Solid { color, opacity });
    }
    let angle_deg = child_named(grad_node, "lin")
        .and_then(|lin| attr_local(lin, "ang"))
        .and_then(|s| s.parse::<f64>().ok())
        .map(|v| (v / 60_000.0) % 360.0)
        .unwrap_or(90.0);
    Some(ShapeFill::LinearGradient { angle_deg, stops })
}

fn extract_fill_and_stroke(
    sp_pr: Option<Node<'_, '_>>,
    style_node: Option<Node<'_, '_>>,
    theme: &ThemeData,
) -> (Option<ShapeFill>, Option<StrokeSpec>) {
    let mut fill: Option<ShapeFill> = None;
    let mut saw_fill_directive = false;

    let mut ln_node: Option<Node<'_, '_>> = None;
    if let Some(sp) = sp_pr {
        for child in sp.children().filter(|n| n.is_element()) {
            match child.tag_name().name() {
                "noFill" => {
                    saw_fill_directive = true;
                    fill = None;
                }
                "solidFill" => {
                    saw_fill_directive = true;
                    if let Some((color, opacity)) = resolve_drawingml_fill_rgba(child, theme) {
                        fill = Some(ShapeFill::Solid { color, opacity });
                    }
                }
                "gradFill" => {
                    saw_fill_directive = true;
                    if let Some(gf) = parse_grad_fill(child, theme) {
                        fill = Some(gf);
                    }
                }
                "ln" => ln_node = Some(child),
                _ => {}
            }
        }
    }

    if !saw_fill_directive {
        if let Some(fill_ref) = style_node.and_then(|s| child_named(s, "fillRef")) {
            let idx = attr_local(fill_ref, "idx").unwrap_or("0");
            if idx != "0" {
                if let Some((color, opacity)) = resolve_drawingml_fill_rgba(fill_ref, theme) {
                    fill = Some(ShapeFill::Solid { color, opacity });
                }
            }
        }
    }

    let ln_ref_color = style_node
        .and_then(|s| child_named(s, "lnRef"))
        .filter(|r| attr_local(*r, "idx").unwrap_or("0") != "0")
        .and_then(|r| resolve_drawingml_fill_color(r, theme));

    let stroke = if let Some(ln) = ln_node {
        if child_named(ln, "noFill").is_some() {
            None
        } else {
            let explicit_color =
                child_named(ln, "solidFill").and_then(|sf| resolve_drawingml_fill_color(sf, theme));
            let color = explicit_color
                .or_else(|| ln_ref_color.clone())
                .unwrap_or_else(|| "#334155".to_string());
            let width_px = attr_local(ln, "w")
                .and_then(emu_to_px)
                .unwrap_or(1.0)
                .clamp(0.75, 8.0);
            let dasharray = child_named(ln, "prstDash")
                .and_then(|d| attr_local(d, "val"))
                .and_then(|v| match v {
                    "dash" => Some("6 3"),
                    "lgDash" => Some("9 4"),
                    "sysDash" => Some("4 3"),
                    "dot" | "sysDot" => Some("2 2"),
                    "dashDot" | "lgDashDot" => Some("7 3 2 3"),
                    _ => None,
                });
            let head_end = child_named(ln, "headEnd")
                .and_then(|h| attr_local(h, "type"))
                .filter(|t| !matches!(*t, "none" | ""))
                .map(ToString::to_string);
            let tail_end = child_named(ln, "tailEnd")
                .and_then(|t| attr_local(t, "type"))
                .filter(|t| !matches!(*t, "none" | ""))
                .map(ToString::to_string);
            Some(StrokeSpec {
                color,
                width_px,
                dasharray,
                head_end,
                tail_end,
            })
        }
    } else {
        ln_ref_color.map(|color| StrokeSpec {
            color,
            width_px: 1.0,
            dasharray: None,
            head_end: None,
            tail_end: None,
        })
    };

    (fill, stroke)
}

#[derive(Debug, Clone, Copy)]
struct CanvasXform {
    offset_x: f64,
    offset_y: f64,
    scale_x: f64,
    scale_y: f64,
    z_index: u32,
}

impl Default for CanvasXform {
    fn default() -> Self {
        Self {
            offset_x: 0.0,
            offset_y: 0.0,
            scale_x: 1.0,
            scale_y: 1.0,
            z_index: 1,
        }
    }
}

fn push_arrow_marker(
    kind: &str,
    tip: (f64, f64),
    from: (f64, f64),
    stroke: &StrokeSpec,
    svg: &mut String,
) {
    let (tip_x, tip_y) = tip;
    let (from_x, from_y) = from;
    let dx = tip_x - from_x;
    let dy = tip_y - from_y;
    let len = (dx * dx + dy * dy).sqrt();
    if len < 0.01 {
        return;
    }
    let ux = dx / len;
    let uy = dy / len;
    let px = -uy;
    let py = ux;
    let color = &stroke.color;
    let stroke_w = stroke.width_px;
    let size = (7.0 + stroke_w * 1.5).clamp(7.0, 14.0);
    let half_w = size * 0.45;
    let bx = tip_x - ux * size;
    let by = tip_y - uy * size;
    let p1x = bx + px * half_w;
    let p1y = by + py * half_w;
    let p2x = bx - px * half_w;
    let p2y = by - py * half_w;

    match kind {
        "arrow" => {
            svg.push_str(&format!(
                "<polyline points=\"{p1x:.1},{p1y:.1} {tip_x:.1},{tip_y:.1} {p2x:.1},{p2y:.1}\" fill=\"none\" stroke=\"{color}\" stroke-width=\"{stroke_w:.2}\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>"
            ));
        }
        "diamond" => {
            let mx = tip_x - ux * (size * 0.5);
            let my = tip_y - uy * (size * 0.5);
            let d1x = mx + px * half_w;
            let d1y = my + py * half_w;
            let d2x = mx - px * half_w;
            let d2y = my - py * half_w;
            svg.push_str(&format!(
                "<polygon points=\"{tip_x:.1},{tip_y:.1} {d1x:.1},{d1y:.1} {bx:.1},{by:.1} {d2x:.1},{d2y:.1}\" fill=\"{color}\"/>"
            ));
        }
        _ => {
            // triangle / stealth / oval fallback
            svg.push_str(&format!(
                "<polygon points=\"{tip_x:.1},{tip_y:.1} {p1x:.1},{p1y:.1} {p2x:.1},{p2y:.1}\" fill=\"{color}\"/>"
            ));
        }
    }
}

fn render_shape_svg(
    prst: &str,
    geom_box: (f64, f64, bool, bool),
    fill: Option<&ShapeFill>,
    stroke: Option<&StrokeSpec>,
    next_grad_id: &mut u32,
) -> String {
    let (w, h, flip_h, flip_v) = geom_box;
    let vw = w.max(2.0);
    let vh = h.max(2.0);

    let mut defs = String::new();
    let (fill_attr, fill_opacity_attr) = match fill {
        None => ("none".to_string(), String::new()),
        Some(ShapeFill::Solid { color, opacity }) => {
            let op = if *opacity < 0.999 {
                format!(" fill-opacity=\"{opacity:.3}\"")
            } else {
                String::new()
            };
            (color.clone(), op)
        }
        Some(ShapeFill::LinearGradient { angle_deg, stops }) => {
            let id = *next_grad_id;
            *next_grad_id += 1;
            let rad = angle_deg.to_radians();
            let dx = rad.cos();
            let dy = rad.sin();
            let x1 = (50.0 - dx * 50.0).clamp(0.0, 100.0);
            let y1 = (50.0 - dy * 50.0).clamp(0.0, 100.0);
            let x2 = (50.0 + dx * 50.0).clamp(0.0, 100.0);
            let y2 = (50.0 + dy * 50.0).clamp(0.0, 100.0);
            defs.push_str(&format!(
                "<defs><linearGradient id=\"ov-dg-{id}\" x1=\"{x1:.1}%\" y1=\"{y1:.1}%\" x2=\"{x2:.1}%\" y2=\"{y2:.1}%\">"
            ));
            for (pos, col, op) in stops {
                if *op < 0.999 {
                    defs.push_str(&format!(
                        "<stop offset=\"{pos:.1}%\" stop-color=\"{col}\" stop-opacity=\"{op:.3}\"/>"
                    ));
                } else {
                    defs.push_str(&format!(
                        "<stop offset=\"{pos:.1}%\" stop-color=\"{col}\"/>"
                    ));
                }
            }
            defs.push_str("</linearGradient></defs>");
            (format!("url(#ov-dg-{id})"), String::new())
        }
    };

    let stroke_attr = stroke.map(|s| s.color.as_str()).unwrap_or("none");
    let sw = stroke.map(|s| s.width_px).unwrap_or(0.0);
    let dash_attr = stroke
        .and_then(|s| s.dasharray)
        .map(|d| format!(" stroke-dasharray=\"{d}\""))
        .unwrap_or_default();

    let is_connector = matches!(
        prst,
        "line" | "straightConnector1" | "bentConnector2" | "bentConnector3" | "curvedConnector3"
    );

    let mut body = defs;
    if is_connector {
        let mut x1 = if flip_h { w } else { 0.0 };
        let mut y1 = if flip_v { h } else { 0.0 };
        let mut x2 = if flip_h { 0.0 } else { w };
        let mut y2 = if flip_v { 0.0 } else { h };
        // Thin 1D lines have <= 2px on one axis; center on that axis so stroke/arrows align
        if w < 2.5 {
            x1 = vw * 0.5;
            x2 = vw * 0.5;
        }
        if h < 2.5 {
            y1 = vh * 0.5;
            y2 = vh * 0.5;
        }
        body.push_str(&format!(
            "<line x1=\"{x1:.1}\" y1=\"{y1:.1}\" x2=\"{x2:.1}\" y2=\"{y2:.1}\" stroke=\"{stroke_attr}\" stroke-width=\"{sw:.2}\"{dash_attr} stroke-linecap=\"round\"/>"
        ));
        if let Some(sp) = stroke {
            if let Some(ref head) = sp.head_end {
                push_arrow_marker(head, (x1, y1), (x2, y2), sp, &mut body);
            }
            if let Some(ref tail) = sp.tail_end {
                push_arrow_marker(tail, (x2, y2), (x1, y1), sp, &mut body);
            }
        }
    } else {
        let inset = (sw * 0.5).max(0.5);
        let rw = (vw - inset * 2.0).max(1.0);
        let rh = (vh - inset * 2.0).max(1.0);
        let common = format!(
            "fill=\"{fill_attr}\"{fill_opacity_attr} stroke=\"{stroke_attr}\" stroke-width=\"{sw:.2}\"{dash_attr}"
        );
        match prst {
            "roundRect" => {
                let rad = (rw.min(rh) * 0.14).clamp(3.0, 16.0);
                body.push_str(&format!(
                    "<rect x=\"{inset:.1}\" y=\"{inset:.1}\" width=\"{rw:.1}\" height=\"{rh:.1}\" rx=\"{rad:.1}\" ry=\"{rad:.1}\" {common}/>"
                ));
            }
            "ellipse" => {
                let cx = vw * 0.5;
                let cy = vh * 0.5;
                let rx = (rw * 0.5).max(1.0);
                let ry = (rh * 0.5).max(1.0);
                body.push_str(&format!(
                    "<ellipse cx=\"{cx:.1}\" cy=\"{cy:.1}\" rx=\"{rx:.1}\" ry=\"{ry:.1}\" {common}/>"
                ));
            }
            "diamond" => {
                let mx = vw * 0.5;
                let my = vh * 0.5;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{mx:.1},{inset:.1} {x_r:.1},{my:.1} {mx:.1},{y_b:.1} {inset:.1},{my:.1}\" {common}/>"
                ));
            }
            "triangle" => {
                let mx = vw * 0.5;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{mx:.1},{inset:.1} {x_r:.1},{y_b:.1} {inset:.1},{y_b:.1}\" {common}/>"
                ));
            }
            "rtTriangle" => {
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{inset:.1},{inset:.1} {x_r:.1},{y_b:.1} {inset:.1},{y_b:.1}\" {common}/>"
                ));
            }
            "rightArrow" | "stripedRightArrow" => {
                let hx = inset + rw * 0.65;
                let ty = inset + rh * 0.25;
                let by = inset + rh * 0.75;
                let mx = vw - inset;
                let my = vh * 0.5;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{inset:.1},{ty:.1} {hx:.1},{ty:.1} {hx:.1},{inset:.1} {mx:.1},{my:.1} {hx:.1},{y_b:.1} {hx:.1},{by:.1} {inset:.1},{by:.1}\" {common}/>"
                ));
            }
            "notchedRightArrow" => {
                let hx = inset + rw * 0.66;
                let nx = inset + rw * 0.14;
                let ty = inset + rh * 0.24;
                let by = inset + rh * 0.76;
                let mx = vw - inset;
                let my = vh * 0.5;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{inset:.1},{ty:.1} {hx:.1},{ty:.1} {hx:.1},{inset:.1} {mx:.1},{my:.1} {hx:.1},{y_b:.1} {hx:.1},{by:.1} {inset:.1},{by:.1} {nx:.1},{my:.1}\" {common}/>"
                ));
            }
            "leftArrow" => {
                let hx = inset + rw * 0.35;
                let ty = inset + rh * 0.25;
                let by = inset + rh * 0.75;
                let mx = vw - inset;
                let my = vh * 0.5;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{mx:.1},{ty:.1} {hx:.1},{ty:.1} {hx:.1},{inset:.1} {inset:.1},{my:.1} {hx:.1},{y_b:.1} {hx:.1},{by:.1} {mx:.1},{by:.1}\" {common}/>"
                ));
            }
            "downArrow" => {
                let hy = inset + rh * 0.65;
                let lx = inset + rw * 0.25;
                let rx = inset + rw * 0.75;
                let x_r = vw - inset;
                let y_b = vh - inset;
                let mx = vw * 0.5;
                body.push_str(&format!(
                    "<polygon points=\"{lx:.1},{inset:.1} {rx:.1},{inset:.1} {rx:.1},{hy:.1} {x_r:.1},{hy:.1} {mx:.1},{y_b:.1} {inset:.1},{hy:.1} {lx:.1},{hy:.1}\" {common}/>"
                ));
            }
            "upArrow" => {
                let hy = inset + rh * 0.35;
                let lx = inset + rw * 0.25;
                let rx = inset + rw * 0.75;
                let x_r = vw - inset;
                let y_b = vh - inset;
                let mx = vw * 0.5;
                body.push_str(&format!(
                    "<polygon points=\"{mx:.1},{inset:.1} {x_r:.1},{hy:.1} {rx:.1},{hy:.1} {rx:.1},{y_b:.1} {lx:.1},{y_b:.1} {lx:.1},{hy:.1} {inset:.1},{hy:.1}\" {common}/>"
                ));
            }
            "leftRightArrow" => {
                let hlx = inset + rw * 0.28;
                let hrx = inset + rw * 0.72;
                let ty = inset + rh * 0.25;
                let by = inset + rh * 0.75;
                let my = vh * 0.5;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{inset:.1},{my:.1} {hlx:.1},{inset:.1} {hlx:.1},{ty:.1} {hrx:.1},{ty:.1} {hrx:.1},{inset:.1} {x_r:.1},{my:.1} {hrx:.1},{y_b:.1} {hrx:.1},{by:.1} {hlx:.1},{by:.1} {hlx:.1},{y_b:.1}\" {common}/>"
                ));
            }
            "upDownArrow" => {
                let hty = inset + rh * 0.28;
                let hby = inset + rh * 0.72;
                let lx = inset + rw * 0.25;
                let rx = inset + rw * 0.75;
                let mx = vw * 0.5;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{mx:.1},{inset:.1} {x_r:.1},{hty:.1} {rx:.1},{hty:.1} {rx:.1},{hby:.1} {x_r:.1},{hby:.1} {mx:.1},{y_b:.1} {inset:.1},{hby:.1} {lx:.1},{hby:.1} {lx:.1},{hty:.1} {inset:.1},{hty:.1}\" {common}/>"
                ));
            }
            "chevron" => {
                let tip = (rw * 0.22).min(rh * 0.5);
                let x_r = vw - inset;
                let y_b = vh - inset;
                let my = vh * 0.5;
                body.push_str(&format!(
                    "<polygon points=\"{inset:.1},{inset:.1} {:.1},{inset:.1} {x_r:.1},{my:.1} {:.1},{y_b:.1} {inset:.1},{y_b:.1} {:.1},{my:.1}\" {common}/>",
                    x_r - tip,
                    x_r - tip,
                    inset + tip,
                ));
            }
            "homePlate" | "pentagon" => {
                let tip = (rw * 0.22).min(rh * 0.5);
                let x_r = vw - inset;
                let y_b = vh - inset;
                let my = vh * 0.5;
                body.push_str(&format!(
                    "<polygon points=\"{inset:.1},{inset:.1} {:.1},{inset:.1} {x_r:.1},{my:.1} {:.1},{y_b:.1} {inset:.1},{y_b:.1}\" {common}/>",
                    x_r - tip,
                    x_r - tip,
                ));
            }
            "parallelogram" => {
                let off = rw * 0.18;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{:.1},{inset:.1} {x_r:.1},{inset:.1} {:.1},{y_b:.1} {inset:.1},{y_b:.1}\" {common}/>",
                    inset + off,
                    x_r - off,
                ));
            }
            "trapezoid" => {
                let off = rw * 0.16;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{:.1},{inset:.1} {:.1},{inset:.1} {x_r:.1},{y_b:.1} {inset:.1},{y_b:.1}\" {common}/>",
                    inset + off,
                    x_r - off,
                ));
            }
            "hexagon" => {
                let dx = rw * 0.18;
                let my = vh * 0.5;
                let x_r = vw - inset;
                let y_b = vh - inset;
                body.push_str(&format!(
                    "<polygon points=\"{:.1},{inset:.1} {:.1},{inset:.1} {x_r:.1},{my:.1} {:.1},{y_b:.1} {:.1},{y_b:.1} {inset:.1},{my:.1}\" {common}/>",
                    inset + dx,
                    x_r - dx,
                    x_r - dx,
                    inset + dx,
                ));
            }
            _ => {
                body.push_str(&format!(
                    "<rect x=\"{inset:.1}\" y=\"{inset:.1}\" width=\"{rw:.1}\" height=\"{rh:.1}\" {common}/>"
                ));
            }
        }
    }

    format!(
        "<svg viewBox=\"0 0 {vw:.1} {vh:.1}\" preserveAspectRatio=\"none\" style=\"position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;overflow:visible\">{body}</svg>"
    )
}

fn render_txbx_content(
    txbx_content: Node<'_, '_>,
    body_pr: Option<Node<'_, '_>>,
    has_fill: bool,
    box_w: f64,
    box_h: f64,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
) -> String {
    let mut inner_html = String::new();
    let prev_emit_empty = ctx.emit_empty_paragraphs;
    let prev_in_shape = ctx.in_shape_textbox;
    ctx.emit_empty_paragraphs = false;
    ctx.in_shape_textbox = true;
    let mut list_stack = ListStack::default();
    let mut dummy_outline = Vec::new();
    for child in txbx_content.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "p" => {
                for t in child
                    .descendants()
                    .filter(|n| n.is_element() && n.tag_name().name() == "t")
                {
                    if let Some(txt) = t.text() {
                        plain_accum.push_str(txt);
                    }
                }
                render_paragraph_in_ctx(
                    child,
                    &mut list_stack,
                    &mut dummy_outline,
                    ctx,
                    &mut inner_html,
                );
            }
            "tbl" => {
                list_stack.close_all(&mut inner_html);
                render_table(child, ctx, &mut inner_html);
            }
            _ => {}
        }
    }
    list_stack.close_all(&mut inner_html);
    ctx.emit_empty_paragraphs = prev_emit_empty;
    ctx.in_shape_textbox = prev_in_shape;

    if inner_html.is_empty() {
        return String::new();
    }

    let anchor_css = match body_pr.and_then(|bp| attr_local(bp, "anchor")) {
        Some("ctr") => "center",
        Some("b") => "flex-end",
        _ => "flex-start",
    };
    let vert_mode = body_pr
        .and_then(|bp| attr_local(bp, "vert"))
        .unwrap_or("horz");
    let is_vertical = matches!(vert_mode, "eaVert" | "vert" | "mongolianVert");
    let writing_css = if is_vertical {
        "writing-mode:vertical-rl;align-items:center;"
    } else {
        "align-items:stretch;"
    };
    let max_h_pad = if box_w < 110.0 { 4.0 } else { 12.0 };
    let max_v_pad = if box_h < 50.0 { 2.5 } else { 10.0 };
    let pad_l = body_pr
        .and_then(|bp| attr_local(bp, "lIns"))
        .and_then(emu_to_px)
        .unwrap_or(2.5)
        .clamp(0.0, max_h_pad);
    let pad_r = body_pr
        .and_then(|bp| attr_local(bp, "rIns"))
        .and_then(emu_to_px)
        .unwrap_or(2.5)
        .clamp(0.0, max_h_pad);
    let pad_t = body_pr
        .and_then(|bp| attr_local(bp, "tIns"))
        .and_then(emu_to_px)
        .unwrap_or(1.5)
        .clamp(0.0, max_v_pad);
    let pad_b = body_pr
        .and_then(|bp| attr_local(bp, "bIns"))
        .and_then(emu_to_px)
        .unwrap_or(1.5)
        .clamp(0.0, max_v_pad);
    let font_scale_css = body_pr
        .and_then(|bp| child_named(bp, "normAutofit"))
        .and_then(|af| attr_local(af, "fontScale"))
        .and_then(|s| s.parse::<f64>().ok())
        .map(|v| (v / 1000.0).clamp(40.0, 100.0))
        .filter(|pct| *pct < 99.5)
        .map(|pct| format!("font-size:{pct:.1}%;"))
        .unwrap_or_default();
    let text_color = if has_fill { "color:#111827;" } else { "" };

    format!(
        "<div class=\"ov-docx-shape-text\" style=\"position:relative;z-index:1;width:100%;height:100%;box-sizing:border-box;display:flex;flex-direction:column;justify-content:{anchor_css};{writing_css}{font_scale_css}{text_color}padding:{pad_t:.1}px {pad_r:.1}px {pad_b:.1}px {pad_l:.1}px;overflow:visible\">{inner_html}</div>"
    )
}

fn render_wsp(
    wsp_node: Node<'_, '_>,
    override_pos: Option<(f64, f64, f64, f64)>,
    xf: CanvasXform,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out: &mut String,
) {
    let sp_pr = child_named(wsp_node, "spPr");
    let style_node = child_named(wsp_node, "style");
    let body_pr = child_named(wsp_node, "bodyPr");
    let prst = sp_pr
        .and_then(|sp| child_named(sp, "prstGeom"))
        .and_then(|pg| attr_local(pg, "prst"))
        .unwrap_or("rect");

    let node_xfrm = sp_pr
        .and_then(|sp| child_named(sp, "xfrm"))
        .and_then(parse_xfrm);
    let (raw_x, raw_y, raw_w, raw_h, rot_deg, flip_h, flip_v) = match (override_pos, node_xfrm) {
        (Some((ox, oy, ow, oh)), Some(n)) => (ox, oy, ow, oh, n.rot_deg, n.flip_h, n.flip_v),
        (Some((ox, oy, ow, oh)), None) => (ox, oy, ow, oh, 0.0, false, false),
        (None, Some(n)) => (n.x, n.y, n.w, n.h, n.rot_deg, n.flip_h, n.flip_v),
        (None, None) => return,
    };

    let x = xf.offset_x + raw_x * xf.scale_x;
    let y = xf.offset_y + raw_y * xf.scale_y;
    let w = (raw_w * xf.scale_x).max(1.5);
    let h = (raw_h * xf.scale_y).max(1.5);
    let z_index = xf.z_index;

    let (fill, stroke) = extract_fill_and_stroke(sp_pr, style_node, &ctx.styles.theme);
    let has_fill = fill.is_some();
    let svg_html = render_shape_svg(
        prst,
        (w, h, flip_h, flip_v),
        fill.as_ref(),
        stroke.as_ref(),
        &mut ctx.next_grad_id,
    );

    let text_html = child_named(wsp_node, "txbx")
        .and_then(|tb| child_named(tb, "txbxContent"))
        .map(|tc| render_txbx_content(tc, body_pr, has_fill, w, h, ctx, plain_accum))
        .unwrap_or_default();

    let rot_css = if rot_deg.abs() > 0.25 {
        format!("transform:rotate({rot_deg:.1}deg);transform-origin:center;")
    } else {
        String::new()
    };

    out.push_str(&format!(
        "<div class=\"ov-docx-shape\" style=\"position:absolute;left:{x:.1}px;top:{y:.1}px;width:{w:.1}px;height:{h:.1}px;z-index:{z_index};{rot_css}\">{svg_html}{text_html}</div>"
    ));
}

fn render_drawing_pic(
    pic_node: Node<'_, '_>,
    xf: CanvasXform,
    ctx: &mut DocxRenderCtx<'_>,
    out: &mut String,
) {
    let pic_xfrm = child_named(pic_node, "spPr")
        .and_then(|sp| child_named(sp, "xfrm"))
        .and_then(parse_xfrm);
    let Some(pxf) = pic_xfrm else {
        return;
    };
    let Some(embed_id) = pic_node
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "blip")
        .and_then(|b| attr_local(b, "embed"))
    else {
        return;
    };
    let Some(target) = ctx.rels_map.get(embed_id) else {
        return;
    };
    if target.starts_with("external:") {
        return;
    }
    let media_id = format!("img_{embed_id}");
    ctx.used_media_ids.insert(media_id.clone(), target.clone());
    let x = xf.offset_x + pxf.x * xf.scale_x;
    let y = xf.offset_y + pxf.y * xf.scale_y;
    let w = (pxf.w * xf.scale_x).max(4.0);
    let h = (pxf.h * xf.scale_y).max(4.0);
    out.push_str(&format!(
        "<img data-ov-media=\"{}\" alt=\"\" style=\"position:absolute;left:{x:.1}px;top:{y:.1}px;width:{w:.1}px;height:{h:.1}px\"/>",
        escape_html_text(&media_id)
    ));
}

fn render_wgp(
    wgp_node: Node<'_, '_>,
    parent_xf: CanvasXform,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out: &mut String,
) {
    let grp_xfrm = child_named(wgp_node, "grpSpPr").and_then(|gp| child_named(gp, "xfrm"));
    let (gx, gy, gw, gh, cx, cy, cw, ch) = if let Some(xf) = grp_xfrm {
        let off = child_named(xf, "off");
        let ext = child_named(xf, "ext");
        let ch_off = child_named(xf, "chOff");
        let ch_ext = child_named(xf, "chExt");
        let gx = off
            .and_then(|n| attr_local(n, "x"))
            .and_then(emu_to_px)
            .unwrap_or(0.0);
        let gy = off
            .and_then(|n| attr_local(n, "y"))
            .and_then(emu_to_px)
            .unwrap_or(0.0);
        let gw = ext
            .and_then(|n| attr_local(n, "cx"))
            .and_then(emu_to_px)
            .unwrap_or(0.0);
        let gh = ext
            .and_then(|n| attr_local(n, "cy"))
            .and_then(emu_to_px)
            .unwrap_or(0.0);
        let cx = ch_off
            .and_then(|n| attr_local(n, "x"))
            .and_then(emu_to_px)
            .unwrap_or(gx);
        let cy = ch_off
            .and_then(|n| attr_local(n, "y"))
            .and_then(emu_to_px)
            .unwrap_or(gy);
        let cw = ch_ext
            .and_then(|n| attr_local(n, "cx"))
            .and_then(emu_to_px)
            .unwrap_or(gw);
        let ch = ch_ext
            .and_then(|n| attr_local(n, "cy"))
            .and_then(emu_to_px)
            .unwrap_or(gh);
        (gx, gy, gw, gh, cx, cy, cw, ch)
    } else {
        (0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 1.0)
    };

    let sx = if cw > 0.1 && gw > 0.1 {
        parent_xf.scale_x * (gw / cw)
    } else {
        parent_xf.scale_x
    };
    let sy = if ch > 0.1 && gh > 0.1 {
        parent_xf.scale_y * (gh / ch)
    } else {
        parent_xf.scale_y
    };
    let child_xf = CanvasXform {
        offset_x: parent_xf.offset_x + gx * parent_xf.scale_x - cx * sx,
        offset_y: parent_xf.offset_y + gy * parent_xf.scale_y - cy * sy,
        scale_x: sx,
        scale_y: sy,
        z_index: parent_xf.z_index,
    };

    for child in wgp_node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "wsp" => render_wsp(child, None, child_xf, ctx, plain_accum, out),
            "wgp" => render_wgp(child, child_xf, ctx, plain_accum, out),
            "pic" => render_drawing_pic(child, child_xf, ctx, out),
            _ => {}
        }
    }
}

fn render_wpc(
    wpc_node: Node<'_, '_>,
    width_px: f64,
    height_px: f64,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out: &mut String,
) {
    let w = width_px.clamp(32.0, 2400.0);
    let h = height_px.clamp(32.0, 4800.0);

    let bg_css = child_named(wpc_node, "bg")
        .and_then(|bg| child_named(bg, "solidFill"))
        .and_then(|sf| resolve_drawingml_fill_color(sf, &ctx.styles.theme))
        .map(|hex| format!("background-color:{hex};"))
        .unwrap_or_default();

    let border_css = child_named(wpc_node, "whole")
        .and_then(|wh| child_named(wh, "ln"))
        .and_then(|ln| {
            if child_named(ln, "noFill").is_some() {
                None
            } else {
                let col = child_named(ln, "solidFill")
                    .and_then(|sf| resolve_drawingml_fill_color(sf, &ctx.styles.theme))?;
                let bw = attr_local(ln, "w")
                    .and_then(emu_to_px)
                    .unwrap_or(1.0)
                    .clamp(0.75, 6.0);
                Some(format!(
                    "border:{bw:.1}px solid {col};box-sizing:border-box;"
                ))
            }
        })
        .unwrap_or_default();

    let mut inner = String::new();
    let xf = CanvasXform::default();
    for child in wpc_node.children().filter(|n| n.is_element()) {
        match child.tag_name().name() {
            "wsp" => render_wsp(child, None, xf, ctx, plain_accum, &mut inner),
            "wgp" => render_wgp(child, xf, ctx, plain_accum, &mut inner),
            "pic" => render_drawing_pic(child, xf, ctx, &mut inner),
            _ => {}
        }
    }

    if !inner.is_empty() || !bg_css.is_empty() || !border_css.is_empty() {
        out.push_str(&format!(
            "<div class=\"ov-docx-canvas\" style=\"position:relative;width:{w:.1}px;height:{h:.1}px;{bg_css}{border_css}\">{inner}</div>"
        ));
    }
}

pub fn render_drawing_element(
    drawing_node: Node<'_, '_>,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out_has_anchor: &mut bool,
    out: &mut String,
) {
    let container = drawing_node
        .children()
        .find(|n| n.is_element() && matches!(n.tag_name().name(), "inline" | "anchor"));
    let is_anchor = container.is_some_and(|c| c.tag_name().name() == "anchor");

    let extent_px = drawing_node
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "extent")
        .map(|ext| {
            let w = attr_local(ext, "cx").and_then(emu_to_px).unwrap_or(120.0);
            let h = attr_local(ext, "cy").and_then(emu_to_px).unwrap_or(80.0);
            (w, h)
        });

    if let Some(wpc_node) = drawing_node
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "wpc")
    {
        let (w, h) = extent_px.unwrap_or((600.0, 800.0));
        render_wpc(wpc_node, w, h, ctx, plain_accum, out);
        return;
    }

    if let Some(wgp_node) = drawing_node
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "wgp")
    {
        let (w, h) = extent_px.unwrap_or((480.0, 320.0));
        let mut inner = String::new();
        render_wgp(
            wgp_node,
            CanvasXform::default(),
            ctx,
            plain_accum,
            &mut inner,
        );
        if !inner.is_empty() {
            out.push_str(&format!(
                "<div class=\"ov-docx-canvas\" style=\"position:relative;width:{:.1}px;height:{:.1}px\">{inner}</div>",
                w.clamp(16.0, 2400.0),
                h.clamp(16.0, 4800.0),
            ));
        }
        return;
    }

    if let Some(wsp_node) = drawing_node
        .descendants()
        .find(|n| n.is_element() && n.tag_name().name() == "wsp")
    {
        let (w, h) = extent_px.unwrap_or((120.0, 48.0));
        if is_anchor {
            if let Some(cont) = container {
                let px = child_named(cont, "positionH")
                    .and_then(|ph| child_named(ph, "posOffset"))
                    .and_then(|po| po.text())
                    .and_then(|t| emu_to_px(t.trim()))
                    .unwrap_or(0.0);
                let py = child_named(cont, "positionV")
                    .and_then(|pv| child_named(pv, "posOffset"))
                    .and_then(|po| po.text())
                    .and_then(|t| emu_to_px(t.trim()))
                    .unwrap_or(0.0);
                *out_has_anchor = true;
                render_wsp(
                    wsp_node,
                    Some((px, py, w, h)),
                    CanvasXform {
                        z_index: 2,
                        ..CanvasXform::default()
                    },
                    ctx,
                    plain_accum,
                    out,
                );
                return;
            }
        }
        let mut inner = String::new();
        render_wsp(
            wsp_node,
            Some((0.0, 0.0, w, h)),
            CanvasXform::default(),
            ctx,
            plain_accum,
            &mut inner,
        );
        if !inner.is_empty() {
            out.push_str(&format!(
                "<span class=\"ov-docx-inline-shape\" style=\"display:inline-block;position:relative;width:{w:.1}px;height:{h:.1}px;vertical-align:middle\">{inner}</span>"
            ));
        }
        return;
    }

    // Fallback: inline or anchored raster image
    let width_px = extent_px.map(|(w, _)| w.round().clamp(16.0, 1600.0) as u32);
    for desc in drawing_node.descendants().filter(|n| n.is_element()) {
        if desc.tag_name().name() == "blip" {
            if let Some(embed_id) = attr_local(desc, "embed") {
                if let Some(target) = ctx.rels_map.get(embed_id) {
                    if !target.starts_with("external:") {
                        let media_id = format!("img_{embed_id}");
                        ctx.used_media_ids.insert(media_id.clone(), target.clone());
                        let width_attr = width_px
                            .map(|w| format!(" width=\"{w}\""))
                            .unwrap_or_default();
                        out.push_str(&format!(
                            "<img data-ov-media=\"{}\"{width_attr} alt=\"\"/>",
                            escape_html_text(&media_id)
                        ));
                    }
                }
            }
        }
    }
}

pub fn render_pict_fallback(
    pict_node: Node<'_, '_>,
    ctx: &mut DocxRenderCtx<'_>,
    plain_accum: &mut String,
    out: &mut String,
) {
    // VML raster imagedata fallback
    for desc in pict_node.descendants().filter(|n| n.is_element()) {
        if desc.tag_name().name() == "imagedata" {
            if let Some(embed_id) = attr_local(desc, "id").or_else(|| attr_local(desc, "relid")) {
                if let Some(target) = ctx.rels_map.get(embed_id) {
                    if !target.starts_with("external:") {
                        let media_id = format!("img_{embed_id}");
                        ctx.used_media_ids.insert(media_id.clone(), target.clone());
                        out.push_str(&format!(
                            "<img data-ov-media=\"{}\" alt=\"\"/>",
                            escape_html_text(&media_id)
                        ));
                    }
                }
            }
        }
    }

    // Legacy VML textboxes if no DrawingML Choice existed
    for tc in pict_node
        .descendants()
        .filter(|n| n.is_element() && n.tag_name().name() == "txbxContent")
    {
        let prev_emit_empty = ctx.emit_empty_paragraphs;
        ctx.emit_empty_paragraphs = false;
        let mut list_stack = ListStack::default();
        let mut dummy_outline = Vec::new();
        for child in tc.children().filter(|n| n.is_element()) {
            if child.tag_name().name() == "p" {
                render_paragraph_in_ctx(child, &mut list_stack, &mut dummy_outline, ctx, out);
            } else if child.tag_name().name() == "tbl" {
                list_stack.close_all(out);
                render_table(child, ctx, out);
            }
        }
        list_stack.close_all(out);
        ctx.emit_empty_paragraphs = prev_emit_empty;
        for t in tc
            .descendants()
            .filter(|n| n.is_element() && n.tag_name().name() == "t")
        {
            if let Some(txt) = t.text() {
                plain_accum.push_str(txt);
            }
        }
    }
}

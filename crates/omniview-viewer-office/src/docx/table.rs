use crate::docx::numbering::ListStack;
use crate::docx::styles::{
    attr_local, child_named, resolve_docx_color, resolve_docx_fill, StyleRegistry, ThemeData,
};
use crate::docx::{render_paragraph_in_ctx, DocxRenderCtx};
use roxmltree::Node;

struct TableCellEntry<'a> {
    node: Node<'a, 'a>,
    col_start: usize,
    colspan: usize,
    rowspan: usize,
    is_vmerge_cont: bool,
    is_header: bool,
    style_attr: String,
}

pub fn render_table(tbl_node: Node<'_, '_>, ctx: &mut DocxRenderCtx<'_>, out: &mut String) {
    let mut grid_cols: Vec<f64> = Vec::new();
    if let Some(tbl_grid) = child_named(tbl_node, "tblGrid") {
        for gc in tbl_grid
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "gridCol")
        {
            if let Some(w) = attr_local(gc, "w").and_then(|s| s.parse::<f64>().ok()) {
                if w > 0.0 {
                    grid_cols.push(w);
                }
            }
        }
    }

    let tbl_pr = child_named(tbl_node, "tblPr");
    let borderless = tbl_pr.is_some_and(is_table_borderless);
    let table_class = if borderless {
        " class=\"ov-docx-tbl ov-docx-tbl-borderless\""
    } else {
        " class=\"ov-docx-tbl\""
    };

    out.push_str(&format!(
        "<table{table_class}{}>",
        if grid_cols.is_empty() {
            ""
        } else {
            " style=\"table-layout:fixed\""
        }
    ));

    if !grid_cols.is_empty() {
        let total: f64 = grid_cols.iter().sum();
        if total > 0.0 {
            out.push_str("<colgroup>");
            for w in &grid_cols {
                let pct = (w / total) * 100.0;
                out.push_str(&format!("<col style=\"width:{pct:.2}%\"/>"));
            }
            out.push_str("</colgroup>");
        }
    }

    let row_nodes: Vec<Node<'_, '_>> = tbl_node
        .children()
        .filter(|n| n.is_element() && n.tag_name().name() == "tr")
        .collect();

    // Pass 1: build grid cell matrix and compute rowspan from w:vMerge.
    let mut rows: Vec<Vec<TableCellEntry<'_>>> = Vec::with_capacity(row_nodes.len());
    for row_node in row_nodes {
        let is_header = child_named(row_node, "trPr")
            .and_then(|trpr| child_named(trpr, "tblHeader"))
            .is_some();
        let mut cells = Vec::new();
        let mut col_cursor: usize = 0;

        for tc in row_node
            .children()
            .filter(|n| n.is_element() && n.tag_name().name() == "tc")
        {
            let tc_pr = child_named(tc, "tcPr");
            let colspan = tc_pr
                .and_then(|p| child_named(p, "gridSpan"))
                .and_then(|g| attr_local(g, "val"))
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .clamp(1, 64);

            let vmerge_state = tc_pr
                .and_then(|p| child_named(p, "vMerge"))
                .map(|vm| attr_local(vm, "val").is_some_and(|v| v.eq_ignore_ascii_case("restart")));
            let is_vmerge_cont = matches!(vmerge_state, Some(false));
            let style_attr = build_cell_style(tc_pr, ctx.styles);

            cells.push(TableCellEntry {
                node: tc,
                col_start: col_cursor,
                colspan,
                rowspan: 1,
                is_vmerge_cont,
                is_header,
                style_attr,
            });
            col_cursor += colspan;
        }
        rows.push(cells);
    }

    // Resolve rowspan downward for cells above consecutive `is_vmerge_cont` cells.
    let row_len = rows.len();
    for r in 0..row_len {
        for c_idx in 0..rows[r].len() {
            if rows[r][c_idx].is_vmerge_cont {
                continue;
            }
            let target_col = rows[r][c_idx].col_start;
            let mut span = 1;
            for next_row in rows.iter().skip(r + 1) {
                let Some(matching) = next_row.iter().find(|cell| cell.col_start == target_col)
                else {
                    break;
                };
                if matching.is_vmerge_cont {
                    span += 1;
                } else {
                    break;
                }
            }
            rows[r][c_idx].rowspan = span;
        }
    }

    // Pass 2: emit <thead> for leading header rows and <tbody> for remaining rows.
    let header_end = rows
        .iter()
        .take_while(|row| row.iter().any(|c| c.is_header))
        .count();

    if header_end > 0 {
        out.push_str("<thead>");
        for row in &rows[..header_end] {
            emit_table_row(row, true, ctx, out);
        }
        out.push_str("</thead>");
    }

    out.push_str("<tbody>");
    for row in &rows[header_end..] {
        emit_table_row(row, false, ctx, out);
    }
    out.push_str("</tbody></table>");
}

fn emit_table_row(
    cells: &[TableCellEntry<'_>],
    as_th: bool,
    ctx: &mut DocxRenderCtx<'_>,
    out: &mut String,
) {
    out.push_str("<tr>");
    let tag = if as_th { "th" } else { "td" };
    for cell in cells {
        if cell.is_vmerge_cont {
            continue;
        }
        out.push('<');
        out.push_str(tag);
        if cell.colspan > 1 {
            out.push_str(&format!(" colspan=\"{}\"", cell.colspan));
        }
        if cell.rowspan > 1 {
            out.push_str(&format!(" rowspan=\"{}\"", cell.rowspan));
        }
        if !cell.style_attr.is_empty() {
            out.push_str(&format!(" style=\"{}\"", cell.style_attr));
        }
        out.push('>');

        let mut list_stack = ListStack::default();
        let mut dummy_outline = Vec::new();
        for child in cell.node.children().filter(|n| n.is_element()) {
            match child.tag_name().name() {
                "p" => {
                    render_paragraph_in_ctx(child, &mut list_stack, &mut dummy_outline, ctx, out)
                }
                "tbl" => {
                    list_stack.close_all(out);
                    render_table(child, ctx, out);
                }
                "sdt" => {
                    if let Some(content) = child_named(child, "sdtContent") {
                        for inner in content.children().filter(|n| n.is_element()) {
                            if inner.tag_name().name() == "p" {
                                render_paragraph_in_ctx(
                                    inner,
                                    &mut list_stack,
                                    &mut dummy_outline,
                                    ctx,
                                    out,
                                );
                            } else if inner.tag_name().name() == "tbl" {
                                list_stack.close_all(out);
                                render_table(inner, ctx, out);
                            }
                        }
                    }
                }
                _ => {}
            }
        }
        list_stack.close_all(out);

        out.push_str("</");
        out.push_str(tag);
        out.push('>');
    }
    out.push_str("</tr>");
}

fn is_table_borderless(tbl_pr: Node<'_, '_>) -> bool {
    let Some(borders) = child_named(tbl_pr, "tblBorders") else {
        return false;
    };
    let sides = ["top", "bottom", "left", "right", "insideH", "insideV"];
    let mut saw_any = false;
    for side in sides {
        if let Some(el) = child_named(borders, side) {
            saw_any = true;
            let val = attr_local(el, "val").unwrap_or("single");
            if !matches!(val, "none" | "nil") {
                return false;
            }
        }
    }
    saw_any
}

fn build_cell_style(tc_pr: Option<Node<'_, '_>>, styles: &StyleRegistry) -> String {
    let Some(pr) = tc_pr else {
        return String::new();
    };
    let mut parts = Vec::new();
    if let Some(shd) = child_named(pr, "shd") {
        if let Some(bg) = resolve_docx_fill(shd, &styles.theme) {
            parts.push(format!("background-color:{bg}"));
        }
    }
    if let Some(va) = child_named(pr, "vAlign").and_then(|n| attr_local(n, "val")) {
        let css_va = match va {
            "center" => Some("middle"),
            "bottom" => Some("bottom"),
            "top" => Some("top"),
            _ => None,
        };
        if let Some(v) = css_va {
            parts.push(format!("vertical-align:{v}"));
        }
    }
    if let Some(borders) = child_named(pr, "tcBorders") {
        append_cell_borders(borders, &styles.theme, &mut parts);
    }
    parts.join(";")
}

fn append_cell_borders(borders: Node<'_, '_>, theme: &ThemeData, parts: &mut Vec<String>) {
    for (xml_side, css_prop) in [
        ("top", "border-top"),
        ("bottom", "border-bottom"),
        ("left", "border-left"),
        ("right", "border-right"),
    ] {
        if let Some(el) = child_named(borders, xml_side) {
            let val = attr_local(el, "val").unwrap_or("");
            if matches!(val, "none" | "nil") {
                parts.push(format!("{css_prop}:none"));
            } else if !val.is_empty() {
                let color = resolve_docx_color(el, theme).unwrap_or_else(|| "#9CA3AF".into());
                let sz = attr_local(el, "sz")
                    .and_then(|s| s.parse::<f32>().ok())
                    .unwrap_or(4.0);
                let px = (sz / 8.0).clamp(1.0, 4.0);
                parts.push(format!("{css_prop}:{px:.1}px solid {color}"));
            }
        }
    }
}

use omniview_core::{AppError, CancelToken};
use serde::Serialize;

#[derive(Debug, Clone)]
pub struct PrintRasterPage {
    pub width: u32,
    pub height: u32,
    pub bgra: Vec<u8>,
}

/// Standard PDF permission flag bit 2 (0x0004): printing allowed.
pub const PDF_PERM_PRINT_BIT: u32 = 0x0004;

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
pub struct PdfPrintResult {
    pub printed: bool,
    pub pages_printed: u32,
    pub restricted: bool,
}

/// Checks whether an encrypted PDF restricts printing per ISO 32000-1 Table 22.
pub fn is_print_restricted(encrypted: bool, permissions: u32) -> bool {
    encrypted && (permissions & PDF_PERM_PRINT_BIT) == 0
}

/// Computes an aspect-ratio-preserving centered destination rectangle inside `(dst_w, dst_h)`.
pub fn compute_fit_rect(src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> (i32, i32, i32, i32) {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return (0, 0, dst_w as i32, dst_h as i32);
    }
    let scale_x = f64::from(dst_w) / f64::from(src_w);
    let scale_y = f64::from(dst_h) / f64::from(src_h);
    let scale = scale_x.min(scale_y);
    let out_w = (f64::from(src_w) * scale)
        .round()
        .clamp(1.0, f64::from(dst_w)) as i32;
    let out_h = (f64::from(src_h) * scale)
        .round()
        .clamp(1.0, f64::from(dst_h)) as i32;
    let x = ((dst_w as i32) - out_w) / 2;
    let y = ((dst_h as i32) - out_h) / 2;
    (x, y, out_w, out_h)
}

/// Returns true when a source page has opposite orientation to the printer paper and rotating 90° improves fit.
pub fn should_auto_rotate_for_paper(src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> bool {
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return false;
    }
    let long = u64::from(src_w.max(src_h));
    let short = u64::from(src_w.min(src_h));
    if long * 20 <= short * 21 {
        return false;
    }
    let dst_long = u64::from(dst_w.max(dst_h));
    let dst_short = u64::from(dst_w.min(dst_h));
    if dst_long * 20 <= dst_short * 21 {
        return false;
    }
    (src_w > src_h) != (dst_w > dst_h)
}

/// Rotates a top-down BGRA raster buffer 90 degrees clockwise.
pub fn rotate_bgra_90_cw(page: &PrintRasterPage) -> PrintRasterPage {
    let expected = (page.width as usize)
        .checked_mul(page.height as usize)
        .and_then(|px| px.checked_mul(4));
    if page.width == 0 || page.height == 0 || expected != Some(page.bgra.len()) {
        return page.clone();
    }
    let src_w = page.width as usize;
    let src_h = page.height as usize;
    let dst_w = src_h;
    let mut out = vec![0u8; page.bgra.len()];
    for y in 0..src_h {
        let dst_x = src_h - 1 - y;
        for x in 0..src_w {
            let src_off = (y * src_w + x) * 4;
            let dst_off = (x * dst_w + dst_x) * 4;
            out[dst_off..dst_off + 4].copy_from_slice(&page.bgra[src_off..src_off + 4]);
        }
    }
    PrintRasterPage {
        width: page.height,
        height: page.width,
        bgra: out,
    }
}

#[cfg(target_os = "windows")]
pub fn show_print_dialog_and_print<F>(
    doc_title: &str,
    page_count: u32,
    current_page_zero_based: u32,
    mut render_page: F,
) -> Result<PdfPrintResult, AppError>
where
    F: FnMut(u32, u32, &CancelToken) -> Result<PrintRasterPage, AppError>,
{
    if page_count == 0 {
        return Ok(PdfPrintResult {
            printed: false,
            pages_printed: 0,
            restricted: false,
        });
    }
    win32::print_via_native_dialog(
        doc_title,
        page_count,
        current_page_zero_based,
        &mut render_page,
    )
}

#[cfg(not(target_os = "windows"))]
pub fn show_print_dialog_and_print<F>(
    _doc_title: &str,
    _page_count: u32,
    _current_page_zero_based: u32,
    _render_page: F,
) -> Result<PdfPrintResult, AppError>
where
    F: FnMut(u32, u32, &CancelToken) -> Result<PrintRasterPage, AppError>,
{
    Err(AppError::internal(
        "native PDF printing is currently implemented on Windows desktop",
    ))
}

#[cfg(target_os = "windows")]
mod win32 {
    use super::{
        compute_fit_rect, rotate_bgra_90_cw, should_auto_rotate_for_paper, PdfPrintResult,
        PrintRasterPage,
    };
    use omniview_core::{AppError, CancelToken};
    use std::ffi::c_void;

    type Hwnd = *mut c_void;
    type Hdc = *mut c_void;
    type Hglobal = *mut c_void;
    type Hinstance = *mut c_void;

    const PD_ALLPAGES: u32 = 0x0000_0000;
    const PD_PAGENUMS: u32 = 0x0000_0002;
    const PD_NOSELECTION: u32 = 0x0000_0004;
    const PD_RETURNDC: u32 = 0x0000_0100;
    const PD_USEDEVMODECOPIESANDCOLLATE: u32 = 0x0004_0000;

    const HORZRES: i32 = 8;
    const VERTRES: i32 = 10;
    const DIB_RGB_COLORS: u32 = 0;
    const SRCCOPY: u32 = 0x00CC_0020;
    const HALFTONE: i32 = 4;

    #[repr(C)]
    struct PrintDlgW {
        l_struct_size: u32,
        hwnd_owner: Hwnd,
        h_dev_mode: Hglobal,
        h_dev_names: Hglobal,
        h_dc: Hdc,
        flags: u32,
        n_from_page: u16,
        n_to_page: u16,
        n_min_page: u16,
        n_max_page: u16,
        n_copies: u16,
        h_instance: Hinstance,
        l_cust_data: isize,
        lpfn_print_hook: *mut c_void,
        lpfn_setup_hook: *mut c_void,
        lp_print_template_name: *const u16,
        lp_setup_template_name: *const u16,
        h_print_template: Hglobal,
        h_setup_template: Hglobal,
    }

    #[repr(C)]
    struct DocInfoW {
        cb_size: i32,
        lpsz_doc_name: *const u16,
        lpsz_output: *const u16,
        lpsz_datatype: *const u16,
        fw_type: u32,
    }

    #[repr(C)]
    struct BitmapInfoHeader {
        bi_size: u32,
        bi_width: i32,
        bi_height: i32,
        bi_planes: u16,
        bi_bit_count: u16,
        bi_compression: u32,
        bi_size_image: u32,
        bi_x_pels_per_meter: i32,
        bi_y_pels_per_meter: i32,
        bi_clr_used: u32,
        bi_clr_important: u32,
    }

    #[link(name = "comdlg32")]
    extern "system" {
        fn PrintDlgW(lppd: *mut PrintDlgW) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        fn DeleteDC(hdc: Hdc) -> i32;
        fn GetDeviceCaps(hdc: Hdc, index: i32) -> i32;
        fn SetStretchBltMode(hdc: Hdc, mode: i32) -> i32;
        fn StartDocW(hdc: Hdc, lpdi: *const DocInfoW) -> i32;
        fn EndDoc(hdc: Hdc) -> i32;
        fn AbortDoc(hdc: Hdc) -> i32;
        fn StartPage(hdc: Hdc) -> i32;
        fn EndPage(hdc: Hdc) -> i32;
        fn StretchDIBits(
            hdc: Hdc,
            x_dest: i32,
            y_dest: i32,
            dest_width: i32,
            dest_height: i32,
            x_src: i32,
            y_src: i32,
            src_width: i32,
            src_height: i32,
            lp_bits: *const c_void,
            lpbmi: *const BitmapInfoHeader,
            i_usage: u32,
            rop: u32,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GlobalFree(hmem: Hglobal) -> Hglobal;
    }

    struct PrintDialogGuard {
        hdc: Hdc,
        h_dev_mode: Hglobal,
        h_dev_names: Hglobal,
    }

    impl Drop for PrintDialogGuard {
        fn drop(&mut self) {
            unsafe {
                if !self.hdc.is_null() {
                    DeleteDC(self.hdc);
                }
                if !self.h_dev_mode.is_null() {
                    GlobalFree(self.h_dev_mode);
                }
                if !self.h_dev_names.is_null() {
                    GlobalFree(self.h_dev_names);
                }
            }
        }
    }

    pub fn print_via_native_dialog<F>(
        doc_title: &str,
        page_count: u32,
        current_page_zero_based: u32,
        render_page: &mut F,
    ) -> Result<PdfPrintResult, AppError>
    where
        F: FnMut(u32, u32, &CancelToken) -> Result<PrintRasterPage, AppError>,
    {
        let max_page_u16 = page_count.min(u32::from(u16::MAX)) as u16;
        let cur_page_u16 = (current_page_zero_based + 1).clamp(1, u32::from(max_page_u16)) as u16;

        let mut pd = PrintDlgW {
            l_struct_size: std::mem::size_of::<PrintDlgW>() as u32,
            hwnd_owner: std::ptr::null_mut(),
            h_dev_mode: std::ptr::null_mut(),
            h_dev_names: std::ptr::null_mut(),
            h_dc: std::ptr::null_mut(),
            flags: PD_ALLPAGES | PD_RETURNDC | PD_NOSELECTION | PD_USEDEVMODECOPIESANDCOLLATE,
            n_from_page: cur_page_u16,
            n_to_page: cur_page_u16,
            n_min_page: 1,
            n_max_page: max_page_u16,
            n_copies: 1,
            h_instance: std::ptr::null_mut(),
            l_cust_data: 0,
            lpfn_print_hook: std::ptr::null_mut(),
            lpfn_setup_hook: std::ptr::null_mut(),
            lp_print_template_name: std::ptr::null(),
            lp_setup_template_name: std::ptr::null(),
            h_print_template: std::ptr::null_mut(),
            h_setup_template: std::ptr::null_mut(),
        };

        let accepted = unsafe { PrintDlgW(&mut pd) };
        let guard = PrintDialogGuard {
            hdc: pd.h_dc,
            h_dev_mode: pd.h_dev_mode,
            h_dev_names: pd.h_dev_names,
        };

        if accepted == 0 || guard.hdc.is_null() {
            return Ok(PdfPrintResult {
                printed: false,
                pages_printed: 0,
                restricted: false,
            });
        }

        let (start_idx, end_idx_inclusive) = if (pd.flags & PD_PAGENUMS) != 0 {
            let from = u32::from(pd.n_from_page).clamp(1, page_count);
            let to = u32::from(pd.n_to_page).clamp(from, page_count);
            (from - 1, to - 1)
        } else {
            (0, page_count - 1)
        };
        let copies = u32::from(pd.n_copies).max(1);

        let phys_w = unsafe { GetDeviceCaps(guard.hdc, HORZRES) }.max(1) as u32;
        let phys_h = unsafe { GetDeviceCaps(guard.hdc, VERTRES) }.max(1) as u32;
        // Clamp rasterization dimension to ~300 DPI (3200 px max) to avoid OOM on 1200 DPI drivers.
        let render_max_dim = phys_w.max(phys_h).clamp(600, 3200);

        let mut wide_title: Vec<u16> = doc_title.encode_utf16().collect();
        wide_title.push(0);
        let doc_info = DocInfoW {
            cb_size: std::mem::size_of::<DocInfoW>() as i32,
            lpsz_doc_name: wide_title.as_ptr(),
            lpsz_output: std::ptr::null(),
            lpsz_datatype: std::ptr::null(),
            fw_type: 0,
        };

        let job_id = unsafe { StartDocW(guard.hdc, &doc_info) };
        if job_id <= 0 {
            return Err(AppError::internal("Windows StartDocW failed"));
        }

        let cancel = CancelToken::new();
        let mut pages_printed: u32 = 0;

        for _copy in 0..copies {
            for p_idx in start_idx..=end_idx_inclusive {
                if cancel.is_cancelled() {
                    unsafe { AbortDoc(guard.hdc) };
                    return Err(AppError::internal("print cancelled"));
                }
                let mut rendered = match render_page(p_idx, render_max_dim, &cancel) {
                    Ok(r) => r,
                    Err(e) => {
                        unsafe { AbortDoc(guard.hdc) };
                        return Err(e);
                    }
                };
                if cancel.is_cancelled() {
                    unsafe { AbortDoc(guard.hdc) };
                    return Err(AppError::internal("print cancelled"));
                }
                if should_auto_rotate_for_paper(rendered.width, rendered.height, phys_w, phys_h) {
                    rendered = rotate_bgra_90_cw(&rendered);
                }
                if unsafe { StartPage(guard.hdc) } <= 0 {
                    unsafe { AbortDoc(guard.hdc) };
                    return Err(AppError::internal("Windows StartPage failed"));
                }

                let (dx, dy, dw, dh) =
                    compute_fit_rect(rendered.width, rendered.height, phys_w, phys_h);
                let bmi = BitmapInfoHeader {
                    bi_size: std::mem::size_of::<BitmapInfoHeader>() as u32,
                    bi_width: rendered.width as i32,
                    // Negative height = top-down DIB matching PDFium's top-down BGRA buffer directly
                    bi_height: -(rendered.height as i32),
                    bi_planes: 1,
                    bi_bit_count: 32,
                    bi_compression: 0, // BI_RGB
                    bi_size_image: rendered.bgra.len() as u32,
                    bi_x_pels_per_meter: 0,
                    bi_y_pels_per_meter: 0,
                    bi_clr_used: 0,
                    bi_clr_important: 0,
                };

                unsafe {
                    SetStretchBltMode(guard.hdc, HALFTONE);
                    StretchDIBits(
                        guard.hdc,
                        dx,
                        dy,
                        dw,
                        dh,
                        0,
                        0,
                        rendered.width as i32,
                        rendered.height as i32,
                        rendered.bgra.as_ptr().cast::<c_void>(),
                        &bmi,
                        DIB_RGB_COLORS,
                        SRCCOPY,
                    );
                }

                if unsafe { EndPage(guard.hdc) } <= 0 {
                    unsafe { AbortDoc(guard.hdc) };
                    return Err(AppError::internal("Windows EndPage failed"));
                }
                pages_printed += 1;
            }
        }

        if unsafe { EndDoc(guard.hdc) } <= 0 {
            return Err(AppError::internal("Windows EndDoc failed"));
        }

        Ok(PdfPrintResult {
            printed: true,
            pages_printed,
            restricted: false,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_pdf_print_permission_flag_and_fit_rect_geometry() {
        assert!(!is_print_restricted(false, 0));
        assert!(is_print_restricted(true, 0));
        assert!(!is_print_restricted(true, PDF_PERM_PRINT_BIT));
        assert!(!is_print_restricted(true, u32::MAX));

        // Portrait page into landscape printer area -> centered horizontally
        let (x, y, w, h) = compute_fit_rect(600, 800, 1600, 800);
        assert_eq!((x, y, w, h), (500, 0, 600, 800));

        // Landscape page into portrait printer area -> centered vertically
        let (x2, y2, w2, h2) = compute_fit_rect(800, 400, 800, 1200);
        assert_eq!((x2, y2, w2, h2), (0, 400, 800, 400));
    }

    #[test]
    fn detects_opposite_orientation_and_rotates_bgra_90_cw_cleanly() {
        assert!(should_auto_rotate_for_paper(1200, 800, 800, 1200));
        assert!(should_auto_rotate_for_paper(800, 1200, 1200, 800));
        assert!(!should_auto_rotate_for_paper(800, 1200, 800, 1200));
        assert!(!should_auto_rotate_for_paper(1000, 1000, 800, 1200));
        assert!(!should_auto_rotate_for_paper(0, 800, 800, 1200));

        // 2x3 image (pixels 1..=6 in row-major order) -> 3x2 rotated CW:
        // top row becomes [p(0,2)=5, p(0,1)=3, p(0,0)=1]
        // bottom row becomes [p(1,2)=6, p(1,1)=4, p(1,0)=2]
        let px = |id: u8| [id, id + 10, id + 20, 255];
        let mut bgra = Vec::new();
        for id in 1..=6 {
            bgra.extend_from_slice(&px(id));
        }
        let page = PrintRasterPage {
            width: 2,
            height: 3,
            bgra,
        };
        let rot1 = rotate_bgra_90_cw(&page);
        assert_eq!((rot1.width, rot1.height), (3, 2));
        let expected: Vec<u8> = [5, 3, 1, 6, 4, 2].into_iter().flat_map(px).collect();
        assert_eq!(rot1.bgra, expected);

        let rot4 = rotate_bgra_90_cw(&rotate_bgra_90_cw(&rotate_bgra_90_cw(&rot1)));
        assert_eq!((rot4.width, rot4.height), (page.width, page.height));
        assert_eq!(rot4.bgra, page.bgra);
    }
}

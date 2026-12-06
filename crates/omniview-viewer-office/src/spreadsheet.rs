use crate::{SheetMeta, SheetRangeResponse};
use calamine::{open_workbook_auto_from_rs, Data, Range, Reader, Sheets};
use omniview_core::{AppError, ReadSeek, ResourceHandle};
use std::collections::HashMap;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::sync::{Arc, Mutex};

pub struct ResourceReadSeek {
    handle: Arc<dyn ResourceHandle>,
    pos: u64,
    inner: Option<BufReader<Box<dyn ReadSeek + Send>>>,
}

impl ResourceReadSeek {
    fn new(handle: Arc<dyn ResourceHandle>) -> Self {
        Self {
            handle,
            pos: 0,
            inner: None,
        }
    }

    fn ensure_reader(&mut self) -> io::Result<&mut BufReader<Box<dyn ReadSeek + Send>>> {
        if self.inner.is_none() {
            let mut raw = self
                .handle
                .open_seekable_reader()
                .map_err(|e| io::Error::other(e.to_string()))?;
            if self.pos > 0 {
                raw.seek(SeekFrom::Start(self.pos))?;
            }
            self.inner = Some(BufReader::new(raw));
        }
        Ok(self.inner.as_mut().expect("reader initialized"))
    }
}

impl Clone for ResourceReadSeek {
    fn clone(&self) -> Self {
        Self {
            handle: Arc::clone(&self.handle),
            pos: self.pos,
            inner: None,
        }
    }
}

impl Read for ResourceReadSeek {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let reader = self.ensure_reader()?;
        let n = reader.read(buf)?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for ResourceReadSeek {
    fn seek(&mut self, pos: SeekFrom) -> io::Result<u64> {
        let reader = self.ensure_reader()?;
        let new_pos = reader.seek(pos)?;
        self.pos = new_pos;
        Ok(new_pos)
    }
}

struct WorkbookState {
    workbook: Sheets<ResourceReadSeek>,
    sheet_names: Vec<String>,
    cached_ranges: HashMap<usize, Range<Data>>,
}

pub struct SpreadsheetDoc {
    state: Mutex<WorkbookState>,
    initial_sheets: Vec<SheetMeta>,
}

impl SpreadsheetDoc {
    pub fn open(resource: Arc<dyn ResourceHandle>) -> Result<Self, AppError> {
        let mut workbook = open_workbook_auto_from_rs(ResourceReadSeek::new(resource))
            .map_err(|_| AppError::corrupted_document("failed to open spreadsheet workbook"))?;

        let sheet_names = workbook.sheet_names();
        if sheet_names.is_empty() {
            return Err(AppError::corrupted_document("workbook has no sheets"));
        }

        // Eagerly validate & measure sheet 0 so corrupted sheets fail before Recent Files entry.
        let mut cached_ranges = HashMap::new();
        let first_range = workbook
            .worksheet_range(&sheet_names[0])
            .map_err(|_| AppError::corrupted_document("failed to parse first worksheet"))?;
        let (first_rows, first_cols) = range_total_bounds(&first_range);
        cached_ranges.insert(0, first_range);

        let initial_sheets = sheet_names
            .iter()
            .enumerate()
            .map(|(idx, name)| {
                if idx == 0 {
                    SheetMeta {
                        index: 0,
                        name: name.clone(),
                        row_count: first_rows,
                        col_count: first_cols,
                    }
                } else {
                    SheetMeta {
                        index: idx,
                        name: name.clone(),
                        row_count: 0,
                        col_count: 0,
                    }
                }
            })
            .collect();

        Ok(Self {
            state: Mutex::new(WorkbookState {
                workbook,
                sheet_names,
                cached_ranges,
            }),
            initial_sheets,
        })
    }

    pub fn initial_sheets(&self) -> &[SheetMeta] {
        &self.initial_sheets
    }

    pub fn read_range(
        &self,
        sheet_index: usize,
        row_start: usize,
        row_count: usize,
        col_start: usize,
        col_count: usize,
    ) -> Result<SheetRangeResponse, AppError> {
        let mut guard = self
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let name = guard.sheet_names.get(sheet_index).cloned().ok_or_else(|| {
            AppError::internal(format!("sheet index {sheet_index} out of bounds"))
        })?;

        if !guard.cached_ranges.contains_key(&sheet_index) {
            let range = guard
                .workbook
                .worksheet_range(&name)
                .map_err(|_| AppError::corrupted_document("failed to parse worksheet"))?;
            guard.cached_ranges.insert(sheet_index, range);
        }

        let range = guard
            .cached_ranges
            .get(&sheet_index)
            .ok_or_else(|| AppError::internal("missing cached sheet"))?;

        let (total_rows, total_cols) = range_total_bounds(range);
        let row_end = (row_start.saturating_add(row_count)).min(total_rows);
        let col_end = (col_start.saturating_add(col_count)).min(total_cols);

        let mut rows = Vec::with_capacity(row_end.saturating_sub(row_start));
        for r in row_start..row_end {
            let mut row_cells = Vec::with_capacity(col_end.saturating_sub(col_start));
            for c in col_start..col_end {
                let text = match range.get_value((r as u32, c as u32)) {
                    Some(cell) => format_cell(cell),
                    None => String::new(),
                };
                row_cells.push(text);
            }
            rows.push(row_cells);
        }

        Ok(SheetRangeResponse {
            sheet_index,
            sheet_name: name,
            total_rows,
            total_cols,
            row_start,
            col_start,
            rows,
        })
    }
}

fn range_total_bounds(range: &Range<Data>) -> (usize, usize) {
    match range.end() {
        Some((end_r, end_c)) => ((end_r as usize) + 1, (end_c as usize) + 1),
        None => range.get_size(),
    }
}

fn format_cell(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(v) => v.to_string(),
        Data::Float(v) => {
            if (v.fract()).abs() < 1e-12 && *v >= (i64::MIN as f64) && *v <= (i64::MAX as f64) {
                format!("{}", *v as i64)
            } else {
                format!("{v}")
            }
        }
        Data::Bool(b) => if *b { "TRUE" } else { "FALSE" }.to_string(),
        Data::DateTime(dt) => format_excel_serial_date(dt.as_f64()),
        Data::DateTimeIso(s) | Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("#{e:?}"),
    }
}

/// Pure-Rust Excel serial date conversion (serial 0 = 1899-12-30, handling Excel 1900 leap quirk).
fn format_excel_serial_date(serial: f64) -> String {
    if !serial.is_finite() || serial < 0.0 {
        return format!("{serial}");
    }
    let whole_days = serial.floor() as i64;
    let frac = serial - (whole_days as f64);

    // Days since 1970-01-01: 1899-12-30 + whole_days -> unix epoch days = whole_days - 25569
    let epoch_days = whole_days - 25569;
    let (year, month, day) = civil_from_days(epoch_days);

    let secs = (frac * 86400.0).round() as u32;
    if secs == 0 {
        format!("{year:04}-{month:02}-{day:02}")
    } else {
        let h = (secs / 3600) % 24;
        let m = (secs % 3600) / 60;
        let s = secs % 60;
        format!("{year:04}-{month:02}-{day:02} {h:02}:{m:02}:{s:02}")
    }
}

/// Howard Hinnant's civil-from-days algorithm (inverse of Euclidean affine calendar).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

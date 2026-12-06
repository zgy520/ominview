use crate::encoding::{decode_bytes, decode_bytes_cow, resolve_encoding};
use crate::filter::{CompiledFilter, FilterCombineMode};
use crate::index::{is_utf16_encoding, LargeTextStorage, SPARSE_STRIDE};
use omniview_core::{
    AnchorCoordinate, AppError, CancelToken, EngineEvent, EventSink, ResourceHandle,
};
use std::io::{Read, SeekFrom};

const SEARCH_CHUNK_BYTES: usize = 256 * 1024;
const MAX_LINE_SCAN_BYTES: usize = 64 * 1024;
const BATCH_SIZE: usize = 50;
const MAX_SEARCH_HITS: usize = 10_000;

struct MatchNavigator {
    from_line: u64,
    backward: bool,
    first_hit: Option<u64>,
    after_hit: Option<u64>,
    last_before: Option<u64>,
    last_hit: Option<u64>,
}

impl MatchNavigator {
    fn new(from_line: u64, backward: bool) -> Self {
        Self {
            from_line,
            backward,
            first_hit: None,
            after_hit: None,
            last_before: None,
            last_hit: None,
        }
    }

    fn record(&mut self, line_no: u64) -> bool {
        if self.backward {
            if line_no < self.from_line {
                self.last_before = Some(line_no);
            }
            self.last_hit = Some(line_no);
            false
        } else {
            if self.first_hit.is_none() {
                self.first_hit = Some(line_no);
            }
            if line_no > self.from_line && self.after_hit.is_none() {
                self.after_hit = Some(line_no);
                return true; // early stop once next match after `from_line` is found
            }
            false
        }
    }

    fn finish(self) -> Option<u64> {
        if self.backward {
            self.last_before.or(self.last_hit)
        } else {
            self.after_hit.or(self.first_hit)
        }
    }
}

pub fn find_next_small(
    raw_bytes: &[u8],
    encoding: &str,
    query: &str,
    from_line: u64,
    backward: bool,
    case_sensitive: bool,
) -> Result<Option<u64>, AppError> {
    if query.is_empty() {
        return Ok(None);
    }
    let compiled = CompiledFilter::compile_search(query, "", case_sensitive, false)?;
    let text = decode_bytes(raw_bytes, encoding, true);
    let mut nav = MatchNavigator::new(from_line, backward);

    for (idx, line) in text.split('\n').enumerate() {
        let clean = line.strip_suffix('\r').unwrap_or(line);
        let (matched, _) = compiled.line_matches(clean);
        if matched && nav.record(idx as u64) {
            break;
        }
    }
    Ok(nav.finish())
}

struct RangeScanSpec {
    start_offset: u64,
    end_offset: u64,
    file_size: u64,
    start_line: u64,
    want_last: bool,
    stop_before_line: Option<u64>,
}

fn scan_range_for_match(
    handle: &dyn ResourceHandle,
    encoding: &str,
    compiled: &CompiledFilter,
    spec: RangeScanSpec,
) -> Result<Option<u64>, AppError> {
    let RangeScanSpec {
        start_offset,
        end_offset,
        file_size,
        start_line,
        want_last,
        stop_before_line,
    } = spec;
    if start_offset >= end_offset {
        return Ok(None);
    }
    let resolved_enc = resolve_encoding(encoding);
    let mut reader = handle.open_seekable_reader()?;
    reader
        .seek(SeekFrom::Start(start_offset))
        .map_err(|e| AppError::internal(format!("find_next seek: {e}")))?;

    let mut buf = vec![0u8; SEARCH_CHUNK_BYTES];
    let mut carry: Vec<u8> = Vec::new();
    let mut pos = start_offset;
    let mut line_counter = start_line;
    let mut last_hit: Option<u64> = None;

    while pos < end_offset {
        if let Some(limit) = stop_before_line {
            if line_counter >= limit {
                break;
            }
        }
        let max_read = ((end_offset - pos) as usize).min(buf.len());
        let n = reader
            .read(&mut buf[..max_read])
            .map_err(|e| AppError::internal(format!("find_next range read: {e}")))?;
        if n == 0 {
            break;
        }
        pos += n as u64;
        let chunk = &buf[..n];
        let mut cursor = 0usize;
        let mut done = false;

        while let Some(rel) = memchr::memchr(b'\n', &chunk[cursor..]) {
            if let Some(limit) = stop_before_line {
                if line_counter >= limit {
                    done = true;
                    break;
                }
            }
            let nl_pos = cursor + rel;
            let matched = if carry.is_empty() {
                let slice = strip_cr(&chunk[cursor..nl_pos]);
                let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
                compiled.line_matches(decoded.as_ref()).0
            } else {
                let space_left = MAX_LINE_SCAN_BYTES.saturating_sub(carry.len());
                let take = (nl_pos - cursor).min(space_left);
                carry.extend_from_slice(&chunk[cursor..cursor + take]);
                let slice = strip_cr(&carry);
                let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
                let ok = compiled.line_matches(decoded.as_ref()).0;
                carry.clear();
                ok
            };

            if matched {
                if !want_last {
                    return Ok(Some(line_counter));
                }
                last_hit = Some(line_counter);
            }
            line_counter += 1;
            cursor = nl_pos + 1;
        }
        if done {
            break;
        }

        if cursor < chunk.len() && carry.len() < MAX_LINE_SCAN_BYTES {
            let space_left = MAX_LINE_SCAN_BYTES - carry.len();
            let take = (chunk.len() - cursor).min(space_left);
            carry.extend_from_slice(&chunk[cursor..cursor + take]);
        }
    }

    if !carry.is_empty() && end_offset >= file_size {
        let within_limit = stop_before_line.is_none_or(|limit| line_counter < limit);
        if within_limit {
            let slice = strip_cr(&carry);
            let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
            if compiled.line_matches(decoded.as_ref()).0 {
                if !want_last {
                    return Ok(Some(line_counter));
                }
                last_hit = Some(line_counter);
            }
        }
    }

    Ok(last_hit)
}

fn find_next_large_utf16(
    handle: &dyn ResourceHandle,
    encoding: &str,
    compiled: &CompiledFilter,
    from_line: u64,
    backward: bool,
) -> Result<Option<u64>, AppError> {
    let resolved_enc = resolve_encoding(encoding);
    let is_be = encoding.eq_ignore_ascii_case("UTF-16BE");
    let mut reader = handle.open_reader()?;
    let mut buf = vec![0u8; SEARCH_CHUNK_BYTES];
    let mut carry: Vec<u8> = Vec::new();
    let mut pending_byte: Option<u8> = None;
    let mut line_counter = 0u64;
    let mut nav = MatchNavigator::new(from_line, backward);

    loop {
        let start_idx = if let Some(b) = pending_byte.take() {
            buf[0] = b;
            1
        } else {
            0
        };
        let n = reader
            .read(&mut buf[start_idx..])
            .map_err(|e| AppError::internal(format!("find_next utf16 stream: {e}")))?;
        let total = start_idx + n;
        if n == 0 {
            if total > 0 && carry.len() < MAX_LINE_SCAN_BYTES {
                carry.extend_from_slice(&buf[..total]);
            }
            if !carry.is_empty() {
                let decoded = decode_bytes_cow(&carry, resolved_enc, line_counter == 0);
                let clean = decoded
                    .as_ref()
                    .strip_suffix('\r')
                    .unwrap_or(decoded.as_ref());
                if compiled.line_matches(clean).0 {
                    let _ = nav.record(line_counter);
                }
            }
            break;
        }

        let even_len = total & !1;
        if total > even_len {
            pending_byte = Some(buf[even_len]);
        }
        let chunk = &buf[..even_len];
        let mut cursor = 0usize;
        let mut i = 0usize;
        let mut stop_early = false;
        while i + 1 < chunk.len() {
            let is_nl = if is_be {
                chunk[i] == 0 && chunk[i + 1] == b'\n'
            } else {
                chunk[i] == b'\n' && chunk[i + 1] == 0
            };
            if is_nl {
                let matched = if carry.is_empty() {
                    let decoded =
                        decode_bytes_cow(&chunk[cursor..i], resolved_enc, line_counter == 0);
                    let clean = decoded
                        .as_ref()
                        .strip_suffix('\r')
                        .unwrap_or(decoded.as_ref());
                    compiled.line_matches(clean).0
                } else {
                    let space_left = MAX_LINE_SCAN_BYTES.saturating_sub(carry.len());
                    let take = (i - cursor).min(space_left);
                    carry.extend_from_slice(&chunk[cursor..cursor + take]);
                    let decoded = decode_bytes_cow(&carry, resolved_enc, line_counter == 0);
                    let clean = decoded
                        .as_ref()
                        .strip_suffix('\r')
                        .unwrap_or(decoded.as_ref());
                    let ok = compiled.line_matches(clean).0;
                    carry.clear();
                    ok
                };
                if matched && nav.record(line_counter) {
                    stop_early = true;
                    break;
                }
                line_counter += 1;
                cursor = i + 2;
            }
            i += 2;
        }
        if stop_early {
            break;
        }
        if cursor < chunk.len() && carry.len() < MAX_LINE_SCAN_BYTES {
            let space_left = MAX_LINE_SCAN_BYTES - carry.len();
            let take = (chunk.len() - cursor).min(space_left);
            carry.extend_from_slice(&chunk[cursor..cursor + take]);
        }
    }

    Ok(nav.finish())
}

/// Sparse-indexed, zero-alloc next/previous occurrence jump for large files.
/// Avoids re-scanning from byte 0 on forward/backward jumps whenever checkpoints cover `from_line`.
pub fn find_next_large_indexed(
    large: &LargeTextStorage,
    query: &str,
    from_line: u64,
    backward: bool,
    case_sensitive: bool,
) -> Result<Option<u64>, AppError> {
    if query.is_empty() {
        return Ok(None);
    }
    let (checkpoints, total_lines, complete, encoding) = large.snapshot_checkpoints();
    let compiled = CompiledFilter::compile_search(query, "", case_sensitive, false)?;
    let handle = large.handle().as_ref();

    if is_utf16_encoding(&encoding) {
        return find_next_large_utf16(handle, &encoding, &compiled, from_line, backward);
    }

    let file_size = large.file_size();
    if file_size == 0 || total_lines == 0 {
        return Ok(None);
    }

    if !backward {
        let start_line = from_line.saturating_add(1);
        if start_line < total_lines {
            let start_offset = large.line_start_offset(start_line)?;
            if let Some(hit) = scan_range_for_match(
                handle,
                &encoding,
                &compiled,
                RangeScanSpec {
                    start_offset,
                    end_offset: file_size,
                    file_size,
                    start_line,
                    want_last: false,
                    stop_before_line: None,
                },
            )? {
                return Ok(Some(hit));
            }
            return scan_range_for_match(
                handle,
                &encoding,
                &compiled,
                RangeScanSpec {
                    start_offset: 0,
                    end_offset: start_offset,
                    file_size,
                    start_line: 0,
                    want_last: false,
                    stop_before_line: Some(start_line),
                },
            );
        }
        if complete {
            return scan_range_for_match(
                handle,
                &encoding,
                &compiled,
                RangeScanSpec {
                    start_offset: 0,
                    end_offset: file_size,
                    file_size,
                    start_line: 0,
                    want_last: false,
                    stop_before_line: None,
                },
            );
        }
        return find_next_large(handle, &encoding, query, from_line, false, case_sensitive);
    }

    // Backward jump: walk sparse checkpoint segments in reverse order (O(distance) I/O).
    if !checkpoints.is_empty() && from_line <= total_lines {
        if from_line > 0 {
            let max_cp =
                ((from_line.saturating_sub(1) as usize) / SPARSE_STRIDE).min(checkpoints.len() - 1);
            for cp_idx in (0..=max_cp).rev() {
                let seg_start = checkpoints[cp_idx];
                let seg_end = checkpoints.get(cp_idx + 1).copied().unwrap_or(file_size);
                let seg_start_line = (cp_idx * SPARSE_STRIDE) as u64;
                if let Some(hit) = scan_range_for_match(
                    handle,
                    &encoding,
                    &compiled,
                    RangeScanSpec {
                        start_offset: seg_start,
                        end_offset: seg_end,
                        file_size,
                        start_line: seg_start_line,
                        want_last: true,
                        stop_before_line: Some(from_line),
                    },
                )? {
                    return Ok(Some(hit));
                }
            }
        }

        // Wrap around from EOF down to `from_line` when complete.
        if complete {
            let min_cp = ((from_line as usize) / SPARSE_STRIDE).min(checkpoints.len() - 1);
            for cp_idx in (min_cp..checkpoints.len()).rev() {
                let seg_start = checkpoints[cp_idx];
                let seg_end = checkpoints.get(cp_idx + 1).copied().unwrap_or(file_size);
                let seg_start_line = (cp_idx * SPARSE_STRIDE) as u64;
                if let Some(hit) = scan_range_for_match(
                    handle,
                    &encoding,
                    &compiled,
                    RangeScanSpec {
                        start_offset: seg_start,
                        end_offset: seg_end,
                        file_size,
                        start_line: seg_start_line,
                        want_last: true,
                        stop_before_line: None,
                    },
                )? {
                    if hit >= from_line {
                        return Ok(Some(hit));
                    }
                }
            }
            return Ok(None);
        }
    }

    find_next_large(handle, &encoding, query, from_line, true, case_sensitive)
}

pub fn find_next_large(
    handle: &dyn ResourceHandle,
    encoding: &str,
    query: &str,
    from_line: u64,
    backward: bool,
    case_sensitive: bool,
) -> Result<Option<u64>, AppError> {
    if query.is_empty() {
        return Ok(None);
    }
    let compiled = CompiledFilter::compile_search(query, "", case_sensitive, false)?;
    if is_utf16_encoding(encoding) {
        return find_next_large_utf16(handle, encoding, &compiled, from_line, backward);
    }

    let resolved_enc = resolve_encoding(encoding);
    let mut reader = handle.open_reader()?;
    let mut buf = vec![0u8; SEARCH_CHUNK_BYTES];
    let mut carry: Vec<u8> = Vec::new();
    let mut line_counter = 0u64;
    let mut nav = MatchNavigator::new(from_line, backward);

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::internal(format!("find_next stream read: {e}")))?;
        if n == 0 {
            if !carry.is_empty() {
                let slice = strip_cr(&carry);
                let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
                let (matched, _) = compiled.line_matches(decoded.as_ref());
                if matched {
                    let _ = nav.record(line_counter);
                }
            }
            break;
        }

        let chunk = &buf[..n];
        let mut cursor = 0usize;
        let mut stop_early = false;
        while let Some(rel) = memchr::memchr(b'\n', &chunk[cursor..]) {
            let nl_pos = cursor + rel;
            let matched = if carry.is_empty() {
                let slice = strip_cr(&chunk[cursor..nl_pos]);
                let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
                compiled.line_matches(decoded.as_ref()).0
            } else {
                let space_left = MAX_LINE_SCAN_BYTES.saturating_sub(carry.len());
                let take = (nl_pos - cursor).min(space_left);
                carry.extend_from_slice(&chunk[cursor..cursor + take]);
                let slice = strip_cr(&carry);
                let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
                let ok = compiled.line_matches(decoded.as_ref()).0;
                carry.clear();
                ok
            };

            if matched && nav.record(line_counter) {
                stop_early = true;
                break;
            }
            line_counter += 1;
            cursor = nl_pos + 1;
        }
        if stop_early {
            break;
        }

        if cursor < chunk.len() && carry.len() < MAX_LINE_SCAN_BYTES {
            let space_left = MAX_LINE_SCAN_BYTES - carry.len();
            let take = (chunk.len() - cursor).min(space_left);
            carry.extend_from_slice(&chunk[cursor..cursor + take]);
        }
    }

    Ok(nav.finish())
}

pub struct SearchParams<'a> {
    pub encoding: &'a str,
    pub query: &'a str,
    pub include_terms: &'a [String],
    pub exclude: &'a str,
    pub exclude_terms: &'a [String],
    pub include_mode: FilterCombineMode,
    pub case_sensitive: bool,
    pub use_regex: bool,
    pub doc_id: u64,
    pub request_id: u64,
}

/// Runs streaming substring/regex search across raw bytes/decoded text, emitting batches via `EventSink`.
pub fn search_small_buffer(
    raw_bytes: &[u8],
    params: &SearchParams<'_>,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> Result<usize, AppError> {
    if params.query.is_empty() && params.include_terms.iter().all(|s| s.trim().is_empty()) {
        return Ok(0);
    }
    let compiled = CompiledFilter::compile_search_multi(
        params.query,
        params.include_terms,
        params.exclude,
        params.exclude_terms,
        params.include_mode,
        params.case_sensitive,
        params.use_regex,
    )?;

    let text = decode_bytes(raw_bytes, params.encoding, true);
    let mut batch = Vec::with_capacity(BATCH_SIZE);
    let mut total_hits = 0usize;
    let mut byte_acc = 0u64;

    for (idx, line) in text.split('\n').enumerate() {
        if cancel.is_cancelled() || total_hits >= MAX_SEARCH_HITS {
            break;
        }
        let clean = line.strip_suffix('\r').unwrap_or(line);
        for (start, end) in compiled.find_line_hits(clean) {
            batch.push(AnchorCoordinate::TextByteRange {
                start_byte: byte_acc + start as u64,
                end_byte: byte_acc + end as u64,
                line_hint: Some(idx as u64),
            });
            total_hits += 1;
            if batch.len() >= BATCH_SIZE {
                sink.emit(EngineEvent::SearchHitBatch {
                    request_id: params.request_id,
                    doc_id: params.doc_id,
                    anchors: std::mem::take(&mut batch),
                });
            }
            if total_hits >= MAX_SEARCH_HITS {
                break;
            }
        }
        byte_acc += line.len() as u64 + 1;
    }

    if !batch.is_empty() && !cancel.is_cancelled() {
        sink.emit(EngineEvent::SearchHitBatch {
            request_id: params.request_id,
            doc_id: params.doc_id,
            anchors: batch,
        });
    }
    Ok(total_hits)
}

/// Line-aligned streaming search for large files so matches straddling chunk boundaries are never missed.
pub fn search_large_handle(
    handle: &dyn ResourceHandle,
    params: &SearchParams<'_>,
    cancel: &CancelToken,
    sink: &dyn EventSink,
) -> Result<usize, AppError> {
    if params.query.is_empty() && params.include_terms.iter().all(|s| s.trim().is_empty()) {
        return Ok(0);
    }
    let compiled = CompiledFilter::compile_search_multi(
        params.query,
        params.include_terms,
        params.exclude,
        params.exclude_terms,
        params.include_mode,
        params.case_sensitive,
        params.use_regex,
    )?;
    let resolved_enc = resolve_encoding(params.encoding);

    if is_utf16_encoding(params.encoding) {
        let mut reader = handle.open_reader()?;
        let mut all = Vec::new();
        reader
            .read_to_end(&mut all)
            .map_err(|e| AppError::internal(format!("search read: {e}")))?;
        return search_small_buffer(&all, params, cancel, sink);
    }

    let mut reader = handle.open_reader()?;
    let mut buf = vec![0u8; SEARCH_CHUNK_BYTES];
    let mut carry: Vec<u8> = Vec::new();
    let mut carry_start_offset = 0u64;
    let mut batch = Vec::with_capacity(BATCH_SIZE);
    let mut total_hits = 0usize;
    let mut file_offset = 0u64;
    let mut line_counter = 0u64;

    loop {
        if cancel.is_cancelled() || total_hits >= MAX_SEARCH_HITS {
            break;
        }
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::internal(format!("search read: {e}")))?;
        if n == 0 {
            if !carry.is_empty() {
                let slice = strip_cr(&carry);
                let decoded = decode_bytes_cow(slice, resolved_enc, line_counter == 0);
                for (start, end) in compiled.find_line_hits(&decoded) {
                    batch.push(AnchorCoordinate::TextByteRange {
                        start_byte: carry_start_offset + start as u64,
                        end_byte: carry_start_offset + end as u64,
                        line_hint: Some(line_counter),
                    });
                    total_hits += 1;
                    if total_hits >= MAX_SEARCH_HITS {
                        break;
                    }
                }
            }
            break;
        }

        let chunk = &buf[..n];
        let mut cursor = 0usize;
        while let Some(rel) = memchr::memchr(b'\n', &chunk[cursor..]) {
            if cancel.is_cancelled() || total_hits >= MAX_SEARCH_HITS {
                break;
            }
            let nl_pos = cursor + rel;
            let (line_base_offset, decoded) = if carry.is_empty() {
                let slice = strip_cr(&chunk[cursor..nl_pos]);
                (
                    file_offset + cursor as u64,
                    decode_bytes_cow(slice, resolved_enc, line_counter == 0),
                )
            } else {
                let space_left = MAX_LINE_SCAN_BYTES.saturating_sub(carry.len());
                let take = (nl_pos - cursor).min(space_left);
                carry.extend_from_slice(&chunk[cursor..cursor + take]);
                let slice = strip_cr(&carry);
                let text = decode_bytes(slice, params.encoding, line_counter == 0);
                carry.clear();
                (carry_start_offset, std::borrow::Cow::Owned(text))
            };

            for (start, end) in compiled.find_line_hits(&decoded) {
                batch.push(AnchorCoordinate::TextByteRange {
                    start_byte: line_base_offset + start as u64,
                    end_byte: line_base_offset + end as u64,
                    line_hint: Some(line_counter),
                });
                total_hits += 1;
                if batch.len() >= BATCH_SIZE {
                    sink.emit(EngineEvent::SearchHitBatch {
                        request_id: params.request_id,
                        doc_id: params.doc_id,
                        anchors: std::mem::take(&mut batch),
                    });
                }
                if total_hits >= MAX_SEARCH_HITS {
                    break;
                }
            }

            line_counter += 1;
            cursor = nl_pos + 1;
        }

        if cursor < chunk.len() {
            if carry.is_empty() {
                carry_start_offset = file_offset + cursor as u64;
            }
            if carry.len() < MAX_LINE_SCAN_BYTES {
                let space_left = MAX_LINE_SCAN_BYTES - carry.len();
                let take = (chunk.len() - cursor).min(space_left);
                carry.extend_from_slice(&chunk[cursor..cursor + take]);
            }
        }
        file_offset += n as u64;
    }

    if !batch.is_empty() && !cancel.is_cancelled() {
        sink.emit(EngineEvent::SearchHitBatch {
            request_id: params.request_id,
            doc_id: params.doc_id,
            anchors: batch,
        });
    }

    Ok(total_hits)
}

#[inline]
fn strip_cr(slice: &[u8]) -> &[u8] {
    if slice.last() == Some(&b'\r') {
        &slice[..slice.len() - 1]
    } else {
        slice
    }
}

use omniview_core::{AppError, CancelToken, ResourceHandle};
use std::io::{Read, SeekFrom};

const EDGE_SAMPLE_BYTES: usize = 64 * 1024;
const FULL_CHUNK_BYTES: usize = 256 * 1024;

/// Stage 1 fingerprint (`head 64KB + tail 64KB + file_size`) completing in < 1 ms even on huge files.
pub fn compute_fast_fingerprint(handle: &dyn ResourceHandle) -> Result<String, AppError> {
    let mut reader = handle.open_seekable_reader()?;
    let size = handle
        .size_bytes()
        .unwrap_or_else(|| reader.seek(SeekFrom::End(0)).unwrap_or(0));

    let mut hasher = blake3::Hasher::new();
    hasher.update(&size.to_le_bytes());

    reader
        .seek(SeekFrom::Start(0))
        .map_err(|e| AppError::internal(format!("seek start: {e}")))?;

    let mut buf = vec![0u8; EDGE_SAMPLE_BYTES];
    let head_read = read_up_to(&mut reader, &mut buf)?;
    hasher.update(&buf[..head_read]);

    if size > EDGE_SAMPLE_BYTES as u64 {
        let tail_offset = size.saturating_sub(EDGE_SAMPLE_BYTES as u64);
        reader
            .seek(SeekFrom::Start(tail_offset))
            .map_err(|e| AppError::internal(format!("seek tail: {e}")))?;
        let tail_read = read_up_to(&mut reader, &mut buf)?;
        hasher.update(&buf[..tail_read]);
    }

    Ok(hasher.finalize().to_hex().to_string())
}

/// Stage 2 background full-content BLAKE3 hash with cooperative `CancelToken`.
pub fn compute_full_blake3(
    handle: &dyn ResourceHandle,
    cancel: &CancelToken,
) -> Result<Option<String>, AppError> {
    let mut reader = handle.open_reader()?;
    let mut hasher = blake3::Hasher::new();
    let mut buf = vec![0u8; FULL_CHUNK_BYTES];

    loop {
        if cancel.is_cancelled() {
            return Ok(None);
        }
        let n = reader
            .read(&mut buf)
            .map_err(|e| AppError::internal(format!("hash read: {e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }

    Ok(Some(hasher.finalize().to_hex().to_string()))
}

fn read_up_to(reader: &mut dyn Read, buf: &mut [u8]) -> Result<usize, AppError> {
    let mut total = 0usize;
    while total < buf.len() {
        let n = reader
            .read(&mut buf[total..])
            .map_err(|e| AppError::internal(format!("sample read: {e}")))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    Ok(total)
}

use crate::manifest::{PluginManifest, CURRENT_ABI_VERSION};
use flate2::read::GzDecoder;
use omniview_core::AppError;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

const MAX_PLUGIN_ENTRY_BYTES: u64 = 128 * 1024 * 1024;

pub fn sha256_file(path: &Path) -> Result<String, AppError> {
    let mut file = File::open(path).map_err(|e| AppError::internal(format!("open sha256: {e}")))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| AppError::internal(format!("read sha256: {e}")))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn verify_plugin_dir(
    plugin_dir: &Path,
    expected_id: &str,
) -> Result<(PluginManifest, PathBuf), AppError> {
    let manifest_path = plugin_dir.join("manifest.json");
    let raw = fs::read_to_string(&manifest_path)
        .map_err(|_| AppError::plugin_not_installed(expected_id))?;
    let manifest: PluginManifest = serde_json::from_str(&raw)
        .map_err(|_| AppError::plugin_verification_failed(expected_id))?;

    if manifest.id != expected_id || manifest.abi_version != CURRENT_ABI_VERSION {
        return Err(AppError::plugin_verification_failed(expected_id));
    }

    // Reject path traversal in entry name
    if manifest.entry.is_empty()
        || manifest.entry.contains('/')
        || manifest.entry.contains('\\')
        || manifest.entry.contains("..")
    {
        return Err(AppError::plugin_verification_failed(expected_id));
    }

    let entry_path = plugin_dir.join(&manifest.entry);
    if !entry_path.is_file() {
        return Err(AppError::plugin_verification_failed(expected_id));
    }

    let actual_sha = sha256_file(&entry_path)?;
    if !actual_sha.eq_ignore_ascii_case(manifest.sha256.trim()) {
        return Err(AppError::plugin_verification_failed(expected_id));
    }

    Ok((manifest, entry_path))
}

/// Minimal pure-Rust POSIX ustar `.tgz` extractor extracting a single target binary safely.
pub fn extract_entry_from_tgz(
    tgz_path: &Path,
    target_filename: &str,
    out_path: &Path,
) -> Result<(), AppError> {
    let file = File::open(tgz_path).map_err(|e| AppError::internal(format!("open tgz: {e}")))?;
    let mut gz = GzDecoder::new(file);
    let mut header = [0u8; 512];
    let mut long_name_override: Option<String> = None;

    loop {
        if !read_exact_or_eof(&mut gz, &mut header)? {
            break;
        }
        if header.iter().all(|&b| b == 0) {
            break;
        }

        let name_raw = parse_tar_cstr(&header[0..100]);
        let prefix_raw = parse_tar_cstr(&header[345..500]);
        let typeflag = header[156];
        let size = parse_tar_size(&header[124..136])
            .ok_or_else(|| AppError::corrupted_document("invalid tar entry size"))?;
        if size > MAX_PLUGIN_ENTRY_BYTES {
            return Err(AppError::corrupted_document("tar entry exceeds 128MB cap"));
        }

        let padded = size.div_ceil(512) * 512;
        let padding_len = padded - size;

        if typeflag == b'L' {
            let mut name_buf = vec![0u8; size as usize];
            gz.read_exact(&mut name_buf)
                .map_err(|e| AppError::corrupted_document(format!("read tar longname: {e}")))?;
            skip_exact(&mut gz, padding_len)?;
            long_name_override = Some(
                String::from_utf8_lossy(&name_buf)
                    .trim_end_matches('\0')
                    .to_string(),
            );
            continue;
        }

        let full_name = if let Some(over) = long_name_override.take() {
            over
        } else if prefix_raw.is_empty() {
            name_raw
        } else {
            format!("{prefix_raw}/{name_raw}")
        };

        let is_match = (typeflag == b'0' || typeflag == 0)
            && !full_name.contains("..")
            && full_name
                .rsplit('/')
                .next()
                .map(|leaf| leaf.eq_ignore_ascii_case(target_filename))
                .unwrap_or(false);

        if is_match {
            if let Some(parent) = out_path.parent() {
                fs::create_dir_all(parent)
                    .map_err(|e| AppError::internal(format!("mkdir plugin out: {e}")))?;
            }
            let tmp_path = out_path.with_extension("tmp");
            {
                let mut out_file = File::create(&tmp_path)
                    .map_err(|e| AppError::internal(format!("create plugin tmp: {e}")))?;
                let mut remaining = size;
                let mut buf = [0u8; 64 * 1024];
                while remaining > 0 {
                    let take = (remaining as usize).min(buf.len());
                    gz.read_exact(&mut buf[..take])
                        .map_err(|e| AppError::corrupted_document(format!("extract tgz: {e}")))?;
                    out_file
                        .write_all(&buf[..take])
                        .map_err(|e| AppError::internal(format!("write plugin tmp: {e}")))?;
                    remaining -= take as u64;
                }
                out_file
                    .flush()
                    .map_err(|e| AppError::internal(format!("flush plugin tmp: {e}")))?;
            }
            if out_path.exists() {
                let _ = fs::remove_file(out_path);
            }
            fs::rename(&tmp_path, out_path)
                .map_err(|e| AppError::internal(format!("rename plugin entry: {e}")))?;
            return Ok(());
        }

        skip_exact(&mut gz, padded)?;
    }

    Err(AppError::corrupted_document(format!(
        "target entry {target_filename} not found in archive"
    )))
}

fn read_exact_or_eof<R: Read>(reader: &mut R, buf: &mut [u8]) -> Result<bool, AppError> {
    let mut read = 0usize;
    while read < buf.len() {
        match reader.read(&mut buf[read..]) {
            Ok(0) if read == 0 => return Ok(false),
            Ok(0) => return Err(AppError::corrupted_document("truncated tar header")),
            Ok(n) => read += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(AppError::corrupted_document(format!("read tar: {e}"))),
        }
    }
    Ok(true)
}

fn skip_exact<R: Read>(reader: &mut R, mut bytes: u64) -> Result<(), AppError> {
    let mut scratch = [0u8; 16 * 1024];
    while bytes > 0 {
        let to_read = (bytes as usize).min(scratch.len());
        let n = reader
            .read(&mut scratch[..to_read])
            .map_err(|e| AppError::corrupted_document(format!("skip tar: {e}")))?;
        if n == 0 {
            return Err(AppError::corrupted_document("unexpected EOF in tar stream"));
        }
        bytes -= n as u64;
    }
    Ok(())
}

fn parse_tar_cstr(slice: &[u8]) -> String {
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    String::from_utf8_lossy(&slice[..end]).trim().to_string()
}

fn parse_tar_size(slice: &[u8]) -> Option<u64> {
    if slice.first().copied() == Some(0x80) {
        // GNU/POSIX base-256 extension
        let mut val = 0u64;
        for &b in &slice[1..] {
            val = (val << 8) | u64::from(b);
        }
        return Some(val);
    }
    let s = parse_tar_cstr(slice);
    if s.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(s.trim(), 8).ok()
}

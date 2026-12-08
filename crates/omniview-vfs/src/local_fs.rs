use omniview_core::{
    AppError, LiveResourceStat, ReadSeek, ResourceHandle, ResourceKind, ResourceUri, VfsEntry,
    VfsProvider,
};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;
use url::Url;

/// Converts an OS filesystem path to a canonical `file://` `ResourceUri`.
/// This adapter is the ONLY boundary allowed to touch OS `PathBuf` <-> `file://` conversion.
pub fn uri_from_local_path(path: &Path) -> Result<ResourceUri, AppError> {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map_err(|e| AppError::internal(format!("cwd: {e}")))?
            .join(path)
    };

    let url = if abs.is_dir() {
        Url::from_directory_path(&abs)
    } else {
        Url::from_file_path(&abs)
    }
    .map_err(|()| AppError::invalid_uri(&abs.to_string_lossy()))?;

    ResourceUri::parse(url.as_str())
}

/// Converts a `file://` `ResourceUri` back to a local `PathBuf`.
///
/// Rejects any decoded path that still contains a `..` component. Valid URIs never carry `..`
/// segments, but percent-encoded separators inside one segment (`..%5C..%5Cx`) only turn into
/// real separators during decoding, so the check must run on the decoded path.
pub fn uri_to_local_path(uri: &ResourceUri) -> Result<PathBuf, AppError> {
    if uri.scheme() != "file" {
        return Err(AppError::unsupported_scheme(uri.scheme()));
    }
    let parsed = Url::parse(uri.as_str()).map_err(|_| AppError::invalid_uri(uri.as_str()))?;
    let path = parsed
        .to_file_path()
        .map_err(|()| AppError::invalid_uri(uri.as_str()))?;
    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(AppError::invalid_uri(uri.as_str()));
    }
    Ok(path)
}

fn open_shared_readonly_file(path: &Path) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // FILE_SHARE_READ (1) | FILE_SHARE_WRITE (2) | FILE_SHARE_DELETE (4)
        opts.share_mode(0x0000_0001 | 0x0000_0002 | 0x0000_0004);
    }
    opts.open(path)
}

fn map_io_err(uri: &ResourceUri, err: io::Error) -> AppError {
    match err.kind() {
        io::ErrorKind::NotFound => AppError::file_not_found(uri.as_str()),
        io::ErrorKind::PermissionDenied => AppError::permission_denied(uri.as_str()),
        _ => AppError::internal(format!("io error: {}", err.kind())),
    }
}

pub struct LocalFileHandle {
    uri: ResourceUri,
    path: PathBuf,
    size_bytes: Option<u64>,
}

impl ResourceHandle for LocalFileHandle {
    fn uri(&self) -> &ResourceUri {
        &self.uri
    }

    fn try_local_path(&self) -> Option<&Path> {
        Some(&self.path)
    }

    fn size_bytes(&self) -> Option<u64> {
        self.size_bytes
    }

    fn open_reader(&self) -> Result<Box<dyn Read + Send>, AppError> {
        let file = open_shared_readonly_file(&self.path).map_err(|e| map_io_err(&self.uri, e))?;
        Ok(Box::new(file))
    }

    fn open_seekable_reader(&self) -> Result<Box<dyn ReadSeek + Send>, AppError> {
        let file = open_shared_readonly_file(&self.path).map_err(|e| map_io_err(&self.uri, e))?;
        Ok(Box::new(file))
    }

    fn live_stat(&self) -> Result<Option<LiveResourceStat>, AppError> {
        let meta = fs::metadata(&self.path).map_err(|e| map_io_err(&self.uri, e))?;
        let modified_unix_nanos = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos());
        let created_unix_nanos = meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_nanos());
        Ok(Some(LiveResourceStat {
            size_bytes: meta.len(),
            modified_unix_nanos,
            created_unix_nanos,
        }))
    }
}

#[derive(Debug, Default)]
pub struct LocalFsProvider;

impl VfsProvider for LocalFsProvider {
    fn scheme(&self) -> &'static str {
        "file"
    }

    fn stat(&self, uri: &ResourceUri) -> Result<VfsEntry, AppError> {
        let path = uri_to_local_path(uri)?;
        let meta = fs::metadata(&path).map_err(|e| map_io_err(uri, e))?;
        let kind = if meta.is_dir() {
            ResourceKind::Directory
        } else {
            ResourceKind::File
        };
        let parent_uri = path.parent().and_then(|p| uri_from_local_path(p).ok());
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| path.to_string_lossy().into_owned());
        let modified_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs() as i64);

        Ok(VfsEntry {
            uri: uri.clone(),
            parent_uri,
            name,
            kind,
            size_bytes: if meta.is_file() {
                Some(meta.len())
            } else {
                None
            },
            modified_at,
        })
    }

    fn list_dir(&self, dir_uri: &ResourceUri) -> Result<Vec<VfsEntry>, AppError> {
        let path = uri_to_local_path(dir_uri)?;
        let entries = fs::read_dir(&path).map_err(|e| map_io_err(dir_uri, e))?;
        let mut out = Vec::new();
        for entry_res in entries {
            let entry = entry_res.map_err(|e| map_io_err(dir_uri, e))?;
            let child_uri = uri_from_local_path(&entry.path())?;
            if let Ok(vfs_entry) = self.stat(&child_uri) {
                out.push(vfs_entry);
            }
        }
        Ok(out)
    }

    fn open_read(&self, uri: &ResourceUri) -> Result<Box<dyn ResourceHandle>, AppError> {
        let path = uri_to_local_path(uri)?;
        let meta = fs::metadata(&path).map_err(|e| map_io_err(uri, e))?;
        if !meta.is_file() {
            return Err(AppError::invalid_uri(uri.as_str()));
        }
        Ok(Box::new(LocalFileHandle {
            uri: uri.clone(),
            path,
            size_bytes: Some(meta.len()),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Seek, SeekFrom, Write};

    #[test]
    fn round_trips_paths_with_spaces_and_cjk() {
        let base = std::env::temp_dir().join("omniview_vfs_test dir_中文");
        let _ = fs::create_dir_all(&base);
        let file_path = base.join("测试 file.txt");
        fs::write(&file_path, b"hello omniview").expect("write temp file");

        let uri = uri_from_local_path(&file_path).expect("convert to uri");
        assert_eq!(uri.scheme(), "file");
        let back = uri_to_local_path(&uri).expect("convert back to path");
        assert_eq!(back, file_path);

        let provider = LocalFsProvider;
        let entry = provider.stat(&uri).expect("stat file");
        assert_eq!(entry.size_bytes, Some(14));

        let handle = provider.open_read(&uri).expect("open read handle");
        let mut reader = handle.open_seekable_reader().expect("seekable reader");
        reader.seek(SeekFrom::Start(6)).expect("seek");
        let mut buf = String::new();
        reader.read_to_string(&mut buf).expect("read");
        assert_eq!(buf, "omniview");

        // Verify shared read mode allows external write while handle is open
        let mut ext = OpenOptions::new()
            .append(true)
            .open(&file_path)
            .expect("external append must succeed without sharing violation");
        ext.write_all(b"!").expect("append");
        drop(reader);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rejects_encoded_separators_that_decode_into_parent_dirs() {
        #[cfg(windows)]
        let bad = [
            "file:///D:/docs/a%2F..%2F..%2Fsecret.png",
            "file:///D:/docs/..%5C..%5Csecret.png",
            "file:///D:/docs/..%5c..%5csecret.png",
        ];
        #[cfg(not(windows))]
        let bad = ["file:///tmp/docs/a%2F..%2F..%2Fsecret.png"];

        for raw in bad {
            // Root cause: `to_file_path` decodes each segment, turning `%2F`/`%5C` into separators.
            let decoded = Url::parse(raw)
                .expect("url")
                .to_file_path()
                .expect("url crate decodes the path");
            assert!(decoded
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir)));

            let uri = ResourceUri::parse(raw).expect("single encoded segment parses as a uri");
            let err = uri_to_local_path(&uri).expect_err("decoded parent dir must be rejected");
            assert_eq!(
                err.code,
                omniview_core::ErrorCode::InvalidResourceUri,
                "input: {raw}"
            );
        }

        #[cfg(windows)]
        let ok = "file:///D:/docs/100%25%20done.png";
        #[cfg(not(windows))]
        let ok = "file:///tmp/docs/100%25%20done.png";
        let path = uri_to_local_path(&ResourceUri::parse(ok).expect("valid uri"))
            .expect("plain percent escapes still convert");
        assert!(path.ends_with("100% done.png"));
    }
}

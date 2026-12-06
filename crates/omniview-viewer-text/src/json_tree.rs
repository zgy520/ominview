use omniview_core::{AppError, ResourceHandle};
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, SeekFrom};

const CURSOR_BUF_BYTES: usize = 64 * 1024;
const MAX_KEY_BYTES: usize = 1024;
const MAX_PREVIEW_BYTES: usize = 200;
const MAX_NODE_READ_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JsonLazyKind {
    Object,
    Array,
    String,
    Number,
    Boolean,
    Null,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JsonLazyChild {
    pub key: Option<String>,
    pub index: u64,
    pub kind: JsonLazyKind,
    pub start_byte: u64,
    pub end_byte: u64,
    pub preview: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextJsonChildrenResponse {
    pub container_kind: JsonLazyKind,
    pub start_byte: u64,
    pub end_byte: u64,
    pub offset: u64,
    pub children: Vec<JsonLazyChild>,
    pub has_more: bool,
    pub is_jsonl: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TextJsonNodeSliceResponse {
    pub content: String,
    pub byte_len: u64,
    pub truncated: bool,
}

enum CursorSource<'a> {
    Slice(&'a [u8]),
    Reader {
        reader: Box<dyn omniview_core::ReadSeek>,
        buf: Vec<u8>,
        buf_file_pos: u64,
        buf_len: usize,
        file_len: u64,
    },
}

struct ByteCursor<'a> {
    src: CursorSource<'a>,
    pos: u64,
    limit: u64,
}

impl<'a> ByteCursor<'a> {
    fn from_slice(bytes: &'a [u8], start: u64, end: u64) -> Self {
        let len = bytes.len() as u64;
        let clamped_end = if end == 0 || end > len { len } else { end };
        Self {
            src: CursorSource::Slice(bytes),
            pos: start.min(clamped_end),
            limit: clamped_end,
        }
    }

    fn from_handle(
        handle: &dyn ResourceHandle,
        file_len: u64,
        start: u64,
        end: u64,
    ) -> Result<Self, AppError> {
        let clamped_end = if end == 0 || end > file_len {
            file_len
        } else {
            end
        };
        let clamped_start = start.min(clamped_end);
        let mut reader = handle.open_seekable_reader()?;
        reader
            .seek(SeekFrom::Start(clamped_start))
            .map_err(|e| AppError::internal(format!("json seek: {e}")))?;
        Ok(Self {
            src: CursorSource::Reader {
                reader,
                buf: vec![0u8; CURSOR_BUF_BYTES],
                buf_file_pos: clamped_start,
                buf_len: 0,
                file_len: clamped_end,
            },
            pos: clamped_start,
            limit: clamped_end,
        })
    }

    fn pos(&self) -> u64 {
        self.pos
    }

    fn peek(&mut self) -> Result<Option<u8>, AppError> {
        if self.pos >= self.limit {
            return Ok(None);
        }
        match &mut self.src {
            CursorSource::Slice(bytes) => Ok(bytes.get(self.pos as usize).copied()),
            CursorSource::Reader {
                reader,
                buf,
                buf_file_pos,
                buf_len,
                file_len,
            } => {
                if self.pos >= *buf_file_pos && self.pos < *buf_file_pos + (*buf_len as u64) {
                    return Ok(Some(buf[(self.pos - *buf_file_pos) as usize]));
                }
                if self.pos != *buf_file_pos + (*buf_len as u64) {
                    reader
                        .seek(SeekFrom::Start(self.pos))
                        .map_err(|e| AppError::internal(format!("json re-seek: {e}")))?;
                }
                let max_read = ((*file_len - self.pos) as usize).min(buf.len());
                if max_read == 0 {
                    return Ok(None);
                }
                let n = reader
                    .read(&mut buf[..max_read])
                    .map_err(|e| AppError::internal(format!("json read: {e}")))?;
                *buf_file_pos = self.pos;
                *buf_len = n;
                if n == 0 {
                    Ok(None)
                } else {
                    Ok(Some(buf[0]))
                }
            }
        }
    }

    fn next_byte(&mut self) -> Result<Option<u8>, AppError> {
        let b = self.peek()?;
        if b.is_some() {
            self.pos += 1;
        }
        Ok(b)
    }

    fn skip_bom(&mut self) -> Result<(), AppError> {
        if self.pos == 0 && self.peek()? == Some(0xEF) {
            let saved = self.pos;
            self.next_byte()?;
            if self.next_byte()? == Some(0xBB) && self.next_byte()? == Some(0xBF) {
                return Ok(());
            }
            self.pos = saved;
        }
        Ok(())
    }

    fn skip_ws_and_comments(&mut self) -> Result<(), AppError> {
        loop {
            while let Some(b) = self.peek()? {
                if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                    self.pos += 1;
                } else {
                    break;
                }
            }
            if self.peek()? != Some(b'/') {
                return Ok(());
            }
            let saved = self.pos;
            self.pos += 1;
            match self.peek()? {
                Some(b'/') => {
                    self.pos += 1;
                    while let Some(b) = self.next_byte()? {
                        if b == b'\n' {
                            break;
                        }
                    }
                }
                Some(b'*') => {
                    self.pos += 1;
                    let mut prev = 0u8;
                    while let Some(b) = self.next_byte()? {
                        if prev == b'*' && b == b'/' {
                            break;
                        }
                        prev = b;
                    }
                }
                _ => {
                    self.pos = saved;
                    return Ok(());
                }
            }
        }
    }

    /// Scans a quoted string (`"` or `'`) and optionally captures a preview up to `max_capture` bytes.
    fn scan_string(&mut self, max_capture: usize) -> Result<String, AppError> {
        let Some(quote) = self.next_byte()? else {
            return Ok(String::new());
        };
        let mut raw = Vec::with_capacity(max_capture.min(128));
        let mut escaped = false;
        let mut truncated = false;
        while let Some(b) = self.next_byte()? {
            if escaped {
                if raw.len() < max_capture {
                    match b {
                        b'n' => raw.push(b'\n'),
                        b'r' => raw.push(b'\r'),
                        b't' => raw.push(b'\t'),
                        b'"' => raw.push(b'"'),
                        b'\'' => raw.push(b'\''),
                        b'\\' => raw.push(b'\\'),
                        b'/' => raw.push(b'/'),
                        other => {
                            raw.push(b'\\');
                            if raw.len() < max_capture {
                                raw.push(other);
                            }
                        }
                    }
                } else {
                    truncated = true;
                }
                escaped = false;
                continue;
            }
            if b == b'\\' {
                escaped = true;
                continue;
            }
            if b == quote {
                break;
            }
            if raw.len() < max_capture {
                raw.push(b);
            } else {
                truncated = true;
            }
        }
        let mut s = String::from_utf8_lossy(&raw).into_owned();
        if truncated {
            s.push('…');
        }
        Ok(s)
    }

    /// Scans an unquoted JSON5 key (identifier) until `:` or whitespace.
    fn scan_unquoted_key(&mut self) -> Result<String, AppError> {
        let mut raw = Vec::new();
        while let Some(b) = self.peek()? {
            if matches!(b, b':' | b' ' | b'\t' | b'\r' | b'\n' | b'}' | b',') {
                break;
            }
            if raw.len() < MAX_KEY_BYTES {
                raw.push(b);
            }
            self.pos += 1;
        }
        Ok(String::from_utf8_lossy(&raw).into_owned())
    }

    /// Scans a full JSON value starting at current cursor position, returning `(kind, start, end, preview)`.
    /// Skips nested containers in O(bytes) with zero heap allocation for skipped subtrees.
    fn scan_value(
        &mut self,
        capture_preview: bool,
    ) -> Result<Option<(JsonLazyKind, u64, u64, String)>, AppError> {
        self.skip_ws_and_comments()?;
        let start = self.pos;
        let Some(first) = self.peek()? else {
            return Ok(None);
        };
        match first {
            b'{' | b'[' => {
                let kind = if first == b'{' {
                    JsonLazyKind::Object
                } else {
                    JsonLazyKind::Array
                };
                self.pos += 1;
                let mut depth = 1usize;
                while depth > 0 {
                    let Some(b) = self.next_byte()? else {
                        break;
                    };
                    match b {
                        b'"' | b'\'' => {
                            let quote = b;
                            let mut esc = false;
                            while let Some(sb) = self.next_byte()? {
                                if esc {
                                    esc = false;
                                } else if sb == b'\\' {
                                    esc = true;
                                } else if sb == quote {
                                    break;
                                }
                            }
                        }
                        b'/' => {
                            if self.peek()? == Some(b'/') {
                                self.pos += 1;
                                while let Some(cb) = self.next_byte()? {
                                    if cb == b'\n' {
                                        break;
                                    }
                                }
                            } else if self.peek()? == Some(b'*') {
                                self.pos += 1;
                                let mut prev = 0u8;
                                while let Some(cb) = self.next_byte()? {
                                    if prev == b'*' && cb == b'/' {
                                        break;
                                    }
                                    prev = cb;
                                }
                            }
                        }
                        b'{' | b'[' => depth += 1,
                        b'}' | b']' => depth = depth.saturating_sub(1),
                        _ => {}
                    }
                }
                let end = self.pos;
                let preview = if capture_preview {
                    if kind == JsonLazyKind::Object {
                        "{…}".to_string()
                    } else {
                        "[…]".to_string()
                    }
                } else {
                    String::new()
                };
                Ok(Some((kind, start, end, preview)))
            }
            b'"' | b'\'' => {
                let text = self.scan_string(if capture_preview {
                    MAX_PREVIEW_BYTES
                } else {
                    0
                })?;
                Ok(Some((JsonLazyKind::String, start, self.pos, text)))
            }
            b'-' | b'+' | b'0'..=b'9' => {
                let mut raw = Vec::new();
                while let Some(b) = self.peek()? {
                    if matches!(
                        b,
                        b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E' | b'x' | b'X' | b'a'..=b'f' | b'A'..=b'F'
                    ) {
                        if capture_preview && raw.len() < 128 {
                            raw.push(b);
                        }
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                let preview = if capture_preview {
                    String::from_utf8_lossy(&raw).into_owned()
                } else {
                    String::new()
                };
                Ok(Some((JsonLazyKind::Number, start, self.pos, preview)))
            }
            _ => {
                let mut raw = Vec::new();
                while let Some(b) = self.peek()? {
                    if b.is_ascii_alphanumeric() || b == b'_' {
                        if raw.len() < 32 {
                            raw.push(b);
                        }
                        self.pos += 1;
                    } else {
                        break;
                    }
                }
                if raw.is_empty() {
                    return Ok(None);
                }
                let word = String::from_utf8_lossy(&raw).into_owned();
                let lower = word.to_ascii_lowercase();
                let kind = match lower.as_str() {
                    "true" | "false" => JsonLazyKind::Boolean,
                    "null" | "none" => JsonLazyKind::Null,
                    "nan" | "infinity" => JsonLazyKind::Number,
                    _ => JsonLazyKind::String,
                };
                let preview = if capture_preview {
                    match lower.as_str() {
                        "true" => "true".to_string(),
                        "false" => "false".to_string(),
                        "null" | "none" => "null".to_string(),
                        _ => word,
                    }
                } else {
                    String::new()
                };
                Ok(Some((kind, start, self.pos, preview)))
            }
        }
    }
}

fn inspect_cursor(
    cursor: &mut ByteCursor<'_>,
    start_byte: u64,
    end_byte: u64,
    offset: u64,
    limit: usize,
) -> Result<TextJsonChildrenResponse, AppError> {
    let clamped_limit = limit.clamp(1, 500);
    let is_root = start_byte == 0 && end_byte == 0;
    cursor.skip_bom()?;
    cursor.skip_ws_and_comments()?;

    let root_start = cursor.pos();
    let Some(first) = cursor.peek()? else {
        return Ok(TextJsonChildrenResponse {
            container_kind: JsonLazyKind::Null,
            start_byte: root_start,
            end_byte: root_start,
            offset,
            children: Vec::new(),
            has_more: false,
            is_jsonl: false,
            error: Some("Empty JSON document".to_string()),
        });
    };

    // Detect JSONL/NDJSON at root: if root value finishes before EOF and another `{`/`[` follows.
    if is_root && (first == b'{' || first == b'[') {
        let probe_pos = cursor.pos();
        if let Some((first_kind, f_start, f_end, f_preview)) = cursor.scan_value(true)? {
            cursor.skip_ws_and_comments()?;
            let next_after = cursor.peek()?;
            if matches!(next_after, Some(b'{') | Some(b'[')) {
                // Virtual JSONL root array: stream record-by-record!
                let mut children = Vec::new();
                let mut idx = 0u64;
                let mut has_more = false;
                if offset == 0 {
                    children.push(JsonLazyChild {
                        key: None,
                        index: 0,
                        kind: first_kind,
                        start_byte: f_start,
                        end_byte: f_end,
                        preview: f_preview,
                    });
                }
                idx += 1;
                loop {
                    cursor.skip_ws_and_comments()?;
                    if cursor.peek()?.is_none() {
                        break;
                    }
                    let want = idx >= offset && children.len() < clamped_limit;
                    if idx >= offset && children.len() >= clamped_limit {
                        has_more = true;
                        break;
                    }
                    let Some((k, s, e, p)) = cursor.scan_value(want)? else {
                        break;
                    };
                    if want {
                        children.push(JsonLazyChild {
                            key: None,
                            index: idx,
                            kind: k,
                            start_byte: s,
                            end_byte: e,
                            preview: p,
                        });
                    }
                    idx += 1;
                }
                return Ok(TextJsonChildrenResponse {
                    container_kind: JsonLazyKind::Array,
                    start_byte: 0,
                    end_byte: cursor.limit,
                    offset,
                    children,
                    has_more,
                    is_jsonl: true,
                    error: None,
                });
            }
            // Regular single root JSON: rewind to root start
            cursor.pos = probe_pos;
        }
    }

    if first != b'{' && first != b'[' {
        let Some((kind, s, e, preview)) = cursor.scan_value(true)? else {
            return Ok(TextJsonChildrenResponse {
                container_kind: JsonLazyKind::Null,
                start_byte: root_start,
                end_byte: root_start,
                offset,
                children: Vec::new(),
                has_more: false,
                is_jsonl: false,
                error: Some("Unexpected token at JSON root".to_string()),
            });
        };
        let children = if offset == 0 {
            vec![JsonLazyChild {
                key: None,
                index: 0,
                kind,
                start_byte: s,
                end_byte: e,
                preview,
            }]
        } else {
            Vec::new()
        };
        return Ok(TextJsonChildrenResponse {
            container_kind: kind,
            start_byte: s,
            end_byte: e,
            offset,
            children,
            has_more: false,
            is_jsonl: false,
            error: None,
        });
    }

    let container_kind = if first == b'{' {
        JsonLazyKind::Object
    } else {
        JsonLazyKind::Array
    };
    let close_char = if first == b'{' { b'}' } else { b']' };
    cursor.pos += 1; // consume opening `{` or `[`

    let mut children = Vec::new();
    let mut idx = 0u64;
    let mut has_more = false;

    loop {
        cursor.skip_ws_and_comments()?;
        match cursor.peek()? {
            None => break,
            Some(b) if b == close_char => {
                cursor.pos += 1;
                break;
            }
            Some(b',') => {
                cursor.pos += 1;
                continue;
            }
            _ => {}
        }

        if idx >= offset && children.len() >= clamped_limit {
            has_more = true;
            break;
        }

        let want = idx >= offset;

        if container_kind == JsonLazyKind::Object {
            let key = match cursor.peek()? {
                Some(b'"') | Some(b'\'') => {
                    cursor.scan_string(if want { MAX_KEY_BYTES } else { 0 })?
                }
                Some(_) => cursor.scan_unquoted_key()?,
                None => break,
            };
            cursor.skip_ws_and_comments()?;
            if cursor.peek()? == Some(b':') {
                cursor.pos += 1;
            } else {
                return Ok(TextJsonChildrenResponse {
                    container_kind,
                    start_byte: root_start,
                    end_byte: end_byte.max(cursor.pos()),
                    offset,
                    children,
                    has_more: false,
                    is_jsonl: false,
                    error: Some(format!(
                        "Expected ':' after object key at byte {}",
                        cursor.pos()
                    )),
                });
            }
            let Some((val_kind, v_start, v_end, v_preview)) = cursor.scan_value(want)? else {
                break;
            };
            if want {
                children.push(JsonLazyChild {
                    key: Some(key),
                    index: idx,
                    kind: val_kind,
                    start_byte: v_start,
                    end_byte: v_end,
                    preview: v_preview,
                });
            }
        } else {
            let Some((val_kind, v_start, v_end, v_preview)) = cursor.scan_value(want)? else {
                break;
            };
            if want {
                children.push(JsonLazyChild {
                    key: None,
                    index: idx,
                    kind: val_kind,
                    start_byte: v_start,
                    end_byte: v_end,
                    preview: v_preview,
                });
            }
        }

        idx += 1;
        cursor.skip_ws_and_comments()?;
        if cursor.peek()? == Some(b',') {
            cursor.pos += 1;
        }
    }

    Ok(TextJsonChildrenResponse {
        container_kind,
        start_byte: root_start,
        end_byte: if end_byte > 0 { end_byte } else { cursor.limit },
        offset,
        children,
        has_more,
        is_jsonl: false,
        error: None,
    })
}

pub fn inspect_json_children_small(
    bytes: &[u8],
    start_byte: u64,
    end_byte: u64,
    offset: u64,
    limit: usize,
) -> Result<TextJsonChildrenResponse, AppError> {
    let mut cursor = ByteCursor::from_slice(bytes, start_byte, end_byte);
    inspect_cursor(&mut cursor, start_byte, end_byte, offset, limit)
}

pub fn inspect_json_children_large(
    handle: &dyn ResourceHandle,
    file_size: u64,
    start_byte: u64,
    end_byte: u64,
    offset: u64,
    limit: usize,
) -> Result<TextJsonChildrenResponse, AppError> {
    let mut cursor = ByteCursor::from_handle(handle, file_size, start_byte, end_byte)?;
    inspect_cursor(&mut cursor, start_byte, end_byte, offset, limit)
}

pub fn read_json_node_small(
    bytes: &[u8],
    start_byte: u64,
    end_byte: u64,
    max_bytes: usize,
) -> TextJsonNodeSliceResponse {
    let len = bytes.len() as u64;
    let s = start_byte.min(len);
    let e = if end_byte == 0 || end_byte > len {
        len
    } else {
        end_byte.max(s)
    };
    let byte_len = e.saturating_sub(s);
    let budget = max_bytes.clamp(4096, MAX_NODE_READ_BYTES) as u64;
    let take = byte_len.min(budget) as usize;
    let slice = &bytes[s as usize..s as usize + take];
    TextJsonNodeSliceResponse {
        content: String::from_utf8_lossy(slice).into_owned(),
        byte_len,
        truncated: byte_len > budget,
    }
}

pub fn read_json_node_large(
    handle: &dyn ResourceHandle,
    file_size: u64,
    start_byte: u64,
    end_byte: u64,
    max_bytes: usize,
) -> Result<TextJsonNodeSliceResponse, AppError> {
    let s = start_byte.min(file_size);
    let e = if end_byte == 0 || end_byte > file_size {
        file_size
    } else {
        end_byte.max(s)
    };
    let byte_len = e.saturating_sub(s);
    let budget = max_bytes.clamp(4096, MAX_NODE_READ_BYTES) as u64;
    let take = byte_len.min(budget) as usize;
    let mut reader = handle.open_seekable_reader()?;
    reader
        .seek(SeekFrom::Start(s))
        .map_err(|err| AppError::internal(format!("json node seek: {err}")))?;
    let mut buf = vec![0u8; take];
    let mut filled = 0usize;
    while filled < take {
        let n = reader
            .read(&mut buf[filled..])
            .map_err(|err| AppError::internal(format!("json node read: {err}")))?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    buf.truncate(filled);
    Ok(TextJsonNodeSliceResponse {
        content: String::from_utf8_lossy(&buf).into_owned(),
        byte_len,
        truncated: byte_len > budget,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lazily_inspects_nested_jsonc_preserves_64bit_ints_and_paginates() {
        let sample = concat!(
            "// JSONC config with 64-bit snowflake id\n",
            "{\n",
            "  \"order_id\": 1844674407370955161,\n",
            "  \"items\": [\n",
            "    {\"id\": 1, \"name\": \"alpha\"},\n",
            "    {\"id\": 2, \"name\": \"beta\"},\n",
            "    {\"id\": 3, \"name\": \"gamma\"},\n",
            "  ],\n",
            "  \"ok\": true,\n",
            "}\n"
        );
        let root = inspect_json_children_small(sample.as_bytes(), 0, 0, 0, 50).unwrap();
        assert_eq!(root.container_kind, JsonLazyKind::Object);
        assert!(!root.is_jsonl);
        assert_eq!(root.children.len(), 3);
        assert_eq!(root.children[0].key.as_deref(), Some("order_id"));
        assert_eq!(root.children[0].kind, JsonLazyKind::Number);
        assert_eq!(root.children[0].preview, "1844674407370955161");

        let items_node = &root.children[1];
        assert_eq!(items_node.kind, JsonLazyKind::Array);

        // Paginate items array: 2 at a time
        let page1 = inspect_json_children_small(
            sample.as_bytes(),
            items_node.start_byte,
            items_node.end_byte,
            0,
            2,
        )
        .unwrap();
        assert_eq!(page1.children.len(), 2);
        assert!(page1.has_more);

        let page2 = inspect_json_children_small(
            sample.as_bytes(),
            items_node.start_byte,
            items_node.end_byte,
            2,
            2,
        )
        .unwrap();
        assert_eq!(page2.children.len(), 1);
        assert!(!page2.has_more);

        // Read exact byte slice for item[2]
        let slice = read_json_node_small(
            sample.as_bytes(),
            page2.children[0].start_byte,
            page2.children[0].end_byte,
            4096,
        );
        assert_eq!(slice.content, r#"{"id": 3, "name": "gamma"}"#);
        assert!(!slice.truncated);
    }

    #[test]
    fn lazily_detects_and_paginates_jsonl_records() {
        let jsonl = "{\"a\":1}\n{\"a\":2}\n{\"a\":3}\n";
        let page1 = inspect_json_children_small(jsonl.as_bytes(), 0, 0, 0, 2).unwrap();
        assert!(page1.is_jsonl);
        assert_eq!(page1.container_kind, JsonLazyKind::Array);
        assert_eq!(page1.children.len(), 2);
        assert!(page1.has_more);

        let page2 = inspect_json_children_small(jsonl.as_bytes(), 0, 0, 2, 2).unwrap();
        assert!(page2.is_jsonl);
        assert_eq!(page2.children.len(), 1);
        assert!(!page2.has_more);
        let rec = read_json_node_small(
            jsonl.as_bytes(),
            page2.children[0].start_byte,
            page2.children[0].end_byte,
            4096,
        );
        assert_eq!(rec.content, r#"{"a":3}"#);
    }
}

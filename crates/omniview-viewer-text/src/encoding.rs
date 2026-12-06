use chardetng::EncodingDetector;
use encoding_rs::Encoding;

pub const SUPPORTED_ENCODINGS: &[&str] = &[
    // Unicode
    "UTF-8",
    "UTF-16LE",
    "UTF-16BE",
    // East Asian (CJK)
    "GB18030",
    "GBK",
    "Big5",
    "Shift_JIS",
    "EUC-JP",
    "ISO-2022-JP",
    "EUC-KR",
    // Western European
    "windows-1252",
    "ISO-8859-15",
    "macintosh",
    // Central European & Baltic
    "windows-1250",
    "ISO-8859-2",
    "windows-1257",
    "ISO-8859-13",
    // Cyrillic
    "windows-1251",
    "KOI8-R",
    "KOI8-U",
    "ISO-8859-5",
    "IBM866",
    // Greek & Turkish
    "windows-1253",
    "ISO-8859-7",
    "windows-1254",
    // Middle East
    "windows-1256",
    "ISO-8859-6",
    "windows-1255",
    "ISO-8859-8",
    // Southeast Asian
    "windows-874",
    "windows-1258",
];

/// Detects the most likely character encoding from an initial sample (<= 64 KB).
pub fn detect_encoding(sample: &[u8]) -> &'static str {
    if sample.is_empty() {
        return "UTF-8";
    }

    if let Some((enc, _)) = Encoding::for_bom(sample) {
        return canonical_name(enc);
    }

    if is_valid_utf8_prefix(sample) {
        return "UTF-8";
    }

    let mut detector = EncodingDetector::new();
    detector.feed(sample, sample.len() < 64 * 1024);
    let enc = detector.guess(None, true);
    canonical_name(enc)
}

fn is_valid_utf8_prefix(sample: &[u8]) -> bool {
    match std::str::from_utf8(sample) {
        Ok(_) => true,
        Err(err) => err.error_len().is_none() && err.valid_up_to() + 4 >= sample.len(),
    }
}

pub fn normalize_encoding_name(name: &str) -> Option<&'static Encoding> {
    Encoding::for_label(name.trim().as_bytes())
}

/// Resolves an encoding name chosen by the user (preserving explicit entries such as "GBK"
/// vs "GB18030" from `SUPPORTED_ENCODINGS`) or falls back to the canonical WHATWG name.
pub fn canonical_selected_name(requested: &str, enc: &'static Encoding) -> String {
    let trimmed = requested.trim();
    if let Some(&listed) = SUPPORTED_ENCODINGS
        .iter()
        .find(|&&item| item.eq_ignore_ascii_case(trimmed))
    {
        return listed.to_string();
    }
    canonical_name(enc).to_string()
}

fn canonical_name(enc: &'static Encoding) -> &'static str {
    match enc.name() {
        "UTF-8" => "UTF-8",
        "UTF-16LE" => "UTF-16LE",
        "UTF-16BE" => "UTF-16BE",
        "GBK" | "gb18030" => "GB18030",
        "Shift_JIS" => "Shift_JIS",
        "EUC-KR" => "EUC-KR",
        _ => enc.name(),
    }
}

pub fn resolve_encoding(encoding_name: &str) -> &'static Encoding {
    normalize_encoding_name(encoding_name).unwrap_or(encoding_rs::UTF_8)
}

/// Decodes raw bytes into UTF-8 using the pre-resolved encoding, borrowing directly for valid UTF-8.
pub fn decode_bytes_cow<'a>(
    bytes: &'a [u8],
    enc: &'static Encoding,
    at_file_start: bool,
) -> std::borrow::Cow<'a, str> {
    let sliced = if at_file_start {
        if enc == encoding_rs::UTF_8 && bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            &bytes[3..]
        } else if (enc == encoding_rs::UTF_16LE && bytes.starts_with(&[0xFF, 0xFE]))
            || (enc == encoding_rs::UTF_16BE && bytes.starts_with(&[0xFE, 0xFF]))
        {
            &bytes[2..]
        } else {
            bytes
        }
    } else {
        bytes
    };

    if enc == encoding_rs::UTF_8 {
        if let Ok(utf8) = std::str::from_utf8(sliced) {
            return std::borrow::Cow::Borrowed(utf8);
        }
    }

    let (decoded, _) = enc.decode_without_bom_handling(sliced);
    decoded
}

/// Decodes raw bytes into UTF-8 using the selected encoding, optionally stripping a leading BOM.
pub fn decode_bytes(bytes: &[u8], encoding_name: &str, at_file_start: bool) -> String {
    let enc = resolve_encoding(encoding_name);
    decode_bytes_cow(bytes, enc, at_file_start).into_owned()
}

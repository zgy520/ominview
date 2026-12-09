#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedCfi {
    pub spine_index: usize,
    pub block_index: usize,
    pub char_offset: Option<usize>,
    pub fragment: Option<String>,
}

/// Formats an EPUB CFI for `(spine_index, block_index)` without character offset.
pub fn format_epub_cfi(spine_index: usize, block_index: usize) -> String {
    let step = (spine_index + 1) * 2;
    format!("epubcfi(/6/{step}!/4/{block_index})")
}

/// Formats an EPUB CFI v2 including optional character offset inside the block.
pub fn format_epub_cfi_offset(
    spine_index: usize,
    block_index: usize,
    char_offset: Option<usize>,
) -> String {
    let step = (spine_index + 1) * 2;
    match char_offset.filter(|&c| c > 0) {
        Some(off) => format!("epubcfi(/6/{step}!/4/{block_index}:{off})"),
        None => format!("epubcfi(/6/{step}!/4/{block_index})"),
    }
}

/// Parses legacy (`epubcfi(/6/6!/4/14)`), CFI v2 (`epubcfi(/6/6!/4/14:28)`),
/// `[id]` assertions (`epubcfi(/6/6!/4/2[sec2]/1:12)`), and range CFIs (`epubcfi(p,s,e)`).
pub fn parse_epub_cfi_extended(cfi: &str) -> Option<ParsedCfi> {
    let trimmed = cfi.trim();
    let inner_raw = trimmed.strip_prefix("epubcfi(")?.strip_suffix(')')?;
    let effective = if let Some((prefix, rest)) = inner_raw.split_once(',') {
        let start_part = rest.split_once(',').map(|(s, _)| s).unwrap_or(rest);
        format!("{prefix}{start_part}")
    } else {
        inner_raw.to_string()
    };

    let (spine_part, loc_part) = effective.split_once('!')?;
    let step = spine_part
        .trim_start_matches("/6/")
        .split(['/', '['])
        .next()?
        .parse::<usize>()
        .ok()?;
    if step < 2 || step % 2 != 0 {
        return None;
    }
    let spine_index = (step / 2) - 1;
    let after_root = loc_part
        .strip_prefix("/4/")
        .unwrap_or(loc_part.trim_start_matches('/'));
    let (block_part, offset_part) = match after_root.split_once(':') {
        Some((b, o)) => (b, Some(o)),
        None => (after_root, None),
    };
    let block_index = block_part.split(['/', '[']).next()?.parse::<usize>().ok()?;
    let char_offset = offset_part
        .and_then(|o| o.split(['/', '[', ',']).next())
        .and_then(|digits| digits.parse::<usize>().ok());

    let fragment = extract_last_id_assertion(loc_part);
    Some(ParsedCfi {
        spine_index,
        block_index,
        char_offset,
        fragment,
    })
}

fn extract_last_id_assertion(loc_part: &str) -> Option<String> {
    let mut last: Option<String> = None;
    let mut cursor = 0usize;
    while let Some(rel_open) = loc_part[cursor..].find('[') {
        let start = cursor + rel_open + 1;
        let Some(rel_close) = loc_part[start..].find(']') else {
            break;
        };
        let raw = loc_part[start..start + rel_close].trim();
        let id = raw.split([';', ',']).next().unwrap_or("").trim();
        if !id.is_empty() {
            last = Some(id.to_string());
        }
        cursor = start + rel_close + 1;
    }
    last
}

/// Parses both legacy (`epubcfi(/6/6!/4/14)`) and CFI v2 (`epubcfi(/6/6!/4/14:28)`) forms.
pub fn parse_epub_cfi_full(cfi: &str) -> Option<(usize, usize, Option<usize>)> {
    let parsed = parse_epub_cfi_extended(cfi)?;
    Some((parsed.spine_index, parsed.block_index, parsed.char_offset))
}

/// Backward-compatible CFI parser returning `(spine_index, block_index)`.
pub fn parse_epub_cfi(cfi: &str) -> Option<(usize, usize)> {
    parse_epub_cfi_full(cfi).map(|(s, b, _)| (s, b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_legacy_and_offset_cfi_v2() {
        let legacy = format_epub_cfi(2, 14);
        assert_eq!(legacy, "epubcfi(/6/6!/4/14)");
        assert_eq!(parse_epub_cfi_full(&legacy), Some((2, 14, None)));

        let v2 = format_epub_cfi_offset(2, 14, Some(37));
        assert_eq!(v2, "epubcfi(/6/6!/4/14:37)");
        assert_eq!(parse_epub_cfi_full(&v2), Some((2, 14, Some(37))));
        assert_eq!(parse_epub_cfi(&v2), Some((2, 14)));
    }

    #[test]
    fn parses_id_assertions_and_range_cfis() {
        let with_id = parse_epub_cfi_extended("epubcfi(/6/6[ch3]!/4/10[sec2]/1:15)").unwrap();
        assert_eq!(with_id.spine_index, 2);
        assert_eq!(with_id.block_index, 10);
        assert_eq!(with_id.char_offset, Some(15));
        assert_eq!(with_id.fragment.as_deref(), Some("sec2"));

        let range = parse_epub_cfi_extended("epubcfi(/6/4!/4/8,/1:4,/1:20)").unwrap();
        assert_eq!(range.spine_index, 1);
        assert_eq!(range.block_index, 8);
        assert_eq!(range.char_offset, Some(4));
    }
}

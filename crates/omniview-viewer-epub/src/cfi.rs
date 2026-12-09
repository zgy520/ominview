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

/// Parses both legacy (`epubcfi(/6/6!/4/14)`) and CFI v2 (`epubcfi(/6/6!/4/14:28)`) forms.
pub fn parse_epub_cfi_full(cfi: &str) -> Option<(usize, usize, Option<usize>)> {
    let trimmed = cfi.trim();
    let inner = trimmed.strip_prefix("epubcfi(")?.strip_suffix(')')?;
    let (spine_part, loc_part) = inner.split_once('!')?;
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
    Some((spine_index, block_index, char_offset))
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
}

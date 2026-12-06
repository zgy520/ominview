use serde::{Deserialize, Serialize};
use std::io::Cursor;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ImageExifMetadata {
    pub orientation: u32,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub date_time: Option<String>,
    pub exposure_time: Option<String>,
    pub f_number: Option<String>,
    pub iso: Option<String>,
    pub focal_length: Option<String>,
}

impl Default for ImageExifMetadata {
    fn default() -> Self {
        Self {
            orientation: 1,
            camera_make: None,
            camera_model: None,
            date_time: None,
            exposure_time: None,
            f_number: None,
            iso: None,
            focal_length: None,
        }
    }
}

fn clean_display(raw: String) -> Option<String> {
    let trimmed = raw.trim().trim_matches('"').trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn read_tag_text(exif: &exif::Exif, tag: exif::Tag) -> Option<String> {
    let field = exif.get_field(tag, exif::In::PRIMARY)?;
    clean_display(field.display_value().with_unit(exif).to_string())
}

/// Extracts EXIF orientation (1..=8) and key camera metadata from encoded container bytes.
/// Returns default metadata cleanly if the container has no EXIF segment.
pub fn extract_exif(bytes: &[u8]) -> ImageExifMetadata {
    let mut cursor = Cursor::new(bytes);
    let Ok(parsed) = exif::Reader::new().read_from_container(&mut cursor) else {
        return ImageExifMetadata::default();
    };

    let orientation = parsed
        .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .filter(|&v| (1..=8).contains(&v))
        .unwrap_or(1);

    let date_time = read_tag_text(&parsed, exif::Tag::DateTimeOriginal)
        .or_else(|| read_tag_text(&parsed, exif::Tag::DateTime));

    ImageExifMetadata {
        orientation,
        camera_make: read_tag_text(&parsed, exif::Tag::Make),
        camera_model: read_tag_text(&parsed, exif::Tag::Model),
        date_time,
        exposure_time: read_tag_text(&parsed, exif::Tag::ExposureTime),
        f_number: read_tag_text(&parsed, exif::Tag::FNumber),
        iso: read_tag_text(&parsed, exif::Tag::PhotographicSensitivity),
        focal_length: read_tag_text(&parsed, exif::Tag::FocalLength),
    }
}

/// Returns true when EXIF orientation transposes image width and height (orientations 5..=8).
pub fn orientation_swaps_axes(orientation: u32) -> bool {
    matches!(orientation, 5..=8)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_cleanly_when_no_exif_present() {
        let meta = extract_exif(b"not an image");
        assert_eq!(meta.orientation, 1);
        assert!(meta.camera_make.is_none());
    }
}

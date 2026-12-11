use serde::{Deserialize, Serialize};

/// Cross-phase universal coordinate protocol shared by reading progress, annotations, and RAG citations.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ipc-contract", derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AnchorCoordinate {
    TextByteRange {
        start_byte: u64,
        end_byte: u64,
        line_hint: Option<u64>,
    },
    PdfPageRect {
        page_index: u32,
        x: f32,
        y: f32,
        w: f32,
        h: f32,
    },
    EpubCfi {
        spine_index: u32,
        cfi: String,
    },
    SpreadsheetCell {
        sheet: String,
        row: u32,
        col: u32,
    },
    OfficeParagraph {
        section_id: String,
        paragraph_index: u32,
    },
    MediaTimestamp {
        start_ms: u64,
        end_ms: Option<u64>,
    },
    WebSelection {
        css_selector: String,
        text_quote: String,
        url_fragment: Option<String>,
    },
    /// Open extension anchor for optional/third-party plugins without modifying `omniview-core`.
    Custom {
        format: String,
        payload: serde_json::Value,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchor_coordinate_round_trips_json() {
        let anchor = AnchorCoordinate::TextByteRange {
            start_byte: 1024,
            end_byte: 2048,
            line_hint: Some(42),
        };
        let encoded = serde_json::to_string(&anchor).expect("serialize anchor");
        assert!(encoded.contains("\"kind\":\"text_byte_range\""));
        let decoded: AnchorCoordinate = serde_json::from_str(&encoded).expect("deserialize anchor");
        assert_eq!(decoded, anchor);
    }
}

pub mod encoding;
pub mod index;
pub mod insights_port;
pub mod markdown;
pub mod matcher;
pub mod provider;
pub mod search;
pub mod session;

pub use encoding::SUPPORTED_ENCODINGS;
pub use index::TextLineSlice;
pub use insights_port::{TextInsightsFactory, TextInsightsPort, TextSessionBridge};
pub use matcher::{FilterCombineMode, SearchMatcher};
pub use provider::TextViewerProvider;
pub use session::{
    ReadViewportArgs, TailPollKind, TextDocumentInfo, TextTailPollResponse, TextViewerSession,
    TextViewportResponse,
};

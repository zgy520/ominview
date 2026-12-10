//! Renders a Markdown file to the reader's HTML, as the engine serves it to the reader. A dev
//! tool for `tests/bench/md_reader_bench.py`; not part of the app.
//!
//! `cargo run -p omniview-viewer-text --example render_markdown -- <in.md> <out.html>`
//!
//! Prints `{"render_ms": …, "html_bytes": …}` on success.

use std::process::ExitCode;
use std::time::Instant;

use omniview_viewer_text::markdown::render_markdown_safe;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let [input, output] = args.as_slice() else {
        eprintln!("usage: render_markdown <in.md> <out.html>");
        return ExitCode::from(2);
    };
    let source = match std::fs::read_to_string(input) {
        Ok(source) => source,
        Err(err) => {
            eprintln!("cannot read {input}: {err}");
            return ExitCode::FAILURE;
        }
    };
    let started = Instant::now();
    let html = render_markdown_safe(&source);
    let render_ms = started.elapsed().as_secs_f64() * 1000.0;
    if let Err(err) = std::fs::write(output, &html) {
        eprintln!("cannot write {output}: {err}");
        return ExitCode::FAILURE;
    }
    println!(
        "{{\"render_ms\": {render_ms:.1}, \"html_bytes\": {}}}",
        html.len()
    );
    ExitCode::SUCCESS
}

# Security Policy

## Privacy & Security Guarantees

OmniView is designed as a **local-first, zero-telemetry** document viewer:

- Local documents are never uploaded to external servers.
- EPUB and Office HTML content is sanitized through an `ammonia` allowlist and rendered under a strict Content Security Policy (CSP) without arbitrary script execution.
- VFS URI routing enforces scheme allowlists and prevents directory traversal.
- Native FFI boundaries (such as PDFium) validate pointers and catch unwinds cleanly.
- Local diagnostic logs are strictly scrubbed of document contents, raw file paths, and credentials.

## Supported Versions

| Version | Supported |
| :--- | :--- |
| `0.1.x` | :white_check_mark: |

## Reporting a Vulnerability

If you discover a security vulnerability (for example, HTML/XSS bypass in EPUB/Office rendering, path traversal, or FFI memory safety issue), please **do not** open a public issue with exploit details.

Instead, please report it privately via **GitHub Security Advisories** (`Security` tab -> `Report a vulnerability`) on the [zgy520/omniview](https://github.com/zgy520/omniview/security/advisories) repository. Include:

- Affected OmniView version and OS
- Minimal reproduction steps or sanitized proof-of-concept file
- Potential impact assessment

We will acknowledge receipt and work on a coordinated fix as quickly as possible.

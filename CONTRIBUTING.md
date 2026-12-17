# Contributing to Mira

Build both applications with the README instructions. Run the Rust tests, Android lint and the bridge test. For capture, negotiation or UI changes, run the browser integration test and include a test matrix with OS, browser or WebView version, negotiated codec and device model. Distinguish emulated capture from hardware tests.

Keep wire changes documented in ARCHITECTURE.md. Update dependency provenance and licence notices when introducing third-party code. Contributions to Mira must be distributable under GPL-3.0-only. Keep private keys, SDK directories, caches, debug builds and identifying network logs out of Git. See SECURITY.md for vulnerability reporting.

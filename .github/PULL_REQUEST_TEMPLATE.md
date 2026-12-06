## Summary

- What changed and why?

## Scope & Dependencies

- [ ] No unintended new dependencies added (or bundle/memory impact explicitly documented)
- [ ] Core crates (`crates/*`) remain headless and free of UI/shell dependencies
- [ ] All user-facing strings localized across all languages in `locales/manifest.json`

## Verification

- [ ] `cargo fmt --check`
- [ ] `cargo clippy --workspace --all-targets -- -D warnings`
- [ ] `cargo test --workspace`
- [ ] `pnpm --dir apps/desktop typecheck`
- [ ] `pnpm --dir apps/desktop test`
- [ ] `python tests/scripts/check_architecture.py`

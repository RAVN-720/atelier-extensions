# Monthly editions

Owns the twelve-month names, glyphs, hue/style mapping, month and pin resolution, attention chime notes and appearance settings UI. The `monthly-editions` feature contract is version 1; the `atelier-monthly-editions.settings` view is used by mobile settings and the desktop appearance popover.

Hosts retain the exact device-local `atelier.desktop.edition.v1` / `atelier.mobile.edition.v1` keys and numeric pin semantics. They validate the catalog and notes, apply only known theme attributes, and preserve base design tokens, dark mode and reduced-motion behavior. Provider absence resets to base glass without deleting a pin. The view emits `selectAppearance` (null or integer 0–11); hosts retain storage authority and reject other values. Client generations discard reads from obsolete requests or connections.

Edit the calendar in `rust/year.rs`. Run `sh rust/build.sh` with Rust 1.91.1 to regenerate the runtime catalog and settings labels. Run `npm run build` and `npm test` before packaging.

The Node feature reads legacy pins through an import-free Rust module. Run `sh ../../tools/feature-policy.sh` with Rust 1.100.1 and the wasm32-unknown-unknown target after changing `rust/policy.rs`. This leaves browser settings and device storage with the host.

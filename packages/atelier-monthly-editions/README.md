# Monthly editions

Owns the twelve-month names, glyphs, hue/style mapping, month and pin resolution, attention chime notes and appearance settings UI. The `monthly-editions` feature contract is version 1; the `atelier-monthly-editions.settings` view is used by mobile settings and the desktop appearance popover.

Hosts retain the exact device-local `atelier.desktop.edition.v1` / `atelier.mobile.edition.v1` keys and numeric pin semantics. They validate the catalog and notes, apply only known theme attributes, and preserve base design tokens, dark mode and reduced-motion behavior. Provider absence resets to base glass without deleting a pin. The view emits `selectAppearance` (null or integer 0–11); hosts retain storage authority and reject other values. Client generations discard reads from obsolete requests or connections.

Build `npm run build` and `npm run build:view`, then `npm pack --offline --ignore-scripts`. Test source is included but was not executed during migration.

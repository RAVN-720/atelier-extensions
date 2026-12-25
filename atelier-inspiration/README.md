# Atelier Inspiration extension

The desktop chip offers a small chore from a fixed pool. The user can accept it,
reroll up to three times, or snooze until local midnight. Accepting or dismissing
a round starts a three-hour cooldown. The result is drawn on-device.

Requires Atelier Extension API 1.12. The package contributes the chip trigger
and anchored panel as isolated browser views. The host chooses panel placement,
publishes desktop hit rectangles, and resolves priority between utilities. Both
views share one extension-scoped device value for cooldowns and acceptance
counts. The host imports the pre-extension local value on first access.

The archive ships compiled browser assets and needs no runtime dependencies or
workspace procedure grants.

```sh
npm run build
npm test
npm pack --offline --ignore-scripts
```

Edit rust/chores.tsv and run sh rust/build.sh to regenerate the card order and the lookup tables for rerolls. Keep each existing entry in its band and position so stored IDs remain stable.

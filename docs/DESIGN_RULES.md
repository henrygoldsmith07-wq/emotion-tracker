# Design rules — Reflect

The bar every screen is held to (Henry, 29 Dec 2026 — "Build beautiful UI like this in all apps").
Source pack: the Captain's `docs/ui-references.md` (KILO onboarding, Push, urvak, HephraUI, First Rep
Club, free-trainer, rehanxahmed tea timer, TalktoFit 3D), plus `unslop-ui-rules-parts1-5.md`,
`taste-rules-jaimintf.md` and `dark-mode-rules.md`.

## The bar

- One strong visual anchor per screen — a big number or a single headline — and everything else quiet.
- One accent colour per screen: the shared blue (`--accent`), on a calm ground (`--bg`).
- Big numerals in tabular figures; one idea per screen; short plain copy.
- Real surfaces: a thin light top edge on cards in dark mode, soft shadows, no coloured left borders.
- Dark theme follows the nine dark-mode rules: tinted black, closer surfaces lighter, softened
  semantic colours, ~90% white text, a thin light top edge.

## Tokens (src/app/globals.css)

| Token | Light | Dark |
| --- | --- | --- |
| `--bg` | `#f4f4f6` | `#0e1117` |
| `--surface` | `#ffffff` | `#161b23` |
| `--surface-2` | `#ececef` | `#1e2531` |
| `--line` | `#dcdce1` | `#2b3442` |
| `--ink` | `#131316` | `#e8ecf2` |
| `--accent` | `#1f4ed8` | `#7fa6ff` |
| `--on-accent` | `#ffffff` | `#0b1220` |

Theme choice lives in `src/lib/theme.ts` (System / Light / Dark, stored under `reflectTheme`),
applied as `data-theme` on `<html>` by the boot script in `src/app/layout.tsx` so there is no flash.

## Rules that keep coming up

1. Buttons on `bg-accent` use `text-onaccent`, never `text-white` — the accent is light in dark mode.
2. No uppercase eyebrow above a heading that already says the same thing.
3. Phone navigation is a bottom tab bar (`MainNav`); from `sm` up it sits inline in the header.
   `.nav-clearance` gives the last row room to scroll clear of the bar.
4. One accent colour per screen: state colours (`--review`, `--danger`, `--success`) mark an
   exception only.

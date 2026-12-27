# Kinloom Design System (Paper & Ink Edition)

Kinloom uses an archival Paper and Ink design language built for long-form family history reading, original record verification, and quiet legibility. Canonical tokens live in `packages/tokens/tokens.json` and compile to CSS custom properties in `packages/tokens/kinloom.css`. Every foreground and background pairing is verified to WCAG 2.2 AA and AAA by `npm run check:contrast`.

## Visual Direction

- **Materiality:** Unboxed cotton rag paper, hairline ink rules, matte archival photograph mats, and calm editorial hierarchy.
- **Family-first framing:** Every archive leads with the family's own name in the top bar. Kinloom appears only as a quiet footer colophon (`Built with Kinloom`).
- **Voice and vocabulary:** Reader copy follows `docs/ubiquitous-language.md` (Archive, Person Profile, Place Profile, Family Tree, Tree, Fan, Source Discrepancy, Evidence & Sources, Revision History, Research Batch).

## Color Palette

Cotton Rag `#F5EFE2` is Kinloom's intentional archival paper canvas in light mode, paired with high-contrast archival inks verified at 7:1+ (AAA) across body text, headings, badges, and diffs. In dark mode (`@media (prefers-color-scheme: dark)` and `:root[data-theme='dark']`), Kinloom uses the Warm Slate `#171614` (`charcoal-folio`) canvas with warm parchment inks (`#E4DDD0`, `#D7CEC0`) verified to WCAG 2.2 AA/AAA and APCA thresholds.

### Surfaces

| Token | Light Primitive | Light Hex | Dark Primitive | Dark Hex | Role |
| --- | --- | --- | --- | --- | --- |
| `--surface-canvas` | `cotton-rag` | `#F5EFE2` | `charcoal-folio` | `#171614` | Primary page paper ground |
| `--surface-card` | `rag-card` | `#FCF9F2` | `slate-card` | `#1F1D1A` | Elevated archival cards, photo mats, inputs |
| `--surface-subtle` | — | `#EFE8D8` | `slate-card` | `#1F1D1A` | Subtle tinted panels and secondary card surfaces |
| `--surface-linen` | `warm-linen` | `#EAE1CE` | `smoked-linen` | `#2A2723` | Secondary bands, subtle washes, map ground |
| `--surface-muted` | `warm-linen` | `#EAE1CE` | `smoked-linen` | `#2A2723` | Muted controls, grid hairlines, disabled fills |
| `--surface-header` | `archival-indigo` | `#1B2A41` | `parchment-heading` | `#E4DDD0` | Headings, active navigation, dark header bands |
| `--surface-chrome-bar` | `archival-indigo` | `#1B2A41` | `charcoal-folio` | `#171614` | Top bar and chrome band background |
| `--surface-action-primary` | `archival-indigo` | `#1B2A41` | `warm-brass` | `#F6D191` | Primary action button fill |
| `--surface-action-primary-hover` | `archival-indigo` | `#1B2A41` | `parchment-heading` | `#E4DDD0` | Primary action button hover fill |

### Ink, Accents, and Borders

| Token | Light Primitive | Light Hex | Dark Primitive | Dark Hex | Role |
| --- | --- | --- | --- | --- | --- |
| `--text-primary` | `iron-ink` | `#23272E` | `parchment-heading` | `#E4DDD0` | Primary body copy |
| `--text-secondary` | `warm-sepia` | `#4E4A42` | `warm-stone` | `#D7CEC0` | Metadata, captions, secondary labels |
| `--text-inverse` | `rag-card` | `#FCF9F2` | `charcoal-folio` | `#171614` | Text on Archival Indigo and primary accent fills |
| `--text-chrome-bar` | `rag-card` | `#FCF9F2` | `parchment-heading` | `#E4DDD0` | Text and icons on the top chrome bar |
| `--text-on-action-primary` | `rag-card` | `#FCF9F2` | `charcoal-folio` | `#171614` | Label text on primary action buttons |
| `--text-on-action-primary-muted` | `warm-linen` | `#EAE1CE` | `smoked-linen` | `#2A2723` | Secondary label text on primary action buttons |
| `--accent-primary` | `loom-ochre` | `#562E07` | `warm-brass` | `#F6D191` | Primary warm accent, active routes, center pins |
| — | `warm-brass` | `#F6D191` | `warm-brass` | `#F6D191` | UI `warm-brass` primitive in `tokens.json` (`brand/logo-mark-dark.svg` uses `#D89C56`) |
| `--accent-secondary` | `pine-moss` | `#244A3C` | `verdigris-sage` | `#7CC2A6` | Secondary botanical accent, local survey radius |
| `--action-focus` | `cobalt-ink` | `#1D4E89` | `archival-sky` | `#7DB6F2` | Keyboard `:focus-visible` outlines |
| `--status-conflict` | `seal-crimson` | `#7F231B` | `vermilion-tint` | `#F39287` | Source discrepancies, latest migration leg, destructive accents |
| `--jump-active-fg` | `loom-ochre` | `#562E07` | `warm-brass` | `#F6D191` | Active jump-nav and section indicator ink |
| `--border-strong` | `iron-ink` | `#23272E` | `parchment-heading` | `#E4DDD0` | High-emphasis rules |
| `--border-control` | `slate-taupe` | `#827A6A` | `pewter-taupe` | `#8E8577` | Interactive control and input borders |
| `--border-decorative` | `warm-linen` | `#EAE1CE` | `smoked-linen` | `#2A2723` | Subtle section dividers and hairlines |
| `--border-action-primary` | `archival-indigo` | `#1B2A41` | `warm-brass` | `#F6D191` | Primary action button border |

### Diffs and Provenance Badges

| Token | Light Primitive | Light Hex | Dark Primitive | Dark Hex | Role |
| --- | --- | --- | --- | --- | --- |
| `--diff-add-bg` | `sage-wash` | `#E2EFE7` | `slate-card` | `#1F1D1A` | Revision addition and success background |
| `--diff-add-fg` | `pine-moss` | `#244A3C` | `verdigris-sage` | `#7CC2A6` | Revision addition and success foreground |
| `--diff-del-bg` | `rose-wash` | `#F6E2DF` | `slate-card` | `#1F1D1A` | Revision deletion, error, and discrepancy pill background |
| `--diff-del-fg` | `seal-crimson` | `#7F231B` | `vermilion-tint` | `#F39287` | Revision deletion, error, and discrepancy pill foreground |
| `--badge-memory-bg` | `warm-linen` | `#EAE1CE` | `smoked-linen` | `#2A2723` | Family memory badge and transcript highlight background |
| `--badge-memory-fg` | `loom-ochre` | `#562E07` | `warm-brass` | `#F6D191` | Family memory badge foreground |
| `--badge-cited-bg` | `sage-wash` | `#E2EFE7` | `slate-card` | `#1F1D1A` | Cited original source badge background |
| `--badge-cited-fg` | `pine-moss` | `#244A3C` | `verdigris-sage` | `#7CC2A6` | Cited original source badge foreground |

## Typography

- **Editorial and UI body:** `Newsreader` (optical size, weights `400`, `500`, `600`, `700`, `400 italic`), falling back to `Georgia`, `'Times New Roman'`, `serif`.
- **Archival data, dates, coordinates, badges, and diffs:** `IBM Plex Mono` (weights `400`, `500`, `600`), falling back to `ui-monospace`, `'SFMono-Regular'`, `Menlo`, `monospace`.
- **Base body size:** `16.5px` with `line-height: 1.64`.
- **Editorial reading measure:** Cap running `Newsreader` prose containers to `max-width: 56ch` so rendered lines stay comfortably between 65 and 76 characters (strictly below 80 characters).
- **Type scale:**
  - Page titles (`h1` / `.folio-title`): `clamp(1.75rem, 2.8vw, 2.45rem)` (`28px` to `40px`), weight `600`, `line-height: 1.15–1.18`, `text-wrap: balance`.
  - Section headings (`h2` / `.section-heading`): `1.24rem–1.28rem` (`20px–21px`), weight `600`.
  - Card and entry headings (`h3`): `1rem–1.08rem` (`16.5px–18px`), weight `600`.
  - Body text (`p`): `0.94rem–1.02rem` (`15.5px–17px`), `text-wrap: pretty`.
  - Archival metadata, badges, and monospace controls: `0.72rem–0.84rem` (`12px–14px`), minimum rendered size `>= 12px` on mobile and desktop.

## Spacing, Shape, and Elevation

- **Spacing rhythm:** Tight `4px–8px` gaps inside control groups and badges; `12px–18px` between cards and list rows; `22px–32px` between page sections. Minimum `4px` vertical padding on tinted pills and status badges.
- **Border radii:**
  - `--radius-sm`: `2px` (inline pills, citation tags, map frames, print badges)
  - `--radius-md`: `4px` (family units, person cards, buttons, inputs, drawers)
  - Circular controls: `999px` / `9999px` (avatars, marriage hubs, pronunciation play buttons, pills)
- **Shadows:**
  - `--shadow-card`: `0 1px 3px rgba(35, 39, 46, 0.07)`
  - `--shadow-print`: `0 2px 10px rgba(35, 39, 46, 0.14), 0 1px 2px rgba(35, 39, 46, 0.08)`
  - `--shadow-active`: `0 6px 22px rgba(35, 39, 46, 0.13)`
- **Structural rules:**
  - Differentiate active family units in the Family Tree with a clean full-perimeter archival frame (`1.5px solid var(--surface-header)`) rather than a thick side-tab accent stripe.
  - Keep secondary sub-bands (such as `Died young` strips inside a family unit) flat and hairline-separated rather than nested bordered cards.

## Accessibility and Motion

- **Contrast:** WCAG 2.2 AA (`>= 4.5:1`) minimum everywhere and AAA (`>= 7.0:1`) on primary prose, metadata, badges, and diffs. Verified by `npm run check:contrast`.
- **Touch targets:** All interactive controls on mobile (`<= 768px`) maintain `>= 44px` tap height.
- **Focus:** Explicit `2px solid var(--action-focus)` with `2px` offset on `:focus-visible`.
- **Reduced motion:** Global `@media (prefers-reduced-motion: reduce)` rule disables transitions, animations, and smooth scrolling.
- **Print:** Dedicated `@media print` stylesheet strips navigation chrome and prints crisp dark ink on white paper.

## Mobile Above-the-Fold Chrome Budget (Poka-yoke)

Primary archival content must dominate the mobile viewport immediately above the fold on `390×844` and `360×800` screens. Every ceiling below is enforced automatically in CI by `e2e/above-the-fold-budget.spec.ts`:

| Route | Primary Content Target | `390×844` Ceiling |
| --- | --- | --- |
| `/` (viewer) | First `details[data-directory-group]` | `top <= 254px` (single-row control bar `<= 56px`) |
| `/` (authenticated editor) | First `details[data-directory-group]` with `+ Add Person` | `top <= 258px` (single-row control bar `<= 56px`) |
| `/places` | First `.places-directory-section` / `.place-ledger-row` | `top <= 230px` / `top <= 280px` |
| `/time` | First `.time-lane` | `top <= 262px` |
| `/person/:slug` | `section[aria-label="Biography"]` / `.person-header` | `top <= 410px` / `height <= 240px` |
| `/tree` | Diagram canvas (`main#main-content`) / toolbar / fan canvas | `top <= 20px` / toolbar `bottom <= 165px` / fan `top <= 165px` |
| `/map` | `.map-canvas` / map toolbar | `top <= 20px` / toolbar `bottom <= 186px` |

Enforce these structural chrome rules on every UI change:

- **Onboarding stays in menus:** Onboarding checklists belong inside the **Guide** or account menu, never as persistent banners or trigger pills on `/`.
- **No duplicate jump strips:** Never render a jump strip that repeats an immediately visible collapsed group list (keep `DirectoryJumpStrip` on `/` for `A-Z` letter jumps only).
- **One-in, one-out chrome rule:** Never stack a new toolbar band above primary content on mobile. Integrate secondary actions into the existing single-row control bar or collapse them into the mobile filter sheet.

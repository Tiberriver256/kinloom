import type { EmbeddedGuide } from '../types.js';

export const DESIGN_STANDARDS_GUIDE: EmbeddedGuide = {
  id: 'design-standards',
  command: 'design-standards',
  aliases: ['design', 'ux-standards'],
  category: 'standards',
  summary:
    'Paper & Ink design tokens, WCAG 2.2 AAA & APCA contrast rules, 12-metric rubric, and UI audit workflow',
  body: `# Kinloom Design Standards (Paper & Ink Edition)

Kinloom uses an archival **Paper & Ink** design language built for long-form family history reading, original-record verification, and quiet legibility. Every core view and plugin surface shares one token system, one contrast bar, and one twelve-metric design rubric.

## Materiality & Family-First Framing

- **Paper & Ink craft:** Unboxed cotton rag paper, hairline ink rules, matte archival photograph mats, and calm editorial hierarchy. Avoid stacked 1px card cages or competing status pills.
- **Family-first framing:** Every archive leads with the family's own name in the top bar. Kinloom appears only as a quiet footer colophon (\`Built with Kinloom\`).
- **Ubiquitous vocabulary:** Match reader-facing labels to \`docs/ubiquitous-language.md\` (Archive, Person Profile, Place Profile, Family Tree, Direct Line, Full Tree, List View, Chart View, Source Discrepancy, Evidence & Sources, Revision History, Research Batch).
- **GPS evidentiary labels:** Name archival materials using the three-layer taxonomy (**Original / Derivative / Authored** sources; **Primary / Secondary / Indeterminate** information; **Direct / Indirect / Negative** evidence) rather than \`primary source\` or \`secondary source\`.

## Design Tokens & Dual-Theme Parity

Canonical W3C DTCG 2025.10 tokens live in \`packages/tokens/kinloom.tokens.json\` and \`packages/tokens/kinloom.dark.tokens.json\`, sync to \`packages/tokens/tokens.json\`, and compile to CSS custom properties in \`packages/tokens/kinloom.css\`.

- **Never hardcode hex colors** in core or plugin stylesheets; bind every surface, ink, border, badge, and diff to semantic CSS variables (\`--surface-canvas\`, \`--text-primary\`, \`--accent-primary\`, etc.).
- **Independent light and dark palettes:** Light mode pairs Cotton Rag (\`#F5EFE2\`) with Iron Ink (\`#23272E\`) and Loom Ochre (\`#562E07\`). Dark mode pairs Charcoal Folio (\`#171614\`) with Parchment Heading (\`#E4DDD0\`) and Warm Brass (\`#F6D191\`). Never invert light colors mechanically.
- **Run token verification:** Execute \`npm run check:contrast\` after any token or stylesheet edit.

## Contrast, Typography & Motion Rules

- **WCAG 2.2 AA & AAA:** Maintain \`>= 4.5:1\` minimum everywhere and \`>= 7.0:1\` (AAA) on body prose, metadata, badges, and revision diffs.
- **APCA \`0.0.98G-4g-base-W3\`:** Verify perceptual lightness contrast (\`Lc\`) across light and dark themes. Guard against dark-mode large display text halation (\`DA-09-DARK-HALATION\` triggers when \`|Lc| > 90\` on text \`>= 24px\`).
- **Reading measure & type:** Use \`Newsreader\` for editorial copy (\`16.5px\`, \`line-height: 1.64\`, \`max-width: 56ch\` so lines stay between 65 and 76 characters) and \`IBM Plex Mono\` for dates, coordinates, badges, and diffs (minimum rendered size \`>= 12px\`).
- **Mobile ergonomics:** Maintain \`>= 44px\` tap height on all interactive controls at \`<= 768px\`, zero horizontal overflow (WCAG 1.4.10), and generous bottom scroll padding.
- **Keyboard focus & reduced motion:** Render \`2px solid var(--action-focus)\` with \`2px\` offset on \`:focus-visible\`. Honor \`@media (prefers-reduced-motion: reduce)\` by disabling spatial transitions, animations, and smooth scrolling.

## Twelve-Metric Design Quality Rubric

Score every UI surface across four pillars (twelve metrics total), anchored at Score 1 (severe failure) and Score 5 (exemplar craft):

1. **Pillar I — Clarity & IA (01–03):** Content-to-Chrome Yield, IA & Taxonomy Cohesion, Proportionality & Cognitive Load.
2. **Pillar II — Visual Craft & Design Systems (04–06):** Visual Hierarchy & Squint Clarity, Typographic Discipline, Geometric & Token Harmony.
3. **Pillar III — Ergonomics & Visual Calm (07–09):** Affordance & Signifiers, Spatial Calm & Negative Space, Contrast & Dual-Theme Parity.
4. **Pillar IV — Mobile, Microcopy & States (10–12):** Mobile Ergonomics & Zero Collision, Wayfinding & Microcopy, State Completeness (Ideal, Loading, Empty, Partial, Error) & Perceived Polish.

## Running Automated UI Audits & Screenshots

Verify live rendered views before opening a pull request. Never rely on static CSS inspection alone when a running preview is available:

\`\`\`bash
kinloom design-audit --url http://127.0.0.1:4173 --auto-routes --archetype editorial --themes light,dark
kinloom design-audit css --repo . --archetype editorial --json
kinloom screenshots --url http://127.0.0.1:4173 --routes /,/tree,/places --themes light,dark
\`\`\`

- Follow the **Living Privacy Rule**: capture screenshots and SARIF bundles only against public, redacted, or demo builds so living people are never exposed in shared artifacts.
- Deterministic findings (contrast, reflow, touch target bounds, focus occlusion, CSS token drift) always supersede subjective visual review.

## Reference Subguides

- \`kinloom guide design-standards/rubric\` — Complete 12-metric extreme anchors (Score 1 vs. Score 5) and pairwise comparison rules
- \`kinloom guide design-standards/tokens\` — Light and dark Paper & Ink palette tables, typography scale, spacing, radii, and shadows
- \`kinloom guide design-standards/checklist\` — Pre-merge visual and UX craft checklist for core and plugin UIs`,
  subguides: {
    rubric: `# Twelve-Metric Design Quality Rubric

Score every rendered surface using extreme anchors (Score 1 vs. Score 5) and swapped-order pairwise comparisons to prevent permissive scoring drift and position bias.

## Pillar I — Clarity & Information Architecture (Metrics 01–03)

- **01 Content-to-Chrome Yield:** Score 1: stacked chrome or banners consume more than 60% of the viewport and create a false floor. Score 5: primary archival content owns the first screen with immediate information scent.
- **02 IA & Taxonomy Cohesion:** Score 1: competing classification axes stack on one view or internal database jargon leaks into labels. Score 5: one coherent reader-centered taxonomy governs each view.
- **03 Proportionality & Cognitive Load:** Score 1: stacked toolbars and competing primary actions overwhelm small datasets. Score 5: controls scale proportionally with progressive disclosure (shrink, hide, embody).

## Pillar II — Visual Craft & Design Systems (Metrics 04–06)

- **04 Visual Hierarchy & Squint Clarity:** Score 1: under blur, competing boxes collapse into visual noise and deep links fail the Trunk Test. Score 5: unmistakable primary focal point with clean grid alignment.
- **05 Typographic Discipline:** Score 1: clashing typefaces, lines exceeding 80 characters, bold-plus-italic collisions, or ALL-CAPS multi-line headings. Score 5: restrained \`Newsreader\` and \`IBM Plex Mono\` scale, \`<= 56ch\` prose measure, quiet baseline rhythm.
- **06 Geometric & Token Harmony:** Score 1: ad-hoc hex colors, mismatched corner radii, or broken alignment under varying string lengths. Score 5: shared semantic radii (\`2px\` / \`4px\`), elevation, and spacing rhythms.

## Pillar III — Ergonomics & Visual Calm (Metrics 07–09)

- **07 Affordance, Signifiers & Predictability:** Score 1: interactive controls look identical to static text, or filters look identical to destructive actions. Score 5: distinct, unmistakable signifiers with reversible interactions.
- **08 Spatial Calm & Negative Space:** Score 1: nested 1px cage borders and redundant status pills crowd the reading column. Score 5: deliberate negative space and subtle surface shifts without decorative clutter.
- **09 Contrast & Dual-Theme Parity:** Score 1: muddy contrast on tinted surfaces, pure-white dark-mode halation (\`|Lc| > 90\` on \`>= 24px\` text), or broken theme parity. Score 5: independent light and dark palettes verified to WCAG 2.2 AA/AAA and APCA \`Lc\`.

## Pillar IV — Mobile, Microcopy & States (Metrics 10–12)

- **10 Mobile Ergonomics & Zero Collision:** Score 1: tap targets below \`44px\`, clipped \`360px\` headings, or horizontal overflow. Score 5: comfortable thumb reach, zero horizontal reflow failures, generous bottom scroll padding.
- **11 Wayfinding, Scent & Microcopy:** Score 1: vague link text, repeated site prefixes bloating \`h1\` titles, or contradictory voice. Score 5: concise, clear labels with strong information scent.
- **12 State Completeness & Perceived Polish:** Score 1: blank screens on empty results, cryptic error codes, or motion ignoring \`prefers-reduced-motion\`. Score 5: all five UI Stack states (Ideal, Loading, Empty, Partial, Error) feel intentional and calm.

## Swapped-Order Pairwise Protocol

1. Compare Pass 1 with \`(Option 1 = Baseline, Option 2 = Candidate)\` and allow \`TIE\`.
2. Compare Pass 2 with \`(Option 1 = Candidate, Option 2 = Baseline)\` and allow \`TIE\`.
3. Treat consistent winners as \`candidate_wins\` or \`reference_wins\`; mark contradictory passes as \`swapped_conflict\` (never as a blocking error).`,
    tokens: `# Paper & Ink Design Tokens & Dual-Theme Parity

Canonical tokens live in \`packages/tokens/tokens.json\` and compile to \`packages/tokens/kinloom.css\`. Always bind UI components to semantic CSS custom properties so light and dark themes stay in parity.

## Surface Tokens

| Semantic Token | Light Primitive & Hex | Dark Primitive & Hex | Role |
| --- | --- | --- | --- |
| \`--surface-canvas\` | \`cotton-rag\` \`#F5EFE2\` | \`charcoal-folio\` \`#171614\` | Primary page paper ground |
| \`--surface-card\` | \`rag-card\` \`#FCF9F2\` | \`slate-card\` \`#1F1D1A\` | Elevated archival cards, photo mats, inputs |
| \`--surface-linen\` | \`warm-linen\` \`#EAE1CE\` | \`smoked-linen\` \`#2A2723\` | Secondary bands, subtle washes, map ground |
| \`--surface-muted\` | \`warm-linen\` \`#EAE1CE\` | \`smoked-linen\` \`#2A2723\` | Muted controls, disabled fills |
| \`--surface-header\` | \`archival-indigo\` \`#1B2A41\` | \`parchment-heading\` \`#E4DDD0\` | Headings, active accents, dark header bands |
| \`--surface-chrome-bar\` | \`archival-indigo\` \`#1B2A41\` | \`charcoal-folio\` \`#171614\` | Top archive navigation bar |

## Ink, Accent & Border Tokens

| Semantic Token | Light Primitive & Hex | Dark Primitive & Hex | Role |
| --- | --- | --- | --- |
| \`--text-primary\` | \`iron-ink\` \`#23272E\` | \`parchment-heading\` \`#E4DDD0\` | Primary body copy |
| \`--text-secondary\` | \`warm-sepia\` \`#4E4A42\` | \`warm-stone\` \`#D7CEC0\` | Metadata, captions, secondary labels |
| \`--text-inverse\` | \`rag-card\` \`#FCF9F2\` | \`charcoal-folio\` \`#171614\` | Text on inverse and primary action fills |
| \`--accent-primary\` | \`loom-ochre\` \`#562E07\` | \`warm-brass\` \`#F6D191\` | Primary warm accent, active routes, center pins |
| \`--accent-secondary\` | \`pine-moss\` \`#244A3C\` | \`verdigris-sage\` \`#7CC2A6\` | Secondary botanical accent, survey radius |
| \`--action-focus\` | \`cobalt-ink\` \`#1D4E89\` | \`archival-sky\` \`#7DB6F2\` | Keyboard \`:focus-visible\` outlines |
| \`--status-conflict\` | \`seal-crimson\` \`#7F231B\` | \`vermilion-tint\` \`#F39287\` | Source discrepancies, destructive accents |
| \`--border-strong\` | \`iron-ink\` \`#23272E\` | \`parchment-heading\` \`#E4DDD0\` | High-emphasis rules |
| \`--border-control\` | \`slate-taupe\` \`#827A6A\` | \`pewter-taupe\` \`#8E8577\` | Interactive control and input borders |
| \`--border-decorative\` | \`warm-linen\` \`#EAE1CE\` | \`smoked-linen\` \`#2A2723\` | Subtle section dividers and hairlines |

## Diff & Provenance Badge Tokens

| Semantic Token | Light Hex | Dark Hex | Role |
| --- | --- | --- | --- |
| \`--diff-add-bg\` / \`fg\` | \`#E2EFE7\` / \`#244A3C\` | \`#1F1D1A\` / \`#7CC2A6\` | Revision additions and success status |
| \`--diff-del-bg\` / \`fg\` | \`#F6E2DF\` / \`#7F231B\` | \`#1F1D1A\` / \`#F39287\` | Revision deletions, errors, discrepancy pills |
| \`--badge-memory-bg\` / \`fg\` | \`#EAE1CE\` / \`#562E07\` | \`#2A2723\` / \`#F6D191\` | Family memory badges and transcript highlights |
| \`--badge-cited-bg\` / \`fg\` | \`#E2EFE7\` / \`#244A3C\` | \`#1F1D1A\` / \`#7CC2A6\` | Cited archival-record badges |

## Typography, Spacing & Shape

- **Typefaces:** \`Newsreader\` (weights \`400\`–\`700\`, \`400 italic\`; fallback \`Georgia, 'Times New Roman', serif\`) for editorial copy; \`IBM Plex Mono\` (weights \`400\`–\`600\`; fallback \`ui-monospace, 'SFMono-Regular', Menlo, monospace\`) for dates, coordinates, badges, and diffs.
- **Scale & measure:** Base body \`16.5px\` (\`line-height: 1.64\`, \`max-width: 56ch\` for running prose); \`h1\` \`clamp(1.75rem, 2.8vw, 2.45rem)\` with \`text-wrap: balance\`; \`h2\` \`1.24rem–1.28rem\`; \`h3\` \`1rem–1.08rem\`; metadata \`0.72rem–0.84rem\` (\`>= 12px\` floor).
- **Spacing rhythm:** \`4px–8px\` inside control groups and badges (\`>= 4px\` vertical padding on pills); \`12px–18px\` between cards and rows; \`22px–32px\` between page sections.
- **Radii & elevation:** \`--radius-sm: 2px\` (inline pills, citation tags, map frames); \`--radius-md: 4px\` (cards, buttons, inputs, drawers); \`9999px\` for circular controls. Use \`--shadow-card\`, \`--shadow-print\`, and \`--shadow-active\`.
- **Structural rules:** Frame Direct Line family units with \`1.5px solid var(--surface-header)\` around the full perimeter rather than a thick side-tab stripe. Keep secondary sub-bands flat and hairline-separated.`,
    checklist: `# Visual & UX Craft Checklist (Core & Plugin UIs)

Run through this checklist before merging any core view, component, or plugin route.

## Tokens & Dual-Theme Parity

- [ ] Zero hardcoded hex colors or ad-hoc font families; every color uses semantic CSS custom properties from \`packages/tokens/kinloom.css\`.
- [ ] Verified in both \`light\` (Cotton Rag) and \`dark\` (Charcoal Folio) modes with zero muddy washes or pure-white display halation (\`|Lc| <= 90\` on text \`>= 24px\`).
- [ ] \`npm run check:contrast\` passes with WCAG 2.2 AA (\`>= 4.5:1\`) everywhere and AAA (\`>= 7.0:1\`) on body text, metadata, badges, and diffs.

## Layout, Typography & Visual Calm

- [ ] Primary archival content owns the first viewport without stacked chrome or false floors.
- [ ] Running \`Newsreader\` prose is capped at \`max-width: 56ch\` (65–76 characters per line) and monospace metadata stays \`>= 12px\`.
- [ ] No nested 1px card cages or redundant status pills; secondary strips use flat hairline dividers.
- [ ] Family name leads the top bar; Kinloom branding stays in the footer colophon.

## Accessibility, Mobile & Motion

- [ ] Every interactive control at \`<= 768px\` has a tap target height \`>= 44px\` with zero horizontal overflow at \`360px\` (WCAG 1.4.10).
- [ ] Keyboard navigation displays a \`2px solid var(--action-focus)\` outline with \`2px\` offset on \`:focus-visible\`, unobstructed by sticky bars (WCAG 2.4.11/2.4.13).
- [ ] Animations and transitions disable cleanly under \`prefers-reduced-motion: reduce\`.
- [ ] Print styles (\`@media print\`) hide navigation chrome and output crisp dark ink on white paper.

## States, Privacy & Automated Verification

- [ ] All five UI Stack states (Ideal, Loading, Empty, Partial, Error) render intentional, helpful copy with zero dead ends.
- [ ] Living-person privacy holds across every route, preview card, and screenshot bundle.
- [ ] \`kinloom design-audit\` and \`kinloom screenshots\` run cleanly against a live preview with zero blocking SARIF regressions.`,
  },
};

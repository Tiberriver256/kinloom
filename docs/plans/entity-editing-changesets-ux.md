# Kinloom In-Context Entity Editing & Changeset UX Spec

**Status:** Approved UX Spec (v4 — Pure Archival Metadata + Smart Continuation & 1-Tap Separate Update)
**Scope:** The editing, creation, media upload, and deletion experience for Person, Place, Event, Source, Story/Narrative, and Media records — focused purely on recording structured archival change metadata (`change_kind` + short summary) and grouping related edits cleanly without burdening the author with downstream notification mechanics.
**Companion Plans:** `docs/plans/weekly-digest-and-changesets-plan.md`, `docs/plans/weekly-digest-maintainer-ux-design.md`
**Design System:** `packages/tokens/kinloom.css` & `WikiForms.module.css` (`Newsreader` for entity names/prose, `--font-ui` upright for controls/descriptions, `IBM Plex Mono` for compact tabular counts/IDs; `--radius-md` inputs/surfaces, `--border-decorative` passive dividers, `--border-control` interactive borders, `--control-height-touch: 44px`)

## 1. Core Principle: Clean Separation of Concerns (`減築` / `簡素`)

**The change author should never have to think about email notifications.** When someone edits a Person, Place, Event, Source, Story, or Photo, they are recording archival history — not configuring an email broadcast.

- **In the editor (`EntityEditDrawer` & creation modals):** Capture only **what changed** (short summary) and **what kind of change it is** (auto-inferred from the live field diff, adjustable in 1 step). Zero email checkboxes, zero email-delivery warnings, zero `"Queued for weekly email"` copy.
- **Downstream (`kinloom-weekly-digest`):** Weekly emails are compiled automatically from the structured metadata (`change_kind`, `title`, timestamps), Kinloom's fail-closed living-person privacy wall, and each family member's subscription preferences.

## 2. Smart Diff Summaries & Auto-Category Across All 6 Entity Types

Extract a shared `<RecordChangeCard />` component + pure `deriveEntityChangeSuggestion(entityType, mode: 'create' | 'edit' | 'delete', baseSnapshot, draft, citationChanged)` in `entityEditDrawerHelpers.ts` and mount it across `EntityEditDrawer`, Create modals, `MediaUploadDrawer`, and `EntityDangerZone`. For `source` and `media` (which currently use `JsonFallbackEditFields`), perform key-level diffing directly on `EntityPayload` (`citation`, `transcription`, `repository`, `caption`, `title`, `date_edtf`).

| Entity & Mode | Live Diff Signal | Inferred Type of Change | Example Auto-Suggested Summary (`5..120` chars) |
| --- | --- | --- | --- |
| **Person** (Create) | New person | `New Addition` (`addition`) | *"Added Sidney Jones to the family tree"* |
| **Person** (Edit) | Cited source attached + dates/events changed | `Research & Source` (`research`) | *"Updated Sidney Jones's birth year from 1880 Census"* |
| **Person** (Edit) | Bio / notes / spelling / dates fixed without new source | `Correction` (`fix`) | *"Updated Sidney Jones's birth year and biography"* |
| **Person** (Edit) | Only pronunciation / sort key / internal tag changed | `Minor Cleanup` (`chore`) | *"Updated pronunciation for Sidney Jones"* |
| **Place** (Create / Edit) | New place / coordinates or description updated | `New Addition` / `Correction` | *"Updated coordinates for Grand Rapids, Michigan"* |
| **Event** (Create / Edit) | New event / date or place updated | `Research & Source` / `Correction` | *"Added 1880 Residence event for Sidney Jones"* |
| **Source** (Create / Edit) | New archival source / transcription updated | `Research & Source` / `Correction` | *"Updated transcription for 1880 US Federal Census"* |
| **Story / Narrative** (Create or Edit) | New or expanded narrative | `Family Story` (`story`) | *"Added story: Winter on the Grand River"* |
| **Media / Photo** (Create / Edit) | New photo / caption or date updated | `New Addition` / `Correction` | *"Updated caption on 1912 porch photograph"* |
| **Any Entity** (Delete via `EntityDangerZone`) | Duplicate or cleanup removal | `Minor Cleanup` (`chore`) | *"Removed duplicate 1880 Residence event"* |

## 3. Drawer Anatomy & Progressive Disclosure

### 3.1 Header & Source Verification Polish
- **Drawer Header (`EntityEditDrawerSections.tsx:26`):** Replace *"Saved to family history — you can undo this anytime."* with:
  **`"Nothing changes until you select Save Changes — and you can undo anytime."`**
- **Source Verification (`EntityCitationFieldset`):** Soften genealogy jargon to plain family language:
  - Cited: **`"Backed by a record (census, certificate, newspaper, or book)"`**
  - Family memory: **`"Family story or personal memory (you can add a record later)"`**
  - Collapse `EntityCitationFieldset` to a compact 1-line summary (`Source: Family memory · Change`) during minor edits when no source is being added.

### 3.2 Borderless `<RecordChangeCard />` (Zero Email UI, Zero Visual Cages)
Mounted in `.wiki-edit-form` directly below `EntityCitationFieldset` and **above `EntityDangerZone`**. Sits directly on `--surface-card` with **zero outer card border**.

#### Default Collapsed View (90% of Edits — Zero Friction)
1. **Short Summary Input (`44px` height, `--radius-md`, `16px` font on mobile to prevent iOS auto-zoom):**
   - Label: **"Short summary of this change"** (or *"Short summary (optional)"* when `autoDefaultSummary` is present).
   - Remove HTML `required` and `minLength` whenever `autoDefaultSummary` is available (`required={!autoDefaultSummary}`); unify summary validation on **`5..120` characters** with a polite character counter appearing only at `<= 20` characters remaining.
   - Set `placeholder={autoDefaultSummary}` with a single quiet upright `--font-ui` helper line:
     `Leave blank to save as “Updated Sidney Jones's birth year from 1880 Census”.`
     *(Drops the redundant `Use:` chip when auto-fill handles blank submission.)*
2. **Compact 1-Line Change Type Strip (borderless `--surface-linen` tint, 1 line at `360px`):**
   - Shows the auto-inferred archival change type cleanly with a `44×44px` **`Change`** button (`--border-control`, `aria-expanded`, `aria-controls`):
     - `Change type: Research & Source` + **`Change`**
     - `Change type: Correction` + **`Change`**
     - `Change type: Minor Cleanup` + **`Change`**
   - *(Completely identical for living and deceased relatives — `PersonLivePreviewCard` already indicates `Private (Living)` without injecting email concepts into the editor.)*

#### Expanded `Change` Disclosure (~68px Compact Height)
Selecting **`Change`** opens a single native `<select>` (`44px` height, `--radius-md`, matching `EntityCitationFieldset`'s source picker — instant under `prefers-reduced-motion`):
- `New Addition — New person, place, or photo`
- `Family Story — New or expanded story or memory`
- `Research & Source — Census record, source, or event (Suggested)`
- `Correction — Fixed date, spelling, or detail`
- `Minor Cleanup — Tidying, spelling, or pronunciation`

## 4. Multi-Edit Grouping & Segmentation: Smart Continuation + 1-Tap Separate Update (`減築` / `ポカヨケ`)

To group multiple related edits on a single person into one clean change entry without introducing unpublished drafts, staging modes, or floating bars:

- **Instant Save on Every Edit:** Every **Save Changes** commits immediately to the archive with zero unpublished drafts and zero floating bottom chrome.
- **Smart Continuation Strip (Same Person, Same Source, Same Change Type):** When the same author opens another edit on the same person within an active **60-minute sliding idle window** (resetting on every save so slower keyboard, screen-reader, or photo-transcription sessions never split mid-task), `<RecordChangeCard />` replaces the blank summary form with a calm continuation strip:
  - Eyebrow: **`"Adding to your update from X min ago"`** + current change type & edit count.
  - Current grouped headline shown clearly, with two `>= 44px` actions: **`Edit summary`** (to broaden the headline as the session grows) and **`Start a separate update`** (1-tap segmentation into a fresh change entry).
- **Smart Auto-Segmentation (Automatic Split + 1-Tap Override):** Kinloom automatically defaults to a fresh separate update whenever the author:
  1. Switches to a different primary person,
  2. Switches to a different `change_kind` (for example, `Research & Source` → `New Addition` when uploading a photo), or
  3. Switches to a different archival source (for example, `1880 US Federal Census` → `Find a Grave`).
  A single quiet line explains the split with a 1-tap **`Add to previous update instead`** link if the author actually wants them combined.
- **Concurrency & Scoping Rule:** Active continuation windows are scoped strictly to `(author_id, primary_person_id)`. If another co-editor saves a revision on that person in between, the previous open changeset seals cleanly so concurrent authors never interleave edits into one entry.

## 5. Mobile `360×800` On-Screen Keyboard (OSK) & Sticky Footer Budget
- Under `@media (max-width: 768px)` in `WikiForms.module.css`:
  - `.wiki-edit-drawer-panel { width: 100vw; height: 100dvh; border-left: 0; }` (with `height: 100%` fallback).
  - `.wiki-edit-drawer-body { scroll-padding-top: 16px; scroll-padding-bottom: 24px; }`.
  - Add `.wiki-inline-actions :global(.pill-btn)` (`WikiChrome.module.css`) to `min-height: var(--control-height-touch)` (`44px`).
- Under `@media (max-height: 560px)` (OSK open):
  - Compact `.drawer-top` (`padding: 12px 16px 10px`, hiding `.wiki-drawer-subtitle` → `~56px`) and `.wiki-drawer-footer` (`<= 68px`, hiding non-warning hints), keeping `~342px` of clean scrollable space above the keyboard.

## 6. Person-First Post-Save Footer Swap & Forgiving `Undo`
- **State machine & focus handoff (`entityEditorMachine.ts`):**
  1. Allow `EDIT_FIELD` directly from `saved` → `editing.dirty` (clearing `summary` for the next edit).
  2. Add `UNDO_SAVE` → `reverting` state (calls `revertRevision`, updates `baseRevisionId` + `baseSnapshot`, and displays **`"Change undone."`** with a **`Re-open to edit`** button restoring the previous draft text; in Create mode, Undo soft-deletes the new entity and closes the drawer with a polite toast).
  3. Wrap the swapped footer confirmation copy in `<div role="status" aria-live="polite" aria-atomic="true">` and programmatically focus **`Done`** on entering `saved` (and **`Re-open to edit`** after `UNDO_SAVE`).
- **Persistent Post-Save Footer Swap (max 2 buttons, zero email copy):**
  - Standard record: **`"Saved changes to Sidney Jones."`** + subline **`"Recorded in Recent Changes · Research & Source"`** + **`Undo`** (ghost, `44px`) + **`Done`** (primary, `44px`).
  - Effective-living relative: **`"Saved changes to Alice Jones."`** + subline **`"Recorded privately in Recent Changes · Correction"`** + **`Undo`** + **`Done`**.

## 7. Stage 3 Prototype Playthrough Scenarios (Smart Continuation + Pure Archival Editing)
1. **Routine Person Edit (Zero Ceremony):** Open `Edit Sidney Jones` → update birth year to `1892` with `1880 US Federal Census` → select **Save Changes** → footer swaps in place (`Saved changes to Sidney Jones.`) with focus on **Done**.
2. **Smart Continuation (Same Source & Type):** Open `+ Add Event` (`1880 Residence`, same census source) → see `Adding to your update from moments ago` → select **`Edit summary`** to broaden the headline → save → verify Recent Changes shows **1 grouped entry (2 edits)**.
3. **Smart Auto-Split (Different Change Type):** Open `+ Upload Photo` (`1912 Jones family porch photograph`) → see automatic split (`New Addition` vs `Research & Source`) with 1-tap **`Add to previous update instead`** → save → verify Recent Changes shows **2 clean entries**.
4. **Forgiving `Undo` & `Re-open to edit`:** Select **`Undo`** in the swapped footer → verify **`Change undone.`** and select **`Re-open to edit`** confirming the previous draft is preserved.
5. **Dark Mode & Mobile `360px` Parity:** Toggle **Dark Mode** and **Mobile 360px** → open `Edit Sidney Jones` → verify full-width drawer, `>= 44×44px` touch targets, and clean dual-theme contrast.

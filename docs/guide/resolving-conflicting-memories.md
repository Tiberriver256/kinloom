# Preserve and resolve conflicting family memories

> **Canonical User Guide:** For step-by-step web instructions on editing records and handling simultaneous edits, read [Edit a record and resolve simultaneous edits](https://tiberriver256.github.io/kinloom/collaborating/edit-records-and-conflicts) in the published Kinloom End-User Guide (source: [`apps/docs/content/docs/collaborating/edit-records-and-conflicts.mdx`](../../apps/docs/content/docs/collaborating/edit-records-and-conflicts.mdx)). This companion guide covers preserving historical discrepancies in `data/events.yaml` (`alternate_dates`, `alternate_places`, `fact_conflicts`) and Family Notes workflows.

Every family has stories that don't quite line up. One cousin remembers a grandfather arriving in 1904, the federal census suggests 1906, and a headstone carves 1905. In Kinloom, you don't have to erase a relative's recollection to honor a historical record. This guide explains how to keep conflicting dates, places, spellings, and stories side by side—respectfully and transparently.

## Decide how to record a conflicting claim

Before you edit an existing entry, walk through the decision flow below. Preserving both claims protects family trust and leaves a clear trail for future researchers.

```mermaid
flowchart TD
  accTitle: Decision flow for handling conflicting family memories and records
  accDescr: A flowchart showing how to decide whether to add an alternate date, place, fact conflict, alternate spelling, or Family Note when two relatives or sources disagree.

  A[You find a date, place, name, or story that disagrees with an entry] --> B{Can you edit this archive?}
  B -- Yes --> C{Does it involve a name spelling?}
  B -. No, read-only viewer .-> R[Contact an archive editor or sign in via an active invite link]
  R -.-> G[Share your source or memory so an editor can record it]
  C -- Yes --> D[Add the spelling to alt_names on the Person Profile]
  C -- No --> E{Do you have a date, place, or fact conflict on an event?}
  E -- Yes --> F[Keep the best-supported claim and add alternate_dates, alternate_places, or fact_conflicts]
  E -- No --> H[Open Family Notes on the Person Profile and document both recollections]
  D --> I[Post a short note in Family Notes explaining the source]
  F --> I
  H --> J[Review together on Evidence and Sources]
  I --> J
```

## Preserve alternate dates, places, and facts side by side

When two sources disagree on an event, never delete one cousin's cited entry to replace it with another. Instead, keep the best-corroborated claim as the main event field and record every competing claim in Kinloom's discrepancy fields (`alternate_dates`, `alternate_places`, or `fact_conflicts` in `data/events.yaml`).

| Discrepancy type | YAML field | Example scenario | Description |
| --- | --- | --- | --- |
| Conflicting date | `alternate_dates` | Headstone says `1897` while birth certificate says `1898-04-12`. | Preserves competing EDTF dates alongside each source ID and explanation note. |
| Conflicting place | `alternate_places` | Census lists `Springfield, Illinois` while family memoir says `Decatur, Illinois`. | Preserves competing town, county, or state claims linked to their sources. |
| Conflicting fact or story detail | `fact_conflicts` | One cousin recalls Sidney Jones worked as a carpenter; a city directory lists him as a grocer. | Preserves competing non-date, non-place claims with a clear note for each source. |
| Alternate name spelling | `alt_names` (on Person) | Census enumerator wrote `Zhang Wei` as `Chang Way`. | Displays under **Also recorded as:** on the Person Profile and keeps search working for both spellings. |

Here is how an event in `data/events.yaml` preserves two competing birth years for Sidney Jones without hiding either one:

```yaml
- id: evt_sidney_jones_birth
  title: Birth of Sidney Jones
  scope: personal
  event_kind: point_event
  edtf_date: "1898-04-12"
  place_id: plc_springfield_il
  summary: "Born in Springfield, Illinois."
  sources:
    - source_id: src_il_birth_register_1898
      confidence: high
      citation_detail: "Sangamon County Birth Register, vol. 4, p. 118"
  alternate_dates:
    - edtf_date: "1897"
      source_id: src_oak_ridge_headstone
      note: "Headstone inscription reads 1897–1962; carved after death."
```

Kinloom automatically surfaces every event with `alternate_dates`, `alternate_places`, or `fact_conflicts` under **Evidence & Sources** > **Source Discrepancies**, displaying each entry under **Conflicting Claims Preserved Side by Side**.

## Discuss uncertainties in Family Notes without overwriting

Sometimes a disagreement isn't ready for a structured event field yet—for example, when two relatives remember different reasons why Alex Garcia left Chicago in 1928. Use **Family Notes** to capture those conversations right beside the Person Profile or Place Profile.

1. In the top navigation bar, go to **People** and select the Person Profile.
2. In the profile action bar, select **Family Notes**.
3. Enter a neutral, respectful note summarizing each relative's recollection and who shared it (for example, "Zhang Wei's granddaughter recalled the move happened in autumn 1928 after the factory fire; let's check the 1928 city directory next").
4. Select **Post Note** to save it to the discussion thread.

Every edit to a Person Profile, Place Profile, or Event also creates a numbered entry in **Revision History**. If someone accidentally overwrites a detail while trying to add a correction, go to **History** in the action bar and select **Revert** to restore the previous version without erasing the change log.

## Share corrections as a read-only relative

If you're browsing the archive through a public link or a read-only family invite link, you won't see the **Edit** button on a **Person Profile**. You still have two ways to contribute a correction or an alternate memory:

- **Sign in for lasting access:** If you opened an active family invite link, select **Sign in for lasting access** (in the top invite strip on computers, or in the **Archive menu** `☰` on phones) and sign in with Google or a magic link. Once signed in with an enrolled account, you can post in **Family Notes** (and editors can edit records).
- **Message your archive administrator:** If you prefer not to create an account, email or message the family member who maintains the archive with the person's name, the detail you remember differently, and any photo or clipping that supports it.

## Distinguish Source Discrepancies from Edit Conflicts

Kinloom uses two similar-sounding labels for very different situations:

- A **Source Discrepancy** is a historical disagreement between two records or family recollections (such as a 1897 headstone vs. an 1898 birth register). You preserve it intentionally so readers see the full evidence.
- An **Edit Conflict** (`HTTP 409`) is a technical collision that happens when two editors save changes to the same Person Profile at the exact same moment. Kinloom stops the second save so nobody's work is silently overwritten.

## Related topics

- [Cite family sources with the Genealogical Proof Standard](citing-family-sources.md)
- [Record and preserve family oral histories](recording-oral-histories.md)
- [Manage access control and living-person privacy](../admin/access-and-privacy.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

### Save fails with `HTTP 409` or shows a `Conflict` badge

Another editor saved a newer revision of the same record while your edit form was open. Kinloom keeps your unsaved edits in an inline **Edit Conflict** resolution panel inside the edit drawer and displays a **Field differences** table comparing **Server** and **Your draft**. Review the differences and choose one of the four built-in actions:

- **Rebase & Save Again:** Applies your edits on top of the latest server revision and saves immediately.
- **Rebase & Review in Editor:** Loads the latest server revision with your changes merged into the form so you can review and adjust fields before saving.
- **Accept Server Version:** Replaces your local draft with the latest server revision.
- **Discard Draft:** Closes the conflict without saving your unsaved edits.

### Recorded alternate date does not appear on the Source Discrepancies tab

Verify that the entry sits inside `alternate_dates`, `alternate_places`, or `fact_conflicts` on an event in `data/events.yaml` (not only inside free-text `summary` prose) and that its `source_id` matches an existing record in `data/sources.yaml`.

### You cannot see the `Family Notes` composer or `Edit` button

Your current session is read-only (anonymous visitor or temporary invite guest). Select **Sign in for lasting access** (in the top invite strip on computers, or in the **Archive menu** `☰` on phones) and sign in with an enrolled editor account, or ask your archive administrator to enroll your email address under **Site Administration**.

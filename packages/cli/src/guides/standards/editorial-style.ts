import type { EmbeddedGuide } from '../types.js';

export const EDITORIAL_STYLE_GUIDE: EmbeddedGuide = {
  id: 'editorial-style',
  command: 'editorial-style',
  aliases: ['editorial', 'archival-style', 'copy-standards'],
  category: 'standards',
  summary:
    'Institutional editorial & archival copy standards: GPS 3-layer taxonomy, EDTF vs. display dates, biographies, and UI copy',
  body: `# Kinloom Institutional Editorial & Archival Style Guide

Kinloom follows 116 institutional museum, archival, and genealogical copy standards so every family archive reads with warmth in public views and scholarly exactitude in citations and print apparatus.

## Two Editorial Registers

- **Public UI, interpretive copy, narratives, empty states, and onboarding:** Warm, active, spoken plain English. Anchor prose in concrete historical details before abstractions, average 15–20 words per sentence, split sentences above 30 words, and avoid institutional jargon or academic buzz-verbs.
- **Scholarly apparatus, citations, captions, and print editions:** Uncompromising genealogical and archival precision using the Genealogical Proof Standard (GPS) three-layer taxonomy, DACS devised titles, exact kinship and legal terms, and archival micro-typography.

## GPS Three-Layer Evidentiary Taxonomy (Hard Rule)

Never use \`primary source\` or \`secondary source\` in Kinloom UI labels, badges, filters, help copy, biographies, or print plates. Classify every record across three independent layers:

1. **Sources (the artifact):** **Original** (first recording of the event or claim), **Derivative** (copy, transcript, abstract, or index), or **Authored** (narrative synthesis compiled from multiple records).
2. **Information (each claim inside the source):** **Primary** (firsthand witness or participant), **Secondary** (hearsay or later report), or **Indeterminate** (informant unknown). Evaluate claim by claim: one death certificate can contain primary information for the burial date and secondary information for the deceased's parents.
3. **Evidence (relation to the research question):** **Direct** (explicitly answers the question), **Indirect** (requires combining with other claims), or **Negative** (meaningful absence where a record should exist).
4. **Conclusion tiers:** Map findings to the five GPS certainty tiers: \`Proved\`, \`Probable\`, \`Possible\`, \`Not Proved\`, and \`Disproved\`.

## Dates, Chronology & EDTF

- **Archival storage (EDTF):** Store structured dates in Extended Date/Time Format (\`1861-07-20\`, \`1850~/1863~\`, \`188X\`) so uncertainty survives round-trips.
- **Public display:** Ban all-numeric slash dates (\`12/8/1836\`, \`MM/DD/YYYY\`). Use \`DD Month YYYY\` (\`23 April 1564\`) or \`Month Day, Year\` without ordinals (\`July 20, 1861,\` with closing comma mid-sentence) consistently within a surface, and \`YYYY-MM-DD\` for technical timestamps.
- **Ranges & eras:** Use an en-dash (\`–\`) for closed ranges (\`1809–1865\`), never with \`between\` or \`from\` (write \`between 1850 and 1863\`). Spell out lowercase centuries (\`the nineteenth century\`). Write \`BCE\`/\`CE\` or \`BC\`/\`AD\` without periods (\`AD 50\`, \`third century AD\`).

## Narrative Tone, Ethics & Accessibility

- **Tense & voice:** Default to active voice. Use past tense for historical events (ban broadcast historical present) and present tense for surviving documents and artifacts. Limit exclamation points to at most one per page (Butterick's rule).
- **Source discrepancies:** Surface conflicting records transparently rather than smoothing them over; cite each source's layer and weigh the evidence in plain prose.
- **Reparative historical vocabulary:** Use \`enslaved person\` / \`enslaved people\` (adjective), \`enslaver\`, \`self-emancipated\` or \`fugitive from slavery\`, and \`born with slave status\` in modern curatorial prose while preserving verbatim wording inside quoted historical manuscripts.
- **Alt text & captions:** Never repeat visible captions or accession metadata in \`alt\` text, and ban \`Image of...\` or \`Photo of...\` lead-ins. Keep \`alt\` concise (15–30 words) and name medium only when materiality matters.
- **Micro-typography:** Use curly quotes (\`“\` \`”\` \`’\`) in prose, straight primes (\`′\` \`″\`) for measurements and coordinates, true en-dashes (\`–\`) for ranges, \`×\` for dimensions, and \`1980s\` (never \`1980's\`).

## Auditing Copy with \`kinloom style-audit\`

Run the biography and editorial profile against narratives, person pages, and archival copy, or run \`kinloom context <personId> --audit\` for a single-shot profile audit scoped to one deceased person:

\`\`\`bash
kinloom style-audit --profile biography
kinloom style-audit --profile biography --sarif
kinloom context <personId> --audit
\`\`\`

## Reference Subguides

- \`kinloom guide editorial-style/gps\` — GPS three-layer taxonomy, conclusion tiers, kinship/legal/codicological vocabulary, and DACS titles
- \`kinloom guide editorial-style/dates\` — EDTF vs. public display dates, ranges, epistemic qualifiers, Old Style double-dating, and eras
- \`kinloom guide editorial-style/biographies\` — Biographical narrative voice, source discrepancies, reparative vocabulary, and anti-IAE prose hygiene
- \`kinloom guide editorial-style/ui-copy\` — Public UI plain English, museum wall labels, alt text rules, and micro-typography`,
  subguides: {
    gps: `# GPS Three-Layer Taxonomy & Archival Vocabulary

Apply the Genealogical Proof Standard (GPS) three-layer model to every citation, badge, proof summary, and biographical claim.

## The Three Layers

| Layer | Allowed Terms | Question Answered |
| --- | --- | --- |
| **Source** | \`Original\`, \`Derivative\`, \`Authored\` | What is the physical or digital form of the record? |
| **Information** | \`Primary\`, \`Secondary\`, \`Indeterminate\` | Did the informant have firsthand knowledge of this specific claim? |
| **Evidence** | \`Direct\`, \`Indirect\`, \`Negative\` | How does this claim answer the specific research question? |

- Never collapse these layers into \`primary source\` or \`secondary source\`.
- Rate **Information** claim by claim. An original death certificate holds primary information for the burial date (reported by the undertaker) and secondary information for the deceased's birthplace (reported by a child who was not present).
- Map proof conclusions strictly to five tiers: \`Proved\`, \`Probable\`, \`Possible\`, \`Not Proved\`, and \`Disproved\`. Never write \`definitely\` when evidence supports \`probably\`.

## Genealogical, Legal & Kinship Exactitude

- **Maiden & unknown names:** Ban \`Unknown\`, \`UNK\`, or married surnames in birth-name fields. Use \`_____\`, \`—\`, or omit cleanly per context; enclose maiden surnames in parentheses chained chronologically when displaying married names.
- **Colonial false friends:** Verify historical meanings before modernizing: \`son-in-law\` often meant stepson; \`natural son\` meant biological legitimate son (not illegitimate); \`Jr.\` distinguished two living men of the same name regardless of father-son relation; \`relict\` meant widow whereas \`consort\` meant a wife whose husband still lived; \`Mrs.\` / \`Mistress\` marked social rank rather than marital status; \`Goodwife\` denoted a married woman of yeoman rank; \`dower\` (widow's life share) differs from \`dowry\` (marriage portion); \`devise\` transfers real property whereas \`bequeath\` transfers personal property; \`alias\` could signal a maternal surname or remarriage.

## Archival, Funerary & Codicological Precision

- **DACS Rule 2.3 devised titles:** Lowercase devised archival unit nouns (\`Lincoln family papers\`, \`county court records\`, \`collection on Michigan timber camps\`) and strip redundant prefixes such as \`Inventory of...\` or \`Finding aid for...\`.
- **Funerary terms:** Distinguish \`cenotaph\` (monument without remains) from \`grave\`, \`headstone\`, \`ledger\` (flat ground slab), \`table tomb\`, and \`epitaph\` (inscription text).
- **Manuscripts & bibliography:** Distinguish \`Autograph Letter Signed (ALS)\` from \`Letter Signed (LS)\` and \`Autograph Letter (AL)\`; \`transcript\` (verbatim copy) from \`extract\` (verbatim excerpt), \`abstract\` (condensed summary), and \`calendar\` (chronological list of summaries); \`uncut\` (untrimmed margins) from \`unopened\` (folded signatures still joined); \`broadside\` (printed one side) from \`broadsheet\` (both sides); \`obverse\`/\`reverse\` (coins, medals, seals) from \`recto\`/\`verso\` (bound leaves); \`provenience\` (archaeological findspot) from \`provenance\` (custodial history).`,
    dates: `# Archival EDTF vs. Public Display Dates

Preserve uncertainty in machine-readable EDTF while rendering unambiguous, human-readable dates in every public view and print plate.

## Format Standards

- **Ban all-numeric slash dates:** Never write \`12/8/1836\` or \`MM/DD/YYYY\` in prose, UI copy, captions, or tables.
- **Display register:** Use \`DD Month YYYY\` (\`23 April 1564\`) in genealogical and archival prose, or \`Month Day, Year\` without ordinals (\`July 20, 1861,\` with a closing comma after the year mid-sentence) consistently within a surface. Never use ordinal suffixes (\`July 20th, 1861\`).
- **Technical register:** Use ISO 8601 \`YYYY-MM-DD\` for logs, admin timestamps, and export filenames.
- **EDTF storage:** Store imprecise dates as EDTF (\`1850~\`, \`188X\`, \`1850/1863\`, \`[1852..1855]\`) rather than coercing them to \`January 1\` timestamps.

## Ranges & Connectors

- Use a true en-dash (\`–\`) with no spaces for closed numeric ranges (\`1809–1865\`), never a hyphen (\`-\`).
- Never pair an en-dash with \`between\` or \`from\`: write \`between 1850 and 1863\` and \`from 1917 to 1923\`.

## Epistemic Qualifiers & Historical Calendars

- **Public gallery register:** Translate Latinisms into plain English: write \`about 1842\` (not \`circa 1842\` or \`ca. 1842\`), \`ruled\` (not \`reg.\`), and \`active\` (not \`fl.\`).
- **Scholarly apparatus:** Differentiate epistemic qualifiers accurately: \`abt\` / \`ca.\` (approximate estimate), \`calc.\` (calculated from stated age at death), \`est.\` (editorial estimate from surrounding events), \`bef.\` (terminus ante quem), and \`after\` (terminus post quem).
- **Old Style double-dating:** Preserve Julian/Gregorian double-dating for English and British-colonial dates between 1 January and 24 March prior to 1752 (for example, \`11 February 1731/2\`).
- **Calendar boundaries:** Never apply the 1752 English calendar shift to Dutch New Netherland (Gregorian from 1582) or Scotland (1 January year-start from 1600).

## Centuries & Era Designations

- Spell out and lowercase centuries in prose (\`the nineteenth century\`, \`nineteenth-century portrait\`, \`late eighteenth-century deed\`).
- Omit periods in era abbreviations: \`BCE\`/\`CE\` or \`BC\`/\`AD\`. Place \`AD\` before a specific year (\`AD 50\`) and after a century (\`third century AD\`).`,
    biographies: `# Biographical Narrative Tone, Discrepancies & Historical Ethics

Write family biographies so readers can follow a human life clearly while seeing exactly how each claim rests on documented records.

## Narrative Voice & Tense Discipline

- **Active voice first:** Replace institutional passive constructions (\`was photographed by\`, \`was recorded as having lived\`) with concrete actors and verbs.
- **Past tense for historical events:** Narrate past lives and timelines in past tense; ban broadcast historical present (\`Lincoln wins the 1860 election\`).
- **Present tense for surviving artifacts:** Describe extant records, photographs, and monuments in present tense (\`The 1870 census sheet lists...\`, \`The ledger stone stands...\`).
- **Anti-IAE prose hygiene:** Remove International Art English nominalizations ending in \`-ity\` or \`-ability\` (\`visuality\`, \`spatiality\`, \`potentiality\`, \`globality\`), academic buzz-verbs (\`interrogates\`, \`subverts\`, \`imbricates\`, \`encodes\`, \`displaces\`), and weak hedges (\`serves to\`, \`functions to\`, \`might seem to\`).
- **Calm punctuation:** Follow Butterick's exclamation-point limit: at most one exclamation point per long article or page.
- **Keep researcher mechanics out of public prose:** Write biographies and family stories about the subject's life, not the researcher's discovery workflow. Move archival filing codes (Record Group, NAID, ARK, Enumeration District, Sheet, Dwelling, Sample Line, Form P87), raw entity or source IDs outside \`[^...]\` citations, and proof-process chatter (negative searches, GPS analysis headers, unsourced tree critiques, discovery phrasing) into structured source citations, \`extensions.research_notes\`, or \`kind: research_note\` narratives. Enforce this boundary automatically with \`kinloom style-audit --profile biography\`.

## Handling Source Discrepancies

- Present conflicting dates, spellings, or relationships openly instead of picking one silently.
- Name the exact records in conflict, distinguish each record's **Source** and **Information** layers, explain why one claim carries greater weight (or why the question remains \`Possible\` or \`Not Proved\`), and link to the underlying Source Discrepancy record.
- Distinguish documented family memories from contemporary records without dismissing oral history; tag oral accounts clearly as **Authored** or **Derivative** accounts carrying **Primary** or **Secondary** information depending on whether the speaker witnessed the event.

## Reparative & Ethical Historical Vocabulary (NARA / Yale / Foreman)

- Write **enslaved person** or **enslaved people** (adjective), never \`slaves\` as a noun in modern curatorial or biographical prose.
- Write **enslaver**, never \`master\`, \`slaveholder\`, or \`planter\` (when referring to enslavers) in modern voice.
- Write **self-emancipated** or **fugitive from slavery**, never \`runaway slave\`.
- Write **born with slave status**, never \`born a slave\`.
- Name enslaved individuals whenever records identify them, and credit **stolen labor, knowledge, and skills**.
- Prefer **community-sourced** over \`crowdsourced\`, and **United States** or **U.S.** over \`American\` for national claims.
- **Verbatim transcript integrity:** Never censor or silently alter quoted historical manuscripts; separate modern curatorial framing clearly from creator language.`,
    'ui-copy': `# Public UI Copy, Museum Labels, Alt Text & Micro-Typography

Keep public interface labels, gallery captions, and accessibility descriptions clear, scannable, and typographically disciplined.

## Public UI & Interpretive Copy (V&A Plain English)

- Address the reader naturally with \`we\` and \`you\` where helpful.
- Lead with concrete visual or historical anchors before abstract context.
- Target an average sentence length of 15–20 words; split sentences longer than 30 words.
- Translate Latin abbreviations in public views (\`about\` instead of \`ca.\`, \`ruled\` instead of \`reg.\`, \`active\` instead of \`fl.\`).
- Keep empty states, tooltips, and error notices calm and actionable—avoid cheerleading exclamation points.

## Museum Wall Labels & Captions

- Omit terminal periods on incomplete-sentence tombstone captions (\`Ambrotype portrait, about 1858, glass and silver emulsion\`).
- Include terminal periods on full-sentence interpretive captions.
- Keep visible provenance lines consistent: maker or creator, title, date, medium, dimensions (\`Height × Width × Depth\`), and repository or collection.

## Alt Text & Accessibility Hygiene (Cooper Hewitt / JSTOR)

- **Never duplicate visible captions or metadata** (maker, dates, dimensions, accession number) inside \`alt\` attributes.
- **Ban generic lead-ins:** Never start \`alt\` text with \`Image of...\`, \`Photo of...\`, or \`Picture of...\`. Name the medium only when materiality carries meaning (\`Daguerreotype portrait of...\`, \`Faded 1860 census sheet...\`).
- Keep \`alt\` concise (15–30 words), never use ALL CAPS, transcribe meaningful visible in-image text inside quotation marks, and avoid guessing unconfirmed identities.

## Micro-Typography & Punctuation (Butterick / Getty / MHRA)

- **Quotes vs. primes:** Use curly smart quotes (\`“\` \`”\` \`’\`) in editorial prose and straight primes (\`′\` \`″\`) for feet, inches, and geographic coordinates. Never use curly quotes for inches.
- **Decades & apostrophes:** Use a true downward apostrophe (\`’\`) for elided decades (\`’70s\`). Ban apostrophes in plural decades: write \`1980s\`, never \`1980's\`.
- **Dashes & symbols:** Use true en-dashes (\`–\`) for ranges (\`1809–1865\`), true em-dashes (\`—\`) for breaks (never \`--\`), and the proper multiplication sign (\`×\`, not \`x\`) in dimensions.
- **Nonbreaking spaces:** Bind symbols, titles, and measurements with nonbreaking spaces (\`\\u00A0\` or \`&nbsp;\`): \`§ 1782\`, \`Fig. 23\`, \`p. 42\`, \`6′ 10″\`.
- **Possessives, saints, Latinisms & vessels:** Singular nouns ending in \`-s\` or \`-z\` take \`'s\` (\`Hanks's\`, \`Jones's\`). Write \`Saint\` for saints, \`St.\` for English places and surnames (\`St. Louis\`), and hyphenated \`Saint-\` for French toponyms. Set \`cf.\`, \`e.g.\`, \`etc.\`, \`ibid.\`, and \`i.e.\` in roman type; set \`sic\` in italics inside roman brackets (\`[*sic*]\`); never combine \`e.g.\` with \`etc.\`. Italicize ship names without italicizing the prefix (\`USS *Monitor*\`, never \`the HMS ...\`).`,
  },
};

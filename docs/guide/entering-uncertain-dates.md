# Recording approximate and uncertain historical dates

> **Canonical User Guide:** For step-by-step web instructions, read [Enter approximate or uncertain historical dates](https://tiberriver256.github.io/kinloom/collaborating/uncertain-dates) in the published Kinloom End-User Guide (source: [`apps/docs/content/docs/collaborating/uncertain-dates.mdx`](../../apps/docs/content/docs/collaborating/uncertain-dates.mdx)). This companion guide covers deep-dive EDTF notation, interval rules, and century or BCE edge cases.

Historical records rarely agree on exact dates. A census sheet might list Sidney Jones as born "about 1884," a gravestone might show only a year for Zhang Wei, or an older adult relative might recall that Alex Garcia moved "sometime in the 1940s."

Kinloom stores historical dates using **Extended Date/Time Format (EDTF)**—an archival standard designed for approximate, partial, and uncertain dates. When you enter a date in Kinloom, it sorts accurately on your **Life Timeline** and **Family Tree** while displaying in plain, readable language for family readers.

## Everyday historical dates reference

You can enter either standard EDTF strings or everyday phrases (such as `about 1842` or `1840s`) in Kinloom's person date fields. When you enter an everyday phrase, Kinloom converts it to EDTF automatically and shows a live preview beneath the field.

Always use hyphens between year, month, and day (`YYYY-MM-DD`). Unhyphenated dates such as `20050924` aren't valid in EDTF.

| What your record says | What to enter | How Kinloom displays it |
| --- | --- | --- |
| Exact date: April 12, 1985 | `1985-04-12` | `12 Apr 1985` on profiles and timelines (`April 12, 1985` in form preview) |
| Month and year: April 1985 | `1985-04` | `Apr 1985` on profiles and timelines (`April 1985` in form preview) |
| Year only: 1985 | `1985` | `1985` |
| About or circa 1884 (approximate) | `1884~` | `c. 1884` in archival views; `about 1884` in public labels |
| Possibly 1984 (uncertain) | `1984?` | `est. 1984` in archival views; `estimated 1984` in public labels |
| Uncertain and approximate: around 1789 | `1789%` | `c. 1789` in archival views; `about 1789` in public labels |
| Decade: the 1980s | `198X` | `1980s` |
| Before 1820 (open start) | `/1820` | `Bef. 1820` in archival views; `before 1820` in public labels |
| After 1964 (open end) | `1964/` | `Aft. 1964` in archival views; `after 1964` in public labels |
| Continuous time span: August 1906 through December 1910 | `1906-08/1910-12` | `Aug 1906 – Dec 1910` |

## Entering a historical date on a Person Profile

Follow these steps to record a birth or death date for a relative:

1. In the top navigation bar, go to **People** and select the relative's name to open their **Person Profile**.
2. In the profile header, select **Edit**.
3. Under **Birth date (optional)** or **Death date (optional)**, enter an EDTF date (such as `1884~` or `188X`) or a plain phrase (such as `about 1884` or `1880s`).
4. Check the green checkmark preview beneath the field (for example, `✓ About 1884` or `✓ 1880s`) to confirm Kinloom read your date as intended.
5. Recommended. Enter a short edit summary naming the record you consulted (such as `"1900 US Federal Census"`), then select **Save to Archive** or **Save Changes**.

## Telling time spans apart from uncertain ranges

One of the most common mix-ups in genealogy is confusing a **continuous time span** with a **single event whose exact date is uncertain**.

- **Use a slash (`/`) for a time span (duration):** Write `1890/1895` or `1906-08/1910-12` when something lasted across the whole period—for example, Sidney Jones living in a town from August 1906 through December 1910.
- **Use brackets (`[..]`) in EDTF research notes for a single-event uncertain range:** In the full EDTF specification, `[1890..1895]` or `[1931,1932]` means **one** event happened at some point inside that window—for example, Zhang Wei's birth occurred in one year between 1890 and 1895.

| Situation | EDTF notation | Meaning |
| --- | --- | --- |
| Alex Garcia lived at a homestead from 1890 through 1895 | `1890/1895` | Continuous five-year duration |
| Zhang Wei was born in one unknown year between 1890 and 1895 | `[1890..1895]` | Single event falling within a bounded candidate window |
| Sidney Jones married in either 1931 or 1932 | `[1931,1932]` | Single event limited to two candidate years |

> **Note:** Kinloom's **Person Profile** date fields and timeline parser sort and display slash intervals (`1890/1895`), open intervals (`/1820`, `1964/`), decades (`188X`), and trailing qualifiers (`~`, `?`, `%`). If your evidence points to a bracketed candidate set (`[1890..1895]`), an EDTF Level 2 component qualifier (`2004-(06)?-11`), or a season code (`2001-21` for Spring 2001), record the nearest supported EDTF decade or slash interval in the date field and note the exact candidate window in the event summary or **Family Notes**.

### Choosing bounded ranges and handling missing end dates

If you know the outer limits of an uncertain date, prefer a bounded window over a bare `?`. Writing `1914?` leaves open *any* alternative year if 1914 turns out to be wrong, whereas recording the bounded window (`1912/1916` in an event field, or `[1912..1916]` in research notes) preserves what the evidence actually rules out.

If a historical record gives only the start of a residence, school enrollment, or membership without showing when—or whether—it ended, don't guess an end date. Enter an open-ended interval such as `1964/` (displayed as `Aft. 1964` or `after 1964`) or leave the end date blank.

## Century offsets and BCE year-zero rules

> **Warning:** Two EDTF numbering rules surprise almost everyone the first time they encounter them. Double-check century wildcards and ancient BCE dates before saving.

| EDTF string | Years covered | Common mistake to avoid |
| --- | --- | --- |
| `188X` | `1880` through `1889` | Correct for the 1880s (one `X` stands for one decade digit) |
| `18XX` | `1800` through `1899` (**19th century**) | Doesn't mean the 18th century; use `17XX` for `1700` through `1799` |
| `19XX` | `1900` through `1999` (**20th century**) | Doesn't mean the 19th century; use `18XX` for `1800` through `1899` |
| `0000` | `1 BCE` | Astronomical EDTF includes a year zero; `0000` isn't a blank date |
| `-0001` | `2 BCE` | Negative EDTF years are offset by one from historical BCE labels |
| `-03XX` | `400 BCE` through `301 BCE` (**4th century BCE**) | Negative century wildcards also shift by one year |

Kinloom's **Person Profile** form validates modern genealogical years from `1000` through the current year. For deep-ancestry or historical timeline entries using negative years (such as `-0050`), Kinloom's archival display formatter renders `50 BCE`.

## Related topics

- [Protecting living relatives in your family archive](protecting-living-relatives.md)
- [Importing and exporting family trees with GEDCOM](importing-and-exporting-gedcom.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

### "Try a year like 1845, “June 14, 1845”, or “about 1842”."

Kinloom couldn't recognize the date format you entered in **Birth date (optional)** or **Death date (optional)**. Check for unhyphenated numbers (`20050924`), typos in month names, or unsupported Level 2 brackets (`[1890..1895]`). Re-enter the date using `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, `188X`, or a trailing `~` or `?`.

### "Year 2099 is in the future — enter 2026 or earlier."

The year you entered is later than the current calendar year. Check for a transposed digit (for example, `2084` instead of `1984`) and re-enter the corrected year.

### "Death date is earlier than birth date. Double-check the dates."

The death date you entered falls before the birth date on the same **Person Profile**. Verify both dates against your **Original** or **Derivative** source records, and make sure the birth and death fields aren't swapped.

### "Lifespan of 130 years exceeds 125 years — double-check for a typo before saving."

Kinloom flags lifespans longer than 125 years to catch century typos (such as `1815` instead of `1915`) or two relatives with the same name merged into one **Person Profile**. Confirm both dates against your source records before saving.

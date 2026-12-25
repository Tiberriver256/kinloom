# Record and preserve family oral histories

> **Canonical User Guide:** For step-by-step web upload instructions, read [Upload photos, scans, audio, or video](https://tiberriver256.github.io/kinloom/collaborating/upload-media) in the published Kinloom End-User Guide (source: [`apps/docs/content/docs/collaborating/upload-media.mdx`](../../apps/docs/content/docs/collaborating/upload-media.mdx)). This companion guide covers interview preparation, spoken consent, recording gear, and `data/media.yaml` transcript configuration.

Spoken stories capture voices, humor, and everyday details that official certificates never record. This guide walks you through preparing for a family interview, recording clear audio, protecting living relatives' privacy, and attaching both the audio file and transcript to a Person Profile in Kinloom.

## Prepare for a family interview

Good interviews feel like warm conversations rather than formal interrogations. When you interview older adults in your family, comfort and pacing matter more than getting through a long checklist.

- **Choose a quiet, familiar room:** Turn off fans, televisions, and notification chimes. A kitchen table or living room with soft furniture reduces echo and helps your relative relax.
- **Share three to five themes in advance:** Send a short note a few days ahead so your relative can pull out photo albums or jog their memory. Focus on open-ended prompts such as "What did your childhood kitchen smell like?" or "How did Sidney Jones travel to work?"
- **Plan for short sessions:** Aim for 30 to 45 minutes per sitting. If your relative gets tired or wants to continue another day, pause and schedule a second session.
- **Bring tactile memory prompts:** Old photographs, letters, or a map of a hometown often spark specific recollections that direct questions miss.

## Confirm consent and check living-person privacy

Before you press record, explain where the recording will live and who can listen to it. Recording a brief spoken consent at the start of the audio file keeps permission attached to the story permanently.

> "Today is March 15, 2024. I'm Alex Garcia, speaking with my great-aunt about her memories of Sidney Jones. Do I have your permission to record our conversation and add it to our family archive?"

Keep two privacy rules in mind before you upload:

1. **Kinloom blocks media linked to living people by default.** In `ARCHIVE_MODE=public`, or in `ARCHIVE_MODE=private` with the default `privacy.stripLivingPortraits: true`, Kinloom checks every linked person against the Living Privacy Rule when you upload an audio file. If a recording links to anyone marked living—or anyone without a death date who falls inside the 101-year living cutoff—the upload fails with `422 LIVING_MEDIA_FORBIDDEN` before any bytes reach storage. Private archives can set `privacy.stripLivingPortraits: false` to allow living-linked API or CLI uploads (the browser uploader still blocks living targets), though public builds, podcast feeds, and PDF/EPUB exports remain strictly fail-closed.
2. **Audio cannot be automatically redacted in public archives.** Kinloom scrubs living relatives' names from written narratives in `ARCHIVE_MODE=public` builds, but it cannot bleep spoken names out of an audio track. If your interviewee mentions living children or grandchildren by name, either trim those segments before uploading or keep your archive in `ARCHIVE_MODE=private`.

Always link an uploaded Oral History recording to the **deceased ancestor** the story is about, and credit the living interviewee in the caption or provenance note only with their permission (or by relationship, such as "Recorded with a granddaughter of Sidney Jones").

## Record clear audio on everyday gear

You don't need studio equipment to preserve a voice for future generations. A smartphone voice recorder or a portable digital recorder works well when positioned carefully.

- **Place the microphone close to the speaker:** Set your phone on a folded towel or small stand about eight to 12 inches from your relative, angled toward them. A soft surface dampens table bumps and mug clinks.
- **Run a 15-second test:** Record a few test sentences and play them back with headphones so you catch background hum or low volume before the real conversation starts.
- **Save an archival master copy:** Export the recording in one of Kinloom's four supported audio formats (`MP3`, `M4A`, `OGG`, or `WAV`), and keep an untouched backup copy on a second drive.

| Audio format | File extension | MIME type | Description |
| --- | --- | --- | --- |
| MP3 | `.mp3` | `audio/mpeg` | Smallest file size and broadest browser playback support for long interviews. |
| M4A (AAC) | `.m4a` | `audio/mp4` | Default format from iPhone Voice Memos and many modern recorders. |
| Ogg Vorbis | `.ogg` | `audio/ogg` | Open-source compressed format supported across desktop and Android browsers. |
| WAV | `.wav` | `audio/wav` | Uncompressed archival audio; best for short clips or offline master backups. |

## Upload an Oral History in Kinloom

Before you upload, confirm that you're signed in as an editor or administrator and that the target Person Profile belongs to a deceased ancestor.

1. In the top navigation bar, go to **People** and select the deceased ancestor's Person Profile.
2. Scroll between **Biography** and **Life Timeline** to **Photos & Documents** and select **Add Photo** (or open `⋯` **More Actions** near the top; on desktop, **Add Photo** also appears directly in the profile action bar when a profile has zero photos).
3. In the **Add a Photo or Document** dialog, select your audio file. Kinloom automatically sets the media category to **Oral History** when it detects an audio file.
4. Enter a clear **Caption** that names the subject, topic, and recording year (for example, `Memories of Sidney Jones's general store, recorded March 15, 2024`).
5. Optional. Enter an approximate or exact date in **Approximate date (optional)** (such as `194X` for the era described, or `2024-03-15` for the interview date) and add recording provenance in **Short note**.
6. Select **Upload Photo** to store the audio file and add it to the **Photos & Documents** section of the Person Profile.

Once uploaded, readers can play the recording directly inside Kinloom's built-in **Oral History** audio player from either the Person Profile or **Evidence & Sources** > **Photos & Documents**.

## Attach a transcript and link a Family Story

A written transcript makes an interview searchable, accessible to relatives who are deaf or hard of hearing, and easier to read on a phone without headphones. You can draft a transcript with speech-to-text software, then listen back once to correct family surnames, town names, and dates.

If you manage your archive's YAML files directly, attach a plain-text transcript file to the recording in `data/media.yaml` using `transcript_url`:

```yaml
- id: med_sidney_jones_store_oral_history
  kind: audio_oral_history
  person_id: per_sidney_jones_1898
  file: /media/audio/sidney-jones-store-2024.mp3
  mime_type: audio/mpeg
  duration_seconds: 1420
  transcript_url: /media/transcripts/sidney-jones-store-2024.txt
  caption: "Memories of Sidney Jones's general store, recorded March 15, 2024"
  date_edtf: "2024-03-15"
  provenance: "Interview conducted by Alex Garcia in Springfield, Illinois"
```

When an interview covers several relatives or a memorable family milestone, you can also publish the edited transcript as a **Family Story** (`kind: family_story` or `kind: memoir` in `data/narratives.yaml`) and list every deceased relative mentioned in `person_ids`. That links the story automatically to each ancestor's Person Profile under **Family Stories**.

## Related topics

- [Cite family sources with the Genealogical Proof Standard](citing-family-sources.md)
- [Preserve and resolve conflicting family memories](resolving-conflicting-memories.md)
- [Manage access control and living-person privacy](../admin/access-and-privacy.md)
- [Kinloom ubiquitous language](../ubiquitous-language.md)

## Troubleshooting

### Upload fails with `422 LIVING_MEDIA_FORBIDDEN`

Kinloom rejected the file because it links to a person classified as living under the Living Privacy Rule (active in `public` mode and by default in `private` mode when `privacy.stripLivingPortraits` is `true`). Link the Oral History recording to a deceased ancestor's Person Profile instead, or mark the ancestor as **Deceased ancestor** and add a verified `death_edtf` value (or an estimated historical birth decade such as `188X`). On a private archive, an administrator can also set `privacy.stripLivingPortraits: false` in `kinloom.config.yaml` to allow living-linked API or CLI uploads (the browser uploader still blocks living targets) while keeping public builds, podcast feeds, and PDF/EPUB exports fail-closed.

### Upload fails with `415 UNSUPPORTED_MEDIA_TYPE`

Kinloom checks each uploaded file's header bytes against its allowed formats (`MP3`, `M4A`, `OGG`, and `WAV` for audio). If your recorder saved a `.amr`, `.wma`, or `.caf` file, convert it to `.mp3` or `.m4a` and upload the converted file.

### Audio player does not show a transcript link

Verify that `transcript_url` in `data/media.yaml` points to an existing same-origin text file (for example, `/media/transcripts/sidney-jones-store-2024.txt`) and rebuild or sync your archive.

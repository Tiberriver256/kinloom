export const STORIES_HELP = `Usage: kinloom stories <subcommand> [options]

Subcommands:
  init      Scaffold a typed Specialty Story workspace (story.json, style.json, assets/)
  validate  Run structural, timing, citation, and asset QA checks on a story bundle
  build     Validate and compile a story into portable JSON and self-contained HTML
  publish   Publish a validated story to a local stories manifest or Kinloom server
  list      List published stories from a local manifest or Kinloom server

Examples:
  kinloom stories init --person person-ada --format documentary --title "Ada's Journey"
  kinloom stories validate ./stories/adas-journey
  kinloom stories build ./stories/adas-journey --out ./dist/stories
  kinloom stories publish ./stories/adas-journey --dry-run --json
  kinloom stories publish ./stories/adas-journey --site https://archive.example --notes "Added audio"
  kinloom stories list --person person-ada

Publish options:
  --notes <text>  Optional changeset notes recorded with the published story
  --no-digest     Exclude this story publication from the weekly family digest
  --dry-run       Validate story and changeset metadata without writing or HTTP
  --json          Emit structured JSON output ({ slug, change_kind, title, notes, include_in_digest, batch_group_id })

Options:
  -h, --help  Show this help message`;

export const STYLE_AUDIT_HELP = `Usage: kinloom style-audit [paths...] [options]
       kinloom style-audit init-vale [options]

Audit Markdown documentation and YAML biography prose against Kinloom's editorial,
technical writing, GPS 3-layer genealogy terminology, and inclusive language rules.

Subcommands:
  init-vale                Scaffold .vale.ini, .vale/styles/Kinloom/*.yml, and Kinloom vocabularies

Arguments:
  paths...                 Optional file or directory paths to scan (defaults to active docs and YAML narratives)

Options:
  --paths <path>           File or directory path to scan (repeatable or comma-separated)
  --profile <mode>         Rule profile: all, docs, or biography (default: all)
  --check-links            Verify relative Markdown links and #heading-anchor targets
  --check-emails           Verify Markdown emails use synthetic domains (example.com, archive.example, etc.)
  --include-quotes         Audit quote-exempt rules (archival dates, inclusive language, terminology) inside verbatim quotes and blockquotes
  --config <path>          Path to custom style-audit JSON config (default: .kinloom/style-audit.json)
  --repo <dir>             Repository root directory (default: current working directory)
  --json                   Emit structured JSON report
  --sarif                  Emit OASIS SARIF 2.1.0 JSON report
  --report-only            Exit 0 even when findings are reported
  -h, --help               Show this help message

init-vale Options:
  --out <dir>              Target directory for Vale configuration files (default: current working directory)
  --force                  Overwrite existing Vale configuration files
  --json                   Emit structured JSON summary
  -h, --help               Show this help message`;

export const WELCOME_GUIDE_HELP = `Usage: kinloom welcome-guide [options]

Generate and verify a self-contained, 2-page offline Account Sign-Up Guide
(single-file HTML and printable Letter PDF) with live annotated screenshots.

Options:
  --repo <dir>         Archive repository directory (default: .)
  --dist <dir>         Built SPA dist directory (default: <repo>/dist)
  --out <dir>          Output directory (default: dist-welcome-guide)
  --site-url <url>     Display archive URL linked in the guide header
  --invite-url <url>   Private family invitation URL linked and encoded in the header QR code
  --no-qr              Omit the inline SVG QR code card from the guide header
  --steward <name>     Steward contact name printed in the help footer
  --keep-screenshots   Also save individual annotated step PNGs under <out>/screenshots/
  --timeout-ms <ms>    Per-step Playwright wait timeout in milliseconds (default: 15000)
  --check              Verify every sign-up control, live submit, confirmation page, privacy guard, and 2-page PDF
  --json               Output structured JSON report
  -h, --help           Show this help message`;

export const BOOK_PUBLISH_HELP = `Usage: kinloom book publish [options]

Poll Kinloom Server for archive or Typst engine changes, compile Portrait PDF,
Landscape PDF, and Kindle-ready multi-volume EPUB 3.0 from the unified Book IR,
and upload artifacts to R2.

Options:
  --site-url <url>             Target Kinloom server URL (or KINLOOM_SITE_URL)
  --token <secret>             Book CI Publish bearer token (or KINLOOM_BOOK_CI_TOKEN)
  --repo <dir>                 Compile from a local archive repository instead of fetching from server
  --data <dir>                 Override local data/ directory when using --repo
  --media-dir <dir>            Override local media root directory when using --repo
  --out <dir>                  Output directory for compiled files (default: dist-book-publish)
  --typst-bin <path>           Typst binary path (default: typst or KINLOOM_TYPST_BIN)
  --formats <list>             Comma-separated formats: portrait-pdf,landscape-pdf,epub
  --edition <mode>             Book edition: public or private (defaults to server mode with --site-url, or public with --repo)
  --epub-max-mb <number>       Maximum size per EPUB volume in MiB (default: 45)
  --epub-image-max-px <number> Maximum longest edge in pixels for EPUB raster images (default: 1000)
  --epub-image-quality <num>   Baseline JPEG quality for EPUB raster images, 30-95 (default: 75)
  --force                      Rebuild and upload even if content hash is unchanged
  --json                       Emit structured JSON summary
  -h, --help                   Show this help message`;

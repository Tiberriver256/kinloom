## What changed and why

Describe the behavioral or documentation change and the reason for it.

## Linked issue

Closes #

## Code and test verification

- [ ] `npm run check` passes with 0 errors and 0 warnings (`check:arch`, Biome `lint`, `check:counts`, `build`, `typecheck`, Vitest `test`, `check:contrast`, `check:leaks`, `check:changelogs`, `check:docs`).
- [ ] `npm run test:e2e` passes (required for `@kinloom/ui`, `@kinloom/tokens`, or `examples/demo` changes).

## Documentation and privacy gate

- [ ] **Docs-as-Code updated:** Changes to `@kinloom/core` public interfaces, YAML schemas, CLI flags, plugin hooks, or Wrangler configuration include corresponding documentation updates in this pull request, and `npm run check:docs` passes with 0 violations.
- [ ] **Living-Person Privacy Boundary verified:** All tests, fixtures, examples, and screenshots use strictly synthetic PII (`example.com`, `example.org`, `archive.example`) or verified public-domain data, living-person privacy-filter behavior is documented on any modified export or plugin hook, and `npm run check:leaks` passes.
- [ ] **GPS and Ubiquitous Language terminology checked:** UI copy, CLI help text, and documentation follow `docs/ubiquitous-language.md` and the Genealogical Proof Standard three-layer taxonomy (**Original**, **Derivative**, and **Authored** sources—never "primary source" or "secondary source").
- [ ] **Prose and doc-check linting clean:** Documentation avoids minimizing words (`simply`, `easily`, `just`, `quick`, `quickly`), uses input-neutral UI verbs (`select`, `go to`, `enter`), verifies all AI-assisted claims against actual repository source files, and passes `node scripts/check-docs.mjs` (plus Vale prose linting when configured).
- [ ] **User Guide screenshots refreshed (if UI changed):** Pull requests that change UI components shown in the User Guide refresh affected PNGs in `apps/docs/public/images/` with `npm run docs:screenshots -- --only=<ids>` and verify with `npm run docs:build` and `npm run docs:verify`.

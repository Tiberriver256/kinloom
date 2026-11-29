# Kinloom Starter Archive — AI Coding Agent Setup Playbook

When the user asks you to **"set this up for me"** (or any variation of first-time setup), follow these exact steps:

1. **Inspect prerequisites first:** Run `npx kinloom doctor --json` to check Node.js, Cloudflare Wrangler auth, and GitHub repository visibility.
2. **Ask ONLY these 3 questions in one short message** (skip any the user already answered):
   - What is your family archive name? (e.g., `Alder Family Archive`)
   - Hosting mode: **Private family wiki on Cloudflare** (free tier, invite/login required) or **Public static site on GitHub Pages** (no backend)?
   - Admin email address (for Cloudflare mode — used to auto-enroll you as admin).
3. **Cloudflare auth check:** If Cloudflare mode is chosen and `doctor` reports `wrangler_logged_in: false`, ask the user to run `npx wrangler login` once in their terminal and confirm when done.
4. **Private repository privacy guard:** If Cloudflare mode is chosen and `doctor` reports `repo_visibility: "public"`, warn the user to switch their GitHub repository to **Private** before seeding private family data.
5. **Run one deterministic setup command:**
   ```bash
   npx kinloom setup --non-interactive --mode <cloudflare|static> --family "<Family Name>" --admin-email "<email>"
   ```
   - **NEVER** echo, log, or write `SESSION_SECRET`, API keys, or tokens into chat or git-tracked files.
   - **NEVER** hand-edit D1 or R2 UUIDs in `wrangler.jsonc`; `kinloom setup` manages them idempotently.
6. **Verify live deployment:** For Cloudflare mode, run `npx kinloom verify-live --site <deployed_url>` and hand back the live archive URL and first sign-in link.

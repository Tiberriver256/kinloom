# Kinloom Starter Archive

Launch your own private family history wiki in under two minutes.

## Option 1: Ask your AI coding agent (~90 seconds)

1. Click **Use this template** on GitHub and choose **Private** (recommended for family archives).
2. Clone your new repo and open it in **Claude Code, Cursor, Codex, Windsurf, or Gemini CLI**.
3. Say: **"Set this up for me."**

Your AI agent will read `AGENTS.md`, ask 3 quick questions, provision Cloudflare D1/R2 or GitHub Pages via `npx kinloom setup`, and hand back your live archive URL.

## Option 2: Run directly in your terminal

```bash
npm install
npx kinloom doctor
npx kinloom setup --mode cloudflare --family "Alder" --admin-email "you@example.com"
```

For static GitHub Pages (no backend):

```bash
npx kinloom setup --mode static --family "Alder"
```

# Round 2: screenshot every real page, compare with the approved preview, fix, repeat

The redesign is implemented (see `IMPLEMENT.md`, same rules apply: keep behaviour, `data-testid`, `<h1>` text, API calls; scoped CSS with tokens; no shared-file edits — report them). Round 1 was verified by tests only. This round verifies **what people actually see**, in light AND dark mode, against real seeded data. The bar: a page you would show in an Awwwards / FWA submission — calm hierarchy, one focal point, generous rhythm, nothing broken, nothing default-looking.

Work on branch `feat/ui-redesign-soft-precision`. Do NOT commit, stash, reset or checkout (other agents share the tree). Never add Claude attribution anywhere. bun only.

## Tools (already running: API :8056 with seed data, admin :3001, member :3002, coach :3003 dev servers with HMR)

```bash
S=/private/tmp/claude-501/-Users-eric-Documents-Code-gym/2d24e3f0-d504-4820-bdd5-3afb32da5424/scratchpad
# real pages, light + dark, plus automatic checks (console errors, hydration, API 4xx/5xx, horizontal overflow, redirects)
bun $S/shoot.mjs $S/r2/<group> <admin|member|coach> '<route>,<route>,...'
#   → $S/r2/<group>/<app>/<slug>.light.png / .dark.png, and $S/r2/<group>/report.json
# the approved preview, one PNG per section (left = old, RIGHT = approved target)
bun $S/sections.mjs /Users/eric/Documents/Code/gym/docs/design-preview/<your file>.html $S/r2/<group>/preview
```
Look at the PNGs with the Read tool. Route templates must be written exactly as in `shoot.mjs` (e.g. `members/[memberId]`, `/` for home).

## Loop, per page
1. Shoot. Read the light AND dark screenshot and the preview's right pane for that page. Read `report.json` issues.
2. Write down every gap. Check at least:
   - **Fidelity**: layout, hierarchy and focal element match the approved after pane (bento spans, ink card, display numbers, pastel avatars/tags, list/table style, header + actions).
   - **Data states**: real data fills the page sensibly; no raw enum values (`ACTIVE`, `INCOME`), `undefined`, `NaN`, `[object Object]`, `Invalid Date`, untranslated English, Simplified Chinese; numbers formatted (thousands separators, NT$, %); dates in Taiwan format.
   - **Dark mode**: every surface/text readable (contrast ≥ 4.5:1 for text), no white cards on dark, no invisible borders/icons, charts readable.
   - **Layout**: no overflow/clipping/overlap, consistent 20px page padding & 16px gaps, aligned baselines, no orphan single cards stretching full width, sensible widths at 1440 (admin) / 390 (mobile), touch targets ≥ 44px on mobile.
   - **Polish**: no default browser controls where the system has a styled one, consistent radii/shadows, no stray borders, spacing rhythm, empty states designed (icon + sentence + action), loading skeletons.
   - **Errors** from `report.json`: fix the ones in your pages; API 4xx/5xx caused by the frontend calling wrong URLs/params are yours to fix; backend bugs → report them.
3. Fix. Re-shoot. Repeat until you find nothing left you would change. Max 3 rounds per page — then list what remains.

## Already fixed by the lead (don't redo)
- Admin now defaults to LIGHT (it was hard-wired dark) and remembers the user's choice. Dark is opt-in.
- Member/coach layouts: the hydration mismatch from the auth loading screen is fixed.
- Backend: malformed ids now return 400 instead of 500.
- Charts (admin): `onThemeChange(redraw)` in `~/utils/chartTheme` re-renders imperative Chart.js charts when the theme flips — use it on every page that draws charts.

## Final report (≤ 300 words)
Per page: what you fixed (one line). Then: remaining gaps and why, shared-file changes you need from the lead, backend bugs found, `bunx eslint <your files>` result, related unit tests result. End with the absolute paths of your FINAL light+dark screenshots directory so the lead can review them.

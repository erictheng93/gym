# Brief for comparison builders (read fully before starting)

## Goal
Build a side-by-side HTML comparison for every page in your group: left = the page as it looks today, right = the redesign.
Quality bar: Awwwards / Webby / FWA award-level craft for a product UI. Here that means precise typography, a clear visual hierarchy with one focal point per page, generous rhythm, refined detail, and purposeful motion, all inside a usable CRM tool. It does NOT mean scroll-jacking, novelty layouts, or decoration that slows people down.
The user approved evolving the design system. `docs/design-preview/_shared/after.css` IS the new system: read it fully. It keeps the Apple-native base (see `docs/UIUX-DESIGN-SYSTEM.md`) and adds these signature moves: `.display-number` hero numerals, at most one `.card--ink` per page (only when the page has a true hero metric or status, so usually not on forms or plain lists), asymmetric `.bento` layouts, pastel `.avatar` / `.badge--dot`, inset-divider `.list`, `.table-card`, filled inputs, capsule buttons, `.segmented` / `.chips` filters, `.rise` with `--i` stagger, and ring draw-in.

## Files
- Reference to copy exactly (structure, notes style, level of fidelity): `docs/design-preview/admin-dashboard.html`. Open it and its screenshot before you write anything.
- Harness (do NOT edit): `_shared/compare.js`, `_shared/compare.css`, `_shared/after.css`, `_shared/before-*.css`. If after.css lacks something reusable, write the CSS inside your page's after `<style>` and list it in your final report so the lead can promote it.
- Your output: one file, `docs/design-preview/<your-file>.html`, with the same head, doc-header (with the `← 總覽` link to index.html), and `<script src="_shared/compare.js">` at the end. Put a `.toc` row of anchor chips after the intro linking to each section id.
- Do not touch app source code. Do not commit.

## Each page section
`<section class="compare" id="<app>-<route-slug>" data-app="admin|member|coach" data-route="<route>">`, containing:
1. `.compare__head`: h2 with the page's Chinese title, a `<code>` for the route, a `<code>` for the source path, and the stack toggle button.
2. `.notes`: 現況問題 and 優化做法, 3–6 bullets each in 繁體中文. Be specific: cite real values from the source (px, colors, contrast ratios, missing states), not generic advice.
3. `<template data-side="before">`: FAITHFUL to the current code. Read the page's `.vue` template, its `<style scoped>`, and every child component it renders (`frontend/packages/ui/components/**`, the app's `components/`). Copy the CSS verbatim (minified is fine), and keep the real global classes (`card`, `btn`, `badge`, `text-*`...), which come from before-<app>.css. Strip Vue syntax, expand v-for loops to 3–6 realistic rows, and use realistic Taiwanese sample data (names, NT$ amounts, dates in 2026). Show the main populated state, not the loading state.
   - admin: wrap the content in `<main style="padding:var(--space-2xl)">` (the layout's main padding); the frame is 1180px wide, so the 260px sidebar is excluded.
   - member/coach: the frame is 390px wide. Wrap the content the way the app's `layouts/default.vue` wraps `<slot/>` (read it), but leave out the tab bar and nav chrome, which the shell file covers. The member "before" renders in its default dark theme automatically.
4. `<template data-side="after">`: the redesign, built mainly from after.css classes plus a small page `<style>`.
   - Keep EVERY feature, field, column, filter, and action that "before" has. Restyle and re-prioritize; never drop functionality. Use only data the page already has; if a better layout needs new backend data, either skip that idea or mark it 「需後端資料」 in the notes.
   - Admin: `<main class="page">` with a `.page-header` (an eyebrow and/or a subtitle is optional; actions go on the right). Member/coach: `<main class="page--mobile">` that starts with a 34px large title.
   - Accessibility: text meets WCAG AA (use `--color-text-secondary`, not tertiary, for any meaningful text), every input has a visible label, and touch targets are ≥ 44px on mobile.
   - Forms: one `.card.card--flush` holding `.form-section` blocks (title + description + `.form-grid`), ending in a sticky `.form-actions`.
   - Lists/tables: `.table-card` with a toolbar (`.search` + `.chips` or `.segmented`), a `.table`, and a `.table-footer` for pagination. On mobile use a `.list` with `.list-row`.
   - Detail pages: a hero summary (avatar or icon, name, status badge, key numbers) followed by a bento of info cards.
   - Empty or error states that matter to the page: show them only if the page is mostly about that state.

## Self-review loop (mandatory, at least 2 iterations)
Screenshot your file: `bun /private/tmp/claude-501/-Users-eric-Documents-Code-gym/2d24e3f0-d504-4820-bdd5-3afb32da5424/scratchpad/shot.mjs <abs path to your html> <abs path out.png>` (use a unique png name). Then open the png with Read. Check:
- "before" really looks like the current app (compare against the source CSS), with nothing broken or unstyled because of a missing class.
- "after" is clearly and obviously better: a strong hierarchy, no clipping or overflow, nothing cramped, nothing empty, and it is consistent with the reference file and the other pages of your group.
- No placeholder text, lorem ipsum, or broken glyphs. Chinese text is not letter-spaced negatively.
Iterate until you would put the right side in an award submission. A full-page screenshot of a long file can be huge; if you need to, crop by temporarily screenshotting a copy that holds fewer sections.

## Final report (under 250 words)
Pages covered (route list), anything skipped and why, CSS patterns worth promoting into after.css, and any 「需後端資料」 items.

# CtrlBox UX spec (draft for L6/L7)

Tokens: `css/ctrlbox-tokens.css` (all `--cb-*`). Existing `style.css` defines no custom properties and uses hard-coded greys (`#222/#333/#444`), teal `#077`, program `#d00`, preview `#0c0`, system font stack. The tokens reuse those values so new UI looks like old UI. Link tokens **before** `style.css`; new component CSS goes in a new file that reads only `--cb-*`.

Modes: **Remote** (existing list view, unchanged), **Surface** (grid builder, Edit/Run), **Tally** (`?tally=NAME`, full screen phone page).

Visual rules (antislop): flat fills, 1px borders, no gradients/glass/glow. One accent (teal). One radius system (4px controls, 6px tiles, round only for knobs). Shadows only on things that float (drag ghost, sheets, toasts). The only 2 "emphasis" colours are tally red and green, plus amber for "armed".

## 1. Status bar additions

Existing status bar stays. Append, left to right:

| Item | Element | Notes |
|---|---|---|
| Mode tabs | `role=tablist` Remote \| Surface | Active tab: `--cb-accent` fill. Selected tab has `aria-selected=true`. |
| ✎ Edit | `button[aria-pressed]` | Surface mode only. Hidden (not disabled) in Remote. Text label "Edit" next to icon. |
| 🔒 Lock | `button[aria-pressed]` | Locks all tiles (`data-state=locked`) and Edit. Needs a click to unlock; no PIN claim, it is a guard against accidental taps, say so in its tooltip. |
| Show timer | `<time>` | `--cb-font-mono`, `HH:MM:SS`, stream/record uptime. |
| Stats chips | `.cb-chip` x5 | fps, render lag, disk, bitrate, dropped. Each: label (xs, muted) + value (sm, mono). Chip turns `data-level=warn` (amber text + "!" icon) or `crit` (red text + "!!"). Hidden-if-unavailable, never show fake `0`; show `—`. |

Mobile: chips collapse into one "Stats" button opening a bottom sheet. Mode tabs and Edit/Lock remain visible.

## 2. Surface layout

```
┌ status bar ───────────────────────────────────────────────┐
├ PageBar: [Page1][Page2][+]   Profile ▾  Import Export  ↶ ↷ ┤
├ Palette 220 │        Canvas (12 col grid)       │ Inspector 296 ┤
│ OBS         │  64px rows, 8px gap               │ Label | Style │
│ Control     │  visible grid lines, snap         │ Action        │
│ Display     │  drag ghost                       │ Feedback      │
│ HTTP        │                                   │ Safety        │
│             │                                   │ [Test]        │
└─────────────┴───────────────────────────────────┴───────────────┘
```

* **Edit mode**: Palette (left) · Canvas (centre, flexible) · Inspector (right) · PageBar (top). Inspector shows "Select a tile to edit it" empty state when nothing selected.
* **Run mode**: canvas only. PageBar is reduced to page tabs (no +, profile, import/export, undo). Palette and inspector are removed from the DOM flow (not just hidden offscreen; `hidden` attribute). On touch, horizontal swipe changes page; page tabs stay visible as the non-gesture alternative.
* Grid: `grid-template-columns: repeat(var(--cb-cols), 1fr)`, `grid-auto-rows: var(--cb-row-h)`, `gap: var(--cb-gap)`. Tile placement via `grid-column: x / span w; grid-row: y / span h`. Grid lines in Edit mode drawn with a background of `--cb-grid-line` on `.cb-surface--edit` (one repeating linear-gradient is a line pattern, not decoration; allowed because it conveys the snap grid). Snap is always on; drop position = nearest cell.
* **Drag**: source tile stays at 40% opacity; ghost = `--cb-tile-ghost-bg` fill + dashed `--cb-tile-ghost-border` at the snapped cell span. Invalid drop (collision/out of range) = ghost border `--cb-tile-drop-bad` plus text "Doesn't fit" in the live region. Palette items are draggable AND clickable ("add to first free spot") so touch/keyboard users are not forced to drag.
* **Mobile (<600px)**: `.cb-surface` uses `--cb-cols-mobile` (4). Tiles auto-flow ordered by (y, x), width clamped to `min(w, 4)`. No manual placement on mobile. Palette and inspector become bottom sheets (`.cb-sheet`, max-height `--cb-sheet-max-h`, scrim, drag handle is a real `button` "Close"). `@media (pointer:coarse)`: row height 72px and every interactive element min 44×44.
* Edit on mobile: allowed, but only select/edit properties/reorder via "Move earlier / later" buttons in the inspector; free drag is desktop-only. Say so in the UI ("Drag layout editing needs a larger screen") instead of silently failing.

## 3. Tile types (12)

Default tile: `--cb-tile-bg`, 1px `--cb-tile-border`, radius `--cb-radius-lg`, label `--cb-text-sm` bold centred, icon optional (24px stroke icons, same as existing feather set).

| Type | Visual | Interaction |
|---|---|---|
| button | Label + optional icon. Fills the cell. | Click = run Action(press); release/long if configured. |
| toggle | Like button; label + small state word "ON"/"OFF". On = `--cb-tile-on-bg`. | Click flips; state is read from OBS where possible. |
| fader | Vertical (h≥2) or horizontal (h=1) track `--cb-fader-track`, thumb `--cb-fader-thumb` (min 44px hit area). Value text top-right, mono. | Drag, arrow keys ±1, PageUp/Down ±10. `role=slider`. |
| knob | Round dial (`--cb-radius-round`), value text beneath. Same dial as existing `.knob-dial`, scaled to cell. | Vertical drag or arrows. `role=slider`. |
| meter | Bar(s) on `--cb-meter-track`; fill colour by level: ok / warn / clip. dB value text; a clip marker "CLIP" text, not colour only. | Read-only. `role=meter`, `aria-valuenow` throttled (not every frame). |
| scene | Scene name + tally badge. Border and fill follow tally. | Click = preview (or program, per setting). |
| monitor | Live preview image (`<img>`/`<canvas>`) of a source/scene with a name strip. Unavailable = placeholder text "No preview". | Optional click = same as scene. |
| label | Plain text, no border/background, `--cb-text-lg` option. | Not interactive; not focusable. |
| status | Icon + text value (e.g. "Streaming 02:14:09"). `data-level` ok/warn/crit with text prefix. | Read-only. `role=status`. |
| tbar | Horizontal transition bar 1-row high, handle 44px, with auto "Cut" and "Auto" buttons beside in wider cells (w≥4). | Drag handle; release past 100% commits and handle snaps back. |
| timer | Mono `HH:MM:SS`, label above. Source: stream, record, or countdown. | Optional click = reset (needs armed-confirm). |
| media | Source name, play/pause, restart, position bar, `mm:ss / mm:ss`. | Play/pause toggles; position bar is a slider. |

Minimum sizes (cells): button/toggle/scene/label/status/timer 1×1, knob 1×2, fader 1×2 (vertical) or 3×1 (horizontal), meter 1×1 (horizontal) or 1×2, monitor 3×2, tbar 4×1, media 3×1. Enforced when resizing.

## 4. State matrix

State is carried by `data-state` on `.cb-tile` (one value) plus boolean attributes where states combine (`data-selected`, `data-editing`). Every state has a non-colour cue.

| State | Attribute | Look (tokens) | Non-colour cue |
|---|---|---|---|
| default | `data-state=idle` | bg `--cb-tile-bg`, border `--cb-tile-border` | — |
| hover | `:hover` (fine pointer only) | bg `--cb-tile-bg-hover` | cursor pointer |
| pressed | `:active` | bg `--cb-tile-bg-pressed`, 1px translateY | — |
| active / on | `data-state=on` | bg `--cb-tile-on-bg`, text `--cb-tile-on-text` | `aria-pressed=true`, "ON" word, checkmark icon |
| armed-confirm | `data-state=armed` | bg `--cb-tile-armed-bg`, text `--cb-tile-armed-text` | label replaced by "Tap again to confirm"; 3s depletion bar along bottom edge (`--cb-dur-armed`); reverts to idle by itself |
| hold-progress | `data-state=holding` | `--cb-tile-hold-fill` fills left→right over the configured hold time | label "Hold…"; release early cancels |
| success flash | `data-state=success` | border + 3px inset bar `--cb-tile-success`, `--cb-dur-flash` | ✓ icon, toast "<label>: done" |
| error flash | `data-state=error` | border `--cb-tile-error`, `--cb-dur-flash` | ✕ icon, toast with the real reason ("OBS not connected") |
| disabled | `data-state=disabled` + `aria-disabled=true` | bg `--cb-tile-disabled-bg`, text `--cb-tile-disabled-text` | dashed border; tooltip/inspector says why |
| locked | `data-state=locked` | like disabled but solid border | 🔒 icon corner; Lock button is the way out |
| selected (Edit) | `data-selected=true` | 2px outline `--cb-tile-selected`, offset 2px | 8 resize handles (square, 12px visible, 44px hit on coarse) |
| editing outline (Edit) | `.cb-surface--edit .cb-tile` | 1px dashed `--cb-tile-edit-outline` | type name shown in small tag top-left |
| drag ghost | `.cb-tile-ghost` | `--cb-tile-ghost-bg`, dashed `--cb-tile-ghost-border`, `--cb-shadow-drag` | size text "3×2" |
| focus | `:focus-visible` | 2px `--cb-focus-ring` outline + 2px `--cb-focus-ring-inner` gap ring (visible on any fill) | — |

In Edit mode tiles **do not execute** actions (clicks select). Only the Inspector **Test** button runs the action, and says so ("Runs this action now on OBS").

### Tally

| State | Scene tile / Tally page | Badge text |
|---|---|---|
| program | `--cb-tally-program`, text `--cb-tally-text-program` | "PROGRAM" |
| preview | `--cb-tally-preview`, text `--cb-tally-text-preview` | "PREVIEW" |
| both | program colour with preview-coloured 6px inner border | "PROGRAM + PREVIEW" |
| off | `--cb-tally-off` | no badge (tally page: "OFF AIR" in muted text) |

Badge is always a text box (bold, uppercase, `--cb-text-sm`, 1px border) so red/green colour-blind users still read it. Tally page (`?tally=NAME`): full viewport, bg = state colour, source name `--cb-text-lg`, state word at `--cb-text-tally`, connection state line at bottom ("Connected" / "Reconnecting…" / "Source 'NAME' not found"). No chrome, no scroll. Request a screen wake lock only if the browser supports it; otherwise show nothing about it. On disconnect, never leave a stale green/red: switch to neutral `--cb-surface` with "No signal".

## 5. Inspector

Tabs (`role=tablist`): **Label** (text, icon, show-label) · **Style** (tile colour preset from tokens only: default / accent / danger-outline; font size S/M/L) · **Action** (sub-tabs Press / Release / Long press; type picker, parameters, "Long press ms" 300-3000) · **Feedback** (what OBS value makes the tile "on"; show tally) · **Safety** (Confirm: none / two-click (3s) / hold N ms; Disabled while locked; Allow in Run mode). Footer: **Test**, **Duplicate**, **Delete**. Fields validate inline and say what is wrong. Delete gives an undo toast (no modal).

Safety default for actions that stop stream/record or change many things: two-click confirm pre-selected.

## 6. Keyboard (Edit mode, canvas focused or tile selected)

Arrows move 1 cell · Shift+Arrows resize 1 cell · Delete/Backspace delete · Ctrl+D duplicate · Ctrl+Z undo · Ctrl+Shift+Z (and Ctrl+Y) redo · Esc deselect / cancel drag · Enter on selected tile opens Inspector · Tab order: PageBar → Palette → Canvas (roving tabindex, one tile in tab order, arrow keys in Run mode move focus between tiles) → Inspector. Ignore shortcuts while focus is in an input.

## 7. Accessibility notes

* Canvas: `role="grid"` is wrong for free-form placement; use `role="group" aria-label="Control surface, page <name>"` with tiles as real `<button>`/`role=slider` elements, DOM order = (y,x). Same order drives mobile auto-flow.
* Toasts: one `<div class="cb-toasts" role="status" aria-live="polite">`; errors use `role="alert"`. Toast lives ≥5s, pausable on hover/focus; also has a Dismiss button.
* Drag has keyboard equivalents (see 6) and palette click-to-add. Announce moves: "Moved Scene tile to column 3, row 2".
* Hit targets ≥44×44 CSS px (`--cb-hit-min`) for anything interactive at `pointer:coarse`; on mouse, 1×1 tile is already 64px tall.
* Contrast (computed, WCAG relative luminance): text `#eee` on `#222` 13.7:1, on tile `#3a3a3a` 9.8:1; muted `#aaa` on `#2d2d2d` 5.9:1; white on accent `#077` 5.4:1, on hover `#066` ≥6; white on program `#d00` 5.2:1; `#111` on preview `#0c0` 8.7:1; `#111` on armed amber 11.1:1; link/selected `#4cc` on `#3a3a3a` 5.8:1; danger text `#ff7b7b` on `#222` 6.3:1 and on tile 4.5:1; tile border `#777` on page `#222` 3.6:1 (≥3:1 non-text). Disabled text `#888` is exempt by WCAG but still readable at 3.6:1.
* Reduced motion: tokens zero all durations; the armed countdown and hold fill become stepped text ("2s", "1s") instead of animation; flashes become instant state with the icon staying 600ms via JS timer.
* Never rely on colour alone: tally badges, ON word, ! icons for chip levels, CLIP text.
* Respect `forced-colors`: borders use `currentColor` fallbacks; selected outline must stay visible (don't set `outline: none`).

## 8. DOM / class sketch

```html
<header class="cb-statusbar">
  <div class="cb-modetabs" role="tablist"><button role="tab" aria-selected="true">Remote</button><button role="tab">Surface</button></div>
  <button class="cb-btn" aria-pressed="false">Edit</button> <button class="cb-btn" aria-pressed="false">Lock</button>
  <time class="cb-showtimer">00:00:00</time>
  <ul class="cb-chips"><li class="cb-chip" data-level="ok"><span class="cb-chip__label">fps</span><span class="cb-chip__value">60</span></li>…</ul>
</header>

<section class="cb-surface-root" data-mode="edit|run">
  <nav class="cb-pagebar"> <div role="tablist" class="cb-pagetabs">…</div> <button class="cb-btn">+ Page</button> <select class="cb-profile"></select> <button>Import</button><button>Export</button><button>Undo</button><button>Redo</button> </nav>
  <aside class="cb-palette"> <section class="cb-palette__group"><h3>OBS</h3><button class="cb-palette__item" draggable="true" data-type="scene">Scene</button>…</section> </aside>
  <div class="cb-surface cb-surface--edit" role="group">
    <div class="cb-tile cb-tile--button" data-state="idle" data-selected="true" style="grid-column:1/span 2;grid-row:1/span 1">
      <span class="cb-tile__icon"></span><span class="cb-tile__label"></span><span class="cb-tile__badge"></span>
      <span class="cb-tile__progress"></span> <span class="cb-tile__handle" data-dir="se"></span>
    </div>
    <div class="cb-tile-ghost"></div>
  </div>
  <aside class="cb-inspector"> <div role="tablist" class="cb-inspector__tabs"></div> <div class="cb-inspector__panel"></div> <footer class="cb-inspector__actions"><button>Test</button></footer> </aside>
  <div class="cb-sheet" data-open="false">…</div> <div class="cb-sheet-scrim"></div>
  <div class="cb-toasts" role="status" aria-live="polite"></div>
</section>
<main class="cb-tally" data-tally="program|preview|both|off|nosignal"><p class="cb-tally__name"></p><p class="cb-tally__state"></p><p class="cb-tally__conn"></p></main>
```

Tile type modifiers: `.cb-tile--button|toggle|fader|knob|meter|scene|monitor|label|status|tbar|timer|media`. Types append inner parts (`.cb-fader__track`, `.cb-fader__thumb`, `.cb-meter__fill[data-level]`, `.cb-tbar__handle`, `.cb-media__pos`). Persisted layout stores `{x,y,w,h}` only; never inline colours: use `data-style="default|accent|danger"`.

## 9. Token → component map

| Component | Tokens |
|---|---|
| App/page | `--cb-bg`, `--cb-text`, `--cb-font`, `--cb-leading` |
| Status bar / PageBar | `--cb-surface-2`, `--cb-border`, `--cb-statusbar-h`, `--cb-pagebar-h`, `--cb-z-bars` |
| Chip | `--cb-surface-3`, `--cb-text-muted`, `--cb-warn`, `--cb-danger`, `--cb-font-mono`, `--cb-text-xs` |
| Palette / Inspector | `--cb-surface`, `--cb-border`, `--cb-palette-w`, `--cb-inspector-w`, `--cb-space-4` |
| Canvas | `--cb-cols`, `--cb-row-h`, `--cb-gap`, `--cb-grid-line` |
| Tile | `--cb-tile-*`, `--cb-radius-lg`, `--cb-text-sm`, `--cb-dur`, `--cb-ease` |
| Tile armed / hold / flash | `--cb-tile-armed-*`, `--cb-tile-hold-fill`, `--cb-tile-success/error`, `--cb-dur-armed`, `--cb-dur-flash` |
| Edit overlay | `--cb-tile-selected`, `--cb-tile-edit-outline`, `--cb-tile-ghost-*`, `--cb-shadow-drag`, `--cb-z-drag` |
| Meter / fader | `--cb-meter-*`, `--cb-fader-*` |
| Tally | `--cb-tally-*`, `--cb-text-tally` |
| Sheet / toast | `--cb-shadow-sheet/toast`, `--cb-scrim`, `--cb-z-sheet*`, `--cb-z-toast`, `--cb-sheet-max-h` |
| Focus | `--cb-focus-ring`, `--cb-focus-ring-inner` |
| Buttons | `--cb-accent`, `--cb-accent-hover`, `--cb-text-on-accent`, `--cb-hit-min`, `--cb-radius` |

Notes: `@media` can't read custom properties, so the 600px breakpoint is a literal in CSS (`--cb-breakpoint-mobile` is documentation). `--cb-dur-armed` (3000ms) and JS arm timeout must be the same number; JS should read `getComputedStyle` or share a constant.

## 10. Don't

* No dead controls: if an action type isn't implemented, it isn't in the palette. No greyed "coming soon" tiles or tabs.
* No fake claims: no invented stats, "secure", "encrypted", "PIN protected" etc. Lock is an accident guard, and the UI says exactly that. Show `—` for unknown values, never `0`.
* No hidden affordances: every action has a visible control with text; no gesture-only (swipe, long-press) feature without a visible alternative; Edit/Run state is always visible (label, not just colour); tiles show their lock/disabled reason.
* Don't use red/green alone for state; don't animate for decoration; no gradients, blur, glow, or per-tile shadows.
* Don't execute actions on tile click in Edit mode; don't discard unsaved layout silently; don't show a stale tally colour after disconnect.
* Don't use `outline:none` without a replacement; don't put text below 12px; don't create touch targets under 44px.

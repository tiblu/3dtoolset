# 3D Toolset — UX specification (v0.1)

Visual mockups: the "3D Toolset — UX design" canvas (claude.ai artifact).
This document is the written counterpart: structure, behaviour and states.

## 1. Product principles

1. **Client-side only.** Static files, no backend. Files are read with the File API and never
   uploaded. Every tool works offline after the first visit (service worker, installable PWA).
   The UI says this once, quietly: a "Runs on this device" badge in the top bar.
2. **One shell, many tools.** Adding a tool = one entry in the tool list (placed by the
   suggested order: tools that make parts first, viewers last) + a preview capture. Home and
   the burger menu both read that list, so a new tool needs no layout work.
3. **Same layout in every tool:** inputs on the left · 3D viewport in the centre ·
   details on the right where a tool needs them (the end cap tool has none: its details
   live in its Dimensions view).
   The primary action (e.g. Download) always sits in the preview toolbar. Same camera
   controls in every viewport.
4. **Live, never blank.** Generators update as you type (debounced ~250 ms, work in a Web
   Worker). On an invalid input the preview keeps the last good result, dimmed.
5. **Explain the numbers.** Show the derived values (fit range, strain, deflection) that the
   reference scripts print, so users can trust the part before they print it.

## 2. Information architecture & routing

Hash routes (static hosting friendly):

| Route | Screen |
|---|---|
| `#/` | Home: tool grid (suggested order), recent items |
| `#/gcode-viewer` | G-code viewer (`?sample=1` opens the built-in sample) |
| `#/square-tube-end-cap?size=70x70x4&tol=1,1&mat=petg&fit=stiff` | Square tube end cap designer (`mat` defaults to `petg`, `fit` to `stiff`). Overrides add `&plug_len=28…` |
| `#/about` | About: version and commit, licence, no-warranty notice, what it is built with |

- Small tool state lives in the URL, so "Copy link" reproduces a result exactly.
- **Global drop:** dropping a file anywhere routes it to the tool that accepts the extension.
- **Recent** (Home) is stored in IndexedDB on this device. G-code entries keep a copy of
  the file (with a size cap, e.g. 50 MB); generator entries keep only settings. "Clear
  history" empties it. The viewers list their own files from it under the drop zone, also
  after a file failed to open; a click opens the kept copy with the units, page and scale
  chosen for it. A file that was too big to keep is listed but can't be clicked. With nothing
  to list, the section is not there.

## 3. Shell

- **No tool tabs.** Top bar (56 px), left to right: **burger** (all tools) · **"3D Toolset"
  logo = Home** · `/ current tool name` · "Runs on this device" badge · Settings · Help.
- **Burger menu** (drawer from the left, 360 px, over a dimmed page): "Find a tool" field
  (Ctrl+K opens the menu with focus in the field) · "Home · all tools" · **Tools**, in Home's
  suggested order, each
  with icon, name and one-line description; the current tool is highlighted. Esc, the
  scrim or choosing an item closes it; focus is trapped while open and returns to the burger.
- **Home = tool grid**, in the **suggested order by default**: tools that make parts first,
  viewers last (today: Square tube end cap designer, then G-code viewer). The order is the order of the
  tool list in `src/core/tools.ts`. Controls: Filter tools (by name and description), Sort
  (Suggested, Name A–Z, Name Z–A, Recently used). The sort choice is remembered on this
  device. Below the grid: "Recent on this device".
- **Tool cards:** two columns on a wide screen (one on a phone), each card a 16:10 preview
  over the name, one-line description, tags (file types or outputs) and the tool's first
  actions: "New end cap"; "Open a G-code file" (file picker, then the viewer) and "Try a
  sample". The preview is the tool's own 3D view on the viewport background, with a label
  naming what it shows ("70 × 70 × 4 · Stiff · PETG", "layer 51 / 61 · Z 10"). It is a
  still image: no hover animation. Previews are captured from the running tools by
  `scripts/make_previews.py` (images in `public/previews/`, labels in
  `src/web/previews.json`): re-run it when a tool's look or defaults change. A tool
  without a preview shows its icon.
- Settings: units (mm only in v1), theme (dark default), storage used + clear.
- Help: keyboard shortcuts overlay (`?`).
- **About** is a page of its own (`#/about`), linked from the bottom of the burger menu
  ("About 3D Toolset · free software, GPL-3.0"): version, build day and commit; the GPL
  statement; an amber no-warranty notice; Source code (that exact commit), Licence text
  (`LICENSE.txt`, shipped with the app, so it opens offline) and Report a problem; and a
  "Built with" list with each component's use and licence. The text is in
  `src/core/about.ts`, shared with `npx 3dtoolset --version`.
- Phone (< 720 px): same burger + logo; the logo collapses to its icon and the tool name
  truncates. Side panels stack under the viewport; the primary action is pinned to a
  bottom bar. In the CAD Viewer, measuring and display tools share one line that scrolls
  sideways, and the hint gives way to the card of the face that was tapped.

## 4. Shared 3D viewport

| Input | Action |
|---|---|
| Shift+middle-drag, left-drag / one finger | Orbit |
| Middle-drag, right-drag, Shift+left-drag / two fingers | Pan |
| Wheel / pinch | Zoom to cursor (wheel forward zooms in) |
| Ctrl+Shift+middle-drag | Zoom (up zooms in) |
| Middle double-click, `F6` | Fit without turning the camera |
| Shift+middle-click | Orbit around this point; the camera stays put |
| `0` `1` `2` `3` / `F` | Iso, Top, Front, Right / Fit; the orbit pivot returns to the model's middle |
| Double-click | Centre the view and the orbit on point |

The mouse follows Autodesk Fusion's default preset: constrained orbit (Z stays up) around a
pivot that stays on the model when you pan or zoom, and no glide after a drag. Left-drag orbit
and right-drag pan are extras for people without a middle button or used to other viewers.

Z up, millimetres, bed grid 10 mm. Floating, translucent toolbars inside the viewport.

**Full screen** (touch screens and narrow windows; a computer has F11): a button at the top
right of every viewport leaves only the view and its tools: no app header, no side panels, no
browser or system bars. Back, a swipe from the edge or the same button return to the same
place on the page. iPhones don't let a page hide the browser's bars, so there the view fills
the window. A resized view keeps what fitted in its narrower direction, so nothing is cut off.

## 5. Tool 1 — G-code viewer

### States
1. **Empty:** large drop zone ("Drop a G-code file here"), Choose file, Open a sample,
   accepted formats (`.gcode .gco .g .gcode.3mf`), paste G-code text with Ctrl+V.
2. **Drag-over:** the whole window highlights as the drop target, with the file name.
3. **Loading:** streamed parse in a worker, progress card (% and layers drawn) with Cancel.
   Layers appear as they are parsed.
4. **Loaded:** see below.
5. **Error:** unreadable or empty file → inline card in the viewport with the reason and
   "Choose another file". Unknown commands are ignored and counted, not fatal.

### Loaded layout
- **Left panel:** file name, Open another, Reload (re-reads the same file via the File
  System Access API where available, otherwise asks to pick it again). Summary: layers ×
  layer height, size, filament (from E values), print time (slicer comment if present,
  otherwise "not in file"), slicer (from header).
- **Colour by:** Feature · Speed · Width · Layer time · Tool. Feature shows a legend with a
  visibility checkbox per feature type (outer/inner wall, solid/sparse infill, support,
  travel, retractions, seams); types absent from the file are shown disabled ("none in
  file"). Continuous modes show a gradient with the file's min/max.
- **Toggles:** show only the current layer; show bed and build volume.
- **Viewport:** vertical dual-handle **layer range slider** on the right (top handle shows
  layer number and Z), step buttons; ↑/↓ = one layer, Shift = 10.
- **Move scrubber** at the bottom: step back, play/pause, step forward, position within the
  layer ("move 412 / 1 036"), playback speed (×1, ×4, ×16, layer at a time). ←/→ = one move,
  Space = play/pause.
- **Hover** a segment → tooltip (feature, speed, width, line number). Click → selects the
  line in the code panel.
- **G-code panel** (collapsible, bottom): follows the scrubber with the current line
  highlighted, comments tinted, Find (`M600`, `;TYPE:`, line number). Clicking a line jumps
  the view.

## 6. Tool 2 — Square tube end cap designer

Port of the original Python reference `reference_cadquery.py` (removed from the repo; in git
history at 06c5e11). Layout: inputs on the left, preview in the centre, no right-hand panel.
`parse_size`, `parse_tol`, `size_cap`, `finger_layout` and `check` were ported 1:1 and are
unit-tested against its frozen `--dry-run` output, so the numbers in the UI always match the CLI.

### Inputs (left panel)
- **Tube size:** one text field, same grammar as the script (`70x70x4`, `30x40x2`, `70x4`
  square, decimal comma, separators `x X × *`). Parsed chips underneath (outside, wall,
  bore) confirm what was understood. "Common" size chips fill the field.
- **Tolerance ±:** Outside, Inside (mm, default 1 / 1).
- **Material:** PETG · ASA · ABS · PLA, in that order, directly above Grip because it
  decides which grips are safe. **PETG is the default** (the reference design is tuned for it).
  A one-line note under it says what the material is good for (ASA: outdoors; ABS:
  indoors, heat; PLA: indoors, away from heat). Material sets:
  - **which grips are allowed:** a grip whose strain is over the material's limit is
    disabled (struck through, tooltip "Too stiff for ABS"), and the grip note says why. With
    the current limits, Stiff (1.16 %) is only allowed for PETG. If Stiff was picked and the
    material changes, Grip falls back to Standard, and switching back to PETG restores Stiff.
  - **a warning when even Standard is over the limit** (PLA: 0.82 % vs 0.7 %): an amber card
    under Grip with one-click fixes **Use longer fingers (30 mm)** (raises `plug_len` until
    strain ≤ the limit: 30 mm gives 0.69 %) and **Print in PETG**. Using longer fingers is an Advanced
    override, so Grip shows **Custom** ("Standard with the plug lengthened to 30 mm…"),
    Advanced shows `plug_len 30`, and everything follows: the section drawing (plug 30,
    overall 33), the strain meter, volume and weight, the link (`&plug_len=30`) and the
    command (`--set plug_len=30`). Picking Standard or Stiff again undoes it.
  - the selected material's line and chip in the Finger strain card (bold/outlined; the
    others are dimmed), the strain note, the first line of Printing advice, the title
    block ("Grip: Stiff · PETG"), the link (`mat=`) and the command (`--material`).
- **Grip:** Stiff · Standard · Custom, in that order. **Stiff is the default** (when the
  material allows it). Stiff = `plug_wall 2.25`, `bump_interference 0.7`,
  `plug_len` pinned to the standard value (README "Stiff version"). Custom selects itself when
  any advanced value is edited.
- **Advanced** (collapsible, remembers open/closed): every overridable parameter with
  a human label, the script's parameter name in mono, and "auto N" as placeholder. Empty =
  automatic.

### Preview (centre)
A **3D | Dimensions** switch (lime segmented control, keyboard `D` toggles) sits at the left
of the preview toolbar. **3D is the default.** The mode is remembered on this device and
kept in the link (`&view=dims`).

- **3D:** the cap in print orientation (head on bed, fingers up), free orbit. No camera
  presets and no "installed" view. Nothing else: the preview gets the full width.
- **Dimensions:** a drawing sheet in the app's own style (dark, faint 5 mm grid, model orange
  for cut material, grey dimension lines in JetBrains Mono, lime for the fit-critical size).
  Generated as SVG from the same sizing data as the model, so it updates live with the inputs.
  It replaces the old "Fit section" tab and the reference `sections.png`:
  - **A · Plan, cut at the bump peak:** plug wall with corners, fingers (with bumps) and
    slots; head outline below; tube bores min/max (dashed red/blue) and outside min/max
    (dotted grey). Dimensions: head 71, **across bumps** (lime), plug 60.0, finger chain
    15 · 4 · 15, slot 1.5, wall, plug corner R7, head corner R8.
  - **B · Section through a finger** (print orientation): head 3, plug 28, bump lead-in 5,
    land 1.5, protrusion (lime), wall, 45° max overhang, chamfer 1, bore lines.
  - **Title block:** tube, tolerance, grip, overall size, fits bore, covers outside, finger
    layout (fingers per side, all walls; per axis on rectangular tube), units; plus a legend.
  - Under the title block, two cards with the facts a drawing can't show:
    - **Finger strain** meter (0–1.5 %) with one limit line per common material, labelled
      above/below the bar so labels don't collide: PLA 0.7 %, ABS 1.0 %, ASA 1.0 % (one
      shared line while equal), PETG 1.3 %. A line is green when the cap's strain is under
      it and red when over. Under the bar, one chip per material (PLA, PETG, ABS, ASA):
      "≤ limit % · OK / too high". Then the deflection range and a plain-language line
      naming the materials that work. Limits are for long-term bending across layer lines.
      **The PLA, ABS and ASA limits are placeholder estimates** (only PETG comes from the
      reference: 0.9 % target, ~1.3 % still fine); confirm them with print-and-flex tests
      before release, and keep them in one table so new materials (TPU, PA, PC) are one row.
    - **Printing advice:** material, layers, perimeters (≥ 4, or ≥ 5 for Stiff),
      orientation, no supports, volume and weight using the chosen material's density.
  - **Hover a dimension** (mouse), **Tab** to it (keyboard), or **tap** it (touch) to
    highlight it, so it's clear where it starts and ends. Each dimension, leader and radius is
    one group; the whole group reacts, with a generous hit area along its lines and label:
    - its extension lines, dimension line, ticks and label turn white with a lime glow,
    - **lime dots** mark the two points it measures between (one for a leader),
    - the rest of the drawing fades to ~40 % so the highlighted one stands out (product only;
      the canvas prototype does not fade),
    - a tooltip names it and says why it matters, e.g. "Across bumps: 64.4 mm, bump peak to
      bump peak. Bigger than the largest bore (63), so the fingers always grip.",
    - if the dimension comes from a setting (plug length, finger thickness, weld-seam gap,
      corner radii…), the matching input on the left gets the same lime outline, and the
      other way round: focusing that input highlights its dimension.
    - Screen readers get the same text as each group's accessible name.
  - **Edit a dimension on the drawing:** click its value (or Enter / F2 when it has focus) and a
    small field opens on the label. Enter or leaving the field applies it, Escape cancels; a
    value that isn't a positive number is ignored. A value the cap can't be built with is
    applied, but the field stays open on it, red, with an undo button in place of "mm" (see
    "A value the cap can't be built with" below); the sheet fades, the field does not. Every dimension except "45° max overhang"
    is editable, and an edit is an Advanced value like any other (Grip turns Custom, the link
    and command line carry it, Clear all removes it). Sizes the drawing derives move their
    base value so the cap gets exactly the typed size: head → `head_overhang`, across bumps
    and bump height → `bump_interference`, plug → `plug_clearance`. The rest set their own
    parameter (plug length, finger width, weld-seam gap, slot, wall, corner radii, head
    thickness, lead-in, land, chamfer). The drawing redraws and keeps focus on the dimension.
  - Nothing is shown twice: sizes that are on the drawing (plug body, across bumps, head,
    plug length, finger width and gap) are not repeated in the title block.
  - Phone: the two views stack; pinch to zoom the sheet.

- **Change sizes on the 3D model** (3D view, `src/web/endcap/CapView.tsx`, parts from
  `src/core/endcap/parts.ts`):
  - **Hover** a part (mouse): it turns lime, its main size is drawn on the model (white
    dimension line standing ~4 mm off the part, lime end dots, value label), and a card
    beside the part lists all of that part's sizes, the drawn one highlighted.
  - **Click** it (tap on touch): the card gets fields, the main one focused. Enter or leaving
    a field applies it, Escape or × closes; "auto 28" under a field shows the value without
    the override. The field in focus is the size drawn on the model (its label turns lime),
    so you see which dimension you are about to change. A value the cap can't be built with
    is still applied (the model greys out, the build error shows), but the field keeps what was
    typed, turns red and gets an undo button in place of "mm": it puts back the value from
    before the cap broke (however many bad values were tried since) and the model builds
    again. A card line says "The cap can't be built with this value. Change it, or undo."
    Text that isn't a positive number is not applied: the field is red until fixed; the card stays where it is and the
    value label slides along its line to stay clear of the card. The model rebuilds in place,
    the camera stays put. A drag still orbits:
    only a click that moved under 5 px opens the card. Clicking empty space closes it.
  - Parts → sizes (the same edits as the drawing, so both views change the same values):
    finger → length, width, thickness · bump → height, across bumps, lead-in, land ·
    rigid corner → corner radius, plug size (X and Y on a rectangular cap) · slot → width ·
    weld-seam gap → width · head → size (along the edge nearest the pointer on a
    rectangular cap), thickness, corner radius · bed-edge chamfer → chamfer.
  - The floor of a slot or of the gap counts as that slot or gap, so a narrow slot is easy to
    point at.

- **A value the cap can't be built with** (same in the Advanced panel, on the drawing and in
  the 3D card): it is applied, so the build error says why, but it is not reverted. The field
  keeps what was typed, turns red, and an undo button takes the place of its unit. Undo puts
  back the value from before the cap broke (however many bad values were tried since; "back
  to auto" when there was no value), the model builds again and the focus returns to the
  field or dimension. A line says "The cap can't be built with this value. Change it, or
  undo." The Advanced panel applies as you type, so its field turns red while the value
  can't be built and clears as soon as one can; the red field is the one that differs from
  the last cap that could be built.
  The "This cap can't be built" card has an **Undo** button too, first and primary, next to
  "Open Advanced" (and "Use 30x30x2" when a common size would build): it goes back to the
  last cap that could be built, everything that changed since (Advanced values, size,
  tolerance, material, grip); its accessible name lists them, e.g. "Undo: back to bump
  interference auto, slot width auto". It is not shown when no cap has been built yet (a
  broken link opened directly).

Status in the toolbar: "Model up to date" / "Updating…".

The 3D view is centred horizontally and vertically in the whole preview area (equal space
above and below; the toolbar and hint row float over its edges). The Dimensions sheet starts
directly under the toolbar, with no extra space, and its two columns (plan; section + title
block + cards) are aligned to the top. It is centred horizontally only.

### Export (preview toolbar, always visible)
- **Download STL** split button stays in the preview toolbar (primary; file name
  `TubeEndCap_<size>[_stiff].stl` in its tooltip). Its chevron opens a **Download as** menu
  with all three formats, each with a one-line "what it's for" and the file name:
  - **STL**: mesh for any slicer (same as the main button)
  - **3MF**: mesh with units and print notes, opens head-down in common slicers
  - **STEP**: exact solid for CAD (Fusion, FreeCAD, Onshape)
- A **share split button** sits next to it: the link icon copies the link in one click;
  its chevron opens a **Share these settings** menu with two items, each showing exactly
  what will be copied:
  - **Copy link**: "Opens this exact cap in the app…", with the link in a mono box.
  - **Copy as command**: "Makes the same files without a browser, for scripts and AI
    agents. Needs Node.js.", with the command (`npx 3dtoolset square-tube-end-cap --size
    70x70x4 --tol 1,1 --fit stiff --format stl`) in a mono box.
  - Footer: the link and the command use the same option names; `npx 3dtoolset --help`
    lists them all. Opening this menu closes the download menu, and the other way round.
- **STEP is required** (it may ship after STL/3MF). It needs a B-rep CAD kernel in WASM,
  which is large, so it loads only when STEP is first requested: the menu item shows a
  progress state ("Preparing STEP export… 40 %") the first time, then it is cached for
  offline use.

### Warnings
There is no details panel, so warnings come to the user: a strain warning shows as a card
over the preview in both 3D and Dimensions, and in Dimensions the strain meter turns red.

### Validation states
| Case | Behaviour |
|---|---|
| Size can't be parsed | Red field + message with an example. Preview shows last valid cap, dimmed. Export labelled with that cap's size. |
| `check()` fails (e.g. 16x16x2) | Field error + "This cap can't be built" card listing each reason in plain words, one-click fixes ("Use 20x20x2", "Open Advanced"). Export disabled with a reason. |
| Builds, but strain > 1.3 % | Non-blocking warning with the auto value as a one-click fix ("Use auto length (31 mm)") or "Keep". |
| Informational (1 finger per side → no weld-seam gap) | Blue note. A fix is offered only if it would build (e.g. 2 fingers per side). |

## 7. Accessibility

- Real buttons, links, labelled inputs; segmented controls are `radiogroup`, view switch is
  `tablist`, sliders expose `aria-valuetext` ("Layer 128, Z 25.60 millimetres").
- Text contrast ≥ 4.5:1 on all surfaces; feature colours differ in lightness as well as hue,
  and every colour legend can toggle items.
- Every viewport action has a keyboard equivalent; focus rings visible.
- Touch targets ≥ 40 px desktop, ≥ 44 px phone.

## 8. Visual language

Dark "workshop instrument" theme. Inter for UI, JetBrains Mono for every number, file name
and G-code.

| Role | Colour | Used for |
|---|---|---|
| Background / panel / border | `#0E1013` / `#15181D` / `#2A3038` | surfaces |
| Text / secondary text | `#E8EAED` / `#A3ACB7` | copy |
| **Accent (lime)** | **`#96DB02`** (hover `#ABEB2A`, tint text `#C9F27A`, on-accent text `#132000`) | primary actions, current selection, sliders, logo, selected-model glow, "good" states (badge, "Model up to date", strain under target) |
| **Model orange** | **`#FF8A1F`** (shade `#D2690C`, edge `#FFC08A`) | the 3D model in every viewport, outer-wall colour in the G-code viewer. Same saturation as the lime so the two read as one palette, with orange always meaning "the part" |
| Caution amber | `#F5A524` | values above target that are still OK (e.g. Stiff strain 1.16 %) |
| Warning / error | amber card `#221B10`, red `#FF6B6B` | risky builds, invalid input |

The accent is never used on the model, and the model orange never on UI controls.

## 9. Implementation notes that affect UX

- 3D: three.js (WebGL2). G-code as batched line segments; extrusion width for close zoom later.
- G-code parsing: Web Worker reading `File.stream()`; `.gcode.3mf` unzipped in the browser.
- End cap geometry: manifold-3d (WASM) for the CSG (extrude, union, cut) → STL/3MF in
  milliseconds. STEP needs a B-rep kernel (OpenCascade WASM, e.g. via replicad), lazy-loaded
  only on demand. Building the STEP model with the same feature order as the CadQuery
  reference keeps the two outputs comparable.

## 9a. Command-line twins (for LLMs and scripting)

Where a tool's output can be produced without a browser, it also runs as a **command-line
tool that produces the same output from the same inputs**, so LLM agents, CI jobs and batch
runs can use it without a browser. This is a product requirement, not a nice-to-have.
The language is whatever fits; for this app it is **TypeScript, shared with the web UI**.

**One code base, two front ends**
- `src/core`: all tool logic in plain TypeScript, with no DOM: size parsing, sizing
  rules, `check()`, geometry (manifold-3d WASM), STL/3MF writers, STEP (OpenCascade WASM),
  G-code parsing and statistics. The web app runs it in Web Workers.
- `src/web`: the UI. It only calls core.
- `src/cli`: a thin wrapper that turns command-line options into core calls and writes
  files and JSON. It runs on Node (also Deno and Bun), and the same WASM kernels run there.
- Rule, enforced by the type check (`tsconfig.core.json`): core has no `dom` lib and no `window`/`document`; file
  reading and writing is passed in by each front end. Anything in core is automatically
  available both in the browser and from the command line.
- No drift is possible: same code, same WASM, so the files are byte-identical. The original
  Python reference's output is frozen into golden fixtures (`fixtures/<tool>/*.json`) that
  core is tested against; the reference itself is no longer in the repo, so the TypeScript
  core is the source of truth and a fixture changes only on purpose.

**Which tools**
- **Generators** (Square tube end cap designer and future parametric tools): full output, i.e. the
  STL / 3MF / STEP files, plus the numbers the UI shows (fit, strain per material, printing
  advice, volume).
- **Viewers / analysers** (G-code viewer): what can be put in words or numbers: summary JSON
  (layers, print time, filament, feature mix, speeds, per-layer stats), plus layer views
  as SVG (the same 2D renderer as the app's previews, so no WebGL is needed on the command line).
- A tool that is only an interactive view, with nothing to compute or export, gets no
  command-line twin.

**Interface (same shape for every tool)**
- `npx 3dtoolset <tool> [options]`, e.g. `npx 3dtoolset square-tube-end-cap --size 70x70x4
  --tol 1,1 --fit stiff --format stl,step --out ./caps/`. For machines without Node, a
  single-file binary is also offered (`bun build --compile` / `deno compile`).
- **Option names match the app's URL parameters** (`size`, `tol`, `fit`, `view`; advanced
  overrides by their code name, e.g. `--set plug_len=31`). The app link, the command line
  and the docs all use the same names, and both parse them with the same code from core.
- `--json`: machine-readable result on stdout (all numbers, warnings, errors with the same
  wording as the UI, and file paths written). `--dry-run`: numbers only, no files.
  `--url`: prints the app link for these settings, so a person can open what the agent made.
- Deterministic, no prompts, no network, meaningful exit codes (0 ok, 1 can't build,
  2 bad input), and a full `--help` with examples. That help text is the main thing an
  LLM reads.
- A plain-text tool list (`npx 3dtoolset --list`, plus `llms.txt` on the website) says what
  each tool does and how to call it.

**In the app**
- The Copy link button gets a second item, **Copy as command**, which gives the command line
  for the current settings.

## 10. Decisions

- STEP export is required (it may land after STL/3MF); the CAD kernel is lazy-loaded.
- Tool 2 is named **Square tube end cap designer** everywhere.
- No horizontal tool menu: burger menu lists all tools; the logo is Home; Home is a tool
  grid in a suggested order by default (tools that make parts first, viewers last), with
  previews taken from the tools themselves.
- Every tool whose output can be made without a browser also runs from the command line
  (same inputs, same output, JSON results) so LLMs can use it. Tool logic is written once in
  TypeScript and shared by the web app and the command-line tool (section 9a).

## 11. Open questions

1. Product name (mockups use "3D Toolset").
2. G-code viewer: support Prusa binary `.bgcode` in v1?
3. Should a light theme ship in v1 or later?
4. Phone support for the G-code viewer: full, or view-only with a simplified UI?

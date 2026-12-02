# One-size end cap for square & rectangular tube (PETG, support-free)

Enter a tube size such as `70x70x4`, `40x40x2` or `30x40x2` (square or rectangular). The generator sizes the plug, the fingers, the bumps and the head for that tube and its tolerance range. It works for tubes from about **20 × 20** mm upward.

## Files
| File | Use |
|---|---|
| `SquareTubeEndCap/` (folder: `.py` + `.manifest`) | **Fusion 360 parametric model**: run it, enter the tube size and you get a full timeline driven by User Parameters |
| `reference_cadquery.py` | Command-line generator (CadQuery): writes STEP + STL for any square or rectangular size |
| `render_preview.py` | Renders a preview PNG (print orientation + installed, key dimensions underneath) for any size |
| `TubeEndCap_70x70.step` / `.stl` | Ready-made 70 × 70 × 4 cap, in print orientation |
| `TubeEndCap_70x70x4_stiff.step` / `.stl` | 70 × 70 × 4 **stiff** version: grips about 2.3× harder (see [Stiff version](#stiff-version-snugger-fit)) |
| `TubeEndCap_30x40x2.step` / `.stl` | Ready-made 30 × 40 × 2 cap |
| `TubeEndCap_30x40x2_stiff.step` / `.stl` | 30 × 40 × 2 **stiff** version: grips about 2.3× harder |
| `preview_70x70x4.png`, `preview_70x70x4_stiff.png`, `preview_30x40x2.png`, `preview_30x40x2_stiff.png` | Renders of each ready-made cap: print orientation + installed, key dimensions underneath |
| `sections.png` | Fit sections of the standard 70 × 70 × 4 cap |

## Fusion 360
1. Utilities → **Add-Ins** → *Scripts and Add-Ins* → **+** → *Script or add-in from device* → select the `SquareTubeEndCap` folder.
2. Run **SquareTubeEndCap**. Two prompts appear:
   * **Tube size**: `70x70x4` or `30x40x2` (outside X × outside Y × wall). The short form `70x4` (square) and a decimal comma (`50x50x2,5`) also work.
   * **Tolerance ±**: `outside inside`, e.g. `1 1`. One number applies to both.
3. A new design is created, and a summary shows the fit range, finger layout and strain.
4. To fine-tune, use **Modify → Change Parameters**. For a **different tube size, run the script again**: finger count, width and plug length are chosen when the script runs.
   Parameters that differ per side end in `_x` / `_y`. For example, `finger_w_x` is the finger width on the two walls that run along X (the first size number).

## Command line (STEP + STL)
```
pip install cadquery
python reference_cadquery.py 40x40x2                     # -> TubeEndCap_40x40x2.step / .stl
python reference_cadquery.py 30x40x2                     # rectangular: 1st number along X, 2nd along Y
python reference_cadquery.py 50x50x3 --tol 0.5           # +/-0.5 outside and inside
python reference_cadquery.py 60x60x3 --od-tol 0.5 --id-tol 1 --out caps
python reference_cadquery.py 80x80x5 --set plug_len=35 --set bump_interference=0.7
python reference_cadquery.py 30x30x2 --dry-run           # print the sizing only
python reference_cadquery.py 70x70x4 --set plug_wall=2.25 --set bump_interference=0.7 \
       --set plug_len=28 --name TubeEndCap_70x70x4_stiff  # stiff version, custom file name
```

## Preview images
`render_preview.py` takes the same size, `--tol` and `--set` options as `reference_cadquery.py`. The caption is computed from the same sizing code, so it always matches the cap. When `--set` changes the fit, the caption also states the grip compared with the standard cap.
```
pip install cadquery matplotlib
python render_preview.py 40x40x2                                   # -> preview_40x40x2.png
python render_preview.py 30x40x2 --step TubeEndCap_30x40x2.step    # render an existing STEP file
python render_preview.py 70x70x4 --set plug_wall=2.25 --set bump_interference=0.7 \
       --set plug_len=28 --label "STIFF version" --out preview_70x70x4_stiff.png
```
It renders off-screen with VTK, which comes with CadQuery and needs an OpenGL context (a normal desktop session works).

## How one print fits every tube
| Feature | Rule (70 × 70 × 4, ±1 shown in brackets) |
|---|---|
| Rigid plug body | smallest bore − 2 × 0.5 mm clearance (**60.0**) |
| Bumps on the fingers | largest bore + 2 × 0.5 mm interference (**64.0**) |
| Head | largest outside (**71.0**) × 3 mm thick (tube/25, from 3 to 6 mm) |
| Head corner radius | 2 × wall, like the tube's outer radius (**R8**) |
| Plug corner radius | 1.5 × wall + 1, clears the tube's inner radius (**R7**) |
| Plug / finger length | finger root strain stays ≤ 0.9 % at full deflection, and is at least 0.4 × tube size (max 40) (**28**) |
| Fingers | **2 per side** with a 4 mm weld-seam gap in the middle, each up to 20 mm wide (**15**). Narrow sides get **1 per side**. On rectangular tube each side is laid out separately |

A finger is 1.8 mm thick (4 × 0.45 mm lines). It deflects from 0.5 mm in the largest bore to 1.5 mm in the smallest, with ±1 tolerance. Root strain is ≤ 0.9 % (~16 MPa), which is well inside PETG's elastic range.

Sizes with **1 finger per side** have no centre gap for an internal weld seam. Examples are 20–30 mm tubes and 40 × 40 × 3. Grind the bead flush at the tube end, or try `--set fingers_per_side=2` (it errors if the fingers would get too narrow).

## Stiff version (snugger fit)
Use the `_stiff` files when the standard cap goes in and comes out too easily. The fingers are thicker and press harder against the tube wall. The cap holds by friction, so pull-out force rises by about the same factor as the finger force.

| | Standard | Stiff |
|---|---|---|
| Finger thickness `plug_wall` | 1.8 mm (4 lines) | **2.25 mm (5 lines)**, ≈ 1.95× stiffer |
| Bump interference `bump_interference` | 0.5 mm/side | **0.7 mm/side** |
| Across bumps, 70 × 70 × 4 | 64.0 mm | **64.4 mm** |
| Across bumps, 30 × 40 × 2 | 28.0 × 38.0 mm | **28.4 × 38.4 mm** |
| Finger deflection, smallest / nominal / largest bore | 1.5 / 1.0 / 0.5 mm | 1.7 / 1.2 / 0.7 mm |
| Finger force vs standard, same bores | — | **×2.2 / ×2.3 / ×2.7** |
| Plug length | 28 mm (70), 27 mm (30 × 40) | same, pinned with `plug_len` |
| Worst-case root strain | 0.82 % (70), 0.90 % (30 × 40) | 1.16 % (70), 1.27 % (30 × 40) |

The plug length is pinned on purpose. Left to the automatic rule (strain ≤ 0.9 %), it would grow to 31 mm on the 70 cap, and the longer fingers would undo about a third of the extra stiffness. Strain up to ~1.3 % is still well inside PETG's elastic range.

* **Print with ≥ 5 perimeters** so the 2.25 mm fingers are solid.
* Insertion needs noticeably more force: tap it in with a rubber mallet.
* Still too easy: `bump_interference` 0.9. Too hard to insert: `bump_interference` back to 0.5 with the thick fingers, which still gives about 2× the standard grip.
* **Fusion:** run the script for the size, then set `plug_wall` = 2.25 mm and `bump_interference` = 0.7 mm in Change Parameters. Keep `plug_len` as it is.
* **Other sizes, CLI:** `--set plug_wall=2.25 --set bump_interference=0.7`. Add `--set plug_len=N` to keep the standard length; `--dry-run` shows what N is.

## Print orientation & settings (PETG)
* Print it **as modelled**: the visible top face sits on the bed and the fingers point up. **No supports**. All overhangs are ≤ 45° (bump undersides and the head chamfer).
* 0.2 mm layers, 0.4 mm nozzle, **≥ 4 perimeters** so the fingers print solid (**≥ 5** for the stiff version). Use 5 top/bottom layers and 25–40 % infill.
* Slow outer walls a little (≈ 40 mm/s) for clean fingers. A brim isn't needed.

## Tuning (Fusion: Change Parameters, CLI: `--set name=value`)
| Symptom | Change |
|---|---|
| Goes in / comes out too easily | use the [stiff version](#stiff-version-snugger-fit) settings |
| Too loose in the largest tubes | `bump_interference` +0.2 |
| Too hard to push into the smallest tubes | `bump_interference` −0.2, or `plug_wall` 1.6 (softer fingers) |
| Plug body rubs | `plug_clearance` +0.2 |
| Plug corners hit the tube's inner radius | `plug_corner_r` +1 |
| Weld seam hits a finger | `center_gap` (Fusion: `center_gap_x` / `center_gap_y`) up to the bead width + 1 mm (2-finger sides) |
| Tube too small ("too small for flexible fingers") | lower `plug_corner_r` or `slot_w` (CLI) |

Notes: insert with a rubber mallet. For outdoor or vibrating use, PETG slowly relaxes under constant load, so add a dab of silicone or PU adhesive on the fingers for permanent retention.
`plug_corner_r` must stay larger than `plug_wall`.

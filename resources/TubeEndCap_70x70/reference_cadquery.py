"""
Square / rectangular tube end cap generator (CadQuery). Same sizing rules and feature
order as the Fusion 360 script (SquareTubeEndCap/SquareTubeEndCap.py, square only).

Usage
    python reference_cadquery.py 70x70x4                  # tube outside X x outside Y x wall (mm)
    python reference_cadquery.py 30x40x2                  # rectangular tube
    python reference_cadquery.py 40x3 --tol 0.5           # short form (square), +/-0.5 outside and inside
    python reference_cadquery.py 50x50x2,5 --od-tol 0.5 --id-tol 1
    python reference_cadquery.py 60x60x3 --set plug_len=30 --set bump_interference=0.7
    python reference_cadquery.py 80x80x5 --out ./caps --dry-run   # print sizing only

Orientation = print orientation: visible top face of the cap is on the bed (Z=0),
plug points up (+Z). The first size number runs along X, the second along Y.
"""
import argparse
import math
import os
import re
import sys

# ---------------- fixed design rules (mm) ----------------
PLUG_CLEARANCE = 0.5      # per side, rigid plug body vs SMALLEST bore
BUMP_INTERFERENCE = 0.5   # per side, finger bump vs LARGEST bore
HEAD_OVERHANG = 0.0       # per side, extra beyond LARGEST outside
HEAD_CHAMFER = 1.0        # on the visible (bed) edge
PLUG_WALL = 1.8           # = finger thickness (4 x 0.45 mm lines)
SLOT_W = 1.5              # slot between finger and rigid corner
WELD_GAP = 4.0            # gap between the 2 fingers of a side (weld seam relief)
BUMP_LAND = 1.5           # flat contact land height on bump
BUMP_LEAD = 5.0           # lead-in ramp height
MAX_STRAIN = 0.009        # target peak finger strain in the smallest bore (PETG)
MIN_FINGER_2 = 5.0        # narrowest finger that still gets the 2-per-side layout
MAX_FINGER_W = 20.0       # wider fingers just add insertion force
MIN_FINGER_1 = 6.0        # single fingers narrower than this eat into the corner land
MIN_FINGER = 3.0          # smallest finger that is still worth printing

# auto-sized values that can also be forced with --set NAME=VALUE (apply to all sides)
OVERRIDABLE = {"head_t", "head_corner_r", "plug_corner_r", "plug_len", "corner_land",
               "center_gap", "fingers_per_side", "finger_w"}


def parse_size(text):
    """'70x70x4', '30 x 40 x 2', '70x4', '50x50x2,5' -> (outside X, outside Y, wall)."""
    nums = [float(n.replace(",", ".")) for n in re.split(r"\s*[xX*×]\s*", text.strip()) if n]
    if len(nums) == 2:
        nums = [nums[0], nums[0], nums[1]]
    if len(nums) != 3:
        raise ValueError(f"Can't read tube size '{text}'. Use OUTSIDExOUTSIDExWALL, e.g. 70x70x4 or 30x40x2")
    return tuple(nums)


def finger_layout(p, plug_len_side, overrides):
    """Fingers along one wall whose plug outside length is plug_len_side.
    Returns dict(n, gap, fw, edge, flat)."""
    def ov(key, default):
        return overrides.get(key, default)

    flat = plug_len_side - 2 * p["plug_corner_r"]
    half = flat / 2
    land = ov("corner_land", min(4.5, max(1.5, 0.075 * plug_len_side)))  # rigid flat by each corner
    gap = ov("center_gap", WELD_GAP)
    n = ov("fingers_per_side", None)
    fw2 = math.floor((half - land - p["slot_w"] - gap / 2) * 10) / 10
    if n is None:
        n = 2 if fw2 >= MIN_FINGER_2 else 1
    if n == 2:
        fw = ov("finger_w", min(fw2, MAX_FINGER_W))
        edge = gap / 2 + fw
    elif n == 1:
        gap = 0.0
        fw = math.floor(2 * (half - land - p["slot_w"]) * 10) / 10
        if fw < MIN_FINGER_1:  # small tube: give up the corner land; slot may end <= 0.5 mm into the corner radius
            fw = math.floor(min(MIN_FINGER_1, 2 * (half - p["slot_w"] + 0.5)) * 10) / 10
        fw = ov("finger_w", fw)
        edge = fw / 2
    else:
        raise ValueError("fingers_per_side must be 1 or 2")
    return dict(n=n, gap=gap, fw=fw, edge=edge, flat=flat)


def size_cap(tube_x, tube_y, tube_wall, od_tol=1.0, id_tol=1.0, **overrides):
    """Derive every cap dimension from the tube. Returns a dict of mm values.
    Per-axis values end in _x / _y. `overrides` replaces any key before the derived
    values are computed (e.g. plug_len=30, bump_interference=0.7, fingers_per_side=1)."""
    p = dict(tube_wall_nom=tube_wall, tube_OD_tol=od_tol, tube_ID_tol=id_tol,
             plug_clearance=PLUG_CLEARANCE, bump_interference=BUMP_INTERFERENCE,
             head_overhang=HEAD_OVERHANG, head_chamfer=HEAD_CHAMFER, plug_wall=PLUG_WALL,
             slot_w=SLOT_W, bump_land=BUMP_LAND, bump_lead=BUMP_LEAD)
    unknown = set(overrides) - set(p) - OVERRIDABLE
    if unknown:
        raise ValueError(f"Unknown parameter(s): {', '.join(sorted(unknown))}. "
                         f"Allowed: {', '.join(sorted(set(p) | OVERRIDABLE))}")
    p.update({k: v for k, v in overrides.items() if k in p})

    def ov(key, default):
        return overrides.get(key, default)

    t = p["tube_wall_nom"]
    p["tube_x"], p["tube_y"] = tube_x, tube_y
    big = max(tube_x, tube_y)
    if t <= 0 or min(tube_x, tube_y) <= 2 * t:
        raise ValueError("Wall must be > 0 and smaller than half the outside size")
    for a, od in (("x", tube_x), ("y", tube_y)):
        p[f"tube_ID_min_{a}"] = od - 2 * t - p["tube_ID_tol"]
        p[f"tube_ID_max_{a}"] = od - 2 * t + p["tube_ID_tol"]
        p[f"tube_OD_max_{a}"] = od + p["tube_OD_tol"]
        p[f"head_{a}"] = p[f"tube_OD_max_{a}"] + 2 * p["head_overhang"]
        p[f"plug_{a}"] = p[f"tube_ID_min_{a}"] - 2 * p["plug_clearance"]
        p[f"bump_span_{a}"] = p[f"tube_ID_max_{a}"] + 2 * p["bump_interference"]

    # Head: ~2t outer corner radius like cold-formed tube (EN 10219: 1.6t..2.4t)
    p["head_t"] = ov("head_t", float(min(6, max(3, round(big / 25)))))
    p["head_corner_r"] = ov("head_corner_r", max(2.0, 2 * t))

    # Plug: corner radius clears the tube's inner corner radius (<= ~1.5t)
    p["plug_corner_r"] = ov("plug_corner_r", max(1.5 * t + 1, p["plug_wall"] + 1))
    p["bump_prot"] = (p["bump_span_x"] - p["plug_x"]) / 2          # same on every side
    p["defl_at_ID_min"] = (p["bump_span_x"] - p["tube_ID_min_x"]) / 2
    p["defl_at_ID_max"] = (p["bump_span_x"] - p["tube_ID_max_x"]) / 2

    # Finger length: long enough to keep root strain <= MAX_STRAIN at full deflection,
    # and ~0.4 x tube size (max 40) so bigger caps sit deeper.
    l_eff = math.sqrt(1.5 * p["plug_wall"] * p["defl_at_ID_min"] / MAX_STRAIN)
    l_strain = math.ceil(l_eff + p["bump_lead"] + p["bump_land"] / 2)
    p["plug_len"] = ov("plug_len", float(max(l_strain, round(min(0.4 * big, 40)))))

    # Finger layout: walls facing +/-Y run along X (plug_x long), walls facing +/-X run along Y
    p["fingers_x"] = finger_layout(p, p["plug_x"], overrides)
    p["fingers_y"] = finger_layout(p, p["plug_y"], overrides)

    p["root_strain"] = 1.5 * p["plug_wall"] * p["defl_at_ID_min"] / \
        (p["plug_len"] - p["bump_lead"] - p["bump_land"] / 2) ** 2
    check(p)
    return p


def check(p):
    errs = []
    if p["plug_corner_r"] <= p["plug_wall"]:
        errs.append("plug_corner_r must be larger than plug_wall")
    for a in ("x", "y"):
        f = p[f"fingers_{a}"]
        if f["fw"] < MIN_FINGER:
            errs.append(f"tube too small for flexible fingers along {a.upper()} (flat side of plug only "
                        f"{f['flat']:.1f} mm); try a smaller plug_corner_r or slot_w with --set")
        elif f["edge"] > f["flat"] / 2 + 0.5 + 1e-6:
            errs.append(f"fingers + slots along {a.upper()} are wider than the flat side of the plug")
    if p["plug_len"] - p["bump_lead"] - p["bump_land"] - p["bump_prot"] <= 0:
        errs.append("plug_len too short for the bump")
    if p["head_corner_r"] <= p["head_chamfer"] or 2 * p["head_corner_r"] >= min(p["head_x"], p["head_y"]):
        errs.append("head_corner_r out of range")
    if p["bump_prot"] <= 0:
        errs.append("bump does not protrude (check tolerances / interference)")
    if errs:
        raise ValueError("Cannot build this cap:\n  - " + "\n  - ".join(errs))


def summary(p):
    def fingers(f):
        return f"{f['n']} x {f['fw']:g} wide" + (f", {f['gap']:g} centre gap" if f["n"] == 2 else ", no weld-seam gap")

    def xy(key):
        return f"{p[key + '_x']:.2f} x {p[key + '_y']:.2f}"

    return (
        f"Tube {p['tube_x']:g}x{p['tube_y']:g}x{p['tube_wall_nom']:g}: "
        f"bore {p['tube_ID_min_x']:g}..{p['tube_ID_max_x']:g} x {p['tube_ID_min_y']:g}..{p['tube_ID_max_y']:g}, "
        f"outside up to {p['tube_OD_max_x']:g} x {p['tube_OD_max_y']:g}\n"
        f"Plug body {xy('plug')}, across bumps {xy('bump_span')}, head {xy('head')} x {p['head_t']:g} thick\n"
        f"Plug length {p['plug_len']:g}, corner R{p['plug_corner_r']:g} (head R{p['head_corner_r']:g})\n"
        f"Fingers per side: walls along X {fingers(p['fingers_x'])}; walls along Y {fingers(p['fingers_y'])}\n"
        f"Finger deflection {p['defl_at_ID_max']:.2f} (largest bore) .. {p['defl_at_ID_min']:.2f} "
        f"(smallest bore), root strain ~{p['root_strain'] * 100:.2f} %")


def build(p):
    import cadquery as cq

    head_t, plug_len, plug_wall = p["head_t"], p["plug_len"], p["plug_wall"]
    px, py, cr, bump_prot, slot_w = p["plug_x"], p["plug_y"], p["plug_corner_r"], p["bump_prot"], p["slot_w"]

    z_top = head_t + plug_len
    z_land_top = z_top - p["bump_lead"]
    z_land_bot = z_land_top - p["bump_land"]
    z_bot = z_land_bot - bump_prot

    # Head
    head = (cq.Workplane("XY").rect(p["head_x"], p["head_y"]).extrude(head_t)
            .edges("|Z").fillet(p["head_corner_r"])
            .faces("<Z").edges().chamfer(p["head_chamfer"]))

    # Plug shell
    outer = cq.Workplane("XY").workplane(offset=head_t).rect(px, py).extrude(plug_len) \
        .edges("|Z").fillet(cr)
    inner = cq.Workplane("XY").workplane(offset=head_t).rect(px - 2 * plug_wall, py - 2 * plug_wall) \
        .extrude(plug_len).edges("|Z").fillet(cr - plug_wall)
    body = head.union(outer.cut(inner))

    # Each wall is modelled as the +Y wall and rotated into place.
    # ang 0/180: walls facing +/-Y (distance py/2, run along X); ang 90/270: walls facing +/-X.
    walls = [(0, py / 2, p["fingers_x"]), (180, py / 2, p["fingers_x"]),
             (90, px / 2, p["fingers_y"]), (270, px / 2, p["fingers_y"])]
    for ang, P2, f in walls:
        # Bump: profile in the wall-normal / Z plane, extruded along the wall
        prof = [(P2, z_bot), (P2 + bump_prot, z_land_bot), (P2 + bump_prot, z_land_top), (P2, z_top)]
        b = cq.Workplane("YZ").polyline(prof).close().extrude(f["edge"], both=True)
        body = body.union(b.rotate((0, 0, 0), (0, 0, 1), ang))

        # Slots: cut through wall + bump, full plug height, down to the head
        y_in, y_out = P2 - plug_wall - 1, P2 + bump_prot + 1
        e = f["edge"]
        xs = [(e, e + slot_w), (-(e + slot_w), -e)]
        if f["n"] == 2:
            xs.append((-f["gap"] / 2, f["gap"] / 2))
        for x1, x2 in xs:
            s = (cq.Workplane("XY").workplane(offset=head_t)
                 .center((x1 + x2) / 2, (y_in + y_out) / 2)
                 .rect(x2 - x1, y_out - y_in).extrude(plug_len + 1))
            body = body.cut(s.rotate((0, 0, 0), (0, 0, 1), ang))
    return body


def main(argv=None):
    ap = argparse.ArgumentParser(description="Generate a support-free end cap for square or rectangular tube.")
    ap.add_argument("size", nargs="?", default="70x70x4",
                    help="OUTSIDE_XxOUTSIDE_YxWALL in mm (default 70x70x4; 70x4 = square)")
    ap.add_argument("--tol", type=float, help="+/- tolerance for both outside and inside")
    ap.add_argument("--od-tol", type=float, default=1.0, help="+/- tolerance on outside (default 1)")
    ap.add_argument("--id-tol", type=float, default=1.0, help="+/- tolerance on inside (default 1)")
    ap.add_argument("--set", action="append", default=[], metavar="NAME=VALUE",
                    help="override a parameter, e.g. plug_len=30, fingers_per_side=1")
    ap.add_argument("--out", default=".", help="output directory")
    ap.add_argument("--name", help="output file name without extension (default TubeEndCap_<size>)")
    ap.add_argument("--dry-run", action="store_true", help="print the sizing, don't build")
    a = ap.parse_args(argv)

    try:
        tx, ty, wall = parse_size(a.size)
        od_tol = a.tol if a.tol is not None else a.od_tol
        id_tol = a.tol if a.tol is not None else a.id_tol
        overrides = {}
        for kv in a.set:
            k, _, v = kv.partition("=")
            overrides[k.strip()] = int(v) if k.strip() == "fingers_per_side" else float(v.replace(",", "."))
        p = size_cap(tx, ty, wall, od_tol, id_tol, **overrides)
    except ValueError as e:
        sys.exit(str(e))
    print(summary(p))
    if a.dry_run:
        return

    cap = build(p)
    import cadquery as cq
    os.makedirs(a.out, exist_ok=True)
    name = a.name or f"TubeEndCap_{tx:g}x{ty:g}x{wall:g}"
    cq.exporters.export(cap, os.path.join(a.out, name + ".step"))
    cq.exporters.export(cap, os.path.join(a.out, name + ".stl"), tolerance=0.01, angularTolerance=0.1)
    s = cap.val()
    bb = s.BoundingBox()
    print(f"valid={s.isValid()} solids={len(cap.solids().vals())} vol={s.Volume():.1f}mm3")
    print(f"bbox X {bb.xmin:.2f}..{bb.xmax:.2f}  Y {bb.ymin:.2f}..{bb.ymax:.2f}  Z {bb.zmin:.2f}..{bb.zmax:.2f}")
    print(f"wrote {name}.step / .stl to {os.path.abspath(a.out)}")


if __name__ == "__main__":
    main()

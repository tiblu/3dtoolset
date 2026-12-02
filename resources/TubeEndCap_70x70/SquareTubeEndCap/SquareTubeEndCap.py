"""
SquareTubeEndCap - Fusion 360 script
====================================
Asks for a square or rectangular tube size (e.g. 70x70x4 or 30x40x2) and tolerances,
then builds a fully parametric end cap for it in a NEW Fusion design. Every sketch
dimension and feature is driven by User Parameters, so the cap can be fine-tuned later
via Modify > Change Parameters.

Design intent ("one size fits all" for the given tube)
  * The rigid plug body is sized to the SMALLEST bore (minus clearance).
  * Flexible cantilever fingers (2 per side, or 1 per side on short sides) carry bumps
    sized to the LARGEST bore (plus interference). They flex inward to take up the
    full tolerance range.
  * Head (flange) is sized to the LARGEST outside so the tube edge is always covered.
  * Size-dependent values (finger width / count per side, plug length, corner radii,
    head thickness) are chosen automatically by size_cap() below. The same rules are
    in reference_cadquery.py.
  * The first size number runs along model X, the second along Y. Per-axis parameters
    end in _x / _y: e.g. finger_w_x is the finger width on the walls that run along X.
  * Modelled in PRINT orientation: visible cap face on the bed (Z = 0), plug up.
    All overhangs are <= 45 deg -> prints without supports.

Install: Utilities > Add-Ins > Scripts and Add-Ins > "+" (Add existing script) > pick
the folder that contains this file > Run.
"""

import math
import re
import traceback

import adsk.core
import adsk.fusion

TITLE = "Tube End Cap"
DEFAULT_SIZE = "70x70x4"
DEFAULT_TOL = "1 1"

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

OVERRIDABLE = {"head_t", "head_corner_r", "plug_corner_r", "plug_len", "corner_land",
               "center_gap", "fingers_per_side", "finger_w"}


# ----------------------------------------------------------------------------
# Input parsing
# ----------------------------------------------------------------------------
def parse_size(text):
    """'70x70x4', '30 x 40 x 2', '70x4', '50x50x2,5' -> (outside X, outside Y, wall)."""
    nums = [float(n.replace(",", ".")) for n in re.split(r"\s*[xX*×]\s*", text.strip()) if n]
    if len(nums) == 2:
        nums = [nums[0], nums[0], nums[1]]
    if len(nums) != 3:
        raise ValueError("Can't read tube size '{}'. Use OUTSIDExOUTSIDExWALL, e.g. 70x70x4 or 30x40x2"
                         .format(text))
    return tuple(nums)


def parse_tol(text):
    """'1 1', '0.5; 1', '0,5 / 1', '1' -> (od_tol, id_tol)."""
    nums = [float(n.replace(",", ".")) for n in re.split(r"[\s;/]+", text.strip()) if n]
    if len(nums) == 1:
        nums = nums * 2
    if len(nums) != 2 or min(nums) < 0:
        raise ValueError("Can't read tolerances '{}'. Use e.g. '1 1' (outside inside)".format(text))
    return nums[0], nums[1]


# ----------------------------------------------------------------------------
# Sizing: copied verbatim from reference_cadquery.py (keep the two identical)
# ----------------------------------------------------------------------------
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


def make_params(p):
    """User parameters: (name, expression, comment). Order matters (dependencies first).
    Auto-sized values are written as numbers, relations stay as expressions."""
    def mm(v):
        return "{:g} mm".format(round(v, 3))

    params = [
        # --- tube definition -----------------------------------------------------
        ("tube_OD_x_nom",     mm(p["tube_x"]),        "Tube outside along X, nominal"),
        ("tube_OD_y_nom",     mm(p["tube_y"]),        "Tube outside along Y, nominal"),
        ("tube_wall_nom",     mm(p["tube_wall_nom"]), "Tube wall, nominal"),
        ("tube_OD_tol",       mm(p["tube_OD_tol"]),   "Tube outside tolerance (+/-)"),
        ("tube_ID_tol",       mm(p["tube_ID_tol"]),   "Tube inside tolerance (+/-)"),
    ]
    for a in ("x", "y"):
        A = a.upper()
        params += [
            ("tube_ID_min_" + a, "tube_OD_{}_nom - 2 * tube_wall_nom - tube_ID_tol".format(a),
             "Smallest bore to fit, along " + A),
            ("tube_ID_max_" + a, "tube_OD_{}_nom - 2 * tube_wall_nom + tube_ID_tol".format(a),
             "Largest bore to fit, along " + A),
            ("tube_OD_max_" + a, "tube_OD_{}_nom + tube_OD_tol".format(a), "Largest outside to cover, along " + A),
        ]
    params += [
        # --- fit tuning ---------------------------------------------------------
        ("plug_clearance",    mm(p["plug_clearance"]),    "Per side: rigid plug body vs SMALLEST bore"),
        ("bump_interference", mm(p["bump_interference"]), "Per side: finger bump vs LARGEST bore (grip at max bore)"),
        ("head_overhang",     mm(p["head_overhang"]),     "Per side: head beyond LARGEST tube outside"),
        # --- head (flange) ------------------------------------------------------
        ("head_t",            mm(p["head_t"]),        "Head thickness (auto: tube/25, 3..6)"),
        ("head_corner_r",     mm(p["head_corner_r"]), "Head corner radius (auto: 2 x wall = tube outer radius)"),
        ("head_chamfer",      mm(p["head_chamfer"]),  "45 deg chamfer on the visible (bed) edge"),
        # --- plug ---------------------------------------------------------------
        ("plug_len",          mm(p["plug_len"]),      "Insertion depth = finger length (auto: strain <= 0.9 %)"),
        ("plug_wall",         mm(p["plug_wall"]),     "Plug wall = finger thickness (multiple of line width)"),
        ("plug_corner_r",     mm(p["plug_corner_r"]), "Plug outer corner radius (auto: 1.5 x wall + 1); must be > plug_wall"),
        ("slot_w",            mm(p["slot_w"]),        "Slot between finger and rigid corner"),
        ("bump_land",         mm(p["bump_land"]),     "Flat contact land height on bump"),
        ("bump_lead",         mm(p["bump_lead"]),     "Lead-in ramp height (insertion side)"),
    ]
    for a in ("x", "y"):
        f = p["fingers_" + a]
        A = a.upper()
        params += [
            ("finger_w_" + a,   mm(f["fw"]),
             "Finger width on the walls along {} ({} per side, auto)".format(A, f["n"])),
            ("center_gap_" + a, mm(f["gap"]),
             "Gap between the 2 fingers on the walls along {} (weld-seam relief)".format(A) if f["n"] == 2
             else "Unused: 1 finger per side on the walls along " + A),
        ]
    params += [
        # --- derived (do not edit) ----------------------------------------------
        ("plug_size_x",       "tube_ID_min_x - 2 * plug_clearance", "DERIVED: rigid plug outside along X"),
        ("plug_size_y",       "tube_ID_min_y - 2 * plug_clearance", "DERIVED: rigid plug outside along Y"),
        ("bump_span_x",       "tube_ID_max_x + 2 * bump_interference", "DERIVED: across bumps along X, free state"),
        ("bump_span_y",       "tube_ID_max_y + 2 * bump_interference", "DERIVED: across bumps along Y, free state"),
        ("bump_prot",         "(bump_span_x - plug_size_x) / 2", "DERIVED: bump protrusion per side"),
        ("head_size_x",       "tube_OD_max_x + 2 * head_overhang", "DERIVED: head outside along X"),
        ("head_size_y",       "tube_OD_max_y + 2 * head_overhang", "DERIVED: head outside along Y"),
    ]
    for a in ("x", "y"):
        two = p["fingers_" + a]["n"] == 2
        params.append(("finger_edge_" + a,
                       "center_gap_{0} / 2 + finger_w_{0}".format(a) if two else "finger_w_{} / 2".format(a),
                       "DERIVED: wall centre to outer finger edge, walls along " + a.upper()))
    params += [
        ("defl_at_ID_min",    "(bump_span_x - tube_ID_min_x) / 2", "INFO: finger deflection in smallest bore"),
        ("defl_at_ID_max",    "(bump_span_x - tube_ID_max_x) / 2", "INFO: finger deflection in largest bore"),
    ]
    return params


# Expressions for the bump profile heights (model Z)
Z_TOP = "head_t + plug_len"
Z_LAND_TOP = "head_t + plug_len - bump_lead"
Z_LAND_BOT = "head_t + plug_len - bump_lead - bump_land"
Z_BOT = "head_t + plug_len - bump_lead - bump_land - bump_prot"

EPS = 1e-4  # cm (internal API unit)


def VI(expr):
    return adsk.core.ValueInput.createByString(expr)


def P(x_mm, y_mm, z_mm):
    """Model point from mm (API uses cm)."""
    return adsk.core.Point3D.create(x_mm / 10.0, y_mm / 10.0, z_mm / 10.0)


# ----------------------------------------------------------------------------
# Sketch helpers: geometry is fully constrained by dimensions measured from the
# sketch origin, each driven by a parameter expression (absolute value).
# ----------------------------------------------------------------------------
def sketch_axes(sk):
    """Return (model axis index for sketch X, model axis index for sketch Y)."""
    _o, xv, yv, _z = sk.transform.getAsCoordinateSystem()

    def dominant(v):
        comps = [abs(v.x), abs(v.y), abs(v.z)]
        return comps.index(max(comps))

    return dominant(xv), dominant(yv)


def dim_point(sk, skpt, exprs):
    """exprs: 3-tuple of expressions for model X, Y, Z (abs distance from origin)."""
    ax_x, ax_y = sketch_axes(sk)
    g = skpt.geometry
    dims = sk.sketchDimensions
    H = adsk.fusion.DimensionOrientations.HorizontalDimensionOrientation
    V = adsk.fusion.DimensionOrientations.VerticalDimensionOrientation
    d = dims.addDistanceDimension(sk.originPoint, skpt, H,
                                  adsk.core.Point3D.create(g.x / 2.0, g.y + 0.3, 0))
    d.parameter.expression = exprs[ax_x]
    d = dims.addDistanceDimension(sk.originPoint, skpt, V,
                                  adsk.core.Point3D.create(g.x + 0.3, g.y / 2.0, 0))
    d.parameter.expression = exprs[ax_y]


def draw_rect(sk, p1_mm, p2_mm, e1, e2):
    """Axis-aligned rectangle from two diagonal model points (mm) with expression
    tuples e1/e2 (model X,Y,Z abs-expressions, None for the out-of-plane axis)."""
    lines = sk.sketchCurves.sketchLines
    gc = sk.geometricConstraints
    s1 = sk.modelToSketchSpace(P(*p1_mm))
    s2 = sk.modelToSketchSpace(P(*p2_mm))
    a = adsk.core.Point3D.create(s1.x, s1.y, 0)
    b = adsk.core.Point3D.create(s2.x, s1.y, 0)
    c = adsk.core.Point3D.create(s2.x, s2.y, 0)
    d = adsk.core.Point3D.create(s1.x, s2.y, 0)
    l1 = lines.addByTwoPoints(a, b)
    l2 = lines.addByTwoPoints(l1.endSketchPoint, c)
    l3 = lines.addByTwoPoints(l2.endSketchPoint, d)
    l4 = lines.addByTwoPoints(l3.endSketchPoint, l1.startSketchPoint)
    gc.addHorizontal(l1)
    gc.addHorizontal(l3)
    gc.addVertical(l2)
    gc.addVertical(l4)
    dim_point(sk, l1.startSketchPoint, e1)
    dim_point(sk, l2.endSketchPoint, e2)


def draw_poly(sk, verts):
    """Closed polygon. verts: list of ((x,y,z) mm, (ex,ey,ez) expressions)."""
    lines = sk.sketchCurves.sketchLines
    pts = []
    for (pt, _e) in verts:
        s = sk.modelToSketchSpace(P(*pt))
        pts.append(adsk.core.Point3D.create(s.x, s.y, 0))
    created = []
    first = lines.addByTwoPoints(pts[0], pts[1])
    created.append(first)
    prev = first
    for i in range(2, len(pts)):
        prev = lines.addByTwoPoints(prev.endSketchPoint, pts[i])
        created.append(prev)
    created.append(lines.addByTwoPoints(prev.endSketchPoint, first.startSketchPoint))
    for line, (_pt, e) in zip(created, verts):
        dim_point(sk, line.startSketchPoint, e)


def done(sk):
    sk.isComputeDeferred = False
    return sk


def all_profiles(sk):
    oc = adsk.core.ObjectCollection.create()
    for p in sk.profiles:
        oc.add(p)
    return oc


# ----------------------------------------------------------------------------
# B-rep helpers
# ----------------------------------------------------------------------------
def vertical_edges(body, z0_mm, z1_mm, x_abs_mm, y_abs_mm):
    """Vertical line edges from z0 to z1 at (+/-x_abs, +/-y_abs): the 4 box corners."""
    oc = adsk.core.ObjectCollection.create()
    for e in body.edges:
        g = e.geometry
        if not isinstance(g, adsk.core.Line3D):
            continue
        sp, ep = e.startVertex.geometry, e.endVertex.geometry
        if abs(sp.x - ep.x) > EPS or abs(sp.y - ep.y) > EPS:
            continue
        zs = sorted([sp.z, ep.z])
        if abs(zs[0] - z0_mm / 10) > EPS or abs(zs[1] - z1_mm / 10) > EPS:
            continue
        if abs(abs(sp.x) - x_abs_mm / 10) < EPS and abs(abs(sp.y) - y_abs_mm / 10) < EPS:
            oc.add(e)
    return oc


def add_fillet(root, edges, expr):
    fillets = root.features.filletFeatures
    fi = fillets.createInput()
    try:
        fi.edgeSetInputs.addConstantRadiusEdgeSet(edges, VI(expr), True)
    except AttributeError:
        fi.addConstantRadiusEdgeSet(edges, VI(expr), True)
    return fillets.add(fi)


def add_chamfer(root, edges, expr):
    chamfers = root.features.chamferFeatures
    try:
        ci = chamfers.createInput2()
        ci.chamferEdgeSets.addEqualDistanceChamferEdgeSet(edges, VI(expr), True)
    except AttributeError:
        ci = chamfers.createInput(edges, True)
        ci.setToEqualDistance(VI(expr))
    return chamfers.add(ci)


def extrude(root, profiles, op, extent_expr, symmetric=False, body=None):
    ext = root.features.extrudeFeatures
    inp = ext.createInput(profiles, op)
    if symmetric:
        inp.setSymmetricExtent(VI(extent_expr), False)  # value = each side
    else:
        inp.setDistanceExtent(False, VI(extent_expr))
    if body is not None:
        inp.participantBodies = [body]
    return ext.add(inp)


# ----------------------------------------------------------------------------
def build(design, cap):
    root = design.rootComponent
    up = design.userParameters
    for name, expr, comment in make_params(cap):
        up.add(name, VI(expr), "mm", comment)

    def v(name):  # current value in mm
        return up.itemByName(name).value * 10.0

    head_t = v("head_t")
    plug_len, plug_wall = v("plug_len"), v("plug_wall")
    bump_prot, slot_w = v("bump_prot"), v("slot_w")
    bump_lead, bump_land = v("bump_lead"), v("bump_land")
    # per axis index 0 = X, 1 = Y
    AX = ("x", "y")
    plug = (v("plug_size_x"), v("plug_size_y"))
    head = (v("head_size_x"), v("head_size_y"))

    NEW = adsk.fusion.FeatureOperations.NewBodyFeatureOperation
    JOIN = adsk.fusion.FeatureOperations.JoinFeatureOperation
    CUT = adsk.fusion.FeatureOperations.CutFeatureOperation

    planes = root.constructionPlanes
    pi = planes.createInput()
    pi.setByOffset(root.xYConstructionPlane, VI("head_t"))
    plane_top = planes.add(pi)
    plane_top.name = "Head top / plug root"

    # 1) HEAD -------------------------------------------------------------
    sk = root.sketches.add(root.xYConstructionPlane)
    sk.name = "Head"
    sk.isComputeDeferred = True
    hx, hy = head[0] / 2, head[1] / 2
    eh = ("head_size_x / 2", "head_size_y / 2", None)
    draw_rect(sk, (-hx, -hy, 0), (hx, hy, 0), eh, eh)
    f = extrude(root, done(sk).profiles.item(0), NEW, "head_t")
    f.name = "Head"
    body = f.bodies.item(0)
    body.name = "EndCap"

    add_fillet(root, vertical_edges(body, 0, head_t, hx, hy), "head_corner_r").name = "Head corners"

    bottom = None
    for face in body.faces:
        bb = face.boundingBox
        if isinstance(face.geometry, adsk.core.Plane) and abs(bb.maxPoint.z) < EPS and abs(bb.minPoint.z) < EPS:
            bottom = face
    oc = adsk.core.ObjectCollection.create()
    for e in bottom.edges:
        oc.add(e)
    add_chamfer(root, oc, "head_chamfer").name = "Visible edge chamfer"

    # 2) PLUG SHELL --------------------------------------------------------
    sk = root.sketches.add(plane_top)
    sk.name = "Plug"
    sk.isComputeDeferred = True
    po = (plug[0] / 2, plug[1] / 2)
    pin = (po[0] - plug_wall, po[1] - plug_wall)
    eo = ("plug_size_x / 2", "plug_size_y / 2", None)
    draw_rect(sk, (-po[0], -po[1], head_t), (po[0], po[1], head_t), eo, eo)
    ei = ("plug_size_x / 2 - plug_wall", "plug_size_y / 2 - plug_wall", None)
    draw_rect(sk, (-pin[0], -pin[1], head_t), (pin[0], pin[1], head_t), ei, ei)
    ring = None
    for p in done(sk).profiles:
        if p.profileLoops.count == 2:
            ring = p
    f = extrude(root, ring, JOIN, "plug_len", body=body)
    f.name = "Plug shell"

    z1 = head_t + plug_len
    add_fillet(root, vertical_edges(body, head_t, z1, po[0], po[1]), "plug_corner_r").name = "Plug outer corners"
    add_fillet(root, vertical_edges(body, head_t, z1, pin[0], pin[1]),
               "plug_corner_r - plug_wall").name = "Plug inner corners"

    # 3) BUMPS (profile in wall-normal plane, extruded along wall) ---------
    # Walls facing +/-Y run along X (fingers_x); walls facing +/-X run along Y (fingers_y).
    zt = z1
    zlt = zt - bump_lead
    zlb = zlt - bump_land
    zb = zlb - bump_prot
    for plane, axis, name in ((root.yZConstructionPlane, 1, "Bumps +/-Y"),
                              (root.xZConstructionPlane, 0, "Bumps +/-X")):
        n_ax, run_ax = AX[axis], AX[1 - axis]   # wall normal axis, axis the wall runs along
        sk = root.sketches.add(plane)
        sk.name = name
        sk.isComputeDeferred = True
        er0 = "plug_size_{} / 2".format(n_ax)
        er1 = "plug_size_{} / 2 + bump_prot".format(n_ax)
        for sgn in (1, -1):
            verts = []
            for (r, z, er, ez) in ((po[axis], zb, er0, Z_BOT),
                                   (po[axis] + bump_prot, zlb, er1, Z_LAND_BOT),
                                   (po[axis] + bump_prot, zlt, er1, Z_LAND_TOP),
                                   (po[axis], zt, er0, Z_TOP)):
                pt = [0.0, 0.0, z]
                pt[axis] = sgn * r
                ex = [None, None, ez]
                ex[axis] = er
                verts.append((tuple(pt), tuple(ex)))
            draw_poly(sk, verts)
        f = extrude(root, all_profiles(done(sk)), JOIN, "finger_edge_" + run_ax, symmetric=True, body=body)
        f.name = name

    # 4) SLOTS -> free cantilever fingers -----------------------------------
    sk = root.sketches.add(plane_top)
    sk.name = "Finger slots"
    sk.isComputeDeferred = True
    for axis in (0, 1):            # wall normal axis
        other = 1 - axis           # axis the wall runs along
        n_ax, run_ax = AX[axis], AX[other]
        layout = cap["fingers_" + run_ax]
        edge, gap = v("finger_edge_" + run_ax), v("center_gap_" + run_ax)
        r_in, r_out = pin[axis] - 1.0, po[axis] + bump_prot + 1.0
        e_rin = "plug_size_{} / 2 - plug_wall - 1 mm".format(n_ax)
        e_rout = "plug_size_{} / 2 + bump_prot + 1 mm".format(n_ax)
        E2, E3 = "finger_edge_" + run_ax, "finger_edge_{} + slot_w".format(run_ax)
        a2, a3 = edge, edge + slot_w
        spans = [(a2, a3, E2, E3), (-a3, -a2, E3, E2)]
        if layout["n"] == 2:
            eg = "center_gap_{} / 2".format(run_ax)
            spans.append((-gap / 2, gap / 2, eg, eg))
        for sgn in (1, -1):
            for (t1, t2, et1, et2) in spans:
                p1 = [0.0, 0.0, head_t]
                p2 = [0.0, 0.0, head_t]
                e1 = [None, None, None]
                e2 = [None, None, None]
                p1[other], p2[other] = t1, t2
                e1[other], e2[other] = et1, et2
                p1[axis], p2[axis] = sgn * r_in, sgn * r_out
                e1[axis], e2[axis] = e_rin, e_rout
                draw_rect(sk, tuple(p1), tuple(p2), tuple(e1), tuple(e2))
    f = extrude(root, all_profiles(done(sk)), CUT, "plug_len + 1 mm", body=body)
    f.name = "Finger slots"
    return body


def ask_cap(ui):
    """Ask for tube size and tolerances until valid. Returns the sizing dict or None."""
    size_txt, tol_txt = DEFAULT_SIZE, DEFAULT_TOL
    while True:
        size_txt, cancelled = ui.inputBox(
            "Tube size in mm:  OUTSIDE X x OUTSIDE Y x WALL\n"
            "(e.g. 70x70x4, 30x40x2, or 50x2.5 for square)", TITLE, size_txt)
        if cancelled:
            return None
        tol_txt, cancelled = ui.inputBox(
            "Tube tolerance +/- in mm:  OUTSIDE  INSIDE\n"
            "(e.g. '1 1', or one number for both)", TITLE, tol_txt)
        if cancelled:
            return None
        try:
            tx, ty, wall = parse_size(size_txt)
            od_tol, id_tol = parse_tol(tol_txt)
            return size_cap(tx, ty, wall, od_tol, id_tol)
        except ValueError as e:
            ui.messageBox("{}\n\nPlease try again.".format(e), TITLE)


def run(context):
    ui = None
    try:
        app = adsk.core.Application.get()
        ui = app.userInterface
        cap = ask_cap(ui)
        if cap is None:
            return
        name = "TubeEndCap {:g}x{:g}x{:g}".format(cap["tube_x"], cap["tube_y"], cap["tube_wall_nom"])

        app.documents.add(adsk.core.DocumentTypes.FusionDesignDocumentType)
        design = adsk.fusion.Design.cast(app.activeProduct)
        design.designType = adsk.fusion.DesignTypes.ParametricDesignType
        design.fusionUnitsManager.distanceDisplayUnits = adsk.fusion.DistanceUnits.MillimeterDistanceUnits
        design.rootComponent.name = name
        build(design, cap)
        app.activeViewport.fit()
        up = design.userParameters

        def mm(n):
            return up.itemByName(n).value * 10.0

        def fingers(a):
            f = cap["fingers_" + a]
            s = "{} per side x {:g} mm".format(f["n"], f["fw"])
            return s + (", {:g} mm centre gap".format(f["gap"]) if f["n"] == 2 else ", no weld-seam gap")

        ui.messageBox(
            "{} created.\n\n"
            "Fits bore {:.1f}-{:.1f} x {:.1f}-{:.1f} mm, covers outside up to {:.1f} x {:.1f} mm\n"
            "Plug body {:.2f} x {:.2f}, across bumps {:.2f} x {:.2f}, head {:.2f} x {:.2f} mm\n"
            "Plug length {:.1f} mm\n"
            "Fingers on walls along X: {}\n"
            "Fingers on walls along Y: {}\n"
            "Finger deflection: {:.2f} mm (largest bore) ... {:.2f} mm (smallest bore), "
            "root strain ~{:.2f} %\n\n"
            "Fine-tune via Modify > Change Parameters.\n"
            "For a different tube size, run this script again.\n"
            "Print as modelled (head on bed), no supports.".format(
                name,
                mm("tube_ID_min_x"), mm("tube_ID_max_x"), mm("tube_ID_min_y"), mm("tube_ID_max_y"),
                mm("tube_OD_max_x"), mm("tube_OD_max_y"),
                mm("plug_size_x"), mm("plug_size_y"), mm("bump_span_x"), mm("bump_span_y"),
                mm("head_size_x"), mm("head_size_y"),
                mm("plug_len"), fingers("x"), fingers("y"),
                mm("defl_at_ID_max"), mm("defl_at_ID_min"), cap["root_strain"] * 100),
            TITLE)
    except Exception:
        if ui:
            ui.messageBox("Failed:\n{}".format(traceback.format_exc()))

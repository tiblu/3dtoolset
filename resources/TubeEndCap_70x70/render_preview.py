"""
Preview renderer for the tube end caps: two views (print orientation + installed) with
the key dimensions underneath, saved as a PNG. Uses the same size / --set options as
reference_cadquery.py, so the caption always matches the cap that script builds.

Usage
    python render_preview.py 70x70x4                                  # -> preview_70x70x4.png
    python render_preview.py 30x40x2 --step TubeEndCap_30x40x2.step   # render an existing STEP
    python render_preview.py 70x70x4 --set plug_wall=2.25 --set bump_interference=0.7 \\
           --set plug_len=28 --label "STIFF version" --out preview_70x70x4_stiff.png

Needs: cadquery (includes VTK) and matplotlib  ->  pip install cadquery matplotlib
Rendering is off-screen VTK (needs an OpenGL context: a desktop session, or OSMesa/EGL).
"""
import argparse
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import reference_cadquery as R  # noqa: E402

COLOR = (0.96, 0.52, 0.16)      # PETG orange
EDGE_COLOR = (0.35, 0.15, 0.03)
LINE_W = 0.45                   # extrusion width used to count perimeters


def render_view(polydata, rot_x, azim, elev, size=(1100, 900)):
    """Off-screen render of polydata, returns an RGB uint8 array (rows top-down)."""
    import vtk
    from vtk.util.numpy_support import vtk_to_numpy

    tf = vtk.vtkTransform()
    tf.RotateX(rot_x)
    tpd = vtk.vtkTransformPolyDataFilter()
    tpd.SetInputData(polydata)
    tpd.SetTransform(tf)
    tpd.Update()

    norms = vtk.vtkPolyDataNormals()
    norms.SetInputConnection(tpd.GetOutputPort())
    norms.SetFeatureAngle(30)
    norms.SplittingOn()
    mapper = vtk.vtkPolyDataMapper()
    mapper.SetInputConnection(norms.GetOutputPort())
    actor = vtk.vtkActor()
    actor.SetMapper(mapper)
    pr = actor.GetProperty()
    pr.SetColor(*COLOR)
    pr.SetAmbient(0.25)
    pr.SetDiffuse(0.75)
    pr.SetSpecular(0.25)
    pr.SetSpecularPower(25)

    # dark outlines on sharp edges so the fingers and slots read clearly
    fe = vtk.vtkFeatureEdges()
    fe.SetInputConnection(tpd.GetOutputPort())
    fe.SetFeatureAngle(35)
    fe.BoundaryEdgesOn()
    fe.FeatureEdgesOn()
    fe.ManifoldEdgesOff()
    fe.NonManifoldEdgesOff()
    em = vtk.vtkPolyDataMapper()
    em.SetInputConnection(fe.GetOutputPort())
    em.ScalarVisibilityOff()
    edges = vtk.vtkActor()
    edges.SetMapper(em)
    edges.GetProperty().SetColor(*EDGE_COLOR)
    edges.GetProperty().SetLineWidth(1.4)

    ren = vtk.vtkRenderer()
    ren.AddActor(actor)
    ren.AddActor(edges)
    ren.SetBackground(1, 1, 1)
    # NOTE: don't enable ren.SetUseFXAA(True): on some drivers it makes the read-back image black.
    win = vtk.vtkRenderWindow()
    win.SetOffScreenRendering(1)
    win.SetMultiSamples(8)
    win.AddRenderer(ren)
    win.SetSize(*size)

    cam = ren.GetActiveCamera()
    cam.SetFocalPoint(0, 0, 0)
    cam.SetPosition(0, -1, 0)
    cam.SetViewUp(0, 0, 1)
    cam.Azimuth(azim)
    cam.Elevation(elev)
    cam.OrthogonalizeViewUp()
    ren.ResetCamera()
    cam.Zoom(1.08)

    ren.RemoveAllLights()
    for pos, intensity in (((1, -1.5, 2), 0.85), ((-1.5, 1, 0.5), 0.35), ((0, -1, -1), 0.2)):
        light = vtk.vtkLight()
        light.SetLightTypeToSceneLight()
        light.SetPosition(*[c * 500 for c in pos])
        light.SetFocalPoint(0, 0, 0)
        light.SetIntensity(intensity)
        ren.AddLight(light)

    win.Render()
    grab = vtk.vtkWindowToImageFilter()
    grab.SetInput(win)
    grab.ReadFrontBufferOff()
    grab.Update()
    img = grab.GetOutput()
    w, h, _ = img.GetDimensions()
    arr = vtk_to_numpy(img.GetPointData().GetScalars()).reshape(h, w, -1)[::-1]
    win.Finalize()
    return arr


def grip_ratio(p, p0):
    """Finger force vs the standard cap in a nominal bore: F ~ t^3 * deflection / L^3."""
    def force(q):
        nominal_bore = q["tube_ID_min_x"] + q["tube_ID_tol"]
        defl = (q["bump_span_x"] - nominal_bore) / 2
        l_eff = q["plug_len"] - q["bump_lead"] - q["bump_land"] / 2
        return q["plug_wall"] ** 3 * defl / l_eff ** 3
    return force(p) / force(p0)


def caption(p, p0):
    def both(key):
        x, y = p[key + "_x"], p[key + "_y"]
        return f"{x:g}" if x == y else f"{x:g} × {y:g}"

    lines = math.ceil(p["plug_wall"] / LINE_W - 0.01)
    l1 = (f"Fingers {p['plug_wall']:g} mm thick ({lines} lines)  ·  {p['bump_interference']:g} mm interference  ·  "
          f"{both('bump_span')} mm across bumps  ·  plug {both('plug')} mm, {p['plug_len']:g} mm long  ·  "
          f"head {p['head_x']:g} × {p['head_y']:g} × {p['head_t']:g} mm")
    parts = []
    fx, fy = p["fingers_x"]["n"], p["fingers_y"]["n"]
    if fx != fy:
        parts.append(f"{fx} finger{'s' if fx > 1 else ''} on each {p['tube_x']:g} mm side, "
                     f"{fy} on each {p['tube_y']:g} mm side")
    ratio = grip_ratio(p, p0)
    if abs(ratio - 1) > 0.05:
        parts.append(f"≈ {ratio:.1f}× the grip of the standard cap")
    parts.append(f"PETG, print as shown on the left, no supports, ≥ {lines} perimeters")
    return l1 + "\n" + "  ·  ".join(parts)


def main(argv=None):
    ap = argparse.ArgumentParser(description="Render a preview PNG of a tube end cap.")
    ap.add_argument("size", nargs="?", default="70x70x4", help="OUTSIDE_XxOUTSIDE_YxWALL in mm (default 70x70x4)")
    ap.add_argument("--tol", type=float, help="+/- tolerance for both outside and inside")
    ap.add_argument("--od-tol", type=float, default=1.0, help="+/- tolerance on outside (default 1)")
    ap.add_argument("--id-tol", type=float, default=1.0, help="+/- tolerance on inside (default 1)")
    ap.add_argument("--set", action="append", default=[], metavar="NAME=VALUE",
                    help="parameter override, same as reference_cadquery.py")
    ap.add_argument("--step", help="render this STEP file instead of building the cap "
                                   "(size / --set are still used for the caption)")
    ap.add_argument("--label", help='extra title text, e.g. "STIFF version"')
    ap.add_argument("--out", help="output PNG (default preview_<size>.png)")
    a = ap.parse_args(argv)

    try:
        tx, ty, wall = R.parse_size(a.size)
        od_tol = a.tol if a.tol is not None else a.od_tol
        id_tol = a.tol if a.tol is not None else a.id_tol
        overrides = {}
        for kv in a.set:
            k, _, v = kv.partition("=")
            overrides[k.strip()] = int(v) if k.strip() == "fingers_per_side" else float(v.replace(",", "."))
        p = R.size_cap(tx, ty, wall, od_tol, id_tol, **overrides)
        p0 = R.size_cap(tx, ty, wall, od_tol, id_tol)   # standard cap, for the grip comparison
    except ValueError as e:
        sys.exit(str(e))

    import cadquery as cq
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    shape = cq.importers.importStep(a.step).val() if a.step else R.build(p).val()
    poly = shape.toVtkPolyData(0.02, 0.1)

    views = [(render_view(poly, 0, 30, 32), "Print orientation (head on bed, fingers up)"),
             (render_view(poly, 180, 30, 22), "Installed (plug goes down into the tube)")]
    fig, axs = plt.subplots(1, 2, figsize=(13, 6.2), dpi=110)
    for ax, (img, title) in zip(axs, views):
        ax.imshow(img)
        ax.set_title(title, fontsize=12)
        ax.axis("off")
    title = f"TubeEndCap {tx:g} × {ty:g} × {wall:g}" + (f"  —  {a.label}" if a.label else "")
    fig.suptitle(title, fontsize=15, fontweight="bold", y=0.98)
    fig.text(0.5, 0.035, caption(p, p0), ha="center", fontsize=10.5, color="#333")
    plt.subplots_adjust(left=0.01, right=0.99, top=0.9, bottom=0.1, wspace=0.02)
    out = a.out or f"preview_{tx:g}x{ty:g}x{wall:g}.png"
    fig.savefig(out, facecolor="white")
    print(f"wrote {os.path.abspath(out)}")


if __name__ == "__main__":
    main()

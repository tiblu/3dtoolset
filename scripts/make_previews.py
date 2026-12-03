"""Capture the Home card previews from the tools themselves.

    python3 scripts/make_previews.py            # (re)write public/previews/ and src/web/previews.json

For each tool it opens the real page in headless Chrome (against a Vite dev server it
starts), hides the overlays, frames the 3D view and turns the camera once around the
model. Out come, per tool:
    public/previews/<slug>.webp   the still (first frame), shown on the card
    public/previews/<slug>.mp4    a seamless 360° turntable, played on hover
and src/web/previews.json with the label and alt text for each card.

Needs: Python Playwright (pip install playwright), Google Chrome or Chromium, ffmpeg.
Run it again when a tool's look or its default settings change.
"""
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "previews")
META = os.path.join(ROOT, "src", "web", "previews.json")

W, H = 1120, 700          # card preview, 16:10, 2x for a ~560 px card
FRAMES, FPS = 144, 24     # 6 s per turn
CHROME = next((p for p in ("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser") if os.path.exists(p)), None)

# What each card shows. `zoom` < 1 moves the camera closer than the tool's own framing.
TOOLS = [
    {
        "slug": "square-tube-end-cap",
        "route": "#/square-tube-end-cap?size=70x70x4&tol=1,1&mat=petg&fit=stiff&v=1",
        "zoom": 0.8,
        "label": "70 × 70 × 4 · Stiff · PETG",
        "alt": "The 70 × 70 × 4 end cap in print orientation, head on the bed, fingers up",
    },
    {
        "slug": "gcode-viewer",
        "route": "#/gcode-viewer?sample=1",
        "layers_down": 17,  # stop part-way up, so the infill and the nozzle show
        "zoom": 0.85,
        "label": None,      # read from the layer slider: "layer 44 / 61 · Z 8.6"
        "alt": "A sample print stopped part-way up, the nozzle marker on its rim",
    },
]

HIDE = """
.topbar, .side, .toolbar, .hints, .overlay-cards, .layer-slider, .scrubber, .code-panel { display: none !important; }
"""


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for(url, timeout=60):
    t = time.time()
    while time.time() - t < timeout:
        try:
            urllib.request.urlopen(url, timeout=2)
            return
        except Exception:
            time.sleep(0.3)
    sys.exit(f"dev server did not start at {url}")


def main():
    from playwright.sync_api import sync_playwright

    if not CHROME:
        sys.exit("Google Chrome or Chromium not found")
    if not shutil.which("ffmpeg"):
        sys.exit("ffmpeg not found")
    os.makedirs(OUT, exist_ok=True)
    port = free_port()
    server = subprocess.Popen(["npx", "vite", "--port", str(port), "--strictPort"], cwd=ROOT,
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    meta = {}
    try:
        base = f"http://127.0.0.1:{port}/"
        wait_for(base)
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=CHROME, args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            for tool in TOOLS:
                meta[tool["slug"]] = capture(browser, base, tool)
            browser.close()
    finally:
        os.killpg(server.pid, 15)
    with open(META, "w") as f:
        json.dump(meta, f, indent=2, ensure_ascii=False)
        f.write("\n")
    print("wrote", os.path.relpath(META, ROOT))


def capture(browser, base, tool):
    slug = tool["slug"]
    page = browser.new_page(viewport={"width": W // 2, "height": H // 2}, device_scale_factor=2)
    page.goto(base + tool["route"])
    page.wait_for_function("() => window.__viewport && window.__viewport.content.children.length > 0", timeout=60_000)
    page.wait_for_timeout(1500)
    label = tool["label"]
    if tool.get("layers_down"):
        page.locator("canvas").first.focus()
        for _ in range(tool["layers_down"]):
            page.keyboard.press("ArrowDown")
        page.wait_for_timeout(500)
        label = page.evaluate("""() => {
            const th = document.querySelector('.layer-slider .thumb:not(.lo)');
            const z = Number(document.querySelector('.layer-slider .tag').textContent.split('Z')[1]);
            return `layer ${th.getAttribute('aria-valuenow')} / ${th.getAttribute('aria-valuemax')} · Z ${z}`;
        }""")
    page.add_style_tag(content=HIDE + " .stage3d { position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; }")
    page.wait_for_timeout(500)
    page.evaluate(f"""() => {{
        const v = window.__viewport;
        v.resize();  // keep the tool's own framing: it fits the part, not the travel moves
        const t = v.controls.target;
        v.camera.position.sub(t).multiplyScalar({tool['zoom']}).add(t);
        v.controls.enableDamping = false; v.controls.update();
        const o = v.camera.position.clone().sub(t);
        window.__turn = (a) => {{
            const c = Math.cos(a), s = Math.sin(a);
            v.camera.position.set(t.x + o.x * c - o.y * s, t.y + o.x * s + o.y * c, t.z + o.z);
            v.camera.lookAt(t); v.render();
            return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        }};
    }}""")
    with tempfile.TemporaryDirectory() as tmp:
        for i in range(FRAMES):
            page.evaluate(f"() => window.__turn({i} / {FRAMES} * Math.PI * 2)")
            page.screenshot(path=os.path.join(tmp, f"f{i:04d}.png"))
        ff = ["ffmpeg", "-y", "-loglevel", "error"]
        subprocess.run(ff + ["-i", os.path.join(tmp, "f0000.png"), "-q:v", "86",
                             os.path.join(OUT, f"{slug}.webp")], check=True)
        subprocess.run(ff + ["-framerate", str(FPS), "-i", os.path.join(tmp, "f%04d.png"),
                             "-c:v", "libx264", "-preset", "slow", "-crf", "28", "-pix_fmt", "yuv420p",
                             "-movflags", "+faststart", "-an", os.path.join(OUT, f"{slug}.mp4")], check=True)
    page.close()
    for ext in ("webp", "mp4"):
        p = os.path.join(OUT, f"{slug}.{ext}")
        print(f"{os.path.relpath(p, ROOT)}  {os.path.getsize(p) // 1024} KB")
    return {"label": label or "", "alt": tool["alt"]}


if __name__ == "__main__":
    main()

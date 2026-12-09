"""Rebuild the standalone, offline HTML from the same dashboard sources."""
from pathlib import Path
from base64 import b64encode
from hashlib import sha256
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import argparse
import json
import re

root = Path(__file__).resolve().parents[1]
static = root / "static"
vendor = root / "vendor/sql.js"

def module_source(name, folder=static):
    return re.sub(r"^import .*?;\n|^export ", "", (folder / name).read_text(), flags=re.M)

def script_hash(script):
    return "sha256-" + b64encode(sha256(script.encode()).digest()).decode()

reader = (vendor / "sql-asm-memory-growth.js").read_text()
# This fixed list is the original illustrated artwork for the fictional sample.
# Keep the deploy and source archive independent of any administrator's files.
cover_names = ("severance","the-bear","andor","dune-part-two","slow-horses",
               "the-grand-budapest-hotel","silo","perfect-days","the-wild-robot")
cover_dir = root / "offline/sample-covers"
covers = {name: b64encode((cover_dir / (name + ".webp")).read_bytes()).decode() for name in cover_names}
demo = module_source("demo.js").replace("/* EMBED_SAMPLE_COVERS */ {}", json.dumps(covers, separators=(",",":")))
app = "\n".join([
    (root / "offline/databases.js").read_text(), (root / "offline/artwork.js").read_text(),
    (root / "offline/saved-workspace.js").read_text(), (root / "offline/workspace.js").read_text(),
    (root / "offline/viewer-setup.js").read_text(), (root / "offline/portable-workspace.js").read_text(),
    module_source("story-link.js", root / "offline"), module_source("hosted-recap.js", root / "offline"),
    demo, module_source("recap-video.js"), module_source("share-card.js"), module_source("pdf-download.js"), module_source("report-pdf.js"), module_source("replay-reel.js"),
    module_source("history.js"), module_source("activity.js"), module_source("app.js")
])
scripts = [reader, "(async()=>{\n" + app + "\n})()"]
assert not any("</script" in s.lower() for s in scripts)
hashes = " ".join("'" + script_hash(s) + "'" for s in scripts)
artwork_sources = ("https://en.wikipedia.org/w/api.php https://upload.wikimedia.org/wikipedia/ "
                   "https://query.wikidata.org/sparql https://api.tvmaze.com "
                   "https://static.tvmaze.com/uploads/images/ https://image.tmdb.org/t/p/ "
                   "https://artworks.thetvdb.com/banners/")
policy = f"default-src 'none'; script-src {hashes}; style-src 'unsafe-inline'; img-src data:; media-src blob:; connect-src {artwork_sources}; form-action 'none'; base-uri 'none'"
html = (static / "index.html").read_text()
tab_icon, = re.findall(r'<link id="playback-favicon" [^>]+>', html)
html = html.replace('<meta charset="utf-8">','<meta charset="utf-8">\n<meta name="referrer" content="no-referrer">\n<meta http-equiv="Content-Security-Policy" content="'+policy+'">')
workspace_styles = (static / "style.css").read_text() + "\n" + (root / "offline/viewer-setup.css").read_text()
html = html.replace('<link rel="stylesheet" href="/style.css">', "<style>"+workspace_styles+"</style>")
for style in ("replay", "wrapped"):
    link = f'<link id="{style}-styles" rel="stylesheet" href="/{style}.css">'
    html = html.replace(link, f'<style id="{style}-styles">' + (static / f"{style}.css").read_text() + "</style>")
html = html.replace('<script type="module" src="/app.js"></script>', "")
credits = "\n".join((root / path).read_text() for path in ["LICENSE","vendor/sql.js/LICENSE","vendor/sql.js/AUTHORS"])
html = html.replace("</body>", "<!--\n"+credits.replace("--","—")+"\n-->\n"+"\n".join("<script>"+s+"</script>" for s in scripts)+"\n</body>")
(root / "Playback-offline.html").write_text(html)

viewer = (root / "offline/story-viewer.html").read_text()
viewer = viewer.replace("<!-- PLAYBACK_TAB_ICON -->", tab_icon)
viewer = viewer.replace("/* STORY_STYLES */", (static / "replay.css").read_text())
viewer_scripts = "\n".join([module_source("story-link.js", root / "offline"),
                             module_source("share-card.js"), module_source("pdf-download.js"), module_source("story-pdf.js"), module_source("replay-reel.js")])
assert "</script" not in viewer_scripts.lower()
viewer = viewer.replace("/* STORY_SCRIPTS */", viewer_scripts)
viewer_script, = re.findall(r"<script>(.*?)</script>", viewer, re.S)
viewer = viewer.replace("STORY_SCRIPT_HASH", script_hash(viewer_script))
(root / "Playback-story.html").write_text(viewer)

# Only these two generated pages are ever staged for hosting.
site_files = {"index.html": html, "story.html": viewer}
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--site-dir", type=Path, help="Also write the static web utility to this directory")
site_dir = parser.parse_args().site_dir
if site_dir:
    site_dir.mkdir(parents=True, exist_ok=True)
    for name, contents in site_files.items():
        (site_dir / name).write_text(contents)
with ZipFile(root / "Playback-web.zip", "w") as archive:
    for name, contents in site_files.items():
        archive.writestr(ZipInfo(name), contents, compress_type=ZIP_DEFLATED)

# Package only reviewed source files. Never walk the admin's project directory.
files = ["LICENSE", "README.md", "app.py", ".gitignore", ".env.example",
         "static/index.html", "static/style.css", "static/app.js", "static/history.js", "static/activity.js", "static/demo.js", "static/recap-video.js", "static/share-card.js", "static/pdf-download.js", "static/story-pdf.js", "static/report-pdf.js", "static/replay-reel.js", "static/replay.css", "static/wrapped.css",
         "offline/build.py", "offline/saved-workspace.js", "offline/portable-workspace.js", "offline/workspace.js", "offline/viewer-setup.js", "offline/viewer-setup.css", "offline/databases.js", "offline/artwork.js", "offline/story-link.js", "offline/story-viewer.html", "offline/hosted-recap.js",
         "vendor/sql.js/LICENSE", "vendor/sql.js/AUTHORS", "vendor/sql.js/sql-asm-memory-growth.js"]
files += ["tests/portable-workspace.cjs", "tests/pdf-download.cjs"]
files += ["offline/sample-covers/" + name + ".webp" for name in cover_names]
with ZipFile(root / "Playback-source.zip", "w") as archive:
    for file in files:
        archive.writestr(ZipInfo("Playback/" + file), (root / file).read_bytes(), compress_type=ZIP_DEFLATED)

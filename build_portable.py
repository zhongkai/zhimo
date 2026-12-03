"""Build a self-contained offline edition from the same editor sources."""
import base64
import hashlib
import json
import re
from pathlib import Path
from engine import MODEL_POLICY, SYSTEM, TASKS

ROOT = Path(__file__).resolve().parent
web = ROOT / "web"
def read(name):
    return (web / name).read_text(encoding="utf8")
def build():
    doc = read("index.html").replace('<link rel="stylesheet" href="style.css">', "<style>"+read("style.css")+"</style>")
    bundle = json.dumps({"seed":json.loads(read("seed.json")), "models":json.loads(read("models.json")),
                         "modelPolicy":MODEL_POLICY, "prompts":{"system":SYSTEM,"tasks":TASKS}}, ensure_ascii=False)
    doc = doc.replace('<script src="core.js"></script>',"<script>window.ZHIMO_BUNDLE="+bundle.replace("</","<\\/")+";</script>\n<script>"+read("core.js")+"</script>")
    # An inline script must not contain an HTML closing script tag, even inside JS strings.
    editor = read("editor.js").replace("</script", "<\\/script").replace("</SCRIPT", "<\\/SCRIPT")
    doc = doc.replace('<script src="editor.js"></script>', "<script>"+editor+"</script>")
    notices = read("editor-licenses.txt").replace("</script", "<\\/script")
    doc = doc.replace("</body>", '<script type="text/plain" id="editor-license">'+notices+'</script>\n</body>')
    for name in ("situation","icons","app"):
        inline = "<script>"+read(name+".js")+"</script>"
        if name == "app":
            inline = "<script>"+read("browser-model.js")+"</script>\n"+inline
        doc = doc.replace(f'<script src="{name}.js"></script>',inline)
    hashes = []
    for script in re.findall(r"<script>(.*?)</script>", doc, re.S):
        digest = hashlib.sha256(script.encode()).digest()
        hashes.append("'sha256-" + base64.b64encode(digest).decode() + "'")
    policy = ("default-src 'none'; script-src " + " ".join(hashes) +
              "; style-src 'unsafe-inline'; img-src 'self' data:; connect-src https:; base-uri 'none'; form-action 'none'")
    doc = doc.replace('<meta charset="utf-8">', '<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'">')
    (ROOT/"枝墨.html").write_text(doc,encoding="utf8")
    pages = ROOT / "docs"
    pages.mkdir(exist_ok=True)
    (pages / "index.html").write_text(doc, encoding="utf8")
    (pages / ".nojekyll").touch()
if __name__=="__main__":
    build()

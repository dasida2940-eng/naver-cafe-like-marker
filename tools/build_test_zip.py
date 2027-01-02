"""테스트용 zip 만들기 (진단 기록 켜짐 + [화면 구조 복사] 버튼). 스토어에 올리지 말 것

usage: python3 tools/build_test_zip.py [출력 zip 경로]
"""
import json, pathlib, shutil, sys, tempfile, zipfile
from build_store_zip import ROOT, SRC, build

BUILD = 4  # 테스트용을 새로 보낼 때마다 1씩 올림
version = json.loads((SRC / "manifest.json").read_text(encoding="utf-8"))["version"]
name = f"naver-cafe-like-marker-test-v{version}"
out = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / f"{name}.zip"
d = build(pathlib.Path(tempfile.mkdtemp()) / name)
for f in ("content.js", "popup.js"):
    s = (d / f).read_text(encoding="utf-8")
    assert s.count("const DIAG_BUILD = false;") == 1, f
    (d / f).write_text(s.replace("const DIAG_BUILD = false;", "const DIAG_BUILD = true;"), encoding="utf-8")
shutil.copy(ROOT / "tools" / "diag_capture.js", d / "diag_capture.js")
h = (d / "popup.html").read_text(encoding="utf-8")
(d / "popup.html").write_text(h.replace('<script src="popup.js"></script>', '<script src="popup.js"></script>\n  <script src="diag_capture.js"></script>'), encoding="utf-8")
m = json.loads((d / "manifest.json").read_text(encoding="utf-8"))
m["name"] += " (테스트)"
m["version"] += f".{BUILD}"  # 새 파일로 바뀌었는지 확장 목록에서 바로 확인할 수 있게
m["permissions"] += ["activeTab", "scripting"]
# 크리에이터 모드의 댓글 칸(안쪽 화면) 확인용. 스토어 버전에는 아직 없음
m["host_permissions"] = ["https://m.cafe.naver.com/*"]
m["content_scripts"][0]["matches"].append("https://m.cafe.naver.com/ca-fe/embed/*")
(d / "manifest.json").write_text(json.dumps(m, ensure_ascii=False, indent=2), encoding="utf-8")
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for f in sorted(d.rglob("*")):
        if f.is_file():
            z.write(f, f"{name}/{f.relative_to(d).as_posix()}")
print(out)
print(f"폴더: {d}")

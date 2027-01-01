"""게시글 좋아요·댓글 좋아요 구분 테스트: python3 tests/comment_like.py extension [--shots]"""
import asyncio, pathlib, sys
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).parent
EXT = pathlib.Path(sys.argv[1]).resolve()
STUB = (ROOT / "harness.py").read_text().split('STUB = """')[1].split('"""')[0]
LIKE = '<div class="u_likeit_list_module"><a class="u_likeit_list_btn _button off" href="#" aria-pressed="false">좋아요</a></div>'
PAGE = f"""<!doctype html><meta charset="utf-8"><style>body{{font:13px sans-serif}}td{{padding:8px;border-bottom:1px solid #eee}}table{{width:700px;border-collapse:collapse}}</style>
<table><tbody>{''.join(f'<tr><td class="td_article"><a class="article" href="/testcafe/{i}">글 {i} 제목입니다</a></td><td>작성자</td></tr>' for i in range(1, 6))}</tbody></table>
<div class="ArticleContentBox"><div class="ReplyBox"><div class="like_article" id="art">{LIKE}</div></div>
<div class="CommentBox"><ul class="comment_list">
<li id="901" class="CommentItem"><div class="comment_area"><div class="comment_box"><p class="comment_text_view">하나</p>{LIKE}</div></div></li>
<li id="902" class="CommentItem CommentItem--reply"><div class="comment_area"><div class="comment_box"><p class="comment_text_view">둘</p>{LIKE}</div></div></li>
<li class="CommentItem" data-x="noid"><div class="comment_area">셋 {LIKE}</div></li>
</ul></div></div>
<script>document.querySelectorAll('._button').forEach(b => b.addEventListener('click', e => {{ e.preventDefault(); setTimeout(() => {{
 const on = b.classList.toggle('on'); b.classList.toggle('off', !on); b.setAttribute('aria-pressed', on); }}, 60); }}));</script>"""
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if not ok else ""))


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 760, "height": 420}, device_scale_factor=2)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        await pg.route("https://cafe.naver.com/**", lambda r: r.fulfill(body=PAGE, content_type="text/html; charset=utf-8"))
        await pg.add_init_script(STUB.replace("__MODE__", '"bg_heart"').replace("__STYLE__", '"text"'))
        await pg.goto("https://cafe.naver.com/testcafe/3")
        await pg.evaluate("__initLiked('1')")
        await pg.evaluate("chrome.storage.local.set({likedComments: {'|testcafe|2': {c: null, n: 'testcafe', a: '2', t: 1, ids: ['77']}}})")
        await pg.add_style_tag(path=str(EXT / "style.css"))
        await pg.add_script_tag(path=str(EXT / "content.js"))
        await pg.wait_for_timeout(300)

        async def click(sel):
            await pg.click(sel + " ._button")
            await pg.wait_for_timeout(500)

        async def put(js):
            await pg.evaluate(f"chrome.storage.local.set({js})")
            await pg.wait_for_timeout(250)
        arts = lambda: pg.evaluate("Object.values(chrome.storage.local._d.likedArticles).map(r => r.a).sort()")
        cmts = lambda: pg.evaluate("Object.values(chrome.storage.local._d.likedComments).filter(r => r.a === '3').flatMap(r => r.ids)")
        marks = lambda: pg.evaluate("""Object.fromEntries([...document.querySelectorAll('tr.ncl-liked-row')].map(r => [
            r.querySelector('a').getAttribute('href').split('/').pop(),
            (r.classList.contains('ncl-kind-both') ? 'both' : r.classList.contains('ncl-kind-comment') ? 'comment' : 'article') + ':' + (r.querySelector('.ncl-heart-dot') || {}).textContent]))""")
        A, C, B = "article:♥ 좋아요", "comment:♥ 댓글", "both:♥ 좋아요♥ 댓글"
        check("게시글·댓글이 다르게 표시", await marks() == {"1": A, "2": C}, await marks())
        await click("[id='901']")
        check("댓글 좋아요가 게시글 좋아요로 저장되지 않음", await arts() == ["1"], await arts())
        check("댓글 번호로 저장", await cmts() == ["901"], await cmts())
        check("목록에 댓글로 표시", (await marks()).get("3") == C, await marks())
        await click("#art")
        check("게시글 좋아요는 게시글로 저장", await arts() == ["1", "3"] and await cmts() == ["901"], await arts())
        check("둘 다면 함께 표시", (await marks()).get("3") == B, await marks())
        if "--shots" in sys.argv:
            (ROOT / "out").mkdir(exist_ok=True)
            await pg.screenshot(path=str(ROOT / "out" / "comment_like.png"))
            await put("{heartStyle: 'icon'}")
            await pg.screenshot(path=str(ROOT / "out" / "comment_like_icon.png"))
            await put("{heartStyle: 'text'}")
        await click("[id='902']")
        await click("[id='901']")
        check("댓글 하나 취소해도 다른 댓글이 남으면 유지", await cmts() == ["902"] and (await marks()).get("3") == B, await cmts())
        await click("[id='902']")
        check("댓글 모두 취소하면 게시글 표시만 남음", await cmts() == [] and (await marks()).get("3") == A and await arts() == ["1", "3"], await marks())
        await click("[data-x]")
        n = len(await cmts())
        await click("[data-x]")
        check("번호 없는 댓글도 저장·취소", n == 1 and await cmts() == [], n)
        await put("{showCommentLikes: false}")
        check("댓글 표시 끔", await marks() == {"1": A, "3": A}, await marks())
        await click("[id='901']")
        check("표시를 꺼도 기록은 계속", await cmts() == ["901"] and (await marks()).get("3") == A, await cmts())
        await put("{showArticleLikes: false}")
        check("둘 다 끄면 표시 없음", await marks() == {} and await pg.locator(".ncl-heart-dot").count() == 0, await marks())
        await put("{showCommentLikes: true}")
        check("댓글만 켬", await marks() == {"2": C, "3": C}, await marks())
        await put("{showArticleLikes: true}")
        check("다시 모두 켬", await marks() == {"1": A, "2": C, "3": B}, await marks())
        await put("{enabled: false}")
        check("전체 끄기", await marks() == {}, await marks())
        check("스크립트 오류 없음", not errors, errors[:3])
        await b.close()
    print(f"\n{len(results)}개 중 실패 {results.count(False)}개")
    sys.exit(1 if False in results else 0)


asyncio.run(main())

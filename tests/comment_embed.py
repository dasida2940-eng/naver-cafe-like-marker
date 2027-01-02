"""크리에이터 모드의 댓글 칸(m.cafe.naver.com 안쪽 화면) 좋아요·취소 테스트: python3 tests/comment_embed.py extension
댓글 번호가 화면에 없고, 시간·좋아요 수 글자가 바뀌거나 버튼이 새로 그려지는 경우"""
import asyncio, pathlib, sys
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).parent
EXT = pathlib.Path(sys.argv[1]).resolve()
STUB = (ROOT / "harness.py").read_text().split('STUB = """')[1].split('"""')[0]
PAGE = """<!doctype html><meta charset=utf-8><ul id=u></ul><script>
const S=[{t:'첫 댓글 1등',on:false,time:'방금',n:0},{t:'둘째',on:false,time:'3분 전',n:2}];
window.S=S; window.mode='same';
function item(c,i){const li=document.createElement('li');li.innerHTML=`<b>닉${i}</b><p>${c.t}</p><em>${c.time}</em><a href="#" class="u_likeit_list_btn ${c.on?'on':'off'}" aria-pressed="${c.on}">좋아요</a><i>${c.n}</i>`;
 li.querySelector('a').onclick=e=>{e.preventDefault();setTimeout(()=>{c.on=!c.on;c.n+=c.on?1:-1;
  if(window.mode==='redraw'){li.replaceWith(item(c,i));return}
  const a=li.querySelector('a');a.className='u_likeit_list_btn '+(c.on?'on':'off');a.setAttribute('aria-pressed',c.on);li.querySelector('i').textContent=c.n},80)};return li}
S.forEach((c,i)=>u.appendChild(item(c,i)));
window.age=()=>document.querySelectorAll('em').forEach((e,i)=>e.textContent=(i+2)+'분 전');
</script>"""
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if not ok else ""))


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page()
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        await pg.route("https://m.cafe.naver.com/**", lambda r: r.fulfill(body=PAGE, content_type="text/html; charset=utf-8"))
        await pg.add_init_script(STUB.replace("__MODE__", '"bg"').replace("__STYLE__", '"text"'))
        ids = lambda: pg.evaluate("Object.values(chrome.storage.local._d.likedComments||{}).filter(r=>r.a==='5').flatMap(r=>r.ids)")

        async def click(i):
            await pg.click(f"li:nth-child({i}) a")
            await pg.wait_for_timeout(450)
        for mode in ("same", "redraw"):
            await pg.goto("https://m.cafe.naver.com/ca-fe/embed/cafes/77/articles/5/comments")
            await pg.evaluate("__initLiked('')")
            await pg.add_script_tag(path=str(EXT / "content.js"))
            await pg.evaluate(f"window.mode='{mode}'")
            await pg.wait_for_timeout(200)
            await click(1)
            check(f"[{mode}] 좋아요 저장", len(await ids()) == 1, await ids())
            await pg.evaluate("age()")
            await click(1)
            check(f"[{mode}] 시간·좋아요 수가 바뀐 뒤 취소하면 지워짐", await ids() == [], await ids())
            await click(1)
            await click(2)
            await pg.evaluate("age()")
            await click(1)
            check(f"[{mode}] 하나만 취소하면 다른 댓글은 남음", len(await ids()) == 1, await ids())
            await click(2)
            check(f"[{mode}] 둘 다 취소하면 지워짐", await ids() == [], await ids())
            # 예전 버전이 남긴, 번호가 안 맞는 기록
            await pg.evaluate("chrome.storage.local.set({likedComments:{'77||5':{c:'77',n:null,a:'5',t:1,ids:['hold1','hold2']}}})")
            await click(1)
            await click(1)
            check(f"[{mode}] 예전에 잘못 남은 기록도 정리됨", await ids() == [], await ids())
        check("스크립트 오류 없음", not errors, errors[:3])
        await b.close()
    print(f"\n{len(results)}개 중 실패 {results.count(False)}개")
    sys.exit(1 if False in results else 0)


asyncio.run(main())

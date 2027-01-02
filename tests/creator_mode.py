"""크리에이터 모드 테스트: python3 tests/creator_mode.py extension --react <react·react-dom 18 이 설치된 node_modules> [--shots]
실제 React 화면을 흉내 냄 (2027-01-02 실제 화면 캡처의 구조·값 이름 그대로)"""
import asyncio, pathlib, sys
from playwright.async_api import async_playwright

ROOT = pathlib.Path(__file__).parent
EXT = pathlib.Path(sys.argv[1]).resolve()
NM = pathlib.Path(sys.argv[sys.argv.index("--react") + 1])
STUB = (ROOT / "harness.py").read_text().split('STUB = """')[1].split('"""')[0]
CSS = """body{margin:0;font:14px sans-serif}ul{list-style:none;margin:0;padding:0;width:420px}li{position:relative}
li>button{position:relative;display:flex;width:100%;min-height:110px;gap:16px;padding:16px 24px;text-align:left;border:0;background:none;border-bottom:1px solid #eee}
.sel{background:rgba(47,116,240,.06)}li>button:not(.sel):hover{background-color:#f4f4f6}.c{display:flex;flex-direction:column;flex:1;min-width:0}.s{display:flex;align-items:center;padding-top:8px}.t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.img{width:78px;height:78px;background:#ccc}"""
APP = """
const h = React.createElement, S = React.useState;
const Row = ({article, isSelected, onSelect}) => h('button', {type:'button', className:'creator-row-bg'+(isSelected?' sel':''), onClick:onSelect},
  h('span',{className:'c'}, h('span',{className:'t'},article.title), h('span',null,'작성자'), h('span',{className:'s'}, h('span',null,'♡ '+article.likeCount+'  '), h('span',null,'💬 1 '))),
  article.articleId===1 && h('span',{className:'img'}));
const Item = ({article, sel, onSelect}) => h('li',{className:'creator-enter-list-item'+(sel?'':' other')}, h(Row,{article,isSelected:sel,onSelect}), h('div',null));
const List = ({articles, selectedArticleId, onSelectArticle}) => h('ul',null, articles.map(a => h(Item,{key:a.articleId,article:a,sel:a.articleId===selectedArticleId,onSelect:()=>onSelectArticle(a.articleId)})));
const Btn = (p) => h('button',{type:'button','aria-pressed':p.pressed,'aria-keyshortcuts':'L',onClick:p.onClick}, h('span',{className:'creator-like-icon-press'},'♥'), h('span',null,p.n));
const Bar = (p) => h('div',null, h(Btn,{pressed:p.isLiked,n:p.likeCount,onClick:p.onLike}), h('button',{'aria-pressed':false},'PICK'));
function App(){
  const [arts,set] = S([3,2,1].map(n=>({articleId:n,title:'아주 길고 긴 글 제목입니다 '.repeat(n===1?6:1)+n,isLiked:n===1,likeCount:n===1?1:0})));
  const [sel,setSel] = S(2); const cur = arts.find(a=>a.articleId===sel);
  const [over,setOver] = S({});            // 좋아요 막대가 목록보다 먼저 바뀌는 경우
  const liked = over[sel] ?? cur.isLiked;
  const like = () => { const t=sel, v=!liked; setOver(o=>({...o,[t]:v})); setTimeout(()=>{ if(!window.__staleList) set(x=>x.map(a=>a.articleId===t?{...a,isLiked:v,likeCount:a.likeCount+(v?1:-1)}:a)); },150); };
  React.useEffect(()=>{ const f=e=>{ if(e.key.toLowerCase()==='l') like(); }; addEventListener('keydown',f); return()=>removeEventListener('keydown',f); });
  return h('div',null, h(List,{cafeId:77,articles:arts,selectedArticleId:sel,onSelectArticle:setSel}), h(Bar,{cafeId:77,cafeUrl:'mycreator',isLiked:liked,likeCount:cur.likeCount,likeTargetId:sel,onLike:like}));
}
window.__select = null; ReactDOM.createRoot(document.getElementById('root')).render(h(App));
"""
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS " if ok else "FAIL ") + name + (f"  ({detail})" if not ok else ""))


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        pg = await b.new_page(viewport={"width": 440, "height": 420}, device_scale_factor=2)
        errors = []
        pg.on("pageerror", lambda e: errors.append(str(e)))
        await pg.route("https://cafe.naver.com/**", lambda r: r.fulfill(body=f"<!doctype html><meta charset=utf-8><style>{CSS}</style><div id=root></div>", content_type="text/html; charset=utf-8"))
        await pg.add_init_script(STUB.replace("__MODE__", '"bg_heart"').replace("__STYLE__", '"text"'))
        await pg.goto("https://cafe.naver.com/new-fe/web/cafes/77/creator")
        await pg.evaluate("__initLiked('')")
        await pg.add_style_tag(path=str(EXT / "style.css"))
        await pg.add_script_tag(path=str(EXT / "creator.js"))
        await pg.add_script_tag(path=str(EXT / "content.js"))
        for f in ("react/umd/react.production.min.js", "react-dom/umd/react-dom.production.min.js"):
            await pg.add_script_tag(path=str(NM / f))
        await pg.add_script_tag(content=APP)
        await pg.wait_for_timeout(400)
        marks = lambda: pg.evaluate("""Object.fromEntries([...document.querySelectorAll('li[data-ncl-article]')].filter(l => l.dataset.nclKind || l.querySelector('.ncl-row-heart')).map(l => [l.dataset.nclArticle,
            (getComputedStyle(l.querySelector('button')).backgroundImage !== 'none'?'bg ':'') + ((l.querySelector('.ncl-row-heart')||{}).textContent||'')]))""")
        recs = lambda: pg.evaluate("Object.values(chrome.storage.local._d.likedArticles).map(r => [r.c, r.n, r.a].join('/')).sort()")

        async def put(js):
            await pg.evaluate(f"chrome.storage.local.set({js})")
            await pg.wait_for_timeout(200)

        async def like():
            await pg.click("button[data-ncl-target]")
            await pg.wait_for_timeout(400)

        async def select(n):
            await pg.click(f"li[data-ncl-article='{n}'] > button")
            await pg.wait_for_timeout(200)
        A, C, B = "bg ♥ 좋아요", "bg ♥ 댓글", "bg ♥ 좋아요♥ 댓글"
        check("이미 좋아요한 글을 표시하고 기록", await marks() == {"1": A} and await recs() == ["77/mycreator/1"], [await marks(), await recs()])
        await like()
        check("좋아요 누르면 카페 이름과 함께 저장·표시", await recs() == ["77/mycreator/1", "77/mycreator/2"] and await marks() == {"1": A, "2": A}, [await recs(), await marks()])
        await select(3)
        check("글만 바꾸면 저장 안 함", await recs() == ["77/mycreator/1", "77/mycreator/2"], await recs())
        await pg.keyboard.press("l")
        await pg.wait_for_timeout(400)
        check("단축키 좋아요도 저장", await recs() == ["77/mycreator/1", "77/mycreator/2", "77/mycreator/3"], await recs())
        await like()
        check("취소하면 삭제", await recs() == ["77/mycreator/1", "77/mycreator/2"] and await marks() == {"1": A, "2": A}, [await recs(), await marks()])
        await select(1)
        await like()
        check("전부터 좋아요한 글을 취소하면 표시 사라짐", await marks() == {"2": A} and await recs() == ["77/mycreator/2"], [await marks(), await recs()])
        for n in (3, 1, 2, 3, 1):
            await select(n)
        check("글을 골라도 표시가 지워지지 않음", await marks() == {"2": A}, await marks())
        await pg.evaluate("window.__staleList = true")
        await like()
        check("목록 정보가 안 바뀌어도 누른 상태로 표시", await marks() == {"1": A, "2": A}, await marks())
        for i in range(5):
            await select(i % 3 + 1)
        check("글을 여러 번 바꿔도 번호가 맞음", await pg.evaluate("document.querySelector('button[data-ncl-target]').dataset.nclTarget") == "2", "target")
        await put("{likedComments: {'77|mycreator|2': {c:'77',n:'mycreator',a:'2',t:1,ids:['9']}, '77|mycreator|3': {c:'77',n:'mycreator',a:'3',t:1,ids:['8']}}}")
        check("댓글 좋아요 기록과 함께 표시", await marks() == {"1": A, "2": B, "3": C}, await marks())
        await pg.hover("li[data-ncl-article='3'] > button")
        edge = await pg.evaluate("[...document.querySelectorAll('li[data-ncl-article]')].map(l => getComputedStyle(l.querySelector('button')).boxShadow)")
        check("파란 줄은 둘 다 누른 글의 오른쪽에만", edge[0] == "none" and "-4px 0px" in edge[1] and edge[2] == "none", edge)
        check("마우스를 올려도 배경 유지", (await marks())["3"] == C, await marks())
        over = await pg.evaluate("[...document.querySelectorAll('.ncl-row-heart')].filter(h => { const r=h.getBoundingClientRect(), c=h.closest('.c').getBoundingClientRect(); return r.right>c.right+1 || r.bottom>c.bottom+1; }).length")
        check("하트가 글자 칸을 벗어나지 않음", over == 0, over)
        if "--shots" in sys.argv:
            (ROOT / "out").mkdir(exist_ok=True)
            await pg.screenshot(path=str(ROOT / "out" / "creator_mode.png"))
        await put("{displayMode: 'bg'}")
        check("배경만", await marks() == {"1": "bg ", "2": "bg ", "3": "bg "}, await marks())
        await put("{displayMode: 'heart', showCommentLikes: false}")
        check("하트만 + 댓글 표시 끔", await marks() == {"1": "♥ 좋아요", "2": "♥ 좋아요"}, await marks())
        await put("{enabled: false}")
        before = await recs()
        await like()
        check("전체 끄면 표시·기록 안 함", await marks() == {} and await recs() == before, [await marks(), await recs()])
        check("스크립트 오류 없음", not errors, errors[:3])
        await b.close()
    print(f"\n{len(results)}개 중 실패 {results.count(False)}개")
    sys.exit(1 if False in results else 0)


asyncio.run(main())

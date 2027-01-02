// 크리에이터 모드(/new-fe/web/cafes/카페번호/creator) 전용 - 페이지 쪽에서 실행
// 이 화면의 글 목록에는 링크가 없어서, 화면 프로그램(React)이 들고 있는 글 번호와 좋아요 상태만 읽어
// data-ncl-* 속성으로 적어 둠. 저장과 표시는 content.js가 함. 서버에 따로 요청하지 않음
(() => {
  const PATH = /^\/new-fe\/web\/cafes\/(\d+)\/creator/;
  const ROW = "li.creator-enter-list-item";

  const keyCache = { name: "" };
  function fiberOf(el) {
    if (!(keyCache.name in el)) keyCache.name = Object.keys(el).find((k) => k.startsWith("__reactFiber$")) || "";
    return keyCache.name ? el[keyCache.name] : null;
  }

  // 위로 올라가며 조건에 맞는 값을 가진 곳을 찾음
  function findUp(el, max, test) {
    for (let f = fiberOf(el), i = 0; f && i < max; f = f.return, i++) {
      const p = f.memoizedProps;
      if (p && typeof p === "object" && test(p)) return f;
    }
    return null;
  }

  // React는 화면 정보를 두 벌 번갈아 쓰므로, 지금 화면에 쓰이는 쪽의 값을 골라야 함
  function currentProps(fiber) {
    const path = [];
    let f = fiber;
    while (f.return) { path.push(f); f = f.return; }
    let cur = f.stateNode && f.stateNode.current;
    for (let i = path.length - 1; cur && i >= 0; i--) {
      let c = cur.child;
      while (c && c !== path[i] && c !== path[i].alternate) c = c.sibling;
      cur = c;
    }
    return (cur || fiber).memoizedProps;
  }

  function setAttr(el, name, value) {
    if (value === null || value === undefined) {
      if (el.hasAttribute(name)) el.removeAttribute(name);
    } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, String(value));
  }

  const isId = (v) => /^\d+$/.test(String(v));

  function sync() {
    if (!PATH.test(location.pathname)) return;
    const rows = document.querySelectorAll(ROW);
    const likedById = new Map();
    const first = rows[0] && (rows[0].querySelector("button") || rows[0]);
    const list = first && findUp(first, 20, (p) => Array.isArray(p.articles));
    if (list) currentProps(list).articles.forEach((a) => a && likedById.set(String(a.articleId), a.isLiked));
    rows.forEach((li) => {
      const row = findUp(li.querySelector("button") || li, 8, (p) => p.article && isId(p.article.articleId));
      const id = row ? String(row.memoizedProps.article.articleId) : null;
      const isLiked = id === null ? null : likedById.has(id) ? likedById.get(id) : currentProps(row).article.isLiked;
      setAttr(li, "data-ncl-liked", typeof isLiked === "boolean" ? isLiked : null);
      setAttr(li, "data-ncl-article", id);
    });

    const icon = document.querySelector("button[aria-pressed] .creator-like-icon-press");
    const btn = icon && icon.closest("button");
    const bar = btn && findUp(btn, 30, (p) => "likeTargetId" in p);
    if (bar) {
      const p = currentProps(bar);
      setAttr(btn, "data-ncl-target", isId(p.likeTargetId) ? p.likeTargetId : null);
      // 주소의 영문 카페 이름: 일반 화면의 /카페이름/글번호 링크와 같은 카페인지 알기 위해
      const name = String(p.cafeUrl || "").replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop().toLowerCase();
      setAttr(document.documentElement, "data-ncl-cafe", /^[a-z0-9_-]+$/.test(name) ? name : null);
    }
  }

  let pending = false;
  function schedule() {
    if (pending || !PATH.test(location.pathname)) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      try { sync(); } catch (e) { /* 네이버가 화면 구조를 바꾼 경우: 표시만 안 됨 */ }
    });
  }
  new MutationObserver(schedule).observe(document, {
    childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-pressed", "class"]
  });
  // 좋아요를 누르는 순간의 글 번호가 정확하도록, content.js가 읽기 직전에 다시 맞춤
  // (좋아요 수가 같은 글로 옮기면 좋아요 막대의 모양이 그대로라 변화를 놓칠 수 있음)
  ["click", "keydown"].forEach((type) => window.addEventListener(type, () => {
    try { sync(); } catch (e) { /* 무시 */ }
  }, true));
  schedule();
})();

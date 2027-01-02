// 네이버 카페 좋아요 표시 - content script
// 1) 게시글 화면: 좋아요 버튼을 누를 때만 저장/삭제 (열기만 해서는 확인하지 않음)
//    게시글 좋아요와 댓글 좋아요는 따로 저장하고, 목록에서 색으로 구분 (게시글 분홍, 댓글 파랑)
// 2) 게시판 목록: 저장된 글이 있는 줄을 배경색/하트로 표시
//
// 글 구분: 카페 번호(clubid) + 카페 이름(주소의 영문 이름) + 글 번호(articleid)

(() => {
  const STORAGE_KEY = "likedArticles"; // { key: { c: 카페번호, n: 카페이름, a: 글번호, t: 저장시각 } }
  const COMMENT_KEY = "likedComments"; // { key: { c, n, a, t, ids: [좋아요한 댓글 번호...] } }  (글 하나에 기록 하나)
  const SHOW_ARTICLE_KEY = "showArticleLikes"; // false면 게시글 좋아요를 목록에 표시하지 않음 (기록은 계속)
  const SHOW_COMMENT_KEY = "showCommentLikes"; // false면 댓글 좋아요를 목록에 표시하지 않음 (기록은 계속)
  const MAP_KEY = "cafeMap";           // { 카페번호: 카페이름 }  (서로 모를 때 채워 넣기용)
  const MODE_KEY = "displayMode";      // "bg" | "bg_heart" | "heart"
  const STYLE_KEY = "heartStyle";      // "text"(♥ 좋아요) | "icon"(♥)
  const ENABLED_KEY = "enabled";       // false면 확장 전체가 꺼짐 (표시·기록·가져오기·이동 모두 안 함)
  const KEEP_KEY = "keepScroll";       // false면 새로고침해도 보던 위치로 돌아가지 않음

  // 확장이 업데이트·새로고침되면 열려 있던 탭에는 연결이 끊긴 예전 스크립트가 남음.
  // 저장을 못 하면서 예전 표시만 계속 그리면 헷갈리므로, 끊긴 것을 알면 아무것도 하지 않음
  const hadRuntime = !!(chrome.runtime && chrome.runtime.id);
  const disconnected = () => hadRuntime && !(chrome.runtime && chrome.runtime.id);

  let liked = {};
  let likedComments = {};
  let showArticle = true;
  let showComment = true;
  let cafeMap = {};
  let mode = "bg";
  let heartStyle = "text";
  let enabled = true;
  let keepScroll = true;
  let index = new Map(); // 글번호 → [기록...]  (빠른 조회용)
  let commentIndex = new Map(); // 글번호 → [댓글 좋아요 기록...]

  // 카페 이름으로 오인하면 안 되는 주소 첫 부분
  const RESERVED = new Set(["ca-fe", "f-e", "cafes", "mycafe", "section", "home", "search", "cafe-home", "new-fe"]);

  // ---------- URL에서 카페번호 / 카페이름 / 글번호 추출 ----------
  // 같은 주소는 다시 계산하지 않도록 결과를 캐시
  const parseCache = new Map();
  function parseUrl(href) {
    // 상대 주소는 지금 페이지에 따라 뜻이 달라지므로 페이지 주소도 키에 포함
    const key = /^https?:/i.test(href) ? href : location.href + " " + href;
    if (parseCache.has(key)) return parseCache.get(key);
    const r = parseUrlRaw(href);
    if (parseCache.size > 5000) parseCache.clear();
    parseCache.set(key, r);
    return r;
  }

  function parseUrlRaw(href) {
    let url;
    try {
      url = new URL(href, location.href);
    } catch {
      return null;
    }
    if (url.hostname !== "cafe.naver.com" && url.hostname !== "m.cafe.naver.com") return null;
    const qs = url.searchParams;
    let c = qs.get("clubid") || qs.get("search.clubid");
    let a = qs.get("articleid");
    let n = null;

    // 신형: /ca-fe/cafes/123/articles/456 , /f-e/cafes/123/articles/456
    const m = url.pathname.match(/\/cafes\/(\d+)(?:\/articles\/(\d+))?/);
    if (m) {
      c = m[1];
      if (m[2]) a = m[2];
    }

    // 카페 이름: /카페이름 또는 /카페이름/456
    const s = url.pathname.match(/^\/([a-z0-9_-]+)(?:\/(\d+))?\/?$/i);
    if (s && !RESERVED.has(s[1].toLowerCase()) && !/\./.test(s[1])) {
      n = s[1].toLowerCase();
      if (s[2]) a = s[2];
    }

    // iframe 주소가 파라미터에 인코딩된 경우
    if (!a) {
      const inner = qs.get("iframe_url_utf8") || qs.get("iframe_url");
      if (inner) {
        const r = parseUrl(decodeURIComponent(inner));
        if (r) return { c: r.c || c, n: r.n || n, a: r.a };
      }
    }
    return { c: c || null, n: n || null, a: a || null };
  }

  // ---------- 지금 보고 있는 카페 (자기 프레임 + 바깥 프레임 주소에서 수집) ----------
  let ctxCache = null;
  let ctxCacheKey = "";
  function pageCafe() {
    // 주소가 그대로면 이전 결과 재사용
    let key = location.href;
    try { key += "|" + window.top.location.href; } catch { /* 무시 */ }
    if (ctxCache && key === ctxCacheKey) return { ...ctxCache };
    const info = computePageCafe();
    ctxCache = info;
    ctxCacheKey = key;
    return { ...info };
  }

  function computePageCafe() {
    const info = { c: null, n: null };
    let w = window;
    for (let i = 0; i < 5 && w; i++) {
      try {
        const r = parseUrl(w.location.href);
        if (r) {
          info.c = info.c || r.c;
          info.n = info.n || r.n;
        }
      } catch { /* 다른 출처 프레임이면 무시 */ }
      if (w === w.parent) break;
      w = w.parent;
    }
    fill(info);
    // 카페번호와 이름을 둘 다 알면 기억해 둠
    if (info.c && info.n && cafeMap[info.c] !== info.n) {
      cafeMap[info.c] = info.n;
      chrome.storage.local.set({ [MAP_KEY]: cafeMap });
    }
    return info;
  }

  // 한쪽만 알면 cafeMap으로 나머지를 채움
  function fill(ids) {
    if (ids.c && !ids.n && cafeMap[ids.c]) ids.n = cafeMap[ids.c];
    if (ids.n && !ids.c) {
      const c = Object.keys(cafeMap).find((k) => cafeMap[k] === ids.n);
      if (c) ids.c = c;
    }
    return ids;
  }

  // 링크 주소 + 현재 카페 정보로 완전한 글 정보 만들기
  function resolve(href, ctx) {
    const parsed = parseUrl(href);
    if (!parsed || !parsed.a) return null;
    const r = { ...parsed }; // 캐시된 결과를 직접 고치지 않도록 복사
    // 카페 정보가 없는 짧은 링크는 지금 보고 있는 카페의 글
    if (!r.c && !r.n) {
      r.c = ctx.c;
      r.n = ctx.n;
    }
    return fill(r);
  }

  // ---------- 비교 ----------
  function same(rec, ids) {
    if (rec.a !== ids.a) return false;
    if (rec.c && ids.c) return rec.c === ids.c;
    if (rec.n && ids.n) return rec.n === ids.n;
    // 예전 버전에서 카페 정보 없이 저장된 기록은 글번호만으로 비교
    return !rec.c && !rec.n;
  }

  function isLiked(ids) {
    const list = index.get(ids.a);
    return !!list && list.some((rec) => same(rec, ids));
  }

  function hasLikedComment(ids) {
    const list = commentIndex.get(ids.a);
    return !!list && list.some((rec) => same(rec, ids));
  }

  // 목록에서 이 글을 어떻게 표시할지: "article" | "comment" | "both" | null (팝업에서 끈 종류는 뺌)
  function likeKind(ids) {
    const a = showArticle && isLiked(ids);
    const c = showComment && hasLikedComment(ids);
    return a && c ? "both" : a ? "article" : c ? "comment" : null;
  }

  function buildIndex(records) {
    const map = new Map();
    Object.values(records).forEach((rec) => {
      if (!map.has(rec.a)) map.set(rec.a, []);
      map.get(rec.a).push(rec);
    });
    return map;
  }

  function rebuildIndex() {
    index = buildIndex(liked);
  }

  // ---------- 저장소 ----------
  // 예전 형식 { "123:456": 시각, "?:456": 시각 } → 새 형식으로 변환
  function migrate(raw) {
    let changed = false;
    const out = {};
    Object.entries(raw || {}).forEach(([k, v]) => {
      if (v && typeof v === "object") {
        out[k] = v;
        return;
      }
      changed = true;
      const [c, a] = k.split(":");
      const rec = { c: c === "?" ? null : c, n: null, a, t: v };
      out[recKey(rec)] = rec;
    });
    // 카페 이름이 잘못 저장된 기록("ca-fe" 등)은 이름만 비움
    Object.keys(out).forEach((k) => {
      const rec = out[k];
      if (!rec.n || !RESERVED.has(rec.n)) return;
      changed = true;
      delete out[k];
      const fixed = { ...rec, n: null };
      const key = recKey(fixed);
      if (!out[key] || out[key].t < fixed.t) out[key] = fixed;
    });
    return { out, changed };
  }

  function recKey(rec) {
    return `${rec.c || ""}|${rec.n || ""}|${rec.a}`;
  }

  function load() {
    return new Promise((done) => {
      chrome.storage.local.get([STORAGE_KEY, MAP_KEY, MODE_KEY, STYLE_KEY, ENABLED_KEY, KEEP_KEY, COMMENT_KEY, SHOW_ARTICLE_KEY, SHOW_COMMENT_KEY], (r) => {
        showArticle = r[SHOW_ARTICLE_KEY] !== false;
        showComment = r[SHOW_COMMENT_KEY] !== false;
        likedComments = r[COMMENT_KEY] || {};
        commentIndex = buildIndex(likedComments);
        enabled = r[ENABLED_KEY] !== false;
        keepScroll = r[KEEP_KEY] !== false;
        cafeMap = r[MAP_KEY] || {};
        // 예전에 카페 이름 자리에 "ca-fe" 같은 주소 조각이 잘못 저장된 것 정리
        const badMap = Object.keys(cafeMap).filter((k) => RESERVED.has(cafeMap[k]));
        badMap.forEach((k) => delete cafeMap[k]);
        if (badMap.length) chrome.storage.local.set({ [MAP_KEY]: cafeMap });
        mode = r[MODE_KEY] || "bg";
        heartStyle = r[STYLE_KEY] || "text";
        const { out, changed } = migrate(r[STORAGE_KEY]);
        liked = out;
        if (changed) chrome.storage.local.set({ [STORAGE_KEY]: liked });
        rebuildIndex();
        done();
      });
    });
  }

  function setLiked(ids, value) {
    const now = isLiked(ids);
    if (value === now) {
      // 이미 저장돼 있는데 카페 정보가 빠진 기록이면 보충
      if (!value) return;
      const rec = index.get(ids.a).find((r) => same(r, ids));
      if ((rec.c || !ids.c) && (rec.n || !ids.n)) return;
      delete liked[recKey(rec)];
    }
    if (value) {
      const rec = { c: ids.c, n: ids.n, a: ids.a, t: Date.now() };
      liked[recKey(rec)] = rec;
    } else {
      Object.keys(liked).forEach((k) => {
        if (same(liked[k], ids)) delete liked[k];
      });
    }
    rebuildIndex();
    chrome.storage.local.set({ [STORAGE_KEY]: liked });
  }

  // 댓글 좋아요 저장/삭제: 글마다 좋아요한 댓글 번호를 모아 두고, 하나도 안 남으면 기록을 지움
  function setCommentLiked(ids, commentId, value) {
    const old = (commentIndex.get(ids.a) || []).filter((r) => same(r, ids));
    if (!old.length && !value) return;
    const set = new Set(old.flatMap((r) => r.ids || []));
    if (value) set.add(commentId);
    else {
      const known = set.delete(commentId);
      // 화면에 좋아요한 댓글이 하나도 안 남았으면, 번호가 안 맞아 남은 기록도 정리함
      // (h로 시작하는 값은 댓글 번호를 못 찾아 내용으로 만든 것이라 어긋날 수 있음)
      const anyOn = [...document.querySelectorAll(LIKE_BTN_SELECTOR)].some((b) => isLikeToggle(b) && readLikeState(b) && likedCommentId(b));
      if (!anyOn) [...set].forEach((id) => { if (!known || /^h/.test(id)) set.delete(id); });
    }
    Object.keys(likedComments).forEach((k) => {
      if (same(likedComments[k], ids)) delete likedComments[k];
    });
    if (set.size) {
      const known = (f) => ids[f] || (old.find((r) => r[f]) || {})[f] || null;
      const rec = { c: known("c"), n: known("n"), a: ids.a, t: value ? Date.now() : old[0].t, ids: [...set] };
      likedComments[recKey(rec)] = rec;
    }
    commentIndex = buildIndex(likedComments);
    chrome.storage.local.set({ [COMMENT_KEY]: likedComments });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes[COMMENT_KEY]) {
      likedComments = changes[COMMENT_KEY].newValue || {};
      commentIndex = buildIndex(likedComments);
    }
    if (changes[SHOW_ARTICLE_KEY]) showArticle = changes[SHOW_ARTICLE_KEY].newValue !== false;
    if (changes[SHOW_COMMENT_KEY]) showComment = changes[SHOW_COMMENT_KEY].newValue !== false;
    if (changes[STORAGE_KEY]) {
      liked = migrate(changes[STORAGE_KEY].newValue).out;
      rebuildIndex();
    }
    if (changes[MAP_KEY]) {
      cafeMap = changes[MAP_KEY].newValue || {};
      ctxCache = null;
    }
    if (changes[MODE_KEY]) mode = changes[MODE_KEY].newValue || "bg";
    if (changes[KEEP_KEY]) keepScroll = changes[KEEP_KEY].newValue !== false;
    if (changes[ENABLED_KEY]) {
      enabled = changes[ENABLED_KEY].newValue !== false;
      // 끄면 하던 가져오기·이동도 멈춤 (표시는 아래 markList에서 모두 지워짐)
      if (!enabled) { stopRequested = true; jumpStop = true; }
    }
    if (changes[STYLE_KEY]) {
      heartStyle = changes[STYLE_KEY].newValue || "text";
      // 모양이 바뀌면 크기도 달라지므로 하트를 지우고 다시 그림 (여백도 다시 계산됨)
      clearHearts();
    }
    markList();
  });

  // ---------- 1) 게시글 화면: 좋아요 버튼 감시 ----------
  const LIKE_BTN_SELECTOR = [
    ".u_likeit_list_btn",          // 네이버 공통 좋아요 모듈
    ".like_article a",
    ".like_article button",
    "button.like_btn",
    "[class*='LikeButton']"
  ].join(",");

  // 눌림/안눌림 상태가 있는 진짜 좋아요 버튼인지 ("좋아요한 멤버 리스트" 같은 링크 제외)
  function isLikeToggle(btn) {
    return !btn.matches(".like_count_btn, [class*='count' i], [class*='member' i]");
  }
  function readLikeState(btn) {
    return (
      btn.classList.contains("on") ||
      btn.getAttribute("aria-pressed") === "true" ||
      btn.getAttribute("aria-selected") === "true"
    );
  }

  // 댓글에 달린 좋아요 버튼이면 그 댓글의 번호, 게시글 좋아요 버튼이면 null
  const COMMENT_ITEM_SELECTOR = ".CommentItem, .comment_list > li, .comment_area, .comment_box, .comment_info_box, .u_cbox_comment";
  function likedCommentId(btn) {
    if (btn.closest(".like_article")) return null; // 본문 아래의 게시글 좋아요
    const module = btn.closest("[data-sid*='COMMENT' i]");
    // 크리에이터 모드의 댓글 칸은 댓글만 있는 안쪽 화면이라 좋아요는 모두 댓글 좋아요
    const inner = btn.closest(COMMENT_ITEM_SELECTOR) ||
      (/\/embed\/cafes\/\d+\/articles\/\d+\/comments/.test(location.pathname) ? btn.closest("li") || btn.parentElement : null);
    if (!module && !inner) return null;
    // 댓글 한 개의 가장 바깥 요소 (번호가 id로 붙어 있음)
    const item = btn.closest(".CommentItem, .comment_list > li, .u_cbox_comment") || inner || module;
    const own = item.id || item.getAttribute("data-comment-id");
    if (own) return own;
    const box = btn.closest("[data-cid]");
    if (box) return box.getAttribute("data-cid");
    // 번호를 못 찾으면 내용으로 만든 짧은 값으로 구분 (좋아요 버튼 글자는 바뀌므로 뺌). 내용 자체는 저장하지 않음
    const copy = item.cloneNode(true);
    copy.querySelectorAll(LIKE_BTN_SELECTOR).forEach((el) => el.remove());
    let h = 0;
    // 시간("방금" → "1분 전")과 좋아요 수는 계속 바뀌므로 빼고 계산해야 취소할 때도 같은 댓글로 알아봄
    const stable = copy.textContent.replace(/방금|어제|오늘|좋아요|(초|분|시간|일|주|개월|년)\s*전|[\d\s.,:]/g, "");
    for (const ch of stable) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return "h" + h.toString(36);
  }

  // 진단용: 좋아요 버튼을 어떻게 알아봤는지
  function btnInfo(el) {
    if (!el) return null;
    return {
      태그: el.tagName.toLowerCase(), id: el.id || undefined, sid: el.getAttribute("data-sid") || undefined, cid: el.getAttribute("data-cid") || undefined, 클래스: (typeof el.className === "string" ? el.className : "").slice(0, 80),
      aria: el.getAttribute("aria-pressed") || el.getAttribute("aria-selected") || null, 글자: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 20)
    };
  }
  // 진단용: "좋아요" 근처를 눌렀는데 버튼으로 못 알아봤으면 그 모양을 남김
  function diagLikeClick(target, btn) {
    const near = target.closest && target.closest("[class*='like' i], [class*='Like'], [class*='reaction' i], [class*='sympathy' i], button, a");
    const text = near ? (near.textContent || "").replace(/\s+/g, " ").trim() : "";
    const looksLike = near && (/like|reaction|sympathy/i.test(typeof near.className === "string" ? near.className : "") || /^좋아요/.test(text));
    if (!btn && !looksLike) return;
    const chain = [];
    for (let el = target, i = 0; el && el.nodeType === 1 && i < 10; el = el.parentElement, i++) chain.push(btnInfo(el));
    diag(btn ? "좋아요 버튼 누름" : "좋아요처럼 보이는 걸 눌렀는데 버튼으로 못 알아봄 ★", { url: location.pathname + location.search, 누른곳부터위로: chain });
  }

  function currentArticle() {
    const ctx = pageCafe();
    const r = parseUrl(location.href);
    if (!r || !r.a) return null;
    return fill({ c: r.c || ctx.c, n: r.n || ctx.n, a: r.a });
  }


  // 좋아요 버튼을 눌렀을 때만 반응:
  // 누르기 전 상태를 기억해 두고, 버튼 모양이 바뀌면 바로 저장/삭제
  document.addEventListener(
    "click",
    (e) => {
      if (!enabled || disconnected()) return; // 꺼져 있으면 기록하지 않음
      const btn = e.target.closest && e.target.closest(LIKE_BTN_SELECTOR);
      if (DIAG_BUILD && !creatorCafe()) diagLikeClick(e.target, btn);
      if (!btn || !isLikeToggle(btn)) return;
      const ids = currentArticle();
      if (!ids) { diag("좋아요: 글 번호를 못 찾음 ★", { url: location.href }); return; }
      const commentId = likedCommentId(btn); // 댓글 좋아요면 게시글 기록은 건드리지 않음
      const before = readLikeState(btn);
      let tries = 0;
      // 댓글이 새로 그려져 버튼이 바뀌었으면 같은 댓글의 새 버튼을 봄
      const live = () => (btn.isConnected || !commentId ? btn
        : [...document.querySelectorAll(LIKE_BTN_SELECTOR)].find((b) => isLikeToggle(b) && likedCommentId(b) === commentId) || btn);
      const check = () => {
        const now = readLikeState(live());
        if (now !== before || ++tries >= 20) {
          diag(now !== before ? "좋아요: 버튼 바뀜 → 저장" : "좋아요: 3초 동안 버튼 모양이 안 바뀜 ★", { 글: ids, 댓글: commentId, 전: before, 후: now, 버튼: btnInfo(btn) });
          // 바뀌었거나 3초가 지나면 그때 상태로 저장
          if (commentId) setCommentLiked(ids, commentId, now);
          else setLiked(ids, now);
        } else {
          setTimeout(check, 150);
        }
      };
      setTimeout(check, 100);
    },
    true
  );

  // ---------- 크리에이터 모드 (글 번호와 상태는 creator.js가 data-ncl-* 속성으로 적어 줌) ----------
  const CREATOR_PATH = /^\/new-fe\/web\/cafes\/(\d+)\/creator/;
  const creatorCafe = () => (location.pathname.match(CREATOR_PATH) || [])[1] || null;
  const creatorClicked = new Map(); // 글번호 → 방금 누른 상태 (목록 정보가 늦게 바뀌는 동안 씀)

  function watchCreatorLike(btn) {
    const c = creatorCafe();
    const a = btn && btn.getAttribute("data-ncl-target");
    if (!enabled || !c || !a || disconnected()) return;
    const before = readLikeState(btn);
    let tries = 0;
    const check = () => {
      // 기다리는 사이 다른 글로 넘어갔으면 그 글의 상태를 잘못 저장하지 않도록 그만둠
      const now = document.querySelector("button[data-ncl-target]");
      if (creatorCafe() !== c || (now && now.getAttribute("data-ncl-target") !== a)) return;
      const state = now ? readLikeState(now) : before; // 처리 중에 버튼이 잠깐 사라지면 다시 나올 때까지 기다림
      if (state !== before) {
        diag("크리에이터 모드 좋아요 → 저장", { 글: a, 후: state });
        creatorClicked.set(`${c}|${a}`, state);
        setLiked(fill({ c, n: null, a }), state);
        markList();
      } else if (++tries < 60) setTimeout(check, 50);
      else diag("크리에이터 모드 좋아요: 3초 동안 안 바뀜 ★", { 글: a, 전: before });
    };
    setTimeout(check, 0);
  }
  document.addEventListener("click", (e) => {
    watchCreatorLike(e.target.closest && e.target.closest("button[data-ncl-target]"));
  }, true);
  // 좋아요 단축키 (버튼에 적힌 키를 그대로 따름)
  document.addEventListener("keydown", (e) => {
    if (!creatorCafe() || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    const btn = document.querySelector("button[data-ncl-target]");
    const keys = ((btn && btn.getAttribute("aria-keyshortcuts")) || "").toLowerCase().split(/\s+/);
    if (keys.includes(e.key.toLowerCase())) watchCreatorLike(btn);
  }, true);

  function markCreator(showBg, showHeart) {
    const c = creatorCafe();
    const name = c && document.documentElement.getAttribute("data-ncl-cafe");
    if (name && !RESERVED.has(name) && cafeMap[c] !== name) {
      cafeMap[c] = name;
      ctxCache = null;
      chrome.storage.local.set({ [MAP_KEY]: cafeMap });
    }
    const found = []; // 화면에는 좋아요로 나오는데 기록에 없는 글
    document.querySelectorAll("li[data-ncl-article], li[data-ncl-kind]").forEach((li) => {
      const a = li.getAttribute("data-ncl-article");
      let kind = null;
      if (enabled && c && a) {
        const ids = fill({ c, n: null, a });
        // 이 화면은 좋아요 여부를 이미 알고 있으므로 그대로 따르고, 기록에 없으면 추가함 (그래야 바깥 게시판 목록에도 표시됨)
        const onPage = li.getAttribute("data-ncl-liked");
        const clicked = creatorClicked.get(`${c}|${a}`);
        if (clicked !== undefined && String(clicked) === onPage) creatorClicked.delete(`${c}|${a}`);
        const likedNow = clicked !== undefined ? clicked : onPage !== null ? onPage === "true" : isLiked(ids);
        if (clicked === undefined && onPage === "true" && !isLiked(ids)) found.push(ids);
        const article = showArticle && likedNow;
        const comment = showComment && hasLikedComment(ids);
        kind = article && comment ? "both" : article ? "article" : comment ? "comment" : null;
      }
      // 글을 고를 때마다 네이버가 줄의 class를 통째로 다시 쓰므로, class 대신 지워지지 않는 속성으로 칠함
      const bg = kind && showBg ? kind : null;
      if (li.getAttribute("data-ncl-kind") !== bg) {
        if (bg) li.setAttribute("data-ncl-kind", bg);
        else li.removeAttribute("data-ncl-kind");
      }
      // 하트는 좋아요·댓글 수 줄 끝에 나란히 (떠 있지 않으므로 제목이나 사진을 가리지 않음)
      const old = li.querySelector(".ncl-row-heart");
      const sign = kind && showHeart ? `${kind} ${heartStyle}` : "";
      if ((old ? old.dataset.sign : "") === sign) return;
      if (old) old.remove();
      const text = li.querySelector("button > span");
      if (!sign || !text) return;
      const h = document.createElement("span");
      h.className = heartClass("ncl-row-heart", kind);
      h.dataset.sign = sign;
      h.setAttribute("aria-hidden", "true");
      fillHeart(h, kind);
      (text.lastElementChild || text).appendChild(h);
    });
    if (found.length) {
      const t = Date.now();
      found.forEach((ids, i) => {
        const rec = { c: ids.c, n: ids.n, a: ids.a, t: t - i };
        liked[recKey(rec)] = rec;
      });
      rebuildIndex();
      chrome.storage.local.set({ [STORAGE_KEY]: liked });
      diag("크리에이터 모드: 이미 좋아요한 글을 기록에 추가", { 글: found.map((x) => x.a) });
    }
  }

  // ---------- 2) 게시판 목록: 표시 ----------
  const ARTICLE_LINK_SELECTOR =
    "a.article, a[href*='articleid='], a[href*='/articles/'], a[href^='/'], a[href^='https://cafe.naver.com/']";
  // 글 본문·글쓰기 에디터·댓글 본문: 문장 속 링크는 목록이 아니므로 표시하지 않음
  const ARTICLE_BODY_SELECTOR = [
    ".article_container", ".ContentRenderer", ".article_viewer", "#tbody", "#postViewArea",
    ".se-main-container", ".se-viewer", ".se-content", ".se_component_wrap", ".se-component", // 스마트에디터
    "[contenteditable='']", "[contenteditable='true']", "textarea",                          // 글쓰기 중인 영역
    ".comment_text_view", ".comment_text_box", ".text_comment"                                // 댓글 본문
  ].join(",");

  // 글 화면의 이동 버튼(이전글·다음글·목록 등): 글 제목이 아니므로 표시하지 않음
  const NAV_AREA_SELECTOR =
    ".ArticleTopBtns, .ArticleBottomBtns, .article_btn, .btn_area, .prev-next, [class*='BaseButton'], [role='button']";
  const NAV_TEXT = /^(이전\s?글|다음\s?글|윗\s?글|아랫\s?글|목록|이전|다음|맨\s?위로|top)$/i;
  function isNavButton(a) {
    if (a.closest(NAV_AREA_SELECTOR)) return true;
    // 우리가 넣은 하트 글자는 빼고 판단
    const text = [...a.childNodes]
      .filter((n) => !(n.classList && n.classList.contains("ncl-nav-heart")))
      .map((n) => n.textContent)
      .join("")
      .replace(/\s+/g, " ")
      .trim();
    return NAV_TEXT.test(text);
  }

  // 종류별 모양: 게시글만이면 추가 클래스 없음(분홍), 댓글은 파랑, 둘 다면 나란히
  function setKindClass(el, kind) {
    ["comment", "both"].forEach((k) => {
      const cls = "ncl-kind-" + k;
      if (el.classList.contains(cls) !== (kind === k)) el.classList.toggle(cls, kind === k);
    });
  }
  function heartClass(base, kind, icon = heartStyle === "icon") {
    return base + (icon ? " ncl-icon" : "") + (kind === "article" ? "" : " ncl-kind-" + kind);
  }
  function fillHeart(el, kind, icon = heartStyle === "icon") {
    const article = icon ? "♥" : "♥ 좋아요";
    const comment = icon ? "♥" : "♥ 댓글";
    if (kind !== "both") {
      el.textContent = kind === "comment" ? comment : article;
      return;
    }
    // 배지 하나를 분홍·파랑 두 칸으로 나눔
    [article, comment].forEach((text) => {
      const part = document.createElement("span");
      part.className = "ncl-part";
      part.textContent = text;
      el.appendChild(part);
    });
  }

  function markList() {
    if (disconnected() || !document.body || document.designMode === "on") return;
    const navLinks = new Map(); // 이전글·다음글 버튼 → 종류
    const ctx = pageCafe();
    const current = currentArticle();
    const likedRows = new Map(); // 줄 → 그 줄의 제목 링크
    const rowKinds = new Map();  // 줄 → "article" | "comment" | "both"

    // 꺼져 있으면 아무 줄도 고르지 않음 → 아래에서 기존 표시가 모두 지워짐
    if (enabled) document.querySelectorAll(ARTICLE_LINK_SELECTOR).forEach((a) => {
      const ids = resolve(a.getAttribute("href"), ctx);
      const kind = ids && likeKind(ids);
      if (!kind) return;
      if (a.closest(ARTICLE_BODY_SELECTOR)) return;
      // 이전글·다음글 버튼은 줄을 칠하지 않고 버튼 안에 하트만 넣음
      if (isNavButton(a)) {
        navLinks.set(a, kind);
        return;
      }
      // 지금 보고 있는 글 화면 안의 자기 자신 링크는 건너뜀
      if (current && current.a === ids.a && a.closest(".ArticleContentBox")) return;
      const row = findRow(a, ctx);
      likedRows.set(row, pickTitle(likedRows.get(row), a));
      rowKinds.set(row, rowKinds.has(row) && rowKinds.get(row) !== kind ? "both" : kind);
    });

    const showBg = mode === "bg" || mode === "bg_heart";
    const showHeart = mode === "heart" || mode === "bg_heart";

    markCreator(showBg, showHeart);

    // 배경색 (바뀔 때만 건드려서 무한 반복 방지)
    document.querySelectorAll(".ncl-liked-row").forEach((el) => {
      if (!showBg || !likedRows.has(el)) {
        el.classList.remove("ncl-liked-row");
        setKindClass(el, null);
      }
    });
    if (showBg) {
      likedRows.forEach((_, row) => {
        if (!row.classList.contains("ncl-liked-row")) row.classList.add("ncl-liked-row");
        setKindClass(row, rowKinds.get(row));
      });
    }

    // 하트
    placed.forEach((p, row) => {
      const keep = showHeart && likedRows.get(row) === p.title && rowKinds.get(row) === p.kind && row.isConnected && p.dot.isConnected;
      if (!keep) unplace(row);
    });
    if (showHeart) {
      likedRows.forEach((title, row) => {
        if (!placed.has(row)) place(row, title, rowKinds.get(row));
      });
    }
    // 이전글·다음글 버튼: 표시 방식에 따라 버튼 배경 / 버튼 안 하트
    document.querySelectorAll(".ncl-nav-liked").forEach((a) => {
      if (!showBg || !navLinks.has(a)) {
        a.classList.remove("ncl-nav-liked");
        setKindClass(a, null);
      }
    });
    if (showBg) navLinks.forEach((kind, a) => {
      if (!a.classList.contains("ncl-nav-liked")) a.classList.add("ncl-nav-liked");
      setKindClass(a, kind);
    });
    const navHearts = showHeart ? new Map(navLinks) : new Map();
    document.querySelectorAll(".ncl-nav-heart").forEach((h) => {
      if (!navHearts.has(h.parentElement) || h.dataset.style !== heartStyle || h.dataset.kind !== navHearts.get(h.parentElement)) h.remove();
      else navHearts.delete(h.parentElement);
    });
    navHearts.forEach((kind, a) => {
      const h = document.createElement("span");
      h.className = heartClass("ncl-nav-heart", kind);
      h.dataset.style = heartStyle;
      h.dataset.kind = kind;
      fillHeart(h, kind);
      h.setAttribute("aria-hidden", "true");
      // 버튼 안쪽 글자 묶음(span 등)이 있으면 그 뒤, 없으면 버튼 끝에
      a.appendChild(h);
    });

    // 우리 것이 아닌 하트(예전 버전 등) 정리
    document.querySelectorAll(".ncl-heart-dot").forEach((d) => {
      if (![...placed.values()].some((p) => p.dot === d)) d.remove();
    });
    document.querySelectorAll(".ncl-badge").forEach((b) => b.remove());
    document.querySelectorAll(".ncl-heart").forEach((el) => el.classList.remove("ncl-heart", "ncl-heart-front"));
  }

  // ---------- 하트 위치 정하기 ----------
  // 카드 전체가 링크 하나인 목록(썸네일 목록, 앨범형)은 링크 안에서 실제 제목 글자 부분을 찾음
  const TITLE_HINT = "[class*='title' i], [class*='tit' i], [class*='subject' i], [class*='headline' i], strong, b, h1, h2, h3, h4, h5, h6";
  function titleTextOf(link) {
    const big =
      link.querySelector("img, picture, video, svg, canvas") ||
      [...link.querySelectorAll("*")].filter((e) => isBlock(e) && e.textContent.trim()).length >= 2;
    if (!big) return link;
    for (const el of link.querySelectorAll(TITLE_HINT)) {
      if (el.querySelector("img, picture, video")) continue;
      const text = el.textContent.trim();
      if (text.length >= 2 && el.getClientRects().length) return el;
    }
    // 힌트가 없으면 글자가 있는 첫 블록
    for (const el of link.querySelectorAll("*")) {
      if (isBlock(el) && !el.firstElementChild && el.textContent.trim().length >= 2) return el;
    }
    return link;
  }

  // 줄 → { anchor: 하트를 넣은 요소, dot, title, pad: 원래 inline padding-right(여백을 줬을 때만), w: 폭 }
  const placed = new Map();
  const rowOfAnchor = new Map();

  // 제목에서 바깥쪽으로 한 단계씩 넓혀 가며, 하트가 글자·아이콘·사진·다른 칸과 겹치지 않는
  // 첫 자리에 하트를 놓음. 그런 자리가 없으면 가장 안쪽 칸에 하트 폭만큼 오른쪽 여백을 줘서
  // 글자가 하트 앞에서 줄바꿈(또는 말줄임)되도록 함
  function place(row, link, kind, small = heartStyle === "icon") {
    const title = titleTextOf(link);
    const dot = document.createElement("span");
    dot.className = heartClass("ncl-heart-dot", kind, small);
    fillHeart(dot, kind, small);
    dot.setAttribute("aria-hidden", "true");

    const cands = candidates(row, title);
    const p = { anchor: null, dot, title: link, kind, pad: undefined, w: 0 };
    const ok = () => !overlaps(dot, row) && !separated(title, dot, row);
    const titleY = centerY(title);
    let chosen = null;

    // 1) 제목 줄: 안쪽 칸부터 바깥쪽으로, 겹치지 않는 첫 자리
    //    사진·아이콘처럼 움직이지 않는 것과 겹치면 그 바로 왼쪽으로 옮겨서 다시 확인 (글자와 겹치면 다음 칸)
    for (const c of cands) {
      attach(dot, c);
      resetPos(dot);
      positionDot(dot, c, titleY);
      if (ok()) { chosen = c; break; }
      if (shiftLeftOfBoxes(dot, c, row) && ok()) { chosen = c; break; }
      dot.style.removeProperty("right");
    }

    // 1-2) 오른쪽 끝에 자리가 없으면, 제목 줄 내용이 끝나는 곳 바로 뒤 (제목 … [2] ♥ 좋아요)
    if (!chosen) {
      for (const c of cands) {
        attach(dot, c);
        resetPos(dot);
        positionDot(dot, c, titleY);
        if (placeAfterContent(dot, c, row) && ok()) { chosen = c; break; }
      }
      if (!chosen) resetPos(dot);
    }
    if (DEBUG) debug("자리 정하기", { title: norm(title.textContent).slice(0, 20), step1: !!chosen && !dot.style.getPropertyValue("left") ? "오른쪽 끝" : chosen ? "내용 뒤" : "실패", obstacle: describe(findOverlap(dot, row)), separated: separated(title, dot, row) });

    // 2) 제목 줄에 여백을 줘서 글자를 비키게 함 (실제로 비켰는지 확인, 안 비키면 되돌림)
    //    줄바꿈 안 되는 제목이 여백 때문에 잘리거나 옆 칸으로 넘치면 여백을 쓰지 않음
    const target = chosen ? null : reserveTarget(title, cands[0]);
    let canReserve = !chosen;
    if (!chosen) {
      chosen = cands[0];
      attach(dot, chosen);
      resetPos(dot);
      const titleBefore = lostWidth(link, "title"), otherBefore = lostWidth(link, "other");
      const fits = () => lostWidth(link, "title") <= titleBefore + 1 && lostWidth(link, "other") <= otherBefore + 1;
      const nowrap = /nowrap|pre$/.test(getComputedStyle(link).whiteSpace);
      // 한 줄 고정 줄: 제목만 말줄임(…)으로 줄여서 뒤의 아이콘·댓글 수와 하트가 모두 보이게 함
      //   제목… 🖼 [2] ♥ 좋아요
      const shrinkToFit = () => {
        if (!shrinkTitle(p, link)) return false;
        for (let i = 0; i < 5; i++) {
          // 사이 띄어쓰기 등으로 조금 모자라면 넘친/덮인 만큼 더 줄임
          let over = lostWidth(link, "other") - 1;
          positionDot(dot, chosen, centerY(title));
          const ob = findOverlap(dot, row);
          if (ob && ob.left >= link.getBoundingClientRect().left - 1) over = Math.max(over, ob.right - dot.getBoundingClientRect().left + 4);
          if (over <= 0) break;
          const w = parseFloat(link.style.getPropertyValue("max-width")) - Math.ceil(over) - 2;
          if (w < 40) break;
          link.style.setProperty("max-width", w + "px", "important");
        }
        positionDot(dot, chosen, centerY(title));
        const good = fits() && ok();
        if (DEBUG) debug("제목 줄여서 맞추기", { ok: good });
        if (!good) unshrink(p);
        return good;
      };
      reserve(p, target, dot, 6);
      positionDot(dot, chosen, centerY(title));
      let done = false;
      if (nowrap && (lostWidth(link, "other") > 1 || !ok())) done = shrinkToFit();
      if (!done) {
        canReserve = fits();
        positionDot(dot, chosen, centerY(title));
        if (!canReserve) {
          unreserve(p, dot);
          chosen = null;
          if (DEBUG) debug("여백을 주면 다른 내용이 가려져서 여백 안 씀", {});
        } else if (!ok()) {
          // 여백 때문에 뒤의 아이콘 등이 다음 줄로 내려가 새 자리가 생겼을 수 있음 → 여백을 둔 채 아래 줄 확인
          chosen = tryOtherLines(dot, cands, row, title, ok);
          if (!chosen) unreserve(p, dot);
        }
      }
    }

    // 2-2) 표처럼 배치된 줄(네이버 전체글보기 등)은 안쪽 상자에 여백을 줘도 표가 늘어날 뿐 내용이 안 비킴
    //      → 바깥 칸(board-list, td …)에 차례로 여백을 줘서, 내용이 실제로 비키고 아무것도 안 가려지는 곳을 씀
    if (!chosen && cands.length > 1) {
      const titleBefore = lostWidth(link, "title"), otherBefore = lostWidth(link, "other");
      for (const c of cands.slice(1)) {
        attach(dot, c);
        resetPos(dot);
        reserve(p, c, dot, 6);
        positionDot(dot, c, centerY(title));
        if (ok() && lostWidth(link, "title") <= titleBefore + 1 && lostWidth(link, "other") <= otherBefore + 1) {
          chosen = c;
          canReserve = true;
          if (DEBUG) debug("바깥 칸에 여백", { el: describe({ el: c, text: false, left: 0, right: 0 }) });
          break;
        }
        unreserve(p, dot);
      }
    }

    // 3) 제목 줄에 자리가 없으면 같은 칸 아래쪽 줄(작성자·날짜 줄 등)의 오른쪽 빈자리 (줄 안쪽만)
    if (!chosen) chosen = tryOtherLines(dot, cands, row, title, ok);

    // 4) 그래도 없으면 제목 줄에 여백을 주고, 비키지 않는 아이콘의 왼쪽으로 하트를 옮김
    if (!chosen && !canReserve) {
      // 여백을 못 주는 줄: 제목 줄 오른쪽 끝에 두되, 비키지 않는 아이콘이 있으면 그 왼쪽으로 (글자는 덮지 않음)
      chosen = cands[0];
      attach(dot, chosen);
      resetPos(dot);
      positionDot(dot, chosen, titleY);
      const before = dot.style.getPropertyValue("right");
      if (!(shiftLeftOfBoxes(dot, chosen, row) && !(findOverlap(dot, row) || {}).text)) {
        if (before) dot.style.setProperty("right", before, "important"); else dot.style.removeProperty("right");
      }
      if (DEBUG) debug("마지막 단계(여백 없이)", { obstacle: describe(findOverlap(dot, row)) });
    }
    if (!chosen) {
      chosen = cands[0];
      attach(dot, chosen);
      resetPos(dot);
      let offset = 6;
      reserve(p, target, dot, offset);
      positionDot(dot, chosen, centerY(title));
      for (let i = 0; i < 3; i++) {
        const ob = findOverlap(dot, row);
        if (!ob) break;
        const a = chosen.getBoundingClientRect();
        const edge = a.right - (parseFloat(getComputedStyle(chosen).borderRightWidth) || 0);
        const next = Math.ceil(edge - ob.left + 4);
        if (next <= offset || next > a.width - dot.getBoundingClientRect().width) break;
        const prev = offset;
        offset = next;
        reserve(p, target, dot, offset);
        positionDot(dot, chosen, centerY(title));
        // 옮긴 자리가 글자를 덮으면 되돌림 (글자를 가리는 것보다 아이콘 옆에 붙는 편이 나음)
        const ob2 = findOverlap(dot, row);
        if (ob2 && ob2.text) {
          offset = prev;
          reserve(p, target, dot, offset);
          positionDot(dot, chosen, centerY(title));
          break;
        }
      }
      if (DEBUG) debug("마지막 단계(여백+옮기기)", { offset, obstacle: describe(findOverlap(dot, row)) });
    }
    p.anchor = chosen;
    p.w = chosen.getBoundingClientRect().width;
    const rb = row.getBoundingClientRect();
    p.rw = rb.width;
    p.rh = rb.height;
    placed.set(row, p);
    rowOfAnchor.set(chosen, row);
    rowOfAnchor.set(row, row);
    resizeObs.observe(chosen);
    resizeObs.observe(row);
    // 두 칸 배지("♥ 좋아요 ♥ 댓글")가 길어서 자리가 모자라면 글자를 뺀 작은 배지(♥♥)로 다시 놓음
    if (kind === "both" && !small && findOverlap(dot, row)) {
      unplace(row);
      place(row, link, kind, true);
      return;
    }
    // 자리를 정한 뒤 아이콘·글꼴이 늦게 적용돼 줄바꿈이 바뀌는 경우를 대비해 조금 뒤에 다시 확인
    [600, 2000].forEach((ms) => setTimeout(() => recheck(row, p), ms));
  }

  // 자리를 정한 뒤 글자와 겹치게 됐으면 다시 자리를 잡음 (한 줄당 최대 3번)
  const recheckCount = new WeakMap();
  function recheck(row, p) {
    if (placed.get(row) !== p || !p.dot.isConnected) return;
    const n = recheckCount.get(row) || 0;
    if (n >= 3) return;
    const rb = row.getBoundingClientRect();
    const d = p.dot.getBoundingClientRect();
    const outside = d.top < rb.top - 1 || d.bottom > rb.bottom + 1;
    if (outside || overlaps(p.dot, row) || separated(titleTextOf(p.title), p.dot, row)) {
      recheckCount.set(row, n + 1);
      replace(row);
    }
  }


  // 여백을 줄 대상: 제목이 혼자 한 줄인 블록이면 제목에만 (같은 칸의 작성자·날짜 줄은 그대로),
  // 제목 뒤에 N 아이콘 등이 나란히 붙는 가로 정렬(flex/grid) 줄이면 그 줄 전체에, 아니면 그 칸에
  function reserveTarget(title, cell) {
    const parentDisplay = title.parentElement ? getComputedStyle(title.parentElement).display : "";
    if (/flex|grid/.test(parentDisplay)) return title.parentElement;
    return isBlock(title) ? title : cell;
  }

  function reserve(p, target, dot, offset) {
    if (p.pad === undefined) {
      p.pad = target.style.getPropertyValue("padding-right");
      p.padBase = parseFloat(getComputedStyle(target).paddingRight) || 0;
      p.padTarget = target;
    }
    dot.style.setProperty("right", offset + "px", "important");
    const w = dot.getBoundingClientRect().width;
    target.style.setProperty("padding-right", Math.ceil(p.padBase + offset + w + 4) + "px", "important");
  }

  // 여백 때문에 안 보이게 된 내용의 폭 (하트 자리를 만들다 다른 것을 가리지 않았는지 확인용)
  // part: "title" = 제목 글자, "other" = 제목 외 내용
  // - 제목 외 내용(아이콘·사진·댓글 수 등): 상자에 잘리거나 말줄임되거나 칸 밖으로 넘친 폭
  // - 제목 글자: 칸 밖(옆 칸)으로 넘친 폭만 (상자 안에서 잘리거나 말줄임되는 건 원래 그렇게 보이는 것)
  function lostWidth(link, part) {
    const cell = link.closest("td, th, li") || link.parentElement;
    if (!cell) return 0;
    const cb = cell.getBoundingClientRect();
    const cellRight = cb.right - (parseFloat(getComputedStyle(cell).paddingRight) || 0) + 1;
    let lost = 0, lostTitle = 0;
    const measure = (node, r, isTitle) => {
      if (r.width < 2 || r.height < 2) return;
      let clipped = false;
      for (let a = node.nodeType === 1 ? node : node.parentElement; a; a = a.parentElement) {
        if (getComputedStyle(a).overflowX !== "visible") { clipped = true; break; }
        if (a === cell) break;
      }
      if (isTitle) {
        if (!clipped) lostTitle += Math.max(0, r.right - Math.max(cellRight, r.left));
        return;
      }
      const v = visibleBox(node, r);
      const shown = v ? Math.max(0, Math.min(v.right, cellRight) - v.left) : 0;
      lost += Math.max(0, r.width - shown);
    };
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const t = walker.currentNode;
      if (!t.textContent.trim() || t.parentElement.closest(".ncl-heart-dot, .blind")) continue;
      range.selectNodeContents(t);
      const isTitle = link.contains(t);
      for (const r of range.getClientRects()) measure(t, r, isTitle);
    }
    for (const el of cell.querySelectorAll("img, svg")) {
      if (link.contains(el)) continue;
      for (const r of el.getClientRects()) measure(el, r, false);
    }
    return part === "title" ? lostTitle : lost;
  }

  // 한 줄 고정(줄바꿈 안 됨) 줄에서 여백 때문에 뒤의 아이콘·댓글 수가 밀려나 가려지면,
  // 제목만 말줄임(…)으로 줄여서 나머지가 보이게 함: 제목… 🖼 [3] ♥ 좋아요
  function shrinkTitle(p, link) {
    const box = link.parentElement;
    if (!box) return false;
    const lr = link.getBoundingClientRect();
    let restRight = lr.right;
    for (let n = link.nextSibling; n; n = n.nextSibling) {
      if (n.nodeType === 1 && n.classList.contains("ncl-heart-dot")) continue;
      const rects = n.nodeType === 1 ? [...n.getClientRects()] : n.nodeType === 3 && n.textContent.trim() ? (() => { const r = document.createRange(); r.selectNodeContents(n); return [...r.getClientRects()]; })() : [];
      for (const r of rects) if (r.width && r.top < lr.bottom && r.bottom > lr.top) restRight = Math.max(restRight, r.right);
    }
    const cs = getComputedStyle(box);
    const br = box.getBoundingClientRect();
    const contentRight = br.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0);
    const avail = Math.floor(contentRight - lr.left - (restRight - lr.right) - 2);
    if (avail < 40 || avail >= lr.width) return false;
    if (p.shrink === undefined) p.shrink = { el: link, style: link.getAttribute("style") };
    const st = link.style;
    st.setProperty("display", "inline-block", "important");
    st.setProperty("max-width", avail + "px", "important");
    st.setProperty("overflow", "hidden", "important");
    st.setProperty("text-overflow", "ellipsis", "important");
    st.setProperty("white-space", "nowrap", "important");
    st.setProperty("vertical-align", "top", "important");
    return true;
  }

  function unshrink(p) {
    if (p.shrink === undefined) return;
    const { el, style } = p.shrink;
    if (style === null) el.removeAttribute("style"); else el.setAttribute("style", style);
    p.shrink = undefined;
  }

  function unreserve(p, dot) {
    unshrink(p);
    if (p.pad === undefined) return;
    if (p.pad) p.padTarget.style.setProperty("padding-right", p.pad);
    else p.padTarget.style.removeProperty("padding-right");
    dot.style.removeProperty("right");
    p.pad = undefined;
  }

  // 제목(눈에 보이는 부분)의 세로 가운데
  function centerY(title) {
    const t = visibleBox(title, title.getBoundingClientRect());
    const r = t || title.getBoundingClientRect();
    return (r.top + r.bottom) / 2;
  }

  // 제목 아래쪽에 있는 다른 줄들의 세로 가운데 (위에서부터)
  // 글자 줄뿐 아니라 아이콘·사진만 있는 줄도 포함 (긴 제목 때문에 아이콘이 다음 줄로 넘어간 경우)
  function otherLines(row, title) {
    const tb = title.getBoundingClientRect();
    const ys = [];
    const add = (r) => {
      if (r.height < 4 || r.top < tb.bottom - 1) return;
      const y = (r.top + r.bottom) / 2;
      if (!ys.some((v) => Math.abs(v - y) < 6)) ys.push(y);
    };
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode() && ys.length < 6) {
      const t = walker.currentNode;
      if (!t.textContent.trim() || title.contains(t) || (t.parentElement && t.parentElement.closest(".ncl-heart-dot"))) continue;
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) add(r);
    }
    for (const el of row.querySelectorAll("img, svg, picture, video")) {
      if (title.contains(el) || el.closest(".ncl-heart-dot")) continue;
      for (const r of el.getClientRects()) if (r.width >= 4) add(r);
    }
    return ys.sort((a, b) => a - b).slice(0, 6);
  }

  function unplace(row) {
    const p = placed.get(row);
    if (!p) return;
    p.dot.remove();
    resizeObs.unobserve(row);
    rowOfAnchor.delete(row);
    unshrink(p);
    if (p.pad !== undefined) {
      if (p.pad) p.padTarget.style.setProperty("padding-right", p.pad);
      else p.padTarget.style.removeProperty("padding-right");
    }
    if (!p.anchor.querySelector(":scope > .ncl-heart-dot")) p.anchor.classList.remove("ncl-pos");
    resizeObs.unobserve(p.anchor);
    rowOfAnchor.delete(p.anchor);
    placed.delete(row);
  }

  function clearHearts() {
    [...placed.keys()].forEach(unplace);
  }

  function replace(row) {
    const p = placed.get(row);
    if (!p) return;
    const title = p.title;
    unplace(row);
    if (row.isConnected && title.isConnected) place(row, title, p.kind);
  }

  function isBlock(el) {
    const d = getComputedStyle(el).display;
    return d === "block" || d === "-webkit-box" || d === "flow-root" || d === "list-item";
  }

  // 하트를 넣을 후보: 제목을 감싼 블록 요소들 (안쪽 → 바깥쪽, 줄까지)
  // 글자 사이에 끼는 인라인 요소와, 내용 크기에 맞춰 줄어드는 inline-block은 제외
  function candidates(row, title) {
    const out = [];
    const stop = row.tagName === "TR" ? title.closest("td") || row : row;
    let el = title.parentElement;
    while (el && out.length < 6) {
      const d = getComputedStyle(el).display;
      if (!d.startsWith("inline") && d !== "contents" && d !== "none") out.push(el);
      if (el === stop) break;
      el = el.parentElement;
    }
    if (!out.length) out.push(stop);
    return out;
  }

  function attach(dot, anchor) {
    if (dot.parentElement !== anchor) anchor.appendChild(dot);
    if (getComputedStyle(anchor).position === "static") anchor.classList.add("ncl-pos");
    document.querySelectorAll(".ncl-pos").forEach((el) => {
      if (el !== anchor && !el.querySelector(":scope > .ncl-heart-dot")) el.classList.remove("ncl-pos");
    });
  }

  // 하트의 세로 위치를 화면 기준 y(줄의 가운데)에 맞춤
  function positionDot(dot, anchor, y) {
    const a = anchor.getBoundingClientRect();
    if (!a.height) return;
    const border = parseFloat(getComputedStyle(anchor).borderTopWidth) || 0;
    dot.style.setProperty("top", Math.round(y - a.top - border + anchor.scrollTop) + "px", "important");
  }

  // 화면에서 실제로 보이는 부분 (overflow:hidden 으로 잘린 부분 제외)
  function visibleBox(el, r) {
    let box = { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    // 말줄임(…)은 그 상자 안에서 바로 흘러가는 글자에만 적용됨
    // (따로 배치된 요소 = 위치 지정·띄움·블록 안의 내용은 여백 칸에 있어도 그대로 보임)
    let inline = true;
    const flowCheck = (e) => {
      if (!inline || e.nodeType !== 1) return;
      const cs = getComputedStyle(e);
      if (!cs.display.startsWith("inline") || cs.float !== "none" || cs.position === "absolute" || cs.position === "fixed") inline = false;
    };
    flowCheck(el);
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") { flowCheck(p); continue; }
      const c = p.getBoundingClientRect();
      // 말줄임(…)은 글 상자(여백 안쪽) 끝에서 잘림
      const pr = inline && cs.textOverflow === "ellipsis" ? parseFloat(cs.paddingRight) + parseFloat(cs.borderRightWidth) || 0 : 0;
      if (cs.overflowX !== "visible") { box.left = Math.max(box.left, c.left); box.right = Math.min(box.right, c.right - pr); }
      if (cs.overflowY !== "visible") { box.top = Math.max(box.top, c.top); box.bottom = Math.min(box.bottom, c.bottom); }
      if (box.right <= box.left || box.bottom <= box.top) return null;
      flowCheck(p);
    }
    return box;
  }

  function tryOtherLines(dot, cands, row, title, ok) {
    const rb = row.getBoundingClientRect();
    const half = (dot.getBoundingClientRect().height || 17) / 2;
    for (let y of otherLines(row, title)) {
      // 줄 끝에 붙은 줄이면 하트가 줄 밖으로 나가지 않게 안쪽으로 살짝 끌어올림
      if (y + half > rb.bottom) y = rb.bottom - half - 1;
      if (y - half < rb.top) continue;
      for (const c of cands) {
        const r = c.getBoundingClientRect();
        if (y < r.top || y > r.bottom) continue;
        attach(dot, c);
        const keepRight = dot.style.getPropertyValue("right");
        dot.style.removeProperty("left");
        positionDot(dot, c, y);
        if (ok() || (shiftLeftOfBoxes(dot, c, row) && ok())) return c;
        if (keepRight) dot.style.setProperty("right", keepRight, "important");
        else dot.style.removeProperty("right");
      }
    }
    return null;
  }

  function resetPos(dot) {
    dot.style.removeProperty("right");
    dot.style.removeProperty("left");
  }

  // 제목 줄에서 내용(글자·아이콘)이 끝나는 곳 바로 뒤에 하트를 놓음. 칸 안에 다 보이면 true
  function placeAfterContent(dot, anchor, row) {
    const d = dot.getBoundingClientRect();
    if (!d.width) return false;
    let end = -Infinity;
    const band = (r) => r.width > 0 && r.height > 0 && r.bottom > d.top + 2 && r.top < d.bottom - 2;
    for (const el of anchor.querySelectorAll("*")) {
      if (el === dot || dot.contains(el)) continue;
      if (el.tagName !== "IMG" && el.tagName.toLowerCase() !== "svg" && (el.firstElementChild || el.textContent.trim()) && !isPaintedIcon(el)) continue;
      for (const r of el.getClientRects()) {
        const v = band(r) && visibleBox(el, r);
        if (v && v.right - v.left >= 2) end = Math.max(end, v.right);
      }
    }
    const walker = document.createTreeWalker(anchor, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const t = walker.currentNode;
      if (!t.textContent.trim() || dot.contains(t)) continue;
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) {
        const v = band(r) && visibleBox(t, r);
        if (v && v.right - v.left >= 2) end = Math.max(end, v.right);
      }
    }
    if (end === -Infinity) return false;
    const a = anchor.getBoundingClientRect();
    const left = end - a.left - (parseFloat(getComputedStyle(anchor).borderLeftWidth) || 0) + 6;
    dot.style.setProperty("left", Math.ceil(left) + "px", "important");
    dot.style.setProperty("right", "auto", "important");
    const n = dot.getBoundingClientRect();
    const v = visibleBox(dot, n);
    const rb = row.getBoundingClientRect();
    // 잘리지 않고 줄 안에 다 보여야 함
    return !!v && v.right >= n.right - 1 && v.left <= n.left + 1 && n.right <= rb.right;
  }

  // 진단 모드: 개발자 도구 콘솔에서 localStorage.setItem("ncl-debug", "1") 후 새로고침
  const DEBUG = (() => { try { return localStorage.getItem("ncl-debug") === "1"; } catch (e) { return false; } })();
  function debug(label, info) {
    if (DEBUG) console.log("[좋아요 표시]", label, info);
  }
  function describe(ob) {
    if (!ob) return null;
    const el = ob.el;
    return (ob.text ? "글자 " : "상자 ") + (el ? el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : "") : "") + ` (${Math.round(ob.left)}~${Math.round(ob.right)})`;
  }

  // 하트가 사진·아이콘(글자가 아닌 것)과 겹치면 그 바로 왼쪽으로 옮김. 옮겼으면 true
  function shiftLeftOfBoxes(dot, anchor, row) {
    let moved = false;
    for (let i = 0; i < 3; i++) {
      const ob = findOverlap(dot, row);
      if (!ob || ob.text) break;
      const a = anchor.getBoundingClientRect();
      const edge = a.right - (parseFloat(getComputedStyle(anchor).borderRightWidth) || 0);
      const cur = parseFloat(dot.style.getPropertyValue("right")) || 6;
      const next = Math.ceil(edge - ob.left + 4);
      if (next <= cur || next > a.width - dot.getBoundingClientRect().width) break;
      dot.style.setProperty("right", next + "px", "important");
      moved = true;
    }
    return moved;
  }

  // 제목과 하트 사이에 사진·썸네일 같은 다른 덩어리가 끼어 있는지 (끼어 있으면 하트가 제목과 동떨어져 보임)
  function separated(title, dot, row) {
    const d = dot.getBoundingClientRect();
    const t = visibleBox(title, title.getBoundingClientRect());
    if (!t || !d.width || d.left - t.right < 24) return false;
    const L = t.right, R = d.left, T = d.top, B = d.bottom;
    for (const el of row.querySelectorAll("img, picture, video, svg, canvas, [class*='thumb' i], [class*='img' i]")) {
      if (title.contains(el) || el.contains(title) || el === dot) continue;
      for (const r of el.getClientRects()) {
        if (r.width > 20 && r.height > 20 && r.right > L && r.left < R && r.bottom > T && r.top < B) return true;
      }
    }
    return false;
  }

  // 하트가 줄 안의 글자·아이콘·사진과 겹치는지 (잘려서 안 보이는 글자는 무시)
  function overlaps(dot, row) {
    return !!findOverlap(dot, row);
  }

  // 배경색·그림이 칠해진 작은 상자 = 아이콘 (안에 화면에 안 보이는 설명 글자가 있어도)
  function isPaintedIcon(el) {
    const cs = getComputedStyle(el);
    const painted = cs.backgroundImage !== "none" || !(cs.backgroundColor === "transparent" || cs.backgroundColor.endsWith(", 0)"));
    if (!painted) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.width <= 48 && r.height <= 48;
  }

  // 하트와 겹치는 것(글자·아이콘·사진)의 화면 위치, 없으면 null
  function findOverlap(dot, row) {
    const d = dot.getBoundingClientRect();
    if (!d.width) return null;
    const L = d.left - 4, R = d.right + 2, T = d.top, B = d.bottom;
    let found = null;
    const hit = (el, r) => {
      if (!r.width || !r.height) return false;
      if (!(r.right > L && r.left < R && r.bottom > T && r.top < B)) return false;
      const v = visibleBox(el, r);
      // 화면에서 거의 안 보이는(숨김 처리된 설명 글자 등) 것은 무시
      if (!v || v.right - v.left < 2 || v.bottom - v.top < 2) return false;
      if (v.right > L && v.left < R && v.bottom > T && v.top < B) {
        found = { left: v.left, right: v.right, top: v.top, bottom: v.bottom, text: el.nodeType === 3, el: el.nodeType === 1 ? el : el.parentElement };
        return true;
      }
      return false;
    };
    for (const el of row.querySelectorAll("*")) {
      if (el === dot || dot.contains(el) || el.contains(dot)) continue;
      // 상자로 판단: 이미지, 글자 없는 맨 안쪽 요소, 칠해진 작은 아이콘 (글자는 아래에서 글자 영역으로 판단)
      if (el.tagName !== "IMG" && (el.firstElementChild || el.textContent.trim()) && !isPaintedIcon(el)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.opacity === "0" && el.tagName !== "IMG") continue;
      for (const r of el.getClientRects()) if (hit(el, r)) return found;
    }
    // CSS 장식(::before/::after)으로 그린 아이콘 (새 글 N 표시 등)
    for (const el of row.querySelectorAll("*")) {
      if (el === dot || dot.contains(el)) continue;
      for (const ps of ["::before", "::after"]) {
        const r = pseudoRect(el, ps, d);
        if (r && hit(el, r)) return found;
      }
    }
    // 글자 (요소 안에 섞여 있는 글자 포함)
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (walker.nextNode()) {
      const t = walker.currentNode;
      if (!t.textContent.trim() || dot.contains(t)) continue;
      range.selectNodeContents(t);
      for (const r of range.getClientRects()) if (hit(t, r)) return found; // 글자를 감싼 상자의 잘림까지 반영
    }
    return null;
  }

  // CSS 장식(::before/::after) 아이콘의 대략적인 위치 (skip: 계산에서 뺄 우리 하트 위치)
  function pseudoRect(el, ps, skip) {
    const cs = getComputedStyle(el, ps);
    if (cs.content === "none" || cs.content === "normal" || cs.display === "none") return null;
    const w = parseFloat(cs.width) || 0, h = parseFloat(cs.height) || 0;
    if (!w || !h) return null;
    // 내용(글자·요소)의 첫/마지막 위치 바로 앞/뒤에 그려짐
    // 바로 아래 요소·글자의 상자 기준 (안쪽에서 말줄임으로 잘린 글자는 보지 않음)
    const rs = [];
    for (const n of el.childNodes) {
      if (n.nodeType === 1) {
        if (n.classList.contains("ncl-heart-dot") || n.classList.contains("ncl-nav-heart")) continue;
        const cs2 = getComputedStyle(n);
        if (cs2.position === "absolute" || cs2.position === "fixed" || cs2.display === "none") continue;
        rs.push(...n.getClientRects());
      } else if (n.nodeType === 3 && n.textContent.trim()) {
        const range = document.createRange();
        range.selectNodeContents(n);
        rs.push(...range.getClientRects());
      }
    }
    const box = el.getBoundingClientRect();
    const own = getComputedStyle(el);
    const gap = /flex|grid/.test(own.display) ? parseFloat(own.columnGap) || 0 : 0;
    let left, cy;
    if (ps === "::after") {
      const last = rs.length ? rs.reduce((a, b) => (b.bottom > a.bottom + 1 || (Math.abs(b.bottom - a.bottom) <= 1 && b.right > a.right) ? b : a)) : null;
      left = (last ? last.right + gap : box.left) + (parseFloat(cs.marginLeft) || 0);
      cy = last ? (last.top + last.bottom) / 2 : (box.top + box.bottom) / 2;
    } else {
      const first = rs[0];
      left = (first ? first.left - gap : box.left) - w - (parseFloat(cs.marginRight) || 0);
      cy = first ? (first.top + first.bottom) / 2 : (box.top + box.bottom) / 2;
    }
    return { left, right: left + w, top: cy - h / 2, bottom: cy + h / 2, width: w, height: h };
  }

  // 폭이 바뀌면(창 크기, 확대, 숨겨졌던 탭이 열림, 사이드바 접힘 등) 하트 자리를 다시 계산
  // 폭이 바뀌거나 줄 높이(줄바꿈)가 바뀌면 다시 계산 (늦게 그려지는 아이콘·글꼴 등)
  const resizeObs = new ResizeObserver((entries) => {
    const rows = new Set();
    for (const e of entries) {
      const row = rowOfAnchor.get(e.target);
      const p = row && placed.get(row);
      if (!p) continue;
      const r = e.target.getBoundingClientRect();
      if (e.target === row) {
        if (Math.abs(r.width - p.rw) > 1 || Math.abs(r.height - p.rh) > 1) rows.add(row);
      } else if (Math.abs(r.width - p.w) > 1) rows.add(row);
    }
    rows.forEach(replace);
  });

  function replaceAll() {
    [...placed.keys()].forEach(replace);
  }
  // 글꼴이 늦게 로딩되면 글자 폭이 달라지므로 다시 계산
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(replaceAll);
  window.addEventListener("load", replaceAll);

  // 배경을 칠할 "한 줄" 찾기
  // tr/li를 우선 쓰되, 그 안에 다른 글 링크가 섞여 있으면 여러 글을 감싼 큰 상자이므로
  // 링크에서 위로 올라가며 이 글만 담고 있는 가장 큰 요소를 대신 씀
  function findRow(a, ctx) {
    const row = a.closest("tr, li");
    if (row && onlyThisArticle(row, a, ctx)) return row;
    let el = a;
    for (let i = 0; i < 6; i++) {
      const p = el.parentElement;
      if (!p || p === row || p === document.body || !onlyThisArticle(p, a, ctx)) break;
      el = p;
    }
    return el;
  }

  function onlyThisArticle(box, a, ctx) {
    const mine = resolve(a.getAttribute("href"), ctx);
    for (const other of box.querySelectorAll(ARTICLE_LINK_SELECTOR)) {
      if (other === a) continue;
      const ids = resolve(other.getAttribute("href"), ctx);
      if (ids && ids.a !== mine.a) return false;
    }
    return true;
  }

  // 같은 줄의 링크 중 제목 링크를 고름
  // a.article > 제목다운 이름(title·tit·subject)이나 굵은 글씨 > 미리보기·요약이 아닌 것 > 글자 수(최대 60자까지만 반영)
  const DESC_RE = /desc|preview|summary|content|cont_|txt_area|excerpt|snippet/i;
  function titleScore(el) {
    let score = 0;
    if (el.classList.contains("article")) score += 10000;
    if (/title|tit|subject|headline/i.test(el.className) || el.querySelector("strong, b, h1, h2, h3, h4, [class*='title' i], [class*='tit' i], [class*='subject' i]")) score += 3000;
    if (DESC_RE.test(el.className)) score -= 3000;
    const cs = getComputedStyle(el.querySelector("strong, b, [class*='tit' i]") || el);
    if ((parseInt(cs.fontWeight, 10) || 400) >= 600) score += 500;
    score += Math.min(parseFloat(cs.fontSize) || 0, 40) * 10;
    score += Math.min(el.textContent.trim().length, 60);
    return score;
  }
  function pickTitle(prev, a) {
    if (!prev) return a;
    return titleScore(a) > titleScore(prev) ? a : prev;
  }


  // ---------- 3) 카페 "나의 활동 → 좋아요한 글" 목록에서 기록 가져오기 ----------
  // 좋아요한 글 탭을 열면 화면 구석에 패널만 띄우고, 버튼을 눌렀을 때만 페이지를 넘기며 읽음
  // 처음엔 끝까지("모두 가져오기"), 그다음부터는 이미 가진 글만 있는 페이지에서 멈춤("새 좋아요만 확인")
  // 추가만 하고 기존 기록은 지우지 않음
  const IMPORT_KEY = "likeImport";          // { 카페: { complete: 끝까지 읽었는지, at: 시각 } }
  const CRAWL_SESSION = "ncl-like-crawl";    // 페이지가 새로 로드되는 목록에서 이어 읽기용
  const LIKED_TAB_TEXT = /^좋아요\s?한\s?글(\s*\(?\d[\d,]*\)?)?$/;
  const NOT_LIST_SELECTOR =
    "aside, nav, header, footer, [role='navigation'], [class*='side' i], [class*='lnb' i], [class*='gnb' i], " +
    "[class*='popular' i], [class*='best' i], [class*='recommend' i], [class*='ranking' i], [class*='banner' i]";
  const ACTIVE_CLASS = /(^|[-_])(on|active|selected|current|checked|is[-_]?active|is[-_]?selected)([-_]|$)/i;
  let crawling = false;
  let importTimer = 0;

  const norm = (t) => (t || "").replace(/\s+/g, " ").trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function looksActive(el) {
    for (let e = el, i = 0; e && i < 3; e = e.parentElement, i++) {
      const sel = e.getAttribute("aria-selected");
      const cur = e.getAttribute("aria-current");
      if (sel === "true" || (cur && cur !== "false")) return true;
      if ([...e.classList].some((c) => ACTIVE_CLASS.test(c))) return true;
    }
    return false;
  }

  // 같은 탭 줄의 다른 탭들과 글자 색·굵기·밑줄이 다르면 선택된 탭으로 봄
  function differsFromSiblings(el) {
    for (let item = el, i = 0; item && item.parentElement && i < 3; item = item.parentElement, i++) {
      const sibs = [...item.parentElement.children].filter((c) => c !== item && norm(c.textContent).length && norm(c.textContent).length <= 14);
      if (sibs.length < 1) continue;
      const look = (e) => {
        const t = e.querySelector("a, button, span, strong") || e;
        const a = getComputedStyle(e), b = getComputedStyle(t);
        return [a.color, a.fontWeight, a.borderBottomColor + a.borderBottomWidth, a.backgroundColor, b.color, b.fontWeight].join("|");
      };
      const mine = look(item);
      const others = sibs.map(look);
      if (others.every((o) => o === others[0]) && others[0] !== mine) return true;
      return false;
    }
    return false;
  }

  // 선택된 "좋아요한 글" 탭 (없으면 null)
  function findLikedTab() {
    for (const el of document.querySelectorAll("a, button, [role='tab'], li, span, strong")) {
      if (el.childElementCount > 3) continue;
      const text = norm(el.textContent);
      if (text.length > 14 || !LIKED_TAB_TEXT.test(text)) continue;
      if (!el.getClientRects().length) continue;
      // 탭 줄인지 확인: 가까운 곳에 다른 탭(작성글·댓글 등)이 있어야 함
      const bar = el.closest("ul, ol, [role='tablist'], div");
      if (!bar || ![...bar.querySelectorAll("a, button, [role='tab'], li")].some((o) => !o.contains(el) && !el.contains(o) && /작성|댓글/.test(norm(o.textContent)) && norm(o.textContent).length <= 14)) continue;
      if (looksActive(el) || differsFromSiblings(el)) return el;
    }
    return null;
  }

  // 탭 아래 목록 영역의 글 링크 (옆 메뉴·인기글 등 제외)
  function listLinks(tab) {
    const ctx = pageCafe();
    const after = (a) => tab.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING;
    const all = [...document.querySelectorAll(ARTICLE_LINK_SELECTOR)].filter(
      (a) => after(a) && !a.closest(NOT_LIST_SELECTOR) && !isNavButton(a) && a.getClientRects().length && resolve(a.getAttribute("href"), ctx)
    );
    if (!all.length) return { scope: null, items: [] };
    // 탭을 감싼 요소 중, 그 아래 글 링크를 품은 가장 작은 영역
    let scope = tab.parentElement;
    while (scope && scope !== document.body && !all.some((a) => scope.contains(a))) scope = scope.parentElement;
    const inScope = all.filter((a) => scope.contains(a));
    const seen = new Map();
    inScope.forEach((a) => {
      const ids = resolve(a.getAttribute("href"), ctx);
      const key = `${ids.c || ""}|${ids.n || ""}|${ids.a}`;
      if (!seen.has(key)) seen.set(key, ids);
    });
    return { scope, items: [...seen.values()] };
  }

  // 페이지 이동 영역: 목록 근처에 없으면 바깥쪽으로 넓혀 가며 찾음 (목록과 떨어져 있는 경우)
  const PAGER_HINT =
    "[class*='paginat' i], [class*='paging' i], [class*='page_next' i], [class*='page-next' i], [class*='btn_next' i], [class*='pager' i], [aria-label*='페이지'], .prev-next";
  function pagerRoot(scope) {
    let r = scope;
    for (let i = 0; i < 6 && r && r !== document.documentElement; i++) {
      const hit = [...r.querySelectorAll(PAGER_HINT)].find((e) => !e.closest(NOT_LIST_SELECTOR));
      if (hit) return r;
      r = r.parentElement;
    }
    return scope;
  }

  // 페이지 번호 줄 정보: 버튼들, 번호 버튼들, 지금 페이지 번호, 전체 페이지 수(알 때만)
  function pagerInfo(scope, tab) {
    if (!scope) return { btns: [], nums: [], curNo: 1, total: null };
    const root = pagerRoot(scope);
    const after = (e) => tab.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING;
    const btns = [...root.querySelectorAll("a, button")].filter(
      (b) => after(b) && !b.closest(NOT_LIST_SELECTOR) && b.getClientRects().length && !b.disabled && b.getAttribute("aria-disabled") !== "true"
    );
    const nums = btns.filter((b) => /^\d{1,4}$/.test(norm(b.textContent)));
    // "1 / 12" 형태: 현재 페이지·총 페이지 수 표시
    const curEl = [...root.querySelectorAll("[aria-label*='현재'], [class*='current' i]")].find((e) => /^\d{1,5}$/.test(norm(e.textContent)) && after(e));
    const totEl = [...root.querySelectorAll("[aria-label*='총'], [aria-label*='전체'], [class*='total' i]")].find((e) => /^\d{1,5}$/.test(norm(e.textContent)) && after(e));
    const curNo = curEl ? +norm(curEl.textContent) : currentPageNo(nums);
    return { btns, nums, curNo, total: totEl ? +norm(totEl.textContent) : null };
  }

  function currentPageNo(nums) {
    const current = nums.find((b) => looksActive(b));
    if (current) return +norm(current.textContent);
    if (nums.length) {
      const bar = nums[0].parentElement && nums[0].parentElement.closest("div, ul, nav, p");
      const plain = bar && [...bar.querySelectorAll("strong, span, em")].find((e) => /^\d{1,4}$/.test(norm(e.textContent)) && !e.closest("a, button"));
      if (plain) return +norm(plain.textContent);
      const diff = nums.find((b) => differsFromSiblings(b));
      if (diff) return +norm(diff.textContent);
    }
    return 1;
  }

  // 페이지 번호 줄의 글자 버튼 (처음·이전·다음). "이전 글·다음 글" 버튼은 제외
  const PAGER_WORDS = {
    first: /(^|\s|[-_])(처음|맨\s?앞|first)($|\s|[-_])/i,
    prev: /(^|\s|[-_])(이전|prev)($|\s|[-_]|\s?페이지)/i,
    next: /(^|\s|[-_])(다음|next)($|\s|[-_]|\s?페이지)/i
  };
  function pagerButton(btns, kind) {
    return btns.find((b) => {
      const label = norm(b.textContent) + " " + (b.getAttribute("aria-label") || "") + " " + (b.getAttribute("title") || "") + " " + b.className;
      return PAGER_WORDS[kind].test(label) && !/(이전|다음)\s?글/.test(label);
    }) || null;
  }
  // 1쪽으로 가는 버튼: "1" → "처음" → "이전"
  function firstPageButton(info) {
    return info.nums.find((b) => norm(b.textContent) === "1") || pagerButton(info.btns, "first") || pagerButton(info.btns, "prev");
  }

  // 1쪽으로 돌아가기 (다른 페이지를 보던 중에 눌러도 처음부터 읽도록)
  async function goToFirstPage(tab) {
    for (let i = 0; i < 500; i++) {
      const { scope, items } = listLinks(tab);
      const info = pagerInfo(scope, tab);
      if (info.curNo <= 1) return tab;
      const back = firstPageButton(info);
      if (!back) return tab;
      const before = items.map((x) => x.a).join(",");
      writeSessionFirst();
      back.click();
      let changed = false;
      for (let w = 0; w < 40; w++) {
        await sleep(200);
        const t2 = findLikedTab();
        if (!t2) return null;
        tab = t2;
        const now = listLinks(tab).items.map((x) => x.a).join(",");
        if (now && now !== before) { changed = true; break; }
      }
      if (!changed) return tab;
      await sleep(300);
    }
    return tab;
  }

  // 페이지 번호 줄에서 다음 페이지 버튼
  function findNextPage(scope, tab) {
    if (!scope) return null;
    const { btns, nums, curNo, total } = pagerInfo(scope, tab);
    if (total && curNo >= total) return null; // 마지막 페이지
    const next = nums.find((b) => +norm(b.textContent) === curNo + 1);
    if (next) return next;
    return pagerButton(btns, "next"); // 번호 묶음의 끝이면 "다음" 버튼
  }

  // 좋아요한 글 목록은 맨 위가 가장 최근에 누른 좋아요 → 목록 순서대로 시각을 매김
  // (가져온 순서대로 지금 시각을 쓰면 뒤 페이지의 오래된 좋아요가 최신으로 뒤바뀜)
  // base: 가져오기를 시작한 시각, pos: 목록 전체에서 이 페이지 첫 글의 순번
  // reorder: 전부 가져오기 때는 이미 있던 기록의 시각도 목록 순서에 맞게 고침
  function addLiked(items, base, pos, reorder) {
    let added = 0, changed = 0;
    items.forEach((ids, i) => {
      const t = base - (pos + i);
      if (isLiked(ids)) {
        if (!reorder) return;
        const rec = index.get(ids.a).find((r) => same(r, ids));
        if (rec && rec.t !== t) { rec.t = t; changed++; }
        return;
      }
      const rec = { c: ids.c || null, n: ids.n || null, a: ids.a, t };
      liked[recKey(rec)] = rec;
      added++;
    });
    if (added || changed) {
      rebuildIndex();
      chrome.storage.local.set({ [STORAGE_KEY]: liked });
    }
    return added;
  }

  function cafeKey() {
    const ctx = pageCafe();
    return ctx.c || ctx.n || location.pathname.split("/").slice(0, 4).join("/");
  }

  // ----- 확장 팝업의 버튼으로 시작·중지, 진행 상황은 팝업이 물어볼 때 알려 줌 -----
  let stopRequested = false;
  // 마지막 가져오기 상태 (팝업에 보여 줄 내용)
  let importStatus = { state: "idle", pages: 0, added: 0, total: 0, mode: "" };

  function readImportState(cb) {
    chrome.storage.local.get([IMPORT_KEY], (r) => cb(r[IMPORT_KEY] || {}));
  }
  function writeImportState(key, value) {
    readImportState((map) => {
      map[key] = value;
      chrome.storage.local.set({ [IMPORT_KEY]: map });
    });
  }

  function startCrawl(mode) {
    const tab = findLikedTab();
    if (!enabled || !tab || crawling || jumping) return false;
    crawl(tab, { cafe: cafeKey(), mode, total: 0, added: 0, pages: 0, started: false, base: Date.now() });
    return true;
  }

  // 팝업과 주고받기: 좋아요한 글 탭이 있는 화면(프레임)만 대답함
  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== "ncl-import") return false;
      const tab = findLikedTab();
      if (!tab && !crawling && importStatus.state === "idle") return false;
      if (msg.action === "start") {
        sendResponse({ ok: startCrawl(msg.mode === "new" ? "new" : "full") });
        return false;
      }
      if (msg.action === "stop") {
        stopRequested = true;
        sendResponse({ ok: true });
        return false;
      }
      // status
      readImportState((map) => {
        const st = map[cafeKey()];
        sendResponse({
          onLikedTab: !!tab,
          crawling,
          status: importStatus,
          complete: !!(st && typeof st === "object" && st.complete),
          completeAt: st && st.at
        });
      });
      return true;
    });
  }

  // 1쪽으로 가는 중 페이지가 새로 로드되는 경우를 위해 세션을 남겨 둠 (started=false → 도착 후 다시 1쪽 확인)
  let pendingStart = null;
  function writeSessionFirst() {
    if (pendingStart) writeSession({ ...pendingStart, started: false });
  }

  function readSession() {
    try {
      const s = JSON.parse(sessionStorage.getItem(CRAWL_SESSION) || "null");
      return s && Date.now() - s.at < 2 * 60 * 1000 ? s : null;
    } catch (e) {
      return null;
    }
  }
  function writeSession(s) {
    try {
      if (s) sessionStorage.setItem(CRAWL_SESSION, JSON.stringify({ ...s, at: Date.now() }));
      else sessionStorage.removeItem(CRAWL_SESSION);
    } catch (e) {}
  }

  // 화면이 자주 바뀌는 페이지에서도 검사는 1초에 한 번 이하로
  let lastImportCheck = 0;
  function scheduleImportCheck() {
    if (crawling) return;
    clearTimeout(importTimer);
    const wait = Math.max(400, 1000 - (Date.now() - lastImportCheck));
    importTimer = setTimeout(() => {
      lastImportCheck = Date.now();
      checkLikedImport();
    }, wait);
  }

  function checkLikedImport() {
    if (crawling || !enabled) return;
    const tab = findLikedTab();
    if (!tab) return;
    // 버튼을 눌러 읽는 중에 페이지가 새로 로드됐으면 이어서 읽음
    const session = readSession();
    if (session) crawl(tab, session);
  }

  async function crawl(tab, s) {
    if (crawling) return;
    crawling = true;
    stopRequested = false;
    let finished = false; // 마지막 페이지까지 갔는지
    try {
      // 새로 시작할 때는 1쪽부터 (페이지가 새로 로드되는 목록이면 1쪽에 도착한 뒤 이어서 시작)
      if (!s.started) {
        importStatus = { state: "running", pages: 0, added: 0, total: 0, mode: s.mode };
        pendingStart = s;
        tab = await goToFirstPage(tab);
        pendingStart = null;
        if (!tab) throw new Error("left");
        s.started = true;
      }
      for (let guard = 0; guard < 2000; guard++) {
        const { scope, items } = listLinks(tab);
        s.pages++;
        const added = addLiked(items, s.base || Date.now(), s.total, s.mode === "full");
        s.total += items.length;
        s.added += added;
        const info = pagerInfo(scope, tab);
        importStatus = { state: "running", pages: s.pages, added: s.added, total: s.total, mode: s.mode, totalPages: info.total };
        // 새 좋아요만 확인: 최근 순이므로 이미 가진 글만 있는 페이지가 나오면 그 뒤도 다 가진 글
        if (s.mode === "new" && items.length && added === 0) { finished = true; break; }
        const next = findNextPage(scope, tab);
        if (!next) {
          // 총 페이지 수를 아는데 아직 마지막이 아니면 다음 버튼을 못 찾은 것 → "다 읽음"으로 기록하지 않음
          finished = !(info.total && info.curNo < info.total);
          break;
        }
        if (stopRequested) break;
        const before = items.map((i) => i.a).join(",");
        writeSession(s); // 페이지가 새로 로드되면 거기서 이어 읽음
        next.click();
        let changed = false;
        for (let w = 0; w < 40 && !stopRequested; w++) {
          await sleep(200);
          const t2 = findLikedTab();
          if (!t2) break;
          tab = t2;
          const now = listLinks(tab).items.map((i) => i.a).join(",");
          if (now && now !== before) { changed = true; break; }
        }
        if (!changed) break;
        await sleep(400); // 네이버 서버에 부담을 주지 않도록 잠깐 쉼
      }
      writeSession(null);
      // 목록에서 글을 하나도 못 찾았으면(아직 안 떴거나 화면이 다름) "다 읽음"으로 기록하지 않음
      if (finished && s.total === 0) finished = false;
      if (finished) {
        if (s.mode === "full") writeImportState(s.cafe, { complete: true, at: Date.now() });
        else readImportState((map) => { if (map[s.cafe] && map[s.cafe].complete) writeImportState(s.cafe, { complete: true, at: Date.now() }); });
      }
      // 끝까지 못 읽었으면(중지·화면 벗어남) "덜 읽음"으로 남아 다음에 다시 끝까지 읽음
      importStatus = { state: finished ? "done" : stopRequested ? "stopped" : s.total === 0 ? "empty" : "interrupted", pages: s.pages, added: s.added, total: s.total, mode: s.mode };
      markList();
    } catch (e) {
      writeSession(null);
      importStatus = { state: "interrupted", pages: s.pages, added: s.added, total: s.total, mode: s.mode };
    } finally {
      crawling = false;
      stopRequested = false;
    }
  }

  // ---------- 게시판에서 가장 최근에 좋아요한 글이 있는 페이지로 이동 ----------
  // 1쪽부터 다음 페이지로 넘기며 찾음. 목록은 최신 글(큰 글번호)이 위에 오므로,
  // 목록이 어떤 글의 번호보다 아래로 내려갔는데 그 글이 안 나왔으면 이 게시판 글이 아님 → 그다음 최근 좋아요로 넘어감
  const JUMP_SESSION = "ncl-jump";         // 페이지가 새로 로드돼도 이어서 찾기
  const JUMP_RESULT = "ncl-jump-result";   // 마지막 결과 (팝업 표시용)
  const JUMP_MAX_PAGES = 300;
  let jumping = false;
  let jumpStop = false;
  let jumpStatus = readJumpResult() || { state: "idle" };
  const DOC_START = () => document.head || document.documentElement; // 목록 함수에 "문서 전체"를 넘길 때

  // 위에 고정된 공지 영역 (페이지를 넘겨도 그대로라 목록으로 쓰면 안 됨)
  const NOTICE_SELECTOR = "#upperArticleList, [class*='notice' i], [class*='type_up' i], [class*='type_main' i], [class*='type_required' i]";

  // 게시판 목록: 공지를 뺀 글 링크 묶음(표·목록) 중 페이지 번호 바로 위의 것 (없으면 가장 큰 것), 화면 순서
  // (한 페이지에 5개씩 보기 등으로 글이 공지보다 적어도 공지 표를 목록으로 착각하지 않도록)
  function boardList() {
    const ctx = pageCafe();
    const groups = new Map();
    for (const a of document.querySelectorAll(ARTICLE_LINK_SELECTOR)) {
      if (a.closest(NOT_LIST_SELECTOR) || a.closest(ARTICLE_BODY_SELECTOR) || isNavButton(a) || !a.getClientRects().length) continue;
      const notice = a.closest(NOTICE_SELECTOR);
      if (notice && !notice.querySelector(PAGER_HINT)) continue; // 페이지 번호까지 품은 큰 영역이면 공지 영역이 아님
      const ids = resolve(a.getAttribute("href"), ctx);
      if (!ids || !ids.a) continue;
      const box = a.closest("tbody, ul, ol") || (a.parentElement && a.parentElement.parentElement);
      if (!box) continue;
      if (!groups.has(box)) groups.set(box, new Map());
      const g = groups.get(box);
      const key = `${ids.c || ""}|${ids.n || ""}|${ids.a}`;
      if (!g.has(key)) g.set(key, ids);
    }
    let best = null;
    groups.forEach((g, box) => {
      if (!best || g.size > best.items.length) best = { scope: box, items: [...g.values()] };
    });
    // 페이지 번호 줄이 있으면 그 바로 위(앞)에 있는 묶음을 목록으로
    const pager = [...document.querySelectorAll(PAGER_HINT)].find((e) => !e.closest(NOT_LIST_SELECTOR) && e.getClientRects().length);
    if (pager) {
      let near = null;
      groups.forEach((g, box) => {
        if (g.size < 2 || !(box.compareDocumentPosition(pager) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
        if (!near || near.scope.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING) near = { scope: box, items: [...g.values()] };
      });
      if (near) best = near;
    }
    return best || { scope: null, items: [] };
  }

  // 페이지 번호 줄이 있는 게시판 목록 화면인지 (좋아요한 글 탭 화면은 제외)
  function isBoardPage() {
    if (findLikedTab()) return false;
    const { scope, items } = boardList();
    if (!scope || items.length < 3) return false;
    const info = pagerInfo(scope, DOC_START());
    return info.nums.length > 0 || !!findNextPage(scope, DOC_START());
  }

  function readJumpResult() {
    try { return JSON.parse(sessionStorage.getItem(JUMP_RESULT) || "null"); } catch (e) { return null; }
  }
  function setJumpStatus(st) {
    jumpStatus = st;
    try { sessionStorage.setItem(JUMP_RESULT, JSON.stringify(st)); } catch (e) {}
  }
  function readJumpSession() {
    try {
      const s = JSON.parse(sessionStorage.getItem(JUMP_SESSION) || "null");
      return s && Date.now() - s.at < 2 * 60 * 1000 ? s : null;
    } catch (e) {
      return null;
    }
  }
  function writeJumpSession(s) {
    try {
      if (s) sessionStorage.setItem(JUMP_SESSION, JSON.stringify({ ...s, at: Date.now() }));
      else sessionStorage.removeItem(JUMP_SESSION);
    } catch (e) {}
  }

  // 이 카페의 좋아요 기록, 최근에 누른 순 (최대 300개)
  function recentLikes() {
    const ctx = pageCafe();
    return Object.values(liked)
      .filter((r) => r && /^\d+$/.test(String(r.a)) && ((ctx.c && r.c === ctx.c) || (ctx.n && r.n === ctx.n) || (!ctx.c && !ctx.n)))
      .sort((x, y) => (y.t || 0) - (x.t || 0))
      .slice(0, 300)
      .map((r) => ({ c: r.c || null, n: r.n || null, a: String(r.a) }));
  }

  function startJump() {
    if (!enabled || jumping || crawling || !isBoardPage()) return false;
    const cands = recentLikes();
    if (!cands.length) {
      setJumpStatus({ state: "nolikes" });
      return true;
    }
    runJump({ cands, ci: 0, seen: {}, phase: "first", pages: 0, target: null });
    return true;
  }

  // 버튼을 누르고 목록이 바뀔 때까지 기다림 (페이지가 새로 로드되면 세션으로 이어감)
  async function clickAndWait(btn, s) {
    const before = boardList().items.map((i) => i.a).join(",");
    writeJumpSession(s);
    btn.click();
    for (let w = 0; w < 40 && !jumpStop; w++) {
      await sleep(200);
      const now = boardList().items.map((i) => i.a).join(",");
      if (now && now !== before) {
        await sleep(300);
        return true;
      }
    }
    return false;
  }

  function highlightArticle(target) {
    const ctx = pageCafe();
    const link = [...document.querySelectorAll(ARTICLE_LINK_SELECTOR)].find((a) => {
      if (a.closest(NOT_LIST_SELECTOR) || isNavButton(a)) return false;
      const ids = resolve(a.getAttribute("href"), ctx);
      return ids && same(target, ids);
    });
    if (!link) return;
    const row = findRow(link, ctx);
    row.scrollIntoView({ block: "center" });
    row.classList.remove("ncl-jump-flash");
    void row.offsetWidth;
    row.classList.add("ncl-jump-flash");
    setTimeout(() => row.classList.remove("ncl-jump-flash"), 2600);
  }

  async function runJump(s) {
    if (jumping) return;
    jumping = true;
    jumpStop = false;
    try {
      for (let guard = 0; guard < JUMP_MAX_PAGES * 3; guard++) {
        if (jumpStop || !enabled) { setJumpStatus({ state: "stopped", pages: s.pages }); break; }
        const { scope, items } = boardList();
        if (!items.length) { setJumpStatus({ state: "empty" }); break; }
        const info = pagerInfo(scope, DOC_START());
        const cur = info.curNo;

        // 1) 1쪽으로
        if (s.phase === "first") {
          setJumpStatus({ state: "running", pages: s.pages, page: cur });
          if (cur > 1) {
            const back = firstPageButton(info);
            if (back && (await clickAndWait(back, s))) continue;
          }
          s.phase = "scan";
        }

        // 2) 페이지를 넘기며 찾기
        if (s.phase === "scan") {
          s.pages++;
          items.forEach((ids) => {
            const i = s.cands.findIndex((c) => same(c, ids));
            if (i >= 0 && s.seen[i] === undefined) s.seen[i] = cur;
          });
          // 목록 맨 아래쪽 글번호 (답글 등으로 순서가 조금 섞여도 안전하게 아래 3개 중 가장 큰 번호)
          const tail = items.slice(-3).map((i) => +i.a).filter((x) => x > 0);
          const bottom = tail.length ? Math.max(...tail) : 0;
          while (s.ci < s.cands.length) {
            if (s.seen[s.ci] !== undefined) {
              s.target = { ...s.cands[s.ci], page: s.seen[s.ci] };
              break;
            }
            if (bottom && +s.cands[s.ci].a > bottom) s.ci++; // 지나쳤는데 없었음 → 이 게시판 글이 아님
            else break;
          }
          if (!s.target && s.ci >= s.cands.length) { setJumpStatus({ state: "notfound", pages: s.pages }); break; }
          if (!s.target) {
            const next = s.pages < JUMP_MAX_PAGES ? findNextPage(scope, DOC_START()) : null;
            if (!next) {
              // 끝까지 봤음: 본 것 중 가장 최근 좋아요
              const seenIdx = Object.keys(s.seen).map(Number).sort((x, y) => x - y);
              if (seenIdx.length) s.target = { ...s.cands[seenIdx[0]], page: s.seen[seenIdx[0]] };
              else { setJumpStatus({ state: s.pages >= JUMP_MAX_PAGES ? "toofar" : "notfound", pages: s.pages }); break; }
            } else {
              setJumpStatus({ state: "running", pages: s.pages, page: cur });
              if (!(await clickAndWait(next, s))) { setJumpStatus({ state: "interrupted", pages: s.pages }); break; }
              continue;
            }
          }
          s.phase = "goto";
        }

        // 3) 찾은 글이 있는 페이지로 (보통은 지금 페이지)
        if (s.phase === "goto") {
          const want = s.target.page;
          if (cur === want) {
            setJumpStatus({ state: "done", pages: s.pages, page: cur });
            highlightArticle(s.target);
            break;
          }
          setJumpStatus({ state: "running", pages: s.pages, page: cur });
          const nums = info.nums.map((b) => +norm(b.textContent));
          const btn = info.nums.find((b) => +norm(b.textContent) === want) || pagerButton(info.btns, want < Math.min(...nums, cur) ? "prev" : "next");
          if (!btn || !(await clickAndWait(btn, s))) { setJumpStatus({ state: "interrupted", pages: s.pages }); break; }
          continue;
        }
      }
    } catch (e) {
      setJumpStatus({ state: "interrupted", pages: s.pages });
    } finally {
      writeJumpSession(null);
      jumping = false;
      jumpStop = false;
    }
  }

  // 팝업과 주고받기: 게시판 목록이 있는 화면(프레임)만 대답함
  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== "ncl-jump") return false;
      if (!jumping && !isBoardPage()) return false;
      if (msg.action === "start") sendResponse({ ok: startJump() });
      else if (msg.action === "stop") { jumpStop = true; sendResponse({ ok: true }); }
      else sendResponse({ jumping, status: jumpStatus, likes: recentLikes().length });
      return false;
    });
  }

  // ---------- 새로고침해도 보던 위치로 (글 보기 화면만) ----------
  // 글을 읽다가 새로고침(F5 등)하면 같은 글의 같은 스크롤 위치로 돌아감. 목록 화면은 건드리지 않음.
  // 링크로 다른 페이지에 갈 때는 동작하지 않음. 팝업에서 끌 수 있음.
  // 예전 카페(안쪽 화면 iframe)는 바깥 창을 새로고침하면 안쪽 화면이 카페 첫 화면으로 돌아가므로,
  // 보던 글이었으면 그 글을 다시 열고 위치를 맞춤
  // 진단 기록: 진단용 테스트 빌드에서만 켜짐 (스토어 빌드는 false). 이 사이트의 localStorage에 최근 300줄
  const DIAG_BUILD = false;
  const DIAG_KEY = "ncl-diag";
  function diag(what, data) {
    if (!DIAG_BUILD) return;
    try {
      const list = JSON.parse(localStorage.getItem(DIAG_KEY) || "[]");
      const d = new Date();
      const time = d.toTimeString().slice(0, 8) + "." + String(d.getMilliseconds()).padStart(3, "0");
      list.push(`${time} [${window === window.top ? "바깥" : "안쪽"}] ${what}${data ? " " + JSON.stringify(data) : ""}`);
      localStorage.setItem(DIAG_KEY, JSON.stringify(list.slice(-300)));
    } catch (e) {}
  }
  function navTypeName() {
    try { const n = performance.getEntriesByType("navigation")[0]; return n ? n.type : String(performance.navigation.type); } catch (e) { return "?"; }
  }
  if (chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || msg.type !== "ncl-diag" || !DIAG_BUILD) return false;
      if (msg.action === "clear") { try { localStorage.removeItem(DIAG_KEY); } catch (e) {} sendResponse({ ok: true }); }
      else { let list = []; try { list = JSON.parse(localStorage.getItem(DIAG_KEY) || "[]"); } catch (e) {} sendResponse({ lines: list }); }
      return false;
    });
  }

  // 진단: 새로고침 키를 어느 화면이 받았는지, 어느 화면이 닫히는지 (진단용 빌드만)
  if (DIAG_BUILD) {
    window.addEventListener("keydown", (e) => {
      if (e.key === "F5" || ((e.ctrlKey || e.metaKey) && /^r$/i.test(e.key))) {
        diag("새로고침 키 받음", { 키: (e.ctrlKey ? "Ctrl+" : "") + (e.shiftKey ? "Shift+" : "") + e.key, 반복: e.repeat, 포커스있음: document.hasFocus(),
          포커스요소: document.activeElement ? document.activeElement.tagName + (document.activeElement.id ? "#" + document.activeElement.id : "") : null,
          이미막힘: e.defaultPrevented });
        setTimeout(() => diag("새로고침 키 처리 뒤", { 네이버가막음: e.defaultPrevented }), 0);
      }
    }, true);
    window.addEventListener("pagehide", () => diag("화면 닫힘", { url: location.pathname + location.search }), true);
    // Home·End 등을 눌렀는데 화면이 안 움직이면 그때 상황을 자세히 남김 (언제 안 되는지 몰라도 기록되도록)
    const describeEl = (e) => e ? e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className ? "." + e.className.trim().split(/\s+/).slice(0, 3).join(".") : "") : null;
    const scrollers = (start) => {
      const out = [];
      for (let e = start; e && e.nodeType === 1 && out.length < 4; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 2) out.push(`${describeEl(e)} ${Math.round(e.scrollTop)}/${e.scrollHeight - e.clientHeight}`);
      }
      return out;
    };
    const positions = () => {
      const pos = { 이화면: Math.round(window.scrollY) };
      try { if (window !== window.top) pos.바깥창 = Math.round(window.parent.scrollY); } catch (e) {}
      const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
      pos.가운데영역 = scrollers(mid).join(" | ") || "없음";
      return pos;
    };
    window.addEventListener("keydown", (e) => {
      if (!["Home", "End", "PageUp", "PageDown"].includes(e.key) || e.repeat) return;
      const before = positions();
      const prevented = e.defaultPrevented;
      const a = document.activeElement;
      lastKeyAt = Date.now();
      setTimeout(() => {
        const after = positions();
        const moved = JSON.stringify(before) !== JSON.stringify(after);
        if (moved) {
          // Page Up·Down이 한 화면보다 훨씬 많이 움직였으면 이상한 경우로 표시
          const win = scrollWin();
          const dist = Math.abs((after.바깥창 ?? after.이화면) - (before.바깥창 ?? before.이화면));
          const tooFar = /^Page/.test(e.key) && dist > win.innerHeight * 1.6;
          diag(`${e.key} 키: ${tooFar ? "너무 많이 움직임 ★" : "움직임"}`, { 전: before.바깥창 ?? before.이화면, 후: after.바깥창 ?? after.이화면, 거리: Math.round(dist), 한화면: win.innerHeight,
            ...(tooFar ? { 포커스: describeEl(a), 입력칸: !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))), 위치맞추는중: restoring } : {}) });
          return;
        }
        diag(`${e.key} 키: 안 움직임 ★`, {
          포커스: describeEl(a), 입력칸: !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))),
          이화면에포커스: document.hasFocus(), 처음부터막힘: prevented, 나중에막힘: e.defaultPrevented,
          위치맞추는중: restoring, 위치: after, 포커스의스크롤영역: scrollers(a).join(" | ") || "없음",
          맨아래인가: Math.ceil(window.scrollY + innerHeight) >= document.documentElement.scrollHeight - 2
        });
      }, 350);
    }, true);
    // 키를 누르지 않았는데 화면이 한 번에 크게 튀면 기록 (바깥 창 기준, 안쪽 화면이면 바깥 창을 봄)
    let lastKeyAt = 0;
    window.addEventListener("keydown", () => { lastKeyAt = Date.now(); }, true);
    window.addEventListener("wheel", () => { lastKeyAt = Date.now(); }, { capture: true, passive: true });
    window.addEventListener("mousedown", () => { lastKeyAt = Date.now(); }, true);
    {
      const win = scrollWin();
      if (win === window) { // 스크롤되는 창이 직접 기록 (중복 방지)
        let lastY = win.scrollY;
        win.addEventListener("scroll", () => {
          const y = win.scrollY, now = Date.now();
          const jump = Math.abs(y - lastY);
          // 부드러운 스크롤은 작은 이동이 여러 번 오므로, 한 번에 두 화면 넘게 바뀐 경우만
          if (jump > win.innerHeight * 2 && now - lastKeyAt > 400 && !restoring) {
            const a = document.activeElement;
            diag("갑자기 크게 움직임 ★", { 전: Math.round(lastY), 후: Math.round(y), 거리: Math.round(jump), 포커스: describeEl(a), 이화면에포커스: document.hasFocus(), 맨위로: y < 5 });
          }
          lastY = y;
        }, { passive: true });
      }
    }
    window.addEventListener("focus", () => diag("이 화면에 포커스"), true);
  }

  const PLACE_KEY = "ncl-place:";
  const INNER_KEY = "ncl-place-inner";   // 바깥 창 새로고침 뒤 다시 열 안쪽 화면(글) 주소

  function isReload() {
    try {
      const nav = performance.getEntriesByType("navigation")[0];
      if (nav) return nav.type === "reload";
      return performance.navigation && performance.navigation.type === 1;
    } catch (e) {
      return false;
    }
  }

  // 글 보기 화면 주소인지 (글 번호가 있는 주소: ArticleRead, /articles/123, /카페이름/123)
  function isArticleUrl(href) {
    const r = parseUrlRaw(href);
    return !!(r && r.a);
  }

  // 안쪽 화면(iframe)이면 바깥 창 화면에서 이 화면이 시작하는 높이, 아니면 0
  function frameTop() {
    try { if (window !== window.top && window.frameElement) return window.frameElement.getBoundingClientRect().top; } catch (e) {}
    return 0;
  }

  // 스크롤되는 창: 예전 카페(안쪽 화면 iframe)는 바깥 창이 스크롤됨
  function scrollWin() {
    try {
      if (window !== window.top && window.frameElement) return window.parent;
    } catch (e) { /* 다른 출처 */ }
    return window;
  }

  function placeKey() {
    return PLACE_KEY + location.pathname + location.search;
  }

  function innerFrame() {
    try {
      const f = window === window.top && document.getElementById("cafe_main");
      if (f && f.contentWindow && f.contentWindow.location.hostname === location.hostname) return f;
    } catch (e) { /* 다른 출처 */ }
    return null;
  }

  // 본문 안의 문단·사진 같은 가장 작은 덩어리들 (화면 순서)
  // 사진이 늦게 떠서 위쪽이 늘어나도 "어느 문단·사진을 보고 있었는지"로 다시 맞추기 위함
  const BODY_ROOT_SELECTOR = ".se-main-container, .ContentRenderer, .article_viewer, #tbody, #postViewArea, .article_container, .se-viewer";
  const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, li, img, video, iframe, figure, table, blockquote, pre, .se-module, .se-component";
  function bodyBlocks() {
    const root = document.querySelector(BODY_ROOT_SELECTOR);
    if (!root) return [];
    return [...root.querySelectorAll(BLOCK_SELECTOR)].filter((e) => !e.querySelector(BLOCK_SELECTOR) && !e.closest(".blind"));
  }
  function blockSign(e) {
    const img = e.tagName === "IMG" ? e : e.querySelector("img");
    return {
      tag: e.tagName,
      text: (e.textContent || "").replace(/\s+/g, " ").trim().slice(0, 40),
      src: img ? (img.getAttribute("data-lazy-src") || img.getAttribute("data-src") || img.getAttribute("src") || "").slice(-80) : ""
    };
  }
  // 화면 맨 위에 걸쳐 있거나 처음 보이는 덩어리와 그 화면상 위치
  function topBlock(dy) {
    const blocks = bodyBlocks();
    for (let i = 0; i < blocks.length; i++) {
      const r = blocks[i].getBoundingClientRect();
      if (r.height > 0 && r.bottom + dy > 1) return { i, top: r.top + dy, ...blockSign(blocks[i]) };
    }
    return null;
  }
  function findBlock(a) {
    const blocks = bodyBlocks();
    let best = null, bestD = Infinity;
    blocks.forEach((e, i) => {
      const s2 = blockSign(e);
      if (s2.tag !== a.tag || s2.text !== a.text || s2.src !== a.src) return;
      const d = Math.abs(i - a.i);
      if (d < bestD) { best = e; bestD = d; }
    });
    return best || null;
  }

  function savePlace() {
    try {
      // 바깥 창: 안쪽 화면이 글이면 그 주소를 기억 (위치는 안쪽 화면이 저장)
      const f = innerFrame();
      if (f) {
        const loc = f.contentWindow.location;
        if (isArticleUrl(loc.href)) sessionStorage.setItem(INNER_KEY, JSON.stringify({ top: placeKey(), url: loc.pathname + loc.search, at: Date.now() }));
        else sessionStorage.removeItem(INNER_KEY);
        diag("저장(바깥): 안쪽 화면", { url: loc.pathname + loc.search, 글: isArticleUrl(loc.href), y: scrollWin().scrollY });
        return;
      }
      if (!isArticleUrl(location.href)) { diag("저장 안 함: 글 화면 아님", { url: location.pathname + location.search }); return; }
      const anchor = topBlock(frameTop());
      sessionStorage.setItem(placeKey(), JSON.stringify({ y: scrollWin().scrollY, anchor, at: Date.now() }));
      diag("저장", { url: location.pathname + location.search, y: scrollWin().scrollY, 기준: anchor ? `${anchor.i}번 ${anchor.tag} "${anchor.text}" ${anchor.src}` : "본문 못 찾음", 본문덩어리수: bodyBlocks().length });
    } catch (e) {}
  }

  function readPlace() {
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(placeKey()) || "null");
      sessionStorage.removeItem(placeKey());
    } catch (e) {}
    return saved && Date.now() - saved.at < 60 * 1000 ? saved : null;
  }

  // 새로고침 직후 읽던 위치를 지킴. 사진이 늦게 떠서 높이가 바뀌는 동안 계속 다시 맞추고,
  // 높이가 1.5초 동안 그대로면 끝 (최대 15초). 네이버가 화면을 맨 위로 올려도 다시 맞춤.
  // 그 사이 사용자가 직접 움직이면(휠·키보드·터치·클릭·스크롤바 끌기, 안쪽·바깥 창 모두) 바로 멈추고 다시 끌어오지 않음.
  // 스크롤 위치 변화만으로는 판단하지 않음: 네이버 스크립트가 옮긴 것과 구분할 수 없기 때문
  let restoring = false; // 진단용: 읽던 위치를 맞추는 중인지
  function applyPlace(saved) {
    restoring = true;
    const win = scrollWin();
    const wins = win === window ? [window] : [window, win];
    const INPUTS = ["wheel", "keydown", "touchstart", "mousedown", "pointerdown"];
    // 키보드는 실제로 화면을 움직이는 키만 사용자 조작으로 봄.
    // Ctrl+Shift+R·F5로 새로고침할 때 누르고 있던 Ctrl·Shift 등이 새 화면에 계속 눌림 신호를 보내므로 무시
    const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " ", "Spacebar"]);
    let done = false;
    const onInput = (e) => {
      if (e.type === "keydown" && (e.repeat || !SCROLL_KEYS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey)) return;
      finish("사용자 조작: " + e.type + (e.key ? " " + e.key : ""));
    };
    const finish = (why) => {
      if (done) return;
      done = true;
      restoring = false;
      diag("맞추기 끝", { 이유: why, y: win.scrollY, 걸린시간ms: Date.now() - started });
      wins.forEach((w) => INPUTS.forEach((ev) => w.removeEventListener(ev, onInput, true)));
    };
    wins.forEach((w) => INPUTS.forEach((ev) => w.addEventListener(ev, onInput, { capture: true, passive: true })));
    const started = Date.now();
    let lastH = -1, stableSince = Date.now(), lastNoEl = null;
    diag("맞추기 시작", { 목표y: saved.y, 기준: saved.anchor ? `${saved.anchor.i}번 "${saved.anchor.text}"` : "없음", 지금y: win.scrollY });
    // 확장이 아닌 쪽(네이버 등)이 스크롤을 옮기는지 기록
    let ours = win.scrollY;
    const watch = () => { if (!done && Math.abs(win.scrollY - ours) > 30) diag("다른 쪽이 스크롤 옮김", { y: win.scrollY }); ours = win.scrollY; };
    if (DIAG_BUILD) win.addEventListener("scroll", watch, { passive: true });
    // 내용의 실제 높이 (틀이 내용보다 커도 사진이 뜨며 늘어나는 걸 알 수 있게 body 높이)
    const docH = (d) => { try { return d && d.body ? Math.round(d.body.getBoundingClientRect().height) : 0; } catch (e) { return 0; } };
    // 안쪽 화면(사진이 뜨는 곳)과 바깥 창 높이를 둘 다 봄 (한쪽만 보면 안쪽 변화를 놓침)
    const height = () => docH(document) + (win === window ? 0 : docH(win.document) * 100000);
    const align = () => {
      const dy = frameTop();
      const el = saved.anchor && findBlock(saved.anchor);
      const before = win.scrollY;
      if (el) {
        const diff = el.getBoundingClientRect().top + dy - saved.anchor.top;
        if (Math.abs(diff) > 2) win.scrollBy(0, diff);
      } else if (Math.abs(win.scrollY - saved.y) > 2) {
        win.scrollTo(0, saved.y);
      }
      if (win.scrollY !== before || !el !== lastNoEl) diag("맞춤", { 기준찾음: !!el, 전: before, 후: win.scrollY, 목표y: saved.y, 높이: height() });
      lastNoEl = !el;
    };
    const keep = () => {
      if (done) return;
      align();
      const h = height();
      if (h !== lastH) { lastH = h; stableSince = Date.now(); }
      const now = Date.now();
      if (now - started > 15000) { finish("15초 지남"); return; }
      if (now - started > 3000 && now - stableSince > 1500) { finish("높이가 1.5초 동안 그대로"); return; }
      ours = win.scrollY;
      setTimeout(keep, 150);
    };
    keep();
  }

  function restorePlace() {
    diag("화면 열림", { url: location.pathname + location.search, 열린방식: navTypeName(), 확장켜짐: enabled, 위치유지켜짐: keepScroll, 글화면: isArticleUrl(location.href) });
    if (!enabled || !keepScroll) return;
    let inner = null;
    try { inner = JSON.parse(sessionStorage.getItem(INNER_KEY) || "null"); } catch (e) {}
    if (inner && Date.now() - inner.at > 60 * 1000) inner = null;

    // 안쪽 화면(글)
    if (window !== window.top) {
      if (!isArticleUrl(location.href)) return;
      const reopened = inner && inner.reopened && inner.url === location.pathname + location.search;
      if (reopened) { try { sessionStorage.removeItem(INNER_KEY); } catch (e) {} }
      if (!reopened && !isReload()) { diag("안 맞춤: 새로고침이 아님"); return; }
      const saved = readPlace();
      if (saved) applyPlace(saved); else diag("안 맞춤: 저장된 위치 없음(또는 1분 지남)");
      return;
    }

    if (!isReload()) { diag("안 맞춤: 새로고침이 아님"); return; }
    // 바깥 창(예전 카페): 보던 글이 있었으면 안쪽 화면에 다시 엶
    if (inner && inner.top === placeKey()) {
      const reopen = () => {
        const f = document.getElementById("cafe_main");
        if (!f) return false;
        try { sessionStorage.setItem(INNER_KEY, JSON.stringify({ ...inner, reopened: true, at: Date.now() })); } catch (e) {}
        let now = "";
        try { now = f.contentWindow.location.pathname + f.contentWindow.location.search; } catch (e) {}
        if (now !== inner.url) f.src = inner.url;
        diag("예전 카페: 읽던 글 다시 엶", { 지금: now, 열글: inner.url });
        return true;
      };
      if (!reopen()) {
        let n = 0;
        const t = setInterval(() => { if (reopen() || ++n > 25) clearInterval(t); }, 200);
      }
      return;
    }
    // 새 방식 카페의 글 보기 화면
    if (!isArticleUrl(location.href)) { diag("안 맞춤: 글 화면 아님"); return; }
    const saved = readPlace();
    if (saved) applyPlace(saved); else diag("안 맞춤: 저장된 위치 없음(또는 1분 지남)");
  }

  window.addEventListener("pagehide", () => {
    if (enabled && keepScroll) savePlace();
  });

  // 예전 카페(안쪽 화면 iframe): F5·Ctrl+R을 누르면 안쪽 화면만 새로고침 (네이버 원래 동작과 같게).
  // 바깥 창에 포커스가 있으면 브라우저가 전체를 새로고침해 카페 첫 화면으로 돌아가므로 확장이 대신 처리.
  // Ctrl+Shift+R(강력 새로고침)과 브라우저의 새로고침 버튼은 그대로 둠.
  if (window === window.top) {
    window.addEventListener("keydown", (e) => {
      if (!enabled || e.defaultPrevented || e.shiftKey || e.altKey) return;
      const isReloadKey = e.key === "F5" || ((e.ctrlKey || e.metaKey) && /^r$/i.test(e.key));
      if (!isReloadKey) return;
      const f = innerFrame();
      if (!f || f.contentWindow.location.href === "about:blank") return;
      e.preventDefault();
      if (e.repeat) return;
      diag("F5: 안쪽 화면만 새로고침", { url: f.contentWindow.location.pathname + f.contentWindow.location.search });
      try { f.contentWindow.location.reload(); } catch (err) { location.reload(); }
    }, true);
  }

  // ---------- 페이지 변화 감시 ----------
  // 새 링크가 화면에 추가될 때만, 다음 화면 그리기 직전에 한 번 목록 표시
  let rafPending = false;
  function scheduleMark() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      markList();
      scheduleImportCheck();
    });
  }

  // 새로 추가된 노드에 링크가 들어 있는지 (우리가 붙인 하트는 제외)
  function hasLink(node) {
    if (node.nodeType !== 1) return false;
    return node.tagName === "A" || (node.firstElementChild !== null && node.querySelector("a") !== null);
  }

  function onMutations(records) {
    if (rafPending) return;
    // 크리에이터 모드는 링크 없이 화면을 바꾸므로 무엇이 바뀌든 다시 확인 (바뀐 것이 없으면 아무것도 고치지 않음)
    if (creatorCafe()) { scheduleMark(); return; }
    for (const rec of records) {
      // 줄을 재사용하면서 링크 주소만 바꾸는 화면(페이지 이동 등)
      if (rec.type === "attributes") {
        if (rec.attributeName === "href" || rec.attributeName.startsWith("data-ncl-")) scheduleMark();
        else scheduleImportCheck();
        continue;
      }
      for (const n of rec.addedNodes) {
        if (hasLink(n)) {
          scheduleMark();
          return;
        }
      }
    }
  }

  load().then(() => {
    restorePlace();   // 글 보기 화면을 새로고침했으면 보던 위치로
    markList();
    scheduleImportCheck();
    // 이동 중에 페이지가 새로 로드됐으면 목록이 뜬 뒤 이어서 찾음
    if (enabled && readJumpSession()) {
      const resume = (n) => {
        const s = readJumpSession();
        if (!s || jumping) return;
        if (boardList().items.length) runJump(s);
        else if (n < 25) setTimeout(() => resume(n + 1), 200);
      };
      setTimeout(() => resume(0), 300);
    }
    // 주소가 바뀌는 SPA 이동 대응
    let lastHref = location.href;
    setInterval(() => {
      if (location.href !== lastHref) {
        lastHref = location.href;
        scheduleMark();
      }
    }, 500);
    // 노드 추가와 링크 주소(href) 변경만 감시
    new MutationObserver(onMutations).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["href", "class", "aria-selected", "data-ncl-article", "data-ncl-liked", "data-ncl-cafe"]
    });
  });
})();

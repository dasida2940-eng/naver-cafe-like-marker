// 테스트용 빌드에만 들어감 (스토어 빌드에는 없음)
// 팝업의 [화면 구조 복사]: 지금 보는 탭에서 좋아요 버튼과 글 목록의 구조를 모아 복사함. 확장이 평소 동작하지 않는 주소에서도 됨
function captureStructure() {
  // 사람이 쓴 글자·사진 주소는 가리고 태그·클래스·id·링크 모양만 남김
  const shape = (el, max) => {
    const c = el.cloneNode(true);
    c.querySelectorAll("script, style, svg > *, iframe").forEach((e) => e.remove());
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (w.nextNode()) texts.push(w.currentNode);
    texts.forEach((t) => {
      const s = t.data.replace(/\s+/g, " ").trim();
      t.data = !s ? "" : /^(좋아요|댓글|답글쓰기|PICK|\d+)$/i.test(s) ? s : `(글자 ${s.length})`;
    });
    [c, ...c.querySelectorAll("*")].forEach((e) => [...e.attributes].forEach((a) => {
      if (/^(class|href|role|type|aria-pressed|aria-selected)$|^id$|^data-(sid|cid|type|did|log)$/.test(a.name)) {
        if (a.value.length > 200) e.setAttribute(a.name, a.value.slice(0, 200) + "…");
      } else e.removeAttribute(a.name);
    }));
    return c.outerHTML.slice(0, max);
  };
  const path = (el) => {
    const out = [];
    for (let e = el, i = 0; e && e.nodeType === 1 && i < 14; e = e.parentElement, i++) {
      out.push(e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (typeof e.className === "string" && e.className.trim() ? "." + e.className.trim().split(/\s+/).join(".") : ""));
    }
    return out.join(" < ");
  };
  const out = [`[주소] ${location.origin}${location.pathname}`, `[안쪽 화면] ${window !== window.top}`, `[확장 표시] ${document.querySelectorAll(".ncl-liked-row, .ncl-heart-dot").length}개`];
  const seen = new Set();
  const add = (title, els, limit, max) => {
    let n = 0;
    els.forEach((el) => {
      const p = path(el);
      if (n >= limit || seen.has(title + p)) return;
      seen.add(title + p);
      n++;
      out.push(`\n[${title} ${n}] ${p}\n${shape(el, max)}`);
    });
    if (!n) out.push(`\n[${title}] 없음`);
  };
  const visible = (e) => e.getClientRects().length > 0;
  const buttons = [...document.querySelectorAll("a, button, [role='button']")].filter(visible);
  add("좋아요 버튼", buttons.filter((b) => /like|reaction|sympathy|heart/i.test(b.getAttribute("class") || "") || /좋아요/.test((b.getAttribute("aria-label") || "") + b.textContent.slice(0, 40))), 6, 1200);
  add("PICK 버튼", buttons.filter((b) => /pick/i.test((b.getAttribute("class") || "") + b.textContent.slice(0, 40))), 2, 800);
  const links = [...document.querySelectorAll("a[href]")].filter((a) => visible(a) && /\/articles\/\d+|articleid=\d+|cafe\.naver\.com\/[\w-]+\/\d+/i.test(a.href));
  add("글 링크 줄", links.map((a) => a.closest("li, tr, article") || a.parentElement || a), 3, 3000);
  const comment = [...document.querySelectorAll("li, div")].filter((e) => /comment/i.test(e.getAttribute("class") || "") && visible(e) && e.querySelector("a, button"));
  add("댓글", comment.filter((e) => /item/i.test(e.getAttribute("class"))).concat(comment), 2, 3000);
  return out.join("\n");
}

// 크리에이터 모드처럼 글 링크가 없는 화면: 글·댓글 번호가 화면 프로그램(React)의 어느 값에 들어 있는지 찾음
// 페이지 쪽(MAIN)에서 실행. 번호·참거짓만 남기고 글자와 작성자 정보는 뺌
function captureIds() {
  const PRIVATE = /member|writer|nick|user|profile|image|photo|email|token|cookie|url|content$|title|subject|text/i;
  const brief = (v, depth) => {
    if (v === null || typeof v === "number" || typeof v === "boolean") return v;
    if (typeof v === "string") return /^\d{1,15}$/.test(v) || /^[A-Z_]{2,20}$/.test(v) ? v : `(글자 ${v.length})`;
    if (typeof v === "function") return "(함수)";
    if (typeof v !== "object" || v.$$typeof || v.nodeType) return undefined;
    if (depth <= 0) return Array.isArray(v) ? `[${v.length}개]` : "{…}";
    if (Array.isArray(v)) return v.length ? [`${v.length}개`, brief(v[0], depth - 1)] : [];
    const o = {};
    Object.keys(v).slice(0, 50).forEach((k) => {
      if (k === "children" || k === "className") return;
      const b = PRIVATE.test(k) ? "(가림)" : brief(v[k], depth - 1);
      if (b !== undefined) o[k] = b;
    });
    return o;
  };
  const react = (el) => {
    const name = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    if (!name) return ["React 정보 없음"];
    const out = [];
    for (let f = el[name], i = 0; f && i < 22 && out.length < 9; f = f.return, i++) {
      const props = brief(f.memoizedProps, 3);
      const json = props ? JSON.stringify(props) : "{}";
      if (f.key !== null || /"[^"]*(id|no|article|comment|like)[^"]*":/i.test(json)) out.push(`  위로${i} key=${f.key === null ? "-" : /^[\w:.-]{1,40}$/.test(f.key) ? f.key : "(가림)"} ${json.slice(0, 1100)}`);
    }
    return out.length ? out : ["번호로 보이는 값 없음"];
  };
  const look = (el) => `${el.tagName.toLowerCase()} pressed=${el.getAttribute("aria-pressed")} label=${/좋아요|답글|PICK/.test(el.getAttribute("aria-label") || "") ? el.getAttribute("aria-label").slice(0, 20) : "-"} ${el.querySelector("[class*='like-icon']") ? "하트아이콘" : ""} 위치=${Math.round(el.getBoundingClientRect().left)},${Math.round(el.getBoundingClientRect().top)}`;
  const params = [...new URLSearchParams(location.search)].map(([k, v]) => `${k}=${/^\d+$/.test(v) ? v : "(가림)"}`).join("&");
  const out = [`[번호 찾기] ${location.pathname}?${params} #${location.hash.length}`];
  const shown = (e) => e.getClientRects().length > 0;
  const add = (title, els) => {
    out.push(`\n[${title}] ${els.length}개`);
    els.slice(0, 3).forEach((el) => out.push(look(el), ...react(el)));
  };
  add("목록 줄", [...document.querySelectorAll("li.creator-enter-list-item, li:has(> button)")].filter(shown).map((li) => li.querySelector("button") || li));
  const pressed = [...document.querySelectorAll("button[aria-pressed]")].filter(shown);
  add("아래쪽 좋아요", pressed.filter((b) => b.closest("[class*='creator-action-bar-height']") && b.querySelector("[class*='like-icon']")));
  add("그 밖의 누름 버튼", pressed.filter((b) => !b.querySelector("[class*='like-icon']")));
  const reply = [...document.querySelectorAll("button, a")].filter((b) => shown(b) && /^답글/.test(b.textContent.trim()));
  add("답글 버튼", reply);
  add("좋아요로 보이는 버튼", [...document.querySelectorAll("button, a, [role='button']")].filter((b) => shown(b) && !b.closest("li.creator-enter-list-item") && /like|좋아요/i.test((b.getAttribute("class") || "") + (b.getAttribute("aria-label") || "") + b.textContent.slice(0, 30))));
  reply.slice(0, 2).forEach((b) => {
    let e = b;
    for (let i = 0; i < 6 && e.parentElement && e.querySelectorAll("button").length < 2; i++) e = e.parentElement;
    const c = e.cloneNode(true);
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    while (w.nextNode()) if (!/^\s*(좋아요|답글.{0,4}|\d*)\s*$/.test(w.currentNode.data)) w.currentNode.data = "(글자)";
    c.querySelectorAll("*").forEach((x) => [...x.attributes].forEach((a) => /^(class|type|aria-pressed|role)$/.test(a.name) || x.removeAttribute(a.name)));
    out.push(`  댓글 모양: ${c.outerHTML.slice(0, 2500)}`);
  });
  const calls = performance.getEntriesByType("resource").map((e) => { try { return new URL(e.name); } catch (x) { return null; } })
    .filter((u) => u && /naver\.com$/.test(u.hostname) && /article|comment|like|creator/i.test(u.pathname) && !/\.(js|css|png|jpe?g|svg|woff2?)$/i.test(u.pathname))
    .map((u) => `${u.hostname}${u.pathname}?${[...u.searchParams.keys()].join(",")}`);
  out.push("\n[불러온 정보 주소]", ...[...new Set(calls)].slice(-25));
  return out.join("\n");
}

(() => {
  const box = document.createElement("div");
  box.className = "ibtns";
  box.style.marginTop = "8px";
  const btn = document.createElement("button");
  btn.className = "primary";
  btn.id = "dshape";
  btn.textContent = "화면 구조 복사";
  box.appendChild(btn);
  document.getElementById("diag").appendChild(box);
  btn.addEventListener("click", async () => {
    const msg = document.getElementById("dmsg");
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      let res;
      try {
        res = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, func: captureStructure });
      } catch (e) {
        res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: captureStructure });
      }
      let ids = [];
      try {
        ids = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: "MAIN", func: captureIds });
      } catch (e) {
        ids = [{ result: `[번호 찾기] 실패: ${e.message}` }];
      }
      const text = [...res, ...ids].map((r) => r.result).filter(Boolean).join("\n\n==========\n\n");
      await navigator.clipboard.writeText(text);
      msg.textContent = `화면 구조를 복사했어요 (${text.length}자). 대화창에 붙여 넣어 주세요.`;
    } catch (e) {
      msg.textContent = `복사하지 못했어요: ${e.message}`;
    }
  });
})();

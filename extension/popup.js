// 표시 방식이 "배경만"이면 하트 모양 선택은 쓸 일이 없으므로 흐리게
function updateStyleSection(mode) {
  document.getElementById("style").classList.toggle("off", mode === "bg");
}

// ---------- 켜기/끄기: 끄면 표시·기록·가져오기·이동이 모두 멈춤 ----------
const enabledBox = document.getElementById("enabled");
function showPower(on) {
  enabledBox.checked = on;
  document.body.classList.toggle("disabled", !on);
  document.getElementById("powerText").textContent = on ? "켜짐" : "꺼짐";
  document.getElementById("powerSub").textContent = on ? "좋아요한 글을 표시하고 기록 중" : "표시·기록 모두 멈춤";
}
enabledBox.addEventListener("change", () => {
  chrome.storage.local.set({ enabled: enabledBox.checked });
  showPower(enabledBox.checked);
  setTimeout(() => { refresh(); refreshJump(); }, 300);
});

// ---------- 새로고침해도 보던 위치 유지 (기본 켜짐) ----------
const keepBox = document.getElementById("keep");
keepBox.addEventListener("change", () => chrome.storage.local.set({ keepScroll: keepBox.checked }));

// ---------- 게시글 좋아요 / 댓글 좋아요 표시를 따로 켜고 끔 (기록은 계속) ----------
const showBoxes = [["showArticle", "showArticleLikes", "게시글"], ["showComment", "showCommentLikes", "댓글"]];
function updateShow() {
  showBoxes.forEach(([id, , name]) => {
    document.getElementById(id + "Text").textContent = `${name} ${document.getElementById(id).checked ? "켜짐" : "꺼짐"}`;
  });
  // 둘 다 끄면 표시 방식은 쓸 일이 없으므로 흐리게
  document.getElementById("look").classList.toggle("off", !showBoxes.some(([id]) => document.getElementById(id).checked));
}
showBoxes.forEach(([id, key]) => {
  const box = document.getElementById(id);
  box.addEventListener("change", () => {
    chrome.storage.local.set({ [key]: box.checked });
    updateShow();
  });
});

function countText(r) {
  const comments = Object.values(r.likedComments || {}).reduce((n, rec) => n + (rec.ids || []).length, 0);
  return `저장된 좋아요: 게시글 ${Object.keys(r.likedArticles || {}).length}개 · 댓글 ${comments}개`;
}

// ---------- 크리에이터 모드 댓글 (다른 주소라 켤 때만 권한을 물어봄, 등록은 background.js) ----------
const COMMENT_ORIGIN = { origins: ["https://m.cafe.naver.com/*"] };
const creatorBox = document.getElementById("creatorComments");
function creatorMsg(text) {
  const el = document.getElementById("creatorCommentsMsg");
  el.textContent = text;
  el.hidden = !text;
}
if (chrome.permissions) {
  chrome.permissions.contains(COMMENT_ORIGIN, (on) => { creatorBox.checked = on; });
  creatorBox.addEventListener("change", () => {
    if (creatorBox.checked) {
      chrome.permissions.request(COMMENT_ORIGIN, (ok) => {
        void chrome.runtime.lastError;
        creatorBox.checked = !!ok;
        creatorMsg(ok ? "켰어요. 크리에이터 모드 탭을 새로고침해 주세요." : "권한을 허용해야 켤 수 있어요.");
      });
    } else {
      chrome.permissions.remove(COMMENT_ORIGIN, (ok) => {
        void chrome.runtime.lastError;
        creatorBox.checked = !ok;
        creatorMsg(ok ? "껐어요. 저장된 기록은 그대로 있어요." : "");
      });
    }
  });
}

chrome.storage.local.get(["displayMode", "heartStyle", "likedArticles", "likedComments", "enabled", "keepScroll", "showArticleLikes", "showCommentLikes"], (r) => {
  showBoxes.forEach(([id, key]) => { document.getElementById(id).checked = r[key] !== false; });
  updateShow();
  showPower(r.enabled !== false);
  keepBox.checked = r.keepScroll !== false;
  const mode = r.displayMode || "bg";
  const style = r.heartStyle || "text";
  document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;
  document.querySelector(`input[name="heartStyle"][value="${style}"]`).checked = true;
  updateStyleSection(mode);
  document.getElementById("count").textContent = countText(r);
});

document.querySelectorAll('input[name="mode"]').forEach((input) => {
  input.addEventListener("change", () => {
    chrome.storage.local.set({ displayMode: input.value });
    updateStyleSection(input.value);
  });
});

document.querySelectorAll('input[name="heartStyle"]').forEach((input) => {
  input.addEventListener("change", () => {
    chrome.storage.local.set({ heartStyle: input.value });
  });
});

// ---------- 좋아요한 글 가져오기 (지금 탭의 카페 화면과 주고받음) ----------
function ask(action, extra, cb, type = "ncl-import") {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs && tabs[0];
    if (!tab) return cb(null);
    chrome.tabs.sendMessage(tab.id, { type, action, ...extra }, (res) => {
      void chrome.runtime.lastError; // 카페 화면이 아니면 대답이 없음
      cb(res || null);
    });
  });
}

const imsg = document.getElementById("imsg");
const ibtns = document.getElementById("ibtns");
let poll = 0;

function buttons(list, box = ibtns) {
  box.textContent = "";
  list.forEach(([label, fn, primary]) => {
    const b = document.createElement("button");
    b.textContent = label;
    if (primary) b.className = "primary";
    b.addEventListener("click", fn);
    box.appendChild(b);
  });
}

function start(mode) {
  ask("start", { mode }, () => refresh());
}

function updateCount() {
  chrome.storage.local.get(["likedArticles", "likedComments"], (r) => {
    document.getElementById("count").textContent = countText(r);
  });
}

let wasCrawling = false;
let missed = 0;
function refresh() {
  ask("status", {}, (res) => {
    clearTimeout(poll);
    updateCount();
    // 가져오는 중에 페이지가 새로 로드되면 잠깐 대답이 없음 → 조금 기다렸다가 다시 물어봄
    if (!res && wasCrawling && missed < 20) {
      missed++;
      imsg.textContent = "다음 페이지를 불러오는 중…";
      poll = setTimeout(refresh, 500);
      return;
    }
    missed = 0;
    wasCrawling = !!(res && res.crawling);
    if (!res) {
      imsg.innerHTML = "<b>나의 활동 → 좋아요한 글</b>에서 열어 주세요.";
      buttons([]);
      return;
    }
    const s = res.status || {};
    if (res.crawling) {
      const pg = s.totalPages ? `${s.pages} / ${s.totalPages}페이지` : `${s.pages}페이지`;
      imsg.textContent = `가져오는 중… ${pg} (새로 ${s.added}개)\n창을 닫아도 계속돼요. 카페를 벗어나면 멈춰요.`;
      buttons([["중지", () => ask("stop", {}, () => setTimeout(refresh, 300))]]);
      poll = setTimeout(refresh, 500);
      return;
    }
    let head = "";
    if (s.state === "done") head = s.added ? `새로 ${s.added}개를 가져왔어요. (${s.pages}페이지)\n` : `새로 가져올 글이 없어요. (${s.pages}페이지)\n`;
    else if (s.state === "empty") head = "목록이 다 뜬 뒤 다시 눌러 주세요.\n";
    else if (s.state === "stopped" || s.state === "interrupted")
      head = `${s.state === "stopped" ? "중지했어요" : "중간에 멈췄어요"}. 새로 ${s.added}개 (${s.pages}페이지)\n`;
    if (!res.onLikedTab) {
      imsg.textContent = head || "좋아요한 글 화면에서 열어 주세요.";
      buttons([]);
      return;
    }
    if (res.complete) {
      const d = new Date(res.completeAt);
      imsg.textContent = head || `${d.getMonth() + 1}월 ${d.getDate()}일에 모두 가져왔어요.`;
      buttons([["새 좋아요만 확인", () => start("new"), true], ["전부 다시", () => start("full")]]);
    } else {
      imsg.textContent = head || "설치 전 좋아요까지 모두 가져와요.";
      buttons([["좋아요한 글 모두 가져오기", () => start("full"), true]]);
    }
  });
}

// ---------- 최근 좋아요한 글로 이동 (지금 탭의 게시판 목록과 주고받음) ----------
const jmsg = document.getElementById("jmsg");
const jbtns = document.getElementById("jbtns");
let jpoll = 0;
let wasJumping = false;
let jmissed = 0;
const askJump = (action, cb) => ask(action, {}, cb, "ncl-jump");

function refreshJump() {
  askJump("status", (res) => {
    clearTimeout(jpoll);
    // 페이지가 새로 로드되는 중에는 잠깐 대답이 없음
    if (!res && wasJumping && jmissed < 20) {
      jmissed++;
      jmsg.textContent = "다음 페이지를 불러오는 중…";
      jpoll = setTimeout(refreshJump, 500);
      return;
    }
    jmissed = 0;
    wasJumping = !!(res && res.jumping);
    if (!res) {
      jmsg.textContent = "게시판 목록에서 열면 쓸 수 있어요.";
      buttons([], jbtns);
      return;
    }
    const s = res.status || {};
    if (res.jumping) {
      jmsg.textContent = `찾는 중… ${s.pages || 0}페이지 (창을 닫아도 계속)`;
      buttons([["중지", () => askJump("stop", () => setTimeout(refreshJump, 300))]], jbtns);
      jpoll = setTimeout(refreshJump, 500);
      return;
    }
    const msgs = {
      done: `${s.page}페이지로 이동했어요.`,
      notfound: "이 게시판엔 좋아요한 글이 없어요.",
      toofar: `${s.pages}페이지까지 없었어요.`,
      nolikes: "이 카페의 좋아요 기록이 없어요.",
      empty: "목록이 다 뜬 뒤 다시 눌러 주세요.",
      stopped: "중지했어요.",
      interrupted: "중간에 멈췄어요. 다시 눌러 주세요."
    };
    jmsg.textContent = msgs[s.state] || "이 게시판의 최근 좋아요 글 페이지로 가요.";
    buttons([["최근 좋아요한 글로 이동", () => askJump("start", () => setTimeout(refreshJump, 200)), true]], jbtns);
  });
}

refresh();
refreshJump();

// ---------- 진단 기록 (진단용 테스트 빌드에서만 보임) ----------
const DIAG_BUILD = false;
if (DIAG_BUILD) {
  document.getElementById("diag").style.display = "block";
  const dmsg = document.getElementById("dmsg");
  document.getElementById("dcopy").addEventListener("click", () => {
    ask("get", {}, (res) => {
      const text = res && res.lines && res.lines.length ? res.lines.join("\n") : "";
      if (!text) { dmsg.textContent = "기록이 없어요. 카페 탭에서 다시 열어 주세요."; return; }
      navigator.clipboard.writeText(text).then(
        () => { dmsg.textContent = `${res.lines.length}줄을 복사했어요. 대화창에 붙여 넣어 주세요.`; },
        () => { dmsg.textContent = "복사하지 못했어요."; });
    }, "ncl-diag");
  });
  // 기록 보기: 최근 기록을 팝업 안에 펼침 (★ 표시 줄이 이상한 경우), 최신이 위로
  const dlog = document.getElementById("dlog");
  document.getElementById("dview").addEventListener("click", () => {
    ask("get", {}, (res) => {
      const lines = (res && res.lines) || [];
      dlog.style.display = "block";
      dlog.textContent = lines.length ? lines.slice(-80).reverse().join("\n") : "기록이 없어요. 카페 탭에서 다시 열어 주세요.";
      const stars = lines.filter((l) => l.includes("★")).length;
      dmsg.textContent = `기록 ${lines.length}줄 (이상한 경우 ★ ${stars}개). 최신이 위에 있어요.`;
    }, "ncl-diag");
  });
  document.getElementById("dclear").addEventListener("click", () => {
    ask("clear", {}, () => { dmsg.textContent = "지웠어요. 이제 문제를 다시 일으켜 보세요."; dlog.textContent = ""; dlog.style.display = "none"; }, "ncl-diag");
  });
}

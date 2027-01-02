// 크리에이터 모드의 댓글 칸은 다른 주소(m.cafe.naver.com)의 안쪽 화면이라 권한이 따로 필요함.
// 팝업에서 "크리에이터 모드 댓글도 표시"를 켠 사람에게만 권한을 받고, 그때만 content.js를 그 화면에 넣음
const COMMENT_ORIGIN = { origins: ["https://m.cafe.naver.com/*"] };
const SCRIPT_ID = "creator-comments";

// 한 번에 하나씩만 처리 (설치·권한 변경 신호가 겹쳐 와도 두 번 등록하지 않도록)
let queue = Promise.resolve();
function syncCommentScript() {
  queue = queue.then(async () => {
    const allowed = await chrome.permissions.contains(COMMENT_ORIGIN);
    const now = await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] });
    if (allowed && !now.length) {
      await chrome.scripting.registerContentScripts([{
        id: SCRIPT_ID,
        matches: ["https://m.cafe.naver.com/ca-fe/embed/*"],
        js: ["content.js"],
        css: ["style.css"],
        allFrames: true,
        runAt: "document_start"
      }]);
    } else if (!allowed && now.length) {
      await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] });
    }
  }).catch((e) => console.warn("댓글 칸 연결 실패", e));
  return queue;
}

chrome.permissions.onAdded.addListener(syncCommentScript);
chrome.permissions.onRemoved.addListener(syncCommentScript);
// 확장이 업데이트되면 등록이 지워지므로 다시 등록
chrome.runtime.onInstalled.addListener(syncCommentScript);
chrome.runtime.onStartup.addListener(syncCommentScript);

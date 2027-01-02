// 테스트용 빌드에만 들어감: 확장을 설치·새로고침하거나 다시 켠 뒤, 이미 열려 있던 카페 탭에도 바로 연결함
// (Chrome은 원래 탭을 새로고침해야 확장 스크립트를 넣어 줌)
const CAFE_TAB = /^https:\/\/cafe\.naver\.com\//;

function tabAnswers(tabId) {
  return new Promise((ok) => chrome.tabs.sendMessage(tabId, { type: "ncl-diag", action: "get" }, (r) => {
    void chrome.runtime.lastError;
    ok(!!r);
  }));
}

async function connectTab(tab) {
  if (!tab || !CAFE_TAB.test(tab.url || "")) return "카페 탭 아님";
  if (await tabAnswers(tab.id)) return "이미 연결됨";
  const target = { tabId: tab.id, allFrames: true };
  await chrome.scripting.insertCSS({ target, files: ["style.css"] });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", files: ["creator.js"] });
  await chrome.scripting.executeScript({ target, files: ["content.js"] });
  return (await tabAnswers(tab.id)) ? "새로 연결함" : "연결 실패";
}

if (typeof document === "undefined") {
  // 백그라운드: 설치·업데이트·새로고침 직후
  const connectAll = async () => {
    for (const tab of await chrome.tabs.query({ url: "https://cafe.naver.com/*" })) {
      await connectTab(tab).catch((e) => chrome.storage.local.set({ testConnectError: String(e && e.message) }));
    }
  };
  let once = null;
  const start = () => (once = once || connectAll());
  chrome.runtime.onInstalled.addListener(start);
  chrome.runtime.onStartup.addListener(start);
  start(); // ↻ 직후 백그라운드가 다시 뜰 때
} else {
  // 팝업을 열었을 때도 확인 (꺼져 있다가 켜진 경우)
  window.nclConnect = chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => connectTab(tab)).catch((e) => "연결 오류: " + e.message).then((state) => {
    if (state === "새로 연결함") {
      document.getElementById("dmsg").textContent = "이 탭에 확장이 없어서 지금 연결했어요. 표시가 나오는지 봐 주세요.";
      setTimeout(() => { refresh(); refreshJump(); }, 300);
    } else if (/실패|오류/.test(state)) document.getElementById("dmsg").textContent = state + " — 카페 탭을 새로고침해 주세요.";
    return state;
  });
}

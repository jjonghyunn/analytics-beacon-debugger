// page-relay.js
// 2026-12-21  Jonghyun Park w/ Claude
//
// 확장 쪽(ISOLATED world)에서 실행. page-hook.js 가 복사한 본문을 background.js 로 전달한다.

(function () {
  "use strict";
  const EVENT_NAME = "aa-beacon-debugger"; // page-hook.js 와 같은 값

  window.addEventListener(EVENT_NAME, (event) => {
    try {
      const { url, body, ts } = JSON.parse(event.detail);
      chrome.runtime.sendMessage({ type: "page-beacon", url, body, ts }).catch(() => {});
    } catch {
      // 확장을 새로고침한 뒤 남은 옛 페이지에서는 전달할 수 없다 (페이지 새로고침 필요)
    }
  });
})();

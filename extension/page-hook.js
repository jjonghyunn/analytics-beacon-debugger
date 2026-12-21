// page-hook.js
// 2026-12-21  Jonghyun Park w/ Claude
//
// 페이지(MAIN world)에서 실행. sendBeacon 이 Blob 으로 보내는 본문을 복사해 page-relay.js 에 넘긴다.
// Chrome 은 Blob 본문을 webRequest 에 주지 않아(requestBody.error), 이 콜은 여기서만 읽을 수 있다.
// 사용자가 options.html 에서 추가한 도메인에만 들어간다. 원래 호출과 반환값은 바꾸지 않는다.

(function () {
  "use strict";
  // ════ 설정 ════
  const COLLECT_PATH_RE = /\/b\/ss\/|\/ee\/|\/v1\/(collect|interact)|\/g\/collect/; // background.js 와 같은 값
  const MAX_TEXT = 64 * 1024; // sendBeacon 전송 한도(64KB)보다 큰 Blob 은 기억하지 않는다

  // ════ 내부 사용 ════
  const EVENT_NAME = "aa-beacon-debugger"; // page-relay.js 와 같은 값
  const original = Navigator.prototype.sendBeacon;
  if (typeof original !== "function") return;

  // blob.text() 는 비동기라 페이지가 넘어가는 순간의 콜은 읽기 전에 사라진다.
  // 문자열 하나로 만든 작은 Blob 은 만들 때 원문을 기억해 두고 바로 넘긴다 (Blob 이 사라지면 함께 지워짐).
  const texts = new WeakMap();
  const NativeBlob = window.Blob;
  const HookedBlob = new Proxy(NativeBlob, {
    construct(target, args, newTarget) {
      const blob = Reflect.construct(target, args, newTarget === HookedBlob ? target : newTarget);
      const parts = args[0];
      if (Array.isArray(parts) && parts.length === 1 && typeof parts[0] === "string" && parts[0].length <= MAX_TEXT) texts.set(blob, parts[0]);
      return blob;
    },
  });
  NativeBlob.prototype.constructor = HookedBlob;
  window.Blob = HookedBlob;

  function copy(url, blob) {
    const full = new URL(url, document.baseURI).href;
    if (!COLLECT_PATH_RE.test(full.split("?")[0])) return;
    const ts = Date.now();
    const send = (body) => window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: JSON.stringify({ url: full, body, ts }) }));
    const text = texts.get(blob);
    if (text !== undefined) send(text);
    else blob.text().then(send).catch(() => {});
  }

  Navigator.prototype.sendBeacon = new Proxy(original, {
    apply(target, self, args) {
      const sent = Reflect.apply(target, self, args);
      try {
        if (sent && args[1] instanceof Blob) copy(args[0], args[1]);
      } catch {
        // 디버거 오류가 페이지 동작에 영향을 주지 않게 한다
      }
      return sent;
    },
  });
})();

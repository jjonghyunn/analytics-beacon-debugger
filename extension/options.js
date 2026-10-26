// options.js
// 2026-10-26  Jonghyun Park w/ Claude
//
// 자체 수집 서버 도메인에 대한 호스트 권한을 추가·제거한다 (manifest optional_host_permissions).
// 권한이 생기면 background.js 의 webRequest 가 그 도메인 요청도 받는다. 회사·사이트별 도메인을
// 코드에 박지 않기 위한 장치다.

(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const required = new Set((chrome.runtime.getManifest().host_permissions || []).map(String));

  // "smetrics.example.com" / "https://x.com/path" / "*.example.com" → "*://host/*"
  function toOrigin(line) {
    let s = line.trim();
    if (!s) return "";
    s = s.replace(/^[a-z*]+:\/\//i, "").split("/")[0];
    if (!/^(\*\.)?[a-z0-9.-]+$/i.test(s)) return "";
    return `*://${s.toLowerCase()}/*`;
  }

  function msg(text) {
    $("msg").textContent = text;
  }

  function render() {
    chrome.permissions.getAll((p) => {
      const list = $("granted");
      list.textContent = "";
      const extra = (p.origins || []).filter((o) => !required.has(o));
      if (!extra.length) {
        const li = document.createElement("li");
        li.textContent = "없음";
        list.appendChild(li);
        return;
      }
      for (const o of extra) {
        const li = document.createElement("li");
        const code = document.createElement("code");
        code.textContent = o;
        const btn = document.createElement("button");
        btn.textContent = "제거";
        btn.addEventListener("click", () => chrome.permissions.remove({ origins: [o] }, render));
        li.append(code, btn);
        list.appendChild(li);
      }
    });
  }

  $("add").addEventListener("click", () => {
    const lines = $("hosts").value.split(/\r?\n/).filter((s) => s.trim());
    const origins = lines.map(toOrigin).filter(Boolean);
    const bad = lines.length - origins.length;
    if (!origins.length) {
      msg("도메인 형식을 확인하세요 (예: smetrics.example.com)");
      return;
    }
    chrome.permissions.request({ origins }, (ok) => {
      msg(ok ? `${origins.length}개 추가됨${bad ? ` (형식 오류 ${bad}개 제외)` : ""}` : "권한 요청이 거부되었습니다");
      if (ok) $("hosts").value = "";
      render();
    });
  });

  render();
})();

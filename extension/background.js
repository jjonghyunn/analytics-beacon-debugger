// background.js
// 2026-10-26  Jonghyun Park w/ Claude
//
// webRequest 로 수집 요청(Adobe / GA4)을 "나가는 순간" 기록한다 (body 포함).
// DevTools 의 onRequestFinished 는 요청이 끝나야 알려 주기 때문에, 클릭 직후 다른 사이트로
// 이동하면 그 클릭 콜이 늦게 오거나 빠진다. 이 경로가 그 빈틈을 메운다. 페이지 주입은 없다.
//
// 감시 범위 = 확장이 호스트 권한을 가진 도메인. 기본은 manifest host_permissions(Adobe·GA 공용 도메인)이고,
// 자체 수집 서버(CNAME)는 options.html 에서 사용자가 권한을 추가한다. 권한이 없는 도메인 요청은
// Chrome 이 이 리스너로 보내지 않으므로 URL 필터는 <all_urls> 로 둔다.

"use strict";

// ════ 설정 ════
// 수집 엔드포인트 경로만 통과 (identity·Target 등 다른 콜은 버린다)
const COLLECT_PATH_RE = /\/b\/ss\/|\/ee\/|\/v1\/(collect|interact)|\/g\/collect/;
const MAX_PER_TAB = 3000; // DevTools 를 열기 전까지 탭별로 보관할 최대 건수

// ════ 내부 사용 ════
const buffers = new Map(); // tabId → raw[]
const ports = new Map(); // tabId → Set<Port>

function decodeBody(rb) {
  if (!rb) return "";
  if (rb.formData) {
    const parts = [];
    for (const [k, vals] of Object.entries(rb.formData)) {
      for (const v of vals) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
    }
    return parts.join("&");
  }
  if (Array.isArray(rb.raw)) {
    const dec = new TextDecoder("utf-8");
    return rb.raw.map((r) => (r.bytes ? dec.decode(r.bytes) : "")).join("");
  }
  return "";
}

chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId < 0 || !COLLECT_PATH_RE.test(d.url.split("?")[0])) return;
    const raw = { url: d.url, method: d.method, body: decodeBody(d.requestBody), ts: Math.round(d.timeStamp), via: "webRequest" };
    let buf = buffers.get(d.tabId);
    if (!buf) buffers.set(d.tabId, (buf = []));
    buf.push(raw);
    if (buf.length > MAX_PER_TAB) buf.splice(0, buf.length - MAX_PER_TAB);
    for (const port of ports.get(d.tabId) || []) port.postMessage({ type: "raw", raw });
  },
  { urls: ["<all_urls>"] },
  ["requestBody"]
);

// devtools.js 가 "aa-<tabId>" 이름으로 연결한다
chrome.runtime.onConnect.addListener((port) => {
  const m = /^aa-(\d+)$/.exec(port.name);
  if (!m) return;
  const tabId = Number(m[1]);
  if (!ports.has(tabId)) ports.set(tabId, new Set());
  ports.get(tabId).add(port);
  port.postMessage({ type: "backlog", raws: buffers.get(tabId) || [] });
  port.onMessage.addListener((msg) => {
    if (msg && msg.type === "clear") buffers.delete(tabId);
  });
  port.onDisconnect.addListener(() => {
    const set = ports.get(tabId);
    if (set) set.delete(port);
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  buffers.delete(tabId);
  ports.delete(tabId);
});

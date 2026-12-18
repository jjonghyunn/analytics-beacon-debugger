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
const PREFIX = "beacon:";
const historyByKey = new Map(); // 저장 순서대로 유지. 키 하나당 요청 하나
const counts = new Map();
const session = chrome.storage.session;
const ports = new Map(); // tabId → Set<Port>

function remember(key, entry) {
  historyByKey.set(key, entry);
  counts.set(entry.tabId, (counts.get(entry.tabId) || 0) + 1);
}

async function restore() {
  if (!session) return;
  const entries = Object.entries(await session.get(null))
    .filter(([key]) => key.startsWith(PREFIX))
    .sort((a, b) => a[1].raw.ts - b[1].raw.ts);
  for (const [key, entry] of entries) remember(key, entry);
}

function warn() {
  console.warn("Beacon Debugger: 세션 기록을 갱신하지 못했습니다.");
}

// 시작 시 복원, 기록, 연결, 삭제가 서로 앞지르지 않게 처리한다.
let pending = restore().catch(warn);
function enqueue(task) {
  pending = pending.then(task).catch(warn);
  return pending;
}

async function removeEntries(keys) {
  if (!keys.length) return;
  for (const key of keys) {
    const { tabId } = historyByKey.get(key);
    historyByKey.delete(key);
    const count = counts.get(tabId) - 1;
    if (count) counts.set(tabId, count);
    else counts.delete(tabId);
  }
  if (session) await session.remove(keys);
}

function clearTab(tabId) {
  return enqueue(() => removeEntries([...historyByKey]
    .filter(([, entry]) => entry.tabId === tabId).map(([key]) => key)));
}

async function record(tabId, raw) {
  const key = PREFIX + raw.id;
  const entry = { tabId, raw };
  for (const port of ports.get(tabId) || []) {
    try { port.postMessage({ type: "raw", raw }); }
    catch { ports.get(tabId)?.delete(port); }
  }
  // 대형 요청은 실시간으로만 전달해 기존 기록을 보호한다.
  if (session && JSON.stringify(entry).length * 2 > session.QUOTA_BYTES / 2) return;
  remember(key, entry);
  if (counts.get(tabId) > MAX_PER_TAB) {
    for (const [oldKey, old] of historyByKey) {
      if (old.tabId === tabId) {
        await removeEntries([oldKey]);
        break;
      }
    }
  }
  if (!session) return;
  while (true) {
    try {
      await session.set({ [key]: entry });
      return;
    } catch (error) {
      if (!/quota/i.test(error.message) || historyByKey.size <= 1) throw error;
      // 세션 한도는 모든 탭이 공유한다. 오래된 요청부터 공간을 확보한다.
      const batch = Math.ceil((historyByKey.size - 1) / 10);
      await removeEntries([...historyByKey.keys()].slice(0, batch));
    }
  }
}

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
    raw.id = crypto.randomUUID();
    enqueue(() => record(d.tabId, raw));
  },
  { urls: ["<all_urls>"] },
  ["requestBody"]
);

// devtools.js 가 "aa-<tabId>" 이름으로 연결한다
chrome.runtime.onConnect.addListener((port) => {
  const m = /^aa-(\d+)$/.exec(port.name);
  if (!m) return;
  const tabId = Number(m[1]);
  let disconnected = false;
  enqueue(() => {
    if (disconnected) return;
    const raws = [];
    for (const entry of historyByKey.values()) {
      if (entry.tabId === tabId) raws.push(entry.raw);
    }
    port.postMessage({ type: "backlog", raws });
    if (!ports.has(tabId)) ports.set(tabId, new Set());
    ports.get(tabId).add(port);
  });
  port.onMessage.addListener((msg) => {
    if (msg?.type === "clear") clearTab(tabId);
  });
  port.onDisconnect.addListener(() => {
    disconnected = true;
    const set = ports.get(tabId);
    set?.delete(port);
    if (!set?.size) ports.delete(tabId);
  });
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (msg?.type !== "clear" || !Number.isInteger(msg.tabId)) return;
  clearTab(msg.tabId).then(() => respond({ type: "cleared" }));
  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTab(tabId);
  ports.delete(tabId);
});

// devtools.js
// 2026-10-26  Jonghyun Park w/ Claude
//
// 개발자도구가 열려 있는 동안 항상 살아 있는 페이지.
// 패널 탭을 아직 안 열었어도 수집 요청(Adobe / GA4)을 여기서 모아 두고, 패널이 열리면 넘겨준다.

(function () {
  "use strict";

  // ════ 설정 ════
  const PANEL_TITLE = "Beacon Debugger";
  const PANEL_ICON = "icons/icon16.png";
  const MAX_BUFFER = 3000; // 패널을 열기 전까지 모아 둘 최대 요청 수
  const SAME_REQUEST_WINDOW_MS = 30000; // background(webRequest)·DevTools 양쪽으로 들어온 같은 요청을 합치는 시간 범위

  // ════ 내부 사용 ════
  let patterns = AAParser.DEFAULT_PATTERNS.slice();
  const buffer = [];
  const listeners = new Set();
  const navListeners = new Set();
  const seen = new Map(); // url+body → ts
  const tabId = chrome.devtools.inspectedWindow.tabId;
  let port = null;
  let clearedAt = 0;
  const received = new Set(); // 재연결 시 이미 전달된 webRequest 제외

  chrome.storage.local.get({ patterns: null }, (s) => {
    if (Array.isArray(s.patterns) && s.patterns.length) patterns = s.patterns;
  });
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.patterns && Array.isArray(changes.patterns.newValue)) patterns = changes.patterns.newValue;
  });

  function toRaw(entry) {
    const req = entry.request || {};
    let body = req.postData && typeof req.postData.text === "string" ? req.postData.text : "";
    // text 가 비어 있고 params 만 있는 form 전송 대비
    if (!body && req.postData && Array.isArray(req.postData.params)) {
      body = req.postData.params.map((p) => `${encodeURIComponent(p.name)}=${encodeURIComponent(p.value || "")}`).join("&");
    }
    const ts = Date.parse(entry.startedDateTime) || Date.now();
    return { url: req.url, method: req.method, body, ts };
  }

  // 두 경로(webRequest / DevTools)로 같은 요청이 오면 먼저 온 것만 쓴다
  function push(raw) {
    if (raw.ts < clearedAt) return;
    if (raw.id) {
      if (received.has(raw.id)) return;
      received.add(raw.id);
      if (received.size > MAX_BUFFER) received.delete(received.values().next().value);
    }
    const key = `${raw.url}\n${raw.body}`;
    const prev = seen.get(key);
    if (prev !== undefined && Math.abs(raw.ts - prev) < SAME_REQUEST_WINDOW_MS) return;
    seen.set(key, raw.ts);
    if (seen.size > 5000) seen.clear();
    buffer.push(raw);
    if (buffer.length > MAX_BUFFER) buffer.splice(0, buffer.length - MAX_BUFFER);
    for (const fn of listeners) fn(raw);
  }

  function accept(entry) {
    const url = entry && entry.request && entry.request.url;
    if (!url || !(AAParser.isKnownEndpoint(url) || AAParser.matchesPatterns(url, patterns))) return;
    push(toRaw(entry));
  }

  // background.js 연결 — 서비스 워커가 잠들어 끊기면 다시 붙는다
  function connect() {
    try {
      port = chrome.runtime.connect({ name: `aa-${tabId}` });
    } catch (e) {
      port = null;
      return;
    }
    port.onMessage.addListener((msg) => {
      if (msg.type === "backlog") msg.raws.forEach(push);
      else if (msg.type === "raw") push(msg.raw);
    });
    port.onDisconnect.addListener(() => {
      port = null;
      setTimeout(connect, 1000);
    });
  }
  connect();

  chrome.devtools.network.onRequestFinished.addListener(accept);
  chrome.devtools.network.onNavigated.addListener((url) => {
    for (const fn of navListeners) fn(url);
  });

  // ─── 링크 이동 지연 (옵션, 기본 꺼짐) ───
  // 클릭 직후 페이지가 넘어가면서 수집 콜이 발사되기도 전에 끊기는 사이트용.
  // 켜져 있을 때만, 개발자도구로 보고 있는 이 탭에 넣는다 (상시 주입 아님).
  // Navigation API 의 navigate 이벤트로 "페이지를 떠나는 이동" 자체를 잡아 늦춘다 →
  // <a href> 클릭뿐 아니라 스크립트 이동(location.href = …)도 대상이 된다.
  // 같은 문서 안 이동(SPA·#해시), 뒤로/앞으로, 폼 POST, 다운로드는 건드리지 않는다.
  let linkDelay = 0;
  let delayStatus = "";
  const delayListeners = new Set();
  function delayScript(ms) {
    return `(function (ms) {
      window.__aaDbgDelayMs = ms;
      if (window.__aaDbgDelayInstalled) return "updated";
      if (!window.navigation) return "unsupported";
      window.__aaDbgDelayInstalled = true;
      navigation.addEventListener("navigate", function (e) {
        var d = window.__aaDbgDelayMs | 0;
        if (!d || window.__aaDbgPassing) return;
        if (e.navigationType !== "push" && e.navigationType !== "replace") return;
        if (!e.cancelable || e.destination.sameDocument || e.hashChange || e.formData || e.downloadRequest !== null) return;
        var url = e.destination.url;
        var replace = e.navigationType === "replace";
        e.preventDefault();
        console.info("[Beacon Debugger] 링크 지연 " + d + "ms → " + url);
        setTimeout(function () {
          window.__aaDbgPassing = true;
          if (replace) location.replace(url);
          else location.assign(url);
        }, d);
      });
      return "installed";
    })(${Number(ms) || 0});`;
  }
  function applyLinkDelay() {
    chrome.devtools.inspectedWindow.eval(delayScript(linkDelay), (result, exc) => {
      delayStatus = exc ? "error" : String(result || "");
      for (const fn of delayListeners) fn(delayStatus);
    });
  }
  chrome.storage.local.get({ settings: null }, (s) => {
    linkDelay = (s.settings && s.settings.linkDelay) || 0;
    if (linkDelay) applyLinkDelay();
  });
  chrome.storage.onChanged.addListener((changes) => {
    if (!changes.settings || !changes.settings.newValue) return;
    const next = changes.settings.newValue.linkDelay || 0;
    if (next === linkDelay) return;
    linkDelay = next;
    applyLinkDelay(); // 0 이면 이미 넣어 둔 리스너가 아무것도 안 하게 된다
  });
  chrome.devtools.network.onNavigated.addListener(() => {
    if (linkDelay) applyLinkDelay(); // 새 페이지에 다시 넣는다
  });

  // 패널 창에 넘겨 줄 연결 객체
  const bridge = {
    getBuffer: () => buffer.slice(),
    clearBuffer: () => {
      buffer.length = 0;
      seen.clear();
      received.clear();
      clearedAt = Date.now();
      try {
        if (port) {
          port.postMessage({ type: "clear" });
          return;
        }
      } catch {
        // 포트가 끊기고 재연결되기 전에도 워커에 삭제 요청을 보낸다.
      }
      chrome.runtime.sendMessage({ type: "clear", tabId }).catch(() => {
        console.warn("Beacon Debugger: 세션 기록 삭제 요청에 실패했습니다.");
      });
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    onDelayStatus(fn) {
      delayListeners.add(fn);
      return () => delayListeners.delete(fn);
    },
    onNavigated(fn) {
      navListeners.add(fn);
      return () => navListeners.delete(fn);
    },
  };

  chrome.devtools.panels.create(PANEL_TITLE, PANEL_ICON, "panel.html", (panel) => {
    let attached = false;
    panel.onShown.addListener((win) => {
      if (attached || typeof win.__aaAttach !== "function") return;
      attached = true;
      win.__aaAttach(bridge);
    });
  });
})();

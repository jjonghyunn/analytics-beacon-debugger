// panel.js
// 2026-10-26  Jonghyun Park w/ Claude
//
// DevTools 패널 UI: 목록 / 상세 / 필터 / 설정 / CSV Export.
// 요청 수집은 devtools.js 가 하고, 패널이 처음 열릴 때 __aaAttach(bridge) 로 연결된다.

(function () {
  "use strict";
  const P = AAParser;

  // ════ 설정 ════
  const MAX_HITS = 3000; // 목록 최대 보관 건수 (넘으면 오래된 것부터 버림)
  const DEFAULT_SETTINGS = {
    fontSize: 12,
    theme: "light",
    autoClear: false,
    showOther: true,
    collectGA: true, // GA4 이벤트도 수집 (끄면 Adobe 콜만)
    highlight: ["Event Type", "Page Name", "Event Name"],
    hidden: [],
    patterns: P.DEFAULT_PATTERNS.slice(),
    colWidths: { type: 64, action: 220, page: 320, varval: 180, time: 110 },
    listRatio: 55,
    kvKeyWidth: 0, // 상세 표 Key 칼럼 너비(px). 0 = 기본(34%)
    linkDelay: 0, // 링크 이동 지연(ms). 0 = 끔. 실제 주입은 devtools.js 가 한다
  };
  const THEMES = [
    ["light", "Light"],
    ["dark", "Dark"],
    ["ocean", "Ocean"],
    ["forest", "Forest"],
    ["sunset", "Sunset"],
    ["contrast", "High Contrast"],
  ];
  const DETAIL_SECTIONS = [
    ["general", "General"],
    ["props", "Props"],
    ["evars", "eVars"],
    ["events", "Events"],
    ["products", "Products"],
    ["contextData", "Context Data"],
    ["params", "Event Params"],
    ["userProps", "User Properties"],
    ["other", "Other"],
  ];
  // 목록 TYPE 배지
  const BADGES = {
    "PAGE VIEW": ["PV", "pv"],
    "LINK CLICK": ["ACT", "act"],
    EVENT: ["EV", "ev"],
  };

  // ════ 내부 사용 ════
  const $ = (id) => document.getElementById(id);
  let settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  let hits = [];
  let seq = 0;
  let paused = false;
  let activeId = null;
  let selected = new Set();
  let lastClickedId = null;
  const recentKeys = new Map(); // semanticKey → ts (dual-fire dedupe)
  const collapsed = new Set();
  let bridge = null;
  let renderQueued = false;
  let ctxTarget = null;
  let selectedValueCell = null;
  let delayToastPending = false;

  // ─── 저장소 ───
  function loadSettings(cb) {
    chrome.storage.local.get({ settings: null }, (s) => {
      if (s.settings) settings = Object.assign({}, settings, s.settings, { colWidths: Object.assign({}, settings.colWidths, s.settings.colWidths || {}) });
      cb();
    });
  }
  function saveSettings() {
    chrome.storage.local.set({ settings, patterns: settings.patterns });
  }

  function applyLook() {
    document.documentElement.setAttribute("data-theme", settings.theme);
    document.documentElement.style.setProperty("--font-size", `${settings.fontSize}px`);
    $("listPane").style.flexBasis = `${settings.listRatio}%`;
    applyKvWidth();
    $("linkDelay").value = String(settings.linkDelay || 0);
    $("linkDelay").closest(".delay").classList.toggle("on", settings.linkDelay > 0);
  }
  function applyKvWidth() {
    const w = settings.kvKeyWidth;
    if (w > 0) document.documentElement.style.setProperty("--kv-key-w", `${w}px`);
    else document.documentElement.style.removeProperty("--kv-key-w");
  }

  // ─── 수집 ───
  function ingest(raw) {
    if (paused) return;
    let added = false;
    for (const hit of P.parseRequest(raw)) {
      if (hit.source === "GA4" && !settings.collectGA) continue;
      const key = P.semanticKey(hit);
      const prev = recentKeys.get(key);
      recentKeys.set(key, hit.ts);
      if (prev !== undefined && Math.abs(hit.ts - prev) < P.DEDUPE_WINDOW_MS) continue;
      hit.id = ++seq;
      // 늦게 도착한 요청도 요청 시각 자리에 끼워 넣는다
      if (hits.length && hits[hits.length - 1].ts > hit.ts) {
        let i = hits.length;
        while (i > 0 && hits[i - 1].ts > hit.ts) i--;
        hits.splice(i, 0, hit);
      } else hits.push(hit);
      added = true;
    }
    if (hits.length > MAX_HITS) hits.splice(0, hits.length - MAX_HITS);
    if (recentKeys.size > 500) recentKeys.clear();
    if (added) queueRender();
  }

  function clearAll() {
    hits = [];
    selected.clear();
    activeId = null;
    recentKeys.clear();
    if (bridge) bridge.clearBuffer();
    renderList();
    renderDetail();
  }

  // ─── 필터 ───
  function currentVar() {
    const v = $("varFilter").value.trim();
    return v ? P.normalizeVarName(v) : "";
  }
  function visibleHits() {
    const v = currentVar();
    const q = $("pageSearch").value.trim().toLowerCase();
    const t = $("typeFilter").value;
    const src = $("srcFilter").value;
    return hits.filter((h) => {
      if (t && h.type !== t) return false;
      if (src && (src === "GA4") !== (h.source === "GA4")) return false;
      if (q && !(h.pageName.toLowerCase().includes(q) || h.action.toLowerCase().includes(q))) return false;
      if (v && P.getVar(h, v) === undefined) return false;
      return true;
    });
  }

  // ─── 목록 렌더 ───
  function columns() {
    const cols = [
      ["type", "TYPE"],
      ["action", "ACTION"],
      ["page", "PAGE NAME"],
    ];
    const v = currentVar();
    if (v) cols.push(["varval", v]);
    cols.push(["time", "TIME"]);
    return cols;
  }

  function renderHead() {
    const row = $("headRow");
    row.textContent = "";
    for (const [key, label] of columns()) {
      const th = document.createElement("th");
      th.textContent = label;
      th.style.width = `${settings.colWidths[key] || 150}px`;
      th.dataset.col = key;
      const rz = document.createElement("span");
      rz.className = "resizer";
      rz.addEventListener("mousedown", (e) => startColResize(e, th, key));
      th.appendChild(rz);
      row.appendChild(th);
    }
  }

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => {
      renderQueued = false;
      renderList();
    });
  }

  function renderList() {
    renderHead();
    const body = $("hitBody");
    const list = visibleHits();
    const v = currentVar();
    const frag = document.createDocumentFragment();
    for (const h of list) {
      const tr = document.createElement("tr");
      tr.dataset.id = h.id;
      if (selected.has(h.id)) tr.classList.add("sel");
      if (h.id === activeId) tr.classList.add("active");
      const [label, cls] = BADGES[h.type] || BADGES["PAGE VIEW"];
      const badge = document.createElement("span");
      badge.className = `badge ${cls}${h.source === "GA4" ? " ga" : ""}`;
      badge.textContent = label;
      badge.title = h.source;
      addCell(tr, badge);
      addCell(tr, h.action);
      addCell(tr, h.pageName);
      if (v) addCell(tr, P.getVar(h, v) ?? "", "varval");
      addCell(tr, P.formatTime(h.ts));
      frag.appendChild(tr);
    }
    const listPane = $("listPane");
    const atBottom = listPane.scrollTop + listPane.clientHeight >= listPane.scrollHeight - 4;
    body.textContent = "";
    body.appendChild(frag);
    if (atBottom) listPane.scrollTop = listPane.scrollHeight;
    $("empty").classList.toggle("hidden", hits.length > 0);
    const selTxt = selected.size > 1 ? ` · 선택 ${selected.size}` : "";
    $("count").textContent = list.length === hits.length ? `${hits.length}건${selTxt}` : `${list.length} / ${hits.length}건${selTxt}`;
  }

  function addCell(tr, content, cls) {
    const td = document.createElement("td");
    if (cls) td.className = cls;
    if (content instanceof Node) td.appendChild(content);
    else {
      td.textContent = content;
      td.title = content;
    }
    tr.appendChild(td);
  }

  function startColResize(e, th, key) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = th.offsetWidth;
    const move = (ev) => {
      const w = Math.max(40, startW + ev.clientX - startX);
      th.style.width = `${w}px`;
      settings.colWidths[key] = w;
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      saveSettings();
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }

  // 목록 클릭: 일반 = 단일 선택, Ctrl = 토글, Shift = 범위
  function onRowClick(e) {
    const tr = e.target.closest("tr[data-id]");
    if (!tr) return;
    const id = Number(tr.dataset.id);
    if (e.shiftKey && lastClickedId !== null) {
      const ids = visibleHits().map((h) => h.id);
      const a = ids.indexOf(lastClickedId);
      const b = ids.indexOf(id);
      if (a >= 0 && b >= 0) {
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) selected.add(ids[i]);
      }
    } else if (e.ctrlKey || e.metaKey) {
      if (selected.has(id)) selected.delete(id);
      else selected.add(id);
      lastClickedId = id;
    } else {
      selected = new Set([id]);
      lastClickedId = id;
    }
    activeId = id;
    renderList();
    renderDetail();
  }

  // ─── 상세 렌더 ───
  const lc = (s) => String(s).toLowerCase();
  function inList(list, key) {
    const k = lc(key);
    return list.some((x) => {
      const n = lc(P.normalizeVarName(x));
      return n === k;
    });
  }

  function renderDetail() {
    const box = $("detail");
    box.textContent = "";
    selectedValueCell = null;
    const hit = hits.find((h) => h.id === activeId);
    if (!hit) {
      const p = document.createElement("div");
      p.className = "placeholder";
      p.textContent = "왼쪽 목록에서 요청을 선택하면 상세 내용이 표시됩니다.";
      box.appendChild(p);
      return;
    }
    const head = document.createElement("div");
    head.className = "detail-head";
    const title = document.createElement("span");
    title.className = "title";
    title.textContent = `${hit.type} · ${P.formatTime(hit.ts)}`;
    const src = document.createElement("span");
    src.className = "muted";
    src.textContent = hit.source;
    const sp = document.createElement("span");
    sp.className = "spacer";
    const btn = document.createElement("button");
    btn.textContent = "Payload 보기";
    btn.addEventListener("click", () => showPayload(hit));
    head.append(title, src, sp, btn);
    box.appendChild(head);

    for (const [key, label] of DETAIL_SECTIONS) {
      if (key === "other" && !settings.showOther) continue;
      const rows = (hit[key] || []).filter(([k]) => !inList(settings.hidden, k));
      if (!rows.length) continue;
      const sec = document.createElement("div");
      sec.className = "section" + (collapsed.has(key) ? " collapsed" : "");
      const h3 = document.createElement("h3");
      h3.textContent = `${label} `;
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = `(${rows.length})`;
      h3.appendChild(n);
      h3.addEventListener("click", () => {
        if (collapsed.has(key)) collapsed.delete(key);
        else collapsed.add(key);
        sec.classList.toggle("collapsed");
      });
      const table = document.createElement("table");
      table.className = "kv";
      for (const [k, v] of rows) {
        const tr = document.createElement("tr");
        if (inList(settings.highlight, k)) tr.classList.add("hl");
        const tk = document.createElement("td");
        tk.className = "k";
        tk.textContent = key === "contextData" ? `contextData.${k}` : k;
        const tv = document.createElement("td");
        tv.className = "v";
        tv.textContent = key === "events" && v === "" ? "(set)" : v;
        tr.dataset.key = k;
        tr.dataset.value = tv.textContent;
        tr.append(tk, tv);
        table.appendChild(tr);
      }
      sec.append(h3, table);
      box.appendChild(sec);
    }
  }

  // Key 칼럼 오른쪽 경계(6px)를 잡으면 드래그로 너비 조절, 더블클릭은 기본값으로
  function onDetailMouseDown(e) {
    const td = e.target.closest("td.k");
    if (!td || e.button !== 0) return;
    const rect = td.getBoundingClientRect();
    if (e.clientX < rect.right - 6) return;
    e.preventDefault();
    const startX = e.clientX;
    const startW = rect.width;
    const maxW = $("detail").clientWidth - 80;
    document.body.classList.add("resizing");
    const move = (ev) => {
      settings.kvKeyWidth = Math.round(Math.min(maxW, Math.max(60, startW + ev.clientX - startX)));
      applyKvWidth();
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      document.body.classList.remove("resizing");
      saveSettings();
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }
  function onDetailDblClick(e) {
    const td = e.target.closest("td.k");
    if (!td || e.clientX < td.getBoundingClientRect().right - 6) return;
    settings.kvKeyWidth = 0;
    applyKvWidth();
    saveSettings();
  }

  function onDetailClick(e) {
    const td = e.target.closest("td.v");
    if (!td) return;
    if (selectedValueCell) selectedValueCell.classList.remove("sel");
    selectedValueCell = td;
    td.classList.add("sel");
  }

  // ─── 우클릭 메뉴 ───
  function onDetailContext(e) {
    const tr = e.target.closest("tr[data-key]");
    if (!tr) return;
    e.preventDefault();
    ctxTarget = { key: tr.dataset.key, value: tr.dataset.value };
    const m = $("ctxMenu");
    m.querySelector('[data-act="highlight"]').textContent = inList(settings.highlight, ctxTarget.key) ? "Highlight 해제" : "Highlight";
    m.classList.remove("hidden");
    const x = Math.min(e.clientX, window.innerWidth - m.offsetWidth - 4);
    const y = Math.min(e.clientY, window.innerHeight - m.offsetHeight - 4);
    m.style.left = `${x}px`;
    m.style.top = `${y}px`;
  }

  function onCtxAction(e) {
    const act = e.target.dataset.act;
    if (!act || !ctxTarget) return;
    const { key, value } = ctxTarget;
    if (act === "copy") copyText(value);
    else if (act === "copyKey") copyText(`${key} = ${value}`);
    else if (act === "highlight") {
      if (inList(settings.highlight, key)) settings.highlight = settings.highlight.filter((x) => lc(P.normalizeVarName(x)) !== lc(key));
      else settings.highlight.push(key);
      saveSettings();
      renderDetail();
    } else if (act === "hide") {
      settings.hidden.push(key);
      saveSettings();
      renderDetail();
      toast(`${key} 숨김 (설정에서 해제)`);
    }
    hideCtx();
  }
  function hideCtx() {
    $("ctxMenu").classList.add("hidden");
    ctxTarget = null;
  }

  // ─── 복사 / 토스트 ───
  // DevTools 패널에서는 navigator.clipboard 가 포커스 문제로 실패할 수 있어 execCommand 를 쓴다
  function copyText(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    ta.remove();
    toast(ok ? "복사됨" : "복사 실패");
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("show"), 1400);
  }

  // ─── Payload 모달 ───
  function showPayload(hit) {
    let body = hit.raw.body;
    try {
      body = JSON.stringify(JSON.parse(body), null, 2);
    } catch (e) {
      /* form / 빈 body 는 그대로 */
    }
    $("payloadText").textContent = `${hit.raw.method} ${hit.raw.url}${body ? "\n\n" + body : ""}`;
    $("payloadModal").classList.remove("hidden");
  }

  // ─── 설정 모달 ───
  function openSettings() {
    $("setFont").value = settings.fontSize;
    $("setTheme").value = settings.theme;
    $("setAutoClear").checked = settings.autoClear;
    $("setShowOther").checked = settings.showOther;
    $("setCollectGA").checked = settings.collectGA;
    $("setHighlight").value = settings.highlight.join("\n");
    $("setHidden").value = settings.hidden.join("\n");
    $("setPatterns").value = settings.patterns.join("\n");
    $("settingsModal").classList.remove("hidden");
  }
  const lines = (id) =>
    $(id)
      .value.split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  function saveSettingsFromModal() {
    const f = Number($("setFont").value);
    settings.fontSize = f >= 10 && f <= 18 ? f : DEFAULT_SETTINGS.fontSize;
    settings.theme = $("setTheme").value;
    settings.autoClear = $("setAutoClear").checked;
    settings.showOther = $("setShowOther").checked;
    settings.collectGA = $("setCollectGA").checked;
    settings.highlight = lines("setHighlight");
    settings.hidden = lines("setHidden");
    const pats = lines("setPatterns");
    settings.patterns = pats.length ? pats : P.DEFAULT_PATTERNS.slice();
    saveSettings();
    applyLook();
    $("settingsModal").classList.add("hidden");
    renderList();
    renderDetail();
    toast("설정 저장됨");
  }
  function resetSettingsModal() {
    $("setFont").value = DEFAULT_SETTINGS.fontSize;
    $("setTheme").value = DEFAULT_SETTINGS.theme;
    $("setAutoClear").checked = DEFAULT_SETTINGS.autoClear;
    $("setShowOther").checked = DEFAULT_SETTINGS.showOther;
    $("setCollectGA").checked = DEFAULT_SETTINGS.collectGA;
    $("setHighlight").value = DEFAULT_SETTINGS.highlight.join("\n");
    $("setHidden").value = "";
    $("setPatterns").value = P.DEFAULT_PATTERNS.join("\n");
  }

  // ─── Export ───
  function exportCsv() {
    const list = selected.size > 1 ? hits.filter((h) => selected.has(h.id)) : visibleHits();
    if (!list.length) {
      toast("내보낼 데이터가 없습니다");
      return;
    }
    const csv = P.toCsv(list, { showOther: settings.showOther });
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const name = `beacon_debugger_${String(d.getFullYear()).slice(2)}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}.csv`;
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`${list.length}건 내보냄`);
  }

  // ─── 목록/상세 분할 크기 ───
  function startSplitResize(e) {
    e.preventDefault();
    const total = $("split").clientWidth;
    const move = (ev) => {
      const r = Math.min(85, Math.max(20, (ev.clientX / total) * 100));
      settings.listRatio = Math.round(r);
      $("listPane").style.flexBasis = `${settings.listRatio}%`;
    };
    const up = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", up);
      saveSettings();
    };
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", up);
  }

  // ─── 연결 ───
  window.__aaAttach = function (b) {
    bridge = b;
    for (const raw of b.getBuffer()) ingest(raw);
    b.subscribe(ingest);
    // 링크 지연을 켜거나 끌 때만 결과를 알린다 (페이지 이동마다 재주입 알림은 생략)
    b.onDelayStatus((status) => {
      if (!delayToastPending) return;
      delayToastPending = false;
      if (status === "unsupported") toast("이 브라우저는 링크 지연(Navigation API)을 지원하지 않습니다");
      else if (status === "error") toast("링크 지연 적용 실패 — 페이지를 새로고침 후 다시 시도");
      else toast(settings.linkDelay ? `링크 지연 ${settings.linkDelay}ms 적용됨 (Console 에 지연 로그 표시)` : "링크 지연 꺼짐");
    });
    b.onNavigated(() => {
      if (settings.autoClear && !paused) clearAll();
    });
    renderList();
  };

  function bindUi() {
    for (const [v, label] of THEMES) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = label;
      $("setTheme").appendChild(o);
    }
    $("btnPause").addEventListener("click", () => {
      paused = !paused;
      $("btnPause").textContent = paused ? "재개" : "일시정지";
      $("btnPause").classList.toggle("on", paused);
      toast(paused ? "수집 일시정지" : "수집 재개");
    });
    $("btnClear").addEventListener("click", clearAll);
    $("btnExport").addEventListener("click", exportCsv);
    $("btnSettings").addEventListener("click", openSettings);
    for (const id of ["varFilter", "pageSearch"]) $(id).addEventListener("input", () => renderList());
    for (const id of ["typeFilter", "srcFilter"]) $(id).addEventListener("change", () => renderList());
    $("openOptions").addEventListener("click", () => {
      if (chrome.runtime.openOptionsPage) chrome.runtime.openOptionsPage();
      else window.open(chrome.runtime.getURL("options.html"));
    });
    $("linkDelay").addEventListener("change", () => {
      settings.linkDelay = Number($("linkDelay").value) || 0;
      delayToastPending = true;
      saveSettings();
      applyLook();
    });
    $("hitBody").addEventListener("click", onRowClick);
    $("detail").addEventListener("click", onDetailClick);
    $("detail").addEventListener("mousedown", onDetailMouseDown);
    $("detail").addEventListener("dblclick", onDetailDblClick);
    $("detail").addEventListener("contextmenu", onDetailContext);
    $("ctxMenu").addEventListener("click", onCtxAction);
    document.addEventListener("click", (e) => {
      if (!e.target.closest("#ctxMenu")) hideCtx();
    });
    $("divider").addEventListener("mousedown", startSplitResize);
    $("setSave").addEventListener("click", saveSettingsFromModal);
    $("setCancel").addEventListener("click", () => $("settingsModal").classList.add("hidden"));
    $("setReset").addEventListener("click", resetSettingsModal);
    $("payloadClose").addEventListener("click", () => $("payloadModal").classList.add("hidden"));
    $("payloadCopy").addEventListener("click", () => {
      copyText($("payloadText").textContent);
    });
    for (const id of ["settingsModal", "payloadModal"]) {
      $(id).addEventListener("click", (e) => {
        if (e.target.id === id) $(id).classList.add("hidden");
      });
    }
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        $("settingsModal").classList.add("hidden");
        $("payloadModal").classList.add("hidden");
        hideCtx();
        return;
      }
      // 상세의 값 셀을 클릭한 뒤 Ctrl+C → 그 값만 복사 (텍스트를 드래그 선택했으면 기본 동작)
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || "");
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selectedValueCell && !typing && !String(window.getSelection())) {
        e.preventDefault();
        copyText(selectedValueCell.textContent);
      }
    });
  }

  bindUi();
  loadSettings(() => {
    applyLook();
    renderList();
    renderDetail();
  });
})();

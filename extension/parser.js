// parser.js
// 2026-10-26  Jonghyun Park w/ Claude
//
// 수집 요청(Adobe Legacy AppMeasurement / AEP Web SDK / GA4) → hit 객체 변환.
// DOM·chrome API 에 의존하지 않는 순수 함수만 둔다 (node 테스트: spec/parser.spec.js).

(function (root) {
  "use strict";

  // ════ 설정 ════
  // 수집 대상 URL 패턴 (부분 문자열). 설정 화면에서 바꿀 수 있고, 이 값은 기본값이다.
  // 아래 KNOWN_ENDPOINT_RE 경로는 패턴과 상관없이 항상 수집한다 — 패턴은 그 밖의 수집 서버용.
  const DEFAULT_PATTERNS = [
    "/b/ss/",
    "/ee/",
    "/v1/collect",
    "/v1/interact",
    "/g/collect",
    "omtrdc.net",
    "2o7.net",
    "adobedc.net",
    "smetrics.",
    "google-analytics.com",
    "analytics.google.com",
  ];
  // 이 시간(ms) 안에 같은 내용의 hit 가 다시 오면 dual-fire 로 보고 1건으로 친다
  const DEDUPE_WINDOW_MS = 1000;

  // ════ 내부 사용 ════
  // 엔드포인트 경로 (Legacy AA / AEP / GA4)
  const LEGACY_PATH_RE = /\/b\/ss\//;
  const AEP_PATH_RE = /\/ee\/|\/v1\/(collect|interact)/;
  const GA4_PATH_RE = /\/g\/collect/;
  const KNOWN_ENDPOINT_RE = /\/b\/ss\/|\/ee\/|\/v1\/(collect|interact)|\/g\/collect/;

  // GA4 파라미터 → 표시 이름 (General 섹션). 표에 없는 것은 Other 로 간다
  const GA4_GENERAL = {
    en: "Event Name",
    tid: "Measurement ID",
    dt: "Page Title",
    dl: "Page URL",
    dr: "Referrer",
    cid: "Client ID",
    uid: "User ID",
    sid: "Session ID",
    sct: "Session Count",
    seg: "Session Engaged",
    _et: "Engagement Time (ms)",
    cu: "Currency Code",
    gtm: "GTM Container Hash",
    gcs: "Consent State",
    _dbg: "Debug Mode",
  };
  const GA4_OTHER = {
    v: "Protocol Version",
    _p: "Page Load ID",
    _s: "Hit Sequence",
    ul: "Language",
    sr: "Screen Resolution",
    _fv: "First Visit",
    _ss: "Session Start",
    _nsi: "New Session ID",
    _ee: "Enhanced Measurement",
    gcd: "Consent Default",
    npa: "Non-Personalized Ads",
    dma: "DMA Flag",
    frm: "In iFrame",
    uaa: "UA-CH Architecture",
    uab: "UA-CH Bitness",
    uafvl: "UA-CH Full Version List",
    uamb: "UA-CH Mobile",
    uam: "UA-CH Model",
    uap: "UA-CH Platform",
    uapv: "UA-CH Platform Version",
    uaw: "UA-CH WOW64",
  };
  // GA4 items(pr1, pr2 …) 안의 2글자 키 → 이름
  const GA4_ITEM_KEYS = {
    id: "ID",
    nm: "Name",
    br: "Brand",
    ca: "Category",
    c2: "Category 2",
    c3: "Category 3",
    c4: "Category 4",
    c5: "Category 5",
    va: "Variant",
    pr: "Price",
    qt: "Quantity",
    cp: "Coupon",
    ds: "Discount",
    af: "Affiliation",
    lp: "Index",
    ln: "List Name",
    li: "List ID",
  };

  // Legacy 쿼리 파라미터 → 표시 이름 (General 섹션)
  const LEGACY_GENERAL = {
    pageName: "Page Name",
    gn: "Page Name",
    g: "Page URL",
    r: "Referrer",
    ch: "Channel",
    pev2: "Link Name",
    pe: "Link Type",
    pev1: "Link URL",
    aid: "Legacy Visitor ID",
    vid: "Custom Visitor ID",
    mid: "Marketing Cloud Visitor ID",
    cc: "Currency Code",
    ce: "Character Set",
    server: "Server",
    pageType: "Page Type",
    purchaseID: "Purchase ID",
    xact: "Transaction ID",
    state: "State",
    zip: "Zip",
    v0: "Campaign",
  };
  // Legacy 쿼리 파라미터 → 표시 이름 (Other 섹션)
  const LEGACY_OTHER = {
    s: "Screen Resolution",
    c: "Screen Color Depth",
    j: "JavaScript Version",
    v: "JavaScript Enabled",
    k: "Cookies Enabled",
    je: "Java Enabled",
    bw: "Browser Width",
    bh: "Browser Height",
    t: "Local Time",
    ts: "Timestamp",
    AQB: "Request Start",
    AQE: "Request End",
    ndh: "Image Request",
    fid: "Fallback Visitor ID",
    mcorgid: "Marketing Cloud Org ID",
    aamlh: "Audience Manager Location Hint",
    aamb: "Audience Manager Blob",
    lrt: "Link Response Time",
    cl: "Cookie Lifetime",
    p: "Plugins",
    pf: "Platform Flag",
    sdid: "Supplemental Data ID",
  };
  const LINK_TYPES = { lnk_o: "Custom Link", lnk_d: "Download Link", lnk_e: "Exit Link" };
  // AEP commerce 객체 → AA 이벤트 이름
  const COMMERCE_EVENTS = {
    productViews: "prodView",
    productListAdds: "scAdd",
    productListRemovals: "scRemove",
    productListOpens: "scOpen",
    productListViews: "scView",
    checkouts: "scCheckout",
    purchases: "purchase",
  };

  // ─── 유틸 ───
  function isObj(x) {
    return x !== null && typeof x === "object" && !Array.isArray(x);
  }

  function safeDecode(s) {
    try {
      return decodeURIComponent(String(s).replace(/\+/g, " "));
    } catch (e) {
      return String(s);
    }
  }

  // "a=1&b=2" → [[a,1],[b,2]] (순서 유지, 중복 키 유지)
  function parseQueryPairs(qs) {
    const out = [];
    if (!qs) return out;
    for (const part of String(qs).split("&")) {
      if (!part) continue;
      const i = part.indexOf("=");
      const k = safeDecode(i < 0 ? part : part.slice(0, i));
      const v = i < 0 ? "" : safeDecode(part.slice(i + 1));
      out.push([k, v]);
    }
    return out;
  }

  function splitUrl(url) {
    const s = String(url || "");
    const q = s.indexOf("?");
    const base = q < 0 ? s : s.slice(0, q);
    const query = q < 0 ? "" : s.slice(q + 1).split("#")[0];
    let host = "";
    let path = base;
    const m = base.match(/^[a-z]+:\/\/([^/]+)(\/.*)?$/i);
    if (m) {
      host = m[1];
      path = m[2] || "/";
    }
    return { base, host, path, query };
  }

  function matchesPatterns(url, patterns) {
    const u = String(url || "");
    return (patterns || DEFAULT_PATTERNS).some((p) => p && u.indexOf(p) >= 0);
  }

  // 알려진 수집 엔드포인트 경로인가 (수집 서버 도메인과 무관)
  function isKnownEndpoint(url) {
    return KNOWN_ENDPOINT_RE.test(splitUrl(url).path);
  }

  // prop/eVar/event/list 의 숫자 순 정렬
  function varSort(a, b) {
    const ra = String(a[0]).match(/^(\D*)(\d+)$/);
    const rb = String(b[0]).match(/^(\D*)(\d+)$/);
    if (ra && rb && ra[1] === rb[1]) return Number(ra[2]) - Number(rb[2]);
    return String(a[0]).localeCompare(String(b[0]));
  }

  // "event1,event5=2,prodView,event7:serial" → [[event1,""],[event5,"2"],...]
  function parseEventList(str) {
    const out = [];
    for (const raw of String(str || "").split(",")) {
      const e = raw.trim();
      if (!e) continue;
      const eq = e.indexOf("=");
      out.push(eq < 0 ? [e, ""] : [e.slice(0, eq), e.slice(eq + 1)]);
    }
    return out;
  }

  // "cat;name;qty;price;events;evars,..." → [["Product 1", "cat;name;..."], ["Product 1 Name", "name"], ...]
  function parseProducts(str) {
    const out = [];
    const items = String(str || "").split(",").filter((s) => s.trim());
    items.forEach((item, idx) => {
      const n = idx + 1;
      const f = item.split(";");
      out.push([`Product ${n}`, item]);
      if (f[1]) out.push([`Product ${n} Name`, f[1]]);
      if (f[0]) out.push([`Product ${n} Category`, f[0]]);
      if (f[2]) out.push([`Product ${n} Quantity`, f[2]]);
      if (f[3]) out.push([`Product ${n} Price`, f[3]]);
      if (f[4]) out.push([`Product ${n} Events`, f[4]]);
      if (f[5]) out.push([`Product ${n} eVars`, f[5]]);
    });
    return out;
  }

  // 중첩 객체 → [["a.b.c", v], ...]
  function flatten(obj, prefix, out) {
    out = out || [];
    if (Array.isArray(obj)) {
      obj.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
    } else if (isObj(obj)) {
      for (const k of Object.keys(obj)) flatten(obj[k], prefix ? `${prefix}.${k}` : k, out);
    } else if (obj !== undefined && obj !== null && obj !== "") {
      out.push([prefix, String(obj)]);
    }
    return out;
  }

  // 사용자 입력 변수명 정규화: p7 → prop7, v41 → eVar41, e96 → event96,
  // GA4 ep.link_text / epn.value / up.tier → 접두어를 뗀 파라미터 이름, en → Event Name
  function normalizeVarName(name) {
    const s = String(name || "").trim();
    let m;
    if ((m = s.match(/^(?:ep|epn|up|upn)\.(.+)$/i))) return m[1];
    if (/^en$/i.test(s)) return "Event Name";
    if ((m = s.match(/^(?:p|prop|c)(\d+)$/i))) return `prop${m[1]}`;
    if ((m = s.match(/^(?:v|evar)(\d+)$/i))) return `eVar${m[1]}`;
    if ((m = s.match(/^(?:e|event)(\d+)$/i))) return `event${m[1]}`;
    if ((m = s.match(/^(?:l|list)(\d+)$/i))) return `List Var ${m[1]}`;
    if ((m = s.match(/^(?:h|hier)(\d+)$/i))) return `Hierarchy ${m[1]}`;
    return s;
  }

  function newHit(source) {
    return {
      id: "",
      ts: 0,
      source,
      type: "PAGE VIEW",
      action: "",
      pageName: "",
      general: [],
      props: [],
      evars: [],
      events: [],
      products: [],
      contextData: [],
      params: [], // GA4 이벤트 파라미터 (ep.* / epn.*)
      userProps: [], // GA4 사용자 속성 (up.* / upn.*)
      other: [],
      raw: null,
    };
  }

  function finalizeHit(hit, raw, extraGeneral) {
    hit.ts = raw.ts || Date.now();
    hit.raw = { url: raw.url, method: raw.method || "GET", body: raw.body || "" };
    hit.props.sort(varSort);
    hit.evars.sort(varSort);
    // events 는 발사된 순서 그대로 둔다 (serialization·순서 확인용)
    const g = [
      ["Timestamp", formatTime(hit.ts, true)],
      ["Source", hit.source],
      ["Event Type", hit.type],
    ];
    const known = new Set(g.map((x) => x[0]));
    for (const [k, v] of extraGeneral) {
      if (v === undefined || v === null || v === "" || known.has(k)) continue;
      known.add(k);
      g.push([k, String(v)]);
    }
    hit.general = g;
    return hit;
  }

  // ─── Legacy AppMeasurement (/b/ss/) ───
  function parseLegacy(raw) {
    const u = splitUrl(raw.url);
    const pairs = parseQueryPairs(u.query);
    // US 사이트처럼 POST form-urlencoded 로 보내는 경우 body 를 합친다
    const body = raw.body || "";
    if (body && !/^\s*[{[]/.test(body)) pairs.push(...parseQueryPairs(body));

    const hit = newHit("Legacy AA");
    const gen = {};
    const ctxStack = [];

    for (const [k, v] of pairs) {
      // contextData: c. ... .c 사이 키는 접두어 스택으로 조립
      if (/^[^.]+\.$/.test(k) && k !== ".") {
        ctxStack.push(k.slice(0, -1));
        continue;
      }
      if (/^\.[^.]+$/.test(k)) {
        ctxStack.pop();
        continue;
      }
      if (ctxStack.length) {
        const key = ctxStack.slice(1).concat(k).join(".");
        hit.contextData.push([key, v]);
        continue;
      }
      let m;
      if ((m = k.match(/^v(\d+)$/)) && m[1] !== "0") hit.evars.push([`eVar${m[1]}`, v]);
      else if ((m = k.match(/^c(\d+)$/))) hit.props.push([`prop${m[1]}`, v]);
      else if ((m = k.match(/^l(\d+)$/))) hit.other.push([`List Var ${m[1]}`, v]);
      else if ((m = k.match(/^h(\d+)$/))) hit.other.push([`Hierarchy ${m[1]}`, v]);
      else if (k === "events") hit.events.push(...parseEventList(v));
      else if (k === "products") hit.products.push(...parseProducts(v));
      else if (LEGACY_GENERAL[k]) gen[LEGACY_GENERAL[k]] = k === "pe" ? LINK_TYPES[v] || v : v;
      else if (LEGACY_OTHER[k]) hit.other.push([LEGACY_OTHER[k], v]);
      else hit.other.push([k, v]);
    }

    const pe = pairs.find((p) => p[0] === "pe");
    if ((pe && /^lnk_/.test(pe[1])) || gen["Link Name"]) hit.type = "LINK CLICK";
    hit.pageName = gen["Page Name"] || "";
    hit.action = gen["Link Name"] || "";

    const rsMatch = u.path.match(/\/b\/ss\/([^/]+)\//);
    const jsMatch = u.path.match(/\/(JS-[^/]+)\//);
    return finalizeHit(hit, raw, [
      ["Page Name", gen["Page Name"]],
      ["Channel", gen["Channel"]],
      ["Page URL", gen["Page URL"]],
      ["Link Name", gen["Link Name"]],
      ["Link Type", gen["Link Type"]],
      ["Link URL", gen["Link URL"]],
      ["Legacy Visitor ID", gen["Legacy Visitor ID"]],
      ["Custom Visitor ID", gen["Custom Visitor ID"]],
      ["Marketing Cloud Visitor ID", gen["Marketing Cloud Visitor ID"]],
      ["Currency Code", gen["Currency Code"]],
      ["Character Set", gen["Character Set"]],
      ["JavaScript Version", jsMatch ? jsMatch[1] : ""],
      ["Report Suites", rsMatch ? rsMatch[1] : ""],
      ["Tracking Server", u.host],
      ["Campaign", gen["Campaign"]],
      ["Referrer", gen["Referrer"]],
      ["Server", gen["Server"]],
      ["Page Type", gen["Page Type"]],
      ["Purchase ID", gen["Purchase ID"]],
      ["Transaction ID", gen["Transaction ID"]],
      ["State", gen["State"]],
      ["Zip", gen["Zip"]],
      ["Method", raw.method],
    ]);
  }

  // ─── AEP Web SDK (/ee/, /v1/collect, /v1/interact) ───
  function readCustomDimensions(cd, hit) {
    if (!isObj(cd)) return;
    for (const [k, v] of Object.entries(cd.eVars || {})) hit.evars.push([k.replace(/^evar/i, "eVar"), String(v)]);
    for (const [k, v] of Object.entries(cd.props || {})) hit.props.push([k.replace(/^prop/i, "prop"), String(v)]);
    for (const [k, v] of Object.entries(cd.listProps || {})) {
      const vals = isObj(v) && Array.isArray(v.values) ? v.values.join(isObj(v) && v.delimiter ? v.delimiter : ",") : String(v);
      hit.props.push([k, vals]);
    }
    for (const [k, v] of Object.entries(cd.lists || {})) {
      const items = isObj(v) && Array.isArray(v.list) ? v.list.map((x) => (isObj(x) ? x.value : x)).join(",") : String(v);
      const m = k.match(/(\d+)$/);
      hit.other.push([m ? `List Var ${m[1]}` : k, items]);
    }
    for (const [k, v] of Object.entries(cd.hierarchies || {})) {
      const vals = isObj(v) && Array.isArray(v.values) ? v.values.join(",") : String(v);
      const m = k.match(/(\d+)$/);
      hit.other.push([m ? `Hierarchy ${m[1]}` : k, vals]);
    }
  }

  function readAepEvents(analytics, hit) {
    if (!isObj(analytics)) return;
    for (const [bucket, obj] of Object.entries(analytics)) {
      if (!/^event\d+to\d+$/.test(bucket) || !isObj(obj)) continue;
      for (const [name, ev] of Object.entries(obj)) {
        const val = isObj(ev) ? (ev.id ? `${ev.value ?? 1}:${ev.id}` : ev.value ?? "") : ev;
        hit.events.push([name, String(val)]);
      }
    }
  }

  // data.__adobe.analytics — AppMeasurement 와 같은 키 이름(eVar1, prop1, events …)을 그대로 쓴다
  function readAdobeAnalyticsData(a, hit, gen) {
    if (!isObj(a)) return;
    for (const [k, v] of Object.entries(a)) {
      let m;
      if ((m = k.match(/^eVar(\d+)$/i))) hit.evars.push([`eVar${m[1]}`, String(v)]);
      else if ((m = k.match(/^prop(\d+)$/i))) hit.props.push([`prop${m[1]}`, String(v)]);
      else if ((m = k.match(/^list(\d+)$/i))) hit.other.push([`List Var ${m[1]}`, String(v)]);
      else if ((m = k.match(/^hier(\d+)$/i))) hit.other.push([`Hierarchy ${m[1]}`, String(v)]);
      else if (k === "events") hit.events.push(...parseEventList(v));
      else if (k === "products") hit.products.push(...parseProducts(v));
      else if (k === "contextData" && isObj(v)) hit.contextData.push(...flatten(v, ""));
      else if (k === "pageName") gen.pageName = v;
      else if (k === "linkName") gen.linkName = v;
      else if (k === "linkType") gen.linkType = LINK_TYPES[v] || v;
      else if (k === "channel") gen.channel = v;
      else if (k === "pageURL") gen.pageURL = v;
      else if (k === "currencyCode") gen.currency = v;
      else if (k === "campaign") gen.campaign = v;
      else hit.other.push([`__adobe.analytics.${k}`, typeof v === "object" ? JSON.stringify(v) : String(v)]);
    }
  }

  function readCommerce(xdm, hit) {
    if (isObj(xdm.commerce)) {
      for (const [k, name] of Object.entries(COMMERCE_EVENTS)) {
        const ev = xdm.commerce[k];
        if (isObj(ev) && ev.value) hit.events.push([name, String(ev.value)]);
      }
      if (isObj(xdm.commerce.order)) {
        for (const [k, v] of flatten(xdm.commerce.order, "order")) hit.other.push([`commerce.${k}`, v]);
      }
    }
    if (Array.isArray(xdm.productListItems)) {
      xdm.productListItems.forEach((p, i) => {
        if (!isObj(p)) return;
        const n = i + 1;
        const sku = p.SKU || p.sku || p.name || "";
        hit.products.push([`Product ${n}`, String(sku)]);
        if (p.name && p.name !== sku) hit.products.push([`Product ${n} Name`, String(p.name)]);
        if (p.quantity !== undefined) hit.products.push([`Product ${n} Quantity`, String(p.quantity)]);
        if (p.priceTotal !== undefined) hit.products.push([`Product ${n} Price`, String(p.priceTotal)]);
        if (p.currencyCode) hit.products.push([`Product ${n} Currency`, String(p.currencyCode)]);
      });
    }
  }

  function aepIdentity(xdm, type) {
    const im = isObj(xdm.identityMap) ? xdm.identityMap[type] : null;
    return Array.isArray(im) && im[0] && im[0].id ? im[0].id : "";
  }

  function parseAep(raw) {
    let body;
    try {
      body = JSON.parse(raw.body || "");
    } catch (e) {
      return [];
    }
    if (!isObj(body)) return [];
    const u = splitUrl(raw.url);
    const events = Array.isArray(body.events) ? body.events : [];
    const metaRs =
      isObj(body.meta) &&
      isObj(body.meta.configOverrides) &&
      isObj(body.meta.configOverrides.com_adobe_analytics) &&
      Array.isArray(body.meta.configOverrides.com_adobe_analytics.reportSuites)
        ? body.meta.configOverrides.com_adobe_analytics.reportSuites
        : [];

    const hits = [];
    events.forEach((ev, idx) => {
      if (!isObj(ev)) return;
      const xdm = isObj(ev.xdm) ? ev.xdm : {};
      const data = isObj(ev.data) ? ev.data : {};
      const hit = newHit("AEP Web SDK");
      const gen = {};
      const analytics = isObj(xdm._experience) ? xdm._experience.analytics : null;

      if (isObj(analytics)) {
        readCustomDimensions(analytics.customDimensions, hit);
        readAepEvents(analytics, hit);
      }
      const adobeAA = isObj(data.__adobe) ? data.__adobe.analytics : null;
      readAdobeAnalyticsData(adobeAA, hit, gen);
      readCommerce(xdm, hit);

      const xdmRs = isObj(analytics) && Array.isArray(analytics.reportSuiteIds) ? analytics.reportSuiteIds : [];
      const reportSuites = Array.from(new Set([...metaRs, ...xdmRs]));

      // AA 로 실제 넘어가는 데이터가 있을 때만 유효 (identity sync / Target 전용 콜 제외)
      const hasAA =
        hit.evars.length || hit.props.length || hit.events.length || hit.products.length || reportSuites.length || (isObj(adobeAA) && Object.keys(adobeAA).length);
      if (!hasAA) return;

      const web = isObj(xdm.web) ? xdm.web : {};
      const wpd = isObj(web.webPageDetails) ? web.webPageDetails : {};
      const wi = isObj(web.webInteraction) ? web.webInteraction : {};
      const eventType = String(xdm.eventType || "");
      const isPageView = /pageviews/i.test(eventType) || (isObj(wpd.pageViews) && wpd.pageViews.value);
      const isLink = /linkclicks/i.test(eventType) || (!isPageView && (wi.name || gen.linkName));
      hit.type = isLink ? "LINK CLICK" : "PAGE VIEW";
      hit.pageName = gen.pageName || wpd.name || "";
      hit.action = gen.linkName || wi.name || "";

      // web / device / environment 등 나머지 xdm 은 Other 로 남긴다
      const skip = new Set(["_experience", "commerce", "productListItems", "identityMap"]);
      for (const [k, v] of Object.entries(xdm)) {
        if (skip.has(k)) continue;
        hit.other.push(...flatten(v, `xdm.${k}`));
      }
      for (const [k, v] of Object.entries(data)) {
        if (k === "__adobe") continue;
        hit.other.push(...flatten(v, `data.${k}`));
      }

      finalizeHit(hit, raw, [
        ["XDM Event Type", eventType],
        ["Page Name", hit.pageName],
        ["Channel", gen.channel || wpd.siteSection],
        ["Page URL", gen.pageURL || wpd.URL],
        ["Link Name", hit.action],
        ["Link Type", gen.linkType || wi.type],
        ["Link URL", wi.URL],
        ["Marketing Cloud Visitor ID", aepIdentity(xdm, "ECID")],
        ["Currency Code", gen.currency || (isObj(xdm.commerce) && isObj(xdm.commerce.order) ? xdm.commerce.order.currencyCode : "")],
        ["Campaign", gen.campaign],
        ["Report Suites", reportSuites.join(", ")],
        ["Tracking Server", u.host],
        ["Endpoint", u.path],
        ["Method", raw.method],
      ]);
      if (events.length > 1) hit.general.push(["Event Index", `${idx + 1} / ${events.length}`]);
      hits.push(hit);
    });
    return hits;
  }

  // ─── GA4 (/g/collect) ───
  // URL 쿼리 = 요청 공통 파라미터, POST body 의 줄 하나 = 이벤트 하나 (배치 전송).
  // 이벤트 줄의 값이 공통 값보다 우선한다. body 가 없으면 URL 자체가 이벤트 1건.
  function parseGa4Item(str, n, hit) {
    const fields = String(str).split("~");
    let label = "";
    const rows = [];
    for (const f of fields) {
      const key = f.slice(0, 2);
      const val = f.slice(2);
      if (!val) continue;
      if (/^k\d$/.test(key)) continue; // 커스텀 item 파라미터 키 — 아래 v<n> 과 짝지어 처리
      if (/^v\d$/.test(key)) {
        const k = fields.find((x) => x.slice(0, 2) === `k${key[1]}`);
        rows.push([`Product ${n} ${k ? k.slice(2) : key}`, val]);
        continue;
      }
      if (key === "id" || (key === "nm" && !label)) label = val;
      rows.push([`Product ${n} ${GA4_ITEM_KEYS[key] || key}`, val]);
    }
    hit.products.push([`Product ${n}`, label || str], ...rows);
  }

  function parseGa4Event(shared, own, raw, u, idx, total) {
    const merged = new Map(shared);
    for (const [k, v] of own) merged.set(k, v);

    const hit = newHit("GA4");
    const gen = {};
    for (const [k, v] of merged) {
      let m;
      if ((m = k.match(/^epn?\.(.+)$/))) hit.params.push([m[1], v]);
      else if ((m = k.match(/^upn?\.(.+)$/))) hit.userProps.push([m[1], v]);
      else if ((m = k.match(/^pr(\d+)$/))) parseGa4Item(v, Number(m[1]), hit);
      else if (GA4_GENERAL[k]) gen[GA4_GENERAL[k]] = v;
      else if (GA4_OTHER[k]) hit.other.push([GA4_OTHER[k], v]);
      else hit.other.push([k, v]);
    }
    hit.params.sort((a, b) => a[0].localeCompare(b[0]));
    hit.userProps.sort((a, b) => a[0].localeCompare(b[0]));

    const en = gen["Event Name"] || "";
    hit.type = en === "page_view" ? "PAGE VIEW" : "EVENT";
    hit.action = en === "page_view" ? "" : en;
    hit.pageName = gen["Page Title"] || gen["Page URL"] || "";

    finalizeHit(hit, raw, [
      ["Event Name", en],
      ["Measurement ID", gen["Measurement ID"]],
      ["Page Title", gen["Page Title"]],
      ["Page URL", gen["Page URL"]],
      ["Referrer", gen["Referrer"]],
      ["Client ID", gen["Client ID"]],
      ["User ID", gen["User ID"]],
      ["Session ID", gen["Session ID"]],
      ["Session Count", gen["Session Count"]],
      ["Session Engaged", gen["Session Engaged"]],
      ["Engagement Time (ms)", gen["Engagement Time (ms)"]],
      ["Currency Code", gen["Currency Code"]],
      ["Consent State", gen["Consent State"]],
      ["GTM Container Hash", gen["GTM Container Hash"]],
      ["Debug Mode", gen["Debug Mode"]],
      ["Tracking Server", u.host],
      ["Endpoint", u.path],
      ["Method", raw.method],
    ]);
    if (total > 1) hit.general.push(["Event Index", `${idx + 1} / ${total}`]);
    return hit;
  }

  function parseGa4(raw) {
    const u = splitUrl(raw.url);
    const shared = parseQueryPairs(u.query);
    const lines = String(raw.body || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!lines.length) return [parseGa4Event(shared, [], raw, u, 0, 1)];
    return lines.map((line, i) => parseGa4Event(shared, parseQueryPairs(line), raw, u, i, lines.length));
  }

  // raw = { url, method, body, ts } → hit 배열 (분석 데이터가 없으면 빈 배열)
  function parseRequest(raw) {
    if (!raw || !raw.url) return [];
    const path = splitUrl(raw.url).path;
    if (LEGACY_PATH_RE.test(path)) return [parseLegacy(raw)];
    if (AEP_PATH_RE.test(path)) return parseAep(raw);
    if (GA4_PATH_RE.test(path)) return parseGa4(raw);
    return [];
  }

  // dual-fire 판정용 키
  function semanticKey(hit) {
    const u = splitUrl(hit.raw.url);
    const ev = hit.events.map((e) => e[0]).join(",");
    // Legacy 경로 끝의 cache-buster(/s12345…)는 요청마다 달라 제외
    const path = u.path.replace(/\/s\d+$/, "");
    // GA4 는 경로가 같아도 측정 ID 가 다르면 다른 속성으로 간 별개 hit 다
    const tid = (hit.general.find((g) => g[0] === "Measurement ID") || [])[1] || "";
    return [u.host + path, tid, hit.type, hit.pageName, hit.action, ev].join("|");
  }

  // 모든 섹션에서 변수 값 찾기 (대소문자 무시)
  const SECTIONS = ["general", "props", "evars", "events", "products", "contextData", "params", "userProps", "other"];
  function getVar(hit, name) {
    const want = normalizeVarName(name).toLowerCase();
    for (const s of SECTIONS) {
      for (const [k, v] of hit[s]) {
        if (String(k).toLowerCase() === want) return s === "events" && v === "" ? "(set)" : v;
      }
    }
    return undefined;
  }

  function pad(n, w) {
    return String(n).padStart(w || 2, "0");
  }

  function formatTime(ts, withDate) {
    const d = new Date(ts);
    const t = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
    return withDate ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${t}` : t;
  }

  // ─── CSV (Long format) ───
  const CSV_HEADER = ["Timestamp", "Event Type", "Page Name", "Source", "Link Name", "Variable", "Value"];
  // CSV Variable 칼럼에서 섹션을 구분하는 접두어 (GA4 는 원래 파라미터 표기 그대로)
  const CSV_PREFIX = { contextData: "contextData.", params: "ep.", userProps: "up." };

  // Excel 수식 주입 방지: = + - @ tab CR 로 시작하면 ' 를 붙인다
  function csvCell(v) {
    let s = v === undefined || v === null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function toCsv(hits, opts) {
    const showOther = !opts || opts.showOther !== false;
    const lines = [CSV_HEADER.join(",")];
    for (const h of hits) {
      const base = [formatTime(h.ts, true), h.type, h.pageName, h.source, h.action];
      const sections = ["general", "props", "evars", "events", "products", "contextData", "params", "userProps"].concat(showOther ? ["other"] : []);
      for (const s of sections) {
        for (const [k, v] of h[s] || []) {
          if (s === "general" && (k === "Timestamp" || k === "Event Type" || k === "Page Name" || k === "Source" || k === "Link Name")) continue;
          const name = CSV_PREFIX[s] ? `${CSV_PREFIX[s]}${k}` : k;
          lines.push(base.concat([name, s === "events" && v === "" ? "(set)" : v]).map(csvCell).join(","));
        }
      }
    }
    return "﻿" + lines.join("\r\n");
  }

  const api = {
    DEFAULT_PATTERNS,
    DEDUPE_WINDOW_MS,
    SECTIONS,
    matchesPatterns,
    isKnownEndpoint,
    parseRequest,
    semanticKey,
    normalizeVarName,
    getVar,
    formatTime,
    toCsv,
    csvCell,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.AAParser = api;
})(typeof self !== "undefined" ? self : this);

// parser.spec.js
// 2026-10-26  Jonghyun Park w/ Claude
//
// 실행: node spec/parser.spec.js   (외부 패키지 없음)

const assert = require("assert");
const path = require("path");
const P = require(path.join(__dirname, "..", "extension", "parser.js"));

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`ok   ${name}`);
  } catch (e) {
    console.log(`FAIL ${name}\n     ${e.message}`);
    process.exitCode = 1;
  }
}
const gen = (hit, k) => (hit.general.find((x) => x[0] === k) || [])[1];

test("Legacy GET page view", () => {
  const url =
    "https://smetrics.example.com/b/ss/rs.global,rs.uk/1/JS-2.22.0/s123?AQB=1&pageName=uk%3Ahome&g=https%3A%2F%2Fwww.example.com%2Fuk%2F&ch=home" +
    "&v1=abc&v41=x%20y&c7=p7val&events=event1%2Cevent5%3D2%2CprodView&products=%3BSKU1%3B1%3B100&c.&a.&x=1&.a&cd1=hello&.c&v=Y&c=24&AQE=1";
  const [h] = P.parseRequest({ url, method: "GET", ts: 0 });
  assert.strictEqual(h.type, "PAGE VIEW");
  assert.strictEqual(h.pageName, "uk:home");
  assert.strictEqual(gen(h, "Report Suites"), "rs.global,rs.uk");
  assert.strictEqual(gen(h, "JavaScript Version"), "JS-2.22.0");
  assert.deepStrictEqual(h.evars, [["eVar1", "abc"], ["eVar41", "x y"]]);
  assert.deepStrictEqual(h.props, [["prop7", "p7val"]]);
  assert.deepStrictEqual(h.events, [["event1", ""], ["event5", "2"], ["prodView", ""]]);
  assert.deepStrictEqual(h.contextData, [["a.x", "1"], ["cd1", "hello"]]);
  assert.ok(h.other.some((o) => o[0] === "JavaScript Enabled" && o[1] === "Y"));
  assert.ok(h.other.some((o) => o[0] === "Screen Color Depth" && o[1] === "24"));
  assert.ok(h.products.some((p) => p[0] === "Product 1 Name" && p[1] === "SKU1"));
  assert.strictEqual(P.getVar(h, "v41"), "x y");
  assert.strictEqual(P.getVar(h, "p7"), "p7val");
  assert.strictEqual(P.getVar(h, "e1"), "(set)");
});

test("Legacy POST link click (form body)", () => {
  const [h] = P.parseRequest({
    url: "https://smetrics.example.com/b/ss/rs.us/1/JS-2.22.0/s999",
    method: "POST",
    body: "AQB=1&pe=lnk_o&pev2=hero%3Abuy%20now&pageName=us%3Ahome&v20=cta&AQE=1",
  });
  assert.strictEqual(h.type, "LINK CLICK");
  assert.strictEqual(h.action, "hero:buy now");
  assert.strictEqual(gen(h, "Link Type"), "Custom Link");
  assert.deepStrictEqual(h.evars, [["eVar20", "cta"]]);
});

const aep = (events, meta) => ({
  url: "https://edge.adobedc.net/ee/v1/interact?configId=abc",
  method: "POST",
  body: JSON.stringify({ events, meta }),
});

test("AEP page view (xdm customDimensions + configOverrides RS)", () => {
  const hits = P.parseRequest(
    aep(
      [
        {
          xdm: {
            eventType: "web.webpagedetails.pageViews",
            web: { webPageDetails: { name: "de:home", URL: "https://x/de/", pageViews: { value: 1 } } },
            identityMap: { ECID: [{ id: "123" }] },
            _experience: {
              analytics: {
                customDimensions: { eVars: { eVar5: "e5" }, props: { prop3: "p3" } },
                event1to100: { event10: { value: 1 } },
              },
            },
          },
        },
      ],
      { configOverrides: { com_adobe_analytics: { reportSuites: ["rs.de"] } } }
    )
  );
  assert.strictEqual(hits.length, 1);
  const h = hits[0];
  assert.strictEqual(h.type, "PAGE VIEW");
  assert.strictEqual(h.pageName, "de:home");
  assert.strictEqual(gen(h, "Report Suites"), "rs.de");
  assert.strictEqual(gen(h, "Marketing Cloud Visitor ID"), "123");
  assert.deepStrictEqual(h.evars, [["eVar5", "e5"]]);
  assert.deepStrictEqual(h.events, [["event10", "1"]]);
});

test("AEP link click via data.__adobe.analytics", () => {
  const [h] = P.parseRequest(
    aep([
      {
        xdm: { eventType: "web.webinteraction.linkClicks", web: { webInteraction: { name: "gnb:menu", type: "other" } } },
        data: { __adobe: { analytics: { eVar9: "nine", events: "event3", contextData: { a: { b: "c" } } } } },
      },
    ])
  );
  assert.strictEqual(h.type, "LINK CLICK");
  assert.strictEqual(h.action, "gnb:menu");
  assert.deepStrictEqual(h.evars, [["eVar9", "nine"]]);
  assert.deepStrictEqual(h.contextData, [["a.b", "c"]]);
});

test("AEP personalization-only call with AA data → captured as PV", () => {
  const hits = P.parseRequest(
    aep([{ query: { personalization: {} }, xdm: { _experience: { analytics: { customDimensions: { eVars: { eVar1: "a" } } } } } }])
  );
  assert.strictEqual(hits.length, 1);
  assert.strictEqual(hits[0].type, "PAGE VIEW");
});

test("AEP identity / Target-only call → dropped", () => {
  const hits = P.parseRequest(aep([{ xdm: { identityMap: { ECID: [{ id: "1" }] } }, query: { personalization: { decisionScopes: ["x"] } } }]));
  assert.strictEqual(hits.length, 0);
});

test("Non-AA URL / broken JSON → no hits", () => {
  assert.strictEqual(P.parseRequest({ url: "https://www.example.com/app.js" }).length, 0);
  assert.strictEqual(P.parseRequest({ url: "https://edge.adobedc.net/ee/v1/collect", body: "{oops" }).length, 0);
});

test("CSV: BOM, long format, formula injection escape", () => {
  const [h] = P.parseRequest({ url: "https://s/b/ss/rs/1/JS-1/s1?pageName=%3Dcmd&v1=%2Bx&events=event1" });
  const csv = P.toCsv([h]);
  assert.ok(csv.startsWith("﻿Timestamp,Event Type,Page Name,Source,Link Name,Variable,Value"));
  assert.ok(csv.includes("'=cmd"));
  assert.ok(csv.includes("eVar1,'+x"));
  assert.ok(csv.includes("event1,(set)"));
});

test("semanticKey equal for dual-fire, different for other link", () => {
  const a = P.parseRequest({ url: "https://s/b/ss/rs/1/JS/s1?pe=lnk_o&pev2=A&events=event1" })[0];
  const b = P.parseRequest({ url: "https://s/b/ss/rs/1/JS/s2?pe=lnk_o&pev2=A&events=event1" })[0];
  const c = P.parseRequest({ url: "https://s/b/ss/rs/1/JS/s3?pe=lnk_o&pev2=B&events=event1" })[0];
  assert.strictEqual(P.semanticKey(a), P.semanticKey(b));
  assert.notStrictEqual(P.semanticKey(a), P.semanticKey(c));
});

test("matchesPatterns / isKnownEndpoint / normalizeVarName", () => {
  assert.ok(P.matchesPatterns("https://smetrics.example.com/b/ss/x", P.DEFAULT_PATTERNS));
  assert.ok(!P.matchesPatterns("https://cdn.example.com/a.js", P.DEFAULT_PATTERNS));
  assert.ok(P.isKnownEndpoint("https://sgtm.example.com/g/collect?v=2"));
  assert.ok(P.isKnownEndpoint("https://metrics.example.com/b/ss/rs/1/JS/s1"));
  assert.ok(!P.isKnownEndpoint("https://www.example.com/collect.js?x=/g/collect"));
  assert.strictEqual(P.normalizeVarName("p7"), "prop7");
  assert.strictEqual(P.normalizeVarName("V41"), "eVar41");
  assert.strictEqual(P.normalizeVarName("e96"), "event96");
  assert.strictEqual(P.normalizeVarName("ep.link_text"), "link_text");
  assert.strictEqual(P.normalizeVarName("up.tier"), "tier");
  assert.strictEqual(P.normalizeVarName("en"), "Event Name");
});

// ─── GA4 ───
const GA_URL =
  "https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST123&gtm=45je0&_p=111&cid=555.666&ul=ko&sr=1920x1080" +
  "&sid=1700000000&sct=3&seg=1&dl=https%3A%2F%2Fwww.example.com%2Fshop%2F&dt=Shop%20Home&_s=2";

test("GA4 GET page_view", () => {
  const hits = P.parseRequest({ url: GA_URL + "&en=page_view&ep.page_type=home&up.member_tier=gold", method: "GET", ts: 0 });
  assert.strictEqual(hits.length, 1);
  const h = hits[0];
  assert.strictEqual(h.source, "GA4");
  assert.strictEqual(h.type, "PAGE VIEW");
  assert.strictEqual(h.action, "");
  assert.strictEqual(h.pageName, "Shop Home");
  assert.strictEqual(gen(h, "Measurement ID"), "G-TEST123");
  assert.strictEqual(gen(h, "Page URL"), "https://www.example.com/shop/");
  assert.strictEqual(gen(h, "Client ID"), "555.666");
  assert.deepStrictEqual(h.params, [["page_type", "home"]]);
  assert.deepStrictEqual(h.userProps, [["member_tier", "gold"]]);
  assert.ok(h.other.some((o) => o[0] === "Screen Resolution" && o[1] === "1920x1080"));
  assert.strictEqual(P.getVar(h, "ep.page_type"), "home");
  assert.strictEqual(P.getVar(h, "en"), "page_view");
});

test("GA4 POST batch → one hit per line, line params override shared", () => {
  const body = [
    "en=select_item&_et=120&ep.link_text=Buy%20now&epn.value=19.9&pr1=idSKU1~nmShirt~brAcme~ca1Apparel~pr19.9~qt1~k0color~v0blue",
    "en=scroll&ep.percent_scrolled=90&dt=Shop%20Home%20(scrolled)",
  ].join("\r\n");
  const hits = P.parseRequest({ url: GA_URL, method: "POST", body, ts: 0 });
  assert.strictEqual(hits.length, 2);
  const [a, b] = hits;
  assert.strictEqual(a.type, "EVENT");
  assert.strictEqual(a.action, "select_item");
  assert.deepStrictEqual(a.params, [["link_text", "Buy now"], ["value", "19.9"]]);
  assert.strictEqual(gen(a, "Engagement Time (ms)"), "120");
  assert.strictEqual(gen(a, "Event Index"), "1 / 2");
  assert.deepStrictEqual(a.products.slice(0, 3), [["Product 1", "SKU1"], ["Product 1 ID", "SKU1"], ["Product 1 Name", "Shirt"]]);
  assert.ok(a.products.some((p) => p[0] === "Product 1 color" && p[1] === "blue"));
  assert.ok(a.products.some((p) => p[0] === "Product 1 Quantity" && p[1] === "1"));
  assert.strictEqual(b.action, "scroll");
  assert.strictEqual(b.pageName, "Shop Home (scrolled)");
  assert.strictEqual(gen(b, "Session ID"), "1700000000");
});

test("GA4 dedupe key separates measurement IDs", () => {
  const a = P.parseRequest({ url: GA_URL + "&en=page_view" })[0];
  const b = P.parseRequest({ url: GA_URL.replace("G-TEST123", "G-OTHER9") + "&en=page_view" })[0];
  const c = P.parseRequest({ url: GA_URL.replace("_s=2", "_s=3") + "&en=page_view" })[0];
  assert.notStrictEqual(P.semanticKey(a), P.semanticKey(b));
  assert.strictEqual(P.semanticKey(a), P.semanticKey(c));
});

test("CSV: GA4 params use ep./up. prefix", () => {
  const [h] = P.parseRequest({ url: GA_URL + "&en=login&ep.method=email&up.plan=pro" });
  const csv = P.toCsv([h]);
  assert.ok(csv.includes(",GA4,login,ep.method,email"));
  assert.ok(csv.includes(",GA4,login,up.plan,pro"));
  assert.ok(csv.includes(",GA4,login,Measurement ID,G-TEST123"));
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);

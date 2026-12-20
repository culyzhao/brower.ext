#!/usr/bin/env gjs
"use strict";

const { GLib } = imports.gi;

function readText(path) {
  const [ok, bytes] = GLib.file_get_contents(path);
  if (!ok) throw new Error("Failed to read " + path);
  return new TextDecoder("utf-8").decode(bytes);
}

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    passed++;
    print("  [PASS] " + msg);
  } else {
    failed++;
    print("  [FAIL] " + msg);
  }
}

function runScriptInEnv(code, env) {
  const keys = Object.keys(env);
  const vals = keys.map((k) => env[k]);
  const fn = new Function(...keys, code);
  fn(...vals);
}

const BASE = "/home/culy/dev/webad/extension";
const pageHookSrc = readText(BASE + "/content/page-hook.js");
const blockerSrc = readText(BASE + "/content/blocker.js");
const swSrc = readText(BASE + "/background/service-worker.js");

/* =========================================================================
 * 1. 测试 Layer 2 (page-hook.js) — 淘宝/天猫场景
 * ========================================================================= */
print("\n=== Test 1: page-hook.js on taobao.com ===");
{
  const listeners = {};
  const blockedEvents = [];
  const win = {
    location: { hostname: "www.taobao.com", href: "https://www.taobao.com/" },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    dispatchEvent(ev) {
      if (ev.type === "jtpb:blocked") blockedEvents.push(ev.detail);
      (listeners[ev.type] || []).forEach((fn) => fn(ev));
    },
  };
  const doc = {
    documentElement: { getAttribute: () => null },
  };
  function CustomEvent(type, opts) {
    this.type = type;
    this.detail = opts && opts.detail;
  }

  runScriptInEnv(pageHookSrc, {
    window: win,
    document: doc,
    CustomEvent,
    setTimeout: (fn) => fn(),
    Promise,
  });

  assert(win.__pc_disable_behavior_pop__ === true, "设置 __pc_disable_behavior_pop__ = true");

  // 模拟页面初始化 window.g_config
  let applyPopRan = false;
  win.g_config = {
    popSDK: true,
    pushSDK: true,
    applyPop: () => {
      applyPopRan = true;
    },
  };
  assert(win.g_config.popSDK === false, "强制关闭 g_config.popSDK");
  assert(win.g_config.pushSDK === false, "强制关闭 g_config.pushSDK");
  win.g_config.applyPop({ sceneCode: "home" });
  assert(applyPopRan === false, "拦截 g_config.applyPop 调用");

  // 模拟挂载 __pc_pop_sdk__
  let showPopRan = false;
  win.__pc_pop_sdk__ = {
    showPop: () => {
      showPopRan = true;
    },
  };
  win.__pc_pop_sdk__.showPop({ sceneCode: "detail" });
  assert(showPopRan === false, "拦截 __pc_pop_sdk__.showPop 调用");

  // 模拟挂载 window.lib.mtop.request
  const forwardedApis = [];
  win.lib = {};
  win.lib.mtop = function () {};
  win.lib.mtop.request = function (opts) {
    forwardedApis.push(opts.api + ":" + ((opts.data && opts.data.responseCode) || ""));
    return Promise.resolve({ ret: ["SUCCESS::调用成功"], data: { ok: true } });
  };

  // 应拦截：PcTaobaoPopQuery
  win.lib.mtop.request({
    api: "mtop.alibaba.fc.api.maoxland.ContainerFacade.singleView",
    data: { projectName: "PcTaobao", responseCode: "PcTaobaoPopQuery" },
  });
  // 应放行：首页正常 ModuleQuery
  win.lib.mtop.request({
    api: "mtop.alibaba.fc.api.maoxland.ContainerFacade.singleView",
    data: { projectName: "PcTaobao", responseCode: "ModuleQuery" },
  });
  // 应拦截：店铺红包决策
  win.lib.mtop.request({
    api: "mtop.taobao.pc.shop.redpocket.decision",
    data: {},
  });
  // 应拦截：惊喜红包下发
  win.lib.mtop.request({
    api: "mtop.mktcell.gateway.write",
    data: { bizParams: '{"action":"surprise_hb_issue"}' },
  });
  // 应放行：购物车数量查询
  win.lib.mtop.request({
    api: "mtop.trade.queryBagCount",
    data: {},
  });

  assert(
    forwardedApis.length === 2 &&
      forwardedApis[0].indexOf("ModuleQuery") !== -1 &&
      forwardedApis[1].indexOf("queryBagCount") !== -1,
    "精确拦截弹窗 MTOP 接口并放行 ModuleQuery 与 queryBagCount (放行列表: " + forwardedApis.join(", ") + ")"
  );
  assert(blockedEvents.length >= 5, "累计上报拦截事件 >= 5 (实际: " + blockedEvents.length + ")");
}

/* =========================================================================
 * 2. 测试 Layer 2 (page-hook.js) — 京东场景
 * ========================================================================= */
print("\n=== Test 2: page-hook.js on www.jd.com ===");
{
  const listeners = {};
  const blockedEvents = [];
  const lsStore = {};
  const cookies = [];
  const forwardedFetch = [];
  const forwardedXhr = [];

  function Response(body, init) {
    this.body = body;
    this.status = (init && init.status) || 200;
    this.json = () => Promise.resolve(JSON.parse(body));
  }
  function Event(type) {
    this.type = type;
  }
  function CustomEvent(type, opts) {
    this.type = type;
    this.detail = opts && opts.detail;
  }
  function XMLHttpRequest() {
    this._events = {};
  }
  XMLHttpRequest.prototype.open = function (m, url) {
    this._openedUrl = url;
  };
  XMLHttpRequest.prototype.send = function (body) {
    forwardedXhr.push({ url: this._openedUrl, body });
  };
  XMLHttpRequest.prototype.dispatchEvent = function () {};

  const win = {
    location: { hostname: "www.jd.com", href: "https://www.jd.com/" },
    localStorage: {
      getItem: (k) => (k in lsStore ? lsStore[k] : null),
      setItem: (k, v) => {
        lsStore[k] = String(v);
      },
    },
    fetch: (url, init) => {
      forwardedFetch.push({ url, body: init && init.body });
      return Promise.resolve(new Response('{"code":0,"real":true}'));
    },
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    dispatchEvent(ev) {
      if (ev.type === "jtpb:blocked") blockedEvents.push(ev.detail);
      (listeners[ev.type] || []).forEach((fn) => fn(ev));
    },
  };
  const doc = {
    documentElement: { getAttribute: () => null },
    set cookie(v) {
      cookies.push(v);
    },
    get cookie() {
      return cookies.join("; ");
    },
  };

  runScriptInEnv(pageHookSrc, {
    window: win,
    document: doc,
    CustomEvent,
    Event,
    Response,
    XMLHttpRequest,
    setTimeout: (fn) => fn(),
    Promise,
  });

  assert(
    /^\d{4}-\d{2}-\d{2}$/.test(lsStore["pc_marketing_overlay_closed_date"] || ""),
    "已预置 pc_marketing_overlay_closed_date 为今日日期"
  );
  assert(
    cookies.some((c) => c.indexOf("umc_count=99") !== -1) &&
      cookies.some((c) => c.indexOf("new_user_modal_count=99") !== -1),
    "已预置 umc_count 与 new_user_modal_count 频控 Cookie"
  );

  // 模拟页面设置 window.floorConfig
  win.floorConfig = { umcCountLimit: 1, umcShowTime: 5, totalModalCount: 2, modalCount: 1 };
  assert(
    win.floorConfig.umcCountLimit === 0 && win.floorConfig.totalModalCount === 0,
    "已将 window.floorConfig 弹窗配额清零"
  );

  // fetch 拦截测试：UMC (GET) 与 overlay (POST body) 应拦截，wareBusiness 应放行
  win.fetch("https://api.m.jd.com/api?functionId=jsfbox_umc_equity_delivery&appid=www-jd-com");
  win.fetch("https://api.m.jd.com/api", {
    method: "POST",
    body: "functionId=pctradesoa_overlay&appid=www-jd-com",
  });
  win.fetch("https://api.m.jd.com/api?functionId=pc_detailpage_wareBusiness&appid=pc-item-soa");

  assert(
    forwardedFetch.length === 1 && forwardedFetch[0].url.indexOf("pc_detailpage_wareBusiness") !== -1,
    "fetch 精确拦截 UMC/Overlay 并放行商品详情接口 pc_detailpage_wareBusiness"
  );

  // XHR POST body 拦截测试
  const xhr1 = new XMLHttpRequest();
  xhr1.open("POST", "https://api.m.jd.com/api");
  xhr1.send("functionId=jsfbox_newUser_hongbao&body=%7B%7D");
  const xhr2 = new XMLHttpRequest();
  xhr2.open("POST", "https://api.m.jd.com/api");
  xhr2.send("functionId=pc_item_claimCoupon&body=%7B%7D");

  assert(
    forwardedXhr.length === 1 && forwardedXhr[0].body.indexOf("pc_item_claimCoupon") !== -1,
    "XHR 精确拦截新人红包弹窗并放行手动领券接口 pc_item_claimCoupon"
  );
  assert(blockedEvents.length === 3, "京东拦截上报数量准确 (实际: " + blockedEvents.length + ")");
}

/* =========================================================================
 * 3. 测试 Layer 4 (blocker.js) — 启发式评分与防误伤白名单
 * ========================================================================= */
print("\n=== Test 3: blocker.js heuristic scoring & false-positive safety ===");
{
  const listeners = {};
  const recorded = [];

  function makeMockEl(opts) {
    const el = {
      nodeType: 1,
      tagName: (opts.tagName || "DIV").toUpperCase(),
      id: opts.id || "",
      className: opts.className || "",
      textContent: opts.textContent || "",
      isConnected: true,
      removed: false,
      children: opts.children || [],
      style: Object.assign({}, opts.style || {}),
      _computedStyle: Object.assign(
        { display: "block", visibility: "visible", position: "fixed", zIndex: "9999", backgroundColor: "rgba(0, 0, 0, 0.6)" },
        opts.computedStyle || {}
      ),
      _rect: Object.assign({ left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 }, opts.rect || {}),
      _matchesQuery: opts.matchesQuery || {},
      hasAttribute: (a) => Boolean(opts.attrs && a in opts.attrs),
      getBoundingClientRect() {
        return this._rect;
      },
      querySelector(sel) {
        return this._matchesQuery[sel] || null;
      },
      remove() {
        this.removed = true;
        this.isConnected = false;
      },
    };
    return el;
  }

  const rootAttrs = {};
  const doc = {
    readyState: "complete",
    documentElement: {
      dataset: { jtpbTestSite: "jd" },
      style: { overflow: "hidden" },
      classList: { remove() {} },
      setAttribute: (k, v) => {
        rootAttrs[k] = v;
      },
      removeAttribute: (k) => {
        delete rootAttrs[k];
      },
      getAttribute: (k) => rootAttrs[k] || null,
    },
    body: {
      style: { overflow: "hidden" },
      classList: { remove() {} },
      querySelectorAll: () => [],
    },
    querySelector: () => null,
    addEventListener() {},
  };

  function CustomEvent(type, opts) {
    this.type = type;
    this.detail = opts && opts.detail;
  }
  function MutationObserver() {
    this.observe = () => {};
  }

  const win = {
    location: { protocol: "file:", hostname: "", href: "file:///test.html" },
    innerWidth: 1280,
    innerHeight: 800,
    getComputedStyle: (el) => el._computedStyle,
    addEventListener(type, fn) {
      (listeners[type] = listeners[type] || []).push(fn);
    },
    dispatchEvent(ev) {
      if (ev.type === "jtpb:recorded") recorded.push(ev.detail);
      (listeners[ev.type] || []).forEach((fn) => fn(ev));
    },
    requestAnimationFrame: (fn) => fn(),
  };

  runScriptInEnv(blockerSrc, {
    window: win,
    document: doc,
    CustomEvent,
    MutationObserver,
    setTimeout: (fn) => fn(),
    browser: undefined,
    chrome: undefined,
  });

  const score = win.__JTPB_TEST_API__.scoreOverlayCandidate;

  // --- 应当拦截的各类骚扰弹窗 (score >= 4) ---
  const c1 = score(
    makeMockEl({
      className: "x9a8f_random_layer",
      textContent: "你被优惠砸中了！立减20元 立即使用 5s后自动关闭",
    })
  );
  assert(c1.score >= 4, "拦截：混淆类名“被优惠砸中 + 5s后自动关闭” (score=" + c1.score + ")");

  const c2 = score(
    makeMockEl({
      className: "m_random_qr_layer",
      textContent: "打开手机淘宝扫码领20元无门槛红包",
      matchesQuery: {
        'canvas, img[src*="qr"], img[alt*="扫码"], img[alt*="二维码"], [class*="qrcode"], [class*="qr-"]': {},
      },
    })
  );
  assert(c2.score >= 4, "拦截：混淆类名扫码领红包弹窗 (score=" + c2.score + ")");

  const c3 = score(
    makeMockEl({
      className: "random_promo_float",
      textContent: "天降红包 立即领取",
      computedStyle: { position: "fixed", zIndex: "9999", backgroundColor: "rgba(220, 38, 38, 1)" },
      rect: { left: 1080, top: 520, right: 1264, bottom: 784, width: 184, height: 264 },
    })
  );
  assert(c3.score >= 4, "拦截：右下角悬浮天降红包挂件 (score=" + c3.score + ")");

  const c4 = score(
    makeMockEl({
      className: "unknown-countdown-layer",
      textContent: "恭喜获得限时补贴 立即使用",
      matchesQuery: {
        ".pc-component-countdown-ring, .tbpc_pop_countdown_close_desc, [class*='countdown-ring']": {},
      },
    })
  );
  assert(c4.score >= 4, "拦截：带倒计时圆环的限时补贴弹窗 (score=" + c4.score + ")");

  // --- 绝不能误伤的正常弹窗与页面组件 (score < 4) ---
  const safeLogin = score(
    makeMockEl({
      className: "login-box",
      textContent: "账号登录 密码登录 短信登录",
      matchesQuery: {
        'input[type="password"], iframe[src*="baxia"], iframe[src*="captcha"], iframe[src*="passport"]': {},
      },
    })
  );
  assert(safeLogin.score === 0, "放行：正常账号登录框 (score=" + safeLogin.score + ")");

  const safeBaxia = score(
    makeMockEl({
      className: "baxia-dialog",
      textContent: "安全验证 请拖动滑块完成验证",
    })
  );
  assert(safeBaxia.score === 0, "放行：淘宝 baxia 安全验证框 (score=" + safeBaxia.score + ")");

  const safeSku = score(
    makeMockEl({
      className: "sku-dialog",
      textContent: "选择颜色与存储容量 加入购物车 优惠券满100减10",
    })
  );
  assert(safeSku.score === 0, "放行：商品 SKU 规格选择弹窗 (score=" + safeSku.score + ")");

  const safeAddress = score(
    makeMockEl({
      className: "address-modal",
      textContent: "选择收货地址 北京市朝阳区",
    })
  );
  assert(safeAddress.score === 0, "放行：收货地址选择弹窗 (score=" + safeAddress.score + ")");

  const safeNormalCard = score(
    makeMockEl({
      className: "product-card",
      textContent: "某品牌手机 领红包立减 立即抢购",
      computedStyle: { position: "relative", zIndex: "1", backgroundColor: "#ffffff" },
      rect: { left: 100, top: 200, right: 340, bottom: 520, width: 240, height: 320 },
    })
  );
  assert(safeNormalCard.score === 0, "放行：普通商品流卡片 (score=" + safeNormalCard.score + ")");
}

/* =========================================================================
 * 4. 测试后台脚本 (service-worker.js) — Chrome/Edge (chrome + storage.session + sendResponse)
 * ========================================================================= */
print("\n=== Test 4: background/service-worker.js (Chrome/Edge & Firefox MV3) ===");
{
  const storageData = {};
  const sessionData = {};
  let msgHandler = null;
  let lastDnrUpdate = null;
  let lastBadgeText = null;
  let lastBadgeTextColor = null;

  const mockChrome = {
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === "string") return { [keys]: storageData[keys] };
          const out = {};
          (keys || []).forEach((k) => {
            out[k] = storageData[k];
          });
          return out;
        },
        set: async (obj) => {
          Object.assign(storageData, obj);
        },
      },
      session: {
        get: async (key) => ({ [key]: sessionData[key] }),
        set: async (obj) => {
          Object.assign(sessionData, obj);
        },
        remove: async (key) => {
          delete sessionData[key];
        },
      },
    },
    declarativeNetRequest: {
      updateEnabledRulesets: async (cfg) => {
        lastDnrUpdate = cfg;
      },
    },
    action: {
      setBadgeText: async (o) => {
        lastBadgeText = o;
      },
      setBadgeBackgroundColor: async () => {},
      setBadgeTextColor: async (o) => {
        lastBadgeTextColor = o;
      },
    },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: {
        addListener(fn) {
          msgHandler = fn;
        },
      },
    },
    tabs: {
      onUpdated: { addListener() {} },
      onRemoved: { addListener() {} },
    },
  };

  runScriptInEnv(swSrc, {
    browser: undefined,
    chrome: mockChrome,
    console,
    Map,
    Promise,
  });

  assert(typeof msgHandler === "function", "service-worker 在纯 chrome 全局环境下成功注册 onMessage 监听");

  function callChromeMessage(msg, sender) {
    return new Promise((resolve, reject) => {
      const keepAlive = msgHandler(msg, sender, (resp) => resolve(resp));
      if (keepAlive !== true) {
        reject(new Error("Chrome/Edge MV3 异步 onMessage 必须同步返回 true，实际返回: " + keepAlive));
      }
    });
  }

  const loop = GLib.MainLoop.new(null, false);
  (async () => {
    const recRes = await callChromeMessage(
      {
        type: "JTPB_RECORD_BLOCK",
        payload: { layer: "dom-known", site: "jd", target: ".pc-component-pcc-promotional-popup", detail: "test" },
      },
      { tab: { id: 42 } }
    );
    assert(recRes && recRes.ok === true, "Chrome/Edge sendResponse 异步回执正常");

    const st = await callChromeMessage({ type: "JTPB_GET_STATE", tabId: 42 }, {});
    assert(st.tabCount === 1 && st.totalBlocked === 1, "拦截计数正确递增且持久化至 storage.session");
    assert(
      sessionData.jtpbTabCounts && sessionData.jtpbTabCounts["42"] === 1,
      "storage.session 保留标签页计数以防 Service Worker 休眠丢失"
    );
    assert(lastBadgeText && lastBadgeText.tabId === 42 && lastBadgeText.text === "1", "角标文本已更新为 1");
    assert(lastBadgeTextColor && lastBadgeTextColor.color === "#ffffff", "角标文字颜色已设为白色");

    await callChromeMessage(
      {
        type: "JTPB_UPDATE_SETTINGS",
        settings: { enabled: true, sites: { jd: true, taobao: false }, blockNetwork: true },
      },
      {}
    );
    assert(
      lastDnrUpdate &&
        lastDnrUpdate.enableRulesetIds.includes("jd_popup_rules") &&
        lastDnrUpdate.disableRulesetIds.includes("taobao_popup_rules"),
      "关闭淘宝保护后自动禁用 taobao_popup_rules DNR 规则集"
    );
    loop.quit();
  })().catch((e) => {
    failed++;
    print("  [FAIL] async service-worker error: " + e);
    loop.quit();
  });
  loop.run();
}

print("\n========================================");
print("SpiderMonkey Test Summary: " + passed + " passed, " + failed + " failed");
print("========================================");
if (failed > 0) {
  imports.system.exit(1);
}

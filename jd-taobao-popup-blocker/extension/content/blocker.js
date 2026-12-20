/**
 * 电商红包弹窗净化器 - Layer 4 DOM 监听、启发式识别与滚动锁恢复 (ISOLATED world, document_start)
 */
(function () {
  "use strict";

  const api = typeof browser !== "undefined" ? browser : chrome;
  const host = (window.location && window.location.hostname || "").toLowerCase();
  const isJD = /(^|\.)(jd|jingdong)\.com$/.test(host);
  const isTaobao = /(^|\.)(taobao\.com|tmall\.com|tmall\.hk)$/.test(host);
  const isTestFixture =
    window.location &&
    (window.location.protocol === "file:" || host === "localhost" || host === "127.0.0.1");

  if (!isJD && !isTaobao && !isTestFixture) {
    return;
  }

  const site = isJD ? "jd" : isTaobao ? "taobao" : (document.documentElement.dataset.jtpbTestSite || "jd");

  const DEFAULT_SETTINGS = {
    enabled: true,
    sites: { jd: true, taobao: true },
    blockNetwork: true,
    blockKnown: true,
    blockHeuristic: true,
    blockFloat: true,
    customSelectors: [],
  };

  let settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  const blockedWeakSet = new WeakSet();
  let scanScheduled = false;
  let observer = null;

  /* =====================================================================
   * 精确已知选择器（源自京东与淘宝 2025/2026 前端真实生产组件）
   * ===================================================================== */
  const JD_KNOWN_SELECTORS = [
    ".pc-component-pcc-promotional-popup",
    ".daily-red-pack-popup-overlay",
    ".surprise-red-pack-popup-overlay",
    ".daily-sales-and-surprise-popup-overlay",
    ".red-pack-animation",
    ".red-pack-animation-overlay",
    "#umc-equity-content",
    ".umc-equity-content",
    "#umc-new-user-modal",
    "#umc-video-modal",
    ".umc-advert",
    ".fusion-popup-modal",
    ".checkin_modal",
    "#coupon-package-modal",
    ".coupon-package-modal",
    ".coupon-package-modal-simple-new",
    '[class*="_newcomer-red-packet_"]',
    ".marketing-overlay",
    ".sx-popup-config",
    ".cjjxhb-close-animation",
  ];

  const TAOBAO_KNOWN_SELECTORS = [
    '[id^="J_TBPC_POP_"]',
    "#tbpc-pop-slot",
    ".pc-pop-sdk-container",
    ".basic-pop-tmpl-wrapper",
    ".custom-pop-tmpl-wrapper",
    ".experimentRedPackagePop",
    ".expRedPackagePop",
    ".doubleActionPop",
    ".doubleActionPop_container",
    ".couponsPop",
    ".couponsPopWrapper",
    ".platformMarketingPop",
    ".platformCategoryCouponDetailPop",
    ".tbpc_pop_countdown_close_desc",
    '[class*="jgwgSuccessPop"]',
    '[class*="index_module_redPacket"]',
    '[class*="RedPacketReminder"]',
  ];

  const FLOAT_SELECTORS = [
    ".redpacketFloat",
    ".rpRemindFloatWrapper",
    ".bottom-bar-tmpl-wrapper",
  ];

  /* =====================================================================
   * 启发式引擎：词典、白名单与评分算法
   * ===================================================================== */
  const SAFETY_ALLOWLIST_ATTR_RE =
    /(?:^|[\s_-])(?:baxia|sufei|captcha|verify|nc-container|risk-handler|sec-check|sku-panel|sku-dialog|spec-selector|address-modal|area-selector|cart-modal|checkout|cashier|pay-modal|image-preview|img-preview|bigimg|video-player|webww|dongdong|kefu|im-dialog|search-suggest|smartbox|stockoutPopup)(?:$|[\s_-])/i;

  const LOGIN_ATTR_RE =
    /(?:^|[\s_-])(?:login-box|login-panel|passport-login|qrcode-login|login-dialog|login-modal)(?:$|[\s_-])/i;

  const LOGIN_TEXT_RE = /(?:密码登录|短信登录|账号登录|扫码登录|手机验证码登录)/;

  const COUNTDOWN_TEXT_RE = /\d+\s*[s秒]后(?:自动)?关闭/;

  const STRONG_PROMO_TEXT_RE =
    /(?:被优惠砸中|天降红包|惊喜红包|超级红包|膨胀红包|日销红包|限时红包|限时补贴|恭喜获得|恭喜领到|新人红包|新人专享红包|专享红包|立减红包|大额神券|无门槛红包|领取红包|红包雨|砸中了你|喜提红包)/;

  const QR_PROMO_TEXT_RE =
    /(?:扫码领|扫码享优惠|扫码立减|手机扫码领|打开手机淘宝扫码|打开手机京东扫码|APP专享优惠|扫码抢红包|扫码领券)/;

  const SECONDARY_CTA_TEXT_RE =
    /(?:立即使用|立即领取|开心收下|拆红包|领红包|去使用|立即抢购|满\d+可用|无门槛|优惠券)/;

  const PROMO_TOKEN_RE =
    /(?:redpacket|red-packet|red_packet|redpocket|hongbao|umc-equity|umc-advert|promotional-popup|benefit-pop|coupon-pop|coupon-package|pop-tmpl|pop-sdk|jgwg|surprise-red|daily-red|newcomer-red|marketing-overlay|fusion-popup|checkin_modal|cjjxhb)/i;

  function isSiteEnabled() {
    if (!settings.enabled) return false;
    return settings.sites && settings.sites[site] !== false;
  }

  function syncStateToPage() {
    const active = isSiteEnabled();
    const root = document.documentElement;
    if (root) {
      if (active && settings.blockKnown) {
        root.removeAttribute("data-jtpb-disabled");
      } else {
        root.setAttribute("data-jtpb-disabled", "1");
      }
      if (settings.blockFloat) {
        root.removeAttribute("data-jtpb-allow-float");
      } else {
        root.setAttribute("data-jtpb-allow-float", "1");
      }
    }
    try {
      window.dispatchEvent(
        new CustomEvent("jtpb:config", {
          detail: {
            enabled: active,
            blockNetwork: Boolean(active && settings.blockNetwork),
            blockFloat: Boolean(active && settings.blockFloat),
          },
        })
      );
    } catch (_) {}
  }

  function reportBlocked(layer, target, detail) {
    try {
      if (api && api.runtime && api.runtime.sendMessage) {
        const p = api.runtime.sendMessage({
          type: "JTPB_RECORD_BLOCK",
          payload: {
            layer,
            site,
            target: String(target || ""),
            detail: String(detail || ""),
            url: window.location.href,
            ts: Date.now(),
          },
        });
        if (p && typeof p.catch === "function") {
          p.catch(function () {});
        }
      }
    } catch (_) {}
    // 供本地测试页或调试工具观察
    try {
      window.dispatchEvent(
        new CustomEvent("jtpb:recorded", {
          detail: { layer, site, target, detail, ts: Date.now() },
        })
      );
    } catch (_) {}
  }

  function getElementSignature(el) {
    const id = el.id || "";
    const cls = typeof el.className === "string" ? el.className : "";
    return (id + " " + cls).trim();
  }

  function isSafeAllowlisted(el, text) {
    const sig = getElementSignature(el);
    if (SAFETY_ALLOWLIST_ATTR_RE.test(sig)) {
      return true;
    }
    // 检查子元素是否包含风控验证/登录表单输入框
    if (el.querySelector && el.querySelector('input[type="password"], iframe[src*="baxia"], iframe[src*="captcha"], iframe[src*="passport"]')) {
      // 除非同时带有明确的红包倒计时自动关闭特征，否则绝不误伤密码登录与安全验证
      if (!COUNTDOWN_TEXT_RE.test(text) && !STRONG_PROMO_TEXT_RE.test(text)) {
        return true;
      }
    }
    if ((LOGIN_ATTR_RE.test(sig) || LOGIN_TEXT_RE.test(text)) && !STRONG_PROMO_TEXT_RE.test(text)) {
      return true;
    }
    return false;
  }

  function isDarkBackdrop(bg) {
    if (!bg) return false;
    const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return false;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] === undefined ? 1 : Number(m[4]);
    return r <= 40 && g <= 40 && b <= 40 && a >= 0.25 && a <= 0.92;
  }

  /**
   * 对任意候选覆盖层元素进行启发式评分，>= 4 分判定为骚扰弹窗
   * @param {Element} el
   * @returns {{ score: number, reasons: string[], isFullScreen: boolean }}
   */
  function scoreOverlayCandidate(el) {
    if (!el || el.nodeType !== 1) return { score: 0, reasons: [], isFullScreen: false };
    const tag = el.tagName;
    if (tag === "HTML" || tag === "BODY" || tag === "HEAD" || tag === "SCRIPT" || tag === "STYLE") {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    let style;
    try {
      style = window.getComputedStyle(el);
    } catch (_) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    if (style.display === "none" || style.visibility === "hidden") {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    const pos = style.position;
    const isDialog = tag === "DIALOG" && el.hasAttribute("open");
    if (pos !== "fixed" && pos !== "absolute" && !isDialog) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    const zIndex = parseInt(style.zIndex, 10);
    const highZ = !Number.isNaN(zIndex) && zIndex >= 90;
    if (!highZ && !isDialog) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { width: 0, height: 0, right: 0, bottom: 0 };
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;

    if (rect.width < 60 && rect.height < 60) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    // absolute 元素仅在近似全屏覆盖层时进入启发式评估，防止误伤页面内普通绝对定位卡片
    const coversViewport = rect.width >= vw * 0.65 && rect.height >= vh * 0.65;
    if (pos === "absolute" && !coversViewport) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    const rawText = (el.textContent || "").replace(/\s+/g, " ").trim();
    // 过长文本通常是整页主容器，不是弹窗
    if (rawText.length > 1500) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    if (isSafeAllowlisted(el, rawText)) {
      return { score: 0, reasons: [], isFullScreen: false };
    }

    const sig = getElementSignature(el);
    let score = 0;
    const reasons = [];

    // 1. 强信号：几秒后自动关闭倒计时
    const hasCountdownRing = Boolean(
      el.querySelector &&
        el.querySelector(".pc-component-countdown-ring, .tbpc_pop_countdown_close_desc, [class*='countdown-ring']")
    );
    if (COUNTDOWN_TEXT_RE.test(rawText) || hasCountdownRing) {
      score += 3;
      reasons.push("countdown-auto-close");
    }

    // 2. 强信号：红包/被优惠砸中/限时补贴诱导文案
    if (STRONG_PROMO_TEXT_RE.test(rawText)) {
      score += 2;
      reasons.push("strong-promo-text");
    }

    // 3. 强信号：扫码享优惠/APP专享扫码弹窗
    const hasQrVisual = Boolean(
      el.querySelector &&
        el.querySelector('canvas, img[src*="qr"], img[alt*="扫码"], img[alt*="二维码"], [class*="qrcode"], [class*="qr-"]')
    );
    if (QR_PROMO_TEXT_RE.test(rawText)) {
      score += hasQrVisual ? 3 : 2;
      reasons.push("qr-promo");
    }

    // 4. 结构信号：全屏暗色遮罩层
    if (coversViewport && isDarkBackdrop(style.backgroundColor)) {
      score += 1;
      reasons.push("dark-backdrop");
    }

    // 5. 标识符信号：营销弹窗类名/ID 词根
    if (PROMO_TOKEN_RE.test(sig)) {
      score += 2;
      reasons.push("promo-token");
    }

    // 6. 辅助信号：领券/立即使用/满减按钮文案（仅在已有其他信号时加分）
    if (score > 0 && SECONDARY_CTA_TEXT_RE.test(rawText)) {
      score += 1;
      reasons.push("promo-cta");
    }

    // 7. 角落悬浮红包挂件（当开启 blockFloat）
    const isCornerFloat =
      pos === "fixed" &&
      !coversViewport &&
      rect.width <= 360 &&
      rect.height <= 420 &&
      (vw - rect.right <= 60 || rect.left <= 60) &&
      vh - rect.bottom <= 140;
    if (isCornerFloat && settings.blockFloat && (PROMO_TOKEN_RE.test(sig) || STRONG_PROMO_TEXT_RE.test(rawText) || QR_PROMO_TEXT_RE.test(rawText))) {
      score += 2;
      reasons.push("corner-promo-float");
    }

    return {
      score,
      reasons,
      isFullScreen: coversViewport || isDialog,
    };
  }

  function unlockBodyScrollIfNeeded() {
    try {
      const body = document.body;
      const html = document.documentElement;
      if (!body || !html) return;

      // 确认页面上没有其他正常展示的全屏模态框（如登录框或图片预览）
      const hasLegitModal = Boolean(
        document.querySelector(
          '.baxia-dialog:not([style*="display: none"]), .sufei-dialog:not([style*="display: none"]), .pc-component-jd-pc-component-bigimg-portal'
        )
      );
      if (hasLegitModal) return;

      if (body.style.overflow === "hidden") {
        body.style.overflow = "";
      }
      if (html.style.overflow === "hidden") {
        html.style.overflow = "";
      }
      body.classList.remove("pc-component-modal-scroll-locked", "pc-component-sm-body-scroll-locked");
      html.classList.remove("pc-component-modal-scroll-locked");
    } catch (_) {}
  }

  function removeElement(el, layer, target, detail, shouldUnlockScroll) {
    if (!el || blockedWeakSet.has(el)) return false;
    blockedWeakSet.add(el);
    try {
      el.remove();
    } catch (_) {
      try {
        el.style.setProperty("display", "none", "important");
      } catch (__) {}
    }
    if (shouldUnlockScroll) {
      unlockBodyScrollIfNeeded();
    }
    reportBlocked(layer, target, detail);
    return true;
  }

  function getActiveKnownSelectors() {
    const list = [];
    if (settings.blockKnown) {
      if (site === "jd") {
        list.push.apply(list, JD_KNOWN_SELECTORS);
      } else {
        list.push.apply(list, TAOBAO_KNOWN_SELECTORS);
      }
      if (settings.blockFloat) {
        list.push.apply(list, FLOAT_SELECTORS);
      }
    }
    if (Array.isArray(settings.customSelectors)) {
      settings.customSelectors.forEach(function (sel) {
        const s = String(sel || "").trim();
        if (s) list.push(s);
      });
    }
    return list;
  }

  function scanRoot(rootNode) {
    if (!rootNode || !isSiteEnabled()) return;

    // 1. 精确选择器清理
    const selectors = getActiveKnownSelectors();
    for (let i = 0; i < selectors.length; i++) {
      const sel = selectors[i];
      let nodes;
      try {
        nodes = rootNode.querySelectorAll(sel);
      } catch (_) {
        continue;
      }
      for (let j = 0; j < nodes.length; j++) {
        const el = nodes[j];
        // J_TBPC_POP_* 仅在内部有弹窗子节点或显式可见时移除，防止空容器反复刷计数
        if (/^J_TBPC_POP_/i.test(el.id || "") && el.children.length === 0) {
          continue;
        }
        removeElement(el, "dom-known", sel, "精确匹配已知弹窗选择器", true);
      }
    }

    // 2. 启发式覆盖层检测（穿透 Shadow DOM）
    if (settings.blockHeuristic) {
      const candidates = rootNode.querySelectorAll("div, section, aside, dialog, iframe");
      for (let i = 0; i < candidates.length; i++) {
        const el = candidates[i];
        if (el.shadowRoot) {
          scanRoot(el.shadowRoot);
        }
        if (blockedWeakSet.has(el) || !el.isConnected) continue;
        // 若祖先已被移除则跳过
        const result = scoreOverlayCandidate(el);
        if (result.score >= 4) {
          removeElement(
            el,
            "dom-heuristic",
            result.reasons.join("+") + " (score=" + result.score + ")",
            (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60),
            result.isFullScreen
          );
        }
      }
    }
  }

  function scheduleScan() {
    if (scanScheduled || !isSiteEnabled()) return;
    scanScheduled = true;
    const run = function () {
      scanScheduled = false;
      if (document.body) {
        scanRoot(document.body);
      }
    };
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(run);
    } else {
      setTimeout(run, 16);
    }
  }

  function startObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver(function (mutations) {
      if (!isSiteEnabled()) return;
      for (let i = 0; i < mutations.length; i++) {
        const m = mutations[i];
        if (m.type === "childList" && m.addedNodes && m.addedNodes.length > 0) {
          scheduleScan();
          return;
        }
        if (m.type === "attributes" && (m.attributeName === "style" || m.attributeName === "class")) {
          scheduleScan();
          return;
        }
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "open"],
    });
  }

  // 接收 Layer 2 (MAIN world) 上报的拦截事件
  window.addEventListener("jtpb:blocked", function (ev) {
    const d = ev && ev.detail;
    if (!d) return;
    reportBlocked(d.layer || "page-hook", d.target || "", d.detail || "");
  });

  // 从存储加载配置并监听变更（兼容 Chrome/Edge MV3 与 Firefox）
  function applyLoadedSettings(res) {
    if (res && res.jtpbSettings) {
      settings = Object.assign({}, DEFAULT_SETTINGS, res.jtpbSettings);
      settings.sites = Object.assign({}, DEFAULT_SETTINGS.sites, res.jtpbSettings.sites || {});
    }
    syncStateToPage();
    scheduleScan();
  }

  function loadSettings() {
    if (!api || !api.storage || !api.storage.local) {
      syncStateToPage();
      scheduleScan();
      return;
    }
    try {
      const maybePromise = api.storage.local.get("jtpbSettings");
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(applyLoadedSettings).catch(function () {
          syncStateToPage();
          scheduleScan();
        });
      } else {
        api.storage.local.get("jtpbSettings", applyLoadedSettings);
      }
    } catch (_) {
      syncStateToPage();
      scheduleScan();
    }
  }

  if (api && api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local" || !changes.jtpbSettings) return;
      const next = changes.jtpbSettings.newValue;
      if (next) {
        settings = Object.assign({}, DEFAULT_SETTINGS, next);
        settings.sites = Object.assign({}, DEFAULT_SETTINGS.sites, next.sites || {});
        syncStateToPage();
        scheduleScan();
      }
    });
  }

  // 暴露只读测试接口（仅用于本地自动化测试验证）
  if (isTestFixture) {
    window.__JTPB_TEST_API__ = {
      scoreOverlayCandidate,
      scanNow: function () {
        if (document.body) scanRoot(document.body);
      },
      setSettings: function (next) {
        settings = Object.assign({}, DEFAULT_SETTINGS, next);
        settings.sites = Object.assign({}, DEFAULT_SETTINGS.sites, (next && next.sites) || {});
        syncStateToPage();
      },
    };
  }

  syncStateToPage();
  loadSettings();
  startObserver();

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleScan, { once: true });
  } else {
    scheduleScan();
  }
})();

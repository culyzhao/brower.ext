/**
 * 电商红包弹窗净化器 - Layer 2 页面上下文早期拦截器 (world: "MAIN", document_start)
 *
 * 作用：
 * 1. 淘宝/天猫：启用内置行为弹窗关闭开关 (__pc_disable_behavior_pop__)，
 *    禁用 g_config.popSDK / pushSDK，空实现 __pc_pop_sdk__ 弹窗方法，
 *    并拦截 lib.mtop.request 中的营销弹窗接口（不影响首页正常 ModuleQuery）。
 * 2. 京东：预置频控标记 (pc_marketing_overlay_closed_date / pcGlobalPopConfigKey / umc_count)，
 *    将 floorConfig 中的弹窗配额清零，并拦截 fetch / XHR（含 POST body）中的营销弹窗 functionId。
 */
(function () {
  "use strict";

  if (window.__JTPB_PAGE_HOOK__) {
    return;
  }
  window.__JTPB_PAGE_HOOK__ = true;

  const host = (window.location && window.location.hostname || "").toLowerCase();
  const isJD = /(^|\.)(jd|jingdong)\.com$/.test(host);
  const isTaobao = /(^|\.)(taobao\.com|tmall\.com|tmall\.hk)$/.test(host);
  if (!isJD && !isTaobao) {
    return;
  }
  const site = isJD ? "jd" : "taobao";

  const state = {
    enabled: true,
    blockNetwork: true,
    blockFloat: true,
  };

  function isActive() {
    if (!state.enabled) return false;
    const root = document.documentElement;
    if (root && root.getAttribute("data-jtpb-disabled") === "1") {
      return false;
    }
    return true;
  }

  function emitBlocked(layer, target, detail) {
    try {
      window.dispatchEvent(
        new CustomEvent("jtpb:blocked", {
          detail: {
            layer,
            site,
            target: String(target || ""),
            detail: String(detail || ""),
            ts: Date.now(),
          },
        })
      );
    } catch (_) {
      // Ignore event dispatch errors
    }
  }

  window.addEventListener("jtpb:config", function (ev) {
    const cfg = ev && ev.detail;
    if (!cfg || typeof cfg !== "object") return;
    if (typeof cfg.enabled === "boolean") state.enabled = cfg.enabled;
    if (typeof cfg.blockNetwork === "boolean") state.blockNetwork = cfg.blockNetwork;
    if (typeof cfg.blockFloat === "boolean") state.blockFloat = cfg.blockFloat;
    if (isActive()) {
      if (isTaobao) applyTaobaoKillSwitches();
      if (isJD) applyJdFrequencyCaps();
    } else if (isTaobao) {
      try {
        window.__pc_disable_behavior_pop__ = false;
      } catch (_) {}
    }
  });

  /* =====================================================================
   * 淘宝 / 天猫 早期 SDK & MTOP 拦截
   * ===================================================================== */
  const TAOBAO_BLOCKED_MTOP_APIS = new Set([
    "mtop.taobao.pc.shop.redpocket.decision",
    "mtop.mktcell.gateway.read",
    "mtop.latour2.benefit.atmosphere.action",
    "mtop.taobao.pc.growth.pcclient.receiveloginreward",
    "mtop.taobao.xfq.render",
  ]);

  function shouldBlockTaobaoMtop(options) {
    if (!isActive() || !state.blockNetwork || !options || typeof options !== "object") {
      return null;
    }
    const api = String(options.api || "").toLowerCase();
    if (!api) return null;

    if (TAOBAO_BLOCKED_MTOP_APIS.has(api)) {
      return api;
    }

    // 仅拦截 ContainerFacade.singleView 的弹窗查询 (PcTaobaoPopQuery)，放行首页正常 ModuleQuery
    if (api === "mtop.alibaba.fc.api.maoxland.containerfacade.singleview") {
      const data = options.data || {};
      const respCode = String(data.responseCode || "");
      const serialized = typeof data === "string" ? data : safeStringify(data);
      if (
        respCode === "PcTaobaoPopQuery" ||
        serialized.indexOf("PcTaobaoPopQuery") !== -1
      ) {
        return api + "(PcTaobaoPopQuery)";
      }
    }

    // 仅拦截惊喜红包弹窗下发写入，不影响正常用户操作
    if (api === "mtop.mktcell.gateway.write") {
      const serialized = safeStringify(options.data);
      if (
        serialized.indexOf("surprise_hb_issue") !== -1 ||
        serialized.indexOf("buy_back") !== -1
      ) {
        return api + "(surprise_hb_issue)";
      }
    }

    return null;
  }

  function safeStringify(val) {
    try {
      return typeof val === "string" ? val : JSON.stringify(val || "");
    } catch (_) {
      return "";
    }
  }

  function applyTaobaoKillSwitches() {
    try {
      window.__pc_disable_behavior_pop__ = true;
    } catch (_) {}
  }

  function patchGConfig(cfg) {
    if (!cfg || typeof cfg !== "object") return cfg;
    if (!isActive()) return cfg;
    try {
      cfg.popSDK = false;
      cfg.pushSDK = false;
      if (typeof cfg.applyPop === "function" && !cfg.applyPop.__jtpbWrapped) {
        const origApplyPop = cfg.applyPop;
        const wrapped = function () {
          if (isActive()) {
            emitBlocked("page-hook", "g_config.applyPop", "阻止淘宝 PopSDK 挂载弹窗");
            return;
          }
          return origApplyPop.apply(this, arguments);
        };
        wrapped.__jtpbWrapped = true;
        cfg.applyPop = wrapped;
      }
    } catch (_) {}
    return cfg;
  }

  function wrapPopSdk(sdk) {
    if (!sdk || typeof sdk !== "object" || sdk.__jtpbWrapped) return sdk;
    try {
      ["showPop", "_showPop", "loadPop"].forEach(function (method) {
        if (typeof sdk[method] === "function") {
          const orig = sdk[method];
          sdk[method] = function () {
            if (isActive()) {
              emitBlocked("page-hook", "__pc_pop_sdk__." + method, "阻止淘宝 PopSDK 展示");
              return;
            }
            return orig.apply(this, arguments);
          };
        }
      });
      sdk.__jtpbWrapped = true;
    } catch (_) {}
    return sdk;
  }

  function wrapMtop(mtopObj) {
    if (!mtopObj || typeof mtopObj.request !== "function" || mtopObj.request.__jtpbWrapped) {
      return;
    }
    const origRequest = mtopObj.request;
    const wrappedRequest = function (options, onSuccess, onFail) {
      const matched = shouldBlockTaobaoMtop(options);
      if (matched) {
        emitBlocked("page-hook", matched, "拦截淘宝 MTOP 红包/营销弹窗接口");
        const fakeResp = {
          ret: ["SUCCESS::调用成功"],
          data: {
            popup: false,
            popList: [],
            success: false,
            result: [],
          },
        };
        if (typeof onSuccess === "function") {
          setTimeout(function () {
            try {
              onSuccess(fakeResp);
            } catch (_) {}
          }, 0);
        }
        return Promise.resolve(fakeResp);
      }
      return origRequest.apply(this, arguments);
    };
    wrappedRequest.__jtpbWrapped = true;
    try {
      mtopObj.request = wrappedRequest;
    } catch (_) {}
  }

  function installTaobaoHooks() {
    applyTaobaoKillSwitches();

    // 1. 劫持 window.g_config
    let _gConfig = window.g_config;
    if (_gConfig && typeof _gConfig === "object") {
      patchGConfig(_gConfig);
    }
    try {
      Object.defineProperty(window, "g_config", {
        configurable: true,
        enumerable: true,
        get: function () {
          return _gConfig;
        },
        set: function (val) {
          _gConfig = patchGConfig(val);
        },
      });
    } catch (_) {}

    // 2. 劫持 window.__pc_pop_sdk__
    let _popSdk = window.__pc_pop_sdk__;
    if (_popSdk) wrapPopSdk(_popSdk);
    try {
      Object.defineProperty(window, "__pc_pop_sdk__", {
        configurable: true,
        enumerable: true,
        get: function () {
          return _popSdk;
        },
        set: function (val) {
          _popSdk = wrapPopSdk(val);
        },
      });
    } catch (_) {}

    // 3. 劫持 window.lib.mtop.request
    function attachLibTrap(libObj) {
      if (!libObj || typeof libObj !== "object" || libObj.__jtpbLibTrapped) return;
      libObj.__jtpbLibTrapped = true;
      let _mtop = libObj.mtop;
      if (_mtop) wrapMtop(_mtop);
      try {
        Object.defineProperty(libObj, "mtop", {
          configurable: true,
          enumerable: true,
          get: function () {
            return _mtop;
          },
          set: function (val) {
            _mtop = val;
            if (_mtop) {
              wrapMtop(_mtop);
              // mtop.request 可能稍后挂载到 mtop 函数对象上
              let _req = _mtop.request;
              if (_req) wrapMtop(_mtop);
              else {
                try {
                  Object.defineProperty(_mtop, "request", {
                    configurable: true,
                    enumerable: true,
                    get: function () {
                      return _req;
                    },
                    set: function (fn) {
                      _req = fn;
                      if (typeof fn === "function" && !fn.__jtpbWrapped) {
                        const orig = fn;
                        const w = function (options, onSuccess, onFail) {
                          const matched = shouldBlockTaobaoMtop(options);
                          if (matched) {
                            emitBlocked("page-hook", matched, "拦截淘宝 MTOP 红包/营销弹窗接口");
                            const fakeResp = {
                              ret: ["SUCCESS::调用成功"],
                              data: { popup: false, popList: [], success: false, result: [] },
                            };
                            if (typeof onSuccess === "function") {
                              setTimeout(function () {
                                try {
                                  onSuccess(fakeResp);
                                } catch (_) {}
                              }, 0);
                            }
                            return Promise.resolve(fakeResp);
                          }
                          return orig.apply(this, arguments);
                        };
                        w.__jtpbWrapped = true;
                        _req = w;
                      }
                    },
                  });
                } catch (_) {}
              }
            }
          },
        });
      } catch (_) {}
    }

    let _lib = window.lib;
    if (_lib) attachLibTrap(_lib);
    try {
      Object.defineProperty(window, "lib", {
        configurable: true,
        enumerable: true,
        get: function () {
          return _lib;
        },
        set: function (val) {
          _lib = val;
          attachLibTrap(_lib);
        },
      });
    } catch (_) {}

    // 兜底检查已挂载的 mtop
    setTimeout(function () {
      if (window.lib && window.lib.mtop) wrapMtop(window.lib.mtop);
      if (window.__pc_pop_sdk__) wrapPopSdk(window.__pc_pop_sdk__);
      if (window.g_config) patchGConfig(window.g_config);
    }, 50);
  }

  /* =====================================================================
   * 京东 频控预置 & floorConfig & fetch/XHR POST body 拦截
   * ===================================================================== */
  const JD_BLOCKED_FUNCTION_IDS = new Set([
    "jsfbox_umc_equity_delivery",
    "jsfbox_newuser_hongbao",
    "pctradesoa_overlay",
    "pctradesoa_queryanimation",
    "pctradesoa_beanloginreward",
    "jsfbox_msg_push",
    "jsfbox_msg_push_config",
    "jsfbox_feature_guide",
  ]);

  function getTodayDateString() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return y + "-" + m + "-" + day;
  }

  function applyJdFrequencyCaps() {
    if (!isActive()) return;
    // 1. 告知 JD MarketingOverlay 今日已关闭
    try {
      window.localStorage.setItem("pc_marketing_overlay_closed_date", getTodayDateString());
    } catch (_) {}

    // 2. 将全局气泡/引导动画弹窗全部标记为不可展示
    try {
      const raw = window.localStorage.getItem("pcGlobalPopConfigKey");
      const parsed = raw ? JSON.parse(raw) : {};
      const keys = ["recommend_slide", "cross_end_bubble", "sign_bubble", "custom_guide"];
      const existing = Array.isArray(parsed.candidates) ? parsed.candidates : [];
      const byKey = {};
      existing.forEach(function (item) {
        if (item && item.key) byKey[item.key] = item;
      });
      keys.forEach(function (k) {
        byKey[k] = Object.assign({}, byKey[k] || { key: k }, {
          shownCount: 99,
          canShow: false,
          lastShowTime: Date.now(),
        });
      });
      parsed.candidates = Object.values(byKey);
      window.localStorage.setItem("pcGlobalPopConfigKey", JSON.stringify(parsed));
    } catch (_) {}

    // 3. 预置 UMC 与新人弹窗当日频控 Cookie，使前端频控逻辑直接跳过弹窗
    try {
      const endOfDay = new Date();
      endOfDay.setHours(23, 59, 59, 999);
      const exp = endOfDay.toUTCString();
      document.cookie = "umc_count=99;expires=" + exp + ";path=/";
      document.cookie = "new_user_modal_count=99;expires=" + exp + ";path=/";
    } catch (_) {}
  }

  function extractJdFunctionId(url, body) {
    const checkStr = function (s) {
      if (!s || typeof s !== "string") return null;
      const m = s.match(/(?:^|[?&"'\s])functionId["']?\s*[:=]\s*["']?([a-zA-Z0-9_.-]+)/i);
      if (m && m[1]) {
        const fid = m[1].toLowerCase();
        if (JD_BLOCKED_FUNCTION_IDS.has(fid)) return m[1];
      }
      return null;
    };

    const fromUrl = checkStr(String(url || ""));
    if (fromUrl) return fromUrl;

    if (typeof body === "string") {
      return checkStr(body);
    }
    if (body && typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) {
      const fid = body.get("functionId");
      if (fid && JD_BLOCKED_FUNCTION_IDS.has(fid.toLowerCase())) return fid;
    }
    if (body && typeof FormData !== "undefined" && body instanceof FormData) {
      const fid = body.get("functionId");
      if (fid && JD_BLOCKED_FUNCTION_IDS.has(String(fid).toLowerCase())) return String(fid);
    }
    return null;
  }

  function patchFloorConfig(cfg) {
    if (!cfg || typeof cfg !== "object" || !isActive()) return cfg;
    try {
      cfg.umcCountLimit = 0;
      cfg.modalCount = 0;
      cfg.totalModalCount = 0;
    } catch (_) {}
    return cfg;
  }

  function installJdHooks() {
    applyJdFrequencyCaps();

    // 1. 劫持 window.floorConfig
    let _floorConfig = window.floorConfig;
    if (_floorConfig) patchFloorConfig(_floorConfig);
    try {
      Object.defineProperty(window, "floorConfig", {
        configurable: true,
        enumerable: true,
        get: function () {
          return _floorConfig;
        },
        set: function (val) {
          _floorConfig = patchFloorConfig(val);
        },
      });
    } catch (_) {}

    // 2. 拦截 fetch (覆盖 POST body 中的 functionId)
    if (typeof window.fetch === "function" && !window.fetch.__jtpbWrapped) {
      const origFetch = window.fetch;
      const wrappedFetch = function (input, init) {
        if (isActive() && state.blockNetwork) {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          const body = init && init.body;
          const fid = extractJdFunctionId(url, body);
          if (fid) {
            emitBlocked("page-hook", "jd:" + fid, "拦截京东营销弹窗 fetch 请求");
            const payload = JSON.stringify({ code: 0, subCode: 0, data: null, msg: "blocked" });
            return Promise.resolve(
              new Response(payload, {
                status: 200,
                headers: { "Content-Type": "application/json;charset=utf-8" },
              })
            );
          }
        }
        return origFetch.apply(this, arguments);
      };
      wrappedFetch.__jtpbWrapped = true;
      window.fetch = wrappedFetch;
    }

    // 3. 拦截 XMLHttpRequest (覆盖 POST body 中的 functionId)
    if (typeof XMLHttpRequest !== "undefined" && !XMLHttpRequest.prototype.open.__jtpbWrapped) {
      const origOpen = XMLHttpRequest.prototype.open;
      const origSend = XMLHttpRequest.prototype.send;

      XMLHttpRequest.prototype.open = function (method, url) {
        this.__jtpbUrl = String(url || "");
        return origOpen.apply(this, arguments);
      };
      XMLHttpRequest.prototype.open.__jtpbWrapped = true;

      XMLHttpRequest.prototype.send = function (body) {
        if (isActive() && state.blockNetwork) {
          const fid = extractJdFunctionId(this.__jtpbUrl, body);
          if (fid) {
            emitBlocked("page-hook", "jd:" + fid, "拦截京东营销弹窗 XHR 请求");
            const self = this;
            const fakeBody = JSON.stringify({ code: 0, subCode: 0, data: null, msg: "blocked" });
            try {
              Object.defineProperty(self, "readyState", { configurable: true, value: 4 });
              Object.defineProperty(self, "status", { configurable: true, value: 200 });
              Object.defineProperty(self, "responseText", { configurable: true, value: fakeBody });
              Object.defineProperty(self, "response", {
                configurable: true,
                value: self.responseType === "json" ? { code: 0, subCode: 0, data: null } : fakeBody,
              });
            } catch (_) {}
            setTimeout(function () {
              try {
                if (typeof self.onreadystatechange === "function") self.onreadystatechange();
                if (typeof self.onload === "function") self.onload();
                self.dispatchEvent(new Event("readystatechange"));
                self.dispatchEvent(new Event("load"));
                self.dispatchEvent(new Event("loadend"));
              } catch (_) {}
            }, 0);
            return;
          }
        }
        return origSend.apply(this, arguments);
      };
    }
  }

  if (isTaobao) {
    installTaobaoHooks();
  } else if (isJD) {
    installJdHooks();
  }
})();

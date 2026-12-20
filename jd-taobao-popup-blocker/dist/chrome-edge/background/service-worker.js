/**
 * 电商红包弹窗净化器 - 后台脚本 (兼容 Chrome / Edge MV3 Service Worker 与 Firefox MV3 Event Page)
 * 管理配置持久化、declarativeNetRequest 规则集开关、标签页拦截计数角标与最近拦截日志。
 */
(function () {
  "use strict";

  const api = typeof browser !== "undefined" ? browser : chrome;

  const DEFAULT_SETTINGS = {
    enabled: true,
    sites: { jd: true, taobao: true },
    blockNetwork: true,
    blockKnown: true,
    blockHeuristic: true,
    blockFloat: true,
    customSelectors: [],
  };

  const MAX_LOGS = 50;
  const TAB_COUNTS_SESSION_KEY = "jtpbTabCounts";
  const memoryTabCounts = new Map();

  async function getTabCount(tabId) {
    if (typeof tabId !== "number" || tabId < 0) return 0;
    if (api.storage && api.storage.session) {
      try {
        const res = await api.storage.session.get(TAB_COUNTS_SESSION_KEY);
        const map = (res && res[TAB_COUNTS_SESSION_KEY]) || {};
        return Number(map[String(tabId)]) || 0;
      } catch (_) {}
    }
    return memoryTabCounts.get(tabId) || 0;
  }

  async function setTabCount(tabId, count) {
    if (typeof tabId !== "number" || tabId < 0) return;
    memoryTabCounts.set(tabId, count);
    if (api.storage && api.storage.session) {
      try {
        const res = await api.storage.session.get(TAB_COUNTS_SESSION_KEY);
        const map = Object.assign({}, (res && res[TAB_COUNTS_SESSION_KEY]) || {});
        if (count > 0) map[String(tabId)] = count;
        else delete map[String(tabId)];
        await api.storage.session.set({ [TAB_COUNTS_SESSION_KEY]: map });
      } catch (_) {}
    }
  }

  async function clearAllTabCounts() {
    memoryTabCounts.clear();
    if (api.storage && api.storage.session) {
      try {
        await api.storage.session.remove(TAB_COUNTS_SESSION_KEY);
      } catch (_) {}
    }
  }

  async function getSettings() {
    const res = await api.storage.local.get("jtpbSettings");
    const saved = (res && res.jtpbSettings) || {};
    return Object.assign({}, DEFAULT_SETTINGS, saved, {
      sites: Object.assign({}, DEFAULT_SETTINGS.sites, saved.sites || {}),
    });
  }

  async function saveSettings(next) {
    const merged = Object.assign({}, DEFAULT_SETTINGS, next, {
      sites: Object.assign({}, DEFAULT_SETTINGS.sites, (next && next.sites) || {}),
    });
    await api.storage.local.set({ jtpbSettings: merged });
    await syncDnrRulesets(merged);
    return merged;
  }

  async function syncDnrRulesets(settings) {
    if (!api.declarativeNetRequest || !api.declarativeNetRequest.updateEnabledRulesets) {
      return;
    }
    const enableRulesetIds = [];
    const disableRulesetIds = [];

    const wantJd = Boolean(settings.enabled && settings.blockNetwork && settings.sites.jd);
    const wantTb = Boolean(settings.enabled && settings.blockNetwork && settings.sites.taobao);

    if (wantJd) enableRulesetIds.push("jd_popup_rules");
    else disableRulesetIds.push("jd_popup_rules");

    if (wantTb) enableRulesetIds.push("taobao_popup_rules");
    else disableRulesetIds.push("taobao_popup_rules");

    try {
      await api.declarativeNetRequest.updateEnabledRulesets({
        enableRulesetIds,
        disableRulesetIds,
      });
    } catch (err) {
      console.warn("[JTPB] Failed to sync DNR rulesets:", err);
    }
  }

  async function updateBadge(tabId, count) {
    if (typeof tabId !== "number" || tabId < 0 || !api.action) return;
    try {
      const text = count > 0 ? (count > 99 ? "99+" : String(count)) : "";
      await api.action.setBadgeText({ tabId, text });
      if (count > 0) {
        await api.action.setBadgeBackgroundColor({ tabId, color: "#e11d48" });
        if (typeof api.action.setBadgeTextColor === "function") {
          await api.action.setBadgeTextColor({ tabId, color: "#ffffff" });
        }
      }
    } catch (_) {}
  }

  async function recordBlock(tabId, entry) {
    if (typeof tabId === "number" && tabId >= 0) {
      const next = (await getTabCount(tabId)) + 1;
      await setTabCount(tabId, next);
      await updateBadge(tabId, next);
    }

    const res = await api.storage.local.get(["jtpbTotalBlocked", "jtpbLogs"]);
    const total = (Number(res && res.jtpbTotalBlocked) || 0) + 1;
    const logs = Array.isArray(res && res.jtpbLogs) ? res.jtpbLogs : [];
    logs.unshift({
      layer: entry.layer || "unknown",
      site: entry.site || "unknown",
      target: entry.target || "",
      detail: entry.detail || "",
      ts: entry.ts || Date.now(),
    });
    if (logs.length > MAX_LOGS) {
      logs.length = MAX_LOGS;
    }
    await api.storage.local.set({ jtpbTotalBlocked: total, jtpbLogs: logs });
  }

  api.runtime.onInstalled.addListener(async function () {
    const settings = await getSettings();
    await saveSettings(settings);
  });

  if (api.runtime.onStartup) {
    api.runtime.onStartup.addListener(async function () {
      const settings = await getSettings();
      await syncDnrRulesets(settings);
    });
  }

  if (api.tabs && api.tabs.onUpdated) {
    api.tabs.onUpdated.addListener(function (tabId, changeInfo) {
      if (changeInfo.status === "loading") {
        setTabCount(tabId, 0);
        updateBadge(tabId, 0);
      }
    });
  }

  if (api.tabs && api.tabs.onRemoved) {
    api.tabs.onRemoved.addListener(function (tabId) {
      setTabCount(tabId, 0);
    });
  }

  async function handleMessage(message, sender) {
    if (message.type === "JTPB_RECORD_BLOCK") {
      const tabId = sender && sender.tab ? sender.tab.id : -1;
      await recordBlock(tabId, message.payload || {});
      return { ok: true };
    }

    if (message.type === "JTPB_GET_STATE") {
      const settings = await getSettings();
      const res = await api.storage.local.get(["jtpbTotalBlocked", "jtpbLogs"]);
      const tabCount = typeof message.tabId === "number" ? await getTabCount(message.tabId) : 0;
      return {
        settings,
        tabCount,
        totalBlocked: Number(res && res.jtpbTotalBlocked) || 0,
        logs: Array.isArray(res && res.jtpbLogs) ? res.jtpbLogs : [],
      };
    }

    if (message.type === "JTPB_UPDATE_SETTINGS") {
      const saved = await saveSettings(message.settings || {});
      return { ok: true, settings: saved };
    }

    if (message.type === "JTPB_CLEAR_LOGS") {
      await api.storage.local.set({ jtpbLogs: [], jtpbTotalBlocked: 0 });
      await clearAllTabCounts();
      return { ok: true };
    }

    return undefined;
  }

  // 同时兼容 Chrome/Edge MV3 (必须使用 sendResponse + return true) 与 Firefox
  api.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message || typeof message !== "object") return false;
    if (
      message.type !== "JTPB_RECORD_BLOCK" &&
      message.type !== "JTPB_GET_STATE" &&
      message.type !== "JTPB_UPDATE_SETTINGS" &&
      message.type !== "JTPB_CLEAR_LOGS"
    ) {
      return false;
    }

    handleMessage(message, sender)
      .then(function (resp) {
        if (typeof sendResponse === "function") sendResponse(resp);
      })
      .catch(function (err) {
        if (typeof sendResponse === "function") {
          sendResponse({ ok: false, error: String(err) });
        }
      });
    return true;
  });
})();

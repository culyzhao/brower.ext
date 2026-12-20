(function () {
  "use strict";

  const api = typeof browser !== "undefined" ? browser : chrome;

  let currentSettings = null;

  const els = {
    enabled: document.getElementById("toggle-enabled"),
    jd: document.getElementById("toggle-jd"),
    taobao: document.getElementById("toggle-taobao"),
    network: document.getElementById("toggle-network"),
    known: document.getElementById("toggle-known"),
    heuristic: document.getElementById("toggle-heuristic"),
    float: document.getElementById("toggle-float"),
    customSelectors: document.getElementById("custom-selectors"),
    saveSelectors: document.getElementById("btn-save-selectors"),
    clearLogs: document.getElementById("btn-clear-logs"),
    statTab: document.getElementById("stat-tab"),
    statTotal: document.getElementById("stat-total"),
    logList: document.getElementById("log-list"),
  };

  function formatTime(ts) {
    const d = new Date(ts || Date.now());
    return (
      String(d.getHours()).padStart(2, "0") +
      ":" +
      String(d.getMinutes()).padStart(2, "0") +
      ":" +
      String(d.getSeconds()).padStart(2, "0")
    );
  }

  function renderLogs(logs) {
    els.logList.textContent = "";
    if (!Array.isArray(logs) || logs.length === 0) {
      const empty = document.createElement("li");
      empty.className = "log-empty";
      empty.textContent = "暂无拦截记录";
      els.logList.appendChild(empty);
      return;
    }

    logs.slice(0, 20).forEach(function (item) {
      const li = document.createElement("li");
      li.className = "log-item";

      const meta = document.createElement("div");
      meta.className = "log-meta";

      const left = document.createElement("span");
      const tag = document.createElement("span");
      tag.className = "log-tag";
      tag.textContent = (item.site === "jd" ? "京东" : "淘宝") + " · " + item.layer;
      left.appendChild(tag);

      const time = document.createElement("span");
      time.textContent = formatTime(item.ts);

      meta.appendChild(left);
      meta.appendChild(time);

      const target = document.createElement("div");
      target.className = "log-target";
      target.textContent = item.target + (item.detail ? " — " + item.detail : "");

      li.appendChild(meta);
      li.appendChild(target);
      els.logList.appendChild(li);
    });
  }

  function applyUi(state) {
    currentSettings = state.settings;
    els.enabled.checked = Boolean(currentSettings.enabled);
    els.jd.checked = Boolean(currentSettings.sites && currentSettings.sites.jd);
    els.taobao.checked = Boolean(currentSettings.sites && currentSettings.sites.taobao);
    els.network.checked = Boolean(currentSettings.blockNetwork);
    els.known.checked = Boolean(currentSettings.blockKnown);
    els.heuristic.checked = Boolean(currentSettings.blockHeuristic);
    els.float.checked = Boolean(currentSettings.blockFloat);
    els.customSelectors.value = Array.isArray(currentSettings.customSelectors)
      ? currentSettings.customSelectors.join("\n")
      : "";
    els.statTab.textContent = String(state.tabCount || 0);
    els.statTotal.textContent = String(state.totalBlocked || 0);
    renderLogs(state.logs || []);
  }

  async function sendRuntimeMessage(msg) {
    try {
      const res = await api.runtime.sendMessage(msg);
      return res;
    } catch (_) {
      return null;
    }
  }

  async function saveCurrent() {
    if (!currentSettings) return;
    const selectors = els.customSelectors.value
      .split("\n")
      .map(function (s) {
        return s.trim();
      })
      .filter(Boolean);

    const next = {
      enabled: els.enabled.checked,
      sites: {
        jd: els.jd.checked,
        taobao: els.taobao.checked,
      },
      blockNetwork: els.network.checked,
      blockKnown: els.known.checked,
      blockHeuristic: els.heuristic.checked,
      blockFloat: els.float.checked,
      customSelectors: selectors,
    };

    const res = await sendRuntimeMessage({
      type: "JTPB_UPDATE_SETTINGS",
      settings: next,
    });
    if (res && res.settings) {
      currentSettings = res.settings;
    }
  }

  async function init() {
    let activeTabId = -1;
    try {
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      if (tabs && tabs[0]) activeTabId = tabs[0].id;
    } catch (_) {}

    const state = await sendRuntimeMessage({
      type: "JTPB_GET_STATE",
      tabId: activeTabId,
    });
    if (state) {
      applyUi(state);
    }
  }

  [els.enabled, els.jd, els.taobao, els.network, els.known, els.heuristic, els.float].forEach(
    function (input) {
      input.addEventListener("change", saveCurrent);
    }
  );

  els.saveSelectors.addEventListener("click", async function () {
    await saveCurrent();
    els.saveSelectors.textContent = "已保存";
    setTimeout(function () {
      els.saveSelectors.textContent = "保存";
    }, 1000);
  });

  els.clearLogs.addEventListener("click", async function () {
    await api.runtime.sendMessage({ type: "JTPB_CLEAR_LOGS" });
    els.statTab.textContent = "0";
    els.statTotal.textContent = "0";
    renderLogs([]);
  });

  init();
})();

# 京东 & 淘宝/天猫 红包与优惠弹窗机制研究及浏览器屏蔽插件 (Firefox / Chrome / Edge)

本项目基于对 `jd.com`、`item.jd.com`、`taobao.com`、`s.taobao.com`、`tmall.com` 生产前端脚本的实证分析，系统梳理了两大电商平台**全站跨页面、带随机性、3~5 秒自动消失**的红包/优惠/扫码覆盖层弹窗机制，并提供了同时支持 **Firefox、Chrome 与 Microsoft Edge** 的四层防御 Manifest V3 扩展。

---

## 一、弹窗机制实证分析

### 1. 淘宝 / 天猫 (`taobao.com` / `tmall.com`)

1. **全站通用弹窗引擎 (`tbnav` + `PopSDK`)**
   - 淘宝/天猫首页、搜索页、商品详情页、购物车、会场等几乎所有页面都会加载公共导航脚本 `https://o.alicdn.com/tbhome/tbnav/index.js`。
   - 该脚本根据 `window.g_config.bizCode` 或域名映射表（涵盖 `www.taobao.com`、`s.taobao.com`、`item.taobao.com`、`detail.tmall.com`、`pages.tmall.com`、`huodong.taobao.com`、`cart.taobao.com`、`i.taobao.com` 等），调用 `window.__pc_pop_sdk__` 在 `document.body` 下动态创建 `#J_TBPC_POP_<sceneCode>` 容器与 `.pc-pop-sdk-container`（`position: fixed; z-index: 99999999`）。
   - **随机性与后端决策接口**：
     - `mtop.alibaba.fc.api.maoxland.ContainerFacade.singleView`（`responseCode: "PcTaobaoPopQuery"`；注意同接口 `responseCode: "ModuleQuery"` 用于首页正常模块，不能一刀切屏蔽）。
     - `mtop.taobao.pc.shop.redpocket.decision`（店铺红包弹窗概率决策）。
     - `mtop.mktcell.gateway.read` / `mtop.mktcell.gateway.write`（`action: "surprise_hb_issue"` 惊喜红包下发）。
     - `mtop.latour2.benefit.atmosphere.action`、`mtop.taobao.xfq.render`、`mtop.taobao.pc.growth.pcclient.receiveLoginReward`。
   - **几秒自动消失机制**：
     - 全屏弹窗（`.basic-pop-tmpl-wrapper` / `.custom-pop-tmpl-wrapper` / `.experimentRedPackagePop`）内嵌 `.tbpc_pop_countdown_close_desc`，每秒倒计时渲染 **`Ns后自动关闭`** 并自动卸载。
     - 右下角 `.redpacketFloat.big`（`z-index: 9999`）滑入后在数秒内通过动画收缩为 `.redpacketFloat.small`。
   - **行为触发（搜索页 `pc-search-2024`）**：
     - 监听商品卡片点击次数与 `visibilitychange`：当用户在搜索页连续点击 3 个商品未下单后切回标签页（`notBuy_with3Times`），触发 `showBuyBenefitPop` 弹出 `.jgwgSuccessPop--*`（“恭喜获得限时补贴”），以及 3 秒定时触发 `xsRedPacketParamVO` 优惠提示（`duration: 3`）。
   - **官方内置关闭开关**：`tb_nav.js` 源码明确检查 `window.__pc_disable_behavior_pop__` 与 `window.g_config.popSDK` / `pushSDK`。

### 2. 京东 (`jd.com` / `item.jd.com` / `search.jd.com`)

1. **UMC 统一营销中心与全站共享红包弹窗组件 (`@jd/pc-component`)**
   - 首页（`jd_home`）与商品详情页（`pc_item_components_3`）共同内嵌了**公共组件红包弹窗** `.pc-component-pcc-promotional-popup`（通过 `ReactDOM.createPortal` 挂载至 `document.body`），包含 4 种形态：
     - 日销红包：`.pc-component-daily-popup` / `.daily-red-pack-popup-overlay`
     - 惊喜红包：`.pc-component-surprise-popup` / `.surprise-red-pack-popup-overlay`
     - 膨胀红包：`.pc-component-expand-popup`
     - 超级叠加红包：`.pc-component-super-popup` / `.daily-sales-and-surprise-popup-overlay`
     - 关闭时还会叠加全屏飞行动画层 `.red-pack-animation-overlay`。
   - **随机性与频控机制（为什么不是每次都出）**：
     - 后端通过 `jsfbox_umc_equity_delivery` 根据 A/B 实验标签（`abBuriedTagMap.umc`）、人群包（`crowIds`）、冷却间隔（`intervalTime` 默认 1 小时）动态下发。
     - 前端结合 `window.floorConfig`（`umcCountLimit: 1`, `totalModalCount: 2`, `umcShowTime: 5`）与当日频控 Cookie（`umc_count`、`new_user_modal_count`）以及 `localStorage`（`pc_marketing_overlay_closed_date`、`pcGlobalPopConfigKey`）进行展示控制。
   - **几秒自动消失机制**：
     - `umcShowTime: 5` 与四类红包弹窗默认 `autoCloseTime: 5`（5 秒），关闭按钮外圈渲染 SVG 倒计时进度环 `.pc-component-countdown-ring`，倒计时结束自动消失。
   - **其他常见覆盖层接口与 DOM**：
     - `jsfbox_newUser_hongbao` / `._newcomer-red-packet_*`（新人红包）
     - `pctradesoa_overlay` / `.marketing-overlay`（营销覆盖层）
     - `pctradesoa_queryAnimation`（全局气泡与引导动画）
     - `pctradesoa_beanLoginReward`、`jsfbox_msg_push`、`jsfbox_feature_guide`
     - `#umc-equity-content`、`#umc-new-user-modal`、`#umc-video-modal`、`.umc-advert`、`.fusion-popup-modal`、`.checkin_modal`、`#coupon-package-modal`

---

## 二、Firefox 插件四层防御架构

源码位于 `extension/`，打包产物位于 `dist/jd-taobao-popup-blocker.xpi`：

1. **Layer 1 — 网络层声明式拦截 (`rules/jd_network_rules.json`、`rules/taobao_network_rules.json`)**
   - 使用 Manifest V3 `declarativeNetRequest` 在浏览器底层直接阻断已知营销弹窗 API 与推送权限脚本，零渲染闪烁、零页面开销。
2. **Layer 2 — 页面主世界早期拦截 (`content/page-hook.js`, `world: "MAIN"`, `document_start`)**
   - 淘宝：抢在 `tb_nav.js` 执行前设置 `window.__pc_disable_behavior_pop__ = true`，关闭 `g_config.popSDK`/`pushSDK`，中和 `__pc_pop_sdk__`，并在 `lib.mtop.request` 层静默拦截弹窗接口（精准放行首页 `ModuleQuery` 与购物车等正常请求）。
   - 京东：预置当日频控标记（`pc_marketing_overlay_closed_date`、`pcGlobalPopConfigKey`、`umc_count`、`new_user_modal_count`），将 `window.floorConfig` 配额清零，并在 `fetch`/`XMLHttpRequest` 层覆盖 POST body 中的弹窗 `functionId`（精准放行商品详情 `pc_detailpage_wareBusiness` 与手动领券 `pc_item_claimCoupon`）。
3. **Layer 3 — 零闪烁 CSS 隐藏 (`content/blocker.css`, `document_start`)**
   - 首帧绘制前即隐藏所有实证已知的京东/淘宝/天猫营销覆盖层与角落红包挂件，支持工具栏一键开关即时恢复。
4. **Layer 4 — DOM 监听 + 启发式评分引擎 + 滚动锁恢复 (`content/blocker.js`)**
   - 应对 A/B 测试与 CSS Module 哈希类名变化（含穿透 open Shadow DOM）。
   - 多信号评分（自动关闭倒计时 + 红包/被优惠砸中/限时补贴文案 + 扫码优惠特征 + 全屏暗色遮罩 + 营销类名词根），**并内置严格白名单**，确保绝不误伤正常密码登录、安全风控验证（`baxia`/`sufei`/滑块）、SKU 规格选择、收货地址、图片预览和客服聊天。
   - 移除全屏覆盖层后自动恢复被锁死的 `body` 滚动条。

---

## 三、在 Firefox 中安装与调试

### 方式 A：临时加载（开发/自用最快捷）
1. 在 Firefox 地址栏输入 `about:debugging#/runtime/this-firefox`。
2. 点击 **“临时载入附加组件...” (Load Temporary Add-on...)**。
3. 选择本仓库中的 `extension/manifest.json`（或 `dist/jd-taobao-popup-blocker.xpi`）。

### 方式 B：自打包 / 自行分发 (Self-Distribution) 完整发布流程

本扩展已按 Mozilla 2025/2026 自打包审核与自动更新规范配置好 `extension/manifest.json`（含 `gecko.id`、`strict_min_version: "140.0"`、`data_collection_permissions: { "required": ["none"] }` 与 `update_url: "https://github.com/culyzhao/net.zcat/raw/refs/heads/master/firefox/updates.json"`）及自动更新清单 `dist/updates.json`：

1. **构建未签名包**：
   ```bash
   python3 scripts/build_xpi.py
   ```
   生成 `dist/jd-taobao-popup-blocker.xpi` 与 `dist/updates.json`。
2. **提交 Mozilla AMO 自行分发签名（免费、自动）**：
   - 登录 [addons.mozilla.org 开发者中心](https://addons.mozilla.org/developers/addon/submit/distribution)，选择 **On your own（自行分发）** 上传 `dist/jd-taobao-popup-blocker.xpi`。
   - 审核通过后，下载 Mozilla 签好名的 `.xpi` 文件（签名会向压缩包内写入 `META-INF/`，因此文件 SHA-256 会变化）。
3. **用签名后的 `.xpi` 刷新 `updates.json` 哈希**：
   ```bash
   python3 scripts/build_xpi.py --signed-xpi /path/to/amo-signed.xpi
   ```
4. **推送到仓库发布**：
   - 将签名后的 `.xpi` 放置到仓库 `firefox/jd-taobao-popup-blocker.xpi`（对应 `https://github.com/culyzhao/net.zcat/raw/refs/heads/master/firefox/jd-taobao-popup-blocker.xpi`）。
   - 将刷新哈希后的 `dist/updates.json` 放置到仓库 `firefox/updates.json`（对应 `https://github.com/culyzhao/net.zcat/raw/refs/heads/master/firefox/updates.json`）。
   - *注：若使用 Firefox Developer Edition / Nightly / ESR 且仅内部测试，也可在 `about:config` 将 `xpinstall.signatures.required` 设为 `false` 直接拖入未签名 `.xpi`。*

---

## 四、在 Chrome 与 Microsoft Edge 中安装与发布

Chrome 与 Microsoft Edge 均使用标准的 Chromium Manifest V3 架构，共享同一套无警告产物（已适配 `background.service_worker`、`sendResponse + return true` 异步消息、`storage.session` 休眠持久化与 `16/32/48/128px` 图标）：

### 方式 A：本地加载（个人使用最快捷）
1. **Chrome**：地址栏打开 `chrome://extensions/`；**Edge**：地址栏打开 `edge://extensions/`。
2. 打开右上角/左侧的 **开发者模式 (Developer mode)**。
3. 点击 **加载已解压的扩展程序 (Load unpacked)**，选择本仓库中的 `dist/chrome-edge/` 目录即可立即生效。

### 方式 B：上架 Chrome 网上应用店 / Microsoft Edge 外接程序商店
- 直接上传标准压缩包 `dist/jd-taobao-popup-blocker-chrome-edge.zip`（支持公开或“不公开列出 / Unlisted”自用分发）。
- 重新构建 Chrome / Edge 产物：
  ```bash
  python3 scripts/build_chromium.py
  ```

---

## 五、复现实验室与自动化测试

1. **跨浏览器自动化校验与 SpiderMonkey 测试**（同时验证 Firefox 签名包 + Chrome/Edge MV3 产物 + 4 层拦截逻辑与零误伤白名单）：
   ```bash
   python3 tests/run_tests.py
   ```
2. **重新打包**：
   - Firefox `.xpi` + `updates.json`：`python3 scripts/build_xpi.py`
   - Chrome / Edge 解压目录 + `.zip`：`python3 scripts/build_chromium.py`
3. **浏览器交互式复现页**：
   - 在浏览器中直接打开 `tests/fixtures/jd_repro.html` 与 `tests/fixtures/taobao_repro.html`，可一键复现各类 5 秒自动关闭红包/UMC/PopSDK/限时补贴/混淆扫码弹窗以及正常业务对照弹窗，直观切换开关观察拦截效果。

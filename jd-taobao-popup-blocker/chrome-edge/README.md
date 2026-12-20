 Chrome 与 Microsoft Edge 通用版本（Chromium Manifest V3），并保留了此前已签名的 Firefox .xpi 与 updates.json 完好无损。

  一、针对 Chrome / Edge MV3 的专项适配

  1. **Chromium 专用清单 extension/manifest.chromium.json**：

     • 使用 "background": { "service_worker": "background/service-worker.js" }，移除 Firefox 专有字段 browser_specific_settings（零警告）。
     
     • 声明 "minimum_chrome_version": "111"（完整支持 content_scripts 的 world: "MAIN"），补齐 16 / 32 / 48 / 128px 标准 PNG 图标。
     
  2. 后台与通信兼容升级：
     
     • extension/background/service-worker.js：改用 sendResponse(...) + 同步 return true（解决 Chrome/Edge 不支持 onMessage 直接返回 Promise 的差异），并用 chrome.storage.session
      持久化单标签页拦截计数（防止 Service Worker 休眠导致角标计数清零），同时补充白色角标文字色设置。

     • extension/content/blocker.js 与 extension/popup/popup.js：统一兼容 chrome.* MV3 Promise 与 Firefox browser.* API，避免重复回调或唤醒期未捕获异常。

  3. 独立构建脚本与跨浏览器验证：

     • 新增 scripts/build_chromium.py，同时扩展了 tests/run_tests.py 与 tests/run_spidermonkey_tests.js（29 项功能与跨浏览器测试 + Firefox 签名包校验 + Chrome/Edge 产物校验全部通过）。

  ──────
  
  二、Chrome / Edge 产物与安装方式

  • 解压即用目录：dist/chrome-edge/manifest.json
  
      • 在 Chrome 打开 chrome://extensions/ 或在 Edge 打开 edge://extensions/ -> 开启 开发者模式 -> 点击 加载已解压的扩展程序 -> 选择 dist/chrome-edge/ 目录即可直接使用。
      
  • 商店上传压缩包：dist/jd-taobao-popup-blocker-chrome-edge.zip（26.4 KB，可直接用于 Chrome 网上应用店或 Microsoft Edge 外接程序商店发布/不公开自用分发）。
  

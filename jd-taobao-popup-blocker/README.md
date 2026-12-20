已完成对京东 (jd.com) 与淘宝/天猫 (taobao.com / tmall.com) 生产前端脚本的实证分析，并基于分析结果编写、测试并打包了一款四层防御架构的 Firefox Manifest V3 扩展。
  
  ──────
  
  一、核心机制研究结论

  1. 淘宝 / 天猫 (taobao.com / tmall.com)

  • 全站跨页注入：首页、搜索、商品详情、购物车、会场等几乎所有页面共用全局导航脚本 https://o.alicdn.com/tbhome/tbnav/index.js，该脚本初始化 window.__pc_pop_sdk__，按域名/场景映射向 document.body 挂载
  #J_TBPC_POP_<sceneCode> 与 .pc-pop-sdk-container（position: fixed; z-index: 99999999）。
  
  • 随机性与后端接口：
  
      • mtop.alibaba.fc.api.maoxland.ContainerFacade.singleView（仅当 responseCode="PcTaobaoPopQuery" 为弹窗决策；同接口 ModuleQuery 为首页正常模块，必须区分）。
      
      • mtop.taobao.pc.shop.redpocket.decision（店铺红包概率决策）、mtop.mktcell.gateway.read / write（surprise_hb_issue 惊喜红包）、mtop.latour2.benefit.atmosphere.action、mtop.taobao.xfq.render、mtop.
      taobao.pc.growth.pcclient.receiveLoginReward。
      
  • 行为触发与 3~5 秒自动消失：
  
      • 搜索页脚本（pc-search-2024）统计商品卡片点击次数：连续点击 3 个商品未下单并切回页面（visibilitychange -> notBuy_with3Times）时触发 showBuyBenefitPop 弹出 .jgwgSuccessPop--      
      *（“恭喜获得限时补贴”），另有 3 秒定时触发的 xsRedPacketParamVO 提示。
      
      • 通用弹窗渲染 .tbpc_pop_countdown_close_desc（{N}s后自动关闭）；右下角 .redpacketFloat.big 滑入数秒后收缩为 .redpacketFloat.small。
      
  • 官方内部开关：tb_nav.js 内置检查 window.__pc_disable_behavior_pop__ 及 window.g_config.popSDK / pushSDK。

  2. 京东 (jd.com / item.jd.com / search.jd.com)

  • 跨页共享红包组件 + UMC 统一营销：
  
      • 首页与商品详情页共用 @jd/pc-component 红包弹窗 .pc-component-pcc-promotional-popup（React Portal 挂载），含 4 类：daily（日销红包 .daily-red-pack-popup-overlay）、surprise（惊喜红包 .surprise-red-
      pack-popup-overlay）、expand（膨胀红包）、super（叠加红包 .daily-sales-and-surprise-popup-overlay），关闭时叠加 .red-pack-animation-overlay。
      
  • 随机性与频控来源：
  
      • 后端 jsfbox_umc_equity_delivery 结合 A/B 实验（abBuriedTagMap.umc）、人群包（crowIds）、冷却间隔（intervalTime 默认 1 小时）动态下发；另有 jsfbox_newUser_hongbao、pctradesoa_overlay（.marketing-
      overlay）、pctradesoa_queryAnimation、pctradesoa_beanLoginReward、jsfbox_msg_push。
      
      • 前端结合 window.floorConfig（umcCountLimit: 1, totalModalCount: 2, umcShowTime: 5）、Cookie（umc_count, new_user_modal_count）与 localStorage（pc_marketing_overlay_closed_date,
      pcGlobalPopConfigKey）做频控。
      
  • 5 秒自动消失：umcShowTime: 5 及 4 类共享红包默认 autoCloseTime: 5，在关闭按钮外围渲染 SVG 倒计时环 .pc-component-countdown-ring，到期自动关闭。
  

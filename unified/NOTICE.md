# 卡坦岛工作台 · 通用版 2.3.0

经典版 v1.2.1 与航海版 V2 共用牌桌组件和启动程序。卡坦岛相关名称及商标由各自权利人所有。项目为独立扩展，与官方无隶属关系。

- 游戏及合并程序沿用 GNU GPL 第 3 版或更高版本，许可证见同目录 classic-LICENSE 和 voyage-LICENSE。经典版基于 Catanatron 及 catan-coach。航海规则、海图与 LightGBM 估值使用航海版 V2 原有实现。
- 程序的 Python 源码、界面源码、打包工具和授权信息随程序解包。Web 依赖的许可证见 web-licenses 目录。Python 自带许可证位于 py/LICENSE.txt，第三方包许可证保留在 py/Lib/site-packages。
- 基础主题图集和本机二维码组件沿用工作区已有素材，见 voyage-credits.md 和 voyage/static/QR-NOTICE.txt。两种玩法共用的图集存放在 classic/web/assets，路径对照见 host/shared-art.json。
- 航海专用图集位于 voyage/static/art/naval-23。原画以现有主题为参考，使用内置 imagegen 生成。提示词与图集打包工具收在 studio-source.zip 内，原始 PNG 和拆分素材另存于工作区的美术包中。
- 默认仅在本机运行。用户开启远程时才会使用 localhost.run 或 Cloudflare，远程临时地址由对应服务提供。
- 运行后生成的数据库、聊天内容、凭证和用户配置均不包含在发布文件中。
- Windows 包保留微软签名的 x64 Visual C++ 运行库和 OpenMP 文件。它们仍受 Microsoft 许可条款约束。如需另行分发，请先核对[微软可分发文件清单](https://learn.microsoft.com/en-us/visualstudio/releases/2026/redistribution)与[运行库部署说明](https://learn.microsoft.com/en-us/cpp/windows/redistributing-visual-cpp-files?view=msvc-170)。

# 组件和来源

- 本项目在用户已有的 Catan Studio 工作区内扩展，沿用工作台海图图集、起始样式、最长商路遍历思路与临时隧道启动逻辑。航海地形由本项目生成，未包含官方剧本图、包装、说明书或录音。游戏程序按 GPL-3.0-or-later 提供，许可证见 [LICENSE](LICENSE)。Catan 等名称与相关商标属于各自权利人，本项目为独立扩展。
- V2 联合模型使用本项目的 Python 游戏逻辑在 Colab 生成模拟对局。原先两张中型图的 V1 对照模型使用 [JSettlers2 2.6.10](https://github.com/jdmonin/JSettlers2/releases/tag/release-2.6.10) 进行模拟。本游戏的运行包使用独立的 Python 规则与已冻结的模型，不包含 JSettlers2 程序。
- 用户提供的三套 WebP 图集来自本机工作台的 `web/src/assets/art`。联机二维码使用 qrcode-terminal 0.12.0 附带的 QRCode for JavaScript，在本地生成。浏览器模块保留上游声明，见 [QR-NOTICE](voyage/static/QR-NOTICE.txt) 和 [QR-LICENSE](voyage/static/QR-LICENSE.txt)。
- Windows 便携包的 CPython 3.11.15 来自 uv 管理的 python-build-standalone。保留解释器及依赖的许可文件，分别位于 `runtime/python/LICENSE.txt` 和 `runtime/python/Lib/site-packages` 下各包的 dist-info 目录。启动时不改系统 Python、PATH 或注册表。
- 联机时只有主动选择远程入口才建立第三方转发。localhost.run 使用系统 OpenSSH，服务端主机公钥按[发布的指纹](https://localhost.run/docs/security)核验。另一入口在需要时单独下载 [cloudflared](https://github.com/cloudflare/cloudflared) 并核验版本摘要，未将此程序打入压缩包。两种临时服务都可能受网络、额度或服务端策略影响。

# 卡坦岛工作台 2.1.1 · 经典版与航海版

## 打开游戏

从 [GitHub Releases 下载 CatanStudio.exe](https://github.com/ConsuloEnoch/catan-studio/releases/download/v2.1.1/CatanStudio.exe) 并双击。首次启动会在本机用户目录校验和展开运行文件，随后自动打开系统默认浏览器。保留启动窗口，重复双击可重新打开页面。单机不需要安装 Python、Node 或连接云服务。

顶部选择「经典版」或「航海版」。经典版保留 v1.2.1 的标准、迷你与锦标赛地图、AI、教练和复盘，GNN-S 沿用原来可选的预览策略。航海版保留 9 个剧本、3 档规模、四人桌和独立的 LightGBM 模型。两边共用棋盘主题。

## 手机上的棋盘

用两指捏合或张开放大、缩小地图。放大后，单指可以直接从可建造的点位开始拖动。缩放时抬起一根手指，另一根仍可以继续拖动。手指停住或松开后会显示最新局面。轻点亮起的位置才会提交建造，单纯拖动不会出招。

经典版和航海版都有放大、缩小、复位按钮。旋转屏幕会保留缩放倍率。升级时先退出旧启动器，再打开新的 EXE，手机刷新原来的房间页面即可。合并版的存档位置、房间号和模型均沿用之前的设置。

## 存档

合并版的数据在 `%LOCALAPPDATA%\CatanStudio\saves` 下。经典版的数据库为 `classic\games.sqlite`，航海版为 `voyage\voyage.sqlite3`。退出程序后可以备份整个 saves 文件夹。

在大厅点击「存档 → 导入旧存档」。先退出旧程序，可以「查找本机存档」，也可以手动选择原来的文件。支持原版 %USERPROFILE%\.catan-coach\games.sqlite、旧公网房 public\rooms.sqlite 和航海版 saves\voyage.sqlite3、saves\remote.sqlite3。只选择自己信任的文件。勾选对局并确认后，记录复制到独立数据库，不覆盖同编号记录。单个文件上限 512 MB。旧版聊天和分析缓存不会复制，缺少对应模型或字段不兼容的记录不会强行转换。

导入的单机和联机进度均可从「存档」打开。朋友换了地址需要找回座位时，房主可在存档列表中点「补发座位」，给原玩家发送限时单次链接。请不要在群聊里公开补发链接。

## 联机

默认仅本机。点击「仅本机」或「多人联机」，选择局域网或远程入口后再创建房间。朋友只需要浏览器，打开房内邀请链接即可。局域网适用于可信网络。远程会经过第三方服务，localhost.run 需要 Windows OpenSSH，备用 Cloudflare 线路首次可能下载 cloudflared。切换网络会使原来的邀请地址失效。退出 EXE 会结束服务。

## 从工作区构建

本仓库已包含经典版、航海版和合并工具。需要 Windows x64、.NET Framework 4.8 编译器、匹配的微软签名 x64 Visual C++ 运行库、uv、Node.js 24 和 npm 11。请在仓库根目录的 PowerShell 中运行以下命令。

```powershell
uv python install 3.11
$env:CATAN_PYTHON_RUNTIME = (uv python find --managed-python 3.11).Trim()
uv sync --locked --python $env:CATAN_PYTHON_RUNTIME
npm ci --prefix web
& $env:CATAN_PYTHON_RUNTIME -I -B -X utf8 unified/tools/build.py all
```

产物位于 `unified/release/CatanStudio.exe`。环境变量指向基础解释器的 python.exe 或包含它的目录。构建程序只从基础解释器读取运行库，从仓库根目录的 .venv 按允许清单取依赖。游戏规则、网页资源和海版权重来自 `sea/`，以 `sea/SHA256SUMS.txt` 校验。改动这些文件后要同步更新清单。

EXE 内含启动器、两个版本的游戏代码、前端、推理环境、权重和许可文件。入口为 `unified/host/main.py`。默认服务端口 5030，局域网入口优先使用 5031。端口占用时自动选择可用端口。可使用 `--port`、`--profile` 和 `--no-browser` 进行隔离测试。更新版与旧版的触控对照见[验收记录](docs/验收记录.md)。

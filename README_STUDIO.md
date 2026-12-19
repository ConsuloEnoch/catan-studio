# 卡坦岛工作台 · Catan Studio

基于开源项目 [`JeFaisLeCafe/catan-coach`](https://github.com/JeFaisLeCafe/catan-coach) 与 [`bcollazo/catanatron`](https://github.com/bcollazo/catanatron) 二次开发的本地全功能卡坦岛对战、胜率分析与赛后复盘工作台。

## 核心功能

- **深海暗金现代桌游工作台 & 中英双语切换**：顶栏一键切换 `中文 / EN`（记忆至浏览器本地存储），全页面覆盖大厅、对局与复盘。
- **开局选点胜率热力图**：在初始放村阶段将所有合法顶点的预估胜率以渐变热力环（珊瑚红 → 琥珀黄 → 翠绿）直接叠加在棋盘上，标注 `★1 / ★2 / ★3` 与胜率胶囊，悬停查看点数期望、覆盖资源与港口信息，并与右侧行动建议双向联动。
- **对局中实时 4 人胜率分布**：顶栏常驻 4 色平滑胜率条（挑战模式下默认隐藏防剧透，可一键显示），左侧玩家卡实时展示胜率与单步涨跌；支持切换挑战模式 / 实时教练模式，右侧栏提供渐进前瞻搜索建议与实时胜率走势图。
- **受限玩家交易 & 多难度人机**：
  - 复用 `catan-coach` 的受限玩家间交易规则（`ADR 0007`），重做双方资源步进报价弹窗；教练模式下回应报价时直接对比「接受 vs 拒绝」胜率。
  - 新增注册内置训练模型 AI：`COACH_MODEL`（大师 · 校准 LightGBM 胜率模型）与 `COACH_SEARCH`（宗师 · 模型 + 前瞻搜索），并提供 3 套一键开局预设（新手熟悉局 / 标准竞技局 / 宗师挑战局）。
- **赛后深度复盘工作台**：
  - 底部可折叠交互式 **4 人胜率走势图**（点击曲线跳转任意步数，标注红点重大失误，支持 `←` / `→` / `空格` 自动播放）；
  - **运气 vs 决策拆解面板**：按掷骰前后胜率差统计 4 位玩家累计运气值与最欧/最非回合一键跳转，统计决策准确率与 2–12 点骰子分布直方图（对比理论期望）；
  - **一键分叉试玩（What-if 沙盒）**：复盘任意历史步数点击「从第 X 步分叉试玩」，立即生成独立新局并开启教练模式接管继续对战。

## 一键启动

```powershell
.\start_studio.ps1
```

服务将在 `http://127.0.0.1:5001` 启动并自动打开浏览器（数据保存在 `~/.catan-coach/games.sqlite`）。

内置 LightGBM 模型适用于标准和锦标赛地图的四人局。三人局和迷你地图使用公开胜利点基线，大师与宗师改用启发式策略。挑战模式隐藏胜率时不请求实时胜率或时间轴。

## 对局与模型保护

- 升级后请重新启动服务并刷新已有页面。自定义客户端提交动作时，须在 `POST /api/games/<id>/actions?state_index=<当前步号>` 中携带最新步号。只有机器人回合可以提交空动作。收到 409 时重新读取最新局面，避免自动重试旧动作。
- 复盘时先等待选中步骤加载完成再分叉。未结束的存档在大厅只显示对手的公开分。时间轴在对局结束后仍按真人视角隐藏对手抽卡、弃牌和抢夺的私有结果。
- 即时分析按骰点和未知牌的可能结果加权。搜索使用独立随机源抽取符合公开手牌数量的模拟局面。更新模型或校准文件后，旧的分析缓存将失效。
- 训练时为候选模型使用独立文件名，避免与已安装模型共用校准文件。使用 `calibrate` 或 `adopt` 检查候选是否达到安装标准。

## Windows 中文路径兼容修复说明

1. `src/catan_coach/models/gbdt.py`：改用 Python UTF-8 读写 `model_str` / `model_to_string()`，绕过 LightGBM C API 在含中文路径下的读写报错。
2. `.venv/Lib/site-packages/_editable_impl_catan_coach.pth`：改为纯 ASCII 的动态路径注入代码，绕过 Python 3.11 在 Windows GBK 代码页下读取 UTF-8 `.pth` 的启动崩溃。
3. `src/catan_coach/engine/review.py`：缓存 JSON 显式使用 `encoding="utf-8"`。

## 开源协议与声明

- 本项目基于 [`bcollazo/catanatron`](https://github.com/bcollazo/catanatron) 与 [`JeFaisLeCafe/catan-coach`](https://github.com/JeFaisLeCafe/catan-coach) 二次开发，遵循 **GNU General Public License v3.0 or later（GPL-3.0-or-later）** 协议发布，详见根目录 [LICENSE](./LICENSE) 与 [docs/adr/0003-gpl-3-implications.md](./docs/adr/0003-gpl-3-implications.md)。
- *Catan* / 卡坦岛相关名称与商标归原版权方所有，本项目仅作开源学习、研究与非商业交流用途，与官方无隶属关系。

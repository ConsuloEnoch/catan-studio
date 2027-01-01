# Catan Studio v2.3.0 · 卡坦岛工作台

**[下载 Windows x64 单文件版](https://github.com/ConsuloEnoch/catan-studio/releases/download/v2.3.0/CatanStudio.exe)** · [下载航海美术素材包](https://github.com/ConsuloEnoch/catan-studio/releases/download/v2.3.0/CatanStudio-Art-2.3.0.zip) · [版本说明与 SHA-256](https://github.com/ConsuloEnoch/catan-studio/releases/tag/v2.3.0)

双击 `CatanStudio.exe` 后保留启动窗口，浏览器会自动打开大厅。顶部可以切换经典版和航海版，两种玩法均支持三人局与四人局。朋友用手机或电脑浏览器打开房主给的链接即可加入。

![海盗要塞大图。四座外岛有独立地貌，堡垒旁用阵营色显示耐久。](unified/docs/2.3.0/海盗要塞大图.png)

## v2.3.0 更新

- **航海美术**　九个剧本有了独立插画。海面、船只、中立岛和探索地块随穆夏、未来主义、极简主题变化。点「玩法 → 海图图例」可以查港口、织村、巡航线与要塞标记。
- **通用牌桌**　沿用经典版手牌、棋子、聊天和动作音效，采用航海版建造与交易方式。出发展卡、移动强盗与海盗会给出动画反馈。
- **回合和聊天**　每步思考默认 90 秒，可调到 30、60、120 秒或不限时。换回合时保留输入框、草稿和选区。聊天提示音可以单独关闭。
- **玩法与估值**　航海版保留 9 个剧本和 3 种海图规模。四人桌使用各自地图适配的模型，三人航海局按公开胜利点占比显示参考值。经典版保留教练、复盘和旧版地图。
- **升级**　退出旧启动器再运行新版即可继续原有通用版对局。更早的独立存档可通过「存档 → 导入旧存档」选择性复制。

[通用版说明与构建](unified/README.md) · [实机演示](unified/docs/2.3.0/航海美术演示.mp4) · [新旧画面对照与验收](unified/docs/航海美术验收.md) · [美术素材说明](unified/artwork/README.md) · [经典版手册](README_STUDIO.md)

## 经典版源码与历史说明

仓库根目录保留原经典版。以下启动命令仅运行经典版。构建包含两个版本的单文件程序请看[合并版构建步骤](unified/README.md#从工作区构建)。

![穆夏主题下的四人对局。左侧显示各席资源，右侧比较三条候选道路的估算胜率。](docs/screenshots/table-mucha.jpg)

### 经典版 v1.2.1 更新

- **最长道路计分**修正了环路、分叉、对手截断和并列时的判定。玩家面板会标明谁持有最长道路，奖励转移或收回时会显示分数变化。
- **联机实时胜率**默认关闭。房主开启后，全桌看到同一份基于公开信息的胜率估计。重连时保留房间设置。
- **旧联机复盘**仍保存在房主电脑上。新版首次打开旧对局时会按修正后的计分和估值重新生成即时报告。宗师和 GNN-S 报告需要房主重新选择并生成。

## 快速开始

**只加入好友的房间？** 直接在浏览器打开邀请链接，填写昵称即可。只有房主和单机玩家需要安装工作台。

准备好 Git、[uv](https://docs.astral.sh/uv/)、Python 3.11 或更高版本、[Node.js 24](https://nodejs.org/) 和 npm 11。在 PowerShell 中运行以下命令。

```powershell
git clone https://github.com/ConsuloEnoch/catan-studio.git
cd catan-studio
uv sync --locked
.\start_studio.ps1
```

首次启动会安装前端依赖并构建页面。浏览器自动打开 [本机大厅](http://127.0.0.1:5001/)。已有安装升级到 v1.2.1 后，也请在项目目录运行一次 `uv sync --locked`，然后重启服务并刷新页面。

| 想怎么玩 | Windows 启动方式 | 适用场景 |
| --- | --- | --- |
| 单机练习 | `.\start_studio.ps1` | 一名真人对战 AI，随时切换挑战或教练模式 |
| 局域网联机 | 双击 [start_multiplayer.cmd](start_multiplayer.cmd) | 好友连接同一可信局域网或虚拟局域网 |
| 公网联机 | 双击 [start_public.cmd](start_public.cmd) | 好友使用不同网络，通过 Cloudflare 临时隧道加入 |

其他平台可在项目目录运行 `uv run --locked catan-coach play` 启动单机。运行期间请保留终端窗口，结束时按 `Ctrl+C`。单机和局域网默认共用端口 5001，切换前先停止原服务。

## 邀请好友

1. **房主开桌。** 在联机大厅选择三人桌或四人桌，设定获胜点数，点击「创建并邀请好友」。
2. **分享链接。** 在房间内点「复制邀请链接」。局域网请选择好友能访问的网卡地址。公网只分享房间里的 HTTPS 邀请链接，终端显示的 `Private host link` 含房主凭证，请自己保留。
3. **安排席位。** 至少两位真人入座后即可开始。房主可以为每个空位单独选择 AI 和难度，剩余空位开局时自动补齐。大师和宗师默认知道对手的资源种类与数量，可在开局前逐席关闭。
4. **选择是否显示胜率。** 默认关闭。房主可以在等待室切换「全桌实时胜率」，开局后也能点顶栏「胜率」随时切换。全桌看到同一份基于公开信息的估计。
5. **一起玩。** 用聊天气泡发消息或表情，点「回应」说明想换的资源。掷骰后可以看到资源从地块飞入手牌，建造时可以看到支出。点喇叭开启音效，或用「跳到最新」跳过连续动作。

用原浏览器和原地址可以重连。公网临时隧道重启后地址可能改变。需要跨天续局时，建议使用[固定域名](README_STUDIO.md#公网)。请勿把单机或局域网端口直接暴露到公网。

## 复盘示例

**如果第 17 步没有用两张木材换一张砖，会怎样？** 在[这场单机复盘](docs/screenshots/review-17.jpg)里，点击右侧的港口交易记录，回到交易前一步，选择「从第 X 步分叉试玩」。新局会单独保存，原来的对局仍可回看。

- **单机练习**可以查看开局选点热力图、比较交易与建造方案，弃牌前还能预览整组建议和剩余手牌。
- **好友对局**结束后，由房主在「赛后复盘」中选择模型并点「生成并共享」。全桌可以按胜率曲线定位关键回合，对照失误、骰点和资源产出。联机复盘不提供分叉试玩或替代走法。
- **报告续算**由房主电脑负责。离开页面后计算会继续，服务重启后可在已保存的报告中恢复进度。

## 棋盘主题

顶栏的调色板可以切换穆夏、未来主义和极简主义。每位玩家独立选择，同一局面的地块、数字、港口和可选行动保持一致。下面两张图与页首使用同一局面。

| 未来主义 | 极简主义 |
| --- | --- |
| ![未来主义主题，深蓝海面与斜向色块](docs/screenshots/table-futurism.jpg) | ![极简主义主题，浅蓝海面与几何地块](docs/screenshots/table-minimal.jpg) |

## 模型和存档

v1.2.1 随附[校准后的 LightGBM 模型](docs/model.md)，用于标准和锦标赛地图的四人局。三人局和迷你地图按公开胜利点估算胜率。宗师前瞻会模拟后续走法，**GNN-S** 是四人标准 10 分局可选的搜索策略，需另备兼容权重。仓库不包含本地预览权重和训练数据。详见[策略配置](docs/studio-v2.md)与[评估结果](docs/studio-v2-acceptance-run01.md)。

| 数据 | 房主电脑上的位置 |
| --- | --- |
| 单机和局域网对局 | `~/.catan-coach/games.sqlite` |
| 公网房间 | `~/.catan-coach/public/rooms.sqlite` |
| 聊天 | 每个房间在内存中保留最近 80 条，重启服务后清空 |

备份时，先停止服务，再复制整个 `~/.catan-coach/` 目录，以便同时保留模型版本和复盘报告。

## 开发与验证

后端使用 Python，前端使用 React 和 TypeScript。完成上面的安装后，可在仓库根目录运行以下命令。若尚未启动过工作台，先在 `web/` 目录执行一次 `npm ci`。

```sh
uv run --locked pytest
uv run --locked ruff format --check .
uv run --locked ruff check .
uv run --locked mypy
npm --prefix web run build
npm --prefix web test -- --run
```

[领域术语](CONTEXT.md) · [架构决策](docs/adr/) · [策略实验](docs/experiments/README.md) · [训练与验证](docs/studio-v2.md)

<details>
<summary>命令行策略对照与模型训练</summary>

用示例计划运行一次策略对照，在本地生成报告。

```sh
uv run catan-coach lab run docs/examples/strategy-lab.json --out data/experiments/smoke
uv run catan-coach lab report data/experiments/smoke
```

训练候选模型时，将模型和校准文件保存在独立目录。用现役模型作对照，评估通过后再决定是否更换。

```sh
uv run catan-coach corpus --games 1000 --players model --model model.txt --out data/corpus-next
uv run catan-coach train --corpus data/corpus-next --out data/model-next.txt
uv run catan-coach calibrate --model data/model-next.txt --corpus data/corpus-next --installed model.txt --out data/model-checked.txt
```

</details>

## 致谢与许可

本项目基于 [Catan Coach](https://github.com/JeFaisLeCafe/catan-coach) 和 [Catanatron](https://github.com/bcollazo/catanatron) 开发，采用 [GPL-3.0-or-later](LICENSE)。Catan Studio 是非官方项目，相关商标归各自权利人所有。

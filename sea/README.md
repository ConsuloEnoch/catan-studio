# 航海版 V2

推荐使用[合并版](../unified/README.md)游玩。这里保留完整的四人航海规则、房间服务、浏览器客户端、测试及胜率模型。合并版的触控优化由 [unified/tools/mobile](../unified/tools/mobile) 在构建时应用，两套游戏共享一个手势控制器。

- [剧本和规则](docs/航海版操作指南.md) · [胜率模型](docs/航海版模型.md) · [验证记录](docs/航海版验收.md)
- [Colab 训练笔记本](Sea-Expedition-Colab.ipynb) 内置采样与训练时使用的代码、旧版对照权重，不需要真人存档。仓库保留了分区统计和实机评估摘要，未包含原始对战数据、临时日志或私有存档。
- `model/voyage.txt` 与其校准文件用于 25 种组合。海岬远航和四岛航线中型地图沿用 `model/sea.txt` 与其校准文件。

## 单独运行和测试

在仓库根目录执行 `uv sync --locked --python 3.11` 后，使用 PowerShell 启动单独的航海版。

```powershell
cd sea
..\.venv\Scripts\python.exe -m voyage
```

关闭服务后，在同一目录执行 `..\.venv\Scripts\python.exe -m pytest voyage/tests` 运行回归测试。独立启动器和网页只针对单独的航海版。合并版启动、联机设置和存档导入以仓库根目录说明为准。

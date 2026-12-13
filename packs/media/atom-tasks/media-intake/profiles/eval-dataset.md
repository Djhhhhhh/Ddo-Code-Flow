### 采集 Profile：`eval-dataset`（评测与实验数据集，原生兼容 `eval/bench`）
- **采集动作**：定位评测轮次目录（如 `.ddo/eval/runs/<roundId>/` 与 `.ddo/eval/reports/<roundId>/`），读取 `round.json`、`summary.md`、`card-*.md`、`metrics/*.json`、`review/review-result.json` 及截图/GIF 资产。
- **结构化要点（Phase 2 兼容硬要求）**：
  - 区分双臂（`armMode: "dual"`）与单臂（`armMode: "single"`）口径，单臂不得虚构对照倍率；
  - 将关键结果层指标、过程信号与 token 消耗整理为 `metricsTables[]`（保留 `▲`/`▼`/`◆` 方向符与真实 `sourceRef`）；
  - 将代表性对比截图（`*.png` / `demo.gif`）复制到 `<runDir>/assets/` 并登记到 `visualAssets[]`；
  - **强制透传三段诚实边界声明**（小样本声明[按实际题数 n 参数化]、诚实边界声明、单/双臂 token 口径声明）至 `disclaimers[]` 并全部标记 `mandatory: true`。

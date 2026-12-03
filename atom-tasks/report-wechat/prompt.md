# report-wechat

> F2 公众号报告物料的**薄编排**任务：定位轮次 → 前置检查 → 调用唯一渲染入口 → 写留痕 → 送审。
> 所有格式与内容规格由渲染器/模板承载，唯一事实源 = `eval/bench/docs/report-contract.md`（§5 为 F2 专项契约）；
> 本任务不调整规格、不手填产物、不在提示词或模板里重算评测结论。

## 指令（薄编排五步）

1. **定位轮次**：读 runDir 的 `eval-result.json`，取 `round_id` 与 `publish_dir`；
   仓库根 = `state.dirs.tasksDir` 的上一级（同 eval-run 口径，≠ state.dirs.projectRoot）。
   字段缺失即停止并报告，不猜测轮次。

2. **前置检查**（VA-01）：核对同轮次前置产物——`<publish_dir>/report-draft/draft-<round_id>.md`
   存在（审阅底稿已生成）；`<仓库根>/.ddo/eval/runs/<round_id>/report-brief.json` 存在（对齐稿）。
   并读 `<仓库根>/eval/bench/docs/report-contract.md`（入口用法与口径）。任一缺失 →
   停止并报告缺失事实，不代生成、不改参重试。

3. **执行唯一渲染入口**（VA-02）：

   ```
   node <仓库根>/eval/bench/cli.js report --form wechat --round <round_id>
   ```

   渲染为秒级任务，直接前台执行；exit 非 0 时原样转述 stderr（exit 1 = 前置/轮次/数据/模板/导出问题，
   exit 2 = 用法错误）。不改参重试、不手工拼接模板、不代生成 PNG。

4. **写留痕**（VA-10）：按 stdout JSON 逐字写 runDir 的 `report-result-wechat.json`
   （字段见 output schema，含可选 `inputs` 来源摘要：alignment / draft / contractRevision / round）；
   `command` 逐字记录步骤 3 实际命令；分段、跳过、缺资产、无页面题等异常如实记 `notes`。
   留痕只记录「已生成」，不写「已上传/已发布」。

5. **送审**（VA-12）：进相位 02 确认门，呈现 `publish_dir/report-wechat/` 实际产物清单
   （cover-round.html/.png、article-<q>.html[(-part<N>).png]、shots/）、skipped 与 notes 如实说明；
   单臂 hybrid 题另呈现复核结算状态行（review-result 的 status/score 与复核者身份；
   未结算如实说明，不虚构读数）。
   **同意 ≠ 上传/发布**；修改 = 重跑步骤 3（确定性渲染，同轮次同输入可安全重跑，保留上次留痕）；
   提问不改变确认状态。

## 边界

- 规格问题（尺寸/内容/安全）如实记 `notes` 送审，不就地绕过、不修改模板代偿。
- 历史轮次既有产物只读；本任务只在 `report-wechat/` 子目录写文件、只在 runDir 写留痕。
- 渲染、人工确认、上传、发布是分离状态；本任务只覆盖前两者，后两者不由本任务宣称。

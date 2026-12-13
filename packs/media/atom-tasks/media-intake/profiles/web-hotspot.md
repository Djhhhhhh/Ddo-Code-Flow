### 采集 Profile：`web-hotspot`（Web Search 热点汇总与趋势观察）
- **采集动作**：针对目标议题发起多轮 Web 检索，优先采集一手官方公告、Release Notes、技术博客或公开数据，过滤二手搬运与无出处传闻。
- **结构化要点**：
  - 每条外部事实标 `evidenceType: "verified_web"`，必填 `sourceRef`（权威来源 URL 或标题+站点）与 `retrievedAt`（`YYYY-MM-DD` 检索日期）；
  - 不同来源存在矛盾或信息未核实时，如实记录到 `gaps[]`，不自行脑补结论；
  - 提炼的个人趋势判断单独标 `evidenceType: "user_claim"`，与客观报道严格分离。

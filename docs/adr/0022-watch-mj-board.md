# 来源监控扩展到榜单（Midjourney 探索榜）

来源监控的第三种容器：**榜单**。盯 Midjourney 官网探索榜，按间隔跑「采集 → 打标 → 导入」，把还没入过库的样本导进 `MJ 社区样本`。用的是 `npm run collect:mj` 那三步现成的实现，不重写采集器——变的只是「谁来触发、多久一次、失败挂在哪个对象上」。

## 六个取舍

1. **榜单也做成监控对象（`kind = board`），而且只有一个**。`sourceId` 写死 `mj-explore`（它同时是库内 `origin.system` 的值），`platform` 是 `midjourney`，集合写死 `MJ 社区样本`。表上 `(platform, kind, sourceId)` 唯一索引直接拦重复添加，页面上没有「加第二个榜」这条路——现在采集器只支持 `feed=top`，留一个 feed 参数就是给不存在的东西造字段。集合写死是因为打标池按集合绑（`pools/mj.json`），让同一个榜的样本散进几个集合，词表就对不上了。

2. **判增看「库里有没有这个 job.id」，不看时间**。榜一天换几次，同一条作业会连续几天在榜上，也会掉下去再回榜。按 `enqueue_time` 水位判会把这批回榜的当新条目重导一遍，还会因为榜单是排名序而不是时间序漏掉本该导的。这与收藏夹同构（ADR 0021 的判增口径），`watermark` 在榜上只做展示：显示「榜上最新一条的生成时间」。

3. **三步都算巡检，打标非致命**。采样样本只有 `prompt`、没有正文（ADR 0019 核对过：`MJ 社区样本` 921 条全有提示词、零条正文），三轴标签（`styles / subjects / topics`）是入库前补的，不进这一步就等于让新样本长期没有标签。打标是 LLM，挂掉不该连图都进不了库——与 `tools/collect-mj.mjs` 现成的分级一致（采集失败中止、打标失败只警告、导入失败中止）。失败原因写在该对象的状态里，素材照常入库。

4. **只导社区样本，不碰「我的素材」**。`import-mj.mjs` 原本一次导两类（社区样本 + `我的素材`），巡检加了 `samplesOnly` 只走前一类。「我的素材」是自己写的，不是被监控的外部来源；巡检去写它，以后排查「库怎么变了」会多一条永远不该出现的嫌疑。

5. **采集阶段跳过库内已有作业的图下载**。采集器按 14 天窗口管理 `public/explore/` 下的图，超窗就删；一条作业 15 天后仍在榜上，它的图会被重新下载一遍，而导入时又会因为 `origin.id` 已存在而跳过——纯浪费。轮到几百张图时这不只是流量：多撞几次 Cloudflare 就可能把整轮拖成 `blocked`。所以 `collectExplore` 收一个 `skipIds`，巡检把库内已有 id 传进去。

6. **拿不到榜算「被风控」，其余算「失败」**。`blocked`（卡片上叫「被风控」）与 `error` 的区分在 B站 上是风控码，在榜上是「一条都拿不到」——Cloudflare 挑战、接口返回空数组。这两类要分开处置：一个是等一等再跑，一个是自己去看看接口是不是变了。

## 数据落在哪

- `watch_targets`：新增的行 `kind='board'`、`platform='midjourney'`、`sourceId='mj-explore'`；**不加列、不改索引**（ADR 0021 已经加过 `kind`）。
- 采集产物仍写 `library/mj-workspace/`（页面不暴露页数与窗口天数，固定 4 页 / 14 天），打标结果写同一工作区的 `config/explore-tags.json`，导入把图硬链接进 `library/gallery/mj/`。
- 入库来源边界：`origin.system='mj-explore'`、`origin.id=作业 id`，判重键就是作业 id。

## 巡检一轮

```
collectExplore({ root: <library>/mj-workspace, pages: 4, windowDays: 14, skipIds: 库内已有 job.id })
   ↓ 失败 → blocked / error，本轮结束
spawn node tools/mj/tag-explore.mjs --root <workspace>      打标（失败只警告）
   ↓
importMj({ mjRoot: <workspace>, libraryDir, samplesOnly: true })
   ↓
markWatchRun                                                状态 / 新增数 / 水位 / 下次时间
```

进度按阶段报（采集 1/3、打标 2/3、导入 3/3）：一轮能跑十几分钟，没有进度条的话页面上就是一张「运行中」的静止卡片。

## 卡片上那些数字是怎么来的

- 第二格从「有正文」换成「有提示词」：榜的样本没有正文，`body` 恒为空，照搬只会显示一个永远为 0 的格，看着像坏了。
- 「已入库」「有提示词」按 `origin.system` 归堆（空间看 `origin.up.mid`、收藏夹看 `origin.album.id`），排除回收站，**现算不落库**。
- 其余格子（上次新增 / 间隔 / 最新条目 / 下次）与另两种容器一致。

## 已知边界

- 页数（4）与窗口（14 天）写死。要改去命令行：`npm run collect:mj -- --pages N --window N`。
- 一轮会跑十几分钟（几百张图），巡检串行，排在它后面的对象会等。这是有意的：并发就是同时抢 Cloudflare 和其它平台的风控额度。
- 打标要 `.env` 里的 `MJ_DECOMPOSE_*`。没配就是每轮挂一条「打标失败」警告，素材照样入库、标签空着。
- 榜单接口是源站的匿名内部接口（不是公开文档里的 API），字段换过一次（`--stylize` / `--chaos` 被拆成结构化字段）。它变了的表现是卡片上一直 `error`，不是悄悄空转。
- 命令行等价入口：`npm run collect:mj`（手动全量：采集 + 打标 + 导入）、`npm run watch:once -- --all`（跑所有到点的监控对象，含榜）。

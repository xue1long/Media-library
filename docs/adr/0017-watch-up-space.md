# 来源监控：盯 UP 主空间，按间隔把新视频导进来

> 已被 [0021](./0021-watch-favorites.md) 扩展：监控对象现在也支持收藏夹（B站 / 小红书 / 抖音），表里多了 `kind` 维度，收藏夹的判增不看水位而看「库里有没有这个 origin.id」。本文记录的是「只做 B站 空间」那一版的决定，不再改写。

侧栏多一个「来源监控」页：贴 `https://space.bilibili.com/<mid>`、选集合与间隔，服务端按间隔巡检这个 UP 的新视频，把元数据（和 AI 字幕）导进素材库。

## 三个取舍

1. **定时器在服务端进程里，不装系统计划任务**。需求是「在页面里设置定时」，所以定时必须存在于产品里，不能依赖 agent 或外部调度器在线；代价是服务关了就停（下次启动会立刻补跑到点的对象）。留了 `npm run watch:once` 作为命令行等价入口，排查和外部调用都走它。
2. **用「水位」判新增，不做全量比对**。水位 = 已抓到的最新 `pubdate`，存 `watch_targets.watermark`，只进不退。首次没有水位 → 全导；之后只导比水位新的。这比"每次翻全量再和库比对"省几十倍请求，也避开"库里没有但平台有"和"平台有但不在这个 UP"两种误判。
3. **UP 主的投稿列表必须 WBI 签名 + 登录态**。实测匿名打 `/x/space/arc/search`、`/x/space/wbi/arc/search` 都是 `-412 request was banned`，补 `buvid` 也不行，动态流接口是 `-352 风控校验失败`；带上 `library/bili-cookies.txt` 后 `code: 0`。所以监控和字幕共用同一份登录态，没有登录态时巡检直接报错、不打接口。

## 数据落在哪

- 新表 `watch_targets`（`server/db.mjs`）：`platform / sourceId / name / collection / tags / intervalHours / subtitles / enabled / watermark / nextRunAt / lastRunAt / lastStatus / lastError / lastImported / createdAt`。schema 只增表，不动既有列。
- 视频进「视频转录」（或你在表单里选的集合），`origin.up = {mid, name, spaceUrl}` 记来源，`origin.album.id = up:<mid>` 沿用快照契约里的来源边界。
- 正文按 `字幕 > 列表简介` 的顺序填，且**只填空**：已经有正文的素材不被顶掉；`origin.subtitle` 记字幕状态，重跑跳过已抓到的。

## 巡检一轮发生了什么

```
fetchSpaceVideos(mid)  → 按 pubdate 倒序翻页（默认最多 10 页 / 300 条）
  ↓ 过滤 published_at > watermark
syncAlbum(内存快照)    → 幂等入库 + 封面 + 字幕
  ↓
markWatchRun           → 状态/新增数/水位/下次时间
```

单次巡检失败只影响这一个对象（`lastStatus = error`，`lastError` 写明原因），到点照排下一次；撞风控是 `blocked`，同样不连坐。

## 已知边界

- 只做了 B站 空间。`server/watch.mjs` 里 `PLATFORMS` 是注册表，加平台 = 加一条「取列表」的实现 + 一个 `space` 输入解析。
- 首次全导受 `--max-pages`（默认 10 页 = 300 条）兜底；超过部分不会自动补，报告里能看到 `total` 与实际导入的差额。
- 巡检是串行的（一次只跑一个对象），避免并发打同一个接口被风控。

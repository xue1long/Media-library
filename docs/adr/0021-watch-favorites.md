# 来源监控扩展到收藏夹（B站 / 小红书 / 抖音）

来源监控从「盯一个 B站 UP 主空间」扩成「盯一个容器」：UP 主空间，或者一个收藏夹。收藏夹来自 `tools/favorites/albums.json`（那儿已经是「哪个收藏夹 → 进哪个集合」的唯一真源），页面上先选来源类型、再选收藏夹、填间隔即可，不用再写一套平台解析器。

## 四个取舍

1. **监控对象按「平台 × 容器类型」两维**。表里加 `kind`（`space` / `album`），唯一键从 `(platform, sourceId)` 变成 `(platform, kind, sourceId)`；老库按 `space` 补列、旧索引按列重建（`ensureWatchIndex`）。不把两维塞进 `platform` 字符串，是因为取列表器、`originSlot`、行内链接形状都由 `kind` 决定，`switch` 里做字符串前缀判断迟早写错。B站 的 mid 和收藏夹 fid 都是数字，只按 `(platform, sourceId)` 唯一会把两个来源判成重复。

2. **收藏夹的判增不看时间，看「库里有没有这个 origin.id」**。收藏夹列表按**收藏时间**倒序，不是发布时间；把一条发布很早的老视频收进收藏夹时，它的发布时间可能比水位还旧，用发布时间水位判会永久漏掉。所以收藏夹巡检：拉全量列表 → 只给库里没有的条目开详情页／下字幕 → 其余交给同步器幂等跳过（值不变就零写入）。`watermark` 对收藏夹降级成「上次看到的最新条目时间」，只做展示。UP 主空间保持原样（按发布时间倒序，用水位）。

3. **三个平台的采集方式沿用 `tools/favorites` 现成的，不重写**：B站收藏夹是公开接口（纯 `fetch`，免登录）；小红书必须起 Python+Playwright 采集器（列表接口由站点签名，裸 `fetch` 406），服务端巡检时按需 `spawn` 一次 `collect/xhs.py --album <source>`，10 分钟内刚采过的快照直接复用，超时/验证码记 `blocked` 或 `error`；抖音**本仓库没有采集器**——它的产物由 `bilibili-subtitle-fetch` 的 CDP 脚本产出（要人工开着已登录的 Chrome），所以抖音这条是「半自动」：只读那份产物，超过 `2 × 间隔` 没更新就照常入库、但把「去重采一次」写进该对象的状态里。不假装成功，也不偷偷起浏览器去抢用户的 Chrome。

4. **首次巡检只给最近的一批开详情页**（`detailLimit`，默认 50，每轮上限，0 = 不限）。首次没有水位就对整份快照全量入库；但小红书一个几百条的专辑如果每轮都逐篇开详情页，等于自己把验证码撞满。超出的条目照库里的既有语义标 `index-only`（有链接、没正文），**不自动回头补**——要补就手动跑一次 `npm run sync:fav -- sync --album <名>`。

## 数据落在哪

- `watch_targets` 新增 `kind`（`space` / `album`）与 `detailLimit`（默认 50）；唯一索引按 `(platform, kind, sourceId)` 重建。schema 只加列、不重建表。
- 收藏夹对象复用 `albums.json` 的 `collection` / `tags` 作为默认值（页面上可改，改了只写 `watch_targets`，不动配置文件）。
- 入库仍走 `syncAlbum`，来源边界记在 `origin.album = {id, title, noteCount}`，判重键 `<platform>:<平台id>`。`server/watch.mjs` 只编排，不碰 `tools/favorites` 的既有契约（`albums.json` 格式、快照格式、`syncAlbum` 参数都没变）。

## 巡检一轮发生了什么

```
kind=space  fetchSpaceVideos(mid)        → 按 pubdate 倒序，过滤 published_at > watermark
kind=album  acquireSnapshot(platform)    → B站：公开接口翻页
                                          小红书：复用 10 分钟内的快照，否则 spawn 采集器
                                          抖音：读外部仓库的产物（太旧 → 状态里提示重采）
   ↓ 只给「库里没有的 origin.id」开详情页，一轮最多 detailLimit 条
syncAlbum(内存快照)                      → 幂等入库 + 封面 + 字幕（B站）
   ↓
markWatchRun                             → 状态/新增数/水位/下次时间
```

## 卡片上那些数字是怎么来的

- 卡片排进现有的 `.asset-grid`，卡内是 2×3 的数字格：已入库 / 有正文 / 上次新增 / 间隔 / 最新条目 / 下次。
- 「已入库」「有正文」是**现算**的派生量：一条 `json_extract` 查询按来源边界归堆（空间看 `origin.up.mid`，收藏夹看 `origin.album.id`），排除回收站，`body` 非空才算有正文。不落库、不加列——存下来的计数会和素材的增删脱节。
- 正文覆盖率的分母就是「已入库条数」，所以同一张卡上两个数字同分母，读起来自洽。
- 特意**没做**「平台标注总数 / 差额」：那需要给 `watch_targets` 加一列把每轮的 `noteCount` 写下来，而它只在「对不上账」时才用得上。
- 运行中的进度条按 `progress.processed / total` 填充，其余时候是静的灰条；`lastError` 压两行、`title` 给全文（错误常常是一整条路径，直接铺开会撑破卡片）。
- 卡片顺序沿用 `createdAt`，不做「异常置顶」：位置稳定比状态排序更有用，状态徽标本来就在卡面上。

## 已知边界

- 抖音无法无人值守：采集依赖你手动开着的 Chrome（CDP）。要全自动得单独做一套浏览器自动化+签名，是另一个工程。
- 小红书巡检会真的起 headless Chrome（`python` + `playwright`，复用 `library/xhs-cookies.txt`），一次可能几分钟；巡检串行（一次只跑一个对象），避免抢浏览器和撞风控。
- `detailLimit` 之外的条目不会自动补正文；字幕只对 B站 有意义，其余平台表单里不显示这个开关。
- 命令行等价入口 `npm run watch:once -- --all` 一并跑收藏夹对象；`--add` 仍只加 UP 主空间（加收藏夹改 `albums.json` 后在页面上选）。

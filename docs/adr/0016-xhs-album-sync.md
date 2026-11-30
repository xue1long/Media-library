# 小红书专辑同步：浏览器截接口取快照，Node 只读快照入库

把小红书收藏专辑「教程」（`6940b400000000001103e85d`，`boardInfo.noteCount = 1050`）里的笔记元数据同步进「视频转录」集合。库里已有 956 条这批笔记（ADR 0010 的 CSV 时代进来的），全部缺发布时间，正文一条没有；缺口约 94 条是新收藏的。

四个取舍：

1. **必须用浏览器，且必须登录**。board 的列表接口（`/api/sns/web/v1/board/note?board_id=…&num=30&cursor=…`）由站点 JS 签名，裸 `fetch` 一律 406；游客态一律 `{"code":-104,"msg":"您当前登录的账号没有权限访问"}`。实测：`library/xhs-cookies.txt` 与四个 Chrome profile 都是 guest，手机端 SSR 只给首屏 10 条且**不含 `xsec_token`**，没有 token 的笔记页直接落 `/404/sec`。所以"纯 Node fetch 翻页"走不通，采集只能在浏览器里做。
2. **截站点自己的响应，不解析 DOM**。既有的采集仓库（`bilibili-subtitle-fetch`）走"注入 JS → 解析 `section.note-item` → 从 `a[href]` 抠 token → 边滚边 POST"，约 200 行且依赖 2026-11-18 的选择器。这里改成挂着 `page.on("response")` 滚页，把 `board/note` 的响应体攒下来按 `note_id` 合并：不写一个选择器，改版不容易崩，还顺带拿到列表级字段（标题、作者、发布时间、互动数、封面、是否视频、token）。
3. **两段式，Node 侧不碰浏览器**。`tools/favorites/collect/xhs.py` 只产快照 `reports/xhs-board-<专辑>-<日期>.json`；`tools/favorites/sync.mjs` 只读快照。快照格式因此是这个工具对外的**唯一契约**（`{board, notes[], capturedAt}`），入库逻辑能用假快照做测试，采集失败也不会写出半个库。专辑与集合的对应关系在 `tools/favorites/albums.json` 里：加一个收藏夹是加一条配置，不是改代码。
4. **简介要逐篇开详情页，但只给缺正文的**。列表没有简介和话题标签，只有详情页有。首次约 1,050 次请求（有 token 才能开），被风控连续拦 4 次就整体停手，重跑同一条命令继续——因为落库是幂等的，已经写好的不会重写。

## Considered Options

- **纯 Node fetch 翻页**：被 406/-104 挡死，且没有 token 就开不了详情页。除非逆向 `x-s` 签名。
- **照抄 DOM 注入路线**：能跑（939 条/3 分钟），但多一层虚拟列表行为与选择器维护，且还要把数据 POST 回本地服务。
- **给库里已有 956 条逐篇补简介**：首次多花 20 分钟换旧素材的简介，价值低于先把 94 条新笔记收齐；增量重跑自然会补上（只补 `body` 为空的）。
- **专辑名进标签**：`教程` 不在打标池 `pools/bili.json` 的 59 个标签里，挂上去就是池外标签；专辑是来源属性，记进 `origin.album`。

## Consequences

- **示例状态**：`origin.system = 'xhs-board'`，`origin.id = xiaohongshu:<noteId>`（与 ADR 0010 的既有 956 条同键，所以能对上并被更新）；`origin.token` 存当下有效的 `xsec_token`，`origin.boardUrl` 存不过期的专辑内页链接——token 数周即失效，`source` 仍是带 token 的 `/explore` 地址，失效后只有 `boardUrl` 还能在登录浏览器里打开。
- **字段口径**：笔记简介进 `body`（CONTEXT 的「正文」），点赞/收藏数拼进 `desc`（不新增列），话题标签进 `tags`（导入标签，不进池），无正文标 `status='index-only'`。
- **`updatedAt` 只在字段真变时才动**：同步不该把一百多条素材刷到「最近使用」最前面；同一份快照重跑必须零写入，这是幂等的硬指标。
- **人工字段优先**：`dirty` 里记着的字段永不被覆盖；其余字段只补空。已移出专辑的笔记只进对账清单，同步不删任何素材。
- **库不会因此改变结构**：没有新列、没有新表，`schemaVersion` 不变。

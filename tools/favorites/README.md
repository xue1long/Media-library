# 收藏夹同步

把外部平台的一个「收藏夹」同步进素材库的某个集合。当前支持 **小红书专辑**、**抖音收藏夹**、**B站收藏夹**。

```
采集（平台各异）                          入库（平台无关）
collect/xhs.py   浏览器截接口 ─┐
platforms/douyin 读采集仓库产物 ┼─► 快照 JSON ─► sync.mjs ─► library/atlas.sqlite
                                ┘   （唯一契约）    幂等、可反复跑
```

## 一次跑通

```bash
npm run sync:fav -- login      # 只用小红书时：扫码一次，登录态写回 library/xhs-cookies.txt
npm run sync:fav -- all        # 以后：采快照 + 入库。日常就这一条
npm run sync:fav -- collect    # 只采快照
npm run sync:fav               # 只入库（不碰浏览器）
```

选范围：`--album 教程`、`--platform douyin`、`--platform 小红书`（`xhs`/`小红书`/`dy`/`抖音` 都认）。

补历史字段时加 `--backfill`：只填空、**不动 `updatedAt`**，避免一次补旧账把上千条素材刷到「最近使用」最前面。

B站 顺手下 AI 字幕进正文（要先 `login` 拿到 SESSDATA，约 3 个请求/条，全量慢）：

```bash
npm run sync:fav -- login --platform bilibili
npm run sync:fav -- sync --platform bilibili --subtitles --backfill
```

```bash
npm run sync:fav -- sync --platform douyin --backfill
```

只要元数据不要小红书正文（快很多、也不容易撞验证码）：

```bash
npm run sync:fav -- sync --no-details
```

## 三个平台差在哪

| | 小红书专辑 | 抖音收藏夹 | B站收藏夹 |
|---|---|---|---|
| 采集 | 必须浏览器：列表接口由站点 JS 签名（裸 fetch 406），游客态 `-104`；手机端 SSR 只给 10 条且无 token | **不用浏览器**：采集仓库的 `data/douyin_favorites.json` 转一下 | **不用浏览器、不用登录**：`/x/v3/fav/resource/list` 是公开 JSON，纯 `fetch` 翻页 |
| 简介/正文 | 只在详情页 → 逐篇开页，会撞验证码 | **列表里就有**（`desc`） | 简介在列表（`intro`）；**AI 字幕另有接口**，要登录（见下） |
| 发布时间 | 列表里就有（`create_time`） | 列表里就有 | 列表里就有（`pubtime`） |
| 鉴权 | `xsec_token`，数周失效 | 无 | 无（`media_id` 就是收藏夹 id） |
| 失效条目 | 页面直接打不开 | `desc` 空 | `attr≠0` 直接丢 |
| 判重键 | `xiaohongshu:<note_id>` | `douyin:<aweme_id>` | `bilibili:<bvid>` |
| 判重对得上老数据 | ✅ | ✅ | ✅ |

所以只有小红书要登录和浏览器；抖音、B站的「采集」都是一次网络请求就完事，`--no-details` 对它们无意义（本来就不开页）。

## 加一个收藏夹

改 `albums.json`，一条一行语义，不用碰代码：

```json
{ "platform": "xiaohongshu", "name": "教程", "source": "</board/<这段> 的 id>", "collection": "视频转录", "tags": ["小红书"] }
{ "platform": "douyin",      "name": "教程", "source": "教程",                    "collection": "视频转录", "tags": ["抖音"] }
{ "platform": "bilibili",    "name": "教程", "source": "<收藏夹页 fid= 后面那段>",  "collection": "视频转录", "tags": ["B站"] }
```

`source` 是平台侧的容器：小红书是 board id，抖音是收藏夹名，B站是收藏夹 `fid`（`space.bilibili.com/<mid>/favlist?fid=<这段>`）。`name` 决定快照文件名和 `--album`。
B站忘了 fid 的话：`GET https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=<mid>` 会把所有收藏夹连 id 一起列出来。

## B站 AI 字幕

`--subtitles` 会为每条视频走三步：`x/web-interface/view` 取 `cid` → `x/player/v2` 取字幕清单 → 下字幕 JSON 拼成纯文本。

- **必须登录**：匿名时 `/x/player/v2` 的 `subtitles` 是空的（`allow_submit: false`）。登录态从 `library/bili-cookies.txt` 读，用 `login --platform bilibili` 从一个已登录的 Chrome profile 导出。
- **只给没有正文的素材抓**：已经有 `body` 的一律跳过——老数据里那份 AI 摘要不会被字幕顶掉，人工写的更不会。
- 正文来源顺序：字幕原文 > 列表简介 > 详情页简介（三者都只在 `body` 为空时才填）。
- 断点续跑：拿到就写 `origin.subtitle.state = 'ok'`，重跑直接跳过。撞 `-412/-509/-799` 连续 4 次整体停手。
- 形态是纯文本、一句一行，没有时间轴（库里没有播放器能消费时间轴）。

## 字段落点

| 平台字段 | 库字段 |
|---|---|
| 笔记 id | `origin.id = <平台>:<id>`（判重键） |
| 收藏夹 | `origin.album = {id, title, noteCount}`，**不进标签**（收藏夹是来源，不是内容） |
| 标题 / 作者 | `title`（截 40 字）/ `author` |
| 发布时间 | `publishedAt` |
| 链接 | `source`（小红书带 `xsec_token`；抖音 `/video/<id>` 或 `/note/<id>`）；`origin.boardUrl` 存不过期的兜底链接 |
| 简介 / 字幕 | `body`（字幕优先；拿不到就空，标 `index-only`） |
| 字幕状态 | `origin.subtitle = {state, lan, at}` |
| 话题标签 | `tags`（小红书要开详情页才有；抖音的在 `desc` 里，目前不拆） |
| 点赞/收藏 | 拼进 `desc`，不新增列 |

## 三条不变量

1. **重跑零写入**：值没变的笔记不进 patch，`updatedAt` 不动（否则一次同步会把上百条素材挤到「最近使用」最前）。补历史字段用 `--backfill`，同样不碰 `updatedAt`。
2. **人工字段优先**：`dirty` 里记着的字段永不被覆盖；其余只补空。
3. **不删东西**：库里挂着这个收藏夹、但快照里已经没有的，只进对账清单 `missingFromSnapshot`，同步没有删除权。

## 目录

```
tools/favorites/
├─ cli.mjs              统一入口：login | collect | sync | all
├─ sync.mjs             平台无关的导入器 + 配置/快照定位
├─ albums.json          收藏夹 → 集合的映射
├─ lib.mjs              小红书页面级工具（cookie 罐、SSR 解析、风控判据）
├─ collect/xhs.py       小红书采集器（浏览器，唯一需要 Python + Playwright 的文件）
└─ platforms/
   ├─ xhs.mjs           URL / 来源 / 详情页抓法
   ├─ douyin.mjs        URL 规则 + 收藏产物 → 快照的适配
   ├─ bilibili.mjs      URL 规则 + 公开接口翻页采集
   └─ index.mjs         平台注册表与别名
```

## 出问题怎么办

| 症状 | 处理 |
|---|---|
| `登录态失效（/me 返回 guest）` / 退出码 2 | `npm run sync:fav -- login` 重扫 |
| 退出码 3、`接口 -104` | 登录态失效，或这个专辑不属于该账号 |
| 采集到 0 条但没报 -104 | 检查 `source`；或加大 `--max-rounds` |
| `detailFailed` 里是 `/website-login/captcha` | 撞验证码了。等十几分钟，或 `--gap 4000`；已写的不会重写 |
| B站 `coverFailed` 是 HTTP 403 | 封面 Referer 不对（各平台 CDN 校验不同），已按平台带 Referer；自己改下载器时别忘了 |
| 抖音报「找不到收藏产物」 | 先用采集仓库跑一次 `node scripts/douyin_favorites_collect.mjs`；或用 `DOUYIN_FAVORITES=<文件>` 指过去 |
| 抖音封面下载失败 | `cover_url` 带签名会过期，重新采一次产物再同步 |
| `起不来 Python` | `pip install playwright`（用 `channel=chrome` 复用本机 Chrome，不必 `playwright install`） |
| Chrome 占用了 profile | 登录态 profile 在 `library/browser/xhs-login`，同时只能开一个 |

## 为什么小红书必须开浏览器

board 的列表接口（`/api/sns/web/v1/board/note?board_id=…&num=30&cursor=…`）由站点 JS 签名，裸 `fetch` 一律 **406**；游客态一律 **`{"code":-104,"msg":"您当前登录的账号没有权限访问"}`**。手机端 SSR 只给首屏 10 条且**不含 `xsec_token`**，没有 token 的笔记页直接落 `/404/sec`。所以采集器只做三件事：带上登录态开页面 → 滚到底 → 把站点自己发出的列表响应截下来。不写一个 CSS 选择器。

完整取舍见 [ADR 0016](../../docs/adr/0016-xhs-album-sync.md)。

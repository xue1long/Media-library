# 素材库落成「本地服务端 + SQLite」，取代浏览器单库 IndexedDB

素材库的权威数据从浏览器搬到一个只监听 `127.0.0.1` 的 Node 进程：元数据进 SQLite（`library/atlas.sqlite`），缩略图缓存进 `library/thumbs/`，新上传的原图进 `library/uploads/<id>/`，而 `E:\学龙.library` 只被只读引用（`origin.path` 指过去，不复制任何字节）。浏览器退化为纯视图层：启动时一次 `GET /api/bootstrap` 拿到元数据快照，写操作走 REST。

推翻它的直接原因是浏览器不再是合适的存放地：`localStorage` 上限约 5MB、IndexedDB 没有可拷走的备份、`E:\学龙.library` 的 19,771 项原图本来就在磁盘上而浏览器够不着。服务端在同一块磁盘上，缩略图与数据库可以原子地一起写、一起拷走。

## Considered Options

- **保持 ADR 0003 的单库 IndexedDB**：浏览器配额与"导出即备份"仍是硬约束，且要重写 `store.js` 为异步事务层却换不到任何新能力；2 万条一旦撞配额，用户看到的是"写入静默失败"。
- **静态前端 + 只读预生成 JSON**：能看不能改，回收站/标签/上传全落空，退回演示状态。
- **重型后端（Fastify + 对象存储 + 账号体系）**：单机单用户场景下多出中间件、鉴权、部署三层，收益为零。

## Consequences

- **ADR 0003 作废**（保留原文供追溯）。`docs/素材本地存储方案.md` 中 D6/D15/indexedDB 布局、配额与 `storage.persist()` 段落随之失效；其不变量（软删除、单一写入口、色系可重算、按 `origin.id` 判重）继续有效，并已落到服务端。
- **`file://` 直开彻底不可用**：必须 `npm start` 起服务。前端在 `/api/bootstrap` 失败时渲染"本地服务未启动"说明页，而不是白屏或空库。
- **首屏是全量快照**：19,771 条约 20MB JSON，服务端 gzip 后 2–3MB，带 `ETag`，刷新走 304。筛选、排序、计数仍在前端内存里做，服务端不提供游标分页（与 0003 的取舍一致），代价是首屏有骨架屏等待。
- **重扫不覆盖人工治理**：`assets.dirty` 记录被人改过的字段名，扫描只写非 dirty 字段；人改过的字段在 Eagle 侧变化时只标记 `origin.changed`，不静默复写。没有这条，任何一次重扫都会把清理成果冲回原样。
- **扫描从不删数据**：Eagle 侧消失的条目只打 `origin.missing`，删除仍只有用户手动这一个入口（对应 I6）。
- **上传的多图合并暂缓**：`POST /api/assets` 一次一个文件，`frames` 只对种子素材生效；「多个图片合并为一个多图素材」按钮在接入 frames 上传前保持禁用。
- **视频不做封面抽帧**：`mp4` 的 `thumb='video'`，网格显示播放角标，详情页用支持 Range 的 `/api/file/:id` 真播放；不引入 ffmpeg（`shortcut:` 见 `server/thumbs.mjs`）。

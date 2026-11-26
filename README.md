# Atlas 素材库

本地个人素材库：静态前端 + 本地服务端（Node 24，`node:sqlite`，唯一依赖 `sharp`）。元数据在 SQLite，原图只读引用 `E:\学龙.library`，不复制字节。

## 运行

```bash
npm install        # 只装 sharp（缩略图生成用）
npm start          # http://127.0.0.1:7788
npm test           # 后端接口与扫描的 12 个用例
npm run scan       # 扫一遍 E:\学龙.library（只读），把 19,771 项导进库
node tools/import-prompts.mjs            # 导入 E:\002-Pr\ai-image-gallery 的提示词生图集（26,458 条）
node tools/import-prompts.mjs --dry-run  # 只统计不写库
node tools/localize-prompts.mjs          # 把生图集图片复制进 library/gallery（8.5 GB），之后不依赖外部仓库
node tools/localize-prompts.mjs --verify # 只检查复制是否完整
node tools/import-mj.mjs                 # 导入 MJ 工作台的社区样本(921) 与自建素材(56)，图片一并复制进库
node tools/import-mj.mjs --dry-run       # 只统计不写库；对账清单写到 reports/
node tools/import-bili.mjs               # 导入视频转录（CSV 3,412 条全集 + 产物补正文），封面本地优先、缺的下载
node tools/import-bili.mjs --dry-run     # 只统计
node tools/import-bili.mjs --no-download # 完全离线，只挂本地已有封面
cp .env.example .env                     # 填 LLM 三项（打标用，见下）
npm run collect:mj                       # 采集 → 打标 → 导入（一条命令）
npm run collect:mj -- --pages 1          # 只抓 1 页（冒烟）
npm run collect:mj -- --skip-tag         # 没配 LLM 时跳过打标
```

采集的工作区在 `library/mj-workspace/`（快照 + 图片暂存），导入时用硬链接挂进 `library/gallery/mj/`，同盘不占额外空间。窗口外的旧样本留在库里不动。

打标需要 `.env` 里的 `MJ_DECOMPOSE_BASE_URL / API_KEY / MODEL`（OpenAI 兼容接口，变量名沿用上游）。

端口被占：`PORT=7789 npm start`。库目录默认 `./library`（SQLite + 缩略图缓存 + 上传原图），换位置用 `LIB_DIR`；Eagle 库换位置用 `EAGLE_LIB`。

不能用 `file://` 直接打开页面：数据在服务端。服务没起时页面会显示"本地服务未启动"。

## 结构

- `server/`：`db.mjs`（唯一的 SQLite 写入口）· `scan.mjs`（Eagle 导入）· `thumbs.mjs`（缩略图派生）· `api.mjs`（REST）· `index.mjs`（静态 + 启动）· `seed.mjs`（样本素材）
- `js/store.js`：前端唯一数据访问层，同步 API + 后台 HTTP 写入，失败回滚
- `docs/adr/0004-server-backed-library.md`：为什么从浏览器 IndexedDB 改成服务端（取代 ADR 0003）
- `CONTEXT.md`：词表；`docs/`：素材管理架构与治理方案

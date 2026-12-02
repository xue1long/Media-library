#!/usr/bin/env python
"""小红书收藏专辑采集器：滚一遍列表，截站点自己签名的列表接口响应，落快照 JSON。

为什么必须浏览器：board 的列表接口由站点 JS 签名，裸 fetch 一律 406；游客态一律 -104。
所以这里只做三件事——带上登录态打开页面、滚到底、把接口响应攒起来。

    python tools/xhs/collect.py --login         # 第一次：弹出浏览器扫码，顺手采集
    python tools/xhs/collect.py                 # 之后：无头采集 albums.json 里所有启用的专辑
    python tools/xhs/collect.py --album 教程    # 只采一个专辑

产物：reports/xhs-board-<专辑>-<日期>.json，格式是本工具对外的唯一契约：
    { "capturedAt": "...", "board": {id,title,noteCount,hasMore}, "notes": [ {...} ] }

退出码：0 成功 / 2 需要重新登录 / 3 接口拒绝访问或没采到东西。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
ALBUMS_FILE = HERE.parent / "albums.json"
# 机器私有：登录态和 Playwright 档案放 .local，不进同步盘（与 server/index.mjs 的 PRIVATE_DIR 同口径）。
DEFAULT_COOKIES = ROOT / ".local" / "xhs-cookies.txt"
DEFAULT_PROFILE = ROOT / ".local" / "browser" / "xhs-login"
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")


# ---------------- 配置 ----------------

def load_albums(path: Path, wanted: str = "", platform: str = "xiaohongshu") -> list[dict]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    items = raw if isinstance(raw, list) else raw.get("albums", [])
    albums = []
    for item in items:
        if not isinstance(item, dict):
            continue
        source = item.get("source") or item.get("boardId")
        if not source:
            continue
        album = {
            "platform": str(item.get("platform") or "xiaohongshu"),
            "source": str(source),
            "name": str(item.get("name") or source),
            "enabled": item.get("enabled", True) is not False,
        }
        if album["platform"] != platform:
            continue
        if wanted:
            if wanted in (album["name"], album["source"]):
                albums.append(album)
        elif album["enabled"]:
            albums.append(album)
    return albums


def slug_of(name: str) -> str:
    """文件名安全的专辑名：保留中文，只把路径分隔符与空白压掉（与 Node 侧同名规则）。"""
    return re.sub(r"^-+|-+$", "", re.sub(r'[\\/:*?"<>|\s]+', "-", name)) or "album"


# ---------------- cookie 罐（Netscape cookies.txt，与 Node 侧共用同一个文件） ----------------

def is_xhs_domain(domain: str) -> bool:
    host = domain.lstrip(".")
    return host == "xiaohongshu.com" or host.endswith(".xiaohongshu.com")


def load_cookies(path: Path) -> list[dict]:
    out = []
    if not path.exists():
        return out
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        http_only = False
        if line.startswith("#HttpOnly_"):
            line = line[len("#HttpOnly_"):]
            http_only = True
        elif line.startswith("#"):
            continue
        parts = line.split("\t")
        if len(parts) < 7:
            continue
        domain, _flag, cpath, secure, expires, name = parts[:6]
        value = "\t".join(parts[6:])
        if not is_xhs_domain(domain):
            continue
        cookie = {"name": name, "value": value, "domain": domain, "path": cpath or "/",
                  "secure": secure.upper() == "TRUE", "httpOnly": http_only, "sameSite": "Lax"}
        try:
            exp = int(float(expires))
            if exp > 0:
                cookie["expires"] = exp
        except ValueError:
            pass
        out.append(cookie)
    return out


def save_cookies(path: Path, cookies: list[dict]) -> int:
    lines = ["# Netscape HTTP Cookie File"]
    kept = 0
    for c in cookies:
        if not is_xhs_domain(c.get("domain", "")):
            continue
        expires = int(c.get("expires") or 0)
        prefix = "#HttpOnly_" if c.get("httpOnly") else ""
        lines.append("\t".join([
            prefix + c["domain"], "TRUE" if c["domain"].startswith(".") else "FALSE",
            c.get("path", "/"), "TRUE" if c.get("secure") else "FALSE",
            str(expires), c["name"], c["value"],
        ]))
        kept += 1
    if not kept:
        # 一个都没导出就别动原文件：把罐子写空等于把旧登录态也一起销毁了。
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return kept


# ---------------- 接口载荷解析（对扁平/嵌套两种形状都容忍） ----------------

def walk_notes(payload, out: list[dict]) -> None:
    if isinstance(payload, dict):
        for key, value in payload.items():
            if key == "notes" and isinstance(value, list):
                out.extend(item for item in value if isinstance(item, dict))
            else:
                walk_notes(value, out)
    elif isinstance(payload, list):
        for item in payload:
            walk_notes(item, out)


def pick(d: dict, *keys, default=""):
    for key in keys:
        if key in d and d[key] not in (None, ""):
            return d[key]
    return default


def norm_note(raw: dict) -> dict | None:
    card = raw.get("note_card") or raw.get("noteCard") or {}
    merged = {**raw, **card}
    note_id = str(pick(merged, "note_id", "noteId", "id"))
    if not note_id:
        return None
    user = merged.get("user") or {}
    interact = merged.get("interact_info") or merged.get("interactInfo") or {}
    cover = merged.get("cover") or {}
    if isinstance(cover, list):
        cover = cover[0] if cover else {}
    images = merged.get("image_list") or merged.get("images_list") or merged.get("imagesList") or []
    cover_url = pick(cover, "url_default", "urlDefault", "url_pre", "url")
    if not cover_url and images:
        cover_url = pick(images[0], "url_default", "urlDefault", "url")
    seconds = pick(merged, "time", "note_time", default=0)
    if isinstance(seconds, dict):
        seconds = pick(seconds, "create_time", "createTime", default=0)
    published = ""
    try:
        ts = int(seconds)
        if ts > 10**12:
            ts //= 1000
        if ts > 0:
            published = dt.datetime.fromtimestamp(ts).strftime("%Y-%m-%dT%H:%M:%S")
    except (TypeError, ValueError):
        published = ""
    return {
        "note_id": note_id,
        "xsec_token": str(pick(merged, "xsec_token", "xsecToken")),
        "title": str(pick(merged, "display_title", "displayTitle", "title")),
        "author": str(pick(user, "nickname", "nick_name", "name")),
        "author_id": str(pick(user, "user_id", "userId")),
        "cover": str(cover_url),
        "cover_width": int(pick(cover, "width", default=0) or 0),
        "cover_height": int(pick(cover, "height", default=0) or 0),
        "likes": str(pick(interact, "liked_count", "likedCount")),
        "collects": str(pick(interact, "collected_count", "collectedCount")),
        "comments": str(pick(interact, "comment_count", "commentCount")),
        "is_video": str(pick(merged, "type")).lower() == "video" or bool(pick(merged, "is_video", default=False)),
        "published_at": published,
    }


def merge(existing: dict[str, dict], incoming: list[dict]) -> int:
    """按 note_id 合并；新到的非空字段覆盖旧的空字段，绝不拿空值盖掉已有值。"""
    added = 0
    for note in incoming:
        key = note["note_id"]
        if key not in existing:
            existing[key] = note
            added += 1
            continue
        current = existing[key]
        for field, value in note.items():
            if value not in ("", 0, False) and not current.get(field):
                current[field] = value
    return added


# ---------------- 一次采集会话 ----------------

class Session:
    """一个浏览器上下文里跨专辑复用的状态：登录态、以及「当前正在采哪个专辑」。"""

    def __init__(self) -> None:
        self.me = {"guest": None, "user": ""}
        self.reset()

    def reset(self) -> None:
        self.captured: dict[str, dict] = {}
        self.board_info: dict = {}
        self.api_code = None
        self.has_more = True
        self.denied = False

    def handle(self, resp) -> None:
        url = resp.url
        if "/api/sns/web/v2/user/me" in url:
            try:
                data = json.loads(resp.text()).get("data") or {}
            except Exception:
                return
            # 只有明确的布尔值才算数：code:-1 时根本没有 data，别当成已登录。
            guest = data.get("guest")
            if isinstance(guest, bool):
                self.me["guest"] = guest
                self.me["user"] = str(data.get("user_id") or "")
            return
        if "/api/sns/web/v1/board" not in url:
            return
        if "note" not in url.split("?")[0].rsplit("/", 1)[-1]:
            # 专辑自身信息：/api/sns/web/v1/board/<id>。形状不稳定，按 key 挨个试。
            try:
                payload = json.loads(resp.text())
            except Exception:
                return
            data = payload.get("data") or {}
            for candidate in (data.get("board"), data.get("boardInfo"), data):
                if not isinstance(candidate, dict):
                    continue
                if candidate.get("note_count") or candidate.get("noteCount") or candidate.get("board_id") or candidate.get("id"):
                    self.board_info.setdefault("id", str(candidate.get("id") or candidate.get("board_id") or ""))
                    if candidate.get("name") or candidate.get("title"):
                        self.board_info.setdefault("title", str(candidate.get("name") or candidate.get("title")))
                    count = candidate.get("note_count") or candidate.get("noteCount") or 0
                    if count:
                        self.board_info["noteCount"] = int(count)
                    break
            return
        try:
            payload = json.loads(resp.text())
        except Exception:
            return
        self.api_code = payload.get("code")
        if payload.get("code") == -104:
            self.denied = True
            return
        data = payload.get("data") or {}
        if isinstance(data, dict):
            if "has_more" in data:
                self.has_more = bool(data["has_more"])
            elif "hasMore" in data:
                self.has_more = bool(data["hasMore"])
        buffer: list[dict] = []
        walk_notes(payload, buffer)
        notes = [n for n in (norm_note(item) for item in buffer) if n]
        if notes:
            merge(self.captured, notes)


def collect_album(page, session: Session, album: dict, args) -> dict | None:
    session.reset()
    page.goto(f"https://www.xiaohongshu.com/board/{album['source']}", wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(4000)

    idle = 0
    rounds = 0
    while rounds < args.max_rounds and idle < args.idle_rounds and session.has_more and not session.denied:
        rounds += 1
        before = len(session.captured)
        page.mouse.wheel(0, 1500)
        page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
        page.wait_for_timeout(1200)
        idle = idle + 1 if len(session.captured) == before else 0
    page.wait_for_timeout(800)

    if session.denied and not session.captured:
        return None
    if not session.captured:
        return None

    # 接口没给出专辑名时退回页面标题（形如「教程 - 小红书」）。
    title = session.board_info.get("title") or ""
    if not title:
        try:
            title = (page.evaluate("() => document.title") or "").split(" - ")[0].strip()
        except Exception:
            title = ""
    return {
        "capturedAt": dt.datetime.now().strftime("%Y-%m-%dT%H:%M:%S"),
        "board": {
            "id": session.board_info.get("id") or album["source"],
            "title": title or album["name"],
            "noteCount": session.board_info.get("noteCount", 0),
            "hasMore": session.has_more,
        },
        "stats": {"rounds": rounds, "apiCode": session.api_code},
        "notes": list(session.captured.values()),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--albums", default=str(ALBUMS_FILE), help="收藏夹配置（默认 tools/favorites/albums.json）")
    ap.add_argument("--album", default="", help="只采一个收藏夹（名字或 source id）")
    ap.add_argument("--platform", default="xiaohongshu", help="本脚本只采 xiaohongshu；给别的值等于空跑")
    ap.add_argument("--out", default="", help="输出文件；只在采单个收藏夹时有效")
    ap.add_argument("--cookies", default=str(DEFAULT_COOKIES))
    ap.add_argument("--login", action="store_true", help="弹出有头浏览器扫码登录，登录态写回 cookies 文件")
    ap.add_argument("--profile", default=str(DEFAULT_PROFILE), help="登录态落地的浏览器 profile 目录")
    ap.add_argument("--idle-rounds", type=int, default=6)
    ap.add_argument("--max-rounds", type=int, default=200)
    ap.add_argument("--login-timeout", type=int, default=180, help="等待扫码的秒数")
    args = ap.parse_args()

    albums = load_albums(Path(args.albums), args.album, args.platform)
    if not albums:
        print(f"没有要采的专辑：{args.albums}（--album {args.album or '未给'}）")
        return 3
    if args.out and len(albums) > 1:
        print("--out 只能配单个专辑用；多专辑请让脚本自己按专辑命名。")
        return 3

    cookie_path = Path(args.cookies)
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("缺少 playwright：pip install playwright（本脚本用 channel=chrome 复用本机 Chrome，不必下载浏览器）")
        return 1

    session = Session()
    outputs = []
    with sync_playwright() as p:
        if args.login:
            print("打开浏览器，请在窗口里扫码登录小红书（最多等 %d 秒）…" % args.login_timeout, flush=True)
            ctx = p.chromium.launch_persistent_context(
                user_data_dir=args.profile, headless=False, channel="chrome",
                viewport={"width": 1280, "height": 900}, user_agent=UA)
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.on("response", session.handle)
            page.goto("https://www.xiaohongshu.com/explore", wait_until="domcontentloaded")

            def session_value():
                for c in ctx.cookies():
                    if c.get("name") == "web_session" and is_xhs_domain(c.get("domain", "")):
                        return c.get("value", "")
                return ""

            # 扫码期间不要反复 reload（会把二维码顶掉）：靠 web_session 变化判断，再验一次 /me。
            baseline = session_value()
            deadline = time.time() + args.login_timeout
            ticks = 0
            while time.time() < deadline and session.me["guest"] is not False:
                try:
                    page.wait_for_timeout(2000)
                except Exception:
                    print("浏览器被关掉了。", flush=True)
                    return 2
                ticks += 1
                current = session_value()
                if current and current != baseline:
                    baseline = current
                    try:
                        page.goto("https://www.xiaohongshu.com/explore", wait_until="domcontentloaded")
                        page.wait_for_timeout(2500)
                    except Exception:
                        pass
                if ticks % 15 == 0:
                    print("…等待扫码（已等 %d 秒）" % (args.login_timeout - int(deadline - time.time())), flush=True)
            if session.me["guest"] is not False:
                print("没有等到登录成功（user_id=%s）。再跑一次 --login。" % (session.me["user"] or "空"), flush=True)
                ctx.close()
                return 2
            print("登录成功（user_id=%s），%d 个 cookie 写入 %s"
                  % (session.me["user"] or "?", save_cookies(cookie_path, ctx.cookies()), cookie_path), flush=True)
        else:
            browser = p.chromium.launch(headless=True, channel="chrome")
            ctx = browser.new_context(viewport={"width": 1280, "height": 900}, user_agent=UA)
            jar = load_cookies(cookie_path)
            if jar:
                ctx.add_cookies(jar)
            page = ctx.new_page()
            page.on("response", session.handle)

        for album in albums:
            snapshot = collect_album(page, session, album, args)
            if not snapshot:
                print(f"「{album['name']}」没有截到任何笔记（apiCode={session.api_code}）。"
                      f"{'接口 -104：登录态可能失效，或该专辑不属于此账号。' if session.denied else '检查 boardId 或登录态。'}",
                      flush=True)
                continue
            out = Path(args.out) if args.out else (
                ROOT / "reports" / f"xhs-board-{slug_of(album['name'])}-{dt.date.today().isoformat()}.json")
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(json.dumps(snapshot, ensure_ascii=False, indent=2), encoding="utf-8")
            outputs.append({
                "album": album["name"], "out": str(out), "board": snapshot["board"],
                "notes": len(snapshot["notes"]),
                "withToken": sum(1 for n in snapshot["notes"] if n["xsec_token"]),
                "withTime": sum(1 for n in snapshot["notes"] if n["published_at"]),
                "rounds": snapshot["stats"]["rounds"], "apiCode": snapshot["stats"]["apiCode"],
            })

        if args.login:
            print(f"顺带刷新了 {save_cookies(cookie_path, ctx.cookies())} 个 cookie")
            ctx.close()
        else:
            browser.close()

    if not outputs:
        if session.me["guest"] is True:
            print("登录态失效（/me 返回 guest）。先跑：npm run sync:xhs -- login")
            return 2
        return 3
    print(json.dumps(outputs, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

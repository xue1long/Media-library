#!/usr/bin/env python
"""导出 B站 登录态：打开已经登录好的 Chrome profile，把 cookie 写成 Netscape 文件。

B站 的 AI 字幕（`/x/player/v2` 的 subtitle.subtitles）匿名拿不到（`allow_submit: false`，
字幕清单直接是空的），所以必须带 SESSDATA。这里只做「导出」，不做抓取——抓取在 Node 侧。

    python tools/favorites/collect/bili_login.py            # 用默认 profile 导出
    python tools/favorites/collect/bili_login.py --login    # 没登录过时扫码

默认 profile 是采集仓库（bilibili-subtitle-fetch）那个已经登录的 `.chrome-bilibili`，
可用 --profile 或 BILI_CHROME_PROFILE 指到别处。同一个 profile 不能被两个 Chrome 同时占用。
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
# 机器私有：登录态放 .local，不进同步盘（与 server/index.mjs 的 PRIVATE_DIR 同口径）。
DEFAULT_OUT = ROOT / ".local" / "bili-cookies.txt"
DEFAULT_PROFILE = Path("E:/002-素材收集/bilibili-subtitle-fetch/.chrome-bilibili")
UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")


def is_bili(domain: str) -> bool:
    host = domain.lstrip(".")
    return host == "bilibili.com" or host.endswith(".bilibili.com")


def save_cookies(path: Path, cookies: list[dict]) -> int:
    lines = ["# Netscape HTTP Cookie File"]
    kept = 0
    for c in cookies:
        if not is_bili(c.get("domain", "")):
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
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return kept


def sessdata(ctx) -> str:
    for c in ctx.cookies():
        if c.get("name") == "SESSDATA" and is_bili(c.get("domain", "")):
            return c.get("value", "")
    return ""


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", default=str(DEFAULT_PROFILE))
    ap.add_argument("--out", default=str(DEFAULT_OUT))
    ap.add_argument("--login", action="store_true", help="没登录时弹窗扫码（默认只导出）")
    ap.add_argument("--timeout", type=int, default=180, help="等待扫码的秒数")
    args = ap.parse_args()

    profile = Path(args.profile)
    if not profile.exists():
        print(f"找不到 Chrome profile：{profile}\n用已经登录过 B站 的 profile，或先手动登录一次。")
        return 1

    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("缺少 playwright：pip install playwright")
        return 1

    with sync_playwright() as p:
        ctx = p.chromium.launch_persistent_context(
            user_data_dir=str(profile), headless=not args.login, channel="chrome",
            viewport={"width": 1280, "height": 900}, user_agent=UA)
        try:
            page = ctx.pages[0] if ctx.pages else ctx.new_page()
            page.goto("https://www.bilibili.com/", wait_until="domcontentloaded", timeout=60000)
            page.wait_for_timeout(2500)
            deadline = time.time() + (args.timeout if args.login else 0)
            while not sessdata(ctx) and time.time() < deadline:
                print("…等待扫码登录 B站", flush=True)
                page.wait_for_timeout(3000)
            if not sessdata(ctx):
                print("这个 profile 里没有 SESSDATA（未登录）。加 --login 扫码后再跑。")
                return 2
            kept = save_cookies(Path(args.out), ctx.cookies())
            print(f"导出 {kept} 个 B站 cookie 到 {args.out}")
            return 0 if kept else 2
        finally:
            ctx.close()


if __name__ == "__main__":
    sys.exit(main())

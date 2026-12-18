# -*- coding: utf-8 -*-
"""命令列入口：python -m gmc"""

import argparse
import sys

from . import api, config, export, models


def parse_args(argv=None):
    p = argparse.ArgumentParser(
        prog="python -m gmc",
        description="google地圖蒐集：搜尋 Google 地圖上的店家資訊並匯出 CSV",
    )
    p.add_argument("keywords", nargs="*", help="行業關鍵字，可填多個，例如：咖啡廳 早午餐")
    p.add_argument("-c", "--config", help="TOML 設定檔路徑，例如 config.toml")
    p.add_argument("--areas", nargs="+", help="搜尋區域，可填多個，例如：台北市大安區 新北市板橋區")
    p.add_argument("--out", help="輸出檔名（預設：data/店家清單.csv）")
    p.add_argument("--key", help="Google Maps API 金鑰（或設定環境變數 GOOGLE_MAPS_API_KEY）")
    p.add_argument("--min-rating", type=float, help="只保留評分大於或等於此值的店家（沒有評分的店家預設保留）")
    p.add_argument("--min-reviews", type=int, help="只保留評論數大於或等於此值的店家")
    p.add_argument("--drop-unrated", action="store_true", default=None, help="排除沒有評分的店家")
    p.add_argument("--include-closed", action="store_true", default=None, help="包含已歇業的店家")
    p.add_argument("--max-pages", type=int, help="每次搜尋最多翻幾頁（每頁 20 筆，上限 3）")
    p.add_argument("--dry-run", action="store_true", help="只列出會執行的搜尋與預估呼叫次數，不實際呼叫 API")
    return p.parse_args(argv)


def run(cfg, key, search=None, log=print, rows=None):
    """執行所有「關鍵字 × 區域」組合，回傳去重後的資料列。

    rows 由呼叫端傳入時，中途出錯也能保留已蒐集的資料。
    """
    search = search or api.search_text
    combos = [(kw, area) for kw in cfg["keywords"] for area in cfg["areas"]]
    seen = set()
    rows = [] if rows is None else rows
    for i, (kw, area) in enumerate(combos, 1):
        query = f"{kw} {area}".strip()
        log(f"[{i}/{len(combos)}] 搜尋中：{query} …")
        places = search(key, query, language=cfg["language"], region=cfg["region"],
                        max_pages=cfg["max_pages"])
        added = 0
        for p in places:
            pid = p.get("id")
            if pid in seen:
                continue  # 不同搜尋搜到同一家店就跳過
            if not models.keep(p, cfg["min_rating"], cfg["min_reviews"],
                               cfg["include_closed"], cfg["drop_unrated"]):
                continue
            seen.add(pid)
            rows.append(models.to_row(p, kw, area))
            added += 1
        log(f"  找到 {len(places)} 筆，新增 {added} 筆（累計 {len(rows)}）")
    return rows


def main(argv=None):
    args = parse_args(argv)
    try:
        file_values = config.load_file(args.config) if args.config else {}
        cfg = config.build(file_values, {
            "keywords": args.keywords or None,
            "areas": args.areas,
            "out": args.out,
            "min_rating": args.min_rating,
            "min_reviews": args.min_reviews,
            "include_closed": args.include_closed,
            "drop_unrated": args.drop_unrated,
            "max_pages": args.max_pages,
        })
    except config.ConfigError as e:
        sys.exit(str(e))

    n = len(cfg["keywords"]) * len(cfg["areas"])
    if args.dry_run:
        print(f"將執行 {n} 組搜尋，最多 {n * cfg['max_pages']} 次 API 呼叫：")
        for kw in cfg["keywords"]:
            for area in cfg["areas"]:
                print(f"  - {f'{kw} {area}'.strip()}")
        return

    key = config.api_key(args.key)
    if not key:
        sys.exit("找不到 API 金鑰。請用 --key 提供，或設定環境變數 GOOGLE_MAPS_API_KEY。")

    rows = []
    try:
        run(cfg, key, rows=rows)
    except (api.ApiError, KeyboardInterrupt) as e:
        # 中途出錯：先把已搜到的資料存起來，不要整批丟掉
        reason = "已手動中斷" if isinstance(e, KeyboardInterrupt) else str(e)
        if rows:
            export.write_csv(rows, cfg["out"])
            print(f"\n已先儲存目前蒐集到的 {len(rows)} 家店到 {cfg['out']}", file=sys.stderr)
        sys.exit(reason)

    export.write_csv(rows, cfg["out"])
    print(f"\n完成！共 {len(rows)} 家店，已存成 {cfg['out']}")


if __name__ == "__main__":
    main()

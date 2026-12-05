# -*- coding: utf-8 -*-
"""
Google 地圖店家搜尋工具（使用 Google Places API (New)）

用法範例：
    python google_maps_search.py "咖啡廳" --areas 台北市大安區 台北市信義區
    python google_maps_search.py "汽車維修" --areas 台中市 --out 台中汽修.csv

需要先設定 API 金鑰（擇一）：
    1. 環境變數：  GOOGLE_MAPS_API_KEY=你的金鑰
    2. 參數：      --key 你的金鑰

只用到 Python 內建函式庫，不需要另外安裝套件。
"""

import argparse
import csv
import json
import os
import sys
import time
import urllib.error
import urllib.request

API_URL = "https://places.googleapis.com/v1/places:searchText"

# 要向 Google 取回的欄位（欄位越多，API 計費等級可能越高）
FIELD_MASK = ",".join([
    "places.id",
    "places.displayName",
    "places.formattedAddress",
    "places.nationalPhoneNumber",
    "places.websiteUri",
    "places.rating",
    "places.userRatingCount",
    "places.businessStatus",
    "places.googleMapsUri",
    "places.regularOpeningHours.weekdayDescriptions",
    "places.location",
    "nextPageToken",
])

STATUS_ZH = {
    "OPERATIONAL": "營業中",
    "CLOSED_TEMPORARILY": "暫停營業",
    "CLOSED_PERMANENTLY": "永久歇業",
}

CSV_COLUMNS = [
    "店名", "地址", "電話", "網站", "評分", "評論數",
    "營業狀態", "營業時間", "Google地圖連結", "緯度", "經度", "搜尋區域",
]


def search_text(api_key, query, language="zh-TW", region="TW", max_pages=3):
    """搜尋一個關鍵字，最多翻 3 頁（Google 上限約 60 筆）。"""
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": FIELD_MASK,
    }
    results = []
    page_token = None

    for _ in range(max_pages):
        body = {
            "textQuery": query,
            "languageCode": language,
            "regionCode": region,
            "pageSize": 20,
        }
        if page_token:
            body["pageToken"] = page_token

        req = urllib.request.Request(
            API_URL,
            data=json.dumps(body).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")
            sys.exit(f"API 錯誤（HTTP {e.code}）：\n{detail}\n"
                     "請確認金鑰正確，且已在 Google Cloud 啟用「Places API (New)」。")
        except urllib.error.URLError as e:
            sys.exit(f"網路連線失敗：{e.reason}")

        results.extend(data.get("places", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
        time.sleep(1)  # 下一頁 token 需要一點時間才會生效

    return results


def to_row(place, area):
    hours = place.get("regularOpeningHours", {}).get("weekdayDescriptions", [])
    loc = place.get("location", {})
    return {
        "店名": place.get("displayName", {}).get("text", ""),
        "地址": place.get("formattedAddress", ""),
        "電話": place.get("nationalPhoneNumber", ""),
        "網站": place.get("websiteUri", ""),
        "評分": place.get("rating", ""),
        "評論數": place.get("userRatingCount", ""),
        "營業狀態": STATUS_ZH.get(place.get("businessStatus", ""), place.get("businessStatus", "")),
        "營業時間": " / ".join(hours),
        "Google地圖連結": place.get("googleMapsUri", ""),
        "緯度": loc.get("latitude", ""),
        "經度": loc.get("longitude", ""),
        "搜尋區域": area,
    }


def main():
    parser = argparse.ArgumentParser(description="搜尋 Google 地圖上的店家資訊並匯出 CSV")
    parser.add_argument("keyword", help="行業關鍵字，例如：咖啡廳、牙醫診所、汽車維修")
    parser.add_argument("--areas", nargs="+", default=[""],
                        help="搜尋區域，可填多個，例如：台北市大安區 新北市板橋區")
    parser.add_argument("--out", default="店家清單.csv", help="輸出檔名（預設：店家清單.csv）")
    parser.add_argument("--key", default=os.environ.get("GOOGLE_MAPS_API_KEY"),
                        help="Google Maps API 金鑰（或設定環境變數 GOOGLE_MAPS_API_KEY）")
    parser.add_argument("--min-rating", type=float, default=0, help="只保留評分高於此值的店家")
    parser.add_argument("--include-closed", action="store_true", help="包含已歇業的店家")
    args = parser.parse_args()

    if not args.key:
        sys.exit("找不到 API 金鑰。請用 --key 提供，或設定環境變數 GOOGLE_MAPS_API_KEY。")

    seen = set()
    rows = []
    for area in args.areas:
        query = f"{args.keyword} {area}".strip()
        print(f"搜尋中：{query} ...")
        places = search_text(args.key, query)
        added = 0
        for p in places:
            pid = p.get("id")
            if pid in seen:
                continue  # 不同區域搜到同一家店就跳過
            if not args.include_closed and p.get("businessStatus") == "CLOSED_PERMANENTLY":
                continue
            if args.min_rating and (p.get("rating") or 0) < args.min_rating:
                continue
            seen.add(pid)
            rows.append(to_row(p, area))
            added += 1
        print(f"  找到 {len(places)} 筆，新增 {added} 筆")

    # utf-8-sig 讓 Excel 打開中文不會變亂碼
    with open(args.out, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)

    print(f"\n完成！共 {len(rows)} 家店，已存成 {args.out}")


if __name__ == "__main__":
    main()

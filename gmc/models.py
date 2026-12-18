# -*- coding: utf-8 -*-
"""把 API 回傳的店家資料轉成表格欄位。"""

STATUS_ZH = {
    "OPERATIONAL": "營業中",
    "CLOSED_TEMPORARILY": "暫停營業",
    "CLOSED_PERMANENTLY": "永久歇業",
}

CSV_COLUMNS = [
    "店名", "地址", "電話", "網站", "評分", "評論數",
    "營業狀態", "營業時間", "Google地圖連結", "緯度", "經度",
    "搜尋關鍵字", "搜尋區域", "place_id",
]


def to_row(place, keyword, area):
    hours = place.get("regularOpeningHours", {}).get("weekdayDescriptions", [])
    loc = place.get("location", {})
    status = place.get("businessStatus", "")
    return {
        "店名": place.get("displayName", {}).get("text", ""),
        "地址": place.get("formattedAddress", ""),
        "電話": place.get("nationalPhoneNumber", ""),
        "網站": place.get("websiteUri", ""),
        "評分": place.get("rating", ""),
        "評論數": place.get("userRatingCount", ""),
        "營業狀態": STATUS_ZH.get(status, status),
        "營業時間": " / ".join(hours),
        "Google地圖連結": place.get("googleMapsUri", ""),
        "緯度": loc.get("latitude", ""),
        "經度": loc.get("longitude", ""),
        "搜尋關鍵字": keyword,
        "搜尋區域": area,
        "place_id": place.get("id", ""),
    }


def keep(place, min_rating=0.0, min_reviews=0, include_closed=False, drop_unrated=False):
    """依篩選條件判斷是否保留這家店。"""
    if not include_closed and place.get("businessStatus") == "CLOSED_PERMANENTLY":
        return False
    # 沒有評分的店家（通常是新店）不等於 0 分，預設保留；要排除請用 drop_unrated
    rating = place.get("rating")
    if rating is None:
        if drop_unrated:
            return False
    elif min_rating and rating < min_rating:
        return False
    if min_reviews and (place.get("userRatingCount") or 0) < min_reviews:
        return False
    return True

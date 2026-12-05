# -*- coding: utf-8 -*-
"""Places API (New) Text Search 呼叫：翻頁、失敗自動重試。"""

import json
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

# 這些 HTTP 狀態碼代表暫時性問題，值得重試
RETRYABLE_STATUS = {429, 500, 502, 503, 504}


class ApiError(Exception):
    """API 回傳無法重試的錯誤（例如金鑰錯誤、未啟用 API）。"""


def _post(api_key, body, retries=3, backoff=2.0, timeout=30, opener=None):
    opener = opener or urllib.request.urlopen
    headers = {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": api_key,
        "X-Goog-FieldMask": FIELD_MASK,
    }
    req = urllib.request.Request(
        API_URL,
        data=json.dumps(body).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    for attempt in range(retries + 1):
        try:
            with opener(req, timeout=timeout) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            detail = e.read().decode("utf-8", errors="replace")
            if e.code in RETRYABLE_STATUS and attempt < retries:
                wait = backoff * (2 ** attempt)
                print(f"  API 暫時錯誤（HTTP {e.code}），{wait:.0f} 秒後重試…")
                time.sleep(wait)
                continue
            raise ApiError(
                f"API 錯誤（HTTP {e.code}）：\n{detail}\n"
                "請確認金鑰正確，且已在 Google Cloud 啟用「Places API (New)」。"
            ) from e
        except urllib.error.URLError as e:
            if attempt < retries:
                wait = backoff * (2 ** attempt)
                print(f"  網路連線失敗（{e.reason}），{wait:.0f} 秒後重試…")
                time.sleep(wait)
                continue
            raise ApiError(f"網路連線失敗：{e.reason}") from e


def search_text(api_key, query, language="zh-TW", region="TW", max_pages=3, **post_kwargs):
    """搜尋一個關鍵字，最多翻 max_pages 頁（Google 上限約 60 筆）。"""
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
        data = _post(api_key, body, **post_kwargs)
        results.extend(data.get("places", []))
        page_token = data.get("nextPageToken")
        if not page_token:
            break
        time.sleep(1)  # 下一頁 token 需要一點時間才會生效
    return results

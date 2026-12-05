# google地圖蒐集

輸入行業關鍵字和區域，透過 Google 官方 **Places API (New)** 蒐集店家資料（店名、地址、電話、網站、評分、評論數、營業時間、座標），自動去除重複後匯出成 CSV（Excel 可直接開啟）。

只用 Python 內建函式庫（需 Python 3.11 以上），不用另外安裝套件。

## 1. 準備 API 金鑰

1. 到 [Google Cloud Console](https://console.cloud.google.com/) 建立專案並綁定帳單。
2. 在「API 和服務」裡啟用 **Places API (New)**。
3. 建立 API 金鑰，建議把金鑰限制成只能呼叫 Places API。
4. 設定環境變數（不要把金鑰寫進程式碼或 commit 到 repo）：

```bash
export GOOGLE_MAPS_API_KEY=你的金鑰
```

## 2. 使用方式

**直接用命令列：**

```bash
python -m gmc 咖啡廳 --areas 台北市大安區 台北市信義區 --min-rating 4 --out data/咖啡廳.csv
```

**用設定檔（適合固定、大量的搜尋）：**

```bash
cp config.example.toml config.toml
python -m gmc -c config.toml
```

**先預覽會執行哪些搜尋、要打幾次 API（不花錢）：**

```bash
python -m gmc -c config.toml --dry-run
```

舊的寫法 `python google_maps_search.py 咖啡廳 --areas ...` 仍可使用。

| 參數 | 說明 |
|---|---|
| `keywords` | 一個或多個關鍵字，會跟每個區域組合搜尋 |
| `-c, --config` | TOML 設定檔 |
| `--areas` | 搜尋區域，可填多個 |
| `--out` | 輸出檔案，預設 `data/店家清單.csv` |
| `--min-rating` / `--min-reviews` | 最低評分／最低評論數 |
| `--include-closed` | 保留永久歇業的店家 |
| `--max-pages` | 每組搜尋最多翻幾頁（每頁 20 筆，上限 3） |
| `--dry-run` | 只預覽，不呼叫 API |

## 3. 注意事項

- **費用：** 每翻一頁算一次 Text Search 呼叫，`--dry-run` 會顯示最多呼叫次數。電話、網站、營業時間等欄位屬於較高的計費等級。
- **每組搜尋最多約 60 筆**（Google 的限制）。想要更完整的名單，就把區域切細，例如用「區」而不是「市」。
- 只使用官方 API，不爬 Google 地圖網頁。資料的保存與使用請遵守 Google Maps Platform 服務條款。

## 4. 專案結構

```
gmc/
  api.py      Places API 呼叫（翻頁、自動重試）
  models.py   資料欄位轉換與篩選
  config.py   設定檔讀取與合併
  export.py   匯出 CSV
  cli.py      命令列入口
tests/        單元測試：python -m unittest
```

## 5. 開發路線圖

- [x] 第一階段：多關鍵字 × 多區域、去重、篩選、設定檔、自動重試、dry-run
- [ ] 第二階段：網格搜尋（突破 60 筆上限）、SQLite 累積資料、費用預估、匯出 Excel
- [ ] 第三階段：統計報表、地圖視覺化、Streamlit 網頁介面、定期自動執行

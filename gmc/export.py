# -*- coding: utf-8 -*-
"""匯出結果。"""

import csv
import os

from .models import CSV_COLUMNS


def write_csv(rows, path):
    folder = os.path.dirname(path)
    if folder:
        os.makedirs(folder, exist_ok=True)
    # utf-8-sig 讓 Excel 打開中文不會變亂碼
    with open(path, "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(rows)

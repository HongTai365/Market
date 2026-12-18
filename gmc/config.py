# -*- coding: utf-8 -*-
"""讀取 TOML 設定檔，並與命令列參數合併。"""

import os
import tomllib

DEFAULTS = {
    "keywords": [],
    "areas": [""],
    "out": "data/店家清單.csv",
    "language": "zh-TW",
    "region": "TW",
    "max_pages": 3,
    "min_rating": 0.0,
    "min_reviews": 0,
    "include_closed": False,
    "drop_unrated": False,
}


class ConfigError(Exception):
    pass


def load_file(path):
    try:
        with open(path, "rb") as f:
            data = tomllib.load(f)
    except FileNotFoundError:
        raise ConfigError(f"找不到設定檔：{path}")
    except tomllib.TOMLDecodeError as e:
        raise ConfigError(f"設定檔格式錯誤（{path}）：{e}")
    # 允許 [search] / [filter] / [output] 分段，攤平成單一層
    flat = {}
    for key, value in data.items():
        if isinstance(value, dict):
            flat.update(value)
        else:
            flat[key] = value
    unknown = set(flat) - set(DEFAULTS)
    if unknown:
        raise ConfigError(f"設定檔有不認得的欄位：{', '.join(sorted(unknown))}")
    return flat


def build(file_values=None, cli_values=None):
    """優先順序：命令列 > 設定檔 > 預設值。"""
    cfg = dict(DEFAULTS)
    cfg.update(file_values or {})
    cfg.update({k: v for k, v in (cli_values or {}).items() if v is not None})
    if isinstance(cfg["keywords"], str):
        cfg["keywords"] = [cfg["keywords"]]
    if isinstance(cfg["areas"], str):
        cfg["areas"] = [cfg["areas"]]
    if not cfg["keywords"]:
        raise ConfigError("請至少提供一個搜尋關鍵字（命令列或設定檔的 keywords）。")
    if not cfg["areas"]:
        cfg["areas"] = [""]
    return cfg


def api_key(cli_key=None):
    return cli_key or os.environ.get("GOOGLE_MAPS_API_KEY")

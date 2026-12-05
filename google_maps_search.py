# -*- coding: utf-8 -*-
"""相容舊用法的入口，等同 `python -m gmc`。

    python google_maps_search.py "咖啡廳" --areas 台北市大安區 台北市信義區
"""

from gmc.cli import main

if __name__ == "__main__":
    main()

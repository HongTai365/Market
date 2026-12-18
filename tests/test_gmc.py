# -*- coding: utf-8 -*-
import io
import json
import os
import tempfile
import unittest
import urllib.error
from unittest import mock

from gmc import api, cli, config, export, models


def place(pid, rating=4.5, reviews=100, status="OPERATIONAL"):
    return {
        "id": pid,
        "displayName": {"text": f"店{pid}"},
        "rating": rating,
        "userRatingCount": reviews,
        "businessStatus": status,
        "location": {"latitude": 25.0, "longitude": 121.5},
    }


class FakeResp(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class ApiTest(unittest.TestCase):
    @mock.patch("gmc.api.time.sleep")
    def test_pagination(self, _sleep):
        pages = [
            {"places": [place("a")], "nextPageToken": "t1"},
            {"places": [place("b")]},
        ]
        bodies = []

        def opener(req, timeout):
            bodies.append(json.loads(req.data))
            return FakeResp(json.dumps(pages[len(bodies) - 1]).encode())

        with mock.patch("gmc.api.urllib.request.urlopen", opener):
            res = api.search_text("k", "咖啡廳")
        self.assertEqual([p["id"] for p in res], ["a", "b"])
        self.assertEqual(bodies[1]["pageToken"], "t1")

    @mock.patch("gmc.api.time.sleep")
    def test_retry_then_success(self, _sleep):
        calls = []

        def opener(req, timeout):
            calls.append(1)
            if len(calls) == 1:
                raise urllib.error.HTTPError(api.API_URL, 503, "x", {}, io.BytesIO(b"busy"))
            return FakeResp(b'{"places": []}')

        res = api._post("k", {}, opener=opener)
        self.assertEqual(res, {"places": []})
        self.assertEqual(len(calls), 2)

    def test_non_retryable_raises(self):
        def opener(req, timeout):
            raise urllib.error.HTTPError(api.API_URL, 403, "x", {}, io.BytesIO(b"denied"))

        with self.assertRaises(api.ApiError):
            api._post("k", {}, opener=opener)


class ModelsTest(unittest.TestCase):
    def test_keep(self):
        self.assertFalse(models.keep(place("a", status="CLOSED_PERMANENTLY")))
        self.assertTrue(models.keep(place("a", status="CLOSED_PERMANENTLY"), include_closed=True))
        self.assertFalse(models.keep(place("a", rating=3.9), min_rating=4.0))
        self.assertFalse(models.keep(place("a", reviews=5), min_reviews=10))
        self.assertTrue(models.keep(place("a", rating=4.0), min_rating=4.0))  # 等於也保留

    def test_unrated_kept_unless_dropped(self):
        p = place("a")
        del p["rating"]
        self.assertTrue(models.keep(p, min_rating=4.0))
        self.assertFalse(models.keep(p, min_rating=4.0, drop_unrated=True))

    def test_row(self):
        row = models.to_row(place("a"), "咖啡廳", "大安區")
        self.assertEqual(row["店名"], "店a")
        self.assertEqual(row["營業狀態"], "營業中")
        self.assertEqual(set(row), set(models.CSV_COLUMNS))


class ConfigTest(unittest.TestCase):
    def test_file_and_cli_merge(self):
        with tempfile.NamedTemporaryFile("w", suffix=".toml", delete=False, encoding="utf-8") as f:
            f.write('[search]\nkeywords = ["咖啡廳"]\nareas = ["大安區"]\n[filter]\nmin_rating = 4.0\n')
        try:
            cfg = config.build(config.load_file(f.name), {"min_rating": 3.5, "areas": None})
        finally:
            os.unlink(f.name)
        self.assertEqual(cfg["keywords"], ["咖啡廳"])
        self.assertEqual(cfg["areas"], ["大安區"])
        self.assertEqual(cfg["min_rating"], 3.5)

    def test_missing_keyword(self):
        with self.assertRaises(config.ConfigError):
            config.build({}, {})

    def test_unknown_field(self):
        with tempfile.NamedTemporaryFile("w", suffix=".toml", delete=False) as f:
            f.write("typo = 1\n")
        try:
            with self.assertRaises(config.ConfigError):
                config.load_file(f.name)
        finally:
            os.unlink(f.name)


class RunTest(unittest.TestCase):
    def test_dedupe_across_searches(self):
        cfg = config.build({}, {"keywords": ["咖啡廳"], "areas": ["A", "B"]})
        results = {"咖啡廳 A": [place("x"), place("y")], "咖啡廳 B": [place("y"), place("z")]}
        rows = cli.run(cfg, "k", search=lambda key, q, **kw: results[q], log=lambda *a: None)
        self.assertEqual([r["place_id"] for r in rows], ["x", "y", "z"])
        self.assertEqual(rows[2]["搜尋區域"], "B")

    def test_partial_save_on_error(self):
        calls = []

        def search(key, q, **kw):
            calls.append(q)
            if len(calls) == 2:
                raise api.ApiError("boom")
            return [place("x")]

        with tempfile.TemporaryDirectory() as d:
            out = os.path.join(d, "out.csv")
            argv = ["咖啡廳", "--areas", "A", "B", "--key", "k", "--out", out]
            with mock.patch("gmc.cli.api.search_text", search), \
                 mock.patch("sys.stderr", io.StringIO()):
                with self.assertRaises(SystemExit):
                    cli.main(argv)
            with open(out, encoding="utf-8-sig") as f:
                self.assertEqual(len(f.read().strip().splitlines()), 2)  # 標題 + 1 筆

    def test_export_csv(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "sub", "out.csv")
            export.write_csv([models.to_row(place("a"), "k", "A")], path)
            with open(path, encoding="utf-8-sig") as f:
                self.assertTrue(f.readline().startswith("店名,"))


if __name__ == "__main__":
    unittest.main()

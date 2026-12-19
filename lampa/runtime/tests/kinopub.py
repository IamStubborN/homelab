"""Run in a Python container sharing an offline Lampac container's network.

Start a disposable Lampac with --network none, Online and OnlinePaid loaded,
KinoPub enabled, token "fixture", httpversion 1 and host http://127.0.0.1:9011.
Run: docker run --rm -i --network container:NAME python:3-alpine python - < tests/kinopub.py
"""
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
import unittest
from urllib.parse import urlsplit
from urllib.request import urlopen


def episode(number, track):
    return {"number": number, "id": number,
            "audios": [{"author": {"id": track, "title": f"Studio {track}"},
                        "index": number, "codec": "aac", "lang": "rus"}],
            "files": [{"quality": "720p", "url": {"hls": f"https://media.example/{number}/a1.m3u8"}}]}


class Provider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # Device requests include credentials in their query string.

    def reply(self, body):
        data = json.dumps(body).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        self.reply({"code": "fixture", "user_code": "ABCDE",
                    "verification_uri": "https://kino.watch/device"})

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/v1/items/search":
            self.reply({"items": [{"id": i, "type": "serial", "year": 2020, "title": "Twin",
                                   "imdb": imdb, "kinopoisk": i + 10}
                                  for i, imdb in [(1, None), (2, 12345)]]})
        elif path in ("/v1/items/1", "/v1/items/2"):
            self.reply({"item": {"seasons": [{"number": int(path[-1]), "episodes": [
                episode(1, 7), episode(2, 8), episode(3, 7),
                episode(4, 7) | {"audios": None}, episode(5, 7)]}]}})
        else:
            self.send_error(404)


def fetch(path):
    with urlopen("http://127.0.0.1:9118/lite/kinopub" + path, timeout=10) as response:
        return response.read().decode()


class KinoPub(unittest.TestCase):
    def test_device(self):
        page = fetch("pro")
        self.assertIn("href='https://kino.watch/device'", page)
        self.assertNotIn("kino.pub", page)

    def test_search(self):
        for query, season in [("imdb_id=tt0012345", 2), ("imdb_id=tt12345", 2),
                              ("kinopoisk_id=11", 1), ("imdb_id=tt", None),
                              ("imdb_id=tt0000000", None), ("imdb_id=tt12345x", None)]:
            with self.subTest(query=query):
                result = json.loads(fetch("?rjson=true&title=Twin&year=2020&" + query))
                if season:
                    self.assertEqual(result["type"], "season")
                    self.assertEqual(result["data"][0]["id"], season)
                else:
                    self.assertEqual(result["type"], "similar")

    def test_track_starting_late(self):
        result = json.loads(fetch("?rjson=true&title=Twin&postid=2&s=2"))
        self.assertEqual(len(result["voice"]), 2)
        link = urlsplit(result["voice"][1]["url"])
        self.assertEqual(link.path, "/lite/kinopub")
        other = json.loads(fetch("?" + link.query))
        self.assertEqual([row["e"] for row in other["data"]], [2])

    def test_resume_track_after_gap(self):
        result = json.loads(fetch("?rjson=true&title=Twin&postid=2&s=2&t=7&codec=aac&lang=rus"))
        self.assertEqual([row["e"] for row in result["data"]], [1, 3, 5])
        self.assertTrue(result["data"][1]["url"].endswith("/3/a3.m3u8"))


if __name__ == "__main__":
    with HTTPServer(("127.0.0.1", 9011), Provider) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        unittest.main(verbosity=2)

import importlib.util
import json
import shutil
from pathlib import Path
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from unittest.mock import ANY, mock_open, patch

spec = importlib.util.spec_from_file_location('lampa_ai_adapter', Path(__file__).with_name('app.py'))
app = importlib.util.module_from_spec(spec)
spec.loader.exec_module(app)


class SearchFallbackTests(unittest.TestCase):
    def request_search(self, query='example'):
        server = app.ThreadingHTTPServer(('127.0.0.1', 0), app.Handler)
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': 0.01}, daemon=True)
        thread.start()
        try:
            path = '/ai/search/' + urllib.parse.quote(query, safe='')
            with urllib.request.urlopen(f'http://127.0.0.1:{server.server_port}{path}') as response:
                return response.status, json.load(response)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_tmdb_unavailable_reaches_lampac_fallback(self):
        candidates = '[{"title":"Example", "type":"movie"}]'
        fallback = {'results': [{'id': 42, 'title': 'Fallback title'}]}
        with patch.object(app, 'completion', return_value=candidates), patch.object(
            app, 'tmdb', side_effect=urllib.error.URLError('synthetic unavailable')
        ), patch.object(app, 'http_json', return_value=fallback) as backend:
            self.assertEqual(self.request_search(), (200, fallback))
            backend.assert_called_once_with(app.LAMPAC_FALLBACK_BASE + '/ai/search/example', timeout=5)

    def test_viewer_who_left_does_not_cost_a_second_request(self):
        for error in (BrokenPipeError, ConnectionResetError):
            handler = app.Handler.__new__(app.Handler)
            handler.path = '/ai/search/example'
            with patch.object(app, 'search_cards', return_value={'results': []}), \
                    patch.object(app, 'json_response', side_effect=error), patch.object(app, 'http_json') as backend:
                handler.do_GET()
                backend.assert_not_called()

    def test_long_or_excess_requests_never_reach_the_model(self):
        with patch.object(app, 'search_cards') as search, patch.object(app, 'http_json') as backend:
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.request_search('я' * 401)
            self.assertEqual(error.exception.code, 400)
            with patch.object(app, 'AI_SLOTS', threading.BoundedSemaphore(1)) as slots:
                slots.acquire()
                backend.return_value = {'results': [{'id': 42}]}
                self.assertEqual(self.request_search(), (200, {'results': [{'id': 42}]}))
                backend.assert_called_once_with(app.LAMPAC_FALLBACK_BASE + '/ai/search/example', timeout=5)
                slots.release()
                search.return_value = {'results': []}
                self.assertEqual(self.request_search()[0], 200)
                self.assertTrue(slots.acquire(blocking=False), 'the slot is returned')
                slots.release()
                search.side_effect = OSError('synthetic unavailable')

                def fallback(*args, **kwargs):
                    self.assertTrue(slots.acquire(blocking=False), 'the fallback holds no slot')
                    slots.release()
                    return {'results': []}
                backend.side_effect = fallback
                self.assertEqual(self.request_search()[0], 200)
            self.assertEqual((search.call_count, backend.call_count), (2, 2))

    def test_recommendations_share_one_deadline(self):
        clock = [0.0]
        timeouts = []

        def slow(*args, timeout, **kwargs):
            timeouts.append(timeout)
            clock[0] += timeout
            return {'id': 42}

        def model(*args, timeout, **kwargs):
            slow(timeout=timeout)
            return '[{"title":"Example","type":"movie"}]'
        with patch.object(app.time, 'monotonic', side_effect=lambda: clock[0]), \
                patch.object(app, 'tmdb', side_effect=slow), patch.object(app, 'completion', side_effect=model):
            with self.assertRaises(TimeoutError):
                app.recommendations('42', 'movie')
        self.assertEqual(timeouts, [5, 16])

    def test_valid_empty_tmdb_result_does_not_call_fallback(self):
        candidates = '[{"title":"Example", "type":"movie"}]'
        with patch.object(app, 'completion', return_value=candidates), patch.object(
            app, 'tmdb', return_value={'results': []}
        ), patch.object(app, 'web_candidates', return_value=[]), patch.object(app, 'http_json') as backend:
            self.assertEqual(self.request_search(), (200, {'results': []}))
            backend.assert_not_called()

    def test_empty_ai_answer_finds_a_title_in_the_catalog(self):
        card = {'id': 42, 'name': 'Шальной последний босс явился!', 'media_type': 'tv'}
        with patch.object(app, 'completion', return_value='[]'), patch.object(
            app, 'tmdb', return_value={'results': [card]}
        ) as catalog:
            self.assertEqual(self.request_search('последний босс явился'), (200, {'results': [card]}))
            catalog.assert_called_once_with('/search/multi', query='последний босс явился', language='ru-RU', include_adult='false', timeout=ANY)

    def test_catalog_title_with_one_extra_word_beats_an_unrelated_ai_card(self):
        card = {'id': 42, 'name': 'Шальной последний босс явился!', 'media_type': 'tv'}
        unrelated = {'id': 43, 'name': 'Другой сериал', 'media_type': 'tv'}

        def catalog(path, *, query, **params):
            return {'results': {
                'последний босс явился': [unrelated, card],
                'Другой сериал': [unrelated],
            }.get(query, [])}

        with patch.object(app, 'completion', return_value='[{"title":"Другой сериал","type":"tv"}]'), patch.object(
            app, 'tmdb', side_effect=catalog
        ):
            self.assertEqual(self.request_search('последний босс подземелья явился'), (200, {'results': [card]}))

    def test_catalog_retry_preserves_a_search_exclusion(self):
        plan = {'intent': 'identify', 'exclude': [], 'web_query': 'Назад в будущее',
                'candidates': [{'title': 'Назад в будущее', 'type': 'movie'}]}
        with patch.object(app, 'completion', return_value=json.dumps(plan)), patch.object(
            app, 'tmdb'
        ) as catalog, patch.object(app, 'web_candidates') as web:
            self.assertEqual(self.request_search('исключи назад в будущее'), (200, {'results': []}))
            catalog.assert_not_called()
            web.assert_not_called()

    def test_clear_catalog_match_uses_explicit_type_and_year_without_web(self):
        lookup = [
            {'id': 1, 'title': 'Beacon', 'media_type': 'movie', 'release_date': '2001-01-01'},
            {'id': 2, 'name': 'Beacon', 'media_type': 'tv', 'first_air_date': '2020-01-01'},
            {'id': 3, 'title': 'Beacon', 'media_type': 'movie', 'release_date': '2020-01-01'},
        ]
        plan = {'intent': 'identify', 'type': 'movie', 'year': 2020}
        with patch.object(app, 'completion', return_value=json.dumps(plan)), patch.object(
            app, 'tmdb', return_value={'results': lookup}
        ), patch.object(app, 'web_candidates') as web:
            self.assertEqual(self.request_search('фильм Beacon 2020'), (200, {'results': [lookup[2]]}))
            web.assert_not_called()

    def test_weak_plot_match_uses_web_once_and_checks_imdb_id_in_tmdb(self):
        plan = {'intent': 'identify', 'type': 'movie', 'year': 2020, 'web_query': 'film lighthouse moving through time'}
        card = {'id': 42, 'title': 'Beacon', 'release_date': '2020-01-01'}

        def catalog(path, **params):
            if path == '/find/tt1234567':
                self.assertEqual(params['external_source'], 'imdb_id')
                return {'movie_results': [card]}
            return {'results': []}

        with patch.object(app, 'completion', return_value=json.dumps(plan)), patch.object(
            app, 'tmdb', side_effect=catalog
        ), patch.object(app, 'web_candidates', return_value=[{'imdb_id': 'tt1234567'}]) as web:
            self.assertEqual(self.request_search('фильм где маяк перемещается во времени'), (200, {'results': [{**card, 'media_type': 'movie'}]}))
            web.assert_called_once_with(plan['web_query'], ANY)

    def test_web_failure_keeps_the_catalog_card_from_the_model(self):
        plan = {'intent': 'identify', 'candidates': [{'title': 'Beacon', 'type': 'movie'}]}
        card = {'id': 42, 'title': 'Beacon', 'media_type': 'movie'}

        def catalog(path, *, query, **params):
            return {'results': [card] if query == 'Beacon' else []}

        with patch.object(app, 'completion', return_value=json.dumps(plan)), patch.object(
            app, 'tmdb', side_effect=catalog
        ), patch.object(app, 'web_candidates', side_effect=TimeoutError):
            self.assertEqual(self.request_search('фильм где маяк перемещается во времени'), (200, {'results': [card]}))

    def test_recommendation_filters_explicit_excluded_titles_locally(self):
        first = {'id': 42, 'title': 'Beacon', 'media_type': 'movie'}
        excluded = {'id': 43, 'title': 'Календарь', 'original_title': 'The Calendar', 'media_type': 'movie'}
        plan = {'intent': 'recommend', 'type': 'movie', 'exclude': ['The Calendar'],
                'candidates': [{'title': 'Beacon'}, {'title': 'Календарь'}]}

        def catalog(path, *, query, **params):
            return {'results': [first if query == 'Beacon' else excluded]}

        with patch.object(app, 'completion', return_value=json.dumps(plan)), patch.object(
            app, 'tmdb', side_effect=catalog
        ), patch.object(app, 'web_candidates') as web:
            self.assertEqual(self.request_search('фильмы про время кроме Календаря'), (200, {'results': [first]}))
            web.assert_not_called()

    def test_tavily_uses_one_bounded_search_and_reads_ids_from_catalog_links(self):
        hits = {'results': [
            {'url': 5},
            {'url': 'https://www.imdb.com/title/tt1234567/?example=1', 'title': 'Example'},
            {'url': 'https://www.themoviedb.org/tv/42-beacon', 'title': 'Beacon'},
            {'url': 'https://example.test/title/tt7654321/', 'title': 'Beacon (2020 film) | Test Site'},
        ]}
        with patch('builtins.open', mock_open(read_data='test-key\n')), patch.object(app, 'http_json', return_value=hits) as http:
            self.assertEqual(app.web_candidates('clue', 3), [
                {'imdb_id': 'tt1234567'}, {'type': 'tv', 'tmdb_id': 42}, {'title': 'Beacon', 'year': 2020},
            ])
            http.assert_called_once_with(
                'https://api.tavily.com/search', method='POST', timeout=3,
                headers={'Authorization': 'Bearer test-key'},
                payload={'query': 'clue', 'search_depth': 'basic', 'max_results': 5,
                         'include_answer': False, 'include_raw_content': False},
            )

    def test_model_cannot_make_catalog_id_requests(self):
        with patch.object(app, 'tmdb') as catalog:
            self.assertEqual(app.resolve_candidates([{'imdb_id': 'tt1234567'}, {'tmdb_id': 1, 'type': 'tv'}]), [])
            catalog.assert_not_called()

    def test_invalid_web_tmdb_response_keeps_the_catalog_card_from_the_model(self):
        plan = {'intent': 'identify', 'candidates': [{'title': 'Beacon', 'type': 'movie'}]}
        card = {'id': 42, 'title': 'Beacon', 'media_type': 'movie'}

        def catalog(path, **params):
            if path == '/find/tt1234567':
                return []
            return {'results': [card] if params['query'] == 'Beacon' else []}

        with patch.object(app, 'completion', return_value=json.dumps(plan)), patch.object(
            app, 'tmdb', side_effect=catalog
        ), patch.object(app, 'web_candidates', return_value=[{'imdb_id': 'tt1234567'}]):
            self.assertEqual(self.request_search('фильм где маяк перемещается во времени'), (200, {'results': [card]}))


class RecapTests(unittest.TestCase):
    def setUp(self):
        self.body = {"id": 32, "watched": [{"season": 1, "episode": 1}, {"season": 1, "episode": 3}]}

    @staticmethod
    def catalog(path, **params):
        number = int(path.rsplit("/", 1)[-1])
        return {"show_id": 32, "season_number": 1, "episode_number": number,
                "overview": f"Эпизод {number}. На берегу маяк.",
                "still_path": f"/frame{number}.jpg",
                "credits": {"cast": [{"name": "Актёр", "character": "Смотритель",
                                      "profile_path": "//external.invalid/image.jpg"}]}}

    def test_explicit_episodes_only_and_no_remote_ai_by_default(self):
        self.body["watched"].append(self.body["watched"][0])
        with patch.object(app, "tmdb", side_effect=self.catalog) as tmdb, patch.object(app, "completion") as ai:
            code, data = app.recap(self.body)
        self.assertEqual(code, 200)
        ai.assert_not_called()
        self.assertCountEqual([c.args[0] for c in tmdb.call_args_list],
                              ["/tv/32/season/1/episode/1", "/tv/32/season/1/episode/3"])
        self.assertEqual([s["still_path"] for s in data["slides"]], ["/frame1.jpg", "/frame3.jpg"])
        self.assertEqual(data["cast"], [{"name": "Актёр", "character": "Смотритель", "profile_path": None}])
        self.assertFalse(data["partial"])

    def test_mismatched_metadata_is_excluded(self):
        def wrong(path, **kwargs):
            result = self.catalog(path)
            if path.endswith("/3"):
                result.update(episode_number=4, overview="Unwatched")
            return result
        with patch.object(app, "tmdb", side_effect=wrong):
            code, data = app.recap(self.body)
        self.assertEqual(code, 200)
        self.assertTrue(data["partial"])
        self.assertNotIn("Unwatched", str(data))
        self.assertEqual(len(data["slides"]), 1)

    def test_no_catalog_and_no_descriptions(self):
        with patch.object(app, "tmdb", side_effect=TimeoutError()):
            self.assertEqual(app.recap(self.body)[0], 503)
        with patch.object(app, "tmdb", side_effect=lambda path, **kw: dict(self.catalog(path), overview="")):
            self.assertEqual(app.recap(self.body)[0], 422)

    def test_ai_cannot_inject_spoilers_or_observe_extra_request_fields(self):
        with patch.object(app, "tmdb", side_effect=self.catalog), patch.object(
            app, "completion", return_value='["Spoiler"]'
        ) as ai:
            code, data = app.recap(dict(self.body, ai=True, profile="secret"))
        self.assertEqual(code, 200)
        self.assertNotIn("Spoiler", str(data))
        self.assertFalse(data["ai"])
        self.assertNotIn("secret", ai.call_args.args[1])
        self.assertNotIn("frame", ai.call_args.args[1])
        with patch.object(app, "tmdb", side_effect=self.catalog), patch.object(app, "completion", return_value='[1]'):
            _, data = app.recap(dict(self.body, ai=True, question="Что на берегу?"))
        self.assertTrue(data["ai"])
        self.assertEqual(data["answer"], "На берегу маяк.")

    def test_character_lookup_and_unknown(self):
        with patch.object(app, "tmdb", side_effect=self.catalog):
            _, data = app.recap(dict(self.body, question="Кто такой Смотритель?"))
            _, missing = app.recap(dict(self.body, question="Где ледник?"))
        self.assertIn("Актёр", data["answer"])
        self.assertIn("нет ответа", missing["answer"])

    def test_bad_request_never_calls_tmdb(self):
        with patch.object(app, "tmdb") as backend:
            for change in ({"id": True}, {"question": "x"*401}, {"watched": self.body["watched"] * 13},
                           {"watched": [{"season": 1, "episode": 0}]}, {"watched": []}):
                self.assertEqual(app.recap(dict(self.body, **change))[0], 400)
            backend.assert_not_called()

    def post(self, path, body):
        with app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler) as server:
            thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
            thread.start()
            try:
                request = urllib.request.Request(f"http://127.0.0.1:{server.server_port}" + path,
                                                 data=json.dumps(body).encode(),
                                                 headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(request, timeout=10) as response:
                    self.assertEqual(response.headers["Cache-Control"], "no-store")
                    return response.read()
            finally:
                server.shutdown()
                thread.join()

    def test_http_and_rejections(self):
        with patch.object(app, "tmdb", side_effect=self.catalog):
            result = json.loads(self.post("/ai/recap", self.body))
        self.assertEqual(len(result["slides"]), 2)
        with patch.object(app, "http_json") as fallback, patch.object(app, "speech") as speech:
            with self.assertRaises(urllib.error.HTTPError) as error:
                self.post("/ai/recap/speech", {"text": "a"*1501})
            self.assertEqual(error.exception.code, 400)
            speech.assert_not_called()
            fallback.assert_not_called()

    @unittest.skipUnless(shutil.which("espeak-ng"), "run inside ai-adapter image")
    def test_real_russian_speech_http(self):
        import io
        import wave
        body = self.post("/ai/recap/speech", {"text": "В предыдущей серии герои встретились на маяке."})
        with wave.open(io.BytesIO(body), "rb") as wav:
            self.assertGreater(wav.getnframes(), wav.getframerate())
            self.assertEqual(len(wav.readframes(wav.getnframes())), wav.getnframes()*2)

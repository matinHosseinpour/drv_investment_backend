import importlib.util
import json
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "gold_d1_online", Path(__file__).resolve().parents[1] / "collector" / "gold_d1_online.py"
)
d1 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(d1)


class GoldOnlineTest(unittest.TestCase):
    def session(self, previous, day):
        start, end = d1.clock(previous, 16, zone=d1.NY), d1.clock(day, 16, zone=d1.NY)
        hours = {}
        for stamp in range(start, end, d1.HOUR):
            local = d1.datetime.fromtimestamp(stamp, d1.NY)
            if (local.hour == 17 or local.weekday() == 5
                    or local.weekday() == 4 and local.hour >= 17
                    or local.weekday() == 6 and local.hour < 18):
                continue
            value = 4000 + len(hours)
            hours[stamp] = [stamp, value, value + 3, value - 2, value + 1]
        spots = {previous: 3999, day: hours[end - d1.HOUR][4]}
        return hours, spots, end

    def test_ny_candles_keep_the_anchor_and_only_observed_ohlc(self):
        hours, spots, end = self.session(date(2026, 12, 2), date(2026, 12, 3))
        rows = d1.ny_close_ohlc(hours, spots, end)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['observedHours'], 23)
        self.assertEqual(rows[0]['close'], spots[date(2026, 12, 3)])
        self.assertEqual(rows[0]['open'], 4000)
        self.assertEqual(rows[0]['high'], 4025)
        self.assertEqual(rows[0]['low'], 3998)
        self.assertNotIn('volume', rows[0])
        self.assertEqual(d1.ny_close_ohlc(hours, spots, end - 1), [])
        del hours[sorted(hours)[10]]
        self.assertEqual(d1.ny_close_ohlc(hours, spots, end), [])

    def test_ny_candles_handle_weekends_and_both_dst_transitions(self):
        for previous, day in [(date(2026, 3, 6), date(2026, 3, 9)),
                              (date(2026, 10, 30), date(2026, 11, 2))]:
            hours, spots, end = self.session(previous, day)
            rows = d1.ny_close_ohlc(hours, spots, end)
            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0]['observedHours'], 23)
            self.assertEqual(rows[0]['sessionEnd'], d1.clock(day, 16, zone=d1.NY))
            self.assertEqual(rows[0]['date'], day.isoformat())
            # A shortened holiday or invalid source candle is not a full bar.
            hours[min(hours)][2] = hours[min(hours)][3] - 1
            self.assertEqual(d1.ny_close_ohlc(hours, spots, end), [])

    def test_biquote_keeps_only_completed_genuine_bars(self):
        candle = {"open": 4000, "high": 4050, "low": 3980, "close": 4040, "tickVolume": 20}
        payload = {
            "symbol": "XAUUSD",
            "bars": [
                {**candle, "openTime": "2026-12-04T20:00:00Z", "isOpen": False},
                {**candle, "openTime": "2026-12-04T21:00:00Z", "isOpen": True},
                {**candle, "openTime": "2026-12-04T19:00:00Z", "isOpen": False, "tickVolume": 0},
            ],
        }
        now = d1.clock(date(2026, 12, 4), 22)
        with patch.object(d1, "read_online", return_value=json.dumps(payload).encode()):
            result = d1.biquote("1h", now)
        self.assertEqual(len(result), 1)
        prices, _ = d1.axis({row[0]: row for row in result}, now)
        self.assertEqual(prices, {date(2026, 12, 4): 4040})

    def test_session_requires_observation_before_forecast_target_is_published(self):
        friday, monday = date(2026, 12, 4), date(2026, 12, 7)
        prices = {friday: 4040}
        self.assertIsNone(d1.next_observed_session(prices, {friday}, d1.clock(monday, 10)))
        self.assertEqual(d1.next_observed_session(prices, {friday, monday}, d1.clock(monday, 12)), "2026-12-07")
        self.assertIsNone(d1.next_observed_session(prices, {friday, monday}, d1.clock(monday, 16, zone=d1.NY)))

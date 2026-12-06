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

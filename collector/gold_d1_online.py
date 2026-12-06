"""Read online market observations and align them to the forecast clock."""

import argparse
import csv
import io
import json
import lzma
import math
import os
import struct
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta, timezone
from html.parser import HTMLParser
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

UTC = timezone.utc
NY = ZoneInfo("America/New_York")
LONDON = ZoneInfo("Europe/London")
SHANGHAI = ZoneInfo("Asia/Shanghai")
SYDNEY = ZoneInfo("Australia/Sydney")
TOKYO = ZoneInfo("Asia/Tokyo")
HOUR = 3600
START = date(2009, 8, 1)
DUKASCOPY = "https://datafeed.dukascopy.com/datafeed/XAUUSD/"
SEPAUL = ("https://raw.githubusercontent.com/sepaulresearch/market-datasets/"
           "8a133f5bf704babc4633ed76afb4e9a85aa184ae/data/xauusd/xauusd_raw_spread_multitf.zip")
YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/"
BIQUOTE = "https://biquote.io/api/XAUUSD/ohlc"
ECB = "https://data-api.ecb.europa.eu/service/data/EXR/D.USD+CNY.EUR.SP00.A"
FRED = "https://fred.stlouisfed.org/graph/fredgraph.csv"
USER_AGENT = "Mozilla/5.0 (compatible; GPP Market Observations)"


def read_online(url, limit=8_000_000, headers=None):
    with urlopen(Request(url, headers={"User-Agent": USER_AGENT, **(headers or {})}), timeout=12) as response:
        body = response.read(limit + 1)
    if not body or len(body) > limit:
        raise ValueError("invalid_response_size")
    return body


def publish(file, data):
    with NamedTemporaryFile(mode="w", dir=file.parent, prefix=file.name + ".", delete=False) as handle:
        temporary = handle.name
        try:
            json.dump(data, handle, allow_nan=False, separators=(",", ":"))
        except Exception:
            os.unlink(temporary)
            raise
    try:
        os.replace(temporary, file)
    finally:
        Path(temporary).unlink(missing_ok=True)


def positive(value):
    return isinstance(value, (int, float)) and math.isfinite(value) and value > 0


def clock(day, hour, minute=0, zone=UTC):
    return int(datetime.combine(day, time(hour, minute), zone).timestamp())


def bi5(body, start, duration, resolution):
    decoder = lzma.LZMADecompressor(format=lzma.FORMAT_ALONE, memlimit=32_000_000)
    expanded = decoder.decompress(body, max_length=6_000_000)
    if not decoder.eof or len(expanded) % 24:
        raise ValueError("invalid_candle_payload")
    rows = []
    for offset, op, close, low, high, volume in struct.iter_unpack(">IIIIIf", expanded):
        if offset >= duration or offset % resolution:
            raise ValueError("invalid_candle_time")
        if low <= min(op, close) and max(op, close) <= high and low > 0 and positive(volume):
            rows.append([start + offset, op / 1000, high / 1000, low / 1000, close / 1000])
    return rows


def month_back(day, n):
    year, month = divmod(day.year * 12 + day.month - 1 - n, 12)
    return date(year, month + 1, 1)


def bar_path(day):
    return f"{day.year}/{day.month - 1:02d}/"


def hourly_month(day):
    body = read_online(DUKASCOPY + bar_path(day) + "BID_candles_hour_1.bi5", 150_000)
    return bi5(body, clock(day, 0), clock(month_back(day, -1), 0) - clock(day, 0), HOUR)


def venue_spot(day):
    body = read_online(DUKASCOPY + bar_path(day) + f"{day.day:02d}/BID_candles_min_1.bi5", 150_000)
    minutes = {row[0]: row[4] for row in bi5(body, clock(day, 0), 24 * HOUR, 60)}
    return [
        minutes.get(clock(day, 15, 29, SHANGHAI)),
        minutes.get(clock(day, 16, 29, LONDON)),
    ]


def sepaul():
    hours, half_hours = {}, {}
    with zipfile.ZipFile(io.BytesIO(read_online(SEPAUL, 65_000_000))) as archive:
        for resolution, target in (("h1", hours), ("m30", half_hours)):
            member, = [name for name in archive.namelist() if Path(name).name == f"xauusd_{resolution}.csv"]
            if archive.getinfo(member).file_size > 15_000_000:
                raise ValueError("invalid_archive_size")
            with archive.open(member) as file:
                for row in csv.DictReader(io.TextIOWrapper(file, encoding="utf-8-sig")):
                    stamp = int(datetime.fromisoformat(row["time"]).replace(tzinfo=UTC).timestamp())
                    values = [float(row[key]) for key in ("open", "high", "low", "close")]
                    if all(map(positive, values)):
                        target[stamp] = [stamp, *values]
    return {"hours": list(hours.values()), "halfHours": list(half_hours.values())}


def yahoo(symbol, kind, query):
    url = YAHOO + quote(symbol, safe="") + "?" + urlencode(query)
    result = json.loads(read_online(url))["chart"]["result"][0]
    meta = result["meta"]
    if meta["symbol"] != symbol or meta["currency"] != "USD" or meta["instrumentType"] != kind:
        raise ValueError("mismatched_instrument")
    bars = result["indicators"]["quote"][0]
    rows = {}
    for stamp, close, volume in zip(result["timestamp"], bars["close"], bars["volume"], strict=True):
        if positive(close) and positive(volume):
            rows[int(stamp)] = (close, volume)
    return rows


def gc_rows(now):
    bars = yahoo("GC=F", "FUTURE", {"range": "730d", "interval": "1h"})
    return {
        local.date().isoformat(): list(value)
        for stamp, value in bars.items()
        if stamp + HOUR <= now and (local := datetime.fromtimestamp(stamp, NY)).weekday() < 5
        and (local.hour, local.minute, local.second) == (15, 0, 0)
    }


class YahooHistory(HTMLParser):
    def __init__(self):
        super().__init__()
        self.active = False
        self.row = None
        self.rows = []

    def handle_starttag(self, tag, attrs):
        if tag == "tbody":
            self.active = True
        elif tag == "tr" and self.active:
            self.row = []

    def handle_endtag(self, tag):
        if tag == "tbody":
            self.active = False
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None

    def handle_data(self, text):
        if self.row is not None and text.strip():
            self.row.append(text.strip())


def igln_page(now):
    url = "https://finance.yahoo.com/quote/IGLN.L/history/?" + urlencode({"period1": 1302220800, "period2": now})
    page = YahooHistory()
    body = read_online(url).decode("utf-8")
    if "Currency in USD" not in body:
        raise ValueError("mismatched_instrument")
    page.feed(body)
    rows = {}
    for fields in page.rows:
        if len(fields) != 7:
            continue
        try:
            day = datetime.strptime(fields[0], "%b %d, %Y").date()
            close, volume = (float(fields[i].replace(",", "")) for i in (4, 6))
        except ValueError:
            continue
        if positive(close) and positive(volume) and clock(day, 16, 35, LONDON) <= now:
            rows[day.isoformat()] = [close, volume]
    return rows


def igln_rows(now):
    result = yahoo("IGLN.L", "EQUITY", {"period1": 1302220800, "period2": now, "interval": "1d"})
    rows = {}
    for stamp, value in result.items():
        day = datetime.fromtimestamp(stamp, LONDON).date()
        if clock(day, 16, 35, LONDON) <= now:
            rows[day.isoformat()] = list(value)
    if len(rows) < 750:
        try:
            rows = {**igln_page(now), **rows}
        except (OSError, ValueError):
            pass
    return rows


def biquote(interval, now):
    resolution = HOUR if interval == "1h" else HOUR // 2
    payload = json.loads(read_online(BIQUOTE + "?" + urlencode({"interval": interval, "limit": 500})))
    if payload["symbol"] != "XAUUSD":
        raise ValueError("mismatched_instrument")
    result = {}
    for row in payload["bars"]:
        opened = datetime.fromisoformat(row["openTime"].replace("Z", "+00:00"))
        start = int(opened.timestamp())
        values = [row[key] for key in ("open", "high", "low", "close")]
        if opened.tzinfo and start % resolution == 0 and start + resolution <= now and row["isOpen"] is False \
                and all(map(positive, values)) and positive(row["tickVolume"]):
            result[start] = [start, *values]
    return list(result.values())


def csv_online(url, query):
    return csv.DictReader(io.StringIO(read_online(url + "?" + urlencode(query)).decode("utf-8-sig")))


def currency():
    rows = {}
    for row in csv_online(ECB, {"startPeriod": "2009-01-01", "format": "csvdata"}):
        if not row["OBS_VALUE"]:
            continue
        value = float(row["OBS_VALUE"])
        if positive(value):
            rows.setdefault(row["TIME_PERIOD"], {})[row["CURRENCY"]] = value
    return {day: values["CNY"] / values["USD"] for day, values in rows.items() if {"CNY", "USD"} <= values.keys()}


def inflation():
    rows = []
    for row in csv_online(FRED, {"id": "CPIAUCSL", "cosd": "1998-01-01"}):
        raw = row["CPIAUCSL"]
        if raw in ("", "."):
            continue
        value = float(raw)
        if positive(value):
            rows.append([row["observation_date"][:7], value])
    return rows


def axis(hours, now):
    spots, observed = {}, set()
    for stamp, row in hours.items():
        if stamp + HOUR > now:
            continue
        local = datetime.fromtimestamp(stamp, NY)
        if local.weekday() < 5:
            observed.add(local.date())
            if local.hour == 15:
                spots[local.date()] = row[4]
    return spots, observed


def covered(hours, start, end):
    return start < end and all(stamp in hours for stamp in range(start, end, HOUR))


def eligibility(hours, spots):
    """Reconstruct the common prior-session availability mask from observed bars."""
    dates = sorted(spots)
    availability = []
    for i, day in enumerate(dates):
        boundary = [clock(day, 0), clock(day, 8, zone=LONDON), clock(day, 8, zone=NY),
                    clock(day, 17, zone=LONDON), clock(day, 16, zone=NY)]
        segments = [covered(hours, a, b) for a, b in zip(boundary, boundary[1:])]
        sessions = [(SYDNEY, 10, 17), (TOKYO, 9, 18), (LONDON, 8, 17), (NY, 8, 16)]
        opens = [clock(day, op, zone=zone) for zone, op, _ in sessions]
        complete = [covered(hours, start, clock(day, end, zone=zone))
                    for start, (zone, _, end) in zip(opens, sessions)]
        gaps = [stamp in hours and stamp - HOUR in hours for stamp in opens[1:]]
        overnight = i > 0 and day - dates[i - 1] <= timedelta(days=4) and boundary[0] in hours
        previous = i > 1 and dates[i - 1] - dates[i - 2] <= timedelta(days=4)
        availability.append(segments + complete + gaps + [overnight, segments[0] and segments[-1], previous])
    result = []
    for i, day in enumerate(dates):
        if i < 5:
            continue
        if all(
            all(sum(column) >= math.ceil(0.8 * window) for column in zip(*availability[max(0, i - lag - window + 1):i - lag + 1]))
            for window in (1, 3, 5, 10, 20) for lag in (0, 1, 2, 5)
        ):
            result.append(day.isoformat())
    return result


def daily_ohlc(hours, now):
    daily = {}
    for stamp in sorted(hours):
        day = datetime.fromtimestamp(stamp, UTC).date()
        if clock(day + timedelta(days=1), 0) > now or day.weekday() >= 5:
            continue
        row = hours[stamp]
        if day not in daily:
            daily[day] = [day.isoformat(), *row[1:]]
        else:
            item = daily[day]
            item[2] = max(item[2], row[2])
            item[3] = min(item[3], row[3])
            item[4] = row[4]
    return list(daily.values())


def ny_close_ohlc(hours, spots, now):
    """Observed OHLC between consecutive NY 16:00 anchors, with no filled bars.

    Normal XAU market closures: 17:00-18:00 NY and the Friday-Sunday break.
    Any other missing hour (including a shortened holiday session) withholds
    that candle. All genuinely observed hours, including off-schedule ones,
    contribute to the range. UTC-midnight macro OHLC remains separate.
    """
    result = []
    days = sorted(spots)
    for previous, day in zip(days, days[1:]):
        if (day - previous).days > 4:
            continue
        start, end = clock(previous, 16, zone=NY), clock(day, 16, zone=NY)
        if end > now:
            continue
        rows = []
        complete = True
        for stamp in range(start, end, HOUR):
            local = datetime.fromtimestamp(stamp, NY)
            closed = (local.hour == 17 or local.weekday() == 5
                      or local.weekday() == 4 and local.hour >= 17
                      or local.weekday() == 6 and local.hour < 18)
            row = hours.get(stamp)
            if row is not None:
                values = row[1:5]
                if (len(values) != 4 or not all(positive(v) for v in values)
                        or row[2] < max(row[1], row[4]) or row[3] > min(row[1], row[4])):
                    complete = False
                    break
                rows.append(row)
            elif not closed:
                complete = False
                break
        if not complete or not rows or rows[-1][0] != end - HOUR or rows[-1][4] != spots[day]:
            continue
        result.append(dict(date=day.isoformat(), open=rows[0][1], high=max(r[2] for r in rows),
                           low=min(r[3] for r in rows), close=rows[-1][4], ohlcValid=True,
                           sessionStart=start, sessionEnd=end, observedHours=len(rows)))
    return result


def next_observed_session(spots, observed, now):
    if not spots:
        return None
    origin = max(spots)
    possible = sorted(day for day in observed if origin < day <= origin + timedelta(days=4))
    if possible and now < clock(possible[0], 16, zone=NY):
        return possible[0].isoformat()
    return None


def cached(path, default):
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return default


def refresh(directory, shanghai_path, now):
    directory.mkdir(parents=True, exist_ok=True)
    now_utc = datetime.fromtimestamp(now, UTC)
    state_file = directory / "sources.json"
    state = cached(state_file, {})
    work = {
        "igln": (lambda: igln_rows(now), 3600),
        "gc": (lambda: gc_rows(now), 900),
        "ecb": (currency, 3600),
        "cpi": (inflation, 21600),
        "spot_h1_recent": (lambda: biquote("1h", now), 60),
        "spot_m30_recent": (lambda: biquote("30m", now), 300),
    }

    def update(name, get, interval):
        old = state.get(name, {})
        if now < old.get("nextCheck", 0):
            return old
        try:
            received = get()
            if not received:
                raise ValueError("empty_source")
            if name in ("spot_h1_recent", "spot_m30_recent"):
                received = list({row[0]: row for row in old.get("value", []) + received}.values())
            return {"value": received, "checkedAt": now, "successAt": now, "nextCheck": now + interval, "error": None}
        except (OSError, ValueError, TypeError, KeyError, IndexError):
            return {**old, "checkedAt": now, "nextCheck": now + 300, "error": "source_unavailable"}

    with ThreadPoolExecutor(max_workers=4) as pool:
        jobs = {name: pool.submit(update, name, get, interval) for name, (get, interval) in work.items()}
        for name, job in jobs.items():
            state[name] = job.result()
    sepaul_file = directory / "sepaul.json"
    archive = cached(sepaul_file, {"hours": [], "halfHours": []})
    if not archive["hours"] and now >= state.get("sepaul", {}).get("nextCheck", 0):
        state["sepaul"] = {"checkedAt": now, "nextCheck": now + 3600, "error": None}
        try:
            archive = sepaul()
            publish(sepaul_file, archive)
            state["sepaul"]["successAt"] = now
        except (OSError, ValueError, TypeError, KeyError, zipfile.BadZipFile):
            state["sepaul"]["error"] = "source_unavailable"
    month = now_utc.date().replace(day=1)
    months = [month_back(month, i) for i in range((month.year - START.year) * 12 + month.month - START.month + 1)]
    hour_state = state.get("spot", {})
    if now >= hour_state.get("nextCheck", 0):
        failures = 0
        completed = 0
        attempted = hour_state.get("months", {})
        for day in months:
            month_key = day.isoformat()[:7]
            file = directory / ("h1-" + month_key + ".json")
            if file.exists() and (day < months[1] or now - file.stat().st_mtime < 300):
                continue
            if now < attempted.get(month_key, 0):
                continue
            try:
                rows = hourly_month(day)
                if rows:
                    publish(file, rows)
                    completed += 1
                attempted[month_key] = now + (300 if rows else 1800)
            except (OSError, ValueError, lzma.LZMAError):
                attempted[month_key] = now + (300 if day >= months[1] else 1800)
                failures += 1
            if completed >= 8 or failures >= 2:
                break
        state["spot"] = {"checkedAt": now, "successAt": now if completed else hour_state.get("successAt"),
                         "nextCheck": now + 60, "months": attempted, "error": "source_unavailable" if failures else None}
    live_hours = {row[0]: row for file in directory.glob("h1-????-??.json") for row in cached(file, []) if row[0] + HOUR <= now}
    recent = {row[0]: row for row in state.get("spot_h1_recent", {}).get("value", []) if row[0] + HOUR <= now}
    live_hours.update(recent)
    hours = {**live_hours, **{row[0]: row for row in archive["hours"] if row[0] + HOUR <= now}}
    spots, observed = axis(hours, now)
    shanghai = dict(cached(shanghai_path, []))
    gc, igln, rates = (state.get(name, {}).get("value", {}) for name in ("gc", "igln", "ecb"))
    aligned_file = directory / "venue_spot.json"
    aligned = cached(aligned_file, {})
    dates = {day.isoformat() for day in spots}
    m30 = {row[0]: row[4] for row in archive["halfHours"] if row[0] + 30 * 60 <= now}
    recent_m30 = {row[0]: row[4] for row in state.get("spot_m30_recent", {}).get("value", []) if row[0] + 30 * 60 <= now}
    archived_venues = {}
    for day in dates & igln.keys():
        day_value = date.fromisoformat(day)
        sh, ld = m30.get(clock(day_value, 15, 0, SHANGHAI)), m30.get(clock(day_value, 16, 0, LONDON))
        if sh is None and ld is None and clock(day_value, 15, zone=NY) in recent:
            sh, ld = recent_m30.get(clock(day_value, 15, 0, SHANGHAI)), recent_m30.get(clock(day_value, 16, 0, LONDON))
        if sh is not None or ld is not None:
            archived_venues[day] = [sh, ld]
    if gc:
        # A London ratio older than this cannot enter any available GC day's
        # trailing window of 60 weekdays.
        first_needed = (date.fromisoformat(min(gc)) - timedelta(days=90)).isoformat()
        venue_dates = sorted(
            (day for day in (dates & igln.keys()) - aligned.keys() - archived_venues.keys() if day >= first_needed),
            reverse=True,
        )
    else:
        venue_dates = []
    if venue_dates and now >= state.get("venue_spot", {}).get("nextCheck", 0):
        failures = 0
        for day in venue_dates[:16]:
            try:
                aligned[day] = venue_spot(date.fromisoformat(day))
            except HTTPError as error:
                if error.code == 404:
                    aligned[day] = [None, None]
                else:
                    failures += 1
            except (OSError, ValueError, lzma.LZMAError):
                failures += 1
            if failures >= 2:
                break
        publish(aligned_file, aligned)
        state["venue_spot"] = {"checkedAt": now, "nextCheck": now + 300, "error": "source_unavailable" if failures else None}
    publish(state_file, state)
    venues = []
    for day in sorted(dates | igln.keys()):
        close, volume = igln.get(day, [None, None])
        gc_close, gc_volume = gc.get(day, [None, None])
        sh, ld = archived_venues.get(day, aligned.get(day, [None, None]))
        venues.append(dict(date=day, iglnClose=close, iglnVolume=volume, londonSpot=ld,
                           shanghaiClose=shanghai.get(day), shanghaiSpot=sh, cnyPerUsd=rates.get(day),
                           gcClose=gc_close, gcVolume=gc_volume))
    return {
        "asOfDate": max(spots).isoformat() if spots else None,
        "nextSessionDate": next_observed_session(spots, observed & axis(live_hours, now)[1], now),
        "spotCloses": [{"date": day.isoformat(), "price": spots[day]} for day in sorted(spots)],
        "spotCandles": ny_close_ohlc(hours, spots, now),
        "dailyOhlc": daily_ohlc(hours, now),
        "eligibleDates": eligibility(hours, spots),
        "venues": venues,
        "cpi": state.get("cpi", {}).get("value", []),
        "sources": {name: {key: value for key, value in item.items() if key not in ("value", "months")}
                    for name, item in state.items()},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, required=True)
    parser.add_argument("--shanghai", type=Path, required=True)
    cfg = parser.parse_args()
    outcome = refresh(cfg.directory, cfg.shanghai, int(datetime.now(UTC).timestamp()))
    publish(cfg.directory / "observations.json", outcome)
    print(json.dumps({"asOfDate": outcome["asOfDate"], "observations": len(outcome["spotCloses"]),
                      "eligible": len(outcome["eligibleDates"]), "sources": outcome["sources"]}))

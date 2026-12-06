"""Align local, sourced price bars to the session clocks used by GPP V23-D1."""

import argparse
import csv
import io
import json
import math
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

NEW_YORK = ZoneInfo("America/New_York")
LONDON = ZoneInfo("Europe/London")
SHANGHAI = ZoneInfo("Asia/Shanghai")
M30_SWITCH = "2021-01-04"
FEATURES = "Y2 S U V Q Q3 Q6 E H C D F T J I Z M O SP2 SP11 X BD9 A IK IM".split()


def csv_rows(file):
    with file.open(encoding="utf-8-sig", newline="") as stream:
        yield from csv.DictReader(stream)


def sepaul_rows(file):
    if file.suffix.lower() != ".zip":
        yield from csv_rows(file)
        return
    with zipfile.ZipFile(file) as archive:
        members = [name for name in archive.namelist() if Path(name).name == "xauusd_m30.csv"]
        if len(members) != 1:
            raise ValueError("Expected one xauusd_m30.csv in the Sepaul archive")
        with archive.open(members[0]) as member:
            yield from csv.DictReader(io.TextIOWrapper(member, encoding="utf-8-sig"))


def parquet_rows(file):
    import pyarrow.parquet as parquet

    for batch in parquet.ParquetFile(file).iter_batches(columns=["time_utc", "close"]):
        yield from batch.to_pylist()


def number(raw, positive=False):
    try:
        value = float(raw)
    except (ValueError, TypeError):
        return None
    return value if math.isfinite(value) and (not positive or value > 0) else None


def timestamp(raw, zone):
    value = raw if isinstance(raw, datetime) else datetime.fromisoformat(raw)
    return value if value.tzinfo else value.replace(tzinfo=zone)


def unique(mapping, key, value):
    if key in mapping:
        raise ValueError(f"Duplicate observation for {key}")
    mapping[key] = value


def anchor(rows, column, zone, hour, minute, *, end_minutes, input_zone=timezone.utc, volume=False):
    result = {}
    for row in rows:
        at = timestamp(row[column], input_zone).astimezone(timezone.utc)
        local = (at + timedelta(minutes=end_minutes)).astimezone(zone)
        if (local.hour, local.minute, local.second, local.microsecond) != (hour, minute, 0, 0):
            continue
        if local.weekday() > 4:
            continue
        close = number(row["close"], positive=True)
        quantity = number(row["volume"], positive=True) if volume else None
        if close is not None and (not volume or quantity is not None):
            unique(result, local.date().isoformat(), (close, quantity) if volume else close)
    return result


def mid_session_spot(file_reference, file_sepaul):
    # Normalize both archives to UTC first. Their timestamps are bar starts.
    for rows, column, is_reference in (
        (parquet_rows(file_reference), "time_utc", True),
        (sepaul_rows(file_sepaul), "time", False),
    ):
        for row in rows:
            at = timestamp(row[column], timezone.utc).astimezone(timezone.utc)
            if (at.date().isoformat() < M30_SWITCH) == is_reference:
                yield {"time": at, "close": row["close"]}


def venues(args, spot):
    m30 = list(mid_session_spot(args.m30_reference, args.m30_sepaul))
    shanghai_spot = anchor(m30, "time", SHANGHAI, 15, 30, end_minutes=30)
    london_spot = anchor(m30, "time", LONDON, 16, 30, end_minutes=30)
    gc = anchor(csv_rows(args.gc), "datetime_et", NEW_YORK, 16, 0, end_minutes=60, input_zone=NEW_YORK, volume=True)
    shanghai = {}
    for row in csv_rows(args.shanghai):
        unique(shanghai, row["date"], number(row["close"], positive=True))
    igln = {}
    for row in csv_rows(args.igln):
        unique(igln, row["date"], (number(row["close"], positive=True), number(row["volume"], positive=True)))
    ecb = {"CNY": {}, "USD": {}}
    for row in csv_rows(args.ecb):
        currency = row["CURRENCY"]
        if currency in ecb:
            unique(ecb[currency], row["TIME_PERIOD"], number(row["OBS_VALUE"], positive=True))
    result = []
    for date in sorted(spot.keys() | igln.keys()):
        close, volume = igln.get(date, (None, None))
        gc_close, gc_volume = gc.get(date, (None, None))
        cny, usd = ecb["CNY"].get(date), ecb["USD"].get(date)
        result.append(dict(
            date=date, iglnClose=close, iglnVolume=volume, londonSpot=london_spot.get(date),
            shanghaiClose=shanghai.get(date), shanghaiSpot=shanghai_spot.get(date),
            cnyPerUsd=cny / usd if cny and usd else None, gcClose=gc_close, gcVolume=gc_volume,
        ))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("features", "eligible", "h1", "m30-reference", "m30-sepaul", "gc", "igln", "shanghai", "ecb", "output"):
        parser.add_argument("--" + arg, type=Path, required=True)
    parser.add_argument("--as-of", required=True)
    parser.add_argument("--next-session")
    args = parser.parse_args()

    spot = anchor(parquet_rows(args.h1), "time_utc", NEW_YORK, 16, 0, end_minutes=60)
    payload = dict(
        featureIds=FEATURES,
        featureRows=[
            {"date": row["date"], "values": [number(row[key]) for key in FEATURES]}
            for row in csv_rows(args.features)
        ],
        spotCloses=[{"date": date, "price": close} for date, close in sorted(spot.items())],
        venues=venues(args, spot),
        eligibleDates=[row["date"] for row in csv_rows(args.eligible)],
        asOfDate=args.as_of,
        nextSessionDate=args.next_session,
    )
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(payload, file, allow_nan=False, separators=(",", ":"))


if __name__ == "__main__":
    main()

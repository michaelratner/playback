"""Local, read-only Plex reporting server."""
import re
import unicodedata
import secrets
import sqlite3
import hashlib
import argparse
import base64
import ipaddress
from contextlib import ExitStack, closing
from functools import lru_cache
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
import tempfile
import threading
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from xml.etree import ElementTree

SERVICES = ("tautulli", "seerr", "radarr", "sonarr")
STATIC = Path(__file__).resolve().parent / "static"


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


LOCAL = STATIC.parent / ".playback-connections.json"
CONFIG_LOCK = threading.Lock()


def local_settings():
    return json.loads(LOCAL.read_text()) if LOCAL.exists() else {}


def save_connection(service, url, key):
    parsed = urlsplit(url)
    if service not in SERVICES or parsed.scheme not in ("http", "https") or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Enter the service base URL.")
    if not key or any(ord(c) < 32 for c in key):
        raise ValueError("Enter a valid API key.")
    with CONFIG_LOCK:
        data = local_settings()
        data[service] = [url, key]
        with tempfile.NamedTemporaryFile(dir=LOCAL.parent, mode="w", delete=False) as tmp:
            json.dump(data, tmp)
        os.replace(tmp.name, LOCAL)


def settings(service):
    saved = local_settings().get(service)
    if saved:
        return saved
    return tuple(os.getenv(f"{service.upper()}_{key}", "").strip() for key in ("URL", "API_KEY"))


def instances(service):
    result = {}
    url, key = settings(service)
    if url and key:
        result[os.getenv(f"{service.upper()}_SERVICE_ID", "0")] = (url, key)
    raw = os.getenv(f"{service.upper()}_INSTANCES")
    if raw:
        for id_, config in json.loads(raw).items():
            result[id_] = (config["url"], config["key"])
    return result


def api(service, path, connection=None, **params):
    base, key = connection or settings(service)
    if not base or not key:
        raise ValueError(f"Configure {service.title()} first.")
    url = urlsplit(base)
    if url.scheme not in ("http", "https") or not url.hostname or url.query or url.fragment or url.username:
        raise ValueError(f"Invalid {service.title()} base URL.")
    target = f"{base.rstrip('/')}/{path}"
    if params:
        target += "?" + urlencode(params)
    try:
        request = Request(target, headers={"X-Api-Key": key, "Accept": "application/json"})
        with build_opener(NoRedirect()).open(request, timeout=20) as response:
            data = json.load(response)
        if service == "tautulli":
            if data["response"]["result"] != "success":
                raise ValueError("Tautulli rejected the API request. Check its API key and version.")
            return data["response"]["data"]
        return data
    except HTTPError as error:
        raise ValueError(f"{service.title()} returned HTTP {error.code}.") from None
    except (URLError, TimeoutError, json.JSONDecodeError):
        raise ValueError(f"Could not read a JSON response from {service.title()}.") from None


@lru_cache(maxsize=192)
def poster_thumbnail(base, api_key, rating_key):
    if not re.fullmatch(r"[1-9][0-9]{0,15}", rating_key):
        raise ValueError("Invalid poster ID.")
    url = urlsplit(base)
    if not api_key or url.scheme not in ("http", "https") or not url.hostname or url.username or url.query or url.fragment:
        raise ValueError("Configure Tautulli first.")
    params = urlencode({"cmd": "pms_image_proxy", "rating_key": rating_key,
                        "width": 240, "height": 360, "img_format": "jpg"})
    request = Request(f"{base.rstrip('/')}/api/v2?{params}", headers={"X-Api-Key": api_key, "Accept": "image/jpeg"})
    with build_opener(NoRedirect()).open(request, timeout=4) as response:
        data = response.read(128 * 1024 + 1)
    if not data.startswith(b"\xff\xd8\xff") or len(data) > 128 * 1024:
        raise ValueError("Poster unavailable.")
    return data


# Many historical Plex keys stop resolving after a series is re-added. Keep a
# small title index per configured library and refresh it periodically.
POSTER_CATALOG_LOCKS = {service: threading.Lock() for service in ("sonarr", "radarr")}


def poster_title_key(title):
    return " ".join(unicodedata.normalize("NFKC", title).casefold().split())


@lru_cache(maxsize=16)
def poster_catalog(service, connection, generation):
    rows = api(service, "api/v3/" + ("series" if service == "sonarr" else "movie"), connection)
    index = {}
    for row in rows:
        item_id = row.get("id")
        if not isinstance(item_id, int) or item_id < 1:
            continue
        external = row.get("tvdbId" if service == "sonarr" else "tmdbId")
        identity = ("external", external) if external else ("instance", connection[0], item_id)
        titles = {row.get("title"), row.get("originalTitle")}
        titles.update(alt.get("title") for alt in row.get("alternateTitles") or [] if isinstance(alt, dict))
        for title in {poster_title_key(t) for t in titles if isinstance(t, str) and t.strip()}:
            index.setdefault(title, []).append((str(row.get("year") or ""), identity, item_id))
    return index


def match_arr_title(kind, title, year=None):
    if kind not in ("episode", "movie") or not isinstance(title, str) or not 1 <= len(title) <= 512:
        return []
    service = "sonarr" if kind == "episode" else "radarr"
    target = poster_title_key(title)
    keys = [(target, str(year or ""))]
    # Plex sometimes appends the premiere year to disambiguate its display title.
    suffix = re.fullmatch(r"(.+) \(([12][0-9]{3})\)", target)
    if suffix and (not year or str(year) == suffix[2]):
        keys = [(target, suffix[2]), (suffix[1], suffix[2])]
    candidates = {}
    for conn in instances(service).values():
        connection = tuple(conn)
        with POSTER_CATALOG_LOCKS[service]:
            index = poster_catalog(service, connection, int(time.monotonic()) // 900)
        for key, expected_year in keys:
            for item_year, identity, item_id in index.get(key, ()):
                if not expected_year or expected_year == item_year:
                    candidates.setdefault(identity, set()).add((connection, item_id))
    return sorted(next(iter(candidates.values()))) if len(candidates) == 1 else []


@lru_cache(maxsize=192)
def arr_poster(connection, item_id):
    base, key = connection
    request = Request(f"{base.rstrip('/')}/api/v3/mediacover/{item_id}/poster-250.jpg",
                      headers={"X-Api-Key": key, "Accept": "image/jpeg"})
    with build_opener(NoRedirect()).open(request, timeout=4) as response:
        data = response.read(128 * 1024 + 1)
    if not data.startswith(b"\xff\xd8\xff") or len(data) > 128 * 1024:
        raise ValueError("Poster unavailable.")
    return data


def report_poster(params):
    rating_key = params.get("id", [""])[0]
    if rating_key:
        try:
            return poster_thumbnail(*settings("tautulli"), rating_key)
        except (ValueError, OSError, URLError):
            pass
    kind = params.get("type", [""])[0]
    title = params.get("title", [""])[0]
    year = params.get("year", [""])[0]
    if year and not re.fullmatch(r"[12][0-9]{3}", year):
        raise ValueError("Invalid release year.")
    for connection, item_id in match_arr_title(kind, title, year):
        try:
            return arr_poster(connection, item_id)
        except (ValueError, OSError, URLError):
            continue
    raise ValueError("Poster unavailable.")


def tautulli(cmd, **params):
    return api("tautulli", "api/v2", cmd=cmd, **params)


def seerr_pages(resource, **params):
    start = 0
    while True:
        page = api("seerr", f"api/v1/{resource}", take=50, skip=start, **params)
        rows = page["results"]
        yield from rows
        start += len(rows)
        total = page.get("pageInfo", {}).get("results")
        if not rows or (start >= total if isinstance(total, int) else len(rows) < 50):
            break


REVIEW_FILE = STATIC.parent / ".playback-review.json"
REVIEW_LOCK = threading.Lock()


def review_scope():
    return settings("seerr")[0]


def review_settings():
    saved = json.loads(REVIEW_FILE.read_text()) if REVIEW_FILE.exists() else {}
    return saved.get(review_scope(), {})


def save_review(kind, key, value):
    if kind not in ("requests", "mappings") or not isinstance(key, str) or not re.fullmatch(r"[0-9]{1,24}", key):
        raise ValueError("Invalid review item.")
    if kind == "requests":
        if value not in ("", "fulfilled", "unfulfilled") or not any(str(r["id"]) == key for r in storage_snapshot()["rows"]):
            raise ValueError("Choose a current Seerr request and review status.")
    else:
        roster = people()
        if not any(str(r["id"]) == key for r in roster["seerr"]) or value not in ("", "none", *(str(p["id"]) for p in roster["plex"])):
            raise ValueError("Choose a current account.")
    with REVIEW_LOCK:
        saved = json.loads(REVIEW_FILE.read_text()) if REVIEW_FILE.exists() else {}
        entries = saved.setdefault(review_scope(), {}).setdefault(kind, {})
        if value:
            entries[key] = value
        else:
            entries.pop(key, None)
        with tempfile.NamedTemporaryFile(dir=REVIEW_FILE.parent, mode="w", delete=False) as tmp:
            json.dump(saved, tmp)
        os.replace(tmp.name, REVIEW_FILE)
    return {"saved": True}


def reviewed_storage(refresh=False, *, cached_only=False):
    snapshot = storage_snapshot(refresh, cached_only=cached_only)
    if snapshot is None:
        return None
    overrides = review_settings().get("requests", {})
    rows = [dict(r, review=overrides.get(str(r["id"]), "")) for r in snapshot["rows"]]
    return dict(snapshot, rows=rows, totals=storage_totals([r for r in rows if r["review"] != "unfulfilled"]))


def map_requesters(roster, overrides):
    for r in roster["seerr"]:
        r["sourcePlexId"] = r["plexId"]
        override = overrides.get(str(r["id"]), "")
        ids = [u for u in roster["plex"] if str(u["id"]) == str(r["plexId"])]
        names = [u for u in roster["plex"] if r["username"] and (u["username"] or "").casefold() == r["username"].casefold()]
        if override:
            matches = [u for u in roster["plex"] if str(u["id"]) == override]
            reason = "Manual mapping" if matches else "Unlinked"
        elif ids and (not names or names == ids):
            matches, reason = ids, "Plex account ID"
        elif r["plexId"] is None and len(names) == 1:
            matches, reason = names, "Unique username"
        else:
            matches, reason = [], "Needs review"
        r.update(plexId=matches[0]["id"] if matches else None, mapping=reason, mappingOverride=override)


def people():
    with ThreadPoolExecutor(max_workers=2) as pool:
        plex = pool.submit(tautulli, "get_users")
        seerr = pool.submit(lambda: list(seerr_pages("user"))) if all(settings("seerr")) else None
        roster = {
            "plex": [{"id": u["user_id"], "name": u.get("friendly_name") or u["username"],
                      "username": u.get("username")} for u in plex.result()],
            "seerr": [{"id": u["id"], "name": u.get("displayName") or u.get("plexUsername") or f"User {u['id']}",
                       "plexId": u.get("plexId"), "username": u.get("plexUsername")} for u in (seerr.result() if seerr else [])],
        }

    map_requesters(roster, review_settings().get("mappings", {}))
    keys = ["plex:"+str(u["id"]) for u in roster["plex"]]
    keys.extend(("plex:"+str(u["plexId"]) if u["plexId"] is not None else "seerr:"+str(u["id"])) for u in roster["seerr"])
    roster["profiles"] = assign_aliases(keys)
    return roster


@lru_cache(maxsize=8192)
def runtime(base, rating_key):
    data = tautulli("get_metadata", rating_key=rating_key)
    return int((data or {}).get("duration") or 0) / 1000


def history_database():
    configured = os.getenv("PLAYBACK_TAUTULLI_DB")
    if configured:
        candidate = Path(configured).expanduser()
    elif urlsplit(settings("tautulli")[0]).hostname in ("localhost", "127.0.0.1", "::1"):
        candidate = Path.home() / "Library/Application Support/Tautulli/tautulli.db"
    else:
        return None
    return candidate.resolve() if candidate.is_file() else None


def same_history_session(row, started, media_type, rating_key):
    return (str(row.get("at")) == str(started) and row.get("type") == media_type
            and (not row.get("rating") or str(row["rating"]) == str(rating_key or "")))


def positive_stream_rate(value):
    try:
        rate = float(value)
    except (TypeError, ValueError, OverflowError):
        return 0
    return rate if not isinstance(value, bool) and math.isfinite(rate) and rate > 0 else 0


def fill_saved_stream_rates(snapshot, user_id):
    """Enrich this snapshot once from the local DB without refreshing its session list."""
    if snapshot.get("localStreamRatesChecked"):
        return False
    pending = {str(r["id"]): r for r in snapshot["plays"] if not positive_stream_rate(r.get("streamKbps"))}
    if pending:
        database = history_database()
        if not database:
            return False
        ids = list(pending)
        rates = {}
        try:
            with closing(sqlite3.connect(database.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
                for offset in range(0, len(ids), 400):
                    batch = ids[offset:offset+400]
                    placeholders = ",".join("?" for _ in batch)
                    records = db.execute(f"""
                        SELECT h.id, h.started, h.media_type, h.rating_key, i.stream_bitrate
                        FROM session_history h JOIN session_history_media_info i ON i.id=h.id
                        WHERE h.user_id=? AND h.id IN ({placeholders})
                    """, [user_id, *batch])
                    for row_id, started, media_type, rating_key, bitrate in records:
                        row = pending[str(row_id)]
                        rate = positive_stream_rate(bitrate)
                        if rate and same_history_session(row, started, media_type, rating_key):
                            rates[str(row_id)] = rate
        except (sqlite3.Error, OSError):
            return False
        for row_id, rate in rates.items():
            pending[row_id]["streamKbps"] = rate
    snapshot["localStreamRatesChecked"] = True
    return True


def fill_historical_metadata(rows, user_id):
    """Recover the fields recorded at playback, even after a Plex library item is replaced."""
    database = history_database()
    if database is None:
        return False
    pending = {str(r["id"]): r for r in rows if r["type"] in ("movie", "episode") and (
        not r.get("runtime") or not r.get("year") or not r.get("rating") or r.get("title") in (None, "", "Untitled")
        or (r["type"] == "episode" and (r.get("season") in (None, "") or r.get("episode") in (None, "") or not r.get("parentRating"))))}
    if not pending:
        return False
    changed = False
    ids = list(pending)
    try:
        with closing(sqlite3.connect(database.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
            db.row_factory = sqlite3.Row
            for offset in range(0, len(ids), 400):
                batch = ids[offset:offset+400]
                placeholders = ",".join("?" for _ in batch)
                records = db.execute(f"""
                    SELECT h.id, h.started, h.rating_key, h.media_type,
                           m.full_title, m.title, m.grandparent_title, m.grandparent_rating_key,
                           m.parent_media_index, m.media_index, m.year, m.originally_available_at,
                           COALESCE(NULLIF(m.duration, 0), i.duration, 0) AS runtime_ms
                    FROM session_history h JOIN session_history_metadata m ON m.id=h.id
                    LEFT JOIN session_history_media_info i ON i.id=h.id
                    WHERE h.user_id=? AND h.id IN ({placeholders})
                """, [user_id, *batch])
                for record in records:
                    row = pending[str(record["id"])]
                    rating = str(record["rating_key"] or "")
                    if not same_history_session(row, record["started"], record["media_type"], rating):
                        continue
                    airdate = str(record["originally_available_at"] or "")
                    year = record["year"]
                    if not year and re.fullmatch(r"\d{4}-\d{2}-\d{2}", airdate):
                        year = int(airdate[:4])
                    historical = {"rating": rating, "year": year,
                                  "runtime": max(0, record["runtime_ms"])/1000,
                                  "title": record["full_title"] or record["title"],
                                  "group": record["grandparent_title"] or record["title"]}
                    if row["type"] == "episode":
                        historical.update(season=record["parent_media_index"], episode=record["media_index"],
                                          parentRating=str(record["grandparent_rating_key"] or ""))
                    for field, value in historical.items():
                        if value is not None and value != "" and (field != "runtime" or value > 0):
                            if row.get(field) in (None, "", "Untitled") or (field in ("year", "runtime") and not row.get(field)):
                                row[field] = value
                                changed = True
    except (sqlite3.Error, OSError):
        # Current library metadata remains available when the historical DB is absent or incompatible.
        pass
    return changed


def history(user_id, start=None, end=None, lightweight=False):
    rows = []
    offset = 0
    while True:
        page = tautulli("get_history", user_id=user_id, grouping=0, include_activity=0, **({"after": start, "before": end} if start else {}),
                        start=offset, length=250, order_column="date", order_dir="desc")
        items = page["data"]
        for row in items:
            if str(row.get("user_id")) != user_id:
                continue
            rows.append({
                "id": row["row_id"], "title": row.get("full_title") or row.get("title") or "Untitled",
                "group": row.get("grandparent_title") or row.get("title") or "Untitled",
                "rating": str(row.get("rating_key") or ""), "season": row.get("parent_media_index"),
                "episode": row.get("media_index"),
                "parentRating": str(row.get("grandparent_rating_key") or ""),
                "year": row.get("year"), "stopped": row.get("stopped"),
                "endPercent": row.get("percent_complete"),
                "type": row.get("media_type"), "seconds": max(0, int(row.get("duration") or 0)),
                "streamKbps": positive_stream_rate(row.get("stream_bitrate")),
                "at": row.get("date") or row.get("started"), "device": row.get("platform") or "Unknown",
            })
            if row.get("media_type") == "episode" and row.get("view_offset") is not None:
                try:
                    position = float(row["view_offset"])
                    if math.isfinite(position) and position >= 0:
                        rows[-1]["offsetSeconds"] = position / 1000
                except (TypeError, ValueError, OverflowError):
                    pass
        offset += len(items)
        if not items or offset >= int(page["recordsFiltered"]):
            if lightweight:
                return rows
            fill_historical_metadata(rows, user_id)
            keys = {r["rating"] for r in rows if r["rating"] and not r.get("runtime") and r["type"] in ("episode", "movie")}
            def lookup(key):
                try:
                    return key, runtime(settings("tautulli")[0], key)
                except (ValueError, TypeError):
                    return key, 0
            with ThreadPoolExecutor(max_workers=6) as pool:
                durations = dict(pool.map(lookup, keys))
            for record in rows:
                if not record.get("runtime"):
                    record["runtime"] = durations.get(record["rating"], 0)
            return rows


HISTORY_DIR = STATIC.parent / ".playback-history"
HISTORY_LOCKS = [threading.Lock() for _ in range(32)]


def saved_history(user_id, refresh=False, lightweight=False):
    if not user_id.isascii() or not user_id.isdecimal() or len(user_id) > 24:
        raise ValueError("Invalid Plex user.")
    source = hashlib.sha256(settings("tautulli")[0].encode()).hexdigest()[:24]
    path = HISTORY_DIR / f"{source}-{user_id}.json"
    with HISTORY_LOCKS[int(user_id) % len(HISTORY_LOCKS)]:
        if lightweight and (refresh or not path.exists()):
            path = path.with_suffix(".stats.json")
        if path.exists() and not refresh:
            snapshot = json.loads(path.read_text())
            repaired = not lightweight and fill_historical_metadata(snapshot["plays"], user_id)
            repaired = fill_saved_stream_rates(snapshot, user_id) or repaired
            legacy = [r for r in snapshot["plays"] if r["type"] == "episode" and "episode" not in r]
            if legacy and not lightweight:
                indexes = {r["id"]:r["episode"] for r in history(user_id, lightweight=True)}
                for row in legacy:
                    row["episode"] = indexes.get(row["id"])
                repaired = True
            if repaired:
                with tempfile.NamedTemporaryFile(dir=HISTORY_DIR, mode="w", delete=False) as tmp:
                    json.dump(snapshot, tmp)
                os.replace(tmp.name, path)
            return snapshot
        rows = history(user_id, lightweight=lightweight)
        snapshot = {"plays": rows, "updated": datetime.now(timezone.utc).isoformat()}
        if refresh:
            prior = json.loads(path.read_text())["plays"] if path.exists() else []
            by_id = {str(r["id"]): r for r in prior if positive_stream_rate(r.get("streamKbps"))}
            for row in rows:
                old = by_id.get(str(row["id"]))
                if (old and not positive_stream_rate(row.get("streamKbps"))
                        and same_history_session(old, row["at"], row["type"], row.get("rating"))):
                    row["streamKbps"] = positive_stream_rate(old["streamKbps"])
        fill_saved_stream_rates(snapshot, user_id)
        if refresh:
            missing = [r for r in rows if not positive_stream_rate(r.get("streamKbps"))]
            def stream_rate(row):
                try:
                    details = tautulli("get_stream_data", row_id=row["id"]) or {}
                    return positive_stream_rate(details.get("stream_bitrate"))
                except (ValueError, TypeError, OSError):
                    return 0
            with ThreadPoolExecutor(max_workers=4) as pool:
                for row, rate in zip(missing, pool.map(stream_rate, missing)):
                    row["streamKbps"] = rate
        HISTORY_DIR.mkdir(mode=0o700, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=HISTORY_DIR, mode="w", delete=False) as tmp:
            json.dump(snapshot, tmp)
        os.replace(tmp.name, path)
        return snapshot


def series_added(item):
    value = (item or {}).get("added")
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if parsed.year >= 1970 and parsed.date() <= datetime.now(timezone.utc).date():
            return value
    except (AttributeError, ValueError):
        pass
    return None


def seerr_release_year(media, movie):
    year = str(media.get("year") or "")
    if re.fullmatch(r"[1-9][0-9]{3}", year):
        return int(year)
    fields = ("releaseDate", "release_date") if movie else ("firstAirDate", "first_air_date")
    for field in fields:
        try:
            return date.fromisoformat(media[field][:10]).year
        except (KeyError, TypeError, ValueError):
            continue
    return None


def sonarr_database(connection, only_instance):
    configured = os.getenv("PLAYBACK_SONARR_DB")
    if configured and only_instance:
        path = Path(configured).expanduser()
        return path.resolve() if path.is_file() else None
    if urlsplit(connection[0]).hostname not in ("localhost", "127.0.0.1", "::1"):
        return None
    for folder in (Path.home()/".config/Sonarr", Path.home()/"Library/Application Support/Sonarr"):
        path = folder/"sonarr.db"
        try:
            if path.is_file() and ElementTree.parse(folder/"config.xml").findtext("ApiKey") == connection[1]:
                return path.resolve()
        except (OSError, ElementTree.ParseError):
            continue
    return None


def is_special_episode(is_special, is_extra, episode_type):
    return is_special == 1 or is_extra == 1 or str(episode_type).strip().lower() in ("special", "extra")


def catalog_episodes(rows, seasons):
    """Regular episodes across the whole series, independent of file or monitoring status."""
    episodes = {}
    present = set()
    try:
        for season, episode, air, special in rows:
            if type(season) is int and season > 0:
                present.add(season)
            if special or season == 0:
                continue
            if type(season) is not int or type(episode) is not int or season < 1 or episode < 1 or not air:
                return []
            day = date.fromisoformat(air[:10]).isoformat()
            if episodes.setdefault((season, episode), day) != day:
                return []
        if any(s["seasonNumber"] > 0 and s["seasonNumber"] not in present for s in seasons):
            return []
    except (AttributeError, KeyError, TypeError, ValueError):
        return []
    return [[s, e, day] for (s, e), day in sorted(episodes.items())]


def api_catalog_episodes(records, series):
    return catalog_episodes(
        ((row.get("seasonNumber"), row.get("episodeNumber"), row.get("airDateUtc") or row.get("airDate"),
          is_special_episode(row.get("isSpecial"), row.get("isExtra"), row.get("episodeType"))) for row in records),
        series.get("seasons") or [])


def request_episode_list(rows, seasons):
    """Keep every numbered library episode, regardless of watch, air, or file status."""
    titles, present = {}, set()
    complete = True
    for season, episode, title in rows:
        if type(season) is not int or type(episode) is not int or min(season, episode) < 0:
            complete = False
            continue
        present.add(season)
        names = titles.setdefault((season, episode), set())
        if isinstance(title, str) and title.strip():
            names.add(title.strip())
    try:
        complete = complete and all(s["seasonNumber"] == 0 or s["seasonNumber"] in present for s in seasons)
    except (KeyError, TypeError):
        complete = False
    episodes = []
    for (season, episode), names in sorted(titles.items()):
        complete = complete and len(names) <= 1
        episodes.append([season, episode, next(iter(names)) if len(names) == 1 else ""])
    return {"episodes": episodes, "complete": complete and bool(episodes)}


def shared_file_groups(episodes, files):
    """Return only proven multi-episode files, without their IDs or paths."""
    by_file, by_slot = {}, {}
    for season, episode, file_id in episodes:
        if type(file_id) is not int or file_id <= 0:
            continue
        slot = (season, episode)
        by_file.setdefault(file_id, set()).add(slot)
        by_slot.setdefault(slot, set()).add(file_id)
    groups = []
    for file_id, slots in by_file.items():
        if len(slots) < 2 or file_id not in files:
            continue
        if any(type(s) is not int or s < 0 or type(e) is not int or e < 1 or len(by_slot[s,e]) != 1 for s,e in slots):
            continue
        size, media, added = files[file_id]
        try:
            if isinstance(media, str):
                media = json.loads(media)
            runtime = (media or {}).get("runTime") or (media or {}).get("RunTime")
            match = re.fullmatch(r"(\d+):([0-5]\d):([0-5]\d(?:\.\d+)?)", str(runtime))
            stamp = datetime.fromisoformat(added.replace("Z", "+00:00"))
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=timezone.utc)
            if not match or not size or size <= 0 or stamp.year < 1970:
                continue
            seconds = int(match[1])*3600 + int(match[2])*60 + float(match[3])
            if seconds > 0:
                groups.append({"slots": [list(slot) for slot in sorted(slots)], "runtime": seconds, "added": stamp.timestamp()})
        except (TypeError, ValueError, AttributeError, OverflowError):
            continue
    return groups


@lru_cache(maxsize=2)
def local_episode_catalog(database, revision):
    # Read a consistent revision once, even if multiple viewers watched the same shows.
    with closing(sqlite3.connect(database.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
        db.execute("BEGIN")
        columns = {row[1].lower() for row in db.execute("PRAGMA table_info(Episodes)")}
        flags = ", ".join(name if name.lower() in columns else "NULL" for name in ("IsSpecial", "IsExtra", "EpisodeType"))
        all_episodes, files, file_slots = {}, {}, {}
        file_columns = {row[1].lower() for row in db.execute("PRAGMA table_info(EpisodeFiles)")}
        if "episodefileid" in columns and {"id","size","dateadded","mediainfo"} <= file_columns:
            files = {file_id: (size, media, added) for file_id, size, media, added in db.execute("""
                    SELECT Id, Size, MediaInfo, DateAdded FROM EpisodeFiles WHERE Id IN (
                        SELECT EpisodeFileId FROM Episodes WHERE EpisodeFileId > 0
                        GROUP BY EpisodeFileId HAVING count(*) > 1 AND count(DISTINCT SeriesId) = 1)""")}
        file_id_column = "EpisodeFileId" if files else "NULL"
        episode_title = "Title" if "title" in columns else "NULL"
        air_utc = "AirDateUtc" if "airdateutc" in columns else "NULL"
        air_day = "AirDate" if "airdate" in columns else "NULL"
        for sid, season, episode, title, air, is_special, is_extra, episode_type, file_id in db.execute(f"""
                SELECT SeriesId,SeasonNumber,EpisodeNumber,{episode_title},COALESCE(NULLIF({air_utc},''),{air_day}),{flags},{file_id_column}
                FROM Episodes"""):
            all_episodes.setdefault(sid, []).append((season, episode, title, air, is_special_episode(is_special, is_extra, episode_type)))
            if file_id:
                file_slots.setdefault(sid, []).append((season, episode, file_id))
        result = []
        for sid, title, year, seasons in db.execute("SELECT Id,Title,Year,Seasons FROM Series"):
            try:
                declared = json.loads(seasons or "[]")
            except (TypeError, ValueError):
                declared = None
            rows = all_episodes.get(sid, ())
            episodes = catalog_episodes(((s, e, air, special) for s, e, _, air, special in rows), declared)
            inventory = request_episode_list(((s, e, name) for s, e, name, _, _ in rows), declared)
            result.append({"id": sid, "title": title, "year": year, "episodes": episodes, "inventory": inventory,
                           "sharedFiles": shared_file_groups(file_slots.get(sid, ()), files)})
        return result


def series_title_keys(title, year):
    name = poster_title_key(title)
    return {name, f"{name} ({year})"} if year else {name}


def library_episode_catalogs():
    sources = instances("sonarr")
    catalogs, stored = {}, None
    for instance, connection in sources.items():
        catalogs[instance] = None
        try:
            local = sonarr_database(connection, len(sources) == 1)
            if local:
                wal = Path(str(local)+"-wal")
                revision = (local.stat().st_mtime_ns, wal.stat().st_mtime_ns if wal.exists() else None)
                catalogs[instance] = local_episode_catalog(local, revision)
            else:
                if stored is None:
                    stored = json.loads(SNAPSHOT.read_text()) if SNAPSHOT.exists() else {}
                if stored.get("sources", {}).get("sonarr", {}).get(instance) == connection[0]:
                    catalogs[instance] = stored.get("episodeCatalogs", {}).get(instance)
        except (OSError, sqlite3.Error, ValueError):
            continue
    return catalogs


def matched_watch_series(plays, catalogs, by_parent):
    parents, titles = {}, set()
    for row in plays:
        if row.get("type") == "episode" and row.get("group"):
            titles.add(row["group"])
            known = parents.setdefault(poster_title_key(row["group"]), set())
            if row.get("parentRating"):
                known.add(str(row["parentRating"]))
    if not parents:
        return
    candidates = {}
    allow_names = all(series is not None for series in catalogs.values())
    for instance, series in catalogs.items():
        for item in series or ():
            for name in series_title_keys(item["title"], item["year"]):
                candidates.setdefault(name, []).append((instance, item))
    for title in sorted(titles):
        name = poster_title_key(title)
        if len(parents[name]) > 1:
            continue
        parent = next(iter(parents[name]), None)
        options = candidates.get(name, [])
        if parent in by_parent:
            match = by_parent[parent]
            if not match or (options and all(item is not match[1] for _, item in options)):
                continue
        elif allow_names and name != "untitled" and len(options) == 1:
            match = options[0]
        else:
            continue
        instance, item = match
        yield title, instance, item


def attach_shared_plays(plays, matched):
    files = {}
    for title, _, item in matched:
        for group in item.get("sharedFiles", []):
            for season, episode in group["slots"]:
                files[title, str(season), str(episode)] = group
    if not files:
        return
    pending = {}
    for row in plays:
        if row.get("type") != "episode":
            continue
        group = files.get((row.get("group"), str(row.get("season")), str(row.get("episode"))))
        if not group:
            continue
        # A current library file can replace individual episodes seen in older history.
        # Allow for rounding to whole seconds when comparing the two media durations.
        try:
            at, runtime = float(row.get("at") or 0), float(row.get("runtime") or 0)
        except (TypeError, ValueError, OverflowError):
            continue
        if at >= group["added"] and abs(runtime-group["runtime"]) <= 1 and runtime > 0:
            row["fileEpisodes"] = group["slots"]
            if row.get("id") is not None:
                pending[str(row["id"])] = row
    if not pending:
        return
    database = history_database()
    if not database:
        return
    try:
        with closing(sqlite3.connect(database.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
            ids = list(pending)
            for offset in range(0, len(ids), 400):
                batch = ids[offset:offset+400]
                params = ",".join("?" for _ in batch)
                records = db.execute(f"SELECT id,started,media_type,rating_key,view_offset FROM session_history WHERE id IN ({params})", batch)
                for row_id, at, kind, rating, position in records:
                    row = pending[str(row_id)]
                    if same_history_session(row, at, kind, rating) and isinstance(position, (int,float)) and position >= 0:
                        row["offsetSeconds"] = position / 1000
    except (OSError, sqlite3.Error):
        pass  # A Tautulli API connection may have no local position history.


def attach_report_catalogs(report, catalogs=None):
    requested = {}
    for row in report["requests"]:
        if row["type"] == "TV series" and row.get("librarySeriesKey"):
            requested.setdefault(row["librarySeriesKey"], set()).add((row["title"], row.get("year")))
    if catalogs is None:
        catalogs = library_episode_catalogs() if requested or any(p.get("type") == "episode" for p in report["plays"]) else {}
    inventories, verified = {}, {}
    for instance, series in catalogs.items():
        for item in series or ():
            key = f"sonarr:{instance}:{item.get('id')}"
            if key not in requested:
                continue
            # A replaced library can reuse an old internal series ID.
            if all(title == item["title"] and (not year or not item.get("year") or year == item["year"])
                   for title, year in requested[key]):
                verified[key] = (instance, item)
                if item.get("inventory"):
                    inventories[key] = item
    by_parent = {}
    for row in report["requests"]:
        parent = row.get("plexKey")
        if row["type"] == "TV series" and parent and row.get("librarySeriesKey"):
            target = verified.get(row["librarySeriesKey"])
            parent = str(parent)
            if parent in by_parent and by_parent[parent] is not target:
                target = None
            by_parent[parent] = target
    today = datetime.now(timezone.utc).date().isoformat()
    regular, watch_keys = [], {}
    matched = list(matched_watch_series(report["plays"], catalogs, by_parent))
    attach_shared_plays(report["plays"], matched)
    for title, instance, item in matched:
        # Older snapshots can contain season zero and lack series IDs or named episodes.
        aired = [e for e in item["episodes"] if e[0] > 0 and e[2] <= today]
        if aired:
            regular.append({"title": title, "episodes": aired})
        if item.get("id") is not None and item.get("inventory"):
            key = f"sonarr:{instance}:{item['id']}"
            watch_keys[title] = key
            inventories[key] = item
    report["episodeCatalog"] = regular
    report["watchSeriesKeys"] = watch_keys
    report["requestEpisodeCatalog"] = {}
    for key, item in inventories.items():
        inventory = dict(item["inventory"])
        if item.get("episodes"):
            inventory["regularEpisodes"] = [e for e in item["episodes"] if e[0] > 0 and e[2] <= today]
        report["requestEpisodeCatalog"][key] = inventory
    return report


def report_episode_catalog(plays, catalogs=None):
    return attach_report_catalogs({"plays": plays, "requests": []}, catalogs)["episodeCatalog"]


def request_inventory(user_id=None, episode_catalogs=None, refresh_catalog=False):
    filters = {"requestedBy": user_id} if user_id else {}
    requests = seerr_pages("request", filter="all", **filters)
    configured = {service: instances(service) for service in ("radarr", "sonarr")}
    catalogs = {}
    file_cache = {}
    missing_by_series = {}
    episode_numbers = {}
    remote_catalogs = {i for i, conn in configured["sonarr"].items()
                       if episode_catalogs is not None and not sonarr_database(conn, len(configured["sonarr"]) == 1)}
    episode_lists, inventories, shared_files, requested_catalogs = {}, {}, {}, set()
    requested_series = set()
    scan_time = datetime.now(timezone.utc)

    def read_arr(service, instance, resource, **params):
        return api(service, f"api/v3/{resource}", configured[service][instance], **params)

    def cache_episodes(key, episodes, series, file_rows=()):
        episode_lists[key] = api_catalog_episodes(episodes, series)
        inventories[key] = request_episode_list(
            ((r.get("seasonNumber"), r.get("episodeNumber"), r.get("title")) for r in episodes),
            series.get("seasons") or [])
        shared_files[key] = shared_file_groups(
            ((r.get("seasonNumber"), r.get("episodeNumber"), r.get("episodeFileId")) for r in episodes),
            {f["id"]: (f.get("size"), f.get("mediaInfo"), f.get("dateAdded")) for f in file_rows})

    def find(request, media, service):
        available = configured[service]
        variant = "4k" if request.get("is4k") else ""
        server_id = media.get(f"serviceId{variant}")
        if server_id is None:
            server_id = request.get("serverId")
        instance = str(server_id) if server_id is not None else None
        if instance is None and len(available) == 1 and not variant:
            instance = next(iter(available))
        if instance not in available:
            return None, None, "Storage source unavailable"
        catalog_key = service, instance
        if catalog_key not in catalogs:
            resource = "movie" if service == "radarr" else "series"
            catalogs[catalog_key] = read_arr(service, instance, resource)
        catalog = catalogs[catalog_key]
        tmdb, tvdb = media.get("tmdbId"), media.get("tvdbId")
        # TVDB and TMDB are separate namespaces. Never match missing IDs.
        matches = [item for item in catalog if
                   (tvdb and item.get("tvdbId") == tvdb if service == "sonarr" and tvdb
                    else tmdb and item.get("tmdbId") == tmdb)]
        if len(matches) != 1:
            return instance, None, "No library match" if not matches else "Multiple library matches"
        return instance, matches[0], None

    def files(service, instance, item, seasons):
        cache_key = service, instance, item["id"]
        if cache_key not in file_cache:
            if service == "radarr":
                rows = read_arr(service, instance, "moviefile", movieId=item["id"])
                season_by_file = {}
            else:
                rows = read_arr(service, instance, "episodefile", seriesId=item["id"])
                episodes = read_arr(service, instance, "episode", seriesId=item["id"])
                if instance in remote_catalogs:
                    key = instance, item["id"]
                    cache_episodes(key, episodes, item, rows)
                season_by_file = {}
                existing = {r["id"] for r in rows}
                missing_by_series[cache_key] = []
                for episode in episodes:
                    air = episode.get("airDateUtc")
                    if air and episode.get("episodeFileId") not in existing:
                        aired = datetime.fromisoformat(air.replace("Z", "+00:00"))
                        if aired <= scan_time:
                            missing_by_series[cache_key].append((episode["seasonNumber"], episode["episodeNumber"]))
                episode_numbers[cache_key] = {}
                for episode in episodes:
                    episode_numbers[cache_key].setdefault(episode.get("episodeFileId"), []).append([episode["seasonNumber"], episode["episodeNumber"]])
                    season_by_file.setdefault(episode.get("episodeFileId"), set()).add(episode["seasonNumber"])
            file_cache[cache_key] = rows, season_by_file
        rows, season_by_file = file_cache[cache_key]
        if service == "sonarr":
            rows = [f for f in rows if seasons.intersection(season_by_file.get(f["id"], {f.get("seasonNumber")}))]
        result = []
        for f in rows:
            entry = {"id": f"{service}:{instance}:{f['id']}", "bytes": int(f["size"])}
            if service == "sonarr":
                entry["episodes"] = [pair for pair in episode_numbers[cache_key].get(f["id"], []) if pair[0] in seasons]
            result.append(entry)
        return result

    result = []
    for request in requests:
        owner = (request.get("requestedBy") or {}).get("id")
        if owner is None or (user_id and str(owner) != user_id):
            continue
        media = request.get("media") or {}
        movie = request["type"] == "movie"
        service = "radarr" if movie else "sonarr"
        seasons = {s["seasonNumber"] for s in request.get("seasons") or []}
        year = seerr_release_year(media, movie)
        title = media.get("title") or media.get("name")
        size_files = None
        missing = []
        estimated_date = None
        series_key = None
        try:
            instance, item, note = find(request, media, service)
            if item:
                if not movie:
                    series_key = f"sonarr:{instance}:{item['id']}"
                    requested_catalogs.add((instance, item["id"]))
                    if not request.get("createdAt"):
                        estimated_date = series_added(item)
                title = item["title"]
                year = item.get("year") or year
                if movie or seasons:
                    size_files = files(service, instance, item, seasons)
                    if not movie:
                        requested_series.add((str(owner), instance, item["id"]))
                        missing = [f"S{s:02d}E{e:02d}" for s, e in sorted(missing_by_series[(service, instance, item["id"])]) if s in seasons]
                    note = "Files matched" if size_files else ("No files in requested seasons" if not movie else "No files in library")
                else:
                    note = "Requested seasons unavailable"
        except ValueError:
            note = f"{service.title()} read failed"
        if not title and media.get("tmdbId"):
            try:
                details = api("seerr", f"api/v1/{request['type']}/{int(media['tmdbId'])}")
                title = details.get("title") or details.get("name")
                year = year or seerr_release_year(details, movie)
            except ValueError:
                pass
        result.append({
            "requester": str(owner), "id": request["id"], "title": title or f"TMDB {media.get('tmdbId') or 'unknown'}",
            "type": "Movie" if movie else "TV series", "seasons": sorted(seasons),
            "year": year, "librarySeriesKey": series_key, "plexKey": str(media.get("ratingKey4k" if request.get("is4k") else "ratingKey") or ""),
            "missingEpisodes": missing, "date": request.get("createdAt") or estimated_date, "dateEstimated": bool(estimated_date), "files": size_files, "note": note, "is4k": bool(request.get("is4k")),
            "status": {1: "Pending", 2: "Approved", 3: "Declined", 4: "Failed", 5: "Completed"}.get(request.get("status"), "Unknown"),
        })
    # Seerr's requester tags also survive on series without a matching request.
    covered = {}
    for row in result:
        covered.setdefault(row["requester"], set()).update(f["id"] for f in row["files"] or [])
    tag_owners = {}
    for person in seerr_pages("user"):
        owner = str(person["id"])
        if user_id and owner != user_id:
            continue
        for field in ("displayName", "username", "plexUsername"):
            name = person.get(field)
            if name:
                ascii_name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
                slug = re.sub(r"[^a-z0-9]+", "-", ascii_name.lower()).strip("-")
                tag_owners[f"{owner}-{slug}"] = owner
                compact = re.sub(r"[^a-z0-9]", "", ascii_name.lower())
                if compact:
                    tag_owners[f"{owner}-{compact}"] = owner
    watched = set()
    if remote_catalogs and refresh_catalog:
        source = hashlib.sha256(settings("tautulli")[0].encode()).hexdigest()[:24]
        for path in HISTORY_DIR.glob(source+"-*.json"):
            if path.name.endswith(".stats.json"):
                continue
            for play in json.loads(path.read_text())["plays"]:
                if play.get("type") == "episode" and play.get("group"):
                    watched.add(poster_title_key(play["group"]))
    for instance in configured["sonarr"]:
        tags = {t["id"]: t["label"] for t in read_arr("sonarr", instance, "tag")}
        catalog = catalogs.get(("sonarr", instance))
        if catalog is None:
            catalog = read_arr("sonarr", instance, "series")
        for item in catalog:
            for label in sorted({tags.get(t, "") for t in item.get("tags", [])}):
                owner = tag_owners.get(label)
                if not owner:
                    continue
                requested_catalogs.add((instance, item["id"]))
                seasons = {season["seasonNumber"] for season in item["seasons"]}
                matched = files("sonarr", instance, item, seasons)
                known = covered.setdefault(owner, set())
                extra = [f for f in matched if f["id"] not in known]
                if not extra and (matched or (owner, instance, item["id"]) in requested_series):
                    continue
                known.update(f["id"] for f in extra)
                added = series_added(item)
                result.append({"requester":owner, "id":f"sonarr:{instance}:{item['id']}:{owner}",
                               "type":"TV series", "title":item["title"], "year":item.get("year"),
                               "librarySeriesKey":f"sonarr:{instance}:{item['id']}",
                               "files":extra, "seasons":[], "seriesTag":label, "plexKey":"",
                               "status":"Sonarr tag", "note":f"{label} · files outside matched requests",
                               "date":added, "dateEstimated":bool(added), "is4k":False})
        if instance in remote_catalogs:
            series = []
            for item in catalog:
                key = instance, item["id"]
                if key not in episode_lists and (key in requested_catalogs or watched.intersection(series_title_keys(item["title"], item.get("year")))):
                    try:
                        rows = read_arr("sonarr", instance, "episode", seriesId=item["id"])
                        cache_episodes(key, rows, item)
                        ids = [ep.get("episodeFileId") for ep in rows if ep.get("episodeFileId")]
                        if len(set(ids)) != len(ids):
                            files_data = read_arr("sonarr", instance, "episodefile", seriesId=item["id"])
                            cache_episodes(key, rows, item, files_data)
                    except (ValueError, OSError):
                        pass  # The optional reference catalog must not block the storage report.
                series.append({"id": item["id"], "title": item["title"], "year": item.get("year"),
                               "episodes": episode_lists.get(key, []), "inventory": inventories.get(key),
                               "sharedFiles": shared_files.get(key, [])})
            episode_catalogs[instance] = series
    return result


def storage_totals(rows):
    files = {}
    for row in rows:
        owner_files = files.setdefault(row["requester"], {})
        for file in row["files"] or []:
            owner_files[file["id"]] = file["bytes"]
    return {owner: sum(items.values()) for owner, items in files.items()}


SNAPSHOT = STATIC.parent / ".playback-storage.json"
STORAGE_LOCK = threading.Lock()


def identify_saved_series(rows):
    """Recover identities in old snapshots from a recorded file, without refreshing any service."""
    for row in rows:
        if row.get("seriesTag"):
            row.setdefault("librarySeriesKey", str(row["id"]).rsplit(":", 1)[0])
    candidates = [row for row in rows if row["type"] == "TV series" and "librarySeriesKey" not in row
                  and row["files"]]
    if not candidates:
        return
    sources = instances("sonarr")
    for instance, connection in sources.items():
        prefix = f"sonarr:{instance}:"
        scoped = [row for row in candidates if row["files"][0]["id"].startswith(prefix)]
        if not scoped:
            continue
        path = sonarr_database(connection, len(sources) == 1)
        if not path:
            continue
        try:
            with closing(sqlite3.connect(path.as_uri()+"?mode=ro", uri=True, timeout=1)) as db:
                db.execute("BEGIN")
                for row in scoped:
                    for file in row["files"]:
                        file_id = file["id"].removeprefix(prefix)
                        if not file_id.isdecimal():
                            continue
                        # Old inventories gathered every file in a request from a single series.
                        # Cross-check its saved size, title and year in case the DB was replaced.
                        series = db.execute("""
                            SELECT s.Id FROM EpisodeFiles f JOIN Series s ON s.Id = f.SeriesId
                            WHERE f.Id = ? AND f.Size = ? AND s.Title = ? AND s.Year IS ?
                            """, (int(file_id), file["bytes"], row["title"], row.get("year"))).fetchone()
                        if series:
                            row["librarySeriesKey"] = prefix + str(series[0])
                            break
        except (OSError, sqlite3.Error):
            continue


def storage_snapshot(refresh=False, *, cached_only=False):
    with STORAGE_LOCK:
        sources = {"seerr": settings("seerr")[0]}
        for service in ("radarr", "sonarr"):
            sources[service] = {k: v[0] for k, v in instances(service).items()}
        if not refresh and SNAPSHOT.exists():
            saved = json.loads(SNAPSHOT.read_text())
            if saved.get("version") == 5 and saved["sources"] == sources:
                identify_saved_series(saved["rows"])
                return saved
        if cached_only:
            return None
        episode_catalogs = {}
        rows = request_inventory(episode_catalogs=episode_catalogs, refresh_catalog=refresh)
        if any(row["note"].endswith("read failed") for row in rows):
            raise ValueError("A storage service could not be read. Check Sources and retry.")
        saved = {"version": 5, "sources": sources, "episodeCatalogs": episode_catalogs, "updated": datetime.now(timezone.utc).isoformat(),
                 "totals": storage_totals(rows), "rows": rows}
        with tempfile.NamedTemporaryFile(dir=SNAPSHOT.parent, mode="w", delete=False) as tmp:
            json.dump(saved, tmp)
        os.replace(tmp.name, SNAPSHOT)
        return saved


def saved_requests(user_id):
    return [row for row in reviewed_storage()["rows"] if row["requester"] == user_id]


VISIBILITY = STATIC.parent / ".playback-hidden-users.json"
VISIBILITY_LOCK = threading.Lock()


GLOBAL_EXCLUSIONS = STATIC.parent / ".playback-global-exclusions.json"


def hidden_users(path=VISIBILITY):
    return json.loads(path.read_text()) if path.exists() else []


def set_visibility(key, visible, path=VISIBILITY):
    if not isinstance(key, str) or not re.fullmatch(r"(plex|seerr|demo):[0-9]{1,24}", key) or type(visible) is not bool:
        raise ValueError("Invalid visibility setting.")
    with VISIBILITY_LOCK:
        hidden = set(hidden_users(path))
        if visible:
            hidden.discard(key)
        else:
            hidden.add(key)
        result = sorted(hidden)
        with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as tmp:
            json.dump(result, tmp)
        os.replace(tmp.name, path)
        return result


PROFILES = STATIC.parent / ".playback-profiles.json"


def profiles():
    return json.loads(PROFILES.read_text()) if PROFILES.exists() else {}


FIRST_NAMES = "Ada Adrian Aisha Alex Alice Amara Andre Ari Arlo Ashley Atlas August Avery Bailey Ben Blake Cameron Casey Charlie Chloe Claire Cleo Daisy Dana Devon Drew Eden Eli Ellis Ember Eva Felix Finn Frankie Grace Harper Hazel Henry Iris Ivy Jade Jamie Jesse Jordan Jules Kai Leo Logan Luca Luna Max Maya Milo Mina Morgan Nico Nina Noah Nora Olive Oscar Owen Parker Penny Quinn Remy Riley Robin Rory Rowan Ruby Sage Sam Sasha Theo Vera Wren Zoe".split()
MODIFIERS = "Velvet Cosmic Midnight Electric Pickled Lunar Disco Neon Sleepy Wandering Secret Tangled Lucky Tin Pocket Radio Turbo Ginger Mossy Cobalt Wobbly Fuzzy Solar Minty Rusty Golden Inky Dizzy Curious Dapper Rogue Spicy".split()
MASCOTS = "Moth Otter Comet Biscuit Badger Teapot Kraken Beetle Waffle Falcon Cactus Lantern Narwhal Cricket Turnip Ferret Fox Puffin Raven Gecko Noodle Marmot Kettle Walnut DiscoBall Raccoon Squid Pigeon Thimble Lobster Finch Robot".split()
FIRST_NAMES += "Aaron Abigail Adele Aiden Alana Albert Alessia Alma Amir Ana Anders Anika Anya Arthur Audrey Beatrice Bianca Briana Bruno Caleb Carmen Cecilia Clara Cole Cora Daniel Daphne Darius Diana Diego Eleanor Elena Elijah Elise Emilia Ezra Fatima Fiona Gabriel Gemma Hana Hector Hugo Isaac Isla Ivan Jasmine Jonah Joseph Julia Leila Lena Levi Lucia Malik Mara Mateo Miles Naomi Nadia Nia Nina Oliver Omar Oscar Paolo Rafael Rosa Rina Serena Simon Sofia Tessa Victor Yasmin Zara".split()
SURNAMES = "Adler Archer Ash Bell Birch Bishop Bloom Brooks Calder Campbell Chen Clarke Cole Costa Cruz Dawson Diaz Ellis Finch Flores Flynn Ford Fox Garcia Gray Green Hale Harper Hart Hayes Hill Holt Hughes Ito James Kim King Lane Lee Lin Lopez Marsh Mason Miles Mills Moon Morgan Moss Nash Nguyen North Park Patel Perry Price Quinn Reed Reyes Rhodes Rivers Rose Ross Rowan Shaw Silva Singh Stone Sutton Tate Taylor Torres Vale Vega Walker Wells West Wood Young".split()
MODIFIERS += "Amber Apricot Astral Autumn Blazing Brisk Bronze Buttered Caramel Celestial Cerulean Clockwork Copper Crimson Crooked Crystal Dashing Daydreaming Emerald Feathered Flannel Floating Foggy Freckled Frosted Galactic Gilded Glittering Humming Indigo Invisible Ivory Jade Jolly Lavender Lazy Lemon Lilac Marbled Mischievous Moondust Napping Orbiting Paper Peppermint Plaid Plum Polka Prancing Quiet Quilted Radiant Rambling Sapphire Scarlet Shimmering Silver Singing Sleepwalking Slippery Speckled Starlit Stormy Sunlit Tangerine Toasted Tumbleweed Twilight Velvet Whistling Wild Zesty".split()
MASCOTS += "Acorn Alpaca Anvil Arrow Axolotl Bagel Bat Bear Beehive Bluebird Bobcat Bookmark Broom Button Canary Capybara Caribou Carrot Chameleon Chinchilla Compass Crumpet Dandelion Dumpling Echo Eel Egret Espresso Firefly Flamingo Flute Giraffe Goblin Goose Gopher Griffin Gull Haddock Hamster Harp Hedgehog Heron Hippo Jackal Jellybean Jellyfish Kangaroo Kazoo Kiwi Koala Lemur Llama Lynx Magpie Mango Marigold Meteor Moose Muffin Mushroom Newt Ocelot Octopus Onion Orchid Owl Pancake Panda Pangolin Parsnip Peacock Penguin Pickle Pinecone Platypus Porcupine Pretzel Quokka Radish Salamander Seahorse Sloth Sparrow Sphinx Sprout Squirrel Starfish Tapir Toad Toucan Truffle Turtle Walrus Wombat Yak".split()
TITLES = "Admiral Agent Baron Captain Chief Commander Count Detective Doctor Duchess Inspector Judge Lady Lieutenant Major Marshal Mayor Professor Ranger Sergeant Sir Wizard".split()
# Mix ordinary names, creature nicknames, and more elaborate character names.
NICKNAMES = [f"{a} {b}" for a in dict.fromkeys(MODIFIERS) for b in dict.fromkeys(MASCOTS)]
ALIAS_FAMILIES = [
    list(dict.fromkeys(FIRST_NAMES)),
    [f"{a} {b}" for a in dict.fromkeys(FIRST_NAMES) for b in SURNAMES],
    NICKNAMES,
]



def write_profiles(data):
    with tempfile.NamedTemporaryFile(dir=PROFILES.parent, mode="w", delete=False) as tmp:
        json.dump(data, tmp)
    os.replace(tmp.name, PROFILES)


def new_alias(data):
    used = {v.get("alias","").casefold() for v in data.values()} | {"me"}
    for _ in range(80):
        family = secrets.randbelow(4)
        candidate = (secrets.choice(TITLES)+" "+secrets.choice(NICKNAMES) if family == 3
                     else secrets.choice(ALIAS_FAMILIES[family]))
        if candidate.casefold() not in used:
            return candidate
    while True:
        candidate = f"{secrets.choice(NICKNAMES)} {secrets.token_hex(4)}"
        if candidate.casefold() not in used:
            return candidate



def assign_aliases(keys, randomize=False):
    with VISIBILITY_LOCK:
        data = profiles()
        changed = False
        for key in keys:
            if not re.fullmatch(r"(plex|seerr|demo):[0-9]{1,24}",key):
                raise ValueError("Invalid account.")
            if randomize or not data.get(key,{}).get("alias"):
                data.setdefault(key,{"parent":""})["alias"] = new_alias(data)
                changed = True
        if changed:
            write_profiles(data)
        return data


def save_profile(key, alias, parent):
    if not isinstance(key, str) or not re.fullmatch(r"(plex|seerr|demo):[0-9]{1,24}", key):
        raise ValueError("Invalid account.")
    if not isinstance(alias, str) or len(alias) > 80:
        raise ValueError("Aliases may have up to 80 characters.")
    if parent and (not isinstance(parent, str) or not key.startswith("plex:") or
                   not re.fullmatch(r"plex:[0-9]{1,24}", parent) or key == parent):
        raise ValueError("Select another Plex account.")
    with VISIBILITY_LOCK:
        data = profiles()
        if parent and (data.get(parent, {}).get("parent") or any(v.get("parent") == key for v in data.values())):
            raise ValueError("Choose a primary account. Unlink existing members before moving their primary account.")
        data[key] = {"alias":alias.strip() or new_alias(data), "parent":parent}
        write_profiles(data)
        return data


def primary(key, data):
    return data.get(key, {}).get("parent") or key


def group_history(uid, refresh=False):
    data = profiles()
    root = primary("plex:"+uid, data)
    hidden = set(hidden_users())
    members = [root] + [k for k,v in data.items() if v.get("parent") == root]
    snapshots = [(k, saved_history(k.split(":")[1], refresh=refresh)) for k in members if k not in hidden]
    rows = (dict(row, sourceOwner=key) for key, snapshot in snapshots for row in snapshot["plays"])
    return {"plays": sorted(rows, key=lambda row: row["at"], reverse=True),
            "updated": min((snapshot["updated"] for _, snapshot in snapshots), default=None)}


def admin_viewing_history():
    hidden = set(hidden_users())
    links = profiles()
    members = []
    for user in tautulli("get_users"):
        uid = str(user["user_id"])
        key = "plex:" + uid
        if key not in hidden and primary(key, links) not in hidden:
            members.append(uid)
    fields = ("id", "type", "title", "group", "year", "season", "episode", "rating", "parentRating",
              "at", "stopped", "seconds", "runtime", "endPercent", "offsetSeconds", "device")

    def sessions(uid):
        return [dict({field: row[field] for field in fields if field in row}, owner="plex:" + uid)
                for row in saved_history(uid)["plays"]]

    with ThreadPoolExecutor(max_workers=3) as pool:
        return {"plays": [row for batch in pool.map(sessions, members) for row in batch]}


def all_users_report(refresh=False):
    roster = people()
    data = roster["profiles"]
    omitted = set(hidden_users()) | set(hidden_users(GLOBAL_EXCLUSIONS))

    def eligible(key):
        return key not in omitted and primary(key, data) not in omitted

    members = [u for u in roster["plex"] if eligible("plex:"+str(u["id"]))]
    def read_member(user):
        return saved_history(str(user["id"]), refresh=refresh)

    plays, timestamps = [], []
    with ThreadPoolExecutor(max_workers=3) as pool:
        for user, snapshot in zip(members, pool.map(read_member, members)):
            owner = primary("plex:"+str(user["id"]), data)
            plays.extend(dict(row, owner=owner, sourceOwner="plex:"+str(user["id"])) for row in snapshot["plays"])
            timestamps.append(snapshot["updated"])

    owners = {}
    for user in roster["seerr"]:
        key = "seerr:"+str(user["id"])
        if user["plexId"] is not None:
            key = "plex:"+str(user["plexId"])
        if eligible(key):
            owners[str(user["id"])] = primary(key, data)
    requests = [dict(r, owner=owners[r["requester"]]) for r in reviewed_storage()["rows"] if r["requester"] in owners] if owners else []
    return {"plays": sorted(plays, key=lambda r:r["at"], reverse=True), "requests": requests,
            "requestsAvailable": all(settings("seerr")), "historyUpdated": min(timestamps, default=None)}


def comparison_request_rows():
    saved = reviewed_storage(cached_only=True)
    if saved is None:
        return None
    # The renderer only needs to match the same title, series and file within
    # this inventory. Their real names and service identifiers can stay here.
    titles, series, files = {}, {}, {}
    rows = []
    for index, row in enumerate(saved["rows"]):
        title = row["title"].strip().lower()
        key = row.get("librarySeriesKey")
        rows.append({
            "id": index, "requester": row["requester"], "type": row["type"],
            "title": str(titles.setdefault(title, len(titles)+1)),
            "librarySeriesKey": series.setdefault(key, len(series)+1) if key else None,
            "seriesTag": bool(row.get("seriesTag")), "status": row["status"], "review": row["review"],
            "missingEpisodes": [True] if row.get("missingEpisodes") else [],
            "date": row["date"],
            "files": [{"id": files.setdefault(f["id"], len(files)+1), "bytes": f["bytes"]}
                      for f in row["files"]] if row["files"] is not None else None
        })
    return rows


def period_comparison(params, excluded=()):
    lo, hi = (int(params[k][0]) for k in ("from","until"))
    data = profiles()
    selected = primary("plex:"+params["plex"][0],data)
    omitted = set(hidden_users()) | set(hidden_users(GLOBAL_EXCLUSIONS))
    users = [(str(u["user_id"]), u) for u in tautulli("get_users")]
    ids = [uid for uid,_ in users if "plex:"+uid not in omitted and primary("plex:"+uid,data) not in omitted]
    fields = ("id","title","type","group","year","rating","parentRating","season","episode","at","stopped","runtime","seconds","device","streamKbps","endPercent","offsetSeconds")
    def period_rows(uid):
        root = primary("plex:"+uid,data)
        return [dict(((field,r.get(field)) for field in fields), owner=root, sourceOwner="plex:"+uid)
                for r in saved_history(uid)["plays"] if lo <= int(r["at"] or 0) < hi
                and (root != selected or str(r["id"]) not in excluded)]
    with ThreadPoolExecutor(max_workers=3) as pool:
        result = {"plays":[row for batch in pool.map(period_rows,ids) for row in batch],
                  "owners":sorted({primary("plex:"+uid,data) for uid in ids})}
    if any(row["type"] == "episode" for row in result["plays"]):
        attach_shared_plays(result["plays"], matched_watch_series(result["plays"], library_episode_catalogs(), {}))
    for row in result["plays"]:
        if "fileEpisodes" not in row:
            row.pop("offsetSeconds", None)
            row.pop("endPercent", None)
    if params.get("requests") == ["1"]:
        try:
            result["requests"] = comparison_request_rows()
        except (KeyError, TypeError, ValueError, OSError):
            result["requests"] = None
    return result


class NetworkSharing:
    def __init__(self, port, path):
        self.port = port
        self.path = path
        self.config = json.loads(path.read_text()) if path.exists() else {}
        self.listener = None
        self.lock = threading.RLock()

    def status(self):
        with self.lock:
            address = self.config.get("address", "")
            mode = self.config.get("mode", "password") if self.listener else "off"
            result = {"mode":mode, "address":address}
            if self.listener:
                result["url"] = f"http://{address}:{self.port}"
                if mode == "password":
                    result["password"] = self.config["password"]
            return result

    def configure(self, mode, address, persist=True):
        if mode not in ("off","open","password"):
            raise ValueError("Choose a network access mode.")
        if mode != "off":
            ip = ipaddress.IPv4Address(address)
            if not any(ip in ipaddress.ip_network(n) for n in ("192.168.0.0/16","10.0.0.0/8","172.16.0.0/12")):
                raise ValueError("Enter the private IPv4 address of this Mac.")
        with self.lock:
            new = dict(self.config, mode=mode)
            if mode != "off":
                new.update(address=str(ip), password=self.config.get("password") or secrets.token_urlsafe(15))
            old = self.listener
            listener = None
            if mode != "off":
                listener = old if old and old.server_address[0] == str(ip) else ThreadingHTTPServer((str(ip), self.port),Handler)
            try:
                if persist:
                    with tempfile.NamedTemporaryFile(mode="w", dir=self.path.parent,delete=False) as tmp:
                        json.dump(new,tmp)
                    os.replace(tmp.name,self.path)
            except OSError:
                if listener and listener is not old:
                    listener.server_close()
                raise
            if listener:
                listener.lan_listener = True
                listener.sharing = new
            self.config, self.listener = new, listener
            if listener and listener is not old:
                threading.Thread(target=listener.serve_forever,daemon=True).start()
            if old and old is not listener:
                old.shutdown()
                old.server_close()
            return self.status()


BRANDING_FILE = STATIC.parent / ".playback-branding.json"


def report_branding():
    if BRANDING_FILE.exists():
        return {**json.loads(BRANDING_FILE.read_text()), "configured": True}
    name = "Plex"
    if all(settings("tautulli")):
        try:
            info = tautulli("get_server_info")
            if isinstance(info, dict) and isinstance(info.get("pms_name"), str):
                name = info["pms_name"].strip()[:80] or name
        except ValueError:
            pass
    return {"serverName": name, "reportName": name + " Rewind", "configured": False}


def save_branding(data):
    clean = {}
    for field, limit in (("serverName", 80), ("reportName", 100)):
        value = data.get(field)
        if not isinstance(value, str) or not 0 < len(value.strip()) <= limit or not value.isprintable():
            raise ValueError("Enter a server name and report name.")
        clean[field] = value.strip()
    with tempfile.NamedTemporaryFile(dir=BRANDING_FILE.parent, mode="w", delete=False) as tmp:
        json.dump(clean, tmp)
    os.replace(tmp.name, BRANDING_FILE)
    return {**clean, "configured": True}


class Handler(BaseHTTPRequestHandler):
    def authorize(self):
        port = self.server.server_port
        lan = getattr(self.server, "lan_listener", False)
        names = [self.server.server_address[0]] if lan else ["127.0.0.1", "localhost"]
        if self.headers.get("Host") not in {f"{name}:{port}" for name in names}:
            self.send_json({"error":"Unknown Playback address."}, 403)
            return False
        if lan and self.server.sharing.get("mode") != "open":
            token = base64.b64encode(("playback:"+self.server.sharing["password"]).encode()).decode()
            if not secrets.compare_digest(self.headers.get("Authorization","").encode(), ("Basic "+token).encode()):
                self.send_response(401)
                self.send_header("WWW-Authenticate", 'Basic realm="Playback"')
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length","0")
                self.end_headers()
                return False
        return True

    def send_body(self, body, content_type, status=200, policy=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", policy or "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'")
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, payload, status=200):
        self.send_body(json.dumps(payload).encode(), "application/json; charset=utf-8", status)

    def do_POST(self):
        if not self.authorize():
            return
        host = self.headers.get("Host")
        if self.headers.get("Origin") != f"http://{host}":
            return self.send_json({"error":"Open Playback at its own address."},403)
        if getattr(self.server,"lan_listener",False) and urlsplit(self.path).path in ("/api/connections", "/api/sharing"):
            return self.send_json({"error":"Edit service credentials on the host Mac."},403)
        if urlsplit(self.path).path == "/api/sharing":
            try:
                length = int(self.headers.get("Content-Length","0"))
                if not 0 < length < 1024:
                    raise ValueError("Invalid sharing settings.")
                data = json.loads(self.rfile.read(length))
                return self.send_json(self.server.network.configure(data["mode"],data.get("address","")))
            except (TypeError, KeyError, ValueError):
                return self.send_json({"error":"Choose a mode and a private LAN IPv4 address."},400)
            except OSError:
                return self.send_json({"error":"Could not apply sharing settings. Check the LAN address and port."},409)
        if urlsplit(self.path).path == "/api/comparison":
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 8_000_000:
                    raise ValueError("Invalid exclusion list.")
                ids = json.loads(self.rfile.read(size))
                if not isinstance(ids, list) or not all(isinstance(i,(int,str)) for i in ids):
                    raise ValueError("Invalid exclusion list.")
                return self.send_json(period_comparison(parse_qs(urlsplit(self.path).query), set(map(str, ids))))
            except (ValueError, KeyError, TypeError, OSError):
                return self.send_json({"error":"Could not calculate the comparison."}, 400)
        if self.path == "/api/branding":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length < 2048:
                    raise ValueError("Invalid branding settings.")
                data = json.loads(self.rfile.read(length))
                if not isinstance(data, dict):
                    raise ValueError("Invalid branding settings.")
                return self.send_json(save_branding(data))
            except (TypeError, ValueError) as error:
                return self.send_json({"error": str(error)}, 400)
            except OSError:
                return self.send_json({"error": "Could not save report branding."}, 500)
        if self.path == "/api/review":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length < 1024:
                    raise ValueError("Invalid review.")
                body = json.loads(self.rfile.read(length))
                return self.send_json(save_review(body["kind"], body["key"], body["value"]))
            except (ValueError, KeyError, TypeError, OSError) as error:
                return self.send_json({"error": str(error)}, 400)
        if self.path in ("/api/profiles","/api/random-alias"):
            try:
                length = int(self.headers.get("Content-Length","0"))
                if not 0 < length < 2048:
                    raise ValueError("Invalid profile.")
                data = json.loads(self.rfile.read(length))
                if self.path == "/api/random-alias":
                    return self.send_json(assign_aliases([data["key"]], randomize=True))
                return self.send_json(save_profile(data["key"], data["alias"], data["parent"]))
            except (ValueError, TypeError, KeyError) as error:
                return self.send_json({"error":str(error)},400)
        if self.path in ("/api/visibility", "/api/global-exclusions"):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length < 1024:
                    raise ValueError()
                data = json.loads(self.rfile.read(length))
                return self.send_json(set_visibility(data["key"], data["visible"], GLOBAL_EXCLUSIONS if self.path.endswith("exclusions") else VISIBILITY))
            except (ValueError, KeyError, TypeError):
                return self.send_json({"error": "Invalid visibility setting."}, 400)
            except OSError:
                return self.send_json({"error": "Could not save user visibility."}, 500)
        if urlsplit(self.path).path == "/api/history-refresh":
            try:
                user = parse_qs(urlsplit(self.path).query).get("plex", [""])[0]
                if user == "all":
                    return self.send_json({"updated": all_users_report(refresh=True)["historyUpdated"]})
                snapshot = group_history(user, refresh=True)
                return self.send_json({"updated": snapshot["updated"]})
            except (ValueError, KeyError, OSError, TypeError):
                return self.send_json({"error": "Viewing history refresh failed. Any previous snapshot is still available."}, 502)
        if self.path == "/api/storage-refresh":
            try:
                saved = reviewed_storage(refresh=True)
                return self.send_json({"totals": saved["totals"], "updated": saved["updated"]})
            except (ValueError, OSError, KeyError, TypeError):
                return self.send_json({"error": "Storage refresh failed. The previous snapshot is still available."}, 502)
        if self.path != "/api/connections" or self.headers.get_content_type() != "application/json":
            return self.send_json({"error": "Invalid connection request."}, 400)
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 16384:
                raise ValueError("Invalid connection size.")
            data = json.loads(self.rfile.read(length))
            service, url, key = (str(data[k]).strip() for k in ("service", "url", "key"))
            if service not in SERVICES:
                raise ValueError("Unknown service")
            save_connection(service, url, key or settings(service)[1])
            runtime.cache_clear()
            self.send_json({"saved": True})
        except (ValueError, KeyError, TypeError):
            self.send_json({"error": "Check the base URL and API key."}, 400)
        except OSError:
            self.send_json({"error": "Could not save the local configuration."}, 500)

    def do_GET(self):
        if not self.authorize():
            return
        path = urlsplit(self.path)
        assets = {"/": ("index.html", "text/html"), "/style.css": ("style.css", "text/css"),
                  "/app.js": ("app.js", "text/javascript"), "/demo.js": ("demo.js", "text/javascript"),
                  "/history.js": ("history.js", "text/javascript"), "/activity.js": ("activity.js", "text/javascript"),
                  "/recap-video.js": ("recap-video.js", "text/javascript"),
                  "/share-card.js": ("share-card.js", "text/javascript"),
                  "/pdf-download.js": ("pdf-download.js", "text/javascript"), "/report-pdf.js": ("report-pdf.js", "text/javascript"),
                  "/replay-reel.js": ("replay-reel.js", "text/javascript"), "/replay.css": ("replay.css", "text/css"),
                  "/wrapped.css": ("wrapped.css", "text/css")}
        try:
            if path.path == "/api/sharing":
                if getattr(self.server,"lan_listener",False):
                    return self.send_json({"remote":True})
                return self.send_json(self.server.network.status())
            elif path.path == "/offline":
                # The standalone document carries its own hashed script policy.
                self.send_body((STATIC.parent / "Playback-offline.html").read_bytes(), "text/html; charset=utf-8", policy="frame-ancestors 'none'")
            elif path.path == "/Playback-source.zip":
                self.send_body((STATIC.parent / "Playback-source.zip").read_bytes(), "application/zip")
            elif path.path == "/Playback-web.zip":
                self.send_body((STATIC.parent / "Playback-web.zip").read_bytes(), "application/zip")
            elif path.path == "/story.html":
                self.send_body((STATIC.parent / "Playback-story.html").read_bytes(), "text/html; charset=utf-8", policy="frame-ancestors 'none'")
            elif path.path in ("/story-link.js", "/hosted-recap.js"):
                self.send_body((STATIC.parent / "offline" / path.path[1:]).read_bytes(), "text/javascript; charset=utf-8")
            elif path.path == "/Playback-offline.html":
                self.send_body((STATIC.parent / "Playback-offline.html").read_bytes(), "application/octet-stream")
            elif path.path in assets:
                name, kind = assets[path.path]
                self.send_body((STATIC / name).read_bytes(), f"{kind}; charset=utf-8")
            elif path.path == "/api/poster":
                try:
                    image = report_poster(parse_qs(path.query))
                except (ValueError, OSError, URLError, TimeoutError):
                    return self.send_body(b"", "image/jpeg", 404)
                self.send_body(image, "image/jpeg")
            elif path.path == "/api/branding":
                self.send_json(report_branding())
            elif path.path == "/api/visibility":
                self.send_json(hidden_users())
            elif path.path == "/api/global-exclusions":
                self.send_json(hidden_users(GLOBAL_EXCLUSIONS))
            elif path.path == "/api/comparison":
                self.send_json(period_comparison(parse_qs(path.query)))
            elif path.path == "/api/profiles":
                self.send_json(assign_aliases(["demo:0","demo:1","demo:2"]))
            elif path.path == "/api/config":
                self.send_json({s: bool(instances(s)) if s in ("radarr", "sonarr") else all(settings(s)) for s in SERVICES})
            elif path.path == "/api/connection-details":
                self.send_json({s: settings(s)[0] for s in SERVICES})
            elif path.path == "/api/test":
                service = parse_qs(path.query).get("service", [""])[0]
                if service == "tautulli":
                    ok = isinstance(tautulli("get_users"), list)
                elif service == "seerr":
                    ok = isinstance(api(service, "api/v1/user", take=1).get("results"), list)
                elif service in ("sonarr", "radarr"):
                    ok = api(service, "api/v3/system/status").get("appName", "").lower() == service
                else:
                    raise ValueError("Unknown service")
                if not ok:
                    raise ValueError("Unexpected service response.")
                self.send_json({"active": True})
            elif path.path == "/api/storage-issues":
                saved = reviewed_storage()
                issues = []
                for row in saved["rows"]:
                    files = row["files"]
                    if row.get("review") or files is None or not files or any(f["bytes"] == 0 for f in files) or row.get("missingEpisodes"):
                        issues.append({k: v for k, v in row.items() if k != "files"} |
                                      {"bytes": sum(f["bytes"] for f in files) if files is not None else None,
                                       "zeroFiles": sum(f["bytes"] == 0 for f in files or [])})
                self.send_json({"rows": issues, "updated": saved["updated"]})
            elif path.path == "/api/storage-totals":
                saved = reviewed_storage()
                self.send_json({"totals": saved["totals"], "updated": saved["updated"]})
            elif path.path == "/api/users":
                self.send_json(people())
            elif path.path == "/api/viewing-history":
                self.send_json(admin_viewing_history())
            elif path.path == "/api/report":
                params = parse_qs(path.query)
                plex, seerr, start, end = (params.get(key, [""])[0] for key in ("plex", "seerr", "start", "end"))
                if plex == seerr == "all":
                    return self.send_json(attach_report_catalogs(all_users_report()))
                if not (plex or seerr) or any(not value.isascii() or not value.isdecimal() for value in (plex, seerr) if value):
                    raise ValueError("Choose a valid Plex and Seerr user.")
                if date.fromisoformat(start) > date.fromisoformat(end):
                    raise ValueError("The end date must follow the start date.")
                with ThreadPoolExecutor(max_workers=2) as pool:
                    plays = pool.submit(group_history, plex) if plex else None
                    requests = pool.submit(saved_requests, seerr) if seerr else None
                    snapshot = plays.result() if plays else {"plays": [], "updated": None}
                    self.send_json(attach_report_catalogs({"plays": snapshot["plays"], "historyUpdated": snapshot["updated"], "requestsAvailable": bool(seerr),
                                                           "requests": requests.result() if requests else []}))
            else:
                self.send_json({"error": "Page not found."}, 404)
        except ValueError as error:
            self.send_json({"error": str(error)}, 400)
        except (KeyError, TypeError, OSError):
            self.send_json({"error": "Unexpected service response. Check your service versions and configuration."}, 502)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--lan-address", type=ipaddress.IPv4Address, help="Enable password-protected sharing on this LAN IPv4 address")
    parser.add_argument("--local-only", action="store_true", help="Run without the saved LAN listener")
    args = parser.parse_args()
    share_file = STATIC.parent / ".playback-lan.json"
    with ExitStack() as stack:
        server = stack.enter_context(ThreadingHTTPServer(("127.0.0.1", args.port), Handler))
        network = NetworkSharing(server.server_port, share_file)
        server.network = network
        if not args.local_only:
            try:
                if args.lan_address:
                    network.configure("password",str(args.lan_address))
                elif network.config:
                    network.configure(network.config.get("mode","password"),network.config.get("address",""),persist=False)
            except (ValueError, OSError) as error:
                print(f"LAN listener unavailable: {error}",flush=True)
        stack.callback(network.configure,"off","",False)
        print(f"Open http://127.0.0.1:{server.server_port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass

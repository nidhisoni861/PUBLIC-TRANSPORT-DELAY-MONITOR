"""
client.py  –  EFA Transit API + FastAPI server in one file

What this file does:
- Calls the public EFA API (Stuttgart transport)
- /stops      → search stops by name (filtered to Stuttgart)
- /departures → get departures for a stop, with delay in minutes
- Can be run directly:  python client.py
"""

from dataclasses import dataclass
from typing import Any, Dict, List, Optional

import requests
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
import uvicorn
from urllib.parse import quote as url_quote


# --------------------------------------------------------------------
#                 LOW-LEVEL CLIENT LOGIC (EFA API)
# --------------------------------------------------------------------

EFA_BASE = "https://www.efa-bw.de/nvbw"


@dataclass
class Stop:
    id: str
    gid: Optional[str]
    name: str
    place: Optional[str]
    raw: Dict[str, Any]


@dataclass
class Departure:
    line: str
    direction: str
    planned_time: str
    realtime_time: str
    delay_minutes: int
    platform: str


def _compute_delay(planned: str, realtime: str) -> int:
    """
    planned / realtime = 'HH:MM' strings.
    Returns delay in minutes (0 if on time or earlier).
    """
    if not planned or not realtime or ":" not in planned or ":" not in realtime:
        return 0

    ph, pm = map(int, planned.split(":"))
    rh, rm = map(int, realtime.split(":"))

    planned_mins = ph * 60 + pm
    real_mins = rh * 60 + rm
    diff = real_mins - planned_mins

    return diff if diff > 0 else 0


def _extract_time(dt: Any) -> str:
    """
    Convert EFA dateTime / realDateTime structure to 'HH:MM' string.
    Supports both plain string and {hour, minute} dict.
    """
    if not dt:
        return ""

    # Already a string like "14:32"
    if isinstance(dt, str):
        return dt

    hour = dt.get("hour")
    minute = dt.get("minute")
    if hour is None or minute is None:
        return ""

    return f"{int(hour):02d}:{int(minute):02d}"


def search_stops(query: str, city: str = "Stuttgart", timeout: float = 10.0) -> List[Stop]:
    """
    Search for stops matching the query.
    Filters to stops where ref.place == city (default: Stuttgart).
    """
    if not query.strip():
        return []

    url = (
        f"{EFA_BASE}/XML_STOPFINDER_REQUEST"
        f"?commonMacro=stopfinder&type_sf=any"
        f"&name_sf={url_quote(query)}"
        f"&outputFormat=JSON"
    )

    resp = requests.get(url, timeout=timeout)
    resp.raise_for_status()
    data = resp.json()

    points = data.get("stopFinder", {}).get("points", []) or []

    filtered = [
        p
        for p in points
        if p.get("anyType") == "stop"
        and (p.get("ref", {}) or {}).get("place") == city
    ]

    stops: List[Stop] = []
    for p in filtered:
        ref = p.get("ref", {}) or {}
        stops.append(
            Stop(
                id=ref.get("id") or p.get("stateless", ""),
                gid=ref.get("gid"),
                name=p.get("name", ""),
                place=ref.get("place"),
                raw=p,
            )
        )

    return stops


def fetch_departures(
    stop: Stop | str,
    limit: int = 20,
    timeout: float = 10.0,
    exclude_lines: Optional[List[str]] = None,
) -> List[Departure]:
    """
    Fetch departures for a stop (Stop object or stop-id/gid string).
    Excludes lines in exclude_lines (default: ["ICE", "XEV", "SEV"]).
    """
    exclude_lines = exclude_lines or ["ICE", "XEV", "SEV"]

    if isinstance(stop, Stop):
        stop_id_for_dep = stop.gid or stop.id
    else:
        stop_id_for_dep = stop

    url = (
        f"{EFA_BASE}/XSLT_DM_REQUEST"
        f"?type_dm=any"
        f"&name_dm={url_quote(str(stop_id_for_dep))}"
        f"&itdLPxx_useRealtime=true"
        f"&useRealtime=1"
        f"&mode=direct"
        f"&limit={limit}"
        f"&outputFormat=JSON"
    )

    resp = requests.get(url, timeout=timeout)
    resp.raise_for_status()
    data = resp.json()

    # Attempt to find the departure list in different possible locations
    candidates = [
        data.get("departures"),
        data.get("stopEvents"),
        data.get("dm", {}).get("departureList"),
        data.get("dm", {}).get("itdDepartureList"),
        data.get("departureList"),
    ]

    dep_list = []
    for cand in candidates:
        if isinstance(cand, list) and cand:
            dep_list = cand
            break

    departures: List[Departure] = []

    for d in dep_list:
        line_obj = d.get("servingLine") or (d.get("servingLineList") or [None])[0] or {}

        direction = (
            line_obj.get("direction")
            or line_obj.get("directionName")
            or d.get("direction")
            or ""
        )

        line = (
            line_obj.get("number")
            or line_obj.get("name")
            or line_obj.get("symbol")
            or "–"
        )

        if line in exclude_lines:
            continue

        planned = _extract_time(d.get("dateTime"))
        realtime = _extract_time(d.get("realDateTime")) or planned

        platform = (
            d.get("platform")
            or d.get("platformName")
            or d.get("stopName")
            or line_obj.get("platform")
            or ""
        )

        delay = _compute_delay(planned, realtime)

        departures.append(
            Departure(
                line=line,
                direction=direction,
                planned_time=planned,
                realtime_time=realtime,
                delay_minutes=delay,
                platform=platform,
            )
        )

    return departures


# --------------------------------------------------------------------
#                         FASTAPI SERVER
# --------------------------------------------------------------------

app = FastAPI(title="EFA Transit Backend")

# CORS so your React app can call http://localhost:8000
origins = [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def stop_to_dict(s: Stop) -> dict:
    return {
        "id": s.id,
        "gid": s.gid,
        "name": s.name,
        "place": s.place,
    }


def dep_to_dict(d: Departure) -> dict:
    return {
        "line": d.line,
        "direction": d.direction,
        "planned_time": d.planned_time,
        "realtime_time": d.realtime_time,
        "delay_minutes": d.delay_minutes,
        "platform": d.platform,
    }


@app.get("/")
def root():
    return {"status": "ok", "message": "EFA Transit API running"}


@app.get("/stops")
def api_search_stops(query: str = Query(..., min_length=1)):
    """
    GET /stops?query=Milchhof
    Returns list of stops in Stuttgart that match the query.
    """
    try:
        stops = search_stops(query)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    return [stop_to_dict(s) for s in stops]


@app.get("/departures")
def api_departures(
    stop_id: str,
    limit: int = 20,
    exclude: Optional[str] = "ICE,XEV,SEV",
):
    """
    GET /departures?stop_id=...&limit=20&exclude=ICE,XEV,SEV
    stop_id: id or gid from /stops response.
    """
    exclude_lines = [x.strip() for x in (exclude or "").split(",") if x.strip()]

    try:
        deps = fetch_departures(stop_id, limit=limit, exclude_lines=exclude_lines)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

    return [dep_to_dict(d) for d in deps]


# --------------------------------------------------------------------
#                      RUN SERVER DIRECTLY
# --------------------------------------------------------------------

if __name__ == "__main__":
    # Run:  python client.py
    uvicorn.run("client:app", host="0.0.0.0", port=8000, reload=True)

import React, { useState } from "react";
import "./styles.css";


const EFA_BASE = "https://www.efa-bw.de/nvbw";
// const EFA_BASE = "http://localhost:8000";

function App() {
  const [query, setQuery] = useState("");
  const [stops, setStops] = useState([]);
  const [selectedStop, setSelectedStop] = useState(null);
  const [departures, setDepartures] = useState([]);
  const [departuresRaw, setDeparturesRaw] = useState(null);
  const [loadingStops, setLoadingStops] = useState(false);
  const [loadingDeps, setLoadingDeps] = useState(false);
  const [error, setError] = useState(null);

  // ---------------- STOP SEARCH ----------------
  const handleSearch = async (e) => {
    e.preventDefault();
    if (!query.trim()) return;

    setLoadingStops(true);
    setError(null);

    try {
      const url =
        `${EFA_BASE}/XML_STOPFINDER_REQUEST` +
        `?commonMacro=stopfinder&type_sf=any` +
        `&name_sf=${encodeURIComponent(query)}` +
        `&outputFormat=JSON`;

      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      console.log("STOPFINDER raw:", data);

      const points = data.stopFinder?.points || [];

      const filtered = points.filter(
        (p) => p.anyType === "stop" && p.ref?.place === "Stuttgart"
      );

      const mappedStops = filtered.map((p) => ({
        id: p.ref?.id || p.stateless,
        gid: p.ref?.gid,
        name: p.name,
        place: p.ref?.place,
        raw: p,
      }));

      setStops(mappedStops);
    } catch (err) {
      console.error(err);
      setError("Failed to load stops");
    } finally {
      setLoadingStops(false);
    }
  };

  // ---------------- DEPARTURES ----------------
  const handleSelectStop = async (stop) => {
    setSelectedStop(stop);
    setDepartures([]);
    setDeparturesRaw(null);
    setError(null);
    setLoadingDeps(true);

    try {
      const stopIdForDep = stop.gid || stop.id;

      const url =
        `${EFA_BASE}/XSLT_DM_REQUEST` +
        `?type_dm=any` +
        `&name_dm=${encodeURIComponent(stopIdForDep)}` +
        `&itdLPxx_useRealtime=true` +
        `&useRealtime=1` +
        `&mode=direct` +
        `&limit=20` +
        `&outputFormat=JSON`;

      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();

      console.log("DEPARTURES raw:", data);
      setDeparturesRaw(data); // keep full JSON for debugging

      // ---- try to extract a list of departures from possible keys ----
      let list =
        data.departures ||
        data.stopEvents ||
        data.dm?.departureList ||
        data.dm?.itdDepartureList ||
        [];

      // some EFA servers put it under "departureList" directly
      if (Array.isArray(data.departureList)) {
        list = data.departureList;
      }

      const mapped = list.map((d) => {
        const lineObj = d.servingLine || d.servingLineList?.[0] || {};
        const direction =
          lineObj.direction || lineObj.directionName || d.direction || "";
        const line =
          lineObj.number || lineObj.name || lineObj.symbol || "–";

        // planned time
        let planned = "";
        if (d.dateTime) {
          const dt = d.dateTime;
          if (typeof dt === "string") {
            planned = dt;
          } else if (dt.hour !== undefined && dt.minute !== undefined) {
            const hh = String(dt.hour).padStart(2, "0");
            const mm = String(dt.minute).padStart(2, "0");
            planned = `${hh}:${mm}`;
          }
        }

        // realtime
        let realtime = planned;
        if (d.realDateTime) {
          const r = d.realDateTime;
          if (typeof r === "string") {
            realtime = r;
          } else if (r.hour !== undefined && r.minute !== undefined) {
            const hh = String(r.hour).padStart(2, "0");
            const mm = String(r.minute).padStart(2, "0");
            realtime = `${hh}:${mm}`;
          }
        }

        const platform =
          d.platform ||
          d.platformName ||
          d.stopName ||
          lineObj.platform ||
          "";

        return {
          line,
          direction,
          plannedTime: planned,
          realtimeTime: realtime,
          platform,
        };
      });

      setDepartures(mapped);
    } catch (err) {
      console.error(err);
      setError("Failed to load departures");
    } finally {
      setLoadingDeps(false);
    }
  };

  // ---- helper to compute delay from planned / realtime strings ----
  function computeDelay(planned, realtime) {
    if (!planned || !realtime) return 0;

    // both are strings "HH:MM"
    const [ph, pm] = planned.split(":").map(Number);
    const [rh, rm] = realtime.split(":").map(Number);

    const plannedMins = ph * 60 + pm;
    const realMins = rh * 60 + rm;

    return realMins - plannedMins; // difference in minutes
  }

  // -------------- RENDER ----------------
 return (
    <div className="app-container">
      <div className="animated-bg"></div>
      <header className="header card-3d">
        <h1>Public Transport Delay Monitor - Stuttgart</h1>
      </header>

      <form onSubmit={handleSearch} className="search-form card-3d">
        <div className="form-group">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Enter stop name (e.g., Milchhof)"
          />
          <button type="submit">Search</button>
        </div>
      </form>

      {loadingStops && <div className="loading">Loading stops…</div>}
      {error && <div className="error-message">{error}</div>}

      <div className="main-content">
        <div className="stops-list card-3d">
          {stops.length > 0 && (
            <>
              <h3>Stops</h3>
              <ul>
                {stops.map((s) => (
                  <li key={s.id} className="stop-item">
                    <button
                      className={`stop-button ${
                        selectedStop?.id === s.id ? "active" : ""
                      }`}
                      onClick={() => handleSelectStop(s)}
                    >
                      <div className="stop-name">{s.name}</div>
                      {s.place && (
                        <div className="stop-place">{s.place}</div>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        <div className="departures-container card-3d">
          <div className="departures-header">
            <h2>
              {selectedStop
                ? `Departures – ${selectedStop.name}`
                : "Select a stop to see departures"}
            </h2>
          </div>

          {loadingDeps && selectedStop && (
            <div className="loading">Loading departures…</div>
          )}

          {!loadingDeps && departures.length > 0 && (
            <div className="table-responsive">
              <table>
                <thead>
                  <tr>
                    <th>Line</th>
                    <th>Direction</th>
                    <th>Planned</th>
                    <th>Real-time</th>
                    <th>Delay</th>
                    <th>Platform</th>
                  </tr>
                </thead>
                <tbody>
                  {departures
                    .filter((dep) => !["ICE", "XEV", "SEV"].includes(dep.line))
                    .map((d, i) => {
                      const diff = computeDelay(d.plannedTime, d.realtimeTime);
                      const delayToShow = diff > 0 ? diff : 0;

                      return (
                        <tr key={i}>
                          <td className="line-cell">{d.line}</td>
                          <td>{d.direction}</td>
                          <td>{d.plannedTime}</td>
                          <td>{d.realtimeTime}</td>
                          <td
                            className={`delay-cell ${
                              delayToShow === 0 ? "delay-on-time" : "delay-late"
                            }`}
                          >
                            {delayToShow === 0
                              ? "On time"
                              : `+${delayToShow} min`}
                          </td>
                          <td>{d.platform}</td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );

}

export default App;

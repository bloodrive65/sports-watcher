// Sports Watcher (NFL + College Football) — pulls ESPN's public scoreboard feed and renders
// Live-Activity-style cards. Auto-refreshes every 15s during live games.
(() => {
  const BASE = "https://site.api.espn.com/apis/site/v2/sports/football/";
  const LEAGUES = {
    nfl: { name: "NFL", url: BASE + "nfl/scoreboard" },
    cfb: { name: "College", url: BASE + "college-football/scoreboard?groups=80&limit=300" }, // all FBS games
  };
  const LIVE_MS = 15000, IDLE_MS = 60000;
  const $ = (s) => document.querySelector(s);
  const gamesEl = $("#games"), pickEl = $("#pick");

  // Safe storage (falls back to memory if storage is blocked, e.g. in embeds)
  const store = (() => {
    let mem = {};
    try { const k = "__t"; window.localStorage.setItem(k, k); window.localStorage.removeItem(k); return window.localStorage; }
    catch { return { getItem: (k) => mem[k] ?? null, setItem: (k, v) => (mem[k] = String(v)) }; }
  })();

  // Remember a manually chosen game (cleared automatically once it drops off the schedule)
  const qs = new URLSearchParams(location.search);
  let league = LEAGUES[qs.get("league")] ? qs.get("league") : (LEAGUES[store.getItem("sw-league")] ? store.getItem("sw-league") : "nfl");
  const gameKey = () => `${league}-game`;
  let current = store.getItem(gameKey()) || "";
  let manual = !!current;
  const fav = "";
  let data = null, timer = null;

  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const ordinal = (n) => (n > 4 ? (n === 5 ? "OT" : `${n - 4}OT`) : ["", "1st", "2nd", "3rd", "4th"][n]);

  // Plain football shown when a team isn't set yet (TBD) or a logo fails to load
  const PLACEHOLDER = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"> <defs><clipPath id="b"><path d="M5 50C17 12 83 12 95 50C83 88 17 88 5 50Z"/></clipPath></defs> <g transform="rotate(-40 50 50)" stroke-linecap="round" stroke-linejoin="round"> <path d="M5 50C17 12 83 12 95 50C83 88 17 88 5 50Z" fill="#a4532c"/> <g clip-path="url(#b)"> <path d="M0 50C16 90 84 90 100 50C82 78 18 78 0 50Z" fill="#82391c"/> <rect x="17" y="-5" width="10" height="110" fill="#f4f4f4" stroke="#141414" stroke-width="2.6"/> <rect x="73" y="-5" width="10" height="110" fill="#f4f4f4" stroke="#141414" stroke-width="2.6"/> <path d="M18.3 71h7.4v30h-7.4zM74.3 71h7.4v30h-7.4z" fill="#d4d4d4"/> <path d="M0 50H37M63 50H100" stroke="#141414" stroke-width="2.6"/> </g> <path d="M37 50H63" stroke="#141414" stroke-width="6"/> <path d="M37 50H63" stroke="#fff" stroke-width="2.2"/> <g stroke="#141414" stroke-width="6.4"><path d="M41 43v14M47 43v14M53 43v14M59 43v14"/></g> <g stroke="#fff" stroke-width="2.6"><path d="M41 43v14M47 43v14M53 43v14M59 43v14"/></g> <path d="M5 50C17 12 83 12 95 50C83 88 17 88 5 50Z" fill="none" stroke="#141414" stroke-width="3.4"/> </g> </svg>');
  window.SW_PLACEHOLDER = PLACEHOLDER;
  const BALL = `<svg class="ball" viewBox="0 0 34 20" aria-hidden="true"><ellipse cx="17" cy="10" rx="16" ry="9" fill="#2f6feb"/><path d="M10 10h14M13.5 7v6M17 7v6M20.5 7v6" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>`;
  const TV = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8"/></svg>`;

  function timeouts(n, state) {
    if (state !== "in" || n == null || n < 0) return `<div class="tos"></div>`;
    return `<div class="tos" aria-label="${n} timeouts left">${[0, 1, 2].map((i) => `<i class="${i < n ? "" : "used"}"></i>`).join("")}</div>`;
  }

  function parse(ev) {
    const c = ev.competitions[0];
    const st = c.status, type = st.type;
    const sit = c.situation || {};
    const side = (ha) => {
      const t = c.competitors.find((x) => x.homeAway === ha);
      return {
        id: t.team.id, abbr: t.team.abbreviation || t.team.shortDisplayName, name: t.team.displayName,
        rank: t.curatedRank?.current && t.curatedRank.current <= 25 ? t.curatedRank.current : null,
        logo: t.team.logo || (league === "nfl" && t.team.abbreviation && +t.team.id > 0
          ? `https://a.espncdn.com/i/teamlogos/nfl/500/${t.team.abbreviation.toLowerCase()}.png` : PLACEHOLDER),
        score: t.score ?? "", winner: t.winner,
        rec: (t.records || []).find((r) => r.type === "total")?.summary || "",
      };
    };
    const broadcasts = (c.broadcasts || []).flatMap((b) => b.names || []);
    return {
      id: ev.id, date: new Date(ev.date), state: type.state, detail: type.shortDetail, desc: type.description,
      period: st.period, clock: st.displayClock, halftime: type.name === "STATUS_HALFTIME",
      away: side("away"), home: side("home"),
      poss: sit.possession, dd: sit.downDistanceText || sit.shortDownDistanceText || "",
      redzone: !!sit.isRedZone, last: sit.lastPlay?.text || "",
      awayTO: sit.awayTimeouts, homeTO: sit.homeTimeouts,
      tv: broadcasts.join(", "),
      venue: c.venue?.fullName || "",
    };
  }

  function middle(g) {
    if (g.state === "in") {
      if (g.halftime) return `<div class="mid"><div class="badge">Live</div><div class="period">Halftime</div></div>`;
      const endQ = g.clock === "0:00";
      return `<div class="mid"><div class="badge">Live</div><div class="period">${endQ ? "End " : ""}${ordinal(g.period)}</div><div class="clock">${esc(g.clock)}</div></div>`;
    }
    if (g.state === "post") return `<div class="mid"><div class="final">${g.period > 4 ? "FINAL/OT" : "FINAL"}</div></div>`;
    const day = g.date.toLocaleDateString([], { weekday: "short", month: "numeric", day: "numeric" });
    const time = g.date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    return `<div class="mid"><div class="pre">${esc(day)}<br>${esc(time)}</div></div>`;
  }

  function team(t, g) {
    const lose = g.state === "post" && t.winner === false;
    const score = g.state === "pre" ? `<div class="rec">${esc(t.rec)}</div>` : `<div class="score">${esc(t.score)}</div>`;
    return `<div class="team ${lose ? "loser" : ""}"><div class="abbr">${t.rank ? `<span class="rank">#${t.rank}</span>` : ""}${esc(t.abbr)}</div>${score}</div>`;
  }

  function card(g) {
    const isFav = fav && (g.home.id === fav || g.away.id === fav);
    const live = g.state === "in";
    const ballA = live && g.poss === g.away.id ? " on" : "";
    const ballH = live && g.poss === g.home.id ? " on" : "";
    const ddText = live ? (g.halftime ? "Halftime" : g.dd) : g.state === "pre" ? g.venue : "";
    return `
    <article class="card ${isFav ? "fav" : ""}" data-id="${g.id}">
      <div class="row">
        <img class="logo-t" src="${esc(g.away.logo)}" alt="${esc(g.away.name)}" loading="lazy" onerror="this.onerror=null;this.src=window.SW_PLACEHOLDER">
        ${team(g.away, g)}
        ${middle(g)}
        ${team(g.home, g)}
        <img class="logo-t" src="${esc(g.home.logo)}" alt="${esc(g.home.name)}" loading="lazy" onerror="this.onerror=null;this.src=window.SW_PLACEHOLDER">
      </div>
      <div class="sit">
        ${timeouts(g.awayTO, g.state)}
        <div class="poss">${BALL.replace('class="ball"', `class="ball${ballA}"`)}</div>
        <div class="dd ${live && g.redzone ? "rz" : ""}">${esc(ddText)}</div>
        <div class="poss">${BALL.replace('class="ball"', `class="ball${ballH}"`)}</div>
        ${timeouts(g.homeTO, g.state)}
      </div>
      ${live && g.last ? `<p class="last">${esc(g.last)}</p>` : ""}
      <div class="bottom">
        <span class="tv">${TV}${esc(g.tv || "TBD")}</span>
        <span>${esc(g.away.rec && g.state !== "pre" ? `${g.away.rec} · ${g.home.rec}` : "")}</span>
      </div>
    </article>`;
  }

  // ---------- Single-game view ----------
  const ORDER = { in: 0, pre: 1, post: 2 };
  function sorted() {
    // College: ranked matchups first within each group
    const best = (g) => Math.min(g.away.rank || 99, g.home.rank || 99);
    return data.events.map(parse).sort((a, b) =>
      ORDER[a.state] - ORDER[b.state] || best(a) - best(b) || (a.state === "post" ? b.date - a.date : a.date - b.date));
  }
  // Default game: first live game, else next kickoff, else most recent final
  function pickDefault(games) { return games[0]?.id || ""; }

  function label(g) {
    const nm = (t) => (t.rank ? `#${t.rank} ` : "") + t.abbr;
    const m = `${nm(g.away)} @ ${nm(g.home)}`;
    if (g.state === "in") return `● ${m} · ${g.away.score}-${g.home.score} · ${g.halftime ? "Half" : `${ordinal(g.period)} ${g.clock}`}`;
    if (g.state === "post") return `${m} · Final ${g.away.score}-${g.home.score}`;
    return `${m} · ${g.date.toLocaleDateString([], { weekday: "short" })} ${g.date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }

  // Shown when nothing is scheduled (offseason, bye weeks, schedule not posted yet)
  function placeholderCard() {
    const side = `<img class="logo-t" src="${PLACEHOLDER}" alt="Team to be determined">`;
    return `
    <article class="card">
      <div class="row">
        ${side}
        <div class="team"><div class="abbr">TBD</div></div>
        <div class="mid"><div class="pre">No games<br>scheduled</div></div>
        <div class="team"><div class="abbr">TBD</div></div>
        ${side}
      </div>
      <div class="sit"><div></div><div></div><div class="dd">${LEAGUES[league].name} schedule not set yet</div><div></div><div></div></div>
      <div class="bottom"><span class="tv">Check back soon</span><span></span></div>
    </article>`;
  }

  function fillPicker(games) {
    const groups = [["in", "Live now"], ["pre", "Upcoming"], ["post", "Final"]];
    pickEl.innerHTML = groups.map(([st, name]) => {
      const gs = games.filter((g) => g.state === st);
      return gs.length ? `<optgroup label="${name}">${gs.map((g) => `<option value="${g.id}">${esc(label(g))}</option>`).join("")}</optgroup>` : "";
    }).join("");
    if (!games.length) pickEl.innerHTML = '<option value="">No games scheduled</option>';
    pickEl.value = current;
  }

  function render() {
    if (!data) return;
    const games = sorted();
    if (!games.some((g) => g.id === current)) { current = pickDefault(games); manual = false; }
    if (!manual) current = pickDefault(games);
    fillPicker(games);
    const g = games.find((x) => x.id === current);
    gamesEl.innerHTML = g ? card(g) : placeholderCard();

    const others = games.filter((x) => x.state === "in" && x.id !== current).length;
    $("#others").textContent = others ? `${others} other game${others > 1 ? "s" : ""} live, use the menu to switch` : "";

    const w = data.week?.number, season = data.season?.year;
    const typ = data.season?.type === 3 ? "Playoffs" : data.season?.type === 1 ? "Preseason" : "Week";
    const post = league === "cfb" && data.season?.type === 3 ? "Bowls" : null;
    $("#week").textContent = `${LEAGUES[league].name} · ` + (post || (w ? `${season} · ${typ} ${w}` : season || ""));
  }

  async function load() {
    $("#refresh").classList.add("spin");
    try {
      const lg = league, u = LEAGUES[lg].url;
      const r = await fetch(`${u}${u.includes("?") ? "&" : "?"}_=${Date.now()}`, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      const json = await r.json();
      if (lg !== league) return; // user switched leagues mid-request
      data = json;
      render();
      $("#updated").textContent = `Updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
    } catch (e) {
      $("#updated").textContent = "Couldn't reach scores, retrying";
      if (!data) gamesEl.innerHTML = `<div class="empty">Couldn't load scores. Check your connection.</div>`;
    } finally {
      setTimeout(() => $("#refresh").classList.remove("spin"), 600);
      schedule();
    }
  }

  function schedule() {
    clearTimeout(timer);
    const anyLive = data?.events?.some((e) => e.competitions[0].status.type.state === "in");
    timer = setTimeout(load, anyLive ? LIVE_MS : IDLE_MS);
  }

  pickEl.addEventListener("change", () => {
    current = pickEl.value; manual = true; store.setItem(gameKey(), current); render();
  });
  $("#refresh").addEventListener("click", load);

  // League switch (NFL / College)
  function setLeagueButtons() {
    document.querySelectorAll(".league").forEach((b) => {
      const on = b.dataset.league === league;
      b.classList.toggle("active", on); b.setAttribute("aria-pressed", on);
    });
  }
  document.querySelectorAll(".league").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.league === league) return;
    league = b.dataset.league; store.setItem("sw-league", league);
    current = store.getItem(gameKey()) || ""; manual = !!current; data = null;
    setLeagueButtons();
    pickEl.innerHTML = "<option>Loading games…</option>";
    gamesEl.innerHTML = '<div class="card skeleton"></div>';
    $("#others").textContent = ""; $("#week").textContent = `${LEAGUES[league].name} · Loading…`;
    load();
  }));
  setLeagueButtons();
  // Refresh immediately when the app comes back to the foreground
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });

  load();
  // Offline app shell (unavailable in sandboxed embeds; ignore failures)
  try { if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {}); } catch {}
})();

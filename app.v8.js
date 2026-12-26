// Sports Watcher (NFL + College Football) — pulls ESPN's public scoreboard feed and renders
// Live-Activity-style cards. Auto-refreshes every 15s during live games.
(() => {
  // Two ESPN addresses serve the same data. If one is blocked (some VPN servers), the other is tried.
  const HOSTS = ["https://site.api.espn.com", "https://site.web.api.espn.com"];
  let host = 0;
  const BASE = "/apis/site/v2/sports/football/";
  const LEAGUES = {
    nfl: { name: "NFL", path: BASE + "nfl/", board: "scoreboard" },
    cfb: { name: "College", path: BASE + "college-football/", board: "scoreboard?groups=80&limit=300" }, // all FBS games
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
  let drive = { id: "", data: null }; // drive chart for the game on screen

  async function getJSON(path) {
    let err;
    for (let i = 0; i < HOSTS.length; i++) {
      const h = (host + i) % HOSTS.length, ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 8000);
      try {
        const r = await fetch(`${HOSTS[h]}${path}${path.includes("?") ? "&" : "?"}_=${Date.now()}`, { cache: "no-store", signal: ctl.signal });
        if (!r.ok) throw new Error(r.status);
        const json = await r.json();
        host = h;
        return json;
      } catch (e) { err = e; } finally { clearTimeout(t); }
    }
    throw err;
  }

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
    const chart = live && !g.halftime ? driveChart(g) : "";
    const ddText = chart ? "" : live ? (g.halftime ? "Halftime" : g.dd) : g.state === "pre" ? g.venue : "";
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
      ${chart}
      ${live && !chart && g.last ? `<p class="last">${esc(g.last)}</p>` : ""}
      <div class="bottom">
        <span class="tv">${TV}${esc(g.tv || "TBD")}</span>
        <span>${esc(g.away.rec && g.state !== "pre" ? `${g.away.rec} · ${g.home.rec}` : "")}</span>
      </div>
    </article>`;
  }

  // ---------- Drive chart (live games) ----------
  // ESPN's yardLine is measured from the HOME goal line (0) to the AWAY goal line (100).
  // The away end zone is drawn on the left, like ESPN, so the home team drives right-to-left.
  const NOT_A_PLAY = /timeout|warning|^end |end of|coin toss/i;
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

  function parseDrive(sum) {
    const comp = sum.header?.competitions?.[0];
    const teams = {};
    (comp?.competitors || []).forEach((t) => {
      teams[t.homeAway] = { id: String(t.team?.id || t.id), abbr: t.team?.abbreviation || "", name: t.team?.name || t.team?.abbreviation || "", color: t.team?.color || "444444" };
    });
    if (!teams.home || !teams.away) return null;
    const drives = [...(sum.drives?.previous || [])];
    const cur = sum.drives?.current;
    if (cur && !drives.some((d) => d.id === cur.id)) drives.push(cur);
    for (let i = drives.length - 1; i >= 0; i--) {
      const plays = (drives[i].plays || []).filter((p) => p.start && p.end && !NOT_A_PLAY.test(p.type?.text || ""));
      if (plays.length) return { teams, play: describe(plays[plays.length - 1], teams), summary: drives[i].description || "" };
    }
    return { teams, play: null, summary: "" };
  }

  // Read a field spot out of the play text, e.g. "caught at SDSU45" or "INTERCEPTED by X at DEN 20"
  function textSpot(re, text, teams) {
    const m = re.exec(text);
    if (!m) return null;
    if (m[1] === teams.home.abbr) return +m[2];
    if (m[1] === teams.away.abbr) return 100 - +m[2];
    return null;
  }
  const CAUGHT = /caught at ([A-Z&-]+?)\s?(\d{1,2})\b/, PICKED = /(?:intercepted|INTERCEPTED) by .*? at ([A-Z&-]+?)\s?(\d{1,2})\b/;

  // Turn one ESPN play into: where it started, where it ended, and how to draw it
  function describe(p, teams) {
    const type = p.type?.text || "", text = p.text || "";
    const off = String(p.start.team?.id ?? ""), dir = off === teams.home.id ? 1 : -1;
    const goal = dir === 1 ? 100 : 0;
    const from = clamp(p.start.yardLine, 0, 100);
    let to = clamp(p.end.yardLine, 0, 100);
    const poss = String(p.end.team?.id ?? off);
    const yds = Math.abs(p.statYardage || 0), unit = (n) => `${n} yd${n === 1 ? "" : "s"}`;
    const td = /touchdown/i.test(type);
    let air = null, run = null, label = "";

    if (/penalty/i.test(type)) { run = [from, to]; label = "Penalty"; }
    else if (/field goal/i.test(type)) {
      air = [from, goal];
      const good = /good/i.test(type);
      label = good ? "Field goal good" : "Field goal no good";
      if (good) to = goal;
    } else if (/kickoff|punt/i.test(type) && td) {
      // Return touchdown: the feed doesn't say where the ball was caught, so only the pin is shown
    } else if (/kickoff|punt/i.test(type) && /touchback/i.test(text)) {
      air = [from, goal + dir * 4]; label = "Touchback";
    } else if (/kickoff|punt/i.test(type)) {
      const land = clamp(to + dir * yds, -8, 108); // statYardage is the return length on kicks
      air = [from, land];
      if (yds) { run = [land, to]; label = `${yds}-yd return`; } else label = /punt/i.test(type) ? "Punt" : "Kickoff";
    } else if (/incomplet/i.test(type)) label = "Incomplete";
    else if (/intercept/i.test(type)) {
      const at = textSpot(PICKED, text, teams);
      label = "Intercepted";
      if (at != null) { air = [from, at]; run = [at, to]; }
    }
    else if (/pass/i.test(type)) {
      let yac = p.yardsAfterCatch, spot = textSpot(CAUGHT, text, teams);
      if (yac == null && spot != null) yac = (to - spot) * dir;
      const at = yac > 0 ? to - dir * yac : to;
      air = [from, at];
      if (yac > 0) { run = [at, to]; label = `${yac} YAC`; } else label = unit(yds);
    } else if (/sack/i.test(type)) { run = [from, to]; label = "Sack"; }
    else if (/fumble/i.test(type)) { run = [from, to]; label = "Fumble"; }
    else { run = [from, to]; const n = (to - from) * dir; label = n < 0 ? `Loss of ${-n}` : n ? unit(n) : "No gain"; }
    if (td) label = "Touchdown";

    const e = p.end, pdir = poss === teams.home.id ? 1 : -1, live = e.down > 0;
    const first = live && e.distance > 0 ? e.yardLine + pdir * e.distance : null;
    return {
      id: p.id, text, before: p.start.down > 0 ? p.start.downDistanceText || "" : "", from, to, air, run, label, poss,
      down: live ? e.shortDownDistanceText || "" : p.scoringPlay ? "Score" : "",
      spot: live ? e.possessionText || "" : "",
      first: first > 0 && first < 100 ? first : null,
    };
  }

  // Field geometry: a flat strip in slight perspective, 400 units wide
  const F = { top: 58, bot: 96, l0: 22, r0: 378, l1: 6, r1: 394 };
  function pt(yardLine, t = 0.5) { // t: 0 = far sideline, 1 = near sideline
    const u = (110 - yardLine) / 120;
    const l = F.l0 + (F.l1 - F.l0) * t, r = F.r0 + (F.r1 - F.r0) * t;
    return [l + (r - l) * u, F.top + (F.bot - F.top) * t];
  }
  const xy = (y, t) => pt(y, t).map((n) => n.toFixed(1)).join(" ");
  const quad = (a, b, fill, extra = "") => `<path d="M${xy(a, 0)}L${xy(b, 0)}L${xy(b, 1)}L${xy(a, 1)}Z" fill="${fill}" ${extra}/>`;
  const hex = (c) => (/^[0-9a-f]{6}$/i.test(c) ? "#" + c : "#444");
  const ink = (c) => { const n = parseInt(hex(c).slice(1).padEnd(6, "4"), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150 ? "#111" : "#fff"; };

  function fieldSvg(d, g, isNew) {
    let s = "";
    for (let y = 0; y < 100; y += 10) s += quad(y, y + 10, (y / 10) % 2 ? "#2f8f45" : "#277a3a");
    [["home", 0, -10], ["away", 100, 110]].forEach(([side, a, b]) => {
      const t = d.teams[side];
      s += quad(a, b, hex(t.color), 'stroke="rgba(255,255,255,.35)" stroke-width=".6"');
      const [x, y] = pt((a + b) / 2), size = Math.min(8.5, 52 / Math.max(4, t.name.length));
      s += `<text class="ez" transform="translate(${x.toFixed(1)} ${y}) skewX(${side === "home" ? 20 : -20}) rotate(${side === "home" ? 90 : -90})" font-size="${size.toFixed(1)}" fill="${ink(t.color)}">${esc(t.name.toUpperCase())}</text>`;
    });
    for (let y = 0; y <= 100; y += 10) s += `<path d="M${xy(y, 0)}L${xy(y, 1)}" stroke="#fff" stroke-opacity="${y % 100 ? ".3" : ".9"}" stroke-width="${y % 100 ? ".7" : "1.6"}"/>`;
    s += `<path d="M${F.l1} ${F.bot}H${F.r1}V${F.bot + 4}H${F.l1}Z" fill="#174d25"/>`;
    // Goalposts
    [[14, 1], [386, -1]].forEach(([x, k]) => { s += `<path d="M${x} 77v-11M${x - 4 * k} 69V40M${x + 4 * k} 63V34M${x - 4 * k} 69L${x + 4 * k} 63" stroke="#ffd83d" stroke-width="1.8" fill="none" stroke-linecap="round"/>`; });
    // Yard numbers
    for (let y = 10; y < 100; y += 10) s += `<text class="yd" x="${pt(y, 1)[0].toFixed(1)}" y="114">${y > 50 ? 100 - y : y}</text>`;
    s += `<text class="yd tm" x="${pt(105, 1)[0].toFixed(1)}" y="114">${esc(d.teams.away.abbr)}</text><text class="yd tm" x="${pt(-5, 1)[0].toFixed(1)}" y="114">${esc(d.teams.home.abbr)}</text>`;

    const p = d.play;
    if (p) {
      if (p.first != null) s += `<path d="M${xy(p.first, 0)}L${xy(p.first, 1)}" stroke="#ffd400" stroke-width="2.4"/>`;
      const T = 0.62;
      let m = "";
      if (p.air) {
        const [x1, y1] = pt(p.air[0], T), [x2, y2] = pt(p.air[1], T);
        const lift = clamp(Math.abs(x2 - x1) * 0.55, 10, 46);
        m += `<path d="M${x1} ${y1}Q${(x1 + x2) / 2} ${y1 - lift} ${x2} ${y2}" class="move" stroke-dasharray="1.2 4" ${p.run ? "" : 'marker-end="url(#ah)"'}/>`;
      }
      if (p.run && Math.abs(p.run[0] - p.run[1]) >= 1) {
        const [x1, y1] = pt(p.run[0], T), [x2] = pt(p.run[1], T);
        m += `<path d="M${x1} ${y1}H${x2}" class="move" ${p.air ? 'stroke-dasharray="1.2 4"' : ""} marker-end="url(#ah)"/>`;
      }
      const [sx, sy] = pt(p.from, T);
      if (p.air || p.run) m += `<circle cx="${sx}" cy="${sy}" r="3" fill="#fff"/>`;
      // Team pin at the current spot
      const [bx, by] = pt(p.to, T), team = p.poss === g.home.id ? g.home : g.away;
      m += `<g transform="translate(${bx.toFixed(1)} ${(by - 3).toFixed(1)})"><path d="M0 0C-4 -9 -16 -14 -16 -27A16 16 0 1 1 16 -27C16 -14 4 -9 0 0Z" fill="#f4f4f4" stroke="rgba(0,0,0,.45)"/><image href="${esc(team.logo)}" x="-11.5" y="-38.5" width="23" height="23"/></g>`;
      s += `<g class="${isNew ? "fresh" : ""}">${m}</g>`;
    }
    const alt = p ? `Field: ${p.down} ${p.spot ? "at " + p.spot : ""}. ${p.label}` : "Football field";
    return `<svg class="field" viewBox="0 0 400 120" role="img" aria-label="${esc(alt)}"><defs><marker id="ah" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path d="M0 0L10 5L0 10Z" fill="#fff"/></marker></defs>${s}</svg>`;
  }

  let drawn = "";
  function driveChart(g) {
    const d = drive.id === g.id ? drive.data : null;
    if (!d) return "";
    const p = d.play, isNew = !!p && drawn !== p.id;
    if (p) drawn = p.id;
    const short = d.summary.split(", ").slice(0, 2).join(", ").replace(/yards?/, (w) => (w === "yard" ? "yd" : "yds"));
    const cell = (k, v) => `<div><dt>${k}</dt><dd>${esc(v || "–")}</dd></div>`;
    return `<section class="drive">
      <dl class="facts">${cell("Down", p?.down)}${cell("Ball on", p?.spot)}${cell("Drive", short)}</dl>
      ${fieldSvg(d, g, isNew)}
      ${p ? `<p class="lp"><b>${esc(p.label)}</b>${p.before ? ` · ${esc(p.before)}` : ""}</p><p class="last lpt">${esc(p.text.trim())}</p>` : ""}
    </section>`;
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
      const lg = league;
      const json = await getJSON(LEAGUES[lg].path + LEAGUES[lg].board);
      if (lg !== league) return; // user switched leagues mid-request
      data = json;
      render();
      loadDrive();
      $("#updated").textContent = `Updated ${new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" })}`;
    } catch (e) {
      $("#updated").textContent = "Couldn't reach scores, retrying";
      if (!data) gamesEl.innerHTML = `<div class="empty">Couldn't load scores. Check your connection. If you use a VPN, try a different server or allow espn.com.</div>`;
    } finally {
      setTimeout(() => $("#refresh").classList.remove("spin"), 600);
      schedule();
    }
  }

  // Fetch the play-by-play for the live game on screen, then redraw
  async function loadDrive() {
    const ev = data?.events?.find((e) => e.id === current), lg = league;
    if (!ev || ev.competitions[0].status.type.state !== "in") return;
    const id = ev.id;
    try {
      const d = parseDrive(await getJSON(`${LEAGUES[lg].path}summary?event=${id}`));
      if (id !== current || lg !== league) return;
      drive = { id, data: d };
    } catch { // keep showing scores without the chart
      if (id !== current) return;
      drive = { id: "", data: null };
    }
    render();
  }

  function schedule() {
    clearTimeout(timer);
    const anyLive = data?.events?.some((e) => e.competitions[0].status.type.state === "in");
    timer = setTimeout(load, anyLive ? LIVE_MS : IDLE_MS);
  }

  pickEl.addEventListener("change", () => {
    current = pickEl.value; manual = true; store.setItem(gameKey(), current); render(); loadDrive();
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

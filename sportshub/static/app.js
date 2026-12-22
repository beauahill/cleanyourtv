/* Sports Hub TV page. Vanilla JS, no build step.
   Input model: a TV remote. Arrow keys move a single focus ring between tabs, game cards, the dock
   and the overlay; Enter activates; Back/Escape closes the overlay. Nothing depends on a mouse. */
(function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };

  const state = {
    config: null,
    today: null,
    myteams: null,
    news: null,
    fantasy: null,
    tab: "all",            // "all" or a league key
    focus: null,           // focused element
    lastFocusByZone: {},   // zone -> element id, to restore focus after re-render
    overlayOpen: false,
    overlayGame: null,
    lastKeyAt: Date.now(),
    version: null,
    mode: null,
    directReady: false,
    latestToday: null,
    timers: {},
    gm: { active: false, league: null, id: null, enteredAt: 0, finalAt: 0, details: null, lastRotate: 0, lastPlayId: null },
    scores: {},            // "league:id" -> {away, home} for score-change detection
  };

  // ------------------------------------------------------------------ themes
  // Pick one with  "theme": {"preset": "wyo-bills"}  in config.json; any key below can be overridden
  // next to "preset" (e.g. "accent": "#ff0000"). Colours are the teams' official hex values.
  const LOGO = (sport, id) => "https://a.espncdn.com/i/teamlogos/" + sport + "/500/" + id + ".png";
  const THEMES = {
    "default": {},
    "wyoming": {
      accent: "#ffc425", accent2: "#492f24", accent2Fg: "#ffc425", live: "#ff3b3b", liveText: "#ff8a8a",
      bg: "#0b0908", panel: "#17120f", panel2: "#211a15", line: "#302620", title: "#ffc425",
      logos: [LOGO("ncaa", "2751")],
    },
    "bills": {
      accent: "#c60c30", accent2: "#00338d", accent2Fg: "#ffffff", live: "#c60c30", liveText: "#ff6b7f",
      bg: "#05081a", panel: "#0d1330", panel2: "#141d47", line: "#20306a", title: "#ffffff",
      logos: [LOGO("nfl", "buf")],
    },
    "wyo-bills": {
      // Wyoming brown and gold carry the surfaces; Bills blue and red are the highlights.
      accent: "#ffc425", accent2: "#00338d", accent2Fg: "#ffffff", live: "#c60c30", liveText: "#ff6b7f",
      bg: "#0e0b09", panel: "#1a1411", panel2: "#241b16", line: "#3a2c23", title: "#ffc425",
      muted: "#a3978b", dim: "#6f6259",
      gradient: "radial-gradient(ellipse at 0% 0%, rgba(255, 196, 37, 0.14), transparent 50%), radial-gradient(ellipse at 20% 100%, rgba(73, 47, 36, 0.55), transparent 55%), radial-gradient(ellipse at 100% 100%, rgba(0, 51, 141, 0.30), transparent 45%)",
      logos: [LOGO("ncaa", "2751"), LOGO("nfl", "buf")],
    },
  };

  function hexToRgb(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || "");
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255].join(", ");
  }

  function applyTheme(cfg) {
    const t = Object.assign({}, THEMES[(cfg && cfg.preset) || "default"] || {}, cfg || {});
    const root = document.documentElement.style;
    const map = { accent: "--accent", accent2: "--accent-2", accent2Fg: "--accent-2-fg", live: "--live",
      liveText: "--live-text", bg: "--bg", panel: "--panel", panel2: "--panel-2", line: "--line",
      title: "--title-color", text: "--text", muted: "--muted", dim: "--dim", gradient: "--bg-gradient" };
    Object.keys(map).forEach((k) => { if (t[k]) root.setProperty(map[k], t[k]); });
    const rgb = hexToRgb(t.accent);
    if (rgb) root.setProperty("--accent-rgb", rgb);
    applyTitleFont(t.titleFont);
    const left = $("#title-logos-left"), right = $("#title-logos-right"), logos = t.logos || [];
    if (left && right && !left.children.length && !right.children.length) {
      const half = Math.ceil(logos.length / 2);
      logos.forEach((src, i) => {
        if (!src) return;
        const img = el("img");
        img.src = src; img.alt = "";
        img.onerror = () => img.remove();
        (i < half ? left : right).appendChild(img);
      });
    }
  }

  // Custom title font: "titleFont": {"file": "fonts/custom/wyoming.ttf", "size": "2.6rem",
  // "letterSpacing": "0.1em", "weight": 400, "callouts": true}. Fonts you add yourself go under
  // static/fonts/custom/ which is git-ignored.
  function applyTitleFont(tf) {
    const root = document.documentElement.style;
    const old = document.getElementById("title-font-face");
    if (old) old.remove();
    if (!tf || !tf.file) {
      ["--title-font", "--title-size", "--title-spacing", "--title-weight", "--callout-font"].forEach((v) => root.removeProperty(v));
      return;
    }
    const style = el("style");
    style.id = "title-font-face";
    style.textContent = '@font-face { font-family: "HubTitle"; src: url("' + fileUrl(tf.file.replace(/"/g, "")) + '"); font-display: swap; }';
    document.head.appendChild(style);
    root.setProperty("--title-font", '"HubTitle", "Outfit", sans-serif');
    if (tf.size) root.setProperty("--title-size", tf.size);
    if (tf.letterSpacing != null) root.setProperty("--title-spacing", tf.letterSpacing);
    if (tf.weight != null) root.setProperty("--title-weight", String(tf.weight));
    if (tf.callouts !== false) root.setProperty("--callout-font", '"HubTitle", "Outfit", sans-serif');
  }

  // ------------------------------------------------------------------ broadcast delay
  // scoreDelaySeconds holds every fetched snapshot back so what is on screen matches the TV feed,
  // which runs behind ESPN's data. Each feed keeps a queue of (fetched-at, data) and renders the
  // newest entry that is old enough; a 1-second ticker promotes entries as they come due.
  function scoreDelayMs() { return Math.max(0, Number((state.config && state.config.scoreDelaySeconds) || 0)) * 1000; }
  const delayQueues = {};
  function delayed(key, data, render) {
    const q = delayQueues[key] || (delayQueues[key] = { items: [], render: null, seeded: false });
    q.render = render;
    if (!q.seeded) {
      // first snapshot after a (re)load renders at once: a blank screen for the length of the
      // delay is worse than one glimpse of the current score; everything after it is held back
      q.seeded = true;
      render(data);
      return;
    }
    q.items.push({ at: Date.now(), data: data });
    pumpDelayQueue(key);
  }
  function pumpDelayQueue(key) {
    const q = delayQueues[key];
    if (!q) return;
    const due = Date.now() - scoreDelayMs();
    let pick = -1;
    for (let i = q.items.length - 1; i >= 0; i--) { if (q.items[i].at <= due) { pick = i; break; } }
    if (pick < 0) return;
    const item = q.items[pick];
    q.items = q.items.slice(pick + 1);
    q.render(item.data);
  }
  setInterval(() => Object.keys(delayQueues).forEach(pumpDelayQueue), 1000);

  // ------------------------------------------------------------------ data
  // Two ways to get data: "server" (the Python server at /api/...) or "direct" (stick-only: the
  // page talks to ESPN itself through direct.js). Direct is used when the page is loaded from the
  // kiosk's bundled assets (file://), when the kiosk says so, or with ?mode=direct.
  function isDirect() {
    if (state.mode) return state.mode === "direct";
    const q = new URLSearchParams(location.search).get("mode");
    if (q === "direct" || q === "server") state.mode = q;
    else if (window.SportsHub && typeof window.SportsHub.mode === "function") state.mode = window.SportsHub.mode() === "direct" ? "direct" : "server";
    else state.mode = location.protocol === "file:" ? "direct" : "server";
    return state.mode === "direct";
  }

  // Where user files (media clips, custom fonts, icons) live. Server mode: next to the page.
  // Direct mode: the kiosk's files folder (pushed with adb) or, in a plain browser, nothing.
  function fileUrl(rel) {
    if (!rel || /^(https?:|data:|file:|blob:)/.test(rel)) return rel;
    if (isDirect() && window.SportsHub && typeof window.SportsHub.filesUrl === "function") return window.SportsHub.filesUrl().replace(/\/?$/, "/") + rel;
    return rel;
  }

  async function getJSON(url) {
    if (isDirect()) {
      if (!state.directReady) await initDirect();
      return window.SportsHubDirect.call(url);
    }
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(url + " -> " + r.status);
    return r.json();
  }

  // Direct-mode config: defaults, then config.json bundled with the page, then the user's own
  // config (kiosk file via the bridge, or localStorage in a browser). Same layering as the server.
  async function initDirect() {
    const configs = [];
    try { const r = await fetch("config.json", { cache: "no-store" }); if (r.ok) configs.push(await r.json()); } catch (e) { /* no bundled config */ }
    let user = null;
    try {
      if (window.SportsHub && typeof window.SportsHub.readConfig === "function") { const t = window.SportsHub.readConfig(); if (t) user = JSON.parse(t); }
      else { const t = localStorage.getItem("sportshub.config"); if (t) user = JSON.parse(t); }
    } catch (e) { toast("config.json on the stick is not valid JSON: " + e.message); }
    if (user) configs.push(user);
    window.SportsHubDirect.init({ configs: configs });
    window.SportsHubDirect.setUserConfig(user || {});
    state.directReady = true;
  }

  async function loadConfig() {
    state.config = await getJSON("/api/config");
    $("#title").textContent = state.config.title || "Sports Hub";
    document.title = state.config.title || "Sports Hub";
    // TVs that overscan crop the edges: "safeAreaRem": 4 (default 2.5) insets the whole page more
    if (state.config.safeAreaRem != null) document.documentElement.style.setProperty("--safe", Number(state.config.safeAreaRem) + "rem");
    applyTheme(state.config.theme);
    renderDock();
  }

  async function loadToday() {
    try {
      const fresh = await getJSON("/api/today");
      setStale(fresh.leagues.some((l) => l.stale));
      $("#updated").textContent = "updated " + fmtTime(new Date());
      $("#delay-pill").classList.toggle("hidden", !scoreDelayMs());
      $("#delay-secs").textContent = Math.round(scoreDelayMs() / 1000);
      maybeReloadForNewVersion(fresh.version);
      state.latestToday = fresh; // undelayed copy: drives the poll cadence, never rendered
      delayed("today", fresh, applyToday);
    } catch (e) {
      setStale(true);
      if (!state.today) { state.today = { leagues: [], liveCount: 0 }; renderTabs(); renderGames(); }
    }
    scheduleToday();
  }

  function applyToday(data) {
    state.today = data;
    detectScoreChanges();
    renderTabs();
    renderGames();
    if (state.gm.active) renderGameMode();
  }

  // The kiosk never reloads the page on its own, so when the server reports a new static version
  // (any file under static/ changed) the page reloads itself; the delay queues restart empty.
  function maybeReloadForNewVersion(v) {
    if (!v || isDirect()) return;
    if (!state.version) { state.version = v; return; }
    if (v !== state.version && !state.gm.active && !state.overlayOpen) location.reload();
  }

  async function loadMyTeams() {
    try { delayed("myteams", await getJSON("/api/myteams"), (d) => { state.myteams = d; renderMyTeams(); }); } catch (e) { /* keep old */ }
  }

  async function loadNews() {
    try { state.news = await getJSON("/api/news"); } catch (e) { /* keep old */ }
    renderNews();
  }

  async function loadFantasy() {
    if (!state.config || !state.config.fantasy || !state.config.fantasy.enabled) return;
    const hadTab = !!state.fantasy;
    try { state.fantasy = await getJSON("/api/fantasy"); } catch (e) { /* keep old */ }
    if (!hadTab) renderTabs();
    if (state.tab === "fantasy") renderGames();
  }

  function scheduleToday() {
    clearTimeout(state.timers.today);
    const r = (state.config && state.config.refresh) || {};
    const latest = state.latestToday || state.today;
    const live = latest && latest.liveCount > 0;
    let secs = live ? (r.liveSeconds || 30) : (r.idleSeconds || 300);
    if (scoreDelayMs() && live) secs = Math.min(secs, 15); // finer steps so the delayed feed stays smooth
    if (state.gm.active) secs = Math.min(secs, gmCfg().refreshSeconds || 15);
    state.timers.today = setTimeout(loadToday, secs * 1000);
  }

  function setStale(stale) {
    $("#stale-pill").classList.toggle("hidden", !stale);
  }

  // ------------------------------------------------------------------ helpers
  // All times are shown in the configured timezone (config.json), not the browser's, so the
  // page reads right even if the stick's clock settings are off.
  function tz() { return (state.config && state.config.timezone) || undefined; }
  function fmtTime(d) {
    try { return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz() }); }
    catch (e) { return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }); }
  }
  function fmtDate(d) {
    try { return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz() }); }
    catch (e) { return d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" }); }
  }
  function dayKey(d) {
    try { return d.toLocaleDateString("en-US", { timeZone: tz() }); } catch (e) { return d.toDateString(); }
  }

  function tickClock() {
    const now = new Date();
    $("#clock-time").textContent = fmtTime(now);
    $("#clock-date").textContent = fmtDate(now);
  }

  function logo(team, cls) {
    const wrap = el("span");
    if (team.logo) {
      const img = el("img", cls || "logo");
      img.alt = "";
      img.src = team.logo;
      img.onerror = () => { img.replaceWith(logoFallback(team, cls)); };
      return img;
    }
    return logoFallback(team, cls);
  }

  function logoFallback(team, cls) {
    const f = el("span", (cls || "logo") + " logo-fallback", (team.abbr || "?").slice(0, 3));
    f.style.background = "#" + (team.color || "334");
    return f;
  }

  function allGames() {
    const out = [];
    (state.today ? state.today.leagues : []).forEach((l) => l.games.forEach((g) => out.push(g)));
    return out;
  }

  const ORDER = { in: 0, pre: 1, post: 2 };
  // The order of "favorites" in config.json is a priority list: Wyoming before the Bills before the
  // Avs, etc. favRank() is the best (lowest) index of either team, 999 for a non-favourite.
  function favRank(g) {
    const favs = (state.config && state.config.favorites) || [];
    let best = 999;
    favs.forEach((f, i) => {
      if (f.league !== g.league) return;
      const t = (f.team || "").toLowerCase();
      if ([g.home.abbr, g.away.abbr, g.home.id, g.away.id].some((x) => String(x || "").toLowerCase() === t)) best = Math.min(best, i);
    });
    return best;
  }
  function sortGames(games) {
    return games.slice().sort((a, b) =>
      favRank(a) - favRank(b) ||
      (ORDER[a.state] - ORDER[b.state]) ||
      (a.start || "").localeCompare(b.start || ""));
  }

  // ------------------------------------------------------------------ render: tabs
  function renderTabs() {
    const tabs = $("#tabs");
    const leagues = state.today ? state.today.leagues : [];
    const withGames = leagues.filter((l) => l.games.length);
    const items = [{ key: "all", label: "Today", count: allGames().length, live: (state.today && state.today.liveCount) || 0 }]
      .concat(withGames.map((l) => ({ key: l.league, label: l.label, count: l.games.length, live: l.games.filter((g) => g.state === "in").length })));
    if (state.fantasy && state.fantasy.enabled !== false && state.config && state.config.fantasy && state.config.fantasy.enabled) {
      items.push({ key: "fantasy", label: (state.config.fantasy.title || "Fantasy").replace(/ ·.*$/, ""), count: "", live: 0 });
    }
    if (state.tab !== "all" && !items.some((t) => t.key === state.tab)) state.tab = "all";
    const prevTabId = state.focus && state.focus.dataset.focusable === "tab" ? state.focus.id : null;
    tabs.innerHTML = "";
    items.forEach((t) => {
      const b = el("button", "tab" + (t.key === state.tab ? " active" : ""));
      b.dataset.focusable = "tab";
      b.dataset.tab = t.key;
      b.id = "tab-" + t.key;
      b.appendChild(el("span", null, t.label));
      if (t.count !== "") b.appendChild(el("span", "count", String(t.count)));
      if (t.live) b.appendChild(el("span", "live-dot"));
      b.onclick = () => selectTab(t.key);
      tabs.appendChild(b);
    });
    if (!state.focus) focusEl($("#tab-all"));
    else if (prevTabId) focusEl(document.getElementById(prevTabId) || $("#tab-all"), true);
    $("#live-pill").classList.toggle("hidden", !(state.today && state.today.liveCount));
    $("#live-count").textContent = (state.today && state.today.liveCount) || 0;
  }

  function selectTab(key) {
    state.tab = key;
    renderTabs();
    renderGames();
    $("#games").scrollTop = 0;
    focusEl($("#tab-" + key));
  }

  // ------------------------------------------------------------------ render: games
  function renderGames() {
    const root = $("#games");
    const prevFocusId = state.focus && state.focus.dataset.focusable === "card" ? state.focus.id : null;
    root.innerHTML = "";
    root.classList.toggle("fantasy-page", state.tab === "fantasy");
    if (state.tab === "fantasy") { renderFantasyPage(root); if (prevFocusId) focusEl($("#tab-fantasy"), true); return; }
    const leagues = state.today ? state.today.leagues : [];
    let groups;
    if (state.tab === "all") {
      groups = [{ label: null, games: sortGames(allGames()) }];
    } else {
      const l = leagues.find((x) => x.league === state.tab);
      groups = [{ label: null, games: l ? sortGames(l.games) : [] }];
    }
    if (!groups[0].games.length) {
      const allFailed = leagues.length && leagues.every((l) => l.error);
      root.appendChild(el("div", "games-empty", !leagues.length ? "Loading…" : allFailed ? "Can't reach ESPN right now" : "No games today"));
      return;
    }
    groups.forEach((g) => {
      if (g.label) root.appendChild(el("div", "league-head", g.label));
      g.games.forEach((game) => root.appendChild(renderCard(game)));
    });
    if (prevFocusId) {
      const again = document.getElementById(prevFocusId);
      if (again) focusEl(again, true);
      else focusEl(root.querySelector("[data-focusable]"));
    }
  }

  function renderCard(g) {
    const card = el("div", "card " + g.state + (g.favorite ? " fav" : ""));
    card.id = "game-" + g.league + "-" + g.id;
    card.dataset.focusable = "card";
    card.dataset.league = g.league;
    card.dataset.id = g.id;
    card.tabIndex = -1;

    const status = el("div", "card-status");
    const st = el("span", "state");
    if (g.state === "in") st.appendChild(el("span", "dot"));
    st.appendChild(el("span", null, g.detail || ""));
    status.appendChild(st);
    const right = el("span", "bcast", state.tab === "all" ? [g.leagueLabel, g.broadcast].filter(Boolean).join(" · ") : (g.broadcast || ""));
    status.appendChild(right);
    card.appendChild(status);

    card.appendChild(renderTeamRow(g, g.away, "away"));
    card.appendChild(renderTeamRow(g, g.home, "home"));

    const foot = el("div", "card-foot");
    if (g.state === "in" && g.situation) {
      if (g.sport === "baseball" && g.situation.bases_detail) {
        const b = el("span", "bases");
        const d = g.situation.bases_detail;
        // diamond: second (top), third (left), first (right), empty (bottom)
        [["second", d.second], ["first", d.first], ["third", d.third], ["empty", false]].forEach(([k, on]) => {
          const i = el("i", k === "empty" ? "empty" : (on ? "on" : ""));
          b.appendChild(i);
        });
        foot.appendChild(b);
        foot.appendChild(el("span", null, g.situation.text || ""));
      } else {
        if (g.situation.redZone) foot.classList.add("redzone");
        foot.appendChild(el("span", null, g.situation.text || g.situation.lastPlay || ""));
      }
      if (g.sport === "football" && g.situation.yardsToGo != null) {
        const strip = renderField(g, { slim: true });
        strip.classList.add("strip");
        card.appendChild(foot); card.appendChild(strip);
        card.onclick = () => openGame(g);
        return card;
      }
    } else if (g.state === "pre") {
      const bits = [];
      if (g.odds && state.config && state.config.showOdds !== false) {
        if (g.odds.details) bits.push(g.odds.details);
        if (g.odds.overUnder) bits.push("O/U " + g.odds.overUnder);
      }
      if (!bits.length && g.venue) bits.push(g.venue);
      foot.appendChild(el("span", null, bits.join("  ·  ")));
    } else {
      foot.appendChild(el("span", null, g.headline || g.notes || g.venue || ""));
    }
    card.appendChild(foot);
    card.onclick = () => openGame(g);
    return card;
  }

  function renderTeamRow(g, t, side) {
    const row = el("div", "team");
    if (g.state === "post" && !t.winner && g.home.score !== g.away.score) row.classList.add("loser");
    row.appendChild(logo(t));
    const name = el("span", "tname");
    if (t.rank) name.appendChild(el("span", "rank", String(t.rank)));
    name.appendChild(el("span", null, t.short || t.name || t.abbr));
    if (t.record) name.appendChild(el("span", "rec", t.record));
    if (g.state === "in" && g.situation && g.situation.possession === side) name.appendChild(el("span", "poss", "●"));
    row.appendChild(name);
    const score = el("span", "score", g.state === "pre" ? "" : (t.score != null ? String(t.score) : ""));
    row.appendChild(score);
    return row;
  }

  // ------------------------------------------------------------------ render: rail
  // All favourite logos flanking the title, deduped by logo so Wyoming (cfb + ncaam) shows once.
  function renderTitleLogos(teams) {
    const left = $("#title-logos-left"), right = $("#title-logos-right");
    if (!left || !right) return;
    const seen = new Set(), logos = [];
    (teams || []).forEach((t) => {
      if (!t || !t.logo || seen.has(t.logo)) return;
      seen.add(t.logo); logos.push(t);
    });
    if (!logos.length) return;
    const max = Number((state.config && state.config.titleLogosMax) || 6);
    logos.splice(max);
    left.innerHTML = ""; right.innerHTML = "";
    document.querySelector(".title-wrap").classList.toggle("many", logos.length > 4);
    const half = Math.ceil(logos.length / 2);
    logos.forEach((t, i) => {
      const img = el("img");
      img.src = t.logo; img.alt = t.short || t.abbr || "";
      img.onerror = () => img.remove();
      (i < half ? left : right).appendChild(img);
    });
  }

  function renderMyTeams() {
    const root = $("#myteams");
    root.innerHTML = "";
    const teams = (state.myteams && state.myteams.teams) || [];
    renderTitleLogos(teams);
    root.classList.toggle("dense", teams.length > 4);
    if (!teams.length) {
      root.appendChild(el("div", "myteam-empty", state.config && state.config.favorites && state.config.favorites.length ? "…" : "Add favourites in config.json"));
      return;
    }
    teams.forEach((t) => {
      const row = el("div", "myteam");
      row.appendChild(logo(t));
      const col = el("div");
      const l1 = el("div", "line1");
      l1.appendChild(el("span", null, t.short || t.name));
      l1.appendChild(el("span", "rec", t.record || ""));
      col.appendChild(l1);
      const l2 = el("div", "line2");
      const n = t.next;
      if (n) {
        const isHome = n.home.abbr === t.abbr;
        const opp = isHome ? n.away : n.home;
        const vs = (isHome ? "vs " : "@ ") + (opp.abbr || opp.short);
        if (n.state === "in") {
          const live = el("span", "live", "LIVE ");
          l2.appendChild(live);
          l2.appendChild(document.createTextNode(vs + "  " + n.away.score + "-" + n.home.score + "  " + n.detail));
        } else if (n.state === "pre") {
          l2.textContent = vs + "  " + whenLabel(n.startLocal) + (n.broadcast ? "  " + n.broadcast : "");
        } else {
          const won = (isHome ? n.home : n.away).winner;
          l2.textContent = (won ? "W " : "L ") + n.away.score + "-" + n.home.score + " " + vs + (t.standing ? "  ·  " + t.standing : "");
        }
      } else {
        l2.textContent = t.standing || "";
      }
      col.appendChild(l2);
      row.appendChild(col);
      root.appendChild(row);
    });
  }

  function whenLabel(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    const now = new Date();
    const tomorrow = new Date(now.getTime() + 24 * 3600 * 1000);
    if (dayKey(d) === dayKey(now)) return "Today " + fmtTime(d);
    if (dayKey(d) === dayKey(tomorrow)) return "Tomorrow " + fmtTime(d);
    let wd; try { wd = d.toLocaleDateString("en-US", { weekday: "short", timeZone: tz() }); } catch (e) { wd = d.toLocaleDateString("en-US", { weekday: "short" }); }
    return wd + " " + fmtTime(d);
  }

  function renderNews() {
    const root = $("#news");
    root.innerHTML = "";
    const arts = (state.news && state.news.articles) || [];
    arts.slice(0, 8).forEach((a) => {
      const li = el("li");
      li.appendChild(el("span", "lg", a.league || ""));
      li.appendChild(el("span", null, a.headline || ""));
      root.appendChild(li);
    });
  }

  function liveProTeams() {
    // NFL pro-team abbreviations whose game is in progress right now, for the live dot on players
    const out = {};
    allGames().forEach((g) => { if (g.league === "nfl" && g.state === "in") { out[g.home.abbr] = g; out[g.away.abbr] = g; } });
    return out;
  }

  function renderFantasyPage(root) {
    const f = state.fantasy;
    const wrap = el("div", "fx");
    if (!f || f.enabled === false) { wrap.appendChild(el("div", "games-empty", "Fantasy is loading…")); root.appendChild(wrap); return; }
    const m = f.matchup;
    if (!m) {
      // generic producer: rows and lines, big
      const box = el("div", "fx-simple");
      (f.rows || []).forEach((r) => {
        const row = el("div", "frow");
        row.appendChild(el("span", "lbl", r.label || ""));
        row.appendChild(el("span", "val", r.value != null ? String(r.value) : ""));
        if (r.sub) row.appendChild(el("span", "sub", r.sub));
        box.appendChild(row);
      });
      (f.lines || []).forEach((t) => box.appendChild(el("div", "fline", t)));
      if (!box.children.length) box.appendChild(el("div", "fline", f.title || "No fantasy data"));
      wrap.appendChild(box);
      root.appendChild(wrap);
      return;
    }
    const live = liveProTeams();
    const head = el("div", "fx-head");
    const mkTeam = (t, right) => {
      const box = el("div", "fx-team" + (right ? " right" : ""));
      box.appendChild(el("div", "nm", t.name));
      box.appendChild(el("div", "rec", t.record || ""));
      box.appendChild(el("div", "pts", (t.points != null ? t.points : 0).toFixed(1)));
      box.appendChild(el("div", "proj", "proj " + (t.proj != null ? t.proj.toFixed(1) : "–")));
      return box;
    };
    const me = mkTeam(m.me, false);
    const opp = m.opp ? mkTeam(m.opp, true) : el("div", "fx-team right");
    if (m.opp && m.me.points !== m.opp.points) (m.me.points > m.opp.points ? me : opp).classList.add("lead");
    head.appendChild(me);
    const vs = el("div", "fx-vs", m.opp ? "VS" : "BYE");
    vs.appendChild(el("span", "wk", "Week " + (m.week || "")));
    head.appendChild(vs);
    head.appendChild(opp);
    wrap.appendChild(head);

    const rosters = el("div", "fx-rosters");
    const mkRoster = (t) => {
      const box = el("div", "fx-roster");
      const r = t.roster || [];
      box.appendChild(el("h3", null, "Starters"));
      r.filter((p) => !p.bench).forEach((p) => box.appendChild(mkRow(p)));
      const bench = r.filter((p) => p.bench);
      if (bench.length) {
        box.appendChild(el("h3", null, "Bench"));
        bench.forEach((p) => box.appendChild(mkRow(p)));
      }
      return box;
    };
    const mkRow = (p) => {
      const row = el("div", "fx-row" + (p.bench ? " bench" : ""));
      row.appendChild(el("span", "slot", p.slot || ""));
      const name = el("span", "name");
      name.appendChild(el("span", null, p.name || ""));
      if (p.status) name.appendChild(el("span", "st" + (p.status === "Q" ? " q" : ""), p.status));
      if (p.team && live[p.team]) name.appendChild(el("span", "ld"));
      row.appendChild(name);
      row.appendChild(el("span", "pro", p.team || ""));
      row.appendChild(el("span", "pts", p.points != null ? p.points.toFixed(1) : "–"));
      row.appendChild(el("span", "pj", p.proj != null ? p.proj.toFixed(1) : ""));
      return row;
    };
    rosters.appendChild(mkRoster(m.me));
    if (m.opp) rosters.appendChild(mkRoster(m.opp));
    wrap.appendChild(rosters);
    if (f.lines && f.lines.length) wrap.appendChild(el("div", "fx-simple fline", f.lines.join("   ·   ")));
    root.appendChild(wrap);
  }

  // ------------------------------------------------------------------ render: dock
  function renderDock() {
    const dock = $("#dock");
    dock.innerHTML = "";
    let apps = (state.config && state.config.apps) || [];
    if (!apps.length && window.SportsHub && typeof window.SportsHub.apps === "function") {
      // no dock configured: the kiosk app can tell us what is installed on the stick
      try { apps = JSON.parse(window.SportsHub.apps()) || []; } catch (e) { apps = []; }
      state.config.apps = apps;
    }
    if (hasTakeover()) apps = apps.concat([{ label: "NYE", builtin: "takeover", color: "#b8860b" }]);
    apps = apps.concat([{ label: "Hub Settings", builtin: "settings", color: "#3a2c23" }]);
    dock.classList.remove("hidden");
    if (state.config && state.config.dockPosition === "top") $("#app").classList.add("dock-top");
    apps.forEach((a, i) => {
      const t = el("div", "app-tile");
      t.id = "app-" + i;
      t.dataset.focusable = "app";
      t.dataset.package = a.package || "";
      t.dataset.url = a.url || "";
      t.dataset.builtin = a.builtin || "";
      const mono = el("span", "mono", a.builtin === "settings" ? "⚙" : a.builtin === "takeover" ? "★" : initials(a.label));
      mono.style.background = a.color || hashColor(a.label);
      t.appendChild(mono);
      // artwork: explicit "icon" URL in config, else the kiosk's copy of the app's TV banner,
      // else static/icons/<package>.png if you put one there, else the initials above
      const src = a.builtin ? "" : (a.icon || bridgeIcon(a.package) || (a.package ? fileUrl("icons/" + a.package + ".png") : ""));
      if (src) {
        const img = el("img", "art");
        img.alt = "";
        img.onload = () => t.classList.add("has-art");
        img.onerror = () => img.remove();
        img.src = src;
        t.insertBefore(img, mono);
      }
      t.appendChild(el("span", null, a.label));
      t.onclick = () => launchApp(a);
      dock.appendChild(t);
    });
  }

  // sportshub://takeover (the kiosk app's TakeoverActivity): the last page shown stays in the dock for a week
  function hasTakeover() { return !!(window.SportsHub && typeof window.SportsHub.hasTakeover === "function" && window.SportsHub.hasTakeover()); }
  function takeoverShowing() { return !!(window.SportsHub && typeof window.SportsHub.takeoverShowing === "function" && window.SportsHub.takeoverShowing()); }

  const iconCache = {};
  function bridgeIcon(pkg) {
    if (!pkg || !window.SportsHub || typeof window.SportsHub.icon !== "function") return "";
    if (!(pkg in iconCache)) {
      try { iconCache[pkg] = window.SportsHub.icon(pkg) || ""; } catch (e) { iconCache[pkg] = ""; }
    }
    return iconCache[pkg];
  }

  function initials(s) {
    const w = (s || "").split(/\s+/).filter(Boolean);
    return (w.length > 1 ? w[0][0] + w[1][0] : (s || "?").slice(0, 2)).toUpperCase();
  }

  function hashColor(s) {
    let h = 0;
    for (let i = 0; i < (s || "").length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
    return "hsl(" + (h % 360) + ", 45%, 38%)";
  }

  function launchApp(a) {
    if (a.builtin === "settings") { if (window.SportsHubSettings) window.SportsHubSettings.open(); return; }
    if (a.builtin === "takeover") { window.SportsHub.openTakeover(); return; }
    // 1. the kiosk app's JS bridge (sportshub/android), 2. an intent:// URL (Fully Kiosk, Chrome),
    // 3. a plain URL. Each falls through to the next if unavailable.
    if (window.SportsHub && typeof window.SportsHub.launch === "function" && a.package) {
      const ok = window.SportsHub.launch(a.package);
      if (ok === false) toast("Not installed: " + a.label);
      return;
    }
    if (a.package) {
      toast("Opening " + a.label + "…");
      window.location.href = "intent:#Intent;package=" + a.package +
        ";action=android.intent.action.MAIN;category=android.intent.category.LEANBACK_LAUNCHER;launchFlags=0x10000000;end";
      return;
    }
    if (a.url) window.location.href = a.url;
  }

  // ------------------------------------------------------------------ overlay
  async function openGame(g) {
    state.overlayOpen = true;
    state.overlayGame = g;
    const card = $("#overlay-card");
    card.innerHTML = "";
    card.appendChild(renderOverlayHead(g));
    const body = el("div", "ov-body");
    body.appendChild(el("div", "ov-error", "Loading…"));
    card.appendChild(body);
    $("#overlay").classList.remove("hidden");
    card.scrollTop = 0;
    try {
      const d = await getJSON("/api/game?league=" + encodeURIComponent(g.league) + "&id=" + encodeURIComponent(g.id));
      if (!state.overlayOpen || state.overlayGame !== g) return;
      body.innerHTML = "";
      renderOverlayBody(body, g, d);
    } catch (e) {
      body.innerHTML = "";
      renderOverlayBody(body, g, null);
    }
  }

  function closeOverlay() {
    state.overlayOpen = false;
    state.overlayGame = null;
    $("#overlay").classList.add("hidden");
  }

  function renderOverlayHead(g) {
    const head = el("div", "ov-head");
    const mk = (t) => {
      const w = el("div", "ov-team");
      w.appendChild(logo(t));
      w.appendChild(el("div", "nm", (t.rank ? "#" + t.rank + " " : "") + (t.name || t.short)));
      w.appendChild(el("div", "rec", t.record || ""));
      return w;
    };
    head.appendChild(mk(g.away));
    const mid = el("div");
    mid.appendChild(el("div", "ov-score", g.state === "pre" ? fmtTime(new Date(g.startLocal || g.start)) : (g.away.score + " – " + g.home.score)));
    mid.appendChild(el("div", "ov-status" + (g.state === "in" ? " in" : ""), g.detail || ""));
    mid.appendChild(el("div", "ov-sub", [g.broadcast, g.venue].filter(Boolean).join(" · ")));
    head.appendChild(mid);
    head.appendChild(mk(g.home));
    return head;
  }

  function renderOverlayBody(body, g, d) {
    // linescore from the scoreboard (always available)
    const ls = g.away.linescores || [], lsH = g.home.linescores || [];
    if (ls.length || lsH.length) {
      const sec = el("div", "ov-section");
      sec.appendChild(el("h3", null, "Linescore"));
      const tbl = el("table", "linescore");
      const n = Math.max(ls.length, lsH.length);
      const thead = el("tr");
      thead.appendChild(el("th", null, ""));
      for (let i = 0; i < n; i++) thead.appendChild(el("th", null, String(i + 1)));
      thead.appendChild(el("th", null, "T"));
      tbl.appendChild(thead);
      [[g.away, ls], [g.home, lsH]].forEach(([t, arr]) => {
        const tr = el("tr");
        tr.appendChild(el("td", null, t.abbr));
        for (let i = 0; i < n; i++) tr.appendChild(el("td", null, arr[i] != null ? String(arr[i]) : "-"));
        tr.appendChild(el("td", "tot", t.score != null ? String(t.score) : ""));
        tbl.appendChild(tr);
      });
      sec.appendChild(tbl);
      body.appendChild(sec);
    }
    if (g.state === "pre") {
      const sec = el("div", "ov-section");
      sec.appendChild(el("h3", null, "Preview"));
      const bits = [];
      if (g.odds && g.odds.details) bits.push("Line: " + g.odds.details);
      if (g.odds && g.odds.overUnder) bits.push("O/U " + g.odds.overUnder);
      if (g.startLocal) bits.push(whenLabel(g.startLocal));
      sec.appendChild(el("div", "lastplay", bits.join("  ·  ") || "No preview available"));
      body.appendChild(sec);
    }
    const last = (d && d.lastPlay) || (g.situation && g.situation.lastPlay);
    if (g.state === "in" && (last || (g.situation && g.situation.text))) {
      const sec = el("div", "ov-section");
      sec.appendChild(el("h3", null, "Now"));
      sec.appendChild(el("div", "lastplay", [g.situation && g.situation.text, last].filter(Boolean).join("  —  ")));
      body.appendChild(sec);
    }
    if (d && d.scoringPlays && d.scoringPlays.length) {
      const sec = el("div", "ov-section");
      sec.appendChild(el("h3", null, "Scoring"));
      const list = el("div", "plays");
      d.scoringPlays.slice().reverse().forEach((p) => {
        const row = el("div", "play");
        row.appendChild(el("span", "p", (p.period ? ordinal(p.period) : "") + (p.clock ? " " + p.clock : "")));
        row.appendChild(el("span", "t", p.team || ""));
        row.appendChild(el("span", null, p.text || ""));
        row.appendChild(el("span", "s", (p.away != null && p.home != null) ? p.away + "-" + p.home : ""));
        list.appendChild(row);
      });
      sec.appendChild(list);
      body.appendChild(sec);
    }
    const leaders = (d && d.leaders && d.leaders.length) ? d.leaders : (g.leaders || []);
    if (leaders.length) {
      const sec = el("div", "ov-section");
      sec.appendChild(el("h3", null, "Leaders"));
      const grid = el("div", "leaders");
      leaders.forEach((L) => {
        const row = el("div", "leader");
        row.appendChild(el("span", "cat", (L.category || "").toUpperCase()));
        const who = el("span");
        who.appendChild(el("span", "who", (L.team ? L.team + " " : "") + (L.name || "")));
        who.appendChild(el("span", "val", "  " + (L.value || "")));
        row.appendChild(who);
        grid.appendChild(row);
      });
      sec.appendChild(grid);
      body.appendChild(sec);
    }
    if (d && d.box && d.box.length) {
      const sec = el("div", "ov-section");
      sec.appendChild(el("h3", null, "Team stats"));
      const tbl = el("table", "linescore");
      const labels = d.box[0].stats.map((s) => s.label);
      const tr0 = el("tr");
      tr0.appendChild(el("th", null, ""));
      labels.forEach((l) => tr0.appendChild(el("th", null, l)));
      tbl.appendChild(tr0);
      d.box.forEach((t) => {
        const tr = el("tr");
        tr.appendChild(el("td", null, t.team || ""));
        labels.forEach((l) => {
          const s = t.stats.find((x) => x.label === l);
          tr.appendChild(el("td", null, s ? s.value : "-"));
        });
        tbl.appendChild(tr);
      });
      sec.appendChild(tbl);
      body.appendChild(sec);
    }
    if (!body.children.length) body.appendChild(el("div", "ov-error", "No details available"));
  }

  function ordinal(n) {
    const s = ["th", "st", "nd", "rd"], v = n % 100;
    return n + (s[(v - 20) % 10] || s[v] || s[0]);
  }

  // ------------------------------------------------------------------ focus / D-pad
  function focusables() {
    return Array.from(document.querySelectorAll("[data-focusable]")).filter((e) => e.offsetParent !== null);
  }

  function focusEl(e, silent) {
    if (!e) return;
    if (state.focus && state.focus !== e) state.focus.classList.remove("focused");
    state.focus = e;
    e.classList.add("focused");
    state.lastFocusByZone[e.dataset.focusable] = e.id;
    const dockEl = document.getElementById("dock");
    if (dockEl) dockEl.classList.toggle("dock-show", e.dataset.focusable === "app");
    if (!silent) scrollIntoView(e);
  }

  function scrollIntoView(e) {
    const zone = e.dataset.focusable;
    const container = zone === "card" ? $("#games") : zone === "app" ? $("#dock") : null;
    if (!container) return;
    const r = e.getBoundingClientRect(), c = container.getBoundingClientRect();
    const pad = 16;
    if (zone === "card") {
      if (r.top < c.top + pad) container.scrollTop += r.top - c.top - pad;
      else if (r.bottom > c.bottom - pad) container.scrollTop += r.bottom - c.bottom + pad;
    } else {
      if (r.left < c.left + pad) container.scrollLeft += r.left - c.left - pad;
      else if (r.right > c.right - pad) container.scrollLeft += r.right - c.right + pad;
    }
  }

  // Geometric spatial navigation: pick the nearest focusable in the pressed direction, preferring
  // candidates that overlap the current element on the perpendicular axis.
  function move(dir) {
    let cur = state.focus;
    const all = focusables();
    if (cur && !cur.isConnected && cur.id) cur = document.getElementById(cur.id);
    if (!cur || !all.includes(cur)) { focusEl(all[0]); return; }
    if (cur !== state.focus) focusEl(cur, true);
    const a = cur.getBoundingClientRect();
    const ax = (a.left + a.right) / 2, ay = (a.top + a.bottom) / 2;
    let best = null, bestScore = Infinity;
    all.forEach((e) => {
      if (e === cur) return;
      const b = e.getBoundingClientRect();
      const bx = (b.left + b.right) / 2, by = (b.top + b.bottom) / 2;
      let primary, secondary, overlap;
      // strict edge rule: the candidate must lie entirely beyond the current element in that direction
      if (dir === "up") { primary = a.top - b.bottom; secondary = Math.abs(bx - ax); overlap = b.right > a.left && b.left < a.right; }
      else if (dir === "down") { primary = b.top - a.bottom; secondary = Math.abs(bx - ax); overlap = b.right > a.left && b.left < a.right; }
      else if (dir === "left") { primary = a.left - b.right; secondary = Math.abs(by - ay); overlap = b.bottom > a.top && b.top < a.bottom; }
      else { primary = b.left - a.right; secondary = Math.abs(by - ay); overlap = b.bottom > a.top && b.top < a.bottom; }
      primary += 4; // tolerance for sub-pixel layouts
      if ((dir === "left" || dir === "right") && !overlap) return; // sideways moves stay within the row
      if (primary < 0) return;
      // same-zone moves are cheaper than crossing zones, overlap is cheaper than offset
      const zonePenalty = e.dataset.focusable === cur.dataset.focusable ? 0 : 200;
      const score = primary + secondary * (overlap ? 0.3 : 2) + zonePenalty;
      if (score < bestScore) { bestScore = score; best = e; }
    });
    if (best) focusEl(best);
  }

  function activate() {
    const e = state.focus;
    if (!e) return;
    if (e.dataset.focusable === "tab") selectTab(e.dataset.tab);
    else if (e.dataset.focusable === "card") {
      const g = allGames().find((x) => x.league === e.dataset.league && x.id === e.dataset.id);
      if (g && g.state === "in") enterGameMode(g);
      else if (g) openGame(g);
    } else if (e.dataset.focusable === "app") {
      e.click(); // the tile knows its own app (renderDock)
    }
  }

  let lastKey = null, lastKeyTime = 0, rapidCount = 0;
  function onKey(ev) {
    const idleMs = Date.now() - state.lastKeyAt;
    state.lastKeyAt = Date.now();
    const k = ev.key, code = ev.keyCode;
    if (window.SportsHubSettings && window.SportsHubSettings.isOpen()) { window.SportsHubSettings.handleKey(ev); ev.preventDefault(); return; }
    if (k === "ContextMenu" || code === 93 || k === "F1") { if (window.SportsHubSettings) window.SportsHubSettings.open(); ev.preventDefault(); return; }
    if (idleMs > 10000 && !state.overlayOpen && !state.gm.active && /^Arrow/.test(k) && recoverFocusAfterIdle()) { ev.preventDefault(); return; }
    const isBack = k === "Escape" || k === "Backspace" || k === "GoBack" || k === "BrowserBack" || code === 27 || code === 461 || code === 10009;
    if (!$("#callout").classList.contains("hidden") && $("#callout").classList.contains("has-video") && (isBack || k === "Enter" || code === 13)) {
      $("#callout-video").dispatchEvent(new Event("ended")); ev.preventDefault(); return;
    }
    if (state.gm.active) {
      if (isBack || k === "Enter" || code === 13) exitGameMode();
      else if (k === "ArrowLeft") cycleGameMode(-1);
      else if (k === "ArrowRight") cycleGameMode(1);
      else if (k === "ArrowDown") { const g = gmGame(); exitGameMode(); if (g) openGame(g); }
      ev.preventDefault();
      return;
    }
    if (state.overlayOpen) {
      const card = $("#overlay-card");
      if (isBack || k === "Enter" || code === 13) { closeOverlay(); ev.preventDefault(); return; }
      if (k === "ArrowDown") card.scrollTop += 160;
      else if (k === "ArrowUp") card.scrollTop -= 160;
      ev.preventDefault();
      return;
    }
    // a held key arrives as repeat events; some remotes send rapid discrete presses instead
    const rapid = k === lastKey && Date.now() - lastKeyTime < 140;
    rapidCount = rapid ? rapidCount + 1 : 0;
    lastKey = k; lastKeyTime = Date.now();
    if ((ev.repeat || rapidCount >= 2) && (k === "ArrowDown" || k === "ArrowUp") && state.focus && state.focus.dataset.focusable === "card") {
      // holding Down/Up on the grid jumps straight to the dock / the tabs instead of row by row
      focusEl(k === "ArrowDown" ? $("#dock [data-focusable]") : $("#tab-" + state.tab));
    }
    else if (k === "ArrowUp") move("up");
    else if (k === "ArrowDown") move("down");
    else if (k === "ArrowLeft") move("left");
    else if (k === "ArrowRight") move("right");
    else if (k === "Enter" || code === 13 || k === " ") activate();
    else if (isBack) {
      // Back on the hub: jump to the dock; Back again (or from the dock): back to the tabs
      const inDock = state.focus && state.focus.dataset.focusable === "app";
      const dockTile = $("#dock [data-focusable]");
      if (!inDock && dockTile) focusEl(dockTile);
      else focusEl($("#tab-" + state.tab) || $("#tab-all"));
    }
    else if (/^[1-9]$/.test(k)) { const t = $("#tabs").children[parseInt(k, 10) - 1]; if (t) selectTab(t.dataset.tab); }
    else if (k === "0") demoCallout();
    else if (k === "r" || k === "R" || k === "MediaPlayPause") loadToday();
    else return;
    ev.preventDefault();
  }

  // Exposed for the Android kiosk wrapper: it calls these on hardware Back / Home / resume.
  window.SportsHubPage = {
    back() { if (window.SportsHubSettings && window.SportsHubSettings.isOpen()) { window.SportsHubSettings.handleKey({ key: "Escape", keyCode: 27 }); return true; } if (state.gm.active) { exitGameMode(); return true; } if (state.overlayOpen) { closeOverlay(); return true; } onKey({ key: "Escape", keyCode: 27, preventDefault() {} }); return true; },
    home() { exitGameMode(); closeOverlay(); selectTab("all"); },
    gameMode(league, id) { const g = allGames().find((x) => x.league === league && x.id === id); if (g) enterGameMode(g); },
    // for testing callouts from the browser console: SportsHubPage.simulateScore("nfl", "401901001", "away", 7)
    demo(sport, team) { demoCallout(sport, team); },
    // demoEvent("fieldgoal" | "touchdown" | "halftime" | "period" | "win" | "loss", team)
    demoEvent(kind, team) { demoEventCallout(kind, team); },
    // flip a real game's status to test transitions: simulateEvent("nfl", "<id>", "halftime" | "endperiod" | "final")
    simulateEvent(league, id, what) {
      const g = allGames().find((x) => x.league === league && x.id === id); if (!g) return;
      if (what === "halftime") { g.statusName = "STATUS_HALFTIME"; g.detail = "Halftime"; }
      else if (what === "endperiod") { g.statusName = "STATUS_END_PERIOD"; }
      else if (what === "final") { g.state = "post"; g.statusName = "STATUS_FINAL"; g.detail = "Final"; const w = (parseInt(g.home.score, 10) || 0) >= (parseInt(g.away.score, 10) || 0) ? "home" : "away"; g[w].winner = true; }
      detectScoreChanges(); if (state.gm.active) renderGameMode(); else renderGames();
    },
    // change a gameMode option on the running page (until the next reload), e.g. ("calloutDelaySeconds", 30)
    setGameModeOption(key, value) { if (!state.config.gameMode) state.config.gameMode = {}; state.config.gameMode[key] = value; },
    setOption(key, value) { state.config[key] = value; },
    mode() { return isDirect() ? "direct" : "server"; },
    config() { return state.config; },
    myteams() { return (state.myteams && state.myteams.teams) || []; },
    getJSON: getJSON,
    toast: toast,
    settings() { if (window.SportsHubSettings) window.SportsHubSettings.open(); },
    // direct mode: re-read config.json from the stick (after an adb push) without a reload
    reloadConfig() { state.directReady = false; return loadConfig().then(() => { loadToday(); loadMyTeams(); loadNews(); }); },
    // renders a built-in sound offline and resolves with its peak level (0..1); for diagnostics
    testSound(sport) {
      const ctx = new OfflineAudioContext(1, 44100 * 5, 44100);
      const g = ctx.createGain(); g.gain.value = 0.8; g.connect(ctx.destination);
      if (sport === "baseball") { playCharge(ctx, g, 0.05); playCrowd(ctx, g, 1.4, 2.2, 0.3); }
      else { playHorn(ctx, g, 0.05, sport === "hockey" ? 2.6 : 1.8); playCrowd(ctx, g, 0.2, 3.6, 0.35); }
      return ctx.startRendering().then((buf) => { const d = buf.getChannelData(0); let p = 0; for (let i = 0; i < d.length; i++) p = Math.max(p, Math.abs(d[i])); return p; });
    },
    simulateScore(league, id, side, delta) { const g = allGames().find((x) => x.league === league && x.id === id); if (!g) return; g[side].score = String((parseInt(g[side].score, 10) || 0) + delta); detectScoreChanges(); if (state.gm.active) renderGameMode(); else renderGames(); },
    refresh() { loadToday(); loadMyTeams(); loadNews(); loadFantasy(); },
  };

  // ------------------------------------------------------------------ idle rotation
  // While the remote is idle the hub pages the score grid upward one row-band at a time, and
  // moves to the next league tab once the bottom is reached. Nothing needs pressing.
  let lastIdleAction = 0;
  function idleTick() {
    const cfg = state.config || {};
    const rotate = cfg.idleRotateSeconds || 0;
    if (!rotate || state.overlayOpen || state.gm.active || (window.SportsHubSettings && window.SportsHubSettings.isOpen())) return;
    const now = Date.now();
    if (now - state.lastKeyAt < (cfg.idleAfterSeconds || 30) * 1000) { lastIdleAction = now; return; }
    const grid = $("#games");
    const canScroll = grid.scrollTop + grid.clientHeight < grid.scrollHeight - 4;
    const dwell = canScroll ? (cfg.idleScrollSeconds || 7) : rotate;
    if (now - lastIdleAction < dwell * 1000) return;
    lastIdleAction = now;
    if (canScroll) {
      const card = grid.querySelector(".card");
      const rowH = card ? card.getBoundingClientRect().height + 20 : grid.clientHeight / 2;
      const rows = Math.max(1, Math.floor(grid.clientHeight / rowH));
      grid.scrollTo({ top: grid.scrollTop + rows * rowH, behavior: "smooth" });
      return;
    }
    const tabs = Array.from($("#tabs").children);
    if (tabs.length < 2) { grid.scrollTo({ top: 0, behavior: "smooth" }); return; }
    const i = tabs.findIndex((t) => t.dataset.tab === state.tab);
    const next = tabs[(i + 1) % tabs.length];
    state.tab = next.dataset.tab;
    renderTabs();
    renderGames();
    grid.scrollTop = 0;
    focusEl(next, true);
  }

  // First key press after an idle spell: if the focused card was scrolled out of view, land on the
  // first visible card instead of jumping somewhere off-screen.
  function recoverFocusAfterIdle() {
    const f = state.focus;
    if (!f || f.dataset.focusable !== "card") return false;
    const grid = $("#games");
    const r = f.getBoundingClientRect(), c = grid.getBoundingClientRect();
    if (r.bottom > c.top && r.top < c.bottom) return false;
    const visible = Array.from(grid.querySelectorAll(".card")).find((e) => { const b = e.getBoundingClientRect(); return b.top >= c.top - 2 && b.bottom <= c.bottom + 2; });
    if (!visible) return false;
    focusEl(visible, true);
    return true;
  }


  // ------------------------------------------------------------------ game mode (the board)
  function gmCfg() { return (state.config && state.config.gameMode) || {}; }

  function liveFavorites() {
    return sortGames(allGames().filter((g) => g.state === "in" && g.favorite));
  }

  function gmGame() {
    return allGames().find((g) => g.league === state.gm.league && g.id === state.gm.id) || null;
  }

  function enterGameMode(g) {
    const first = !state.gm.active;
    state.gm.active = true;
    state.gm.league = g.league;
    state.gm.id = g.id;
    state.gm.enteredAt = Date.now();
    state.gm.lastRotate = Date.now();
    state.gm.finalAt = 0;
    state.gm.details = null;
    closeOverlay();
    $("#gamemode").classList.remove("hidden");
    renderGameMode();
    loadGameDetails();
    if (first) loadToday(); // tighten the refresh cadence right away
  }

  function exitGameMode() {
    if (!state.gm.active) return;
    state.gm.active = false;
    $("#gamemode").classList.add("hidden");
    scheduleToday();
  }

  function cycleGameMode(dir) {
    let pool = liveFavorites();
    if (pool.length < 2) pool = sortGames(allGames().filter((g) => g.state === "in"));
    if (pool.length < 2) return;
    const i = pool.findIndex((g) => g.league === state.gm.league && g.id === state.gm.id);
    const next = pool[(i + dir + pool.length) % pool.length];
    enterGameMode(next);
  }

  async function loadGameDetails() {
    const g = gmGame();
    if (!g) return;
    try {
      const d = await getJSON("/api/game?league=" + encodeURIComponent(g.league) + "&id=" + encodeURIComponent(g.id));
      delayed("game:" + g.id, d, (dd) => { if (state.gm.active && state.gm.id === g.id) { state.gm.details = dd; renderGameMode(); } });
    } catch (e) { /* board works without details */ }
  }

  function teamRgb(t) { return hexToRgb("#" + (t.color || "334455")) || "51, 68, 85"; }

  function renderGameMode() {
    const g = gmGame();
    const root = $("#gamemode");
    if (!g) { exitGameMode(); return; }
    root.style.setProperty("--away-rgb", teamRgb(g.away));
    root.style.setProperty("--home-rgb", teamRgb(g.home));
    root.innerHTML = "";

    const top = el("div", "gm-top");
    top.appendChild(el("div", "gm-league", g.leagueLabel + (g.venue ? "  ·  " + g.venue : "")));
    top.appendChild(el("div", "gm-clock-wall", fmtTime(new Date())));
    top.appendChild(el("div", "gm-right", [g.broadcast, g.city].filter(Boolean).join("  ·  ")));
    root.appendChild(top);

    const main = el("div", "gm-main" + (g.sport === "football" && g.state === "in" && g.situation && g.situation.yardsToGo != null ? " has-field" : ""));
    main.appendChild(renderGmTeam(g, g.away, "away"));
    main.appendChild(renderGmCenter(g));
    main.appendChild(renderGmTeam(g, g.home, "home"));
    root.appendChild(main);

    root.appendChild(renderGmBottom(g, state.gm.details));
    root.appendChild(el("div", "gm-hint", "◀ ▶ other games · ▼ details · BACK hub"));

    if (g.state === "post" && !state.gm.finalAt) state.gm.finalAt = Date.now();
  }

  function renderGmTeam(g, t, side) {
    const box = el("div", "gm-team " + side);
    const poss = g.state === "in" && g.situation && g.situation.possession === side;
    if (poss) box.classList.add("poss");
    if (poss && g.situation.redZone) box.classList.add("redzone");
    if (g.state === "post" && !t.winner && g.home.score !== g.away.score) box.classList.add("loser");
    box.appendChild(logo(t));
    const name = el("div", "gm-name");
    if (t.rank) name.appendChild(el("span", "rank", "#" + t.rank));
    name.appendChild(el("span", null, t.short || t.name));
    box.appendChild(name);
    box.appendChild(el("div", "gm-rec", [t.record, side === "home" ? "HOME" : "AWAY"].filter(Boolean).join("  ·  ")));
    const score = el("div", "gm-score", g.state === "pre" ? "–" : (t.score != null ? String(t.score) : "0"));
    score.id = "gm-score-" + side;
    box.appendChild(score);
    if (g.sport === "football" && g.situation && g.situation.timeouts && g.state === "in") {
      const to = el("div", "gm-timeouts");
      const n = g.situation.timeouts[side];
      for (let i = 0; i < 3; i++) to.appendChild(el("i", i < (n || 0) ? "on" : ""));
      box.appendChild(to);
    }
    return box;
  }

  // ------------------------------------------------------------------ football field
  // Geometry: the away team defends the left end zone, home the right. A team with the ball moves
  // toward the other end zone, so x (0..100 across the field of play) is 100 - yardsToGo for the
  // away team and yardsToGo for the home team.
  const SVG = "http://www.w3.org/2000/svg";
  function sv(tag, attrs, cls) { const n = document.createElementNS(SVG, tag); Object.keys(attrs || {}).forEach((k) => n.setAttribute(k, attrs[k])); if (cls) n.setAttribute("class", cls); return n; }
  function fieldX(g, ytg) { if (ytg == null) return null; return g.situation.possession === "away" ? 100 - ytg : ytg; }

  function renderField(g, opts) {
    const s = g.situation || {};
    const W = 120, H = opts.slim ? 8 : 34, EZ = 10;       // viewBox units: 10 per end zone, 100 field
    const svg = sv("svg", { viewBox: "0 0 " + W + " " + H, preserveAspectRatio: "none" }, "field");
    const away = g.away, home = g.home;
    svg.appendChild(sv("rect", { x: 0, y: 0, width: W, height: H }, "turf"));
    for (let i = 0; i < 10; i += 2) svg.appendChild(sv("rect", { x: EZ + i * 10, y: 0, width: 10, height: H }, "turf-alt"));
    svg.appendChild(sv("rect", { x: 0, y: 0, width: EZ, height: H, fill: "#" + (away.color || "334455") }, "ez"));
    svg.appendChild(sv("rect", { x: W - EZ, y: 0, width: EZ, height: H, fill: "#" + (home.color || "334455") }, "ez"));
    if (!opts.slim) {
      const t1 = sv("text", { x: EZ / 2, y: H / 2 + 1.8, transform: "rotate(-90 " + (EZ / 2) + " " + (H / 2) + ")" }, "ez-text"); t1.textContent = (away.abbr || "").toUpperCase(); svg.appendChild(t1);
      const t2 = sv("text", { x: W - EZ / 2, y: H / 2 + 1.8, transform: "rotate(90 " + (W - EZ / 2) + " " + (H / 2) + ")" }, "ez-text"); t2.textContent = (home.abbr || "").toUpperCase(); svg.appendChild(t2);
    }
    for (let y = 10; y <= 90; y += 10) {
      svg.appendChild(sv("line", { x1: EZ + y, y1: 0, x2: EZ + y, y2: H }, "yard" + (y === 50 ? " mid" : "")));
      if (!opts.slim) { const n = sv("text", { x: EZ + y, y: H - 2 }, "num"); n.textContent = String(y > 50 ? 100 - y : y); svg.appendChild(n); }
    }
    if (!opts.slim) for (let y = 5; y < 100; y += 10) svg.appendChild(sv("line", { x1: EZ + y, y1: H * 0.42, x2: EZ + y, y2: H * 0.58 }, "yard"));
    const ball = fieldX(g, s.yardsToGo);
    if (ball == null) return svg;
    const offense = s.possession === "away" ? away : home;
    const driveStart = s.drive ? fieldX(g, s.drive.startYtg) : null;
    const yMid = H / 2;
    if (driveStart != null) svg.appendChild(sv("line", { x1: EZ + driveStart, y1: yMid, x2: EZ + ball, y2: yMid, stroke: "#" + (offense.color || "ffffff") }, "drive"));
    if (s.firstDownAt != null) { const fx = fieldX(g, s.firstDownAt); svg.appendChild(sv("line", { x1: EZ + fx, y1: 0, x2: EZ + fx, y2: H }, "firstdown")); }
    svg.appendChild(sv("line", { x1: EZ + ball, y1: 0, x2: EZ + ball, y2: H }, "los"));
    // last play
    const p = s.play;
    if (p && !opts.slim && p.sameTeam !== false) {
      const sx = p.startYtg != null ? fieldX(g, p.startYtg) : ball, ex = p.endYtg != null ? fieldX(g, p.endYtg) : ball;
      if (p.kind === "pass" || p.kind === "incomplete" || p.kind === "punt" || p.kind === "kickoff" || p.kind === "fieldgoal") {
        const lift = p.kind === "pass" || p.kind === "incomplete" ? 10 : 16;
        const d = "M" + (EZ + sx) + " " + yMid + " Q " + (EZ + (sx + ex) / 2) + " " + (yMid - lift) + " " + (EZ + ex) + " " + yMid;
        svg.appendChild(sv("path", { d: d }, "play-arc"));
        if (p.kind === "incomplete") { svg.appendChild(sv("line", { x1: EZ + ex - 1.5, y1: yMid - 1.5, x2: EZ + ex + 1.5, y2: yMid + 1.5 }, "incomplete-x")); svg.appendChild(sv("line", { x1: EZ + ex - 1.5, y1: yMid + 1.5, x2: EZ + ex + 1.5, y2: yMid - 1.5 }, "incomplete-x")); }
      } else if (p.kind === "rush" || p.kind === "sack") {
        svg.appendChild(sv("line", { x1: EZ + sx, y1: yMid + 4, x2: EZ + ex, y2: yMid + 4 }, "play-run"));
      }
      if (p.kind === "penalty") svg.appendChild(sv("path", { d: "M" + (EZ + ball - 2) + " " + (yMid - 2) + " h4 v3 h-4 z M" + (EZ + ball - 2) + " " + (yMid - 2) + " v9", stroke: "#ffd23f", "stroke-width": 0.5 }, "flag"));
      if (p.kind === "turnover" || p.kind === "sack") svg.appendChild(sv("rect", { x: 0, y: 0, width: W, height: H }, "flash"));
    }
    // the ball
    const b = sv("ellipse", { cx: EZ + ball, cy: yMid, rx: opts.slim ? 1.6 : 2.4, ry: opts.slim ? 1.1 : 1.5 }, "ball" + (s.redZone ? " redzone" : ""));
    svg.appendChild(b);
    if (!opts.slim) svg.appendChild(sv("line", { x1: EZ + ball - 1.2, y1: yMid, x2: EZ + ball + 1.2, y2: yMid, stroke: "#f2e6d8", "stroke-width": 0.3 }));
    return svg;
  }

  function renderGmField(g) {
    const s = g.situation || {};
    const wrap = el("div", "gm-field");
    const field = renderField(g, { slim: false });
    const pid = s.play && s.play.id;
    if (pid && pid !== state.gm.lastPlayId) { field.classList.add("anim-" + (s.play.kind || "other")); state.gm.lastPlayId = pid; }
    else if (pid) field.classList.add("anim-done");
    wrap.appendChild(field);
    if (s.play && s.play.text) {
      const line = el("div", "play-line");
      line.appendChild(el("span", "play-kind " + (s.play.kind || ""), playKindLabel(s.play)));
      line.appendChild(el("span", "play-text", s.play.text));
      line.appendChild(el("span", "play-yards", typeof s.play.yards === "number" ? (s.play.yards > 0 ? "+" : "") + s.play.yards + " yds" : ""));
      wrap.appendChild(line);
    }
    if (s.drive && s.drive.text) wrap.appendChild(el("div", "drive-text", "Drive: " + s.drive.text + (s.possessionText ? "  ·  ball on " + s.possessionText : "")));
    return wrap;
  }

  function playKindLabel(p) {
    return { pass: "Pass", incomplete: "Incomplete", rush: "Run", sack: "Sack", penalty: "Flag", punt: "Punt", kickoff: "Kickoff",
             fieldgoal: "Kick", turnover: "Turnover", timeout: "Timeout" }[p.kind] || (p.type || "Play");
  }

  function renderGmCenter(g) {
    const c = el("div", "gm-center");
    if (g.state === "in") {
      c.appendChild(el("div", "gm-state live", "● Live"));
      const isHalf = /half|end/i.test(g.detail || "");
      c.appendChild(el("div", "gm-clock", g.sport === "baseball" ? g.detail : (isHalf ? g.detail : (g.clock || ""))));
      if (g.sport !== "baseball" && !isHalf) c.appendChild(el("div", "gm-period", g.periodLabel || ""));
      if (g.situation) {
        const sit = el("div", "gm-situation" + (g.situation.redZone ? " redzone" : ""));
        if (g.sport === "baseball" && g.situation.bases_detail) {
          const b = el("span", "bases");
          const d = g.situation.bases_detail;
          [["second", d.second], ["first", d.first], ["third", d.third], ["empty", false]].forEach(([k, on]) => b.appendChild(el("i", k === "empty" ? "empty" : (on ? "on" : ""))));
          sit.appendChild(b);
        }
        sit.appendChild(el("span", null, g.situation.text || ""));
        if (g.situation.text || g.situation.bases_detail) c.appendChild(sit);
        if (g.sport === "football" && g.situation.yardsToGo != null) {
          c.appendChild(renderGmField(g));
        } else {
          const last = (state.gm.details && state.gm.details.lastPlay) || g.situation.lastPlay;
          if (last) c.appendChild(el("div", "gm-lastplay", last));
        }
      }
    } else if (g.state === "pre") {
      c.appendChild(el("div", "gm-state", "Upcoming"));
      c.appendChild(el("div", "gm-clock", fmtTime(new Date(g.startLocal || g.start))));
      c.appendChild(el("div", "gm-period", whenLabel(g.startLocal)));
      if (g.odds && (g.odds.details || g.odds.overUnder)) c.appendChild(el("div", "gm-odds", [g.odds.details, g.odds.overUnder ? "O/U " + g.odds.overUnder : null].filter(Boolean).join("  ·  ")));
    } else {
      c.appendChild(el("div", "gm-state", g.detail || "Final"));
      const w = g.home.winner ? g.home : g.away.winner ? g.away : null;
      c.appendChild(el("div", "gm-clock", w ? (w.short || w.abbr) : "Tie"));
      c.appendChild(el("div", "gm-period", w ? "win" : ""));
      if (g.headline) c.appendChild(el("div", "gm-lastplay", g.headline));
    }
    return c;
  }

  function renderGmBottom(g, d) {
    const b = el("div", "gm-bottom");
    const ls = el("div");
    ls.appendChild(el("h3", null, "Linescore"));
    const a = g.away.linescores || [], h = g.home.linescores || [];
    const n = Math.max(a.length, h.length, g.sport === "baseball" ? 9 : g.sport === "hockey" ? 3 : g.sport === "football" ? 4 : 4);
    const tbl = el("table", "linescore");
    const tr0 = el("tr"); tr0.appendChild(el("th", null, ""));
    for (let i = 0; i < n; i++) tr0.appendChild(el("th", null, String(i + 1)));
    tr0.appendChild(el("th", null, "T")); tbl.appendChild(tr0);
    [[g.away, a], [g.home, h]].forEach(([t, arr]) => {
      const tr = el("tr"); tr.appendChild(el("td", null, t.abbr));
      for (let i = 0; i < n; i++) tr.appendChild(el("td", null, arr[i] != null ? String(arr[i]) : "·"));
      tr.appendChild(el("td", "tot", g.state === "pre" ? "" : String(t.score != null ? t.score : 0))); tbl.appendChild(tr);
    });
    ls.appendChild(tbl);
    b.appendChild(ls);

    const plays = el("div");
    plays.appendChild(el("h3", null, "Scoring"));
    const list = el("div", "plays");
    const sp = (d && d.scoringPlays) || [];
    if (!sp.length) list.appendChild(el("div", "ov-error", g.state === "pre" ? "Not started" : "No scoring yet"));
    sp.slice(-4).reverse().forEach((p) => {
      const row = el("div", "play");
      row.appendChild(el("span", "p", (p.period ? ordinal(p.period) : "") + (p.clock ? " " + p.clock : "")));
      row.appendChild(el("span", "t", p.team || ""));
      row.appendChild(el("span", null, p.text || ""));
      row.appendChild(el("span", "s", (p.away != null && p.home != null) ? p.away + "-" + p.home : ""));
      list.appendChild(row);
    });
    plays.appendChild(list);
    b.appendChild(plays);

    const lead = el("div", "gm-leaders");
    lead.appendChild(el("h3", null, "Leaders"));
    const L = ((d && d.leaders && d.leaders.length) ? d.leaders : (g.leaders || [])).slice(0, 4);
    if (!L.length) lead.appendChild(el("div", "ov-error", "–"));
    L.forEach((x) => {
      const row = el("div", "leader");
      row.appendChild(el("span", "cat", (x.category || "").toUpperCase()));
      const who = el("span");
      who.appendChild(el("span", "who", (x.team ? x.team + " " : "") + (x.name || "")));
      who.appendChild(el("span", "val", "  " + (x.value || "")));
      row.appendChild(who);
      lead.appendChild(row);
    });
    b.appendChild(lead);
    return b;
  }

  // ------------------------------------------------------------------ score changes + callouts
  function detectScoreChanges() {
    const first = !Object.keys(state.scores).length;
    allGames().forEach((g) => {
      const key = g.league + ":" + g.id;
      const now = { away: parseInt(g.away.score, 10) || 0, home: parseInt(g.home.score, 10) || 0,
                    state: g.state, period: g.period || 0, statusName: g.statusName || "", clock: g.clock || "" };
      const prev = state.scores[key];
      state.scores[key] = now;
      if (first || !prev) return;
      if (g.state === "in") {
        ["away", "home"].forEach((side) => {
          const delta = now[side] - prev[side];
          if (delta > 0) onScore(g, side, delta);
        });
      }
      if (g.favorite) detectGameEvents(g, prev, now);
    });
  }

  // Period ends, halftime and finals for favourites. Fires once per transition.
  function detectGameEvents(g, prev, now) {
    const cfg = gmCfg();
    const delay = Number(cfg.calloutDelaySeconds) || 0;
    const later = (fn) => { if (delay > 0) setTimeout(fn, delay * 1000); else fn(); };
    if (prev.state !== "post" && now.state === "post" && cfg.finalCallouts !== false) {
      later(() => showFinalCallout(JSON.parse(JSON.stringify(g))));
      return;
    }
    if (now.state !== "in" || cfg.periodCallouts === false || g.sport === "baseball") return;
    const name = now.statusName, pname = prev.statusName;
    let word = null;
    if (name === "STATUS_HALFTIME" && pname !== "STATUS_HALFTIME") word = "Halftime";
    else if (name === "STATUS_END_PERIOD" && pname !== "STATUS_END_PERIOD") word = "End of " + periodWord(g, now.period);
    else if (name !== "STATUS_HALFTIME" && name !== "STATUS_END_PERIOD" && now.period === prev.period + 1 && prev.period > 0 &&
             pname !== "STATUS_END_PERIOD" && pname !== "STATUS_HALFTIME" && /^0?0:0[0-9]$/.test(prev.clock)) {
      // polled past the intermission: say it anyway, briefly, unless it was halftime (football/basketball)
      const half = (g.sport === "football" && prev.period === 2) || (g.sport === "basketball" && prev.period === 2 && /college/.test(g.league));
      word = half ? "Halftime" : "End of " + periodWord(g, prev.period);
    }
    if (word) later(() => showPeriodCallout(word, JSON.parse(JSON.stringify(g))));
  }

  function periodWord(g, p) {
    const n = ordinal(p);
    if (g.sport === "hockey") return p > 3 ? "overtime" : n + " period";
    if (g.sport === "football") return p > 4 ? "overtime" : n + " quarter";
    if (g.sport === "basketball") return /college/.test(g.league) ? (p > 2 ? "overtime" : n + " half") : (p > 4 ? "overtime" : n + " quarter");
    if (g.sport === "soccer") return n + " half";
    return "period " + p;
  }

  function favSideOf(g) {
    return isFavoriteTeam(g, "home") ? "home" : isFavoriteTeam(g, "away") ? "away" : null;
  }

  function periodScoreBlock(g) {
    const blk = el("div", "period-score");
    const mk = (t, right) => {
      const w = el("div", "ps-team" + (right ? " right" : ""));
      const parts = [logo(t), el("span", null, t.short || t.abbr), el("span", "ps-score", String(t.score != null ? t.score : 0))];
      if (right) parts.reverse();
      parts.forEach((x) => w.appendChild(x));
      return w;
    };
    blk.appendChild(mk(g.away, false));
    blk.appendChild(el("div", "ps-vs", "VS"));
    blk.appendChild(mk(g.home, true));
    return blk;
  }

  let periodTimer = null;
  function showPeriodCallout(word, g) {
    const c = $("#callout");
    const side = favSideOf(g) || "home";
    c.className = "callout period";
    c.style.setProperty("--callout-rgb", teamRgb(g[side]));
    c.dataset.sport = g.sport; c.dataset.kind = "period";
    c.querySelector(".callout-word").textContent = word;
    c.querySelector(".callout-sub").textContent = g.leagueLabel ? g.leagueLabel + "  ·  " + g.shortName : g.shortName;
    c.querySelector(".callout-icon").innerHTML = "";
    c.querySelector(".callout-confetti").innerHTML = "";
    c.querySelectorAll(".period-score, .period-bar, .fireworks").forEach((e) => e.remove());
    c.appendChild(periodScoreBlock(g));
    const bar = el("div", "period-bar"); bar.appendChild(el("i")); c.appendChild(bar);
    clearTimeout(calloutTimer); clearTimeout(periodTimer);
    periodTimer = setTimeout(() => { c.classList.add("hidden"); c.querySelectorAll(".period-score, .period-bar").forEach((e) => e.remove()); }, 6000);
  }

  function showFinalCallout(g) {
    const side = favSideOf(g) || "home";
    const me = g[side], them = g[side === "home" ? "away" : "home"];
    const myS = parseInt(me.score, 10) || 0, theirS = parseInt(them.score, 10) || 0;
    const won = me.winner || myS > theirS;
    const tie = myS === theirS && !me.winner && !them.winner;
    const c = $("#callout");
    c.querySelectorAll(".period-score, .period-bar, .fireworks").forEach((e) => e.remove());
    if (won && !tie) {
      const fav = favoriteFor(g, side);
      showCallout((me.short || me.abbr) + " win", g, side, true, "win");
      c.classList.add("win");
      c.querySelector(".callout-icon").innerHTML = "";
      c.querySelector(".callout-sub").textContent = "Final  ·  " + (me.short || me.abbr) + " " + myS + ", " + (them.short || them.abbr) + " " + theirS;
      launchFireworks(c, me);
      clearTimeout(calloutTimer);
      calloutTimer = setTimeout(() => { c.classList.add("hidden"); c.querySelectorAll(".fireworks").forEach((e) => e.remove()); }, 12000);
      if (fav && fav.video && fav.videoOnWin !== false) { /* keep the fireworks; the clip is for goals */ }
      playScoreSound(g, side);
      return;
    }
    c.className = "callout period" + (tie ? "" : " loss");
    c.style.setProperty("--callout-rgb", teamRgb(me));
    c.dataset.sport = g.sport; c.dataset.kind = "final";
    c.querySelector(".callout-word").textContent = tie ? "Final · Tie" : "Final";
    c.querySelector(".callout-sub").textContent = (me.short || me.abbr) + " " + myS + "  ·  " + (them.short || them.abbr) + " " + theirS;
    c.querySelector(".callout-icon").innerHTML = "";
    c.querySelector(".callout-confetti").innerHTML = "";
    c.appendChild(periodScoreBlock(g));
    clearTimeout(calloutTimer); clearTimeout(periodTimer);
    periodTimer = setTimeout(() => { c.classList.add("hidden"); c.querySelectorAll(".period-score").forEach((e) => e.remove()); }, 7000);
  }

  function launchFireworks(c, t) {
    const fw = el("div", "fireworks");
    c.appendChild(fw);
    const colors = ["#" + (t.color || "ffffff"), "#" + (t.altColor || "ffffff"), "#ffffff", "#ffd23f"];
    let count = 0;
    const burst = () => {
      if (!fw.isConnected || count++ > 9) return;
      const b = el("div", "burst");
      b.style.left = (15 + Math.random() * 70) + "%";
      b.style.top = (12 + Math.random() * 45) + "%";
      b.style.color = colors[count % colors.length];
      const n = 26, r = 9 + Math.random() * 8;
      for (let i = 0; i < n; i++) {
        const p = el("i");
        const a = (i / n) * Math.PI * 2, rr = r * (0.7 + Math.random() * 0.5);
        p.style.setProperty("--dx", (Math.cos(a) * rr) + "rem");
        p.style.setProperty("--dy", (Math.sin(a) * rr) + "rem");
        p.style.animationDelay = (Math.random() * 0.1) + "s";
        b.appendChild(p);
      }
      fw.appendChild(b);
      setTimeout(() => b.remove(), 2200);
      setTimeout(burst, 350 + Math.random() * 500);
    };
    burst(); setTimeout(burst, 200); setTimeout(burst, 450);
  }

  function scoreKind(g, delta) {
    if (g.sport === "football") return delta >= 6 ? "touchdown" : delta === 3 ? "fieldgoal" : delta === 2 ? "safety" : null;
    return "score";
  }
  function scoreWord(g, delta) {
    switch (g.sport) {
      case "football": return delta >= 6 ? "Touchdown" : delta === 3 ? "Field goal" : delta === 2 ? "Safety" : null;
      case "hockey": return "Goal";
      case "soccer": return "Goal";
      case "baseball": return delta >= 4 ? "Grand slam" : delta === 1 ? "Run scores" : delta + " runs score";
      default: return null; // basketball scores too often to shout about
    }
  }

  function onScore(g, side, delta) {
    const t = g[side];
    const inBoard = state.gm.active && state.gm.id === g.id;
    if (inBoard) {
      const s = $("#gm-score-" + side);
      if (s) { s.classList.remove("bump"); void s.offsetWidth; s.classList.add("bump"); }
      loadGameDetails();
    }
    const word = scoreWord(g, delta);
    if (!word || gmCfg().callouts === false) return;
    if (!g.favorite && !inBoard) return;
    const favSide = isFavoriteTeam(g, side);
    // ESPN's feed usually runs ahead of the broadcast; calloutDelaySeconds holds the banner and
    // the sound back so the TV shows the play first. The score on the cards still updates at once.
    const snapshot = JSON.parse(JSON.stringify(g));
    const kind = scoreKind(g, delta);
    const fire = () => {
      const fav = favSide ? favoriteFor(snapshot, side) : null;
      if (fav && fav.video) { showVideoCallout(word + " " + (t.short || t.abbr), snapshot, side, fav); return; }
      showCallout(word + " " + (t.short || t.abbr), snapshot, side, favSide, kind);
      if (favSide) playScoreSound(snapshot, side);
    };
    const delay = Number(gmCfg().calloutDelaySeconds) || 0;
    if (delay > 0) setTimeout(fire, delay * 1000); else fire();
  }

  function isFavoriteTeam(g, side) {
    const favs = (state.config && state.config.favorites) || [];
    const abbr = (g[side].abbr || "").toLowerCase(), id = String(g[side].id || "").toLowerCase();
    return favs.some((f) => f.league === g.league && [abbr, id].includes((f.team || "").toLowerCase()));
  }

  const FG_ICON = '<svg viewBox="0 0 100 100">'
    + '<g class="fg-posts" stroke="#ffd23f" stroke-width="3.5" stroke-linecap="round" fill="none">'
    + '<path d="M50 100 V58 M34 58 H66 M34 58 V20 M66 58 V20"/></g>'
    + '<rect class="fg-flash" x="34" y="20" width="32" height="38" fill="rgba(255,255,255,0.35)"/>'
    + '<g class="fg-ball"><ellipse cx="50" cy="92" rx="7" ry="4.2" fill="#7a3b12" stroke="#f2e6d8" stroke-width="0.8"/>'
    + '<path d="M46 92h8" stroke="#f2e6d8" stroke-width="0.8"/></g></svg>';

  const ICONS = {
    football: '<svg viewBox="0 0 100 100"><ellipse cx="50" cy="50" rx="46" ry="27" fill="#7a3b12" stroke="#f2e6d8" stroke-width="3"/><path d="M30 50h40M38 43v14M46 43v14M54 43v14M62 43v14" stroke="#f2e6d8" stroke-width="3" stroke-linecap="round"/></svg>',
    hockey: '<svg viewBox="0 0 100 100">'
      + '<defs><radialGradient id="gl" cx="40%" cy="35%" r="65%"><stop offset="0" stop-color="#ffb3b3"/><stop offset="0.35" stop-color="#ff1a1a"/><stop offset="1" stop-color="#7a0000"/></radialGradient></defs>'
      + '<rect x="18" y="72" width="64" height="12" rx="3" fill="#2b2b2b" stroke="#555" stroke-width="2"/>'
      + '<rect x="28" y="64" width="44" height="10" rx="2" fill="#3a3a3a"/>'
      + '<path d="M26 66 V40 a24 24 0 0 1 48 0 V66 Z" fill="url(#gl)" stroke="#ff6666" stroke-width="2"/>'
      + '<path d="M34 44 a16 16 0 0 1 12 -14" fill="none" stroke="#fff" stroke-opacity="0.7" stroke-width="3" stroke-linecap="round"/>'
      + '<path d="M26 52 h48 M26 59 h48" stroke="#5a0000" stroke-width="1.5" stroke-opacity="0.6"/>'
      + '</svg>',
    baseball: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" fill="#f6f1e7" stroke="#ccc" stroke-width="2"/><path d="M22 14q28 36 0 72M78 14q-28 36 0 72" fill="none" stroke="#c0392b" stroke-width="4"/><path d="M26 22l8 4M24 32l8 3M24 44l8 1M24 56l8-1M24 68l8-3M26 78l8-4M74 22l-8 4M76 32l-8 3M76 44l-8 1M76 56l-8-1M76 68l-8-3M74 78l-8-4" stroke="#c0392b" stroke-width="2.5" stroke-linecap="round"/></svg>',
    soccer: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" fill="#fafafa" stroke="#ccc" stroke-width="2"/><polygon points="50,28 68,41 61,62 39,62 32,41" fill="#111"/><path d="M50 28V10M68 41l17-6M61 62l11 14M39 62L28 76M32 41l-17-6" stroke="#111" stroke-width="5"/></svg>',
    basketball: '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" fill="#e8742c" stroke="#8a3f10" stroke-width="2"/><path d="M50 6v88M6 50h88M18 18q32 32 64 64M82 18q-32 32-64 64" fill="none" stroke="#3a1a08" stroke-width="3"/></svg>',
  };

  let calloutTimer = null;
  function showCallout(word, g, side, favSide, kind) {
    const c = $("#callout");
    const t = g[side];
    c.className = "callout"; // drop period/win/loss/has-video modes
    c.querySelectorAll(".period-score, .period-bar, .fireworks").forEach((e) => e.remove());
    c.style.setProperty("--callout-rgb", teamRgb(t));
    c.dataset.sport = g.sport;
    c.dataset.kind = kind || "score";
    c.querySelector(".callout-word").textContent = word;
    c.querySelector(".callout-sub").textContent = g.shortName + "  ·  " + g.away.score + "–" + g.home.score + (g.detail ? "  ·  " + g.detail : "");
    // restart the CSS animations by re-creating the animated nodes
    const icon = c.querySelector(".callout-icon");
    icon.innerHTML = kind === "fieldgoal" ? FG_ICON : kind === "safety" ? "" : (ICONS[g.sport] || "");
    const conf = c.querySelector(".callout-confetti");
    conf.innerHTML = "";
    const colors = ["#" + (t.color || "ffffff"), "#" + (t.altColor || "ffffff"), "#ffffff"];
    const n = kind === "fieldgoal" ? (favSide ? 30 : 15) : (favSide ? 70 : 35);
    for (let i = 0; i < n; i++) {
      const p = el("i");
      p.style.left = (Math.random() * 100) + "%";
      p.style.background = colors[i % colors.length];
      p.style.animationDelay = (Math.random() * 1.2) + "s";
      p.style.animationDuration = (2.4 + Math.random() * 1.6) + "s";
      p.style.transform = "rotate(" + (Math.random() * 360) + "deg)";
      conf.appendChild(p);
    }
    c.classList.add("hidden");
    void c.offsetWidth;
    c.classList.remove("hidden");
    clearTimeout(calloutTimer);
    calloutTimer = setTimeout(() => c.classList.add("hidden"), favSide ? 9000 : 5000);
  }

  // Sound on a favourite's score. "sound" on the favourite, else gameMode.sound:
  //   "builtin" (default): a synthesized goal horn + crowd, or the ballpark "Charge!" for baseball
  //   "sounds/bills.mp3": a file you put under static/sounds/
  //   "" or "none": silent
  function favoriteFor(g, side) {
    const favs = (state.config && state.config.favorites) || [];
    const abbr = (g[side].abbr || "").toLowerCase(), id = String(g[side].id || "").toLowerCase();
    return favs.find((f) => f.league === g.league && [abbr, id].includes((f.team || "").toLowerCase())) || null;
  }

  // A favourite with "video": "media/sabres.mp4" plays that clip full-screen on its score, with the
  // clip's own audio (set "videoMuted": true to keep the synth horn instead). Ends when the clip
  // ends or after "videoSeconds", whichever is first.
  let videoTimer = null;
  function showVideoCallout(word, g, side, fav) {
    if (takeoverShowing()) return;
    const c = $("#callout");
    const v = $("#callout-video");
    const t = g[side];
    c.style.setProperty("--callout-rgb", teamRgb(t));
    c.dataset.sport = g.sport;
    c.querySelector(".callout-word").textContent = word;
    c.querySelector(".callout-sub").textContent = g.shortName + "  ·  " + g.away.score + "–" + g.home.score + (g.detail ? "  ·  " + g.detail : "");
    c.querySelector(".callout-icon").innerHTML = "";
    c.querySelector(".callout-confetti").innerHTML = "";
    c.querySelectorAll(".period-score, .period-bar, .fireworks").forEach((e) => e.remove());
    c.className = "callout";
    c.classList.add("has-video");
    v.classList.remove("hidden");
    v.muted = !!fav.videoMuted;
    v.volume = gmCfg().soundVolume == null ? 0.8 : Math.max(0, Math.min(1, Number(gmCfg().soundVolume)));
    v.src = fileUrl(fav.video);
    c.classList.remove("hidden");
    clearTimeout(calloutTimer); clearTimeout(videoTimer);
    let cancelFade = null;
    const done = () => { if (cancelFade) cancelFade(); v.pause(); v.removeAttribute("src"); v.load(); v.style.opacity = ""; v.classList.add("hidden"); c.classList.remove("has-video"); c.classList.add("hidden"); };
    v.onended = done;
    v.onerror = () => { done(); showCallout(word, g, side, true); playScoreSound(g, side); }; // bad file: fall back to the normal callout
    const secs = fav.videoSeconds != null ? Number(fav.videoSeconds) : soundLimits(fav).secs;
    const fade = fav.videoFadeSeconds != null ? Number(fav.videoFadeSeconds) : soundLimits(fav).fade;
    cancelFade = capAndFade(v, secs, fade, done);
    videoTimer = setTimeout(done, (secs + 0.5) * 1000);
    v.play().catch(() => { /* autoplay blocked: the clip still shows its first frame until the timer */ });
    if (fav.videoMuted) playScoreSound(g, side);
  }

  function playScoreSound(g, side) {
    if (takeoverShowing()) return;
    const fav = favoriteFor(g, side) || {};
    const cfg = gmCfg();
    const src = fav.sound != null ? fav.sound : (cfg.sound == null ? "builtin" : cfg.sound);
    const vol = cfg.soundVolume == null ? 0.8 : Math.max(0, Math.min(1, Number(cfg.soundVolume)));
    if (!src || src === "none" || vol === 0) return;
    if (src === "builtin") { playBuiltinSound(g.sport, vol); return; }
    // a file: mp3/ogg/wav, or a video file for its audio track only (the animation still plays)
    stopCurrentSound();
    try {
      const a = new Audio(fileUrl(src));
      a.volume = vol;
      const lim = soundLimits(fav);
      const cancel = capAndFade(a, lim.secs, lim.fade, () => { if (currentSound && currentSound.el === a) currentSound = null; });
      currentSound = { el: a, cancel: cancel };
      a.onended = () => { cancel(); if (currentSound && currentSound.el === a) currentSound = null; };
      a.play().catch(() => {});
      window.SportsHubPage && (window.SportsHubPage._lastAudio = a);
    } catch (e) { /* no audio */ }
  }

  // Cap and fade: stop a media element after `secs`, fading its volume over the last `fade`
  // seconds (and the element's opacity if it is visible). Returns a cancel function.
  function capAndFade(media, secs, fade, onDone) {
    const total = Math.max(0.5, Number(secs) || 0);
    const f = Math.min(total, Math.max(0, Number(fade) || 0));
    const startVol = media.volume;
    let iv = null;
    const t1 = setTimeout(() => {
      const t0 = Date.now();
      iv = setInterval(() => {
        const k = Math.min(1, (Date.now() - t0) / (f * 1000 || 1));
        try { media.volume = startVol * (1 - k); } catch (e) { /* ignore */ }
        if (media.style) media.style.opacity = String(1 - k);
        if (k >= 1) { clearInterval(iv); try { media.pause(); } catch (e) { /* ignore */ } if (media.style) media.style.opacity = ""; if (onDone) onDone(); }
      }, 50);
    }, Math.max(0, (total - f) * 1000));
    return () => { clearTimeout(t1); if (iv) clearInterval(iv); };
  }

  function soundLimits(fav) {
    const cfg = gmCfg();
    return {
      secs: fav && fav.soundSeconds != null ? fav.soundSeconds : (cfg.soundSeconds == null ? 20 : cfg.soundSeconds),
      fade: fav && fav.soundFadeSeconds != null ? fav.soundFadeSeconds : (cfg.soundFadeSeconds == null ? 3 : cfg.soundFadeSeconds),
    };
  }

  let currentSound = null; // {el, cancel}
  function stopCurrentSound() {
    if (!currentSound) return;
    currentSound.cancel();
    try { currentSound.el.pause(); } catch (e) { /* ignore */ }
    currentSound = null;
  }

  // ---- synthesized celebration sounds (Web Audio, no files)
  let audioCtx = null;
  function audio() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    return audioCtx;
  }
  // browsers may keep audio suspended until the first key press; the remote provides one soon enough
  document.addEventListener("keydown", () => { if (audioCtx && audioCtx.state === "suspended") audioCtx.resume().catch(() => {}); });

  function playBuiltinSound(sport, vol) {
    const ctx = audio();
    if (!ctx) return;
    const master = ctx.createGain();
    master.gain.value = vol;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12; comp.ratio.value = 6; comp.attack.value = 0.005; comp.release.value = 0.2;
    master.connect(comp); comp.connect(ctx.destination);
    const t0 = ctx.currentTime + 0.02;
    if (sport === "baseball") { playCharge(ctx, master, t0); playCrowd(ctx, master, t0 + 1.4, 2.2, 0.3); return; }
    const len = sport === "hockey" ? 2.6 : 1.8;
    playHorn(ctx, master, t0, len);
    playCrowd(ctx, master, t0 + 0.15, len + 1.8, 0.35);
  }

  // Goal horn: two detuned sawtooth voices a fifth apart with a slow swell, like an arena horn.
  function playHorn(ctx, out, t0, len) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.16, t0 + 0.12);
    g.gain.setValueAtTime(0.16, t0 + len - 0.25);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 1400; lp.Q.value = 2;
    g.connect(lp); lp.connect(out);
    [[146.8, 0], [146.8, 4], [220, -3], [293.7, 2]].forEach(([f, det]) => {
      const o = ctx.createOscillator();
      o.type = "sawtooth"; o.frequency.value = f; o.detune.value = det;
      o.frequency.setValueAtTime(f * 0.97, t0);
      o.frequency.exponentialRampToValueAtTime(f, t0 + 0.25);
      o.connect(g); o.start(t0); o.stop(t0 + len + 0.05);
    });
  }

  // Crowd: band-passed noise with a swell and long tail.
  function playCrowd(ctx, out, t0, len, level) {
    const n = Math.floor(ctx.sampleRate * len);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < n; i++) { const w = Math.random() * 2 - 1; last = 0.96 * last + 0.04 * w; d[i] = last * 6 + w * 0.15; }
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 700; bp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(level, t0 + 0.5);
    g.gain.setValueAtTime(level, t0 + len * 0.45);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
    src.connect(bp); bp.connect(g); g.connect(out);
    src.start(t0); src.stop(t0 + len + 0.05);
  }

  // Ballpark organ "Charge!": G C E G E G
  function playCharge(ctx, out, t0) {
    const notes = [[392, 0.13], [523.3, 0.13], [659.3, 0.13], [784, 0.3], [659.3, 0.16], [784, 0.5]];
    let t = t0;
    notes.forEach(([f, dur], i) => {
      [1, 2, 3].forEach((h) => {
        const o = ctx.createOscillator(); const g = ctx.createGain();
        o.type = h === 1 ? "square" : "sine"; o.frequency.value = f * h;
        const lv = (h === 1 ? 0.18 : 0.08) / h;
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(lv, t + 0.02);
        g.gain.setValueAtTime(lv, t + dur - 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        o.connect(g); g.connect(out); o.start(t); o.stop(t + dur + 0.02);
      });
      t += dur + (i === 3 ? 0.05 : 0.02);
    });
  }

  // Demo callouts: press 0 on the page, or open /?demo=score to play every sport once.
  const DEMO_SPORTS = ["football", "fieldgoal", "hockey", "baseball", "soccer", "halftime", "win"]; // basketball never calls out: too frequent
  let demoIndex = 0;
  // demoCallout(sport, team): team is a favourite's abbreviation or id ("buf", "wyo", "2751");
  // with a team the sport comes from that favourite's league unless given.
  const LEAGUE_SPORT = { nfl: "football", cfb: "football", nhl: "hockey", mlb: "baseball", nba: "basketball", ncaam: "basketball", wnba: "basketball", mls: "soccer", epl: "soccer" };
  function demoCallout(sport, teamKey) {
    if (["fieldgoal", "touchdown", "halftime", "period", "win", "loss"].includes(sport)) { demoEventCallout(sport, teamKey); return; }
    const favs = (state.config && state.config.favorites) || [];
    let fav = null;
    if (teamKey) fav = favs.find((f) => String(f.team || "").toLowerCase() === String(teamKey).toLowerCase()) || null;
    if (fav && !sport) sport = LEAGUE_SPORT[fav.league] || "hockey";
    sport = sport || DEMO_SPORTS[demoIndex++ % DEMO_SPORTS.length];
    // use the real team from My Teams when we have it (name, colours, logo), else a stand-in
    const mt = ((state.myteams && state.myteams.teams) || []).find((t) => fav && t.league === fav.league &&
      [String(t.abbr || "").toLowerCase(), String(t.id || "").toLowerCase()].includes(String(fav.team).toLowerCase()));
    let t;
    if (fav) {
      t = mt ? { abbr: mt.abbr, id: mt.id, short: mt.short || mt.name, color: mt.color || "ffc425", altColor: mt.altColor || "ffffff", logo: mt.logo }
             : { abbr: String(fav.team).toUpperCase(), id: String(fav.team), short: String(fav.team).toUpperCase(), color: "ffc425", altColor: "492f24" };
    } else {
      const live = allGames().find((g) => g.favorite) || allGames()[0];
      const team = live ? (isFavoriteTeam(live, "away") ? live.away : live.home) : null;
      t = team || { abbr: (favs[0] && favs[0].team || "HOME").toUpperCase(), short: "Home Team", color: "ffc425", altColor: "492f24" };
      if (!fav && live && live.favorite) fav = favoriteFor(live, isFavoriteTeam(live, "away") ? "away" : "home");
    }
    const g = { sport: sport, league: "demo", id: "demo", shortName: (t.abbr || "HOME") + " vs OPP", detail: "Demo",
                away: t, home: { abbr: "OPP", short: "Visitors", color: "334455", altColor: "ffffff", score: "0" }, favorite: true };
    g.away = Object.assign({}, t, { score: sport === "football" ? "7" : "1" });
    const word = scoreWord(g, sport === "football" ? 7 : 1) || "Score";
    g.league = fav ? fav.league : ((favs[0] && favs[0].league) || "demo");
    if (fav && fav.video) { showVideoCallout(word + " " + (t.short || t.abbr), g, "away", fav); return; }
    showCallout(word + " " + (t.short || t.abbr), g, "away", true);
    playScoreSound(g, "away");
  }
  function demoEventCallout(kind, teamKey) {
    const favs = (state.config && state.config.favorites) || [];
    const fav = teamKey ? favs.find((f) => String(f.team || "").toLowerCase() === String(teamKey).toLowerCase()) : favs[0];
    if (!fav) return;
    const mt = ((state.myteams && state.myteams.teams) || []).find((t) => t.league === fav.league &&
      [String(t.abbr || "").toLowerCase(), String(t.id || "").toLowerCase()].includes(String(fav.team).toLowerCase()));
    const me = mt ? { abbr: mt.abbr, id: mt.id, short: mt.short || mt.name, color: mt.color || "ffc425", altColor: mt.altColor || "ffffff", logo: mt.logo }
                  : { abbr: String(fav.team).toUpperCase(), id: String(fav.team), short: String(fav.team).toUpperCase(), color: "ffc425", altColor: "492f24" };
    const sport = LEAGUE_SPORT[fav.league] || "football";
    const opp = { abbr: "OPP", short: "Visitors", color: "334455", altColor: "ffffff", score: "17" };
    const g = { sport: sport, league: fav.league, leagueLabel: fav.league.toUpperCase(), id: "demo", shortName: "OPP @ " + me.abbr,
                state: "in", period: 2, clock: "0:00", detail: "Halftime", home: Object.assign({ score: "21" }, me), away: opp, favorite: true };
    if (kind === "fieldgoal" || kind === "touchdown" || kind === "safety") {
      const w = kind === "fieldgoal" ? "Field goal" : kind === "touchdown" ? "Touchdown" : "Safety";
      showCallout(w + " " + me.short, g, "home", true, kind); playScoreSound(g, "home"); return;
    }
    if (kind === "halftime") { showPeriodCallout("Halftime", g); return; }
    if (kind === "period") { showPeriodCallout("End of " + periodWord(g, 1), g); return; }
    if (kind === "win") { g.state = "post"; g.home.winner = true; showFinalCallout(g); return; }
    if (kind === "loss") { g.state = "post"; g.away.score = "28"; g.away.winner = true; showFinalCallout(g); return; }
  }

  function maybeRunDemo() {
    const q = new URLSearchParams(location.search);
    if (q.get("demo") !== "score") return;
    const team = q.get("team");
    if (q.get("event")) { setTimeout(() => demoEventCallout(q.get("event"), team), 2500); return; }
    if (team) { setTimeout(() => demoCallout(q.get("sport") || null, team), 2500); return; }
    let i = 0;
    const next = () => { if (i < DEMO_SPORTS.length) { demoCallout(DEMO_SPORTS[i++]); setTimeout(next, 7000); } };
    setTimeout(next, 1500);
  }

  // Auto takeover: a favourite is live and the remote has been idle -> show the board.
  function gameModeTick() {
    const cfg = gmCfg();
    const idleMs = Date.now() - state.lastKeyAt;
    if (state.gm.active) {
      const g = gmGame();
      if (!g) { exitGameMode(); return; }
      if (g.state === "post" && state.gm.finalAt && Date.now() - state.gm.finalAt > (cfg.exitAfterFinalSeconds || 120) * 1000) {
        const others = liveFavorites();
        if (others.length) enterGameMode(others[0]); else exitGameMode();
        return;
      }
      // Favourites are a priority list: while the board is showing a lower-priority game and a
      // higher-priority favourite is live, switch to it (only when the remote is idle).
      const top = liveFavorites()[0];
      if (top && idleMs > 30000 && (top.id !== g.id || top.league !== g.league) && favRank(top) < favRank(g)) {
        enterGameMode(top);
        return;
      }
      if (cfg.rotateSeconds && idleMs > 30000 && Date.now() - state.gm.lastRotate > cfg.rotateSeconds * 1000) {
        const pool = liveFavorites();
        if (pool.length > 1) cycleGameMode(1);
      }
      return;
    }
    if (cfg.auto === false || state.overlayOpen || (window.SportsHubSettings && window.SportsHubSettings.isOpen())) return;
    if (idleMs < (cfg.idleSeconds || 60) * 1000) return;
    const live = liveFavorites();
    if (live.length) enterGameMode(live[0]);
  }

  // ------------------------------------------------------------------ misc
  let toastTimer = null;
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add("hidden"), 2500);
  }

  // The stick's WebView occasionally scrolled the page so the header sat above the screen until a
  // re-layout. Keep the document pinned at the top whatever tries to move it.
  function pinTop() { if (window.scrollX || window.scrollY) window.scrollTo(0, 0); const b = document.body; if (b.scrollTop) b.scrollTop = 0; const d = document.documentElement; if (d.scrollTop) d.scrollTop = 0; }
  window.addEventListener("scroll", pinTop, { passive: true });
  window.addEventListener("resize", pinTop);
  window.addEventListener("load", () => { pinTop(); setTimeout(pinTop, 500); setTimeout(pinTop, 2000); });

  async function boot() {
    tickClock();
    setInterval(tickClock, 1000);
    document.addEventListener("keydown", onKey);
    try { await loadConfig(); } catch (e) { toast("Server unreachable"); }
    await loadToday();
    loadMyTeams();
    loadNews();
    loadFantasy();
    setInterval(loadMyTeams, 15 * 60 * 1000);
    setInterval(loadNews, 10 * 60 * 1000);
    setInterval(loadFantasy, 2 * 60 * 1000);
    setInterval(idleTick, 1000);
    setInterval(gameModeTick, 5000);
    setInterval(() => { if (state.gm.active) loadGameDetails(); }, Math.max(15, gmCfg().refreshSeconds || 15) * 1000);
    document.addEventListener("visibilitychange", () => { if (document.hidden) return;
      pinTop();
      loadToday();
      // a takeover was just shown for the first time, or its week is up
      if (state.config && hasTakeover() !== !!$("#dock [data-builtin=takeover]")) renderDock();
    });
    maybeRunDemo();
  }

  boot();
})();

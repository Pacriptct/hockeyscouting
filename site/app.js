// Wittenberg recruiting board. Data comes from data/prospects.json (rebuilt
// every day). On the homelab you sign in: statuses and IG handles are shared between
// everyone, your notes and message templates are yours. Elsewhere it all stays in this browser.

const STATUSES = [
  ["", "Not reviewed"],
  ["verified", "Good fit"],
  ["contacted", "DM'd"],
  ["talking", "Replied"],
  ["visit", "Visit / applied"],
  ["pass", "Pass"],
];
const STATUS_LABEL = Object.fromEntries(STATUSES);
const PAGE = 100;
const FOLLOW_UP_DAYS = 5;

const DEFAULT_TEMPLATES = {
  subject: "Wittenberg Hockey",
  email:
`Hey {first},

My name's {me} and I play hockey at Wittenberg University in Springfield, Ohio. I've been helping our program connect with some potential recruits, and I came across you while looking at players for upcoming classes. I saw your season with {team} in the {league}.

I think Wittenberg could be worth checking out for you. We've got a great group of guys, a competitive hockey program, and a lot of opportunity to come in and make an impact.

If you're still figuring out your plans for college hockey, I'd be happy to tell you more about the program, what it's like being a player here, and get you connected with our coaching staff if you're interested.

Let me know, I'd be happy to answer any questions you have!

{me}
Wittenberg University Hockey`,
  dm:
`Hey {first}, what's up man! My name's {me} and I play hockey at Wittenberg University. I've been helping our program connect with some potential recruits, and I came across you while looking at players for upcoming classes.

I wanted to reach out because I think Wittenberg could be worth checking out for you. We've got a great group of guys, a competitive hockey program, and a lot of opportunity to come in and make an impact.

If you're still figuring out your plans for college hockey, I'd be happy to tell you more about the program, what it's like being a player here, and get you connected with our coaching staff if you're interested.

Let me know man, I'd be happy to answer any questions you have!`,
  followup:
`Hey {first}, just wanted to follow up on my message about Wittenberg. No pressure at all, but if you're still figuring out where you want to play college hockey I'd love to tell you more about it. Let me know man!`,
};

// earlier default texts - if a browser still has one of these saved, swap in
// the current default instead of keeping the old wording
const OLD_DEFAULTS = {
  subject: ["Wittenberg Hockey - {first}"],
  email: [`Hi {first},

My name is {coach} and I'm with the men's hockey program at Wittenberg University in Springfield, Ohio. I've been following your season with {team} in the {league} and I like what I'm seeing.

Wittenberg is a growing program, currently ACHA D2 with plans to move to NCAA D3, and we're looking for {position}s who want to play college hockey and get a great education.

I'd love to set up a call to tell you more about the program and hear about your plans for next year. What's the best way to reach you?

Thanks,
{coach}
Wittenberg University Men's Hockey
{coach_email} {coach_phone}`],
  dm: [`Hey {first}, {coach} here with Wittenberg University hockey (Ohio). Been watching your year with {team} and would love to talk about playing college hockey for us. What's the best email or number to reach you?`],
  followup: [`Hey {first}, just following up on my message about Wittenberg hockey. We're building something special as we move toward NCAA D3 and think you'd be a great fit. Would you be open to a quick call this week?`],
};

const POS_WORD = { F: "forward", D: "defenseman", G: "goalie" };

let ME = null;                     // {user, name} once signed in on the homelab
// each login keeps its own copy in the browser, so sharing a laptop doesn't mix up notes
const nsKey = (k) => (ME ? `${k}@${ME.user}` : k);
const store = {
  get(k, d) { try { const v = localStorage.getItem(nsKey(k)); return v ? JSON.parse(v) : d; } catch { return d; } },
  raw(k, v) { try { localStorage.setItem(nsKey(k), JSON.stringify(v)); } catch {} },
  set(k, v) {
    this.raw(k, v);
    if (k === "wu-templates") this.raw("wu-templates-ts", Date.now());
    if (k === "wu-tracking" || k === "wu-templates") sync.push();
  },
};

// ---------- sync across devices ----------
// Served from the homelab, the board has a small API at api/state that keeps statuses, notes and
// templates in one place, so phone and laptop show the same board. Anywhere else (GitHub Pages, a
// local file) that request fails and everything simply stays in this browser like before.
const sync = {
  on: false, timer: null,
  merge(remote) {
    let changed = false;
    for (const [id, r] of Object.entries(remote.tracking || {})) {
      const l = tracking[id];
      if (!l || (r.ts || 0) > (l.ts || 0)) { tracking[id] = r; changed = true; }
    }
    if (changed) store.raw("wu-tracking", tracking);
    if (remote.templates && (remote.templates_ts || 0) > store.get("wu-templates-ts", 0)) {
      templates = { ...DEFAULT_TEMPLATES, ...remote.templates };
      store.raw("wu-templates", templates); store.raw("wu-templates-ts", remote.templates_ts);
      if (typeof loadTemplateForm === "function") loadTemplateForm();
      changed = true;
    }
    return changed;
  },
  async pull() {
    try {
      const r = await fetch(`api/state?ts=${Date.now()}`, { cache: "no-store" });
      if (r.status === 401) { showLogin(); return false; }
      if (!r.ok) return false;
      const fresh = this.merge(await r.json());
      this.on = true;
      if (fresh && DATA.players.length) { renderBoard(); renderPipeline(); }
      return true;
    } catch { return false; }
  },
  push() {
    if (!this.on) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      fetch("api/state", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tracking, templates, templates_ts: store.get("wu-templates-ts", 0) }) })
        .then((r) => { if (r.status === 401) showLogin(); }).catch(() => {});
    }, 600);
  },
};

let DATA = { players: [], sources: [], program: {} };
let tracking = store.get("wu-tracking", {});   // id -> {status, note, updated, by}
function localTemplates() {
  const saved = store.get("wu-templates", {});
  for (const [k, olds] of Object.entries(OLD_DEFAULTS)) if (olds.includes(saved[k])) delete saved[k];
  return { ...DEFAULT_TEMPLATES, ...saved };
}
let templates = localTemplates();
// the name that goes in your messages: your own setting, else your login name
const myName = () => templates.coach || (ME ? ME.name : DATA.program.coach_name) || "";
const progVal = (k) => (ME ? "" : DATA.program[k] || "");   // config contact details are the owner's, not everyone's
let sortKey = "score", sortDir = -1, shown = PAGE;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.classList.add("show");
  // an open popup sits on top of the page, so the toast has to live inside it
  const open = document.querySelector("dialog[open]");
  const home = open || document.body;
  if (t.parentElement !== home) home.appendChild(t);
  clearTimeout(toast.timer); toast.timer = setTimeout(() => t.classList.remove("show"), 1800);
}


let quick = "";                 // quick filter chip: "", new, needs-ig, has-ig, follow, top
let navList = [], navIdx = -1;  // the list the open player card steps through with Prev / Next

function track(id) { return tracking[id] || {}; }
// "@jdoe", "instagram.com/jdoe/?igsh=…", "jdoe" -> "jdoe"; numbers and junk -> ""
function cleanHandle(v) {
  const h = String(v || "").trim().replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, "").replace(/^@+/, "").split(/[/?#\s]/)[0];
  return /^[A-Za-z0-9._]{2,30}$/.test(h) && /[A-Za-z]/.test(h) ? h : "";
}
const igHandle = (p) => cleanHandle(track(p.id).ig) || cleanHandle(p.socials?.instagram);
const igUrl = (h) => `https://www.instagram.com/${encodeURIComponent(h)}/`;

// ---------- IG suggestions ----------
// The homelab searches for each player's Instagram in the background (top prospects, new players
// and anyone you've marked) and ranks the accounts it finds. They're only suggestions: you pick.
let IG = {};                                   // id -> {ts, cands: [{h, conf, why}]}
const SUGGEST_MIN = 60;                        // below this it's a guess, not a suggestion
const igCands = (id) => (IG[id]?.cands || []).filter((c) => !(track(id).ig_no || []).includes(c.h));
const igSuggest = (p) => (igHandle(p) ? null : igCands(p.id).find((c) => c.conf >= SUGGEST_MIN) || null);
async function loadIg() {
  try {
    const r = await fetch(`api/ig?ts=${Date.now()}`, { cache: "no-store" });
    if (r.ok) IG = await r.json();
  } catch {}
}
// dates are stored as local YYYY-MM-DD so "today" matches the coach's clock
const localToday = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
const daysSince = (d) => d ? Math.round((Date.parse(localToday() + "T00:00:00") - Date.parse(d + "T00:00:00")) / 86400000) : null;
function followUpDue(p) {
  const t = track(p.id);
  return t.status === "contacted" && t.dm_date && daysSince(t.dm_date) >= FOLLOW_UP_DAYS;
}
function setTrack(id, patch) {
  tracking[id] = { ...track(id), ...patch, updated: localToday(), ts: Date.now() };
  store.set("wu-tracking", tracking);
}

function statLine(p) {
  if (p.position === "G") {
    return [p.gp != null && `${p.gp} GP`, p.gaa != null && `${p.gaa.toFixed(2)} GAA`,
      p.sv_pct != null && `${p.sv_pct.toFixed(3)} SV%`].filter(Boolean).join(" · ");
  }
  return [p.gp != null && `${p.gp} GP`, p.pts != null && `${p.g ?? "-"}-${p.a ?? "-"}-${p.pts}`,
    p.ppg != null && `${p.ppg} PPG`].filter(Boolean).join(" · ");
}
const pill = (s) => `<span class="pill ${s >= 80 ? "t1" : s >= 60 ? "t2" : ""}">${Math.round(s)}</span>`;

// ---------------------------------------------------------------- filters
const QUICK = [
  ["", "Everyone"],
  ["top", "Top 100"],
  ["new", "New today"],
  ["fit-no-ig", "Good fit, no IG yet"],
  ["suggested", "IG suggested"],
  ["auto-ig", "Auto IG to check"],
  ["has-ig", "Has IG"],
  ["follow", "Follow-ups due"],
  ["talking", "Talking"],
];
function quickTest(k, p) {
  const s = track(p.id).status || "";
  switch (k) {
    case "new": return !!p.new;
    case "fit-no-ig": return s === "verified" && !igHandle(p);
    case "has-ig": return !!igHandle(p);
    case "suggested": return !!igSuggest(p);
    case "auto-ig": return !!(track(p.id).ig_auto && igHandle(p));
    case "follow": return followUpDue(p);
    case "talking": return s === "talking" || s === "visit";
    default: return true;
  }
}

function fillSelect(sel, values, label = (v) => v) {
  const el = $(sel);
  values.forEach((v) => { const o = document.createElement("option"); o.value = v; o.textContent = label(v); el.appendChild(o); });
}

function setupFilters() {
  const uniq = (f) => [...new Set(DATA.players.map(f).filter(Boolean))].sort();
  STATUSES.forEach(([v, l]) => {
    const o = document.createElement("option"); o.value = v || "none"; o.textContent = l; $("#f-status").appendChild(o);
  });
  fillSelect("#f-level", uniq((p) => p.level));
  fillSelect("#f-league", uniq((p) => p.league));
  fillSelect("#f-year", uniq((p) => p.birth_year).reverse(), (y) => `Born ${y}`);
  ["#q", "#f-status", "#f-pos", "#f-level", "#f-league", "#f-year", "#f-hide-pass"].forEach((s) =>
    $(s).addEventListener("input", () => { shown = PAGE; renderBoard(); }));
}

function clearFilters() {
  ["#q", "#f-status", "#f-pos", "#f-level", "#f-league", "#f-year"].forEach((s) => { $(s).value = ""; });
  $("#f-hide-pass").checked = true;
  quick = ""; shown = PAGE; renderBoard();
}

// everything except the quick chip, so chip counts show what each chip would give you
function baseFiltered() {
  const q = $("#q").value.trim().toLowerCase();
  const st = $("#f-status").value, pos = $("#f-pos").value, lvl = $("#f-level").value;
  const lg = $("#f-league").value, yr = $("#f-year").value;
  const hidePass = $("#f-hide-pass").checked;
  return DATA.players.filter((p) => {
    const s = track(p.id).status || "";
    if (q && ![p.name, p.team, p.league, p.hometown, igHandle(p)].join(" ").toLowerCase().includes(q)) return false;
    if (st && (st === "none" ? s !== "" : s !== st)) return false;
    if (hidePass && s === "pass" && st !== "pass") return false;
    if (pos && p.position !== pos) return false;
    if (lvl && p.level !== lvl) return false;
    if (lg && p.league !== lg) return false;
    if (yr && String(p.birth_year) !== yr) return false;
    return true;
  });
}

function sortRows(rows) {
  return rows.sort((a, b) => {
    let x = a[sortKey], y = b[sortKey];
    if (x == null) return 1; if (y == null) return -1;
    if (typeof x === "string") return sortDir * x.localeCompare(y);
    return sortDir * (x - y);
  });
}

function filtered() {
  const base = baseFiltered();
  if (quick === "top") return sortRows([...base].sort((a, b) => b.score - a.score).slice(0, 100));
  return sortRows(base.filter((p) => quickTest(quick, p)));
}

// ---------------------------------------------------------------- board
function renderSummary() {
  const ps = DATA.players;
  const marked = Object.values(tracking).filter((t) => t.status && t.status !== "pass").length;
  const cards = [
    ["", ps.length.toLocaleString(), "prospects"],
    ["new", ps.filter((p) => p.new).length, "new today"],
    ["has-ig", ps.filter((p) => igHandle(p)).length, "with Instagram"],
    ["follow", ps.filter(followUpDue).length, "follow-ups due"],
    ["pipeline", marked, "in your pipeline"],
  ];
  $("#summary").innerHTML = cards.map(([k, n, l]) =>
    `<button data-k="${k}" class="${k === "follow" && n ? "hot" : ""} ${k && k === quick ? "on" : ""}"><b>${n}</b><span>${l}</span></button>`).join("");
}

function renderChips(base) {
  $("#chips").innerHTML = QUICK.map(([k, l]) => {
    const n = k === "top" ? Math.min(100, base.length) : k ? base.filter((p) => quickTest(k, p)).length : base.length;
    return `<button data-k="${k}" class="${k === quick ? "on" : ""}" role="tab" aria-selected="${k === quick}">${l}<i>${n.toLocaleString()}</i></button>`;
  }).join("");
}

function igCell(p) {
  const h = igHandle(p);
  if (h && track(p.id).ig_auto) return `<a class="ig have auto" href="${esc(igUrl(h))}" target="_blank" rel="noopener" data-stop title="Saved automatically from a strong match. Open his card to confirm">@${esc(h)}</a>`;
  if (h) return `<a class="ig have" href="${esc(igUrl(h))}" target="_blank" rel="noopener" data-stop>@${esc(h)}</a>`;
  const s = igSuggest(p);
  if (s) return `<span class="ig maybe" data-find="${p.id}" title="Suggested match, ${s.conf}% sure. Tap to check it">@${esc(s.h)}?</span>`;
  return `<span class="ig find" data-find="${p.id}">Find IG</span>`;
}

function renderBoard() {
  const base = baseFiltered();
  const rows = filtered();
  renderChips(base);
  renderSummary();
  $("#count").textContent = `${rows.length.toLocaleString()} player${rows.length === 1 ? "" : "s"}` +
    (rows.length > shown ? ` · showing ${shown}` : "");
  $("#empty").hidden = rows.length > 0;
  $("#grid tbody").innerHTML = rows.slice(0, shown).map((p) => {
    const s = track(p.id).status || "";
    return `<tr data-id="${p.id}">
      <td>${pill(p.score)}</td>
      <td><span class="name">${esc(p.name)}</span>${p.new ? '<span class="badge new">New</span>' : ""}${followUpDue(p) ? '<span class="badge follow">Follow up</span>' : ""}
        <div class="sub">${esc(POS_WORD[p.position] || "?")} · ${p.birth_year || "?"}${p.hometown ? ` · ${esc(p.hometown)}` : ""}</div>
        <div class="sub show-sm-only">${esc(p.team)} · ${esc(p.league)}</div></td>
      <td class="hide-sm">${esc(p.team)}<div class="sub">${esc(p.league)} · ${esc(p.level)}</div></td>
      <td class="hide-sm">${statLine(p)}</td>
      <td>${igCell(p)}</td>
      <td class="hide-sm"><span class="status" data-s="${s}">${s ? STATUS_LABEL[s] : "—"}</span></td>
    </tr>`;
  }).join("");
  $("#more").hidden = rows.length <= shown;
  document.querySelectorAll("th[data-sort]").forEach((th) => {
    th.classList.toggle("sorted", th.dataset.sort === sortKey);
    th.classList.toggle("asc", th.dataset.sort === sortKey && sortDir === 1);
  });
}

// ---------------------------------------------------------------- outreach
const nameCase = (w) => (w && w === w.toUpperCase() ? w.toLowerCase().replace(/(^|[-' ])\w/g, (c) => c.toUpperCase()) : w);

function fill(tpl, p) {
  let [first, ...rest] = (p.first_name ? [p.first_name] : p.name.split(" "));
  first = nameCase(first);
  const vals = {
    first, last: nameCase(p.last_name || rest.join(" ")), name: nameCase(p.name), team: p.team || "your team",
    league: p.league || "", position: POS_WORD[p.position] || "player",
    coach: myName(),
    me: myName(),
    coach_email: templates.coach_email || progVal("coach_email"),
    coach_phone: templates.coach_phone || progVal("coach_phone"),
  };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vals ? vals[k] : m)).trim();
}

function igFinders(p) {
  const n = encodeURIComponent(`"${p.name}"`);
  return [
    ["Google his IG", `https://www.google.com/search?q=${n}+${encodeURIComponent(p.team || "hockey")}+site%3Ainstagram.com`],
    ["Search Instagram", `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(p.name)}`],
    ["Team's Instagram", `https://www.google.com/search?q=${encodeURIComponent(`"${p.team}" hockey instagram`)}`],
  ];
}

function links(p) {
  const n = encodeURIComponent(`"${p.name}"`);
  const nh = encodeURIComponent(`"${p.name}" hockey`);
  const out = [];
  if (p.profile_url) out.push(["League profile", p.profile_url]);
  out.push(["Elite Prospects", `https://www.eliteprospects.com/search/player?q=${encodeURIComponent(p.name)}`]);
  out.push(["X / Twitter", `https://www.google.com/search?q=${n}+hockey+site%3Ax.com+OR+site%3Atwitter.com`]);
  out.push(["Google", `https://www.google.com/search?q=${nh}+${encodeURIComponent(p.team || "")}`]);
  out.push(["Team staff", `https://www.google.com/search?q=${encodeURIComponent(`"${p.team}" ${p.league} hockey coaching staff contact`)}`]);
  if (p.socials?.x) out.unshift(["X: @" + p.socials.x, `https://x.com/${p.socials.x.replace(/^@/, "")}`]);
  return out;
}
const linkList = (arr) => arr.map(([l, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(l)}</a>`).join("");

function coachSet() {
  if (myName()) return true;
  const name = (prompt("Your name for the messages (e.g. Dylan McLean):") || "").trim();
  if (!name) { toast("Add your name in the Messages tab first"); return false; }
  templates = { ...templates, coach: name };
  store.set("wu-templates", templates);
  loadTemplateForm();
  return true;
}

// works without the clipboard API (http://, older browsers, some phones)
function copyFallback(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
  (document.querySelector("dialog[open]") || document.body).appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch {}
  ta.remove();
  return ok;
}

function flash(btn, label) {
  if (!btn) return;
  btn.dataset.label = btn.dataset.label || btn.textContent;
  btn.textContent = label;
  clearTimeout(btn.flashTimer);
  btn.flashTimer = setTimeout(() => { btn.textContent = btn.dataset.label; }, 1600);
}

function copy(text, what, btn) {
  // the fallback runs right inside the click, so it works even where the
  // clipboard API is blocked
  if (copyFallback(text)) { toast(`${what} copied`); flash(btn, "Copied ✓"); return; }
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text)
      .then(() => { toast(`${what} copied`); flash(btn, "Copied ✓"); })
      .catch(() => prompt(`Copy the ${what.toLowerCase()}:`, text));
    return;
  }
  prompt(`Copy the ${what.toLowerCase()}:`, text);
}

function dmInfo(x) {
  if (!x.dm_date) return "Not messaged yet.";
  const d = daysSince(x.dm_date);
  return `Messaged ${d === 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`} (${x.dm_date})` +
    (x.followups ? ` · ${x.followups} follow-up${x.followups > 1 ? "s" : ""}, last ${x.followup_date || ""}` : "") +
    (x.status === "contacted" && d >= FOLLOW_UP_DAYS ? " · time for a follow-up" : "");
}

function openDetail(id, list) {
  const p = DATA.players.find((x) => x.id === id);
  if (!p) return;
  if (list) navList = list;
  navIdx = navList.indexOf(id);
  const t = track(id);
  let status = t.status || "";
  const stats = p.position === "G"
    ? [["GP", p.gp], ["GAA", p.gaa?.toFixed(2)], ["SV%", p.sv_pct?.toFixed(3)]]
    : [["GP", p.gp], ["G", p.g], ["A", p.a], ["PTS", p.pts], ["PPG", p.ppg], ["+/-", p.plus_minus], ["PIM", p.pim]];
  const bio = [p.shoots && `Shoots ${p.shoots}`, p.height, p.weight && `${p.weight} lbs`, p.hometown, p.nationality, p.dob && `Born ${p.dob}`].filter(Boolean);
  const h0 = igHandle(p);
  const emailTo = t.email || p.email || "";

  $("#detail-body").innerHTML = `<div class="detail">
    <div class="d-head">
      ${pill(p.score)}
      <div>
        <h2>${esc(p.name)}${p.new ? ' <span class="badge new">New</span>' : ""}</h2>
        <div class="d-line">${esc(POS_WORD[p.position] ? POS_WORD[p.position][0].toUpperCase() + POS_WORD[p.position].slice(1) : "Position ?")} · ${p.birth_year || "birth year ?"} · <b>${esc(p.team)}</b> <span class="muted">(${esc(p.league)}, ${esc(p.level)})</span></div>
        <div class="muted small">${bio.map(esc).join(" · ")}</div>
      </div>
    </div>
    <div class="stats-grid">
      ${p.production_pct != null ? `<div><b>${Math.round(p.production_pct * 100)}%</b><span>vs league</span></div>` : ""}
      ${stats.filter(([, v]) => v != null).map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join("")}
    </div>
    ${p.notes?.length ? `<ul class="notes-list">${p.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}

    <div class="statusbar" id="d-status">${STATUSES.map(([v, l]) =>
      `<button data-s="${v}" class="${v === status ? "on" : ""}">${l}</button>`).join("")}</div>

    <div class="steps">
      <div class="step ${h0 ? "done" : ""}" id="s-find">
        <h4><span class="n"><b>1</b></span> Find his Instagram</h4>
        <div id="d-sugg" class="sugg"></div>
        <div class="links">${linkList(igFinders(p))}</div>
        <p class="sub">Check the profile picture, team and age match before you save it. Team pages often tag their players.</p>
      </div>
      <div class="step ${h0 ? "done" : ""}" id="s-save">
        <h4><span class="n"><b>2</b></span> Save his handle</h4>
        <div class="handle-row">
          <div class="at"><input id="d-ig" value="${esc(h0)}" placeholder="handle, or paste his profile link" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="url"></div>
          <a id="d-ig-open" class="button ghost small" target="_blank" rel="noopener" href="${h0 ? esc(igUrl(h0)) : "#"}"${h0 ? "" : " hidden"}>View profile</a>
        </div>
        <div class="auto-note" id="d-auto"${t.ig_auto && h0 ? "" : " hidden"}>
          <span>Saved automatically: a post tagged him by name. Worth a quick look at the profile.</span>
          <button class="small" id="d-auto-ok">Looks right</button>
          <button class="ghost small" id="d-auto-no">Wrong person</button>
        </div>
      </div>
      <div class="step ${t.dm_date ? "done" : ""}" id="s-dm">
        <h4><span class="n"><b>3</b></span> Message him</h4>
        <div class="row">
          <button id="d-dm-go" class="big">Copy DM &amp; open chat</button>
          <button id="d-followup" class="ghost">Copy follow-up</button>
          <button id="d-copy-dm" class="ghost">Copy DM only</button>
        </div>
        <p class="sub" id="d-dm-info">${esc(dmInfo(t))}</p>
      </div>
    </div>

    <label class="block">My notes <textarea id="d-note" rows="3" placeholder="Video, coach feedback, grades, what he said…">${esc(t.note || "")}</textarea></label>

    <details class="extra">
      <summary>Email instead</summary>
      <label class="block">His email or phone <input id="d-email" value="${esc(emailTo)}" placeholder="player@email.com or phone"></label>
      <div class="row">
        <button id="d-copy-email" class="ghost">Copy email</button>
        <button id="d-mail" class="ghost">Open in mail app</button>
      </div>
    </details>
    <details class="extra">
      <summary>More about him</summary>
      <div class="links" style="margin-top:8px">${linkList(links(p))}</div>
    </details>
    <p class="sub foot">Found via ${esc(p.source)} · first seen ${esc(p.first_seen)}${t.updated ? ` · updated ${esc(t.updated)}${t.by ? ` by ${esc(t.by)}` : ""}` : ""}</p>
  </div>`;

  const today = localToday;
  const curHandle = () => cleanHandle($("#d-ig").value);
  const save = () => {
    setTrack(id, { status, note: $("#d-note").value, email: $("#d-email").value.trim(), ig: curHandle() });
    renderBoard(); renderPipeline();
  };
  const setStatus = (s) => {
    status = s;
    document.querySelectorAll("#d-status button").forEach((b) => b.classList.toggle("on", b.dataset.s === s));
  };
  const refreshDm = () => {
    $("#d-dm-info").textContent = dmInfo(track(id));
    $("#s-dm").classList.toggle("done", !!track(id).dm_date);
  };
  const refreshHandle = () => {
    const h = curHandle();
    $("#d-ig-open").hidden = !h;
    if (h) $("#d-ig-open").href = igUrl(h);
    $("#s-find").classList.toggle("done", !!h);
    $("#s-save").classList.toggle("done", !!h);
  };

  // best-match Instagram accounts from the homelab search
  const renderSugg = (busy) => {
    const box = $("#d-sugg"); if (!box) return;
    if (!sync.on) { box.hidden = true; return; }       // no homelab API (e.g. opened elsewhere)
    const cands = igCands(id), when = IG[id]?.ts;
    const again = `<button class="ghost small" id="d-ig-search"${busy ? " disabled" : ""}>${busy ? "Searching…" : when ? "Search again" : "Find matches"}</button>`;
    if (!cands.length) {
      box.innerHTML = `<div class="sugg-empty"><span class="muted small">${busy ? "Looking for him on Instagram, a few seconds…" :
        when ? "No likely accounts found. Try the searches below." : "Not searched yet."}</span>${again}</div>`;
    } else {
      box.innerHTML = `<div class="sugg-head"><span class="small muted">Best matches</span>${again}</div>` + cands.map((c) => `
        <div class="sugg-row ${c.conf >= 80 ? "hi" : c.conf >= SUGGEST_MIN ? "mid" : "lo"}">
          <div class="sugg-main">
            <a href="${esc(igUrl(c.h))}" target="_blank" rel="noopener"><b>@${esc(c.h)}</b></a>
            <span class="conf">${c.conf >= 80 ? "Strong" : c.conf >= SUGGEST_MIN ? "Likely" : "Maybe"} · ${c.conf}%</span>
            <div class="why">${esc(c.why.join(" · "))}</div>
          </div>
          <div class="sugg-act">
            <button class="small" data-use="${esc(c.h)}">That's him</button>
            <button class="ghost small" data-no="${esc(c.h)}">Not him</button>
          </div>
        </div>`).join("");
    }
    $("#d-ig-search").onclick = async () => {
      renderSugg(true);
      try {
        const r = await fetch(`api/ig/find?id=${encodeURIComponent(id)}`, { method: "POST" });
        if (!r.ok) throw new Error();
        IG[id] = await r.json();
      } catch { toast("Search didn't work just now. Try again in a bit"); }
      renderSugg(); renderBoard();
    };
  };
  $("#d-sugg").onclick = (e) => {
    const use = e.target.closest("[data-use]"), no = e.target.closest("[data-no]");
    if (use) {
      $("#d-ig").value = use.dataset.use;
      $("#d-ig").dispatchEvent(new Event("change"));
    } else if (no) {
      setTrack(id, { ig_no: [...(track(id).ig_no || []), no.dataset.no] });
      renderSugg(); renderBoard();
    }
  };
  renderSugg();

  // auto-saved handle: confirm it, or throw it out and never suggest it again
  $("#d-auto-ok").onclick = () => { setTrack(id, { ig_auto: false }); $("#d-auto").hidden = true; renderBoard(); toast("Confirmed"); };
  $("#d-auto-no").onclick = () => {
    const bad = curHandle();
    setTrack(id, { ig: "", ig_auto: false, ig_no: [...(track(id).ig_no || []), bad] });
    $("#d-ig").value = ""; $("#d-auto").hidden = true;
    refreshHandle(); renderSugg(); renderBoard(); toast(`Removed @${bad}`);
  };

  $("#d-status").onclick = (e) => {
    const b = e.target.closest("button[data-s]"); if (!b) return;
    setStatus(b.dataset.s); save(); toast(b.dataset.s ? `Marked ${STATUS_LABEL[b.dataset.s]}` : "Cleared");
  };
  $("#d-ig").addEventListener("input", refreshHandle);
  $("#d-ig").addEventListener("change", () => {
    const raw = $("#d-ig").value.trim(), h = curHandle();
    if (raw && !h) { toast("That doesn't look like an Instagram handle"); return; }
    $("#d-ig").value = h;
    if (track(id).ig_auto) { setTrack(id, { ig_auto: false }); $("#d-auto").hidden = true; }   // he picked it himself now
    if (h && !status) setStatus("verified");   // finding his IG means he's worth a look
    save(); refreshHandle();
    if (h) toast(`Saved @${h}`);
  });
  $("#d-dm-go").onclick = () => {
    if (!coachSet()) return;
    const h = curHandle();
    // copy + open in the same tap: phones block new tabs opened after a wait
    copy(fill(templates.dm, p), "DM", $("#d-dm-go"));
    if (!h) { toast("DM copied. Find and save his Instagram first"); $("#d-ig").focus(); return; }
    if (!status || status === "verified") setStatus("contacted");
    save();
    if (!track(id).dm_date) setTrack(id, { dm_date: today() });
    // ig.me/m/<handle> opens the DM thread straight away in the app
    window.open(`https://ig.me/m/${encodeURIComponent(h)}`, "_blank", "noopener");
    refreshDm(); renderBoard();
  };
  $("#d-followup").onclick = () => {
    if (!coachSet()) return;
    copy(fill(templates.followup, p), "Follow-up", $("#d-followup"));
    setTrack(id, { followups: (track(id).followups || 0) + 1, followup_date: today(), dm_date: track(id).dm_date || today() });
    const h = curHandle();
    if (h) window.open(`https://ig.me/m/${encodeURIComponent(h)}`, "_blank", "noopener");
    renderBoard(); refreshDm();
  };
  $("#d-note").addEventListener("change", save);
  $("#d-email").addEventListener("change", save);
  $("#d-copy-email").onclick = () => coachSet() && copy(`${fill(templates.subject, p)}\n\n${fill(templates.email, p)}`, "Email", $("#d-copy-email"));
  $("#d-copy-dm").onclick = () => coachSet() && copy(fill(templates.dm, p), "DM", $("#d-copy-dm"));
  $("#d-mail").onclick = () => {
    const to = $("#d-email").value.trim();
    location.href = `mailto:${to.includes("@") && !to.startsWith("@") ? encodeURIComponent(to) : ""}?subject=${encodeURIComponent(fill(templates.subject, p))}&body=${encodeURIComponent(fill(templates.email, p))}`;
    if (!status || status === "verified") { setStatus("contacted"); save(); }
  };

  $("#d-pos").textContent = navIdx >= 0 ? `${navIdx + 1} of ${navList.length.toLocaleString()}` : "";
  $("#d-prev").disabled = navIdx <= 0;
  $("#d-next").disabled = navIdx < 0 || navIdx >= navList.length - 1;
  if (!$("#detail").open) $("#detail").showModal();
  $("#detail").scrollTop = 0;
}

function step(dir) {
  const i = navIdx + dir;
  if (i < 0 || i >= navList.length) return;
  // save anything typed but not yet committed (change fires on blur)
  document.activeElement?.blur?.();
  openDetail(navList[i]);
}

// ---------------------------------------------------------------- pipeline
function renderPipeline() {
  const byId = Object.fromEntries(DATA.players.map((p) => [p.id, p]));
  $("#pipeline-cols").innerHTML = STATUSES.filter(([v]) => v).map(([v, l]) => {
    const ids = Object.entries(tracking).filter(([id, t]) => t.status === v && byId[id])
      .sort(([, a], [, b]) => (b.ts || 0) - (a.ts || 0)).map(([id]) => id);
    return `<div class="col" data-s="${v}"><h3>${l} <b>${ids.length}</b></h3>${ids.map((id) => {
      const p = byId[id], h = igHandle(p);
      return `<div class="card" data-id="${id}"><b>${esc(p.name)}</b> <span class="sub">${esc(p.position || "")} ${p.birth_year || ""}</span>
        ${followUpDue(p) ? '<span class="badge follow">Follow up</span>' : ""}
        <div class="sub">${esc(p.team)} · ${esc(p.league)}</div>${h ? `<div class="sub">@${esc(h)}</div>` : ""}</div>`;
    }).join("") || '<p class="sub">Nobody yet</p>'}</div>`;
  }).join("");
}

// ---------------------------------------------------------------- sources / settings
function renderSources() {
  $("#sources-body").innerHTML = (DATA.sources || []).map((s) =>
    `<tr><td>${esc(s.name)}</td><td>${s.count.toLocaleString()}</td>
     <td>${s.ok ? '<span class="ok">OK</span>' : s.setup ? '<span class="muted">Needs URL</span>'
       : `<span class="bad">Failed</span> <span class="sub">${esc(s.error)}</span>`}</td></tr>`).join("")
    || '<tr><td colspan="3" class="muted">No run yet.</td></tr>';
}

function loadTemplateForm() {
  $("#t-coach").value = myName();
  $("#t-coach-email").value = templates.coach_email || progVal("coach_email");
  $("#t-coach-phone").value = templates.coach_phone || progVal("coach_phone");
  $("#t-subject").value = templates.subject;
  $("#t-email").value = templates.email;
  $("#t-dm").value = templates.dm;
  $("#t-followup").value = templates.followup;
}

function setupSettings() {
  loadTemplateForm();
  $("#t-save").onclick = () => {
    templates = { coach: $("#t-coach").value, coach_email: $("#t-coach-email").value, coach_phone: $("#t-coach-phone").value,
      subject: $("#t-subject").value, email: $("#t-email").value, dm: $("#t-dm").value,
      followup: $("#t-followup").value };
    store.set("wu-templates", templates); toast("Messages saved");
  };
  $("#t-reset").onclick = () => {
    templates = { ...DEFAULT_TEMPLATES, coach: $("#t-coach").value, coach_email: $("#t-coach-email").value, coach_phone: $("#t-coach-phone").value };
    store.set("wu-templates", templates); loadTemplateForm(); toast("Messages reset");
  };
  $("#backup").onclick = () => download("wittenberg-recruiting-backup.json",
    JSON.stringify({ tracking, templates }, null, 1), "application/json");
  $("#restore").onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const b = JSON.parse(await f.text());
      tracking = { ...tracking, ...(b.tracking || {}) }; store.set("wu-tracking", tracking);
      if (b.templates) { templates = { ...templates, ...b.templates }; store.set("wu-templates", templates); loadTemplateForm(); }
      renderBoard(); renderPipeline(); toast("Backup restored");
    } catch { toast("That file isn't a backup"); }
  };
}

function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportCsv() {
  const cols = ["score", "name", "position", "birth_year", "team", "league", "level", "gp", "g", "a", "pts", "ppg", "gaa", "sv_pct", "hometown", "profile_url"];
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [[...cols, "status", "instagram", "dm_date", "email", "my_notes"].join(",")];
  filtered().forEach((p) => {
    const t = track(p.id);
    lines.push([...cols.map((c) => q(p[c])), q(STATUS_LABEL[t.status || ""]), q(igHandle(p) && "@" + igHandle(p)),
      q(t.dm_date), q(t.email || p.email), q(t.note)].join(","));
  });
  download(`prospects-${DATA.generated || "export"}.csv`, lines.join("\n"), "text/csv");
}

// ---------------------------------------------------------------- init
function showTab(name) {
  document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x.dataset.tab === name));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === `tab-${name}`));
  if (name === "pipeline") renderPipeline();
}

function setupEvents() {
  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
  document.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    if (k === sortKey) sortDir *= -1; else { sortKey = k; sortDir = ["name", "team", "position"].includes(k) ? 1 : -1; }
    renderBoard();
  }));
  $("#chips").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-k]"); if (!b) return;
    quick = b.dataset.k; shown = PAGE; renderBoard();
  });
  $("#summary").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-k]"); if (!b) return;
    if (b.dataset.k === "pipeline") return showTab("pipeline");
    quick = quick === b.dataset.k ? "" : b.dataset.k; shown = PAGE; renderBoard();
  });
  $("#grid tbody").addEventListener("click", (e) => {
    if (e.target.closest("[data-stop]")) return;   // the @handle link opens his profile
    const tr = e.target.closest("tr[data-id]"); if (!tr) return;
    openDetail(tr.dataset.id, filtered().map((p) => p.id));
    if (e.target.closest("[data-find]")) setTimeout(() => $("#s-find")?.scrollIntoView({ block: "center" }), 50);
  });
  $("#pipeline-cols").addEventListener("click", (e) => {
    const c = e.target.closest(".card[data-id]"); if (!c) return;
    const col = [...c.closest(".col").querySelectorAll(".card[data-id]")].map((x) => x.dataset.id);
    openDetail(c.dataset.id, col);
  });
  $("#d-prev").onclick = () => step(-1);
  $("#d-next").onclick = () => step(1);
  document.addEventListener("keydown", (e) => {
    if (!$("#detail").open || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) return;
    if (e.key === "ArrowRight" || e.key === "j") step(1);
    if (e.key === "ArrowLeft" || e.key === "k") step(-1);
  });
  // tap outside the card to close it
  $("#detail").addEventListener("click", (e) => { if (e.target === $("#detail")) $("#detail").close(); });
  $("#more").onclick = () => { shown += PAGE; renderBoard(); };
  $("#export").onclick = exportCsv;
  $("#clear").onclick = clearFilters;
  $("#empty-clear").onclick = clearFilters;
}

// ---------- sign in ----------
async function api(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) });
  let j = {}; try { j = await r.json(); } catch {}
  return { ok: r.ok, status: r.status, ...j };
}
function showLogin() {
  const d = $("#login"); if (!d || d.open) return;
  d.showModal(); $("#l-user").focus();
}
function setupAccount() {
  $("#login-form").onsubmit = async (e) => {
    e.preventDefault();
    $("#l-err").textContent = "";
    const r = await api("api/login", { user: $("#l-user").value, password: $("#l-pass").value });
    if (r.ok) location.reload();
    else { $("#l-err").textContent = r.error || "Couldn't sign in."; $("#l-pass").value = ""; $("#l-pass").focus(); }
  };
  $("#login").addEventListener("cancel", (e) => e.preventDefault());   // no board without signing in
  $("#logout").onclick = async () => { await api("api/logout"); location.reload(); };
  $("#pw-form").onsubmit = async (e) => {
    e.preventDefault();
    if ($("#pw-new").value !== $("#pw-new2").value) return toast("New passwords don't match");
    const r = await api("api/password", { old: $("#pw-old").value, new: $("#pw-new").value });
    toast(r.ok ? "Password changed" : r.error || "Couldn't change it");
    if (r.ok) e.target.reset();
  };
}
async function whoAmI() {
  try {
    const r = await fetch(`api/me?ts=${Date.now()}`, { cache: "no-store" });
    if (r.status === 401) return "login";
    if (!r.ok) return null;
    ME = await r.json();
    // pre-login copies in this browser are now on the server under their owner; don't leave them lying around
    for (const k of ["wu-tracking", "wu-templates", "wu-templates-ts"]) localStorage.removeItem(k);
    tracking = store.get("wu-tracking", {});
    templates = localTemplates();
    $("#account").hidden = false;
    $("#who").textContent = ME.name;
    $("#meta-user").textContent = ` · ${ME.name}`;
    return "ok";
  } catch { return null; }
}

async function init() {
  setupEvents();
  setupAccount();
  // on the homelab the board needs a login; anywhere else (a local file) it just runs
  if ((await whoAmI()) === "login") { showLogin(); return; }
  try {
    // a run on my own computer writes prospects.local.json - use it if it's there
    let r = await fetch(`data/prospects.local.json?ts=${Date.now()}`).catch(() => null);
    if (!r || !r.ok) r = await fetch(`data/prospects.json?ts=${Date.now()}`);
    DATA = await r.json();
  } catch {}
  if (DATA.generated) {
    const failed = (DATA.sources || []).filter((s) => !s.ok && !s.setup).length;
    $("#meta").textContent = `Updated ${DATA.generated} · ${DATA.season} season` +
      (failed ? ` · ${failed} source${failed > 1 ? "s" : ""} failed` : "");
  } else {
    $("#meta").textContent = "No data yet. Run the daily pull from the Actions tab.";
  }
  setupFilters();
  setupSettings();
  renderBoard();
  renderSources();
  // pick up changes made on other devices, then share anything only this browser had
  if (await sync.pull()) {
    sync.push();
    await loadIg(); renderBoard();
    setInterval(() => loadIg().then(() => { if (!$("#detail").open) renderBoard(); }), 600_000);
    setInterval(() => sync.pull(), 60_000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") sync.pull(); });
  }
}

init();

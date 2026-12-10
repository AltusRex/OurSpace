/**
 * The only script the main site serves. It turns passwords into PBKDF2 keys in the browser
 * before a form is sent (see server/shared/passwords.ts for why), so raw passwords never reach
 * the server. Raw password inputs have no `name`, so they are never submitted even if this
 * script fails to run.
 *
 * Form conventions:
 *   <form data-derive [data-username="fixed name"]>  (or an input named "username")
 *   <input type="password" data-key="key" [data-min="10"]>  -> hidden input name="key"
 *   <input type="password" data-confirm="id-of-password-input">
 *   <p class="form-status" role="status"></p>
 */
import { CLIENT_ITERATIONS, CLIENT_SALT_PREFIX } from "../shared/passwords.js";

export const CLIENT_JS = `"use strict";
(() => {
  const ITERATIONS = ${CLIENT_ITERATIONS};
  const SALT_PREFIX = ${JSON.stringify(CLIENT_SALT_PREFIX)};
  const enc = new TextEncoder();
  async function deriveKey(username, password) {
    const base = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt: enc.encode(SALT_PREFIX + username.trim().toLowerCase()), iterations: ITERATIONS },
      base, 256);
    return Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  for (const form of document.querySelectorAll("form[data-derive]")) {
    const status = form.querySelector(".form-status");
    const say = (msg) => { if (status) status.textContent = msg; };
    const buttons = form.querySelectorAll("button");
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const userInput = form.querySelector("[name=username]");
      const username = userInput ? userInput.value : form.dataset.username || "";
      if (!username.trim()) { say("Enter your username first."); return; }
      for (const c of form.querySelectorAll("input[data-confirm]")) {
        const target = document.getElementById(c.dataset.confirm);
        if (target && target.value !== c.value) { say("The two passwords don't match."); c.focus(); return; }
      }
      const inputs = form.querySelectorAll("input[type=password][data-key]");
      for (const p of inputs) {
        const min = Number(p.dataset.min || 0);
        if (p.value.length < min) { say("Passwords need at least " + min + " characters."); p.focus(); return; }
      }
      buttons.forEach((b) => (b.disabled = true));
      say("Securing your password...");
      try {
        for (const p of inputs) {
          let hidden = form.querySelector("input[type=hidden][name='" + p.dataset.key + "']");
          if (!hidden) {
            hidden = document.createElement("input");
            hidden.type = "hidden";
            hidden.name = p.dataset.key;
            form.appendChild(hidden);
          }
          hidden.value = await deriveKey(username, p.value);
        }
      } catch (err) {
        buttons.forEach((b) => (b.disabled = false));
        say("Your browser couldn't secure the password. Try an up-to-date browser.");
        return;
      }
      HTMLFormElement.prototype.submit.call(form);
    });
  }
  // Coming back with the Back button restores a page whose buttons were disabled.
  addEventListener("pageshow", () => document.querySelectorAll("form[data-derive] button").forEach((b) => (b.disabled = false)));
})();

// Profile games: a profile script's scores.submit() arrives as a message from the profile frame.
// Only that frame is listened to; the score is saved as the signed-in visitor and the new board
// is sent back so the High scores box updates without a reload.
(() => {
  const frame = document.querySelector("iframe.profile-frame[data-scores]");
  if (!frame) return;
  window.addEventListener("message", async (e) => {
    if (e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || m.type !== "ourspace:score" || typeof m.score !== "number" || !isFinite(m.score)) return;
    try {
      const res = await fetch(frame.dataset.scores, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ score: m.score }),
      });
      if (!res.ok) return;
      const body = await res.json();
      if (Array.isArray(body.top)) frame.contentWindow.postMessage({ type: "ourspace:scores", list: body.top }, "*");
    } catch {}
  });
})();

// Shared spaces (connected scripts): boards, stores and counters shared between friends'
// profiles. The first time a visitor writes to a board or a store, this page (not the profile,
// which can't draw here or click for them) asks whether to Join. Nothing is saved until they do.
// While the profile is open, stores and counters are refreshed every so often.
(() => {
  const frame = document.querySelector("iframe.profile-frame[data-via]");
  if (!frame) return;
  const via = frame.dataset.via;
  const declined = new Set();
  let prompt = null;
  const deliver = (asked, body) => {
    if (!body || typeof body.space !== "string" || !body.data) return;
    const names = body.space === asked ? [asked] : [asked, body.space];
    frame.contentWindow.postMessage({ type: "ourspace:space-data", space: body.space, names: names, data: body.data }, "*");
  };
  async function send(url, asked, payload, join) {
    try {
      payload.space = asked;
      payload.via = via;
      payload.join = join === true;
      const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const body = await res.json().catch(() => ({}));
      if (res.status === 428 && body && body.join) return ask(url, asked, payload, body);
      if (res.ok) deliver(asked, body);
    } catch {}
  }
  function ask(url, asked, payload, info) {
    if (declined.has(asked)) return;
    if (prompt) {
      // One question at a time; a later score on the same board replaces a lower one.
      if (prompt.asked === asked && typeof payload.score === "number" && payload.score > (prompt.payload.score || -Infinity)) prompt.payload = payload;
      return;
    }
    const box = document.createElement("div");
    box.className = "space-join";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-label", "Join a shared space");
    const text = document.createElement("p");
    const pages = Number(info.pages) || 1;
    const where = pages === 1 ? "1 profile" : pages + " profiles";
    const what = info.kind === "store"
      ? "What you add will show on it, on " + where + ", without your name."
      : "Your display name and best score will show on it, on " + where + ".";
    text.textContent = "Join " + String(info.host || "") + "'s “" + String(info.board || "") + "” " + (info.kind === "store" ? "space" : "board") + "? " + what +
      " Anyone who can see those profiles will see it. You can leave and remove yours in Settings.";
    const yes = document.createElement("button");
    yes.type = "button";
    yes.textContent = "Join";
    const no = document.createElement("button");
    no.type = "button";
    no.className = "secondary";
    no.textContent = "Not now";
    box.append(text, yes, " ", no);
    prompt = { asked: asked, payload: payload, box: box };
    const close = () => { box.remove(); prompt = null; };
    yes.addEventListener("click", () => { const p = prompt.payload; close(); send(url, asked, p, true); });
    no.addEventListener("click", () => { declined.add(asked); close(); });
    document.body.appendChild(box);
    yes.focus();
  }
  // Refreshing: ask for every space the scripts use, then keep asking for stores and counters.
  let watched = [];
  let timer = 0;
  async function refresh() {
    clearTimeout(timer);
    if (!watched.length) return;
    let wait = 20;
    try {
      const q = new URLSearchParams({ via: via });
      watched.forEach((n) => q.append("space", n));
      const res = await fetch("/spaces/read?" + q, { credentials: "same-origin" });
      const body = await res.json();
      if (Number(body.poll) >= 5) wait = Number(body.poll);
      const live = [];
      for (const s of Array.isArray(body.spaces) ? body.spaces : []) {
        if (typeof s.asked !== "string") continue;
        deliver(s.asked, s);
        if (s.data && s.data.kind !== "board") live.push(s.asked);
      }
      watched = live;
    } catch {}
    if (watched.length) timer = setTimeout(() => (document.hidden ? (timer = setTimeout(refresh, wait * 1000)) : refresh()), wait * 1000);
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden && watched.length) refresh(); });
  window.addEventListener("message", (e) => {
    if (e.source !== frame.contentWindow) return;
    const m = e.data;
    if (!m || typeof m.type !== "string") return;
    if (m.type === "ourspace:space-watch" && Array.isArray(m.names)) {
      watched = m.names.filter((n) => typeof n === "string" && n.length <= 60).slice(0, 20);
      refresh();
      return;
    }
    if (typeof m.space !== "string" || m.space.length > 60) return;
    if (m.type === "ourspace:space-score" && typeof m.score === "number" && isFinite(m.score)) send("/spaces/submit", m.space, { score: Math.round(m.score) });
    else if (m.type === "ourspace:space-write" && m.op === "add" && typeof m.n === "number" && isFinite(m.n)) send("/spaces/write", m.space, { op: "add", n: Math.round(m.n) });
    else if (m.type === "ourspace:space-write" && m.op === "set" && typeof m.key === "string") {
      const v = m.value;
      if (v === null || typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && isFinite(v))) send("/spaces/write", m.space, { op: "set", key: m.key.slice(0, 40), value: typeof v === "string" ? v.slice(0, 200) : v });
    }
  });
})();
// Times are sent in UTC (readable without script); show them in the reader's own time zone.
(() => {
  const fmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
  const rel = typeof Intl.RelativeTimeFormat === "function" ? new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }) : null;
  const now = Date.now();
  for (const t of document.querySelectorAll("time[data-local]")) {
    const d = new Date(t.getAttribute("datetime"));
    if (isNaN(d.getTime())) continue;
    const mins = Math.round((now - d.getTime()) / 60000);
    t.title = fmt.format(d);
    if (rel && mins >= 0 && mins < 60) t.textContent = mins < 1 ? "just now" : rel.format(-mins, "minute");
    else if (rel && mins >= 60 && mins < 24 * 60) t.textContent = rel.format(-Math.round(mins / 60), "hour");
    else t.textContent = fmt.format(d);
  }
})();

// On phones the QR code is hidden, so the authenticator key starts unfolded.
(() => {
  if (!matchMedia("(max-width:600px),(pointer:coarse)").matches) return;
  for (const d of document.querySelectorAll("details.totp-key")) d.open = true;
})();

// Copy and Share buttons: <button data-copy="id-of-element-holding-the-text">, data-share likewise.
// Share opens the phone's share sheet; it stays hidden where the browser has none.
(() => {
  const textOf = (id) => { const el = document.getElementById(id); return el ? (el.dataset.value || el.textContent || "").trim() : ""; };
  for (const b of document.querySelectorAll("button[data-copy]")) {
    b.hidden = false;
    b.addEventListener("click", async () => {
      const label = b.textContent;
      try { await navigator.clipboard.writeText(textOf(b.dataset.copy)); b.textContent = "Copied!"; }
      catch { b.textContent = "Couldn't copy: select it instead"; }
      setTimeout(() => { b.textContent = label; }, 2000);
    });
  }
  for (const b of document.querySelectorAll("button[data-share]")) {
    if (typeof navigator.share !== "function") continue;
    b.hidden = false;
    b.addEventListener("click", () => { navigator.share({ title: b.dataset.title || "OurSpace", text: b.dataset.text || undefined, url: textOf(b.dataset.share) }).catch(() => {}); });
  }
  for (const b of document.querySelectorAll("button[data-confirm-text]")) {
    b.addEventListener("click", (e) => { if (!confirm(b.dataset.confirmText)) e.preventDefault(); });
  }
})();
// Settings toggles save as soon as they change; their Save buttons are only for no-script browsers.
(() => {
  for (const form of document.querySelectorAll("form.autosave")) {
    const button = form.querySelector("button[type=submit]");
    if (button) button.hidden = true;
    const note = document.createElement("span");
    note.className = "autosave-note";
    note.setAttribute("role", "status");
    (form.querySelector("label.check") || form).appendChild(note);
    form.addEventListener("change", async () => {
      note.textContent = " Saving…";
      try {
        const res = await fetch(form.action, { method: "POST", body: new URLSearchParams(new FormData(form)), credentials: "same-origin", redirect: "manual" });
        note.textContent = res.ok || res.type === "opaqueredirect" ? " Saved" : " Not saved. Try again.";
      } catch { note.textContent = " Not saved. Check your connection."; }
    });
  }
})();

// On phones the menu folds behind one button (the links stay visible without script).
(() => {
  const nav = document.querySelector("nav.bar-inner");
  const toggle = nav && nav.querySelector(".menu-toggle");
  if (!toggle) return;
  nav.classList.add("collapsible");
  toggle.hidden = false;
  toggle.addEventListener("click", () => {
    const open = nav.classList.toggle("open");
    toggle.setAttribute("aria-expanded", String(open));
    for (const d of nav.querySelectorAll(".nav-links details.nav-menu")) d.open = open;
  });
})();
// Create, You and a profile's own menu are <details>: close them on a click elsewhere or Esc, and
// keep only one open. Inside the open phone menu they show as plain groups instead.
(() => {
  const menus = () => Array.from(document.querySelectorAll("details.nav-menu"));
  const grouped = (d) => !!d.closest(".collapsible.open");
  document.addEventListener("click", (e) => {
    for (const d of menus()) if (d.open && !grouped(d) && !d.contains(e.target)) d.open = false;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    for (const d of menus()) {
      if (!d.open || grouped(d)) continue;
      const inside = d.contains(document.activeElement);
      d.open = false;
      if (inside) d.querySelector("summary").focus();
    }
  });
  for (const d of menus()) d.addEventListener("toggle", () => {
    if (!d.open || grouped(d)) return;
    for (const o of menus()) if (o !== d && o.open && !o.contains(d) && !grouped(o)) o.open = false;
  });
})();
// Top 8: tap friends in the order you want them; the eight dropdowns stay for no-script browsers.
(() => {
  const form = document.querySelector("form.top8-form");
  if (!form) return;
  const selects = Array.from(form.querySelectorAll("select"));
  if (selects.length !== 8) return;
  const friends = Array.from(selects[0].options).filter((o) => o.value).map((o) => ({ value: o.value, label: o.textContent.replace(/ \\([a-z0-9_]+\\)$/, "") }));
  const nameOf = (v) => (friends.find((f) => f.value === v) || { label: v }).label;
  let picks = selects.map((s) => s.value).filter(Boolean);
  const ui = document.createElement("div");
  ui.className = "top8-picker";
  const slots = document.createElement("ol");
  slots.className = "top8-slots";
  const pool = document.createElement("div");
  pool.className = "top8-pool";
  const help = document.createElement("p");
  help.className = "hint";
  help.textContent = "Tap friends below in the order you want them. Use the arrows to reorder, × to take someone out.";
  const write = () => selects.forEach((s, i) => { s.value = picks[i] || ""; });
  const draw = () => {
    write();
    slots.replaceChildren(...Array.from({ length: 8 }, (_, i) => {
      const li = document.createElement("li");
      const v = picks[i];
      if (!v) { li.className = "empty"; li.textContent = "empty"; return li; }
      const name = document.createElement("span");
      name.textContent = nameOf(v);
      const mk = (txt, label, fn, off) => { const b = document.createElement("button"); b.type = "button"; b.className = "small secondary"; b.textContent = txt; b.setAttribute("aria-label", label + " " + nameOf(v)); b.disabled = !!off; b.addEventListener("click", fn); return b; };
      li.append(name,
        mk("\u2190", "Move up", () => { [picks[i - 1], picks[i]] = [picks[i], picks[i - 1]]; draw(); }, i === 0),
        mk("\u2192", "Move down", () => { [picks[i + 1], picks[i]] = [picks[i], picks[i + 1]]; draw(); }, i === picks.length - 1),
        mk("\u00d7", "Take out", () => { picks.splice(i, 1); draw(); }));
      return li;
    }));
    pool.replaceChildren(...friends.map((f) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small" + (picks.includes(f.value) ? " picked" : "");
      b.textContent = f.label;
      b.setAttribute("aria-pressed", String(picks.includes(f.value)));
      b.addEventListener("click", () => {
        if (picks.includes(f.value)) picks = picks.filter((p) => p !== f.value);
        else if (picks.length < 8) picks.push(f.value);
        draw();
      });
      return b;
    }));
  };
  ui.append(help, slots, pool);
  form.classList.add("enhanced");
  form.prepend(ui);
  draw();
})();
`;

export const SITE_CSS = `
*,*::before,*::after{box-sizing:border-box}
[hidden]{display:none!important}
.space-join{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:10;max-width:min(560px,calc(100vw - 32px));background:var(--panel);color:var(--ink);border:2px solid var(--accent);border-radius:8px;padding:12px 16px;box-shadow:0 4px 16px rgba(0,0,0,.35)}
.space-join p{margin:0 0 8px}
.steal-list{list-style:none;margin:0;padding:0}.steal-list li{padding:6px 0;border-bottom:1px solid var(--line)}.steal-list .button.small{margin:0 8px 0 0}
.button.join,.steal button{background:var(--accent)}.button.join{background:var(--good)}
.source h2{font-size:15px;margin:18px 0 6px;color:var(--brand-2)}.source-box-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px}.source-boxes details{margin:6px 0 0}.source-theme th{width:40%;font-weight:normal}
.steal-script{max-height:260px;overflow:auto;margin:0 0 12px;padding:8px;background:var(--bg);border:1px dashed var(--line);font:12px/1.4 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere}
:root{--bg:#e5e5e5;--panel:#fff;--field:#fff;--field-line:#7f97b2;--ink:#111;--muted:#555;--brand:#036;--brand-2:#6699cc;--accent:#f60;--line:#b1d0f0;--bad:#b00020;--good:#06702a;
  font:14px/1.5 Verdana,Arial,sans-serif;color:var(--ink);background:var(--bg)}
@media (prefers-color-scheme:dark){:root{--bg:#14161c;--panel:#1f232b;--field:#2a2f39;--field-line:#5a7390;--ink:#e8e8ea;--muted:#a4a8b3;--brand:#0b1a2e;--brand-2:#3d6b99;--line:#33465e;--bad:#ff6b81;--good:#6fd68f}}
body{margin:0;background:var(--bg)}
a{color:var(--brand-2)}
.bar{background:var(--brand);color:#fff;padding:0 16px}
.bar-inner{max-width:1100px;margin:0 auto;display:flex;flex-wrap:wrap;align-items:center;gap:2px 16px;min-height:40px}
.logo{color:#fff;font-weight:bold;font-size:18px;text-decoration:none;margin-right:auto}
body.profile-view .logo{margin-right:4px}
.logo span{color:var(--accent)}
.bar a.nav,.bar button.nav{color:#fff;text-decoration:none;background:none;border:0;font:inherit;padding:4px 0;cursor:pointer}
.bar a.nav:hover,.bar button.nav:hover{text-decoration:underline}
.bar form{margin:0}
.bar button.nav{margin:0}
main{max-width:960px;margin:16px auto;padding:0 16px}
.panel{background:var(--panel);border:1px solid var(--line);margin-bottom:16px}
.panel>h1,.panel>h2{margin:0;padding:6px 12px;background:var(--brand-2);color:#fff;font-size:15px}
.panel>.body{padding:12px}
.legal{max-width:46em}.legal h2{font-size:16px;margin:20px 0 6px;color:var(--brand-2)}.legal h3{font-size:14px;margin:16px 0 4px}.legal li{margin:4px 0}
.fine{font-size:12px;color:var(--muted)}
.site-foot{text-align:center;color:var(--muted);font-size:12px;padding:8px 16px 24px}.site-foot a{color:var(--muted)}
.narrow{max-width:460px}
label{display:block;font-weight:bold;margin:12px 0 4px}
label .hint{font-weight:normal;color:var(--muted)}
input:not([type]),input[type=text],input[type=password],input[type=number],input[type=search],input[type=date],input[type=url]{width:100%;padding:8px;font:inherit;border:1px solid var(--field-line);border-radius:3px;background:var(--field);color:var(--ink)}
input:focus-visible,textarea:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
input:disabled,textarea:disabled,select:disabled{background:var(--bg);opacity:.7}
button,.button{display:inline-block;margin-top:14px;padding:8px 16px;font:inherit;font-weight:bold;background:var(--accent);color:#fff;border:0;cursor:pointer;text-decoration:none}
button.secondary,.button.secondary{background:var(--brand-2)}
.home-links .button.small{margin:4px 6px 0 0}
button:disabled{opacity:.6;cursor:wait}
.error{color:var(--bad);font-weight:bold}
.ok{color:var(--good);font-weight:bold}
.form-status{min-height:1.5em;margin:8px 0 0;color:var(--muted)}
.muted{color:var(--muted)}
.qr{width:200px;height:200px;display:block;margin:8px 0;border:1px solid var(--line)}
code,.secret{font-family:ui-monospace,Consolas,monospace;word-break:break-all}
.secret{display:block;padding:8px;background:var(--bg);border:1px dashed var(--line);letter-spacing:1px}
table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:6px;border-bottom:1px solid var(--line);vertical-align:top}
.table-scroll{overflow-x:auto}
.heat-grid th,.heat-grid td{padding:3px 2px;text-align:center;font-size:12px;min-width:22px}
.heat-grid tbody th{white-space:nowrap;text-align:left}
.heat-1{background:rgba(0,128,96,.15)}.heat-2{background:rgba(0,128,96,.35)}.heat-3{background:rgba(0,128,96,.6)}.heat-4{background:rgba(0,128,96,.85);color:#fff}
.heat-x{background:repeating-linear-gradient(45deg,transparent 0 3px,rgba(128,128,128,.12) 3px 6px)}
.link-box{padding:10px;background:var(--bg);border:2px solid var(--accent)}
.profile-bar{display:flex;flex-wrap:wrap;align-items:baseline;gap:8px 16px;margin-bottom:8px}
.profile-bar h1{margin:0;font-size:20px}
.profile-frame{display:block;width:100%;height:calc(100vh - 150px);min-height:480px;border:1px solid var(--line);background:#fff}
body.profile-view{display:flex;flex-direction:column;height:100vh;height:100dvh;overflow:hidden}
body.profile-view main{flex:1;min-height:0;max-width:none;margin:0;padding:0;display:flex;flex-direction:column}
body.profile-view .profile-bar{margin:0;padding:6px max(16px,calc((100% - 928px) / 2));border-bottom:1px solid var(--line)}
body.profile-view .profile-bar h1{font-size:18px}
body.profile-view .profile-frame{flex:1;height:auto;min-height:0;border:0}
details summary{cursor:pointer;font-weight:bold}
form.inline{display:inline;margin:0}
.bar .count{display:inline-block;min-width:18px;padding:0 5px;border-radius:9px;background:var(--accent);color:#fff;font-size:12px;line-height:18px;text-align:center}
.new-members{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px}
.new-members li{border:1px solid var(--line);padding:10px;background:var(--bg)}
.new-members .joined{font-size:12px;color:var(--muted);display:block}
.new-members form{margin-top:6px}
.new-members button.small{margin:0}
textarea{width:100%;min-height:90px;padding:8px;font:inherit;border:1px solid var(--field-line);border-radius:3px;background:var(--field);color:var(--ink)}
.comment{border-bottom:1px solid var(--line);padding:10px 0;display:grid;grid-template-columns:140px 1fr;gap:10px}
.comment:last-child{border-bottom:0}
.comment .who{font-weight:bold}
.comment .when{font-size:12px;color:var(--muted);display:block;font-weight:normal}
.comment .text,.msg .text{white-space:pre-wrap;overflow-wrap:anywhere}
.msg{padding:8px 10px;margin:8px 0;border:1px solid var(--line);max-width:80%}
.msg.mine{margin-left:auto;background:var(--bg)}
.msg .when{font-size:12px;color:var(--muted)}
.convo{display:flex;justify-content:space-between;gap:10px;padding:10px 0;border-bottom:1px solid var(--line)}
.convo.unread .who{font-weight:bold}
.convo .preview{color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media (max-width:600px){.comment{grid-template-columns:1fr}}
button.small,.button.small{margin:0 0 0 6px;padding:4px 10px;font-size:13px}
.people{list-style:none;margin:0;padding:0}
.people .person{padding:8px 0;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.people .person:last-child{border-bottom:0}
.top8-form{display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center;max-width:520px}
.top8-form label{margin:0}
.top8-form select{padding:6px;font:inherit;border:1px solid var(--field-line);background:var(--field);color:var(--ink)}
.top8-form button{grid-column:1/-1;justify-self:start}
.top8-form.enhanced>label,.top8-form.enhanced>select{display:none}
.top8-picker{grid-column:1/-1}
.top8-slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:6px;margin:8px 0;padding-left:24px}
.top8-slots li{padding:4px 6px;border:1px solid var(--line);background:var(--bg);display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.top8-slots li span{flex:1 1 100%;font-weight:bold;overflow-wrap:anywhere}
.top8-slots li.empty{color:var(--muted);font-style:italic}
.top8-slots li button,.top8-pool button{margin:0;grid-column:auto}
.top8-pool{display:flex;flex-wrap:wrap;gap:6px}
.top8-pool button.picked{background:var(--good)}
.new-strip{list-style:none;margin:0;padding:0;color:var(--bad);font-weight:bold}
.new-strip a{color:var(--bad)}
.comment.pending{opacity:.75;border-left:3px solid var(--accent);padding-left:8px}
.bulletin{border-bottom:1px solid var(--line);padding:10px 0}
.bulletin:last-of-type{border-bottom:0}
.bulletin .who{font-weight:bold}
.bulletin .when{font-size:12px;color:var(--muted);font-weight:normal;margin-left:8px}
.bulletin .subject{font-size:15px;margin:6px 0 2px}
.bulletin .text{white-space:pre-wrap;overflow-wrap:anywhere}
.blog-entry{border-bottom:1px solid var(--line);padding:10px 0}
.blog-entry:last-of-type{border-bottom:0}
.blog-entry .subject{font-size:17px;margin:0 0 2px}
.blog-entry .when{font-size:12px;color:var(--muted);margin:0}
.blog-entry .mood{font-size:13px;margin:4px 0 8px}
.blog-entry .text{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.5}
.blog-entry .entry-foot{font-size:13px;color:var(--muted)}
.blog-form textarea{min-height:240px}
.tag{font-size:11px;font-weight:normal;border:1px solid var(--line);padding:1px 5px;margin-left:6px;vertical-align:middle;color:var(--muted)}
.birthday-today{font-weight:bold;color:var(--accent)}
fieldset.birthday{border:0;padding:0;margin:10px 0}
fieldset.birthday legend{font-weight:bold;padding:0;margin-bottom:4px}
fieldset.birthday select{width:auto;display:inline-block;margin-right:6px}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.private-profile img.avatar.big{width:120px;height:120px;display:block;margin:0 0 8px}
.blocks{list-style:none;margin:0;padding:0}
.block{border-bottom:1px solid var(--line);padding:10px 0}
.block:last-child{border-bottom:0}
.block-name{font-size:15px}
.block-by{font-size:12px;color:var(--muted);margin:2px 0}
.block-desc{margin:6px 0}
.library-search{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin:10px 0}
.library-search input{flex:1 1 200px;width:auto}
.library-search select{width:auto}
.caught-up{color:var(--muted);text-align:center;border-top:1px dashed var(--line);padding-top:10px;margin-top:10px}
button.danger{background:var(--bad)}
details.inline-menu{display:inline-block}
details.inline-menu summary{cursor:pointer;color:var(--brand-2);font-size:13px}
details.inline-menu[open]{display:block;max-width:420px;padding:8px;border:1px solid var(--line);background:var(--panel)}
details.inline-menu p{margin:6px 0;font-size:13px}
img.avatar{width:40px;height:40px;object-fit:cover;border:1px solid var(--line);vertical-align:middle;margin-right:6px}
.comment .who img.avatar{display:block;width:64px;height:64px;margin:0 0 4px}
.profile-bar img.avatar{width:48px;height:48px}
.photo-grid{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px}
.photo-grid li{position:relative}
.photo-grid img{display:block;width:100%;aspect-ratio:1;object-fit:cover;border:1px solid var(--line);background:var(--bg)}
.badge-pic{position:absolute;left:4px;bottom:4px;padding:0 6px;background:var(--accent);color:#fff;font-size:11px;font-weight:bold}
.visually-hidden{position:absolute!important;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.uploader.enhanced .dropzone{display:block;margin:0;padding:28px 16px;text-align:center;border:2px dashed var(--brand-2);background:var(--bg);cursor:pointer;font-weight:normal}
.uploader.enhanced .dropzone b{display:block;font-size:16px;margin-bottom:4px}
.uploader.enhanced .dropzone .hint{display:block}
.uploader.enhanced .dropzone:hover,.uploader.enhanced .dropzone.over{border-color:var(--accent);background:var(--panel)}
.uploader.enhanced input[type=file]:focus-visible+.upload-options,.uploader.enhanced .dropzone:focus-within{outline:2px solid var(--accent)}
.uploader:not(.enhanced) .dropzone{font-weight:bold}
.uploader:not(.enhanced) .dropzone b{font-weight:bold}
.uploader:not(.enhanced) .dropzone .hint{font-weight:normal}
.upload-options{display:grid;grid-template-columns:auto 1fr;gap:0 10px;align-items:center}
.upload-options label{margin:8px 0}
.upload-list{list-style:none;margin:8px 0 0;padding:0}
.upload-list li{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding:4px 0;border-bottom:1px solid var(--line);font-size:13px}
.upload-list .upload-name{flex:1 1 180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.upload-list progress{width:140px}
.upload-list li.failed .upload-note{color:var(--bad)}
.upload-list li.done .upload-note{color:var(--good)}
.upload-list button.small{margin:0}
.photo-grid input.pick{position:absolute;top:6px;left:6px;width:20px;height:20px;margin:0;z-index:1;cursor:pointer;accent-color:var(--accent)}
.library.selecting .photo-grid li:has(input.pick:checked) img{outline:3px solid var(--accent);outline-offset:-3px}
.photo-grid li.fresh img{outline:2px solid var(--good);outline-offset:-2px}
.toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;padding:8px;margin:0 0 10px;background:var(--bg);border:1px solid var(--line);position:sticky;top:0;z-index:2}
.toolbar button{margin:0}
.toolbar .sel-count{font-weight:bold;flex:1 1 100%}
.toolbar .tool{display:inline-flex;align-items:center;gap:6px}
.toolbar label{display:inline;margin:0;font-weight:normal}
.toolbar select{font:inherit;padding:3px}
.picture-panel{display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start}
.avatar-big{width:128px;height:128px;object-fit:cover;display:block;border:1px solid var(--line);background:var(--bg)}
.avatar-big.empty{display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:12px;text-align:center}
.picture-actions{flex:1 1 240px}
.picture-actions label{margin-top:0}
.picture-actions progress{display:block;width:100%;margin-top:8px}
.picture-buttons{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:10px 0}
.picture-buttons button{margin:0}
.picture-choices{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(64px,1fr));gap:6px}
.picture-choices form{margin:0}
.picture-choices button.choice{margin:0;padding:0;background:none;border:2px solid transparent;width:100%;cursor:pointer}
.picture-choices button.choice[aria-current],.picture-choices button.choice:hover,.picture-choices button.choice:focus-visible{border-color:var(--accent)}
.picture-choices img{display:block;width:100%;aspect-ratio:1;object-fit:cover}
dialog.cropper{border:1px solid var(--line);background:var(--panel);color:var(--ink);padding:16px;max-width:calc(100vw - 24px)}
dialog.cropper::backdrop{background:rgba(0,0,0,.6)}
dialog.cropper h2{margin:0 0 10px;font-size:16px}
dialog.cropper label{display:inline;margin:0}
dialog.cropper input[type=range]{vertical-align:middle;width:200px}
.crop-view{display:block;width:min(320px,80vw);height:auto;aspect-ratio:1;cursor:grab;touch-action:none;border:1px solid var(--line)}
.crop-view:active{cursor:grabbing}
.crop-view:focus-visible{outline:3px solid var(--accent)}
.crop-buttons{display:flex;flex-wrap:wrap;gap:8px}
.crop-buttons button{margin:0}
.crop-status{min-height:1.5em;margin:6px 0}
.albums{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px 16px}
.albums [aria-current]{font-weight:bold;color:var(--ink)}
img.album-cover{width:28px;height:28px}
figure.photo{margin:0;text-align:center}
figure.photo img{max-width:100%;max-height:75vh;border:1px solid var(--line)}
figure.photo figcaption{margin-top:6px;font-style:italic}
.admin-note{margin:8px 0;padding:6px 10px;border:1px dashed var(--accent);font-size:13px}
.admin-note p{margin:4px 0 0}
.trace-result{margin-top:10px;padding-top:6px;border-top:1px solid var(--line)}
.trace-copies{margin:4px 0;padding-left:20px;font-size:13px}
input[type=file],select{font:inherit;color:var(--ink)}
.small-link{font-size:12px;margin-left:8px;font-weight:normal}
.new-message{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 12px}
.new-message label{margin:0}
.new-message select{width:auto;max-width:100%}
.link-actions{display:flex;flex-wrap:wrap;gap:8px}
.auth-phone .button{margin-top:6px}
@media (min-width:601px) and (pointer:fine){.auth-phone{display:none}}
@media (max-width:600px),(pointer:coarse){.auth-desk,.auth-desk+.qr{display:none}}
.settings-menu{display:flex;flex-wrap:wrap;gap:6px 16px;max-width:640px;margin:0 0 8px;padding:10px 14px;background:var(--panel);border:1px solid var(--line)}
.settings-head{margin:22px 0 6px;font-size:18px}
.settings-hint{max-width:640px}
.tool-list li{margin:6px 0}
.settings-section .panel{max-width:640px}
.bar .menu-toggle{display:none}
.people-search label{margin-top:0}
.people-search-row{display:flex;gap:8px;align-items:center}
.people-search-row input{flex:1}
.people-search-row button{margin-top:0}
.pager{display:flex;gap:16px;align-items:center}
.autosave-note{font-size:13px;color:var(--good);font-weight:normal}
.nav-links{display:contents}
.nav-menu{position:relative}
.nav-menu>summary{list-style:none;cursor:pointer;color:#fff;padding:4px 0;white-space:nowrap}
.nav-menu>summary::-webkit-details-marker{display:none}
.nav-menu>summary::after{content:"\\25BE";margin-left:4px;font-size:11px;opacity:.8}
.nav-menu>summary:hover{text-decoration:underline}
.nav-menu[open]>summary{text-decoration:underline}
.menu-panel{position:absolute;right:0;top:calc(100% + 8px);z-index:20;min-width:200px;display:flex;flex-direction:column;padding:6px 0;background:var(--panel);color:var(--ink);border:1px solid var(--line);border-radius:6px;box-shadow:0 8px 24px rgba(0,0,0,.25)}
.menu-panel>a,.menu-panel>form>button,.menu-panel .inline-menu>summary{display:block;width:100%;box-sizing:border-box;margin:0;padding:7px 14px;color:var(--ink);background:none;border:0;border-radius:0;font:inherit;text-align:left;text-decoration:none;cursor:pointer}
.menu-panel>a:hover,.menu-panel>form>button:hover,.menu-panel .inline-menu>summary:hover{background:var(--bg)}
.menu-panel>form{margin:4px 0 0;padding-top:4px;border-top:1px solid var(--line)}
.menu-panel .inline-menu form{padding:0 14px 8px}
.menu-panel .inline-menu p{margin:4px 0 8px;font-size:13px}
.menu-fine{display:block;padding:6px 14px;font-size:12px;color:var(--muted)}.menu-fine a{color:var(--muted)}
.bar .dot{display:inline-block;width:8px;height:8px;margin-left:5px;border-radius:50%;background:var(--accent);vertical-align:middle}
.bar-profile{display:flex;align-items:center;gap:8px;min-width:0;margin-right:auto}
.bar-profile h1{display:inline;margin:0;font-size:16px;color:#fff}
.bar-profile img.avatar{width:28px;height:28px}
.bar-profile .button.small,.bar-profile button.small{margin:0}
.bar-profile form{display:inline}
.bar-profile .profile-menu .menu-panel{left:0;right:auto}
.bar .muted{color:#cfd6e4}
.bar .ok{color:#9be3a8}
.bar-profile .button,.bar-profile button{white-space:nowrap}
.menu-panel>a.phone-only{display:none}
.menu-panel .menu-rule{border:0;border-top:1px solid var(--line);margin:4px 0}
body.profile-view .site-foot{display:none}
.menu-toggle .count{margin-left:4px}
@media (max-width:600px){
  .bar-inner.collapsible .nav-links{display:none}
  .bar-inner.collapsible.open .nav-links{display:flex;flex-direction:column;align-items:flex-start;width:100%;padding:4px 0 10px;gap:2px}
  .bar-inner.collapsible.open .nav-links .nav-menu{width:100%}
  .bar-inner.collapsible.open .nav-links .nav-menu>summary{pointer-events:none;margin-top:8px;font-size:12px;text-transform:uppercase;letter-spacing:.05em;opacity:.75}
  .bar-inner.collapsible.open .nav-links .nav-menu>summary::after{content:none}
  .bar-inner.collapsible.open .nav-links .menu-panel{position:static;min-width:0;padding:0;background:none;color:#fff;border:0;box-shadow:none}
  .bar-inner.collapsible.open .nav-links .menu-panel>a,.bar-inner.collapsible.open .nav-links .menu-panel>form>button{padding:4px 0;color:#fff}
  .bar-inner.collapsible.open .nav-links .menu-panel>form{border-color:rgba(255,255,255,.25)}
  .bar-inner.collapsible.open .nav-links .menu-fine,.bar-inner.collapsible.open .nav-links .menu-fine a{padding-left:0;color:#cfd6e4}
  .bar-profile{flex:1;min-width:0}
  .bar-profile .bar-action{display:none}
  .menu-panel>a.phone-only{display:block}
  .bar-profile h1{font-size:15px;max-width:40vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:inline-block;vertical-align:middle}
  .bar-inner.collapsible .menu-toggle{display:inline-block;margin-left:auto}
  body.profile-view .profile-bar{flex-wrap:nowrap;overflow-x:auto;white-space:nowrap;padding:6px 12px}
  body.profile-view .profile-bar img.avatar{width:32px;height:32px}
}
.new-message button{margin-top:0}
.welcome-toast{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:20;display:flex;flex-wrap:wrap;gap:8px;align-items:center;box-sizing:border-box;width:max-content;max-width:calc(100vw - 32px);padding:10px 14px;background:var(--panel);color:var(--ink);border:2px solid var(--accent);border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.35)}
.welcome-toast .button.small{margin:0}
.welcome-toast .close{margin-left:4px;font-size:20px;line-height:1;text-decoration:none;color:var(--muted)}
.welcome-form fieldset{border:0;padding:0;margin:0 0 18px}
.welcome-form legend{font-size:16px;font-weight:bold;color:var(--brand-2);padding:0}
.welcome-form legend .hint{font-weight:normal;font-size:13px;color:var(--muted)}
.welcome .body>p:first-of-type,.welcome-form{max-width:620px}
.look-choices{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:10px;margin-top:8px}
.look-choice{margin:0;font-weight:normal}
.look-choice input{position:absolute;opacity:0;width:1px;height:1px}
.look-choice .look-card{display:flex;flex-direction:column;gap:4px;height:100%;box-sizing:border-box;padding:8px;border:2px solid var(--line);border-radius:6px;background:var(--field);cursor:pointer}
.look-choice input:checked+.look-card{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent)}
.look-choice input:focus-visible+.look-card{outline:2px solid var(--accent);outline-offset:2px}
.look-choice .look-swatch{display:block;width:100%;height:28px;border-radius:4px;border:1px solid rgba(0,0,0,.2)}
.look-choice .blurb{font-size:12px;color:var(--muted)}
.tag{display:inline-block;margin-left:4px;padding:0 6px;border-radius:9px;background:var(--accent);color:#fff;font-size:11px;vertical-align:middle}
.warn{padding:8px 10px;border-left:4px solid var(--accent);background:var(--bg)}
.nudge-actions .button.small,.nudge-actions button.small{margin:0 6px 0 0}
.make-it-yours .checklist{list-style:none;margin:0;padding:0}
.make-it-yours .checklist li{padding:4px 0 4px 26px;position:relative}
.make-it-yours .checklist li::before{content:"";position:absolute;left:0;top:7px;width:14px;height:14px;border:2px solid var(--brand-2);border-radius:3px}
.make-it-yours .checklist li.done{color:var(--muted)}
.make-it-yours .checklist li.done::before{background:var(--good);border-color:var(--good)}
time[data-local]{white-space:nowrap}
`.trim();

// App shell: checks sign-in, shows the page named after # in the URL, and
// highlights it in the sidebar. New users must create a profile first.
const PAGES = ["lobbies", "friends", "profile", "heatmap", "moderation", "user"];
let me = { isModerator: false, username: null };
let catalog = null;

async function api(method, path, body) {
  // Changes are always sent as JSON; the server rejects anything else.
  const send = method !== "GET";
  const res = await fetch(path, {
    method,
    headers: send ? { "Content-Type": "application/json" } : {},
    body: send ? JSON.stringify(body || {}) : undefined,
  });
  if (res.status === 401) location.replace("/");
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong."), { status: res.status, data });
  return data;
}

function el(tag, props = {}, ...children) {
  const { dataset, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (dataset) Object.assign(node.dataset, dataset);
  node.append(...children);
  return node;
}

function showPage() {
  const [page, arg] = location.hash.slice(1).split("/");
  let target = PAGES.includes(page) ? page : "lobbies";
  if (target === "moderation" && !me.isModerator) target = "lobbies";
  if (!me.username) target = "profile"; // finish setup first
  for (const node of document.querySelectorAll("[data-page]")) node.hidden = node.dataset.page !== target;
  for (const link of document.querySelectorAll(".sidebar a[href^='#']")) {
    if (link.getAttribute("href") === `#${target}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (target === "lobbies") loadLobbies();
  if (target === "profile") loadProfile();
  if (target === "friends") loadFriends();
  if (target === "user") loadUser(decodeURIComponent(arg || ""));
  if (target === "moderation") loadModeration();
  if (target === "heatmap") loadHeatmap();
}

// ---- My profile ----

async function loadProfile() {
  if (!catalog) catalog = await api("GET", "/api/catalog");
  const { profile } = await api("GET", "/api/profile");
  const form = document.getElementById("profile-form");
  document.getElementById("setup-note").hidden = Boolean(profile);
  document.getElementById("profile-error").hidden = true;
  document.getElementById("profile-saved").hidden = true;

  const dorm = form.elements.dorm;
  if (dorm.options.length === 1) for (const d of catalog.dorms) dorm.append(el("option", { value: d, textContent: d }));
  renderMajorPicker(profile ? profile.majors : []);

  const mine = new Map((profile ? profile.games : []).map((g) => [g.game, g]));
  const list = document.getElementById("game-list");
  list.replaceChildren(...catalog.games.map((game) => {
    const g = mine.get(game) || {};
    const check = el("input", { type: "checkbox", checked: mine.has(game), value: game });
    const rank = el("input", { type: "text", placeholder: "Rank", maxLength: 30, value: g.rank || "" });
    const ign = el("input", { type: "text", placeholder: "In-game name", maxLength: 40, value: g.inGameName || "" });
    const sync = () => { rank.hidden = ign.hidden = !check.checked; };
    check.addEventListener("change", sync);
    sync();
    return el("div", { className: "game-row" }, el("label", {}, check, game), rank, ign);
  }));

  avatarChoice = { ...(profile ? profile.avatar : { color: "brown", item: "none" }) };
  renderAvatarPicker();
  document.getElementById("delete-section").hidden = !profile;
  document.getElementById("blocked-section").hidden = !profile;
  if (profile) loadBlocked();
  document.getElementById("delete-error").hidden = true;
  document.getElementById("delete-form").reset();

  form.elements.otherGames.value = profile && profile.otherGames ? profile.otherGames.join(", ") : "";
  form.elements.username.value = profile ? profile.username : "";
  form.elements.realName.value = (profile && profile.realName) || "";
  dorm.value = (profile && profile.dorm) || "";
  const preview = document.getElementById("preview-link");
  preview.hidden = !profile;
  if (profile) preview.querySelector("a").href = `#user/${encodeURIComponent(profile.username)}`;
}

// ---- Majors picker ----

function majorLabel(code) {
  for (const d of catalog.departments) {
    if (code === d.code) return `Course ${d.code} (${d.name})`;
    const p = d.programs.find(([c]) => c === code);
    if (p) return `${p[0]} (${p[1]})`;
  }
  return code;
}

function pickedMajors() {
  return [...document.querySelectorAll("#major-options input:checked")].map((c) => c.value);
}

function renderMajorPicker(selected) {
  const order = [...selected];
  const box = (code, label, cls) => {
    const check = el("input", { type: "checkbox", value: code, checked: selected.includes(code) });
    return el("label", { className: cls || "" }, check, " ", label);
  };
  const rows = [];
  for (const d of catalog.departments) {
    rows.push(box(d.code, `Course ${d.code} (${d.name})`));
    // A program numbered like its department ("2") is the same pick as the department.
    for (const [code, name] of d.programs) if (code !== d.code) rows.push(box(code, `${code} ${name}`, "program"));
  }
  for (const x of catalog.majorExtras) rows.push(box(x, x));
  const options = document.getElementById("major-options");
  options.replaceChildren(...rows);
  const summary = document.getElementById("major-summary");
  const sync = () => {
    const picked = new Set(pickedMajors());
    for (let i = order.length - 1; i >= 0; i--) if (!picked.has(order[i])) order.splice(i, 1);
    for (const p of picked) if (!order.includes(p)) order.push(p);
    const full = order.length >= catalog.maxMajors;
    for (const c of options.querySelectorAll("input")) c.disabled = full && !c.checked;
    summary.textContent = order.length ? order.map(majorLabel).join(", ") : "Don't show";
  };
  options.addEventListener("change", sync);
  sync();
  // Keep the student's order (first pick first) when saving.
  pickedMajorsOrder = order;
}
let pickedMajorsOrder = [];

// The re-identification warning: the server answers 409 when what you're
// about to show could point to you. Explain, and let the student go back or
// save anyway.
function listWords(words) {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function showRiskWarning(warning) {
  const box = document.getElementById("profile-risk");
  const parts = [];
  if (warning.realName) parts.push("Your real name tells everyone who you are.");
  if (warning.fields.length) {
    parts.push(`Fewer than ${warning.k} other students on BeaverParty show the same ${listWords(warning.fields)} as you, so together they could point to you.`);
  }
  const save = el("button", { type: "button", textContent: "Save anyway" });
  save.addEventListener("click", () => saveProfile(true));
  const back = el("button", { type: "button", className: "secondary", textContent: "Go back and change it" });
  back.addEventListener("click", () => { box.hidden = true; });
  box.replaceChildren(el("p", {}, el("strong", { textContent: "Before you save: " }), parts.join(" ")),
    el("p", { className: "small", textContent: "You can leave a field blank, or pick a whole course instead of a program." }),
    el("p", { className: "actions" }, save, back));
  box.hidden = false;
  box.scrollIntoView({ block: "nearest" });
}

document.getElementById("profile-form").addEventListener("submit", (event) => {
  event.preventDefault();
  saveProfile(false);
});

async function saveProfile(acknowledgeRisk) {
  const form = document.getElementById("profile-form");
  document.getElementById("profile-risk").hidden = true;
  const games = [...document.querySelectorAll("#game-list .game-row")]
    .map((row) => {
      const [check, rank, ign] = row.querySelectorAll("input");
      return check.checked ? { game: check.value, rank: rank.value, inGameName: ign.value } : null;
    })
    .filter(Boolean);
  const error = document.getElementById("profile-error");
  try {
    const { profile } = await api("PUT", "/api/profile", {
      username: form.elements.username.value,
      realName: form.elements.realName.value,
      dorm: form.elements.dorm.value,
      majors: [...pickedMajorsOrder],
      avatar: avatarChoice,
      games,
      otherGames: form.elements.otherGames.value.split(",").map((s) => s.trim()).filter(Boolean),
      acknowledgeRisk,
    });
    const firstTime = !me.username;
    me.username = profile.username;
    me.invisible = profile.invisible;
    me.avatar = profile.avatar;
    renderMyStatus();
    renderMe();
    error.hidden = true;
    if (firstTime) {
      history.replaceState(null, "", "#lobbies");
      return showPage();
    }
    document.getElementById("profile-saved").hidden = false;
    loadProfile();
  } catch (err) {
    if (err.status === 409 && err.data && err.data.warning) {
      error.hidden = true;
      return showRiskWarning(err.data.warning);
    }
    error.textContent = err.message;
    error.hidden = false;
  }
}

let avatarChoice = { color: "brown", item: "none" };

function renderAvatarPicker() {
  document.getElementById("avatar-preview").replaceChildren(beaverSvg(avatarChoice, 96));
  const row = (id, key, values) => document.getElementById(id).replaceChildren(...values.map((value) => {
    const button = el("button", {
      type: "button", className: "choice", title: AVATAR_LABELS[value],
      ariaPressed: String(avatarChoice[key] === value), ariaLabel: AVATAR_LABELS[value],
    }, beaverSvg({ ...avatarChoice, [key]: value }, 40));
    button.addEventListener("click", () => { avatarChoice[key] = value; renderAvatarPicker(); });
    return button;
  }));
  row("avatar-colors", "color", catalog.avatarColors);
  row("avatar-items", "item", catalog.avatarItems);
}

document.getElementById("delete-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!confirm("Delete your BeaverParty account? This can't be undone.")) return;
  try {
    await api("POST", "/api/account/delete", { confirm: event.target.elements.confirm.value });
    location.replace("/");
  } catch (err) { showError("delete-error", err); }
});

// ---- Blocking and reporting ----

async function setBlocked(username, block) {
  await api(block ? "PUT" : "DELETE", `/api/blocks/${encodeURIComponent(username)}`);
}

async function loadBlocked() {
  const { blocked } = await api("GET", "/api/blocks");
  document.getElementById("blocked-empty").hidden = blocked.length > 0;
  document.getElementById("blocked-list").replaceChildren(...blocked.map((username) => {
    const undo = el("button", { type: "button", className: "secondary small-button", textContent: "Unblock" });
    undo.addEventListener("click", async () => { await setBlocked(username, false); loadBlocked(); });
    return el("li", {}, userLink(username), undo);
  }));
}

// Small Report / Block buttons for another player, e.g. in a lobby roster.
function playerActions(username, { lobbyId = null, blocked = false, onChange } = {}) {
  const report = el("button", { type: "button", className: "link-button", textContent: "Report" });
  report.addEventListener("click", () => openReport(username, lobbyId, onChange));
  const block = el("button", { type: "button", className: "link-button", textContent: blocked ? "Unblock" : "Block" });
  block.addEventListener("click", async () => {
    if (!blocked && !confirm(`Block ${username}? They won't be told.`)) return;
    await setBlocked(username, !blocked);
    if (onChange) onChange();
  });
  return el("span", { className: "player-actions" }, report, block);
}

let reportTarget = null;

// `message` is the chat message being reported, if the student picked one.
function openReport(username, lobbyId, onDone, message = null) {
  reportTarget = { username, lobbyId, onDone, messageId: message ? message.id : null };
  const quote = document.getElementById("report-message");
  quote.hidden = !message;
  quote.textContent = message ? `${username}: ${message.body}` : "";
  const form = document.getElementById("report-form");
  form.reset();
  const reasons = form.elements.reason;
  if (reasons.options.length === 1) for (const r of catalog.reportReasons) reasons.append(el("option", { value: r, textContent: r }));
  document.getElementById("report-name").textContent = username;
  document.getElementById("report-context").textContent = lobbyId
    ? (message
      ? "Moderators will see this message highlighted, along with a copy of this lobby's chat."
      : "A copy of this lobby's chat will be saved with the report. To point to one message, use Report next to it in the chat.")
    : "This reports their profile (for example, an offensive username). To report something said in chat, report them from the lobby.";
  showError("report-error", null);
  document.getElementById("report-dialog").showModal();
}

document.getElementById("report-cancel").addEventListener("click", () => document.getElementById("report-dialog").close());

document.getElementById("report-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const f = event.target.elements;
  const { username, lobbyId, onDone, messageId } = reportTarget;
  try {
    await api("POST", "/api/reports", { username, lobbyId, messageId, reason: f.reason.value, details: f.details.value });
    if (f.alsoBlock.checked) await setBlocked(username, true);
    document.getElementById("report-dialog").close();
    alert(f.alsoBlock.checked
      ? "Thanks. A moderator will look at your report, and you'll be told when it's been reviewed. You've also blocked them."
      : "Thanks. A moderator will look at your report, and you'll be told when it's been reviewed. If you don't feel safe around this player, you can block them from their profile or a lobby.");
    if (onDone) onDone();
  } catch (err) { showError("report-error", err); }
});

// Avatar circles for a lobby's players, plus empty circles for open spots.
function seats(lobby) {
  const row = el("div", { className: "seats", ariaLabel: `${lobby.members.length} of ${lobby.slots} spots taken` });
  const held = lobby.held || 0;
  for (let i = 0; i < lobby.slots; i++) {
    const isHeld = i >= lobby.members.length && i < lobby.members.length + held;
    const seat = el("span", { className: i < lobby.members.length ? "seat filled" : isHeld ? "seat held" : "seat" });
    if (isHeld) seat.title = "Held for a player who reserved it";
    if (i < lobby.members.length) {
      seat.title = lobby.members[i];
      seat.append(beaverSvg(lobby.avatars[i], 38));
    }
    row.append(seat);
  }
  return row;
}

// ---- Lobbies ----

let myLobbyId = null;
let stream = null;
let streamLobby = undefined;

function userLink(username) {
  return el("a", { href: `#user/${encodeURIComponent(username)}`, textContent: username });
}

// ---- Online status ----

// A dot that live "presence" events keep up to date. Invisible students
// come through as offline, same as if they had the app closed.
function presenceDot(username, online) {
  const dot = el("span", { className: "presence", dataset: { user: username || "" } });
  setDot(dot, online);
  return dot;
}

function setDot(dot, online) {
  dot.classList.toggle("on", online);
  dot.title = online ? "Online" : "Offline";
  dot.setAttribute("role", "img");
  dot.setAttribute("aria-label", dot.title);
}

function onPresence({ username, online }) {
  if (!username) return;
  for (const dot of document.querySelectorAll(`.presence[data-user="${CSS.escape(username)}"]`)) setDot(dot, online);
  const status = document.getElementById("user-status");
  if (status.dataset.user === username) status.textContent = online ? "Online now" : "Offline";
}

function renderMyStatus() {
  const button = document.getElementById("status-toggle");
  button.hidden = !me.username;
  const label = me.invisible ? "Invisible" : "Online";
  button.replaceChildren(el("span", { className: me.invisible ? "presence" : "presence on", ariaHidden: "true" }),
    el("span", { className: "status-label", textContent: label }));
  button.ariaLabel = `Status: ${label}`;
  button.title = me.invisible
    ? "Everyone sees you as offline. Click to show as online."
    : "Others can see you're online. Click to go invisible.";
}

document.getElementById("status-toggle").addEventListener("click", async () => {
  try {
    const { invisible } = await api("PUT", "/api/status", { invisible: !me.invisible });
    me.invisible = invisible;
    renderMyStatus();
  } catch (err) { alert(err.message); }
});

function showError(id, err) {
  const node = document.getElementById(id);
  node.textContent = err ? err.message : "";
  node.hidden = !err;
}

// One live connection: the lobby list, plus your lobby's chat if you're in one.
function connect() {
  if (stream && streamLobby === myLobbyId) return;
  if (stream) stream.close();
  streamLobby = myLobbyId;
  stream = new EventSource(myLobbyId ? `/api/events?lobby=${myLobbyId}` : "/api/events");
  stream.addEventListener("changed", () => loadLobbies());
  stream.addEventListener("message", (e) => addMessage(JSON.parse(e.data)));
  stream.addEventListener("presence", (e) => onPresence(JSON.parse(e.data)));
  stream.addEventListener("friends", () => {
    if (!document.querySelector('[data-page="friends"]').hidden) loadFriends();
    else refreshFriendCount();
    const user = document.querySelector('[data-page="user"]');
    if (!user.hidden) loadUser(document.getElementById("user-name").textContent);
  });
}

async function loadLobbies() {
  if (!me.username || document.querySelector('[data-page="lobbies"]').hidden) return;
  if (!catalog) catalog = await api("GET", "/api/catalog");
  fillGameSelects();
  const filters = new URLSearchParams(new FormData(document.getElementById("filter-form")));
  for (const [k, v] of [...filters]) if (!v) filters.delete(k);
  const data = await api("GET", `/api/lobbies?${filters}`);
  myLobbyId = data.myLobbyId;
  document.getElementById("my-lobby").hidden = !myLobbyId;
  document.getElementById("browse-lobbies").hidden = Boolean(myLobbyId);
  if (myLobbyId) await renderMyLobby();
  else {
    renderList(data.lobbies);
    renderUpcoming(data.upcoming || []);
    renderHolds(data.holds || []);
    await loadRecent();
  }
  connect();
}

function fillGameSelects() {
  const create = document.querySelector("#create-form select[name=game]");
  if (create.options.length) return;
  for (const g of [...catalog.games, "Other"]) create.append(el("option", { value: g, textContent: g }));
  const filter = document.querySelector("#filter-form select[name=game]");
  for (const g of catalog.games) filter.append(el("option", { value: g, textContent: g }));
}

function describe(lobby) {
  const bits = [`${lobby.members.length}/${lobby.slots} players`, lobby.vibe, lobby.voice ? "voice on" : "no voice"];
  if (lobby.held) bits.splice(1, 0, `${lobby.held} held`);
  if (lobby.rank) bits.push(`rank: ${lobby.rank}`);
  return bits.join(" · ");
}

function renderList(list) {
  document.getElementById("lobby-empty").hidden = list.length > 0;
  document.getElementById("lobby-list").replaceChildren(...list.map((lobby) => {
    const join = el("button", { type: "button", textContent: "Join" });
    join.addEventListener("click", async () => {
      try {
        await api("POST", `/api/lobbies/${lobby.id}/join`);
        showError("join-error", null);
        loadLobbies();
      } catch (err) { showError("join-error", err); }
    });
    const members = el("p", { className: "small" }, "Players: ");
    lobby.members.forEach((m, i) => members.append(i ? ", " : "", presenceDot(m, lobby.online[i]), userLink(m)));
    return el("div", { className: "lobby-card" },
      el("div", {}, el("h3", { textContent: lobby.game }), el("p", { className: "muted", textContent: describe(lobby) }), seats(lobby), members),
      join);
  }));
}

function startLabel(sqlTime) {
  return new Date(sqlTime.replace(" ", "T") + "Z").toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// "Your spot is held" banners for lobbies you reserved that have opened.
function renderHolds(holds) {
  const box = document.getElementById("held-spots");
  box.hidden = holds.length === 0;
  box.replaceChildren(...holds.map((h) => {
    const until = new Date(h.heldUntil.replace(" ", "T") + "Z").toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    const join = el("button", { type: "button", textContent: "Join" });
    join.addEventListener("click", async () => {
      try { await api("POST", `/api/lobbies/${h.id}/join`); showError("join-error", null); loadLobbies(); }
      catch (err) { showError("join-error", err); }
    });
    return el("div", { className: "notice held-banner" },
      el("span", {}, el("strong", { textContent: `Your ${h.game} lobby is open. ` }), `Your spot is held until ${until}.`), join);
  }));
}

function renderUpcoming(list) {
  document.getElementById("upcoming-section").hidden = list.length === 0;
  document.getElementById("upcoming-list").replaceChildren(...list.map((u) => {
    const bits = [`${u.reserved.length + 1}/${u.slots} spots reserved`, u.vibe, u.voice ? "voice on" : "no voice"];
    if (u.rank) bits.push(`rank: ${u.rank}`);
    const host = el("p", { className: "small" }, beaverSvg(u.avatar, 20), " Host: ", userLink(u.host));
    const who = el("p", { className: "small" });
    if (u.reserved.length) {
      who.append("Reserved: ");
      u.reserved.forEach((name, i) => who.append(i ? ", " : "", beaverSvg(u.reservedAvatars[i], 20), " ", userLink(name)));
    }
    const side = [];
    if (!u.isMine) {
      const full = !u.isReserved && u.reserved.length + 1 >= u.slots;
      const b = el("button", { type: "button", className: u.isReserved ? "secondary" : "",
        textContent: u.isReserved ? "Cancel reservation" : full ? "All spots reserved" : "Reserve a spot", disabled: full });
      b.addEventListener("click", async () => {
        try {
          await api(u.isReserved ? "DELETE" : "POST", `/api/scheduled/${u.id}/reserve`);
          showError("upcoming-error", null);
          loadLobbies();
        } catch (err) { showError("upcoming-error", err); }
      });
      side.push(b);
    }
    if (u.isMine) {
      const cancel = el("button", { type: "button", className: "secondary", textContent: "Cancel" });
      cancel.addEventListener("click", async () => {
        if (!confirm("Cancel your scheduled lobby?")) return;
        try { await api("DELETE", `/api/scheduled/${u.id}`); showError("upcoming-error", null); loadLobbies(); }
        catch (err) { showError("upcoming-error", err); }
      });
      side.push(cancel);
    }
    return el("div", { className: "lobby-card upcoming" },
      el("div", {}, el("h3", { textContent: u.game }),
        el("p", { className: "when-label", textContent: `Opens ${startLabel(u.startsAt)}` }),
        el("p", { className: "muted", textContent: bits.join(" · ") }), host, who),
      ...side);
  }));
}

async function renderMyLobby() {
  const { lobby } = await api("GET", `/api/lobbies/${myLobbyId}`);
  document.getElementById("lobby-state").textContent = lobby.state;
  document.getElementById("lobby-title").textContent = lobby.game;
  document.getElementById("lobby-meta").textContent = `Hosted by ${lobby.host} · ${describe(lobby)}`;
  document.getElementById("lobby-seats").replaceWith(Object.assign(seats(lobby), { id: "lobby-seats" }));
  document.getElementById("lobby-roster").replaceChildren(...lobby.roster.map((r) => {
    const li = el("li", {}, beaverSvg(r.avatar, 28), presenceDot(r.username, r.online), userLink(r.username));
    if (r.isModerator) li.append(modBadge());
    if (r.inGameName) li.append(` (in game: ${r.inGameName})`);
    if (r.blocked) li.append(el("span", { className: "muted small", textContent: " blocked, chat hidden" }));
    if (r.username && r.username !== me.username) {
      li.append(playerActions(r.username, { lobbyId: lobby.id, blocked: r.blocked, onChange: renderMyLobby }));
    }
    return li;
  }));
  const discord = document.getElementById("lobby-discord");
  if (lobby.discordInvite) {
    discord.replaceChildren("Discord: ", el("a", { href: lobby.discordInvite, textContent: lobby.discordInvite, target: "_blank", rel: "noopener noreferrer" }));
  } else {
    discord.replaceChildren(el("span", { className: "muted", textContent:
      lobby.hasDiscordInvite ? "The Discord invite will appear here once the lobby fills." : "No Discord invite for this lobby." }));
  }
  document.getElementById("close-lobby").hidden = !lobby.isHost;
  document.getElementById("leave-lobby").textContent = lobby.isHost ? "Leave (closes the lobby)" : "Leave lobby";
  const log = document.getElementById("chat-log");
  log.replaceChildren();
  lobby.messages.forEach(addMessage);
}

// Each username always gets the same palette color in chat.
function playerColor(username) {
  let h = 2166136261; // FNV-1a, then mixed so similar names spread out
  for (const c of username || "") { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
  h ^= h >>> 16; h = Math.imul(h, 0x45d9f3b); h ^= h >>> 16;
  return `p${(h >>> 0) % 4}`;
}

function modBadge() {
  return el("span", { className: "badge mod", textContent: "Mod", title: "BeaverParty moderator" });
}

function addMessage(m) {
  const log = document.getElementById("chat-log");
  if (log.querySelector(`[data-id="${m.id}"]`)) return;
  const time = new Date(m.createdAt.replace(" ", "T") + "Z").toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  log.append(el("p", { dataset: { id: m.id } },
    el("span", { className: `who ${playerColor(m.username)}`, textContent: m.username || "(deleted)" }),
    m.isModerator ? modBadge() : "", m.isModerator ? " " : "",
    m.body, el("span", { className: "when", textContent: time }),
    reportMessageButton(m)));
  log.scrollTop = log.scrollHeight;
}

// A small "Report" next to someone else's chat message.
function reportMessageButton(m) {
  if (!m.username || m.username === me.username) return "";
  const b = el("button", { type: "button", className: "link-button report-msg", textContent: "Report", title: "Report this message" });
  b.addEventListener("click", () => openReport(m.username, myLobbyId, renderMyLobby, m));
  return b;
}
document.getElementById("chat-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = event.target.elements.body;
  if (!input.value.trim()) return;
  try {
    const { message } = await api("POST", `/api/lobbies/${myLobbyId}/messages`, { body: input.value });
    input.value = "";
    addMessage(message);
    showError("lobby-error", null);
  } catch (err) { showError("lobby-error", err); }
});

for (const action of ["leave", "close"]) {
  document.getElementById(`${action}-lobby`).addEventListener("click", async () => {
    if (action === "close" && !confirm("Close this lobby for everyone?")) return;
    try {
      await api("POST", `/api/lobbies/${myLobbyId}/${action}`);
      loadLobbies();
    } catch (err) { showError("lobby-error", err); }
  });
}

document.querySelector("#create-form select[name=game]").addEventListener("change", (e) => {
  document.getElementById("other-game").hidden = e.target.value !== "Other";
});

document.querySelector("#create-form select[name=when]").addEventListener("change", (e) => {
  const later = e.target.value === "later";
  document.getElementById("starts-at").hidden = !later;
  document.getElementById("create-submit").textContent = later ? "Schedule" : "Create";
});

document.getElementById("create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const f = event.target.elements;
  try {
    let startsAt = null;
    if (f.when.value === "later") {
      if (!f.startsAt.value) throw new Error("Pick a start time.");
      startsAt = new Date(f.startsAt.value).toISOString(); // the browser's local time -> UTC
    }
    await api("POST", "/api/lobbies", {
      game: f.game.value, otherGame: f.otherGame.value, slots: Number(f.slots.value), vibe: f.vibe.value,
      rank: f.rank.value, voice: f.voice.checked, discordInvite: f.discordInvite.value, startsAt,
    });
    event.target.reset();
    document.getElementById("starts-at").hidden = true;
    document.getElementById("create-submit").textContent = "Create";
    document.getElementById("create-box").open = false;
    showError("create-error", null);
    loadLobbies();
  } catch (err) { showError("create-error", err); }
});

document.getElementById("filter-form").addEventListener("change", () => loadLobbies());
// Typing a rank filters as you go, after a short pause.
let rankTimer = null;
document.querySelector("#filter-form input[name=rank]").addEventListener("input", () => {
  clearTimeout(rankTimer);
  rankTimer = setTimeout(loadLobbies, 300);
});
document.getElementById("filter-form").addEventListener("submit", (e) => { e.preventDefault(); loadLobbies(); });

// ---- Endorsements for recently closed lobbies ----

async function loadRecent() {
  const { badges, lobbies } = await api("GET", "/api/endorsements");
  document.getElementById("recent-games").hidden = lobbies.length === 0;
  document.getElementById("recent-list").replaceChildren(...lobbies.map((lobby) => {
    const closed = new Date(lobby.closedAt.replace(" ", "T") + "Z").toLocaleDateString([], { month: "short", day: "numeric" });
    return el("div", { className: "lobby-card endorse-card" },
      el("h3", { textContent: `${lobby.game} · ${closed}` }),
      ...lobby.players.map((player) => endorseRow(lobby.id, player, badges)));
  }));
}

function endorseRow(lobbyId, player, badges) {
  const boxes = badges.map((badge) => el("input", { type: "checkbox", value: badge, checked: player.given.includes(badge) }));
  const saved = el("span", { className: "muted small", textContent: "Saved", hidden: true });
  const row = el("div", { className: "endorse-row" },
    userLink(player.username),
    ...boxes.map((box) => el("label", { className: "endorse-option" }, box, badgeIcon(box.value, 14), box.value)),
    saved,
    playerActions(player.username, { lobbyId, onChange: loadRecent }));
  row.addEventListener("change", async () => {
    try {
      await api("PUT", `/api/lobbies/${lobbyId}/endorsements`, {
        username: player.username,
        badges: boxes.filter((b) => b.checked).map((b) => b.value),
      });
      saved.hidden = false;
      showError("endorse-error", null);
    } catch (err) { showError("endorse-error", err); }
  });
  return row;
}

// ---- Friends ----

// The sidebar chip: your avatar and username, linking to your profile.
function renderMe() {
  document.getElementById("me-avatar").replaceChildren(me.avatar ? beaverSvg(me.avatar, 28) : "");
  document.getElementById("me-name").textContent = me.username || "My profile";
}

function setFriendCount(n) {
  const badge = document.getElementById("friend-count");
  badge.textContent = n;
  badge.hidden = !n;
  badge.ariaLabel = `${n} friend request${n === 1 ? "" : "s"}`;
}

async function refreshFriendCount() {
  const { incoming } = await api("GET", "/api/friends");
  setFriendCount(incoming.length);
}

async function friendAction(action, username) {
  try {
    const { relation } = await api("POST", action ? `/api/friends/${action}` : "/api/friends", { username });
    showError("friend-error", null);
    return relation;
  } catch (err) {
    showError("friend-error", err);
    showError("user-friend-error", err);
    return null;
  }
}

function button(label, onClick, className = "") {
  const b = el("button", { type: "button", textContent: label, className });
  b.addEventListener("click", onClick);
  return b;
}

// One row in a list of people: avatar, (dot), name, then buttons.
function personRow(p, buttons, showDot) {
  return el("li", {},
    beaverSvg(p.avatar, 32),
    showDot ? presenceDot(p.username, p.online) : "",
    userLink(p.username),
    el("span", { className: "actions" }, ...buttons));
}

// Buttons for how you relate to someone; used in search and on profiles.
function relationButtons(username, relation, after) {
  const act = (action) => async () => { if ((await friendAction(action, username)) !== null) after(); };
  if (relation === "friend") return [el("span", { className: "muted small", textContent: "Friends" })];
  if (relation === "sent") return [el("span", { className: "muted small", textContent: "Requested" }), button("Cancel", act("remove"), "secondary")];
  if (relation === "received") return [button("Accept", act("accept")), button("Decline", act("remove"), "secondary")];
  return [button("Add friend", act(""))];
}

async function loadFriends() {
  const { friends, incoming, outgoing } = await api("GET", "/api/friends");
  setFriendCount(incoming.length);
  const reload = () => { loadFriends(); runSearch(); };
  const act = (action, username, confirmText) => async () => {
    if (confirmText && !confirm(confirmText)) return;
    if ((await friendAction(action, username)) !== null) reload();
  };
  document.getElementById("incoming-box").hidden = incoming.length === 0;
  document.getElementById("incoming-list").replaceChildren(...incoming.map((p) =>
    personRow(p, [button("Accept", act("accept", p.username)), button("Decline", act("remove", p.username), "secondary")])));
  document.getElementById("friend-empty").hidden = friends.length > 0;
  document.getElementById("friend-list").replaceChildren(...friends.map((p) =>
    personRow(p, [button("Remove", act("remove", p.username, `Remove ${p.username} from your friends?`), "secondary")], true)));
  document.getElementById("outgoing-box").hidden = outgoing.length === 0;
  document.getElementById("outgoing-list").replaceChildren(...outgoing.map((p) =>
    personRow(p, [button("Cancel", act("remove", p.username), "secondary")])));
}

let searchTimer = null;
async function runSearch() {
  const q = document.getElementById("friend-q").value.trim();
  const list = document.getElementById("search-results");
  const empty = document.getElementById("search-empty");
  if (q.length < 3) { list.replaceChildren(); empty.hidden = true; return; }
  const { results } = await api("GET", `/api/friends/search?q=${encodeURIComponent(q)}`);
  if (document.getElementById("friend-q").value.trim() !== q) return; // typed more since
  empty.hidden = results.length > 0;
  list.replaceChildren(...results.map((p) =>
    personRow(p, relationButtons(p.username, p.relation, () => { loadFriends(); runSearch(); }), p.relation === "friend")));
}
document.getElementById("friend-q").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(runSearch, 250);
});
document.getElementById("friend-search").addEventListener("submit", (e) => { e.preventDefault(); runSearch(); });

// ---- Someone's public profile ----

async function loadUser(username) {
  const name = document.getElementById("user-name");
  const details = document.getElementById("user-details");
  const missing = document.getElementById("user-missing");
  name.textContent = username;
  if (!catalog) catalog = await api("GET", "/api/catalog");
  details.replaceChildren();
  document.getElementById("user-avatar").replaceChildren();
  document.getElementById("user-friend").replaceChildren();
  document.getElementById("user-mod").hidden = true;
  document.getElementById("user-actions").hidden = true;
  document.getElementById("user-action-note").hidden = true;
  const status = document.getElementById("user-status");
  status.textContent = "";
  status.dataset.user = "";
  missing.hidden = true;
  try {
    const { profile } = await api("GET", `/api/profiles/${encodeURIComponent(username)}`);
    name.textContent = profile.username;
    document.getElementById("user-mod").hidden = !profile.isModerator;
    const mine = profile.username === me.username;
    document.getElementById("user-actions").hidden = mine;
    const block = document.getElementById("user-block");
    block.textContent = profile.blockedByMe ? "Unblock" : "Block";
    block.onclick = async () => {
      if (!profile.blockedByMe && !confirm(`Block ${profile.username}? They won't be told.`)) return;
      await setBlocked(profile.username, !profile.blockedByMe);
      loadUser(profile.username);
    };
    document.getElementById("user-report").onclick = () => openReport(profile.username, null);
    const note = document.getElementById("user-action-note");
    note.hidden = !profile.blockedByMe;
    note.textContent = "You blocked this player. They aren't told.";
    document.getElementById("user-avatar").replaceChildren(beaverSvg(profile.avatar, 72));
    status.dataset.user = profile.username;
    status.textContent = profile.online ? "Online now" : "Offline";
    const isMe = profile.username === me.username;
    const reload = () => { loadUser(profile.username); refreshFriendCount(); };
    document.getElementById("user-friend").replaceChildren(
      ...(isMe ? [] : relationButtons(profile.username, profile.friend, reload)),
      el("span", { id: "user-friend-error", className: "error", hidden: true }));
    const rows = [["Games", profile.games.map((g) => (g.rank ? `${g.game} (${g.rank})` : g.game)).join(", ")]];
    const earned = (profile.badges || []).filter((b) => b.count > 0);
    rows.push(["Badges", earned.length ? el("span", { className: "badge-chips" }, ...earned.map(badgeChip)) : "None yet"]);
    if (profile.realName) rows.push(["Real name", profile.realName]);
    if (profile.dorm) rows.push(["Dorm", profile.dorm]);
    if (profile.majors && profile.majors.length) rows.push([profile.majors.length > 1 ? "Majors" : "Major", profile.majors.map(majorLabel).join(", ")]);
    for (const [k, v] of rows) details.append(el("dt", { textContent: k }), typeof v === "string" ? el("dd", { textContent: v }) : el("dd", {}, v));
  } catch {
    missing.hidden = false;
  }
}

// ---- Moderation (moderators only) ----

function shortDate(sqlTime) {
  if (!sqlTime) return "";
  return new Date(sqlTime.replace(" ", "T") + "Z").toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

async function loadModeration() {
  let data;
  try {
    data = await api("GET", "/api/moderation");
    showError("mod-error", null);
  } catch (err) { return showError("mod-error", err); }
  document.getElementById("mod-count").textContent = data.reports.length;
  document.getElementById("mod-empty").hidden = data.reports.length > 0;
  document.getElementById("mod-reports").replaceChildren(...data.reports.map(reportCard));

  document.getElementById("mod-appeal-count").textContent = data.appeals.length;
  document.getElementById("mod-appeals-empty").hidden = data.appeals.length > 0;
  document.getElementById("mod-appeals").replaceChildren(...data.appeals.map(appealCard));

  document.getElementById("mod-games-count").textContent = data.gameSuggestions.length;
  document.getElementById("mod-games-empty").hidden = data.gameSuggestions.length > 0;
  document.getElementById("mod-games").replaceChildren(...data.gameSuggestions.map((g) => {
    const name = el("input", { type: "text", value: g.name, maxLength: 40, ariaLabel: "Name to add it as" });
    const add = el("button", { type: "button", className: "small-button", textContent: "Add to list" });
    const dismiss = el("button", { type: "button", className: "secondary small-button", textContent: "Dismiss" });
    const act = (path, body) => async () => {
      try { await api("POST", path, body()); catalog = await api("GET", "/api/catalog"); loadModeration(); } catch (err) { showError("mod-error", err); }
    };
    add.addEventListener("click", act("/api/moderation/games/add", () => ({ key: g.key, name: name.value })));
    dismiss.addEventListener("click", act("/api/moderation/games/dismiss", () => ({ key: g.key })));
    return el("li", { className: "game-suggestion" }, name, el("span", { className: "muted small", textContent: `${plural(g.students, "student")}` }), add, dismiss);
  }));

  document.getElementById("mod-banned-empty").hidden = data.banned.length > 0;
  document.getElementById("mod-banned").replaceChildren(...data.banned.map((username) => {
    const lift = el("button", { type: "button", className: "secondary small-button", textContent: "Lift ban" });
    lift.addEventListener("click", async () => {
      if (!confirm(`Lift the ban on ${username}? They'll be able to sign in again.`)) return;
      try { await api("POST", "/api/moderation/unban", { username }); loadModeration(); } catch (err) { showError("mod-error", err); }
    });
    return el("li", {}, el("span", { textContent: username }), lift);
  }));

  document.getElementById("mod-history").hidden = data.history.length === 0;
  const head = el("tr", {}, ...["When", "Reason", "Decision", "Moderator"].map((h) => el("th", { textContent: h })));
  document.getElementById("mod-history").replaceChildren(head, ...data.history.map((h) =>
    el("tr", {}, ...[shortDate(h.resolvedAt), h.reason, h.action, h.moderator || "(former moderator)"].map((v) => el("td", { textContent: v })))));
}

function appealCard(a) {
  const card = el("div", { className: "lobby-card report-card" },
    el("p", {}, el("span", { className: "badge", textContent: "Appeal" }), " ", el("span", { className: "muted small", textContent: shortDate(a.createdAt) })),
    el("h3", { textContent: a.username }),
    el("p", { className: "small muted", textContent: [
      a.bannedAt ? `Banned ${shortDate(a.bannedAt)}` : "Banned",
      a.reasons.length ? `for ${a.reasons.join(", ")}` : "",
      a.pastWarnings ? `· warned ${plural(a.pastWarnings, "time")} before` : "",
    ].filter(Boolean).join(" ") }),
    el("blockquote", { textContent: a.text }));
  const buttons = [["lift", "Lift ban", ""], ["keep", "Keep ban", "secondary"]].map(([action, label, cls]) => {
    const b = el("button", { type: "button", className: cls, textContent: label });
    b.addEventListener("click", async () => {
      try { await api("POST", `/api/moderation/appeals/${a.id}`, { action }); loadModeration(); } catch (err) { showError("mod-error", err); }
    });
    return b;
  });
  card.append(el("p", { className: "actions" }, ...buttons));
  return card;
}

function reportCard(r) {
  const f = r.flags;
  const flags = [];
  if (f.openReportsAboutThem > 1) flags.push(`${plural(f.openReportsAboutThem, "student")} reported them`);
  if (f.pastWarnings) flags.push(`warned ${plural(f.pastWarnings, "time")} before`);
  if (f.reporterReportsLast30Days >= 5) flags.push(`this reporter filed ${f.reporterReportsLast30Days} reports in 30 days`);
  if (f.reporterDismissed >= 2) flags.push(`${f.reporterDismissed} of this reporter's past reports were dismissed`);

  const who = r.accountDeleted ? `${r.usernameWhenReported} (account deleted)` : r.username;
  const renamed = !r.accountDeleted && r.usernameWhenReported && r.usernameWhenReported !== r.username
    ? ` (was ${r.usernameWhenReported} when reported)` : "";
  const card = el("div", { className: "lobby-card report-card" },
    el("p", {}, el("span", { className: "badge", textContent: r.reason }), " ", el("span", { className: "muted small", textContent: shortDate(r.createdAt) })),
    el("h3", { textContent: who + renamed }),
    el("p", { className: "small muted", textContent: r.games.map((g) => (g.rank ? `${g.game} (${g.rank})` : g.game)).join(", ") }));
  if (flags.length) card.append(el("p", { className: "small flag", textContent: `Note: ${flags.join("; ")}.` }));
  if (r.source === "filter") {
    card.append(el("p", { className: "small", textContent: "Caught by the chat filter, not reported by a student. The blocked messages are marked; nobody in the lobby saw them." }));
  }
  if (r.details) card.append(el("blockquote", { textContent: r.details }));
  if (r.lobby) {
    card.append(el("p", { className: "small", textContent: `${r.lobby.game} lobby, ${shortDate(r.lobby.createdAt)}` }));
    const log = el("div", { className: "chat-log saved" });
    if (!r.messages.length) log.append(el("p", { className: "muted", textContent: "No chat messages." }));
    for (const m of r.messages) {
      log.append(el("p", { className: [m.reported ? "reported" : "", m.blocked ? "blocked" : "", m.flagged ? "flagged" : ""].join(" ").trim() },
        m.flagged ? el("span", { className: "badge", textContent: "Reported message" }) : "", m.flagged ? " " : "",
        el("span", { className: `who ${m.reported ? "p2" : "p3"}`, textContent: m.who }),
        m.blocked ? el("span", { className: "badge", textContent: "Blocked" }) : "", m.blocked ? " " : "", m.body,
        el("span", { className: "when", textContent: shortDate(m.createdAt) })));
    }
    card.append(log);
    const flagged = log.querySelector("p.flagged");
    if (flagged) requestAnimationFrame(() => { log.scrollTop = flagged.offsetTop - log.offsetTop - 40; });
  } else {
    card.append(el("p", { className: "small muted", textContent: "Profile report (no lobby chat)." }));
  }
  const buttons = [
    ["dismiss", "Dismiss", "secondary", null],
    ["warn", "Warn", "secondary", `Warn ${who}? They'll see a notice next time they open BeaverParty.`],
    ["ban", "Ban", "danger", `Ban ${who}? They'll be signed out right away and can't sign in again until a moderator lifts it. This resolves every open report about them.`],
  ].map(([action, label, cls, question]) => {
    const b = el("button", { type: "button", className: cls, textContent: label });
    b.addEventListener("click", async () => {
      if (question && !confirm(question)) return;
      try { await api("POST", `/api/moderation/reports/${r.id}`, { action }); loadModeration(); } catch (err) { showError("mod-error", err); }
    });
    return b;
  });
  card.append(el("p", { className: "actions" }, ...buttons));
  return card;
}

// ---- Warnings ----

function showWarning(warning) {
  const box = document.getElementById("warning");
  box.hidden = !warning;
  if (warning) document.getElementById("warning-text").textContent = `Reason: ${warning.reason}.`;
}

document.getElementById("warning-ok").addEventListener("click", async () => {
  await api("POST", "/api/warnings/seen");
  showWarning(null);
});

// The "your report was reviewed" notice. It never says what was decided.
function showReviewed(count) {
  const box = document.getElementById("reviewed");
  box.hidden = !count;
  if (count) document.getElementById("reviewed-text").textContent = count === 1
    ? "A moderator reviewed your report. Thank you for letting us know."
    : `A moderator reviewed ${count} of your reports. Thank you for letting us know.`;
}

document.getElementById("reviewed-ok").addEventListener("click", async () => {
  await api("POST", "/api/reports/reviewed/seen");
  showReviewed(0);
});

// ---- Start ----

fetch("/api/me")
  .then((res) => res.json())
  .then((data) => {
    if (!data.signedIn) return location.replace("/");
    me = data;
    document.getElementById("nav-moderation").hidden = !me.isModerator;
    showWarning(me.warning);
    showReviewed(me.reportsReviewed);
    return api("GET", "/api/catalog").then((c) => {
      catalog = c;
      showPage();
      renderMyStatus();
      renderMe();
      setFriendCount(me.friendRequests || 0);
      if (me.username) connect(); // having the app open on any page is what shows you as online
    });
  })
  .catch(() => location.replace("/"));

// ---- Heat map ----

const HOUR_LABELS = { 0: "12a", 6: "6a", 12: "12p", 18: "6p" };
const hourName = (h) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;
const DAY_NAMES = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
const players = (v) => { const n = Math.max(1, Math.round(v)); return `${n} player${n === 1 ? "" : "s"}`; };

async function loadHeatmap() {
  const form = document.getElementById("heatmap-form");
  const select = form.elements.game;
  let data;
  try {
    data = await api("GET", `/api/heatmap?game=${encodeURIComponent(select.value || "*")}`);
  } catch (err) { return showError("heatmap-error", err); }
  if (select.options.length === 0) {
    for (const g of data.games) select.append(el("option", { value: g, textContent: g === "*" ? "All games" : g }));
  }
  select.value = data.game;
  document.getElementById("heatmap-optin").checked = data.optedIn;
  for (const node of document.querySelectorAll(".hm-k")) node.textContent = data.k;

  const values = data.cells.flat().filter((v) => v !== null);
  const max = Math.max(0, ...values);
  const level = (v) => (v === null ? 0 : Math.max(1, Math.ceil((v / max) * 4)));
  const gameName = data.game === "*" ? "all games" : data.game;

  const grid = document.getElementById("heatmap-grid");
  grid.ariaLabel = `Average players in lobbies for ${gameName} by day and hour. A list of the busiest times follows.`;
  const cells = [el("span")];
  for (let h = 0; h < 24; h++) cells.push(el("span", { className: "hm-hour", textContent: HOUR_LABELS[h] || "" }));
  data.days.forEach((day, d) => {
    cells.push(el("span", { className: "hm-day", textContent: day }));
    data.cells[d].forEach((v, h) => {
      const label = `${DAY_NAMES[day]} ${hourName(h)}: ${v === null ? "not enough players to show" : `about ${players(v)}`}`;
      cells.push(el("span", { className: `hm-cell hm-${level(v)}`, title: label }));
    });
  });
  grid.replaceChildren(...cells);

  const busiest = data.cells.flatMap((row, d) => row.map((v, h) => ({ v, d, h })))
    .filter((c) => c.v !== null).sort((a, b) => b.v - a.v).slice(0, 3);
  document.getElementById("heatmap-empty").hidden = values.length > 0;
  document.getElementById("heatmap-summary").textContent = busiest.length
    ? `Busiest: ${busiest.map((c) => `${DAY_NAMES[data.days[c.d]]} ${hourName(c.h)} (about ${players(c.v)})`).join(", ")}.`
    : "";
  document.getElementById("heatmap-note").textContent = data.weeks
    ? `Averaged over the last ${data.weeks === 1 ? "week" : `${data.weeks} weeks`}. The current hour isn't shown.`
    : "";
}

document.getElementById("heatmap-form").addEventListener("change", () => loadHeatmap());
document.getElementById("heatmap-optin").addEventListener("change", async (e) => {
  showError("heatmap-error", null);
  try {
    await api("PUT", "/api/heatmap/opt-in", { optIn: e.target.checked });
  } catch (err) {
    e.target.checked = !e.target.checked;
    showError("heatmap-error", err);
  }
});

window.addEventListener("hashchange", showPage);

// Profiles are opened from lobbies, friends, and search, so go back to wherever you were.
document.getElementById("back-link").addEventListener("click", (e) => {
  if (history.length > 1) { e.preventDefault(); history.back(); }
});

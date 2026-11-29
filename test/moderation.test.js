// Blocking, reporting, and moderation.
const test = require("node:test");
const assert = require("node:assert");
const db = require("../server/db");
const accounts = require("../server/accounts");
const profiles = require("../server/profiles");
const events = require("../server/events");
const { loadConfig } = require("../server/config");
const { createServer } = require("../server/index");
const { sign } = require("../server/session");

let base, server;
const config = loadConfig({
  PETROCK_CLIENT_ID: "c", PETROCK_CLIENT_SECRET: "s", ANON_ID_KEY: "k", SESSION_SECRET: "secret",
});
const cookieFor = (id) => `bp_session=${sign("secret", { anonId: id, exp: Date.now() + 60_000 })}`;

async function call(anonId, method, path, body) {
  const headers = { Cookie: cookieFor(anonId) };
  if (method !== "GET") headers["Content-Type"] = "application/json";
  const res = await fetch(base + path, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  return { status: res.status, body: await res.json() };
}

const lobbyOf = (id) => db.get().prepare(
  "SELECT l.id FROM lobbies l JOIN lobby_members m ON m.lobby_id = l.id WHERE m.anon_id = ? AND l.state <> 'closed'"
).get(id);

async function newLobby(host, slots = 4) {
  return (await call(host, "POST", "/api/lobbies", { game: "Minecraft", slots })).body.id;
}

async function closeAll() {
  for (const id of ["ann", "bob", "cat", "dan", "mod", "mod2"]) {
    const l = lobbyOf(id);
    if (l) await call(id, "POST", `/api/lobbies/${l.id}/leave`);
  }
}

test.before(async () => {
  db.open(":memory:");
  for (const id of ["ann", "bob", "cat", "dan", "mod", "mod2"]) {
    accounts.findOrCreate(id);
    profiles.save(id, { username: `user_${id}`, realName: `Real ${id}`, dorm: "Burton Conner", majors: ["6-3", "18"], games: [{ game: "Minecraft", rank: "Gold" }] });
  }
  accounts.setModerator("mod", true);
  accounts.setModerator("mod2", true);
  server = createServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { events.closeAll(); server.close(); });
test.afterEach(closeAll);

// ---- Blocking ----

test("block and unblock from a username; you can't block yourself", async () => {
  assert.equal((await call("ann", "PUT", "/api/blocks/user_bob")).status, 200);
  assert.deepEqual((await call("ann", "GET", "/api/blocks")).body.blocked, ["user_bob"]);
  assert.equal((await call("ann", "GET", "/api/profiles/user_bob")).body.profile.blockedByMe, true);
  assert.equal((await call("ann", "PUT", "/api/blocks/user_ann")).status, 400);
  assert.equal((await call("ann", "PUT", "/api/blocks/nobody")).status, 400);
  await call("ann", "DELETE", "/api/blocks/user_bob");
  assert.deepEqual((await call("ann", "GET", "/api/blocks")).body.blocked, []);
});

test("a block hides real name, dorm, and major, in both directions", async () => {
  const before = (await call("bob", "GET", "/api/profiles/user_ann")).body.profile;
  assert.equal(before.dorm, "Burton Conner");
  assert.equal(before.realName, "Real ann");
  assert.deepEqual(before.majors, ["6-3", "18"]);
  await call("ann", "PUT", "/api/blocks/user_bob");
  for (const [viewer, target] of [["bob", "user_ann"], ["ann", "user_bob"]]) {
    const p = (await call(viewer, "GET", `/api/profiles/${target}`)).body.profile;
    assert.equal(p.dorm, null);
    assert.equal(p.realName, null);
    assert.deepEqual(p.majors, []);
  }
  // Someone with no block still sees them.
  assert.equal((await call("cat", "GET", "/api/profiles/user_ann")).body.profile.dorm, "Burton Conner");
  await call("ann", "DELETE", "/api/blocks/user_bob");
  assert.equal((await call("bob", "GET", "/api/profiles/user_ann")).body.profile.dorm, "Burton Conner");
});

test("a block hides lobbies and stops joining, in both directions", async () => {
  await call("ann", "PUT", "/api/blocks/user_bob");
  const annLobby = await newLobby("ann");
  const seen = async (who) => (await call(who, "GET", "/api/lobbies")).body.lobbies.map((l) => l.id);
  assert.ok(!(await seen("bob")).includes(annLobby));
  assert.ok((await seen("cat")).includes(annLobby));
  const res = await call("bob", "POST", `/api/lobbies/${annLobby}/join`);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "You can't join this lobby.");
  await call("ann", "POST", `/api/lobbies/${annLobby}/leave`);
  // The other way round: ann can't see or join a lobby bob is in.
  const bobLobby = await newLobby("bob");
  assert.ok(!(await seen("ann")).includes(bobLobby));
  assert.equal((await call("ann", "POST", `/api/lobbies/${bobLobby}/join`)).status, 400);
  await call("ann", "DELETE", "/api/blocks/user_bob");
});

test("blocking someone already in your lobby hides their chat from you only", async () => {
  const id = await newLobby("ann");
  await call("bob", "POST", `/api/lobbies/${id}/join`);
  await call("cat", "POST", `/api/lobbies/${id}/join`);
  await call("bob", "POST", `/api/lobbies/${id}/messages`, { body: "hi from bob" });
  await call("ann", "PUT", "/api/blocks/user_bob");
  const forAnn = (await call("ann", "GET", `/api/lobbies/${id}`)).body.lobby;
  assert.deepEqual(forAnn.messages.map((m) => m.body), []);
  assert.equal(forAnn.roster.find((r) => r.username === "user_bob").blocked, true);
  const forCat = (await call("cat", "GET", `/api/lobbies/${id}`)).body.lobby;
  assert.deepEqual(forCat.messages.map((m) => m.body), ["hi from bob"]);
  await call("ann", "DELETE", "/api/blocks/user_bob");
});

test("no endorsing across a block", async () => {
  const id = await newLobby("ann", 2);
  await call("bob", "POST", `/api/lobbies/${id}/join`);
  await call("ann", "POST", `/api/lobbies/${id}/close`);
  await call("bob", "PUT", "/api/blocks/user_ann");
  const res = await call("ann", "PUT", `/api/lobbies/${id}/endorsements`, { username: "user_bob", badges: ["Good comms"] });
  assert.equal(res.status, 400);
  const pending = (await call("ann", "GET", "/api/endorsements")).body.lobbies.find((l) => l.id === id);
  assert.equal(pending, undefined);
  await call("bob", "DELETE", "/api/blocks/user_ann");
});

// ---- Reports ----

let reportedLobby;

test("reports from a lobby need both students to have been in it", async () => {
  reportedLobby = await newLobby("ann");
  await call("bob", "POST", `/api/lobbies/${reportedLobby}/join`);
  await call("ann", "POST", `/api/lobbies/${reportedLobby}/messages`, { body: "stop that" });
  await call("bob", "POST", `/api/lobbies/${reportedLobby}/messages`, { body: "something nasty" });
  const report = (who, body) => call(who, "POST", "/api/reports", body);
  assert.equal((await report("cat", { username: "user_bob", lobbyId: reportedLobby, reason: "Harassment or hate" })).status, 403);
  assert.equal((await report("ann", { username: "user_cat", lobbyId: reportedLobby, reason: "Harassment or hate" })).status, 400);
  assert.equal((await report("ann", { username: "user_bob", lobbyId: reportedLobby, reason: "Being bad" })).status, 400);
  assert.equal((await report("ann", { username: "user_ann", reason: "Other" })).status, 400);
  const ok = await report("ann", { username: "user_bob", lobbyId: reportedLobby, reason: "Harassment or hate", details: "see chat" });
  assert.equal(ok.status, 201);
  const again = await report("ann", { username: "user_bob", lobbyId: reportedLobby, reason: "Other" });
  assert.equal(again.status, 400);
  assert.match(again.body.error, /already reported/);
});

test("the report keeps its own copy even if the user renames and chat is deleted", async () => {
  profiles.save("bob", { username: "user_bob2", games: [{ game: "Minecraft" }] });
  await call("ann", "POST", `/api/lobbies/${reportedLobby}/close`);
  db.get().prepare("DELETE FROM messages WHERE lobby_id = ?").run(reportedLobby);
  const r = (await call("mod", "GET", "/api/moderation")).body.reports[0];
  assert.equal(r.username, "user_bob2");
  assert.equal(r.usernameWhenReported, "user_bob");
  assert.deepEqual(r.messages.map((m) => [m.who, m.body]), [["Player 1", "stop that"], ["user_bob", "something nasty"]]);
});

test("moderators see usernames and chat, but never real names, dorms, majors, IDs, or the reporter", async () => {
  const res = await call("mod", "GET", "/api/moderation");
  assert.equal(res.status, 200);
  const text = JSON.stringify(res.body);
  for (const secret of ["Real ", "Burton Conner", "6-3", "\"ann\"", "\"bob\"", "user_ann"]) {
    assert.ok(!text.includes(secret), `moderation view leaked ${secret}`);
  }
  assert.equal(res.body.reports[0].flags.reporterReportsLast30Days, 1);
});

test("students who aren't moderators can't see the queue or act", async () => {
  assert.equal((await call("cat", "GET", "/api/moderation")).status, 403);
  const id = (await call("mod", "GET", "/api/moderation")).body.reports[0].id;
  assert.equal((await call("cat", "POST", `/api/moderation/reports/${id}`, { action: "ban" })).status, 403);
});

test("a moderator doesn't see reports about themselves", async () => {
  const id = await newLobby("cat");
  await call("mod", "POST", `/api/lobbies/${id}/join`);
  await call("cat", "POST", "/api/reports", { username: "user_mod", lobbyId: id, reason: "Spam or scams" });
  const mine = (await call("mod", "GET", "/api/moderation")).body.reports;
  assert.ok(mine.every((r) => r.username !== "user_mod"));
  const other = (await call("mod2", "GET", "/api/moderation")).body.reports;
  const r = other.find((x) => x.username === "user_mod");
  assert.ok(r);
  assert.equal((await call("mod", "POST", `/api/moderation/reports/${r.id}`, { action: "dismiss" })).status, 403);
  assert.equal((await call("mod2", "POST", `/api/moderation/reports/${r.id}`, { action: "dismiss" })).status, 200);
});

test("dismissing deletes the copy and counts against the reporter", async () => {
  await call("cat", "POST", "/api/reports", { username: "user_dan", reason: "Offensive username or profile" });
  const r = (await call("mod", "GET", "/api/moderation")).body.reports.find((x) => x.username === "user_dan");
  await call("mod", "POST", `/api/moderation/reports/${r.id}`, { action: "dismiss" });
  const row = db.get().prepare("SELECT * FROM reports WHERE id = ?").get(r.id);
  assert.equal(row.snapshot, null);
  assert.equal(row.action, "dismissed");
  await call("cat", "POST", "/api/reports", { username: "user_dan", reason: "Other" });
  const next = (await call("mod", "GET", "/api/moderation")).body.reports.find((x) => x.username === "user_dan");
  assert.equal(next.flags.reporterDismissed, 2); // the mod report above was dismissed too
  await call("mod", "POST", `/api/moderation/reports/${next.id}`, { action: "dismiss" });
  const { history } = (await call("mod", "GET", "/api/moderation")).body;
  assert.equal(history[0].action, "dismissed");
  assert.equal(history[0].moderator, "user_mod");
});

test("a warning shows once on the student's next visit", async () => {
  await call("ann", "POST", "/api/reports", { username: "user_dan", reason: "Spam or scams" });
  const r = (await call("mod", "GET", "/api/moderation")).body.reports.find((x) => x.username === "user_dan");
  await call("mod", "POST", `/api/moderation/reports/${r.id}`, { action: "warn" });
  const me = await fetch(`${base}/api/me`, { headers: { Cookie: cookieFor("dan") } }).then((x) => x.json());
  assert.equal(me.warning.reason, "Spam or scams");
  await call("dan", "POST", "/api/warnings/seen");
  const after = await fetch(`${base}/api/me`, { headers: { Cookie: cookieFor("dan") } }).then((x) => x.json());
  assert.equal(after.warning, null);
});

test("a reporter is told their report was reviewed, but not the outcome", async () => {
  const me = (id) => fetch(`${base}/api/me`, { headers: { Cookie: cookieFor(id) } }).then((x) => x.json());
  await call("bob", "POST", "/api/reports/reviewed/seen"); // clear anything from earlier tests
  await call("bob", "POST", "/api/reports", { username: "user_dan", reason: "Spam or scams" });
  assert.equal((await me("bob")).reportsReviewed, 0); // still open
  const r = (await call("mod", "GET", "/api/moderation")).body.reports.find((x) => x.username === "user_dan");
  await call("mod", "POST", `/api/moderation/reports/${r.id}`, { action: "warn" });
  const after = await me("bob");
  assert.equal(after.reportsReviewed, 1);
  assert.ok(!JSON.stringify(after).includes("warned"), "the outcome is never shared");
  assert.equal(after.warning, null);
  assert.equal((await me("dan")).reportsReviewed, 0); // only the reporter is told
  await call("bob", "POST", "/api/reports/reviewed/seen");
  assert.equal((await me("bob")).reportsReviewed, 0);
  await call("dan", "POST", "/api/warnings/seen");
});

test("a ban signs them out, hides their profile, resolves their reports, and can be lifted", async () => {
  const id = await newLobby("bob");
  await call("cat", "POST", `/api/lobbies/${id}/join`);
  await call("cat", "POST", "/api/reports", { username: "user_bob2", lobbyId: id, reason: "Threats or sharing personal info" });
  const reports = (await call("mod", "GET", "/api/moderation")).body.reports.filter((x) => x.username === "user_bob2");
  assert.equal(reports.length, 2);
  assert.equal(reports[0].flags.openReportsAboutThem, 2);
  await call("bob", "POST", "/api/lobbies", { game: "Minecraft", slots: 4, startsAt: new Date(Date.now() + 3600_000).toISOString() });
  assert.equal((await call("mod", "POST", `/api/moderation/reports/${reports[0].id}`, { action: "ban" })).status, 200);
  assert.equal(db.get().prepare("SELECT COUNT(*) AS n FROM scheduled_lobbies WHERE host_anon_id = 'bob'").get().n, 0);

  assert.equal(accounts.find("bob").banned, true);
  assert.equal((await call("bob", "GET", "/api/profile")).status, 401);
  assert.equal((await call("cat", "GET", "/api/profiles/user_bob2")).status, 404);
  assert.equal(lobbyOf("bob"), undefined); // their lobby was closed
  const after = await call("mod", "GET", "/api/moderation");
  assert.ok(after.body.reports.every((x) => x.username !== "user_bob2"));
  assert.deepEqual(after.body.banned, ["user_bob2"]);

  await call("mod", "POST", "/api/moderation/unban", { username: "user_bob2" });
  assert.equal(accounts.find("bob").banned, false);
  assert.equal((await call("bob", "GET", "/api/profile")).status, 200);
});

test("moderators are labeled on profiles and in lobbies", async () => {
  assert.equal((await call("ann", "GET", "/api/profiles/user_mod")).body.profile.isModerator, true);
  assert.equal((await call("ann", "GET", "/api/profiles/user_cat")).body.profile.isModerator, false);
});

test("deleting your account removes your blocks and warnings", async () => {
  await call("dan", "PUT", "/api/blocks/user_ann");
  await call("ann", "PUT", "/api/blocks/user_dan");
  await call("dan", "POST", "/api/account/delete", { confirm: "user_dan" });
  const left = db.get().prepare("SELECT COUNT(*) AS n FROM blocks WHERE blocker_anon_id = 'dan' OR blocked_anon_id = 'dan'").get();
  assert.equal(left.n, 0);
  assert.equal(db.get().prepare("SELECT COUNT(*) AS n FROM warnings WHERE anon_id = 'dan'").get().n, 0);
  assert.deepEqual((await call("ann", "GET", "/api/blocks")).body.blocked, []);
});

// ---- Chat filter ----

test("the chat filter blocks slurs and sends them to the queue, without a reporter", async () => {
  const id = await newLobby("ann");
  await call("cat", "POST", `/api/lobbies/${id}/join`);
  await call("cat", "POST", `/api/lobbies/${id}/messages`, { body: "hey all" });
  const blocked = await call("cat", "POST", `/api/lobbies/${id}/messages`, { body: "ur such a R3TARD" });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /community rules/);
  await call("cat", "POST", `/api/lobbies/${id}/messages`, { body: "kys" });
  const chat = (await call("ann", "GET", `/api/lobbies/${id}`)).body.lobby.messages.map((m) => m.body);
  assert.deepEqual(chat, ["hey all"], "blocked messages never reach the lobby");

  const filtered = (await call("mod", "GET", "/api/moderation")).body.reports.filter((r) => r.source === "filter");
  assert.equal(filtered.length, 2, "one report per kind of hit");
  const slur = filtered.find((r) => /slur/.test(r.reason));
  assert.equal(slur.username, "user_cat");
  assert.deepEqual(slur.messages.map((m) => [m.who, m.body, Boolean(m.blocked)]),
    [["user_cat", "hey all", false], ["user_cat", "ur such a R3TARD", true]]);
  assert.equal(slur.flags.reporterReportsLast30Days, 0);

  // A second slur in the same lobby joins the same report.
  await call("cat", "POST", `/api/lobbies/${id}/messages`, { body: "f a g" });
  const again = (await call("mod", "GET", "/api/moderation")).body.reports.find((r) => r.id === slur.id);
  assert.equal(again.messages.filter((m) => m.blocked).length, 2);

  // Resolving works like any report, and the saved copy goes.
  assert.equal((await call("mod", "POST", `/api/moderation/reports/${slur.id}`, { action: "warn" })).status, 200);
  for (const r of filtered) if (r.id !== slur.id) await call("mod", "POST", `/api/moderation/reports/${r.id}`, { action: "dismiss" });
  assert.equal(db.get().prepare("SELECT snapshot FROM reports WHERE id = ?").get(slur.id).snapshot, null);
});

test("phone numbers and emails are blocked but not queued", async () => {
  const id = await newLobby("ann");
  await call("cat", "POST", `/api/lobbies/${id}/join`);
  const before = (await call("mod", "GET", "/api/moderation")).body.reports.length;
  for (const body of ["text me 617-555-0134", "cat@mit.edu"]) {
    const res = await call("cat", "POST", `/api/lobbies/${id}/messages`, { body });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Discord/);
  }
  assert.equal((await call("mod", "GET", "/api/moderation")).body.reports.length, before);
});

test("a report can point to one message, which must be the reported student's", async () => {
  for (const id of ["eve", "fay"]) {
    accounts.findOrCreate(id);
    profiles.save(id, { username: `user_${id}`, games: [{ game: "Minecraft" }] });
  }
  const lobby = await newLobby("eve");
  await call("fay", "POST", `/api/lobbies/${lobby}/join`);
  await call("fay", "POST", `/api/lobbies/${lobby}/messages`, { body: "first thing" });
  await call("eve", "POST", `/api/lobbies/${lobby}/messages`, { body: "hey" });
  for (let i = 0; i < 3; i++) await call("fay", "POST", `/api/lobbies/${lobby}/messages`, { body: `later ${i}` });
  const idOf = (body) => db.get().prepare("SELECT id FROM messages WHERE lobby_id = ? AND body = ?").get(lobby, body).id;
  const send = (messageId) => call("eve", "POST", "/api/reports", { username: "user_fay", lobbyId: lobby, messageId, reason: "Other" });
  assert.equal((await send(idOf("hey"))).status, 400); // eve's own message, not fay's
  assert.equal((await send(999999)).status, 400);
  assert.equal((await send(idOf("first thing"))).status, 201);
  const r = (await call("mod", "GET", "/api/moderation")).body.reports.find((x) => x.username === "user_fay" && x.lobby);
  const flagged = r.messages.filter((m) => m.flagged);
  assert.deepEqual(flagged.map((m) => [m.who, m.body]), [["user_fay", "first thing"]]);
  await call("mod", "POST", `/api/moderation/reports/${r.id}`, { action: "dismiss" });
  await call("eve", "POST", `/api/lobbies/${lobby}/leave`);
});

// ---- Appeals ----

const appealCookie = (id) => `bp_appeal=${sign("secret", { appealAnonId: id, exp: Date.now() + 60_000 })}`;
async function appealCall(anonId, method, body) {
  const headers = anonId ? { Cookie: appealCookie(anonId) } : {};
  if (method !== "GET") headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}/api/appeal`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  return { status: res.status, body: await res.json() };
}
async function banBy(modId, id) {
  accounts.findOrCreate(id);
  profiles.save(id, { username: `user_${id}`, games: [{ game: "Minecraft" }] });
  await call("ann", "POST", "/api/reports", { username: `user_${id}`, reason: "Offensive username or profile" });
  const r = (await call(modId, "GET", "/api/moderation")).body.reports.find((x) => x.username === `user_${id}`);
  await call(modId, "POST", `/api/moderation/reports/${r.id}`, { action: "ban" });
}

test("a banned student can appeal once, and the banning moderator can't decide it", async () => {
  await banBy("mod", "gus");
  assert.equal((await appealCall(null, "GET")).status, 401);
  assert.equal((await call("gus", "GET", "/api/lobbies")).status, 401); // still no session
  const before = (await appealCall("gus", "GET")).body;
  assert.equal(before.banned, true);
  assert.equal(before.canAppeal, true);
  assert.deepEqual(before.reasons, ["Offensive username or profile"]);
  assert.equal((await appealCall("gus", "POST", { text: "  " })).status, 400);
  const sent = await appealCall("gus", "POST", { text: "It was a joke name, I've changed it." });
  assert.equal(sent.status, 201);
  assert.equal(sent.body.appeal.status, "open");
  assert.equal((await appealCall("gus", "POST", { text: "again" })).status, 400);

  assert.equal((await call("mod", "GET", "/api/moderation")).body.appeals.length, 0); // mod issued the ban
  const [a] = (await call("mod2", "GET", "/api/moderation")).body.appeals;
  assert.equal(a.username, "user_gus");
  assert.equal(a.text, "It was a joke name, I've changed it.");
  assert.equal((await call("mod", "POST", `/api/moderation/appeals/${a.id}`, { action: "lift" })).status, 403);
  assert.equal((await call("ann", "POST", `/api/moderation/appeals/${a.id}`, { action: "lift" })).status, 403);
  assert.equal((await call("mod2", "POST", `/api/moderation/appeals/${a.id}`, { action: "keep" })).status, 200);

  const after = (await appealCall("gus", "GET")).body;
  assert.equal(after.appeal.status, "upheld");
  assert.equal(after.canAppeal, false);
  assert.equal(db.get().prepare("SELECT text FROM appeals WHERE id = ?").get(a.id).text, null);
  const { history } = (await call("mod", "GET", "/api/moderation")).body;
  const decision = history.find((h) => h.reason === "Ban appeal");
  assert.deepEqual([decision.action, decision.moderator], ["ban kept", "user_mod2"]);
});

test("lifting a ban on appeal lets them sign in again; lifting it directly settles the appeal", async () => {
  await banBy("mod", "hal");
  await appealCall("hal", "POST", { text: "Please reconsider." });
  const [a] = (await call("mod2", "GET", "/api/moderation")).body.appeals;
  await call("mod2", "POST", `/api/moderation/appeals/${a.id}`, { action: "lift" });
  assert.equal(accounts.find("hal").banned, false);
  assert.equal((await appealCall("hal", "GET")).body.banned, false);

  await banBy("mod", "ivy");
  await appealCall("ivy", "POST", { text: "Sorry." });
  await call("mod2", "POST", "/api/moderation/unban", { username: "user_ivy" });
  assert.equal((await call("mod2", "GET", "/api/moderation")).body.appeals.length, 0);
  assert.equal(db.get().prepare("SELECT status FROM appeals WHERE anon_id = 'ivy'").get().status, "lifted");
});

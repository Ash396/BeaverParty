// "Other" games: private to the student until 5 name the same game, then a
// moderator can add it to the list (and to those students' profiles).
const test = require("node:test");
const assert = require("node:assert");
const db = require("../server/db");
const accounts = require("../server/accounts");
const profiles = require("../server/profiles");
const events = require("../server/events");
const { GAMES, BASE_GAMES } = require("../server/catalog");
const { loadConfig } = require("../server/config");
const { createServer } = require("../server/index");
const { sign } = require("../server/session");

let base, server;
const config = loadConfig({ PETROCK_CLIENT_ID: "c", PETROCK_CLIENT_SECRET: "s", ANON_ID_KEY: "k", SESSION_SECRET: "secret" });
const cookieFor = (id) => `bp_session=${sign("secret", { anonId: id, exp: Date.now() + 60_000 })}`;
async function call(anonId, method, path, body) {
  const headers = { Cookie: cookieFor(anonId) };
  if (method !== "GET") headers["Content-Type"] = "application/json";
  const res = await fetch(base + path, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  return { status: res.status, body: await res.json() };
}
const students = ["s1", "s2", "s3", "s4", "s5", "s6"];
const saveWith = (id, otherGames) => call(id, "PUT", "/api/profile", {
  username: `user_${id}`, games: [{ game: "Minecraft" }], avatar: { color: "brown", item: "none" }, otherGames,
});

test.before(async () => {
  db.open(":memory:");
  for (const id of [...students, "mod"]) accounts.findOrCreate(id);
  accounts.setModerator("mod", true);
  profiles.save("mod", { username: "user_mod", games: [{ game: "Minecraft" }] });
  server = createServer(config);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { events.closeAll(); server.close(); });

test("other games are checked and visible only to their owner", async () => {
  assert.equal((await saveWith("s1", ["minecraft"])).status, 400); // already listed
  assert.equal((await saveWith("s1", ["a", "b", "c", "d"])).status, 400);
  assert.equal((await saveWith("s1", ["x".repeat(41)])).status, 400);
  const res = await saveWith("s1", ["Hollow Knight", "  hollow-knight ", "Celeste"]);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.profile.otherGames, ["Hollow Knight", "Celeste"]);
  assert.deepEqual((await call("s1", "GET", "/api/profile")).body.profile.otherGames, ["Hollow Knight", "Celeste"]);
  const pub = (await call("s2", "GET", "/api/profiles/user_s1")).body.profile;
  assert.ok(!JSON.stringify(pub).includes("Hollow"));
});

test("moderators see a game only once 5 different students named it, never who", async () => {
  await saveWith("s2", ["Hollow Knight"]);
  await saveWith("s3", ["Hollow Knight"]);
  await saveWith("s4", ["hollow knight"]);
  assert.deepEqual((await call("mod", "GET", "/api/moderation")).body.gameSuggestions, []);
  await saveWith("s5", ["HOLLOW KNIGHT"]);
  const [g] = (await call("mod", "GET", "/api/moderation")).body.gameSuggestions;
  assert.deepEqual(g, { key: "hollowknight", students: 5, name: "Hollow Knight" });
  assert.equal((await call("s1", "GET", "/api/moderation")).status, 403);
  assert.equal((await call("mod", "POST", "/api/moderation/games/add", { key: "celeste", name: "Celeste" })).status, 404);
});

test("adding a game puts it in the list and on those students' profiles", async () => {
  assert.equal((await call("mod", "POST", "/api/moderation/games/add", { key: "hollowknight", name: "Hollow Knight" })).status, 200);
  assert.ok(GAMES.includes("Hollow Knight"));
  assert.ok((await call("s6", "GET", "/api/catalog")).body.games.includes("Hollow Knight"));
  const pub = (await call("s6", "GET", "/api/profiles/user_s3")).body.profile;
  assert.deepEqual(pub.games.map((g) => g.game).sort(), ["Hollow Knight", "Minecraft"]);
  assert.deepEqual((await call("s1", "GET", "/api/profile")).body.profile.otherGames, ["Celeste"]);
  assert.equal((await saveWith("s6", ["hollow knight"])).status, 400); // now in the list
  assert.deepEqual((await call("mod", "GET", "/api/moderation")).body.gameSuggestions, []);
  // It survives a restart (the list is rebuilt from the database).
  GAMES.length = 0; GAMES.push(...BASE_GAMES);
  require("../server/catalog").setAddedGames(db.get().prepare("SELECT name FROM game_decisions WHERE decision = 'added'").all().map((r) => r.name));
  assert.ok(GAMES.includes("Hollow Knight"));
});

test("a dismissed game isn't suggested again", async () => {
  for (const id of students.slice(0, 5)) await saveWith(id, ["Celeste"]);
  assert.equal((await call("mod", "GET", "/api/moderation")).body.gameSuggestions.length, 1);
  assert.equal((await call("mod", "POST", "/api/moderation/games/dismiss", { key: "celeste" })).status, 200);
  await saveWith("s6", ["celeste"]);
  assert.deepEqual((await call("mod", "GET", "/api/moderation")).body.gameSuggestions, []);
  assert.ok(!GAMES.includes("Celeste"));
});

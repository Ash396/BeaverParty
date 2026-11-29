// Growing the game list from students' "Other" entries.
// Profiles only offer games from a fixed list (catalog.js), because a game
// that only one student plays would identify them. A student can also type
// up to three other games they play. Nobody else sees those names. Once
// SUGGEST_K different students have typed the same game (ignoring case,
// spaces, and punctuation), it shows up for moderators, who add it to the
// list (after which it's on those students' profiles too) or dismiss it.
// SUGGEST_K is the same k as the heat map and the re-identification warning.
const db = require("./db");
const accounts = require("./accounts");
const { GAMES, setAddedGames } = require("./catalog");
const { ValidationError } = require("./profiles");
const { NotFoundError, ForbiddenError } = require("./lobbies");

const SUGGEST_K = 5;
const MAX_OTHER = 3;
const MAX_NAME = 40;

const keyOf = (name) => String(name).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]/g, "");

// Checks a profile's "Other" games. Returns [{ key, name }].
function clean(input) {
  if (input === undefined || input === null) return null;
  if (!Array.isArray(input)) throw new ValidationError("Other games must be a list.");
  const out = new Map();
  for (const raw of input) {
    if (typeof raw !== "string") throw new ValidationError("Other games must be text.");
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name) continue;
    if (name.length > MAX_NAME) throw new ValidationError(`Game names must be at most ${MAX_NAME} characters.`);
    const key = keyOf(name);
    if (!key) throw new ValidationError(`"${name}" isn't a game name.`);
    const listed = GAMES.find((g) => keyOf(g) === key);
    if (listed) throw new ValidationError(`${listed} is already in the list above. Tick it there instead.`);
    if (!out.has(key)) out.set(key, { key, name });
  }
  if (out.size > MAX_OTHER) throw new ValidationError(`You can add up to ${MAX_OTHER} other games.`);
  return [...out.values()];
}

function setOwn(anonId, list) {
  if (!list) return;
  const conn = db.get();
  conn.exec("BEGIN");
  try {
    conn.prepare("DELETE FROM game_suggestions WHERE anon_id = ?").run(anonId);
    const add = conn.prepare("INSERT INTO game_suggestions (anon_id, name_key, name) VALUES (?, ?, ?)");
    for (const g of list) add.run(anonId, g.key, g.name);
    conn.exec("COMMIT");
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
}

function own(anonId) {
  return db.get().prepare("SELECT name FROM game_suggestions WHERE anon_id = ? ORDER BY rowid")
    .all(anonId).map((r) => r.name);
}

function requireModerator(anonId) {
  const account = accounts.find(anonId);
  if (!account || !account.isModerator) throw new ForbiddenError("Moderators only.");
}

// Games typed by at least SUGGEST_K different students and not yet decided,
// each with its most common spelling. Never who typed them.
function suggestions(modId) {
  requireModerator(modId);
  const conn = db.get();
  return conn.prepare(`
    SELECT name_key, COUNT(DISTINCT anon_id) AS n FROM game_suggestions
    WHERE name_key NOT IN (SELECT name_key FROM game_decisions)
    GROUP BY name_key HAVING n >= ? ORDER BY n DESC, name_key
  `).all(SUGGEST_K).map((r) => ({
    key: r.name_key,
    students: Number(r.n),
    name: conn.prepare(`
      SELECT name, COUNT(*) AS c FROM game_suggestions WHERE name_key = ? GROUP BY name ORDER BY c DESC, name LIMIT 1
    `).get(r.name_key).name,
  }));
}

function pending(key) {
  const row = db.get().prepare(`
    SELECT COUNT(DISTINCT anon_id) AS n FROM game_suggestions
    WHERE name_key = ? AND name_key NOT IN (SELECT name_key FROM game_decisions)
  `).get(String(key));
  if (!row || Number(row.n) < SUGGEST_K) throw new NotFoundError("No such suggested game.");
}

// Adds a suggested game to the list under `name` (the moderator can fix the
// spelling), and puts it on the profiles of the students who typed it.
function add(modId, key, name) {
  requireModerator(modId);
  pending(key);
  const clean = typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";
  if (!clean || clean.length > MAX_NAME) throw new ValidationError(`Give the game a name of at most ${MAX_NAME} characters.`);
  if (GAMES.some((g) => keyOf(g) === keyOf(clean))) throw new ValidationError("That game is already in the list.");
  const conn = db.get();
  conn.exec("BEGIN");
  try {
    conn.prepare("INSERT INTO game_decisions (name_key, name, decision, decided_by) VALUES (?, ?, 'added', ?)").run(key, clean, modId);
    conn.prepare(`
      INSERT OR IGNORE INTO profile_games (anon_id, game)
      SELECT s.anon_id, ? FROM game_suggestions s JOIN profiles p ON p.anon_id = s.anon_id WHERE s.name_key = ?
    `).run(clean, key);
    conn.prepare("DELETE FROM game_suggestions WHERE name_key = ?").run(key);
    conn.exec("COMMIT");
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
  setAddedGames(conn.prepare("SELECT name FROM game_decisions WHERE decision = 'added' ORDER BY decided_at, name").all().map((r) => r.name));
}

// Leaves a suggested game off the list. It won't be suggested again.
function dismiss(modId, key) {
  requireModerator(modId);
  pending(key);
  const conn = db.get();
  const { name } = conn.prepare("SELECT name FROM game_suggestions WHERE name_key = ? LIMIT 1").get(key);
  conn.prepare("INSERT INTO game_decisions (name_key, name, decision, decided_by) VALUES (?, ?, 'dismissed', ?)").run(key, name, modId);
}

module.exports = { SUGGEST_K, MAX_OTHER, keyOf, clean, setOwn, own, suggestions, add, dismiss };

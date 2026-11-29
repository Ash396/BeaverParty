// Ban appeals. A banned student can't use the app, but when they sign in
// they get a short-lived appeal cookie (instead of a session) that lets them
// see their ban and send one appeal per ban from the "Account banned" page.
//   - An appeal goes to the moderators. The moderator who issued the ban
//     neither sees nor decides it, so someone else takes a second look.
//   - A moderator lifts the ban or keeps it. Either way the appeal text is
//     deleted; only the decision, who made it, and when are kept.
//   - The student sees the decision the next time they sign in. If the ban
//     was lifted, they simply sign in as usual.
const db = require("./db");
const accounts = require("./accounts");
const { ValidationError } = require("./profiles");
const { NotFoundError, ForbiddenError } = require("./lobbies");

const APPEAL_COOKIE = "bp_appeal";
const APPEAL_TTL_SECONDS = 60 * 60;
const MAX_TEXT = 1000;

// The most recent ban on this student: when, by whom, and the reasons of the
// reports it resolved. Null if they were banned some other way (e.g. a script).
function lastBan(anonId) {
  const conn = db.get();
  const row = conn.prepare(`
    SELECT resolved_at, resolved_by FROM reports WHERE reported_anon_id = ? AND action = 'banned'
    ORDER BY resolved_at DESC, id DESC LIMIT 1
  `).get(anonId);
  if (!row) return null;
  const reasons = conn.prepare(`
    SELECT DISTINCT reason FROM reports WHERE reported_anon_id = ? AND action = 'banned' AND resolved_at = ?
  `).all(anonId, row.resolved_at).map((r) => r.reason);
  return { at: row.resolved_at, by: row.resolved_by, reasons };
}

// The appeal for the current ban, if they've sent one.
function currentAppeal(anonId) {
  const ban = lastBan(anonId);
  return db.get().prepare(`
    SELECT * FROM appeals WHERE anon_id = ? AND created_at >= ? ORDER BY id DESC LIMIT 1
  `).get(anonId, ban ? ban.at : "0000") || null;
}

// What the "Account banned" page shows.
function status(anonId) {
  const account = accounts.find(anonId);
  if (!account || !account.banned) return { banned: false };
  const ban = lastBan(anonId);
  const appeal = currentAppeal(anonId);
  return {
    banned: true,
    reasons: ban ? ban.reasons : [],
    canAppeal: !appeal,
    appeal: appeal ? { status: appeal.status, createdAt: appeal.created_at, decidedAt: appeal.decided_at } : null,
    maxLength: MAX_TEXT,
  };
}

function submit(anonId, input) {
  const account = accounts.find(anonId);
  if (!account || !account.banned) throw new ValidationError("This account isn't banned.");
  if (currentAppeal(anonId)) throw new ValidationError("You've already appealed this ban.");
  const text = typeof (input && input.text) === "string" ? input.text.trim() : "";
  if (!text) throw new ValidationError("Write a few words about why the ban should be lifted.");
  if (text.length > MAX_TEXT) throw new ValidationError(`Appeals must be at most ${MAX_TEXT} characters.`);
  const ban = lastBan(anonId);
  db.get().prepare("INSERT INTO appeals (anon_id, text, banned_by) VALUES (?, ?, ?)")
    .run(anonId, text, ban ? ban.by : null);
}

function requireModerator(anonId) {
  const account = accounts.find(anonId);
  if (!account || !account.isModerator) throw new ForbiddenError("Moderators only.");
}

// Open appeals, oldest first, leaving out bans this moderator issued.
function queue(modId) {
  requireModerator(modId);
  const conn = db.get();
  return conn.prepare(`
    SELECT ap.id, ap.anon_id, ap.text, ap.created_at, p.username FROM appeals ap
    LEFT JOIN profiles p ON p.anon_id = ap.anon_id
    WHERE ap.status = 'open' AND (ap.banned_by IS NULL OR ap.banned_by <> ?)
    ORDER BY ap.created_at, ap.id
  `).all(modId).map((a) => {
    const ban = lastBan(a.anon_id);
    return {
      id: a.id,
      username: a.username || "(no profile)",
      text: a.text,
      createdAt: a.created_at,
      bannedAt: ban ? ban.at : null,
      reasons: ban ? ban.reasons : [],
      pastWarnings: Number(conn.prepare("SELECT COUNT(*) AS n FROM warnings WHERE anon_id = ?").get(a.anon_id).n),
    };
  });
}

const DECISIONS = { lift: "lifted", keep: "upheld" };

function decide(modId, appealId, action) {
  requireModerator(modId);
  const outcome = DECISIONS[action];
  if (!outcome) throw new ValidationError("Action must be lift or keep.");
  const conn = db.get();
  const a = conn.prepare("SELECT * FROM appeals WHERE id = ?").get(Number(appealId));
  if (!a) throw new NotFoundError("No such appeal.");
  if (a.status !== "open") throw new ValidationError("This appeal was already decided.");
  if (a.banned_by && a.banned_by === modId) throw new ForbiddenError("Another moderator needs to decide this one.");
  conn.exec("BEGIN");
  try {
    conn.prepare(`
      UPDATE appeals SET status = ?, decided_at = datetime('now'), decided_by = ?, text = NULL WHERE id = ?
    `).run(outcome, modId, a.id);
    if (outcome === "lifted") accounts.setBanned(a.anon_id, false);
    conn.exec("COMMIT");
  } catch (err) {
    conn.exec("ROLLBACK");
    throw err;
  }
}

// When a moderator lifts a ban directly, any open appeal is settled too.
function settleOnUnban(modId, anonId) {
  db.get().prepare(`
    UPDATE appeals SET status = 'lifted', decided_at = datetime('now'), decided_by = ?, text = NULL
    WHERE anon_id = ? AND status = 'open'
  `).run(modId, anonId);
}

// Recent appeal decisions, for the moderators' "Recent decisions" log.
function history() {
  return db.get().prepare(`
    SELECT ap.status, ap.decided_at AS resolvedAt, p.username AS moderator FROM appeals ap
    LEFT JOIN profiles p ON p.anon_id = ap.decided_by
    WHERE ap.status <> 'open' ORDER BY ap.decided_at DESC, ap.id DESC LIMIT 30
  `).all().map((r) => ({
    reason: "Ban appeal", action: r.status === "lifted" ? "ban lifted" : "ban kept", resolvedAt: r.resolvedAt, moderator: r.moderator,
  }));
}

module.exports = { APPEAL_COOKIE, APPEAL_TTL_SECONDS, MAX_TEXT, status, submit, queue, decide, settleOnUnban, history };

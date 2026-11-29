// JSON API for signed-in students.
//   GET /api/catalog            -> games, dorms, and majors to choose from
//   GET /api/profile            -> your own profile (or null)
//   PUT /api/profile            -> create or update your profile; 409 with a warning if the
//                                  opt-in fields could identify you (resend with acknowledgeRisk);
//                                  otherGames: up to 3 unlisted games, seen only by you
//   GET /api/profiles/:username -> another student's public profile
//   GET  /api/lobbies?game=&vibe=&voice=&rank=&open=  -> open lobbies (+ your current lobby id)
//   POST /api/lobbies                     -> create a lobby (with startsAt: schedule it)
//   DELETE /api/scheduled/:id             -> cancel your scheduled lobby
//   POST | DELETE /api/scheduled/:id/reserve -> reserve a spot in someone's scheduled lobby, or not
//   GET  /api/lobbies/:id                 -> lobby details (more for members)
//   POST /api/lobbies/:id/join | leave | close
//   POST /api/lobbies/:id/messages        -> send a chat message
//   GET  /api/events?lobby=:id            -> live updates (Server-Sent Events); having
//                                            this open is what makes you show as online
//   GET  /api/endorsements                -> recently closed lobbies you can endorse from
//   PUT  /api/lobbies/:id/endorsements    -> {username, badges} set what you give someone
//   GET  /api/friends                     -> your friends (with online status) and requests
//   GET  /api/friends/search?q=           -> up to 8 usernames starting with q (3+ characters)
//   POST /api/friends                     -> {username} send a request (or accept theirs)
//   POST /api/friends/accept | remove     -> {username} accept; or decline, cancel, unfriend
//   PUT  /api/status                     -> {invisible} appear offline to everyone, or not
//   GET  /api/heatmap?game=               -> players by day and hour (game omitted = all games)
//   PUT  /api/heatmap/opt-in              -> {optIn} count me in the heat map, or not
//   POST /api/account/delete              -> {confirm: username} delete your account
//   GET  /api/blocks                      -> usernames you've blocked
//   PUT | DELETE /api/blocks/:username    -> block or unblock someone
//   POST /api/reports                     -> {username, lobbyId?, messageId?, reason, details?} report someone
//   POST /api/warnings/seen               -> dismiss the warning notice
//   POST /api/reports/reviewed/seen       -> dismiss the "your report was reviewed" notice
// Moderators only:
//   GET  /api/moderation                  -> open reports, banned students, recent decisions
//   POST /api/moderation/reports/:id      -> {action: dismiss | warn | ban}
//   POST /api/moderation/unban            -> {username}
//   POST /api/moderation/appeals/:id      -> {action: lift | keep}
//   POST /api/moderation/games/add        -> {key, name} add a suggested game to the list
//   POST /api/moderation/games/dismiss    -> {key} leave a suggested game off the list
// Banned students only (with the appeal cookie set at sign-in, not a session):
//   GET  /api/appeal                      -> their ban and appeal status
//   POST /api/appeal                      -> {text} appeal the ban, once per ban
const { GAMES, DORMS, DEPARTMENTS, MAJOR_EXTRAS, MAX_MAJORS, AVATAR_COLORS, AVATAR_ITEMS } = require("./catalog");
const { deleteAccount } = require("./deletion");
const { cookie } = require("./session");
const profiles = require("./profiles");
const lobbies = require("./lobbies");
const events = require("./events");
const presence = require("./presence");
const db = require("./db");

const endorsements = require("./endorsements");
const blocks = require("./blocks");
const heatmap = require("./heatmap");

// Tell everyone signed in when someone appears or disappears, so dots update
// live. Not people they have a block with, either way.
presence.setListener((anonId, online) => {
  const row = db.get().prepare("SELECT username FROM profiles WHERE anon_id = ?").get(anonId);
  if (row) events.publish("lobbies", "presence", { username: row.username, online }, blocks.related(anonId));
});
const friends = require("./friends");
const moderation = require("./moderation");
const appeals = require("./appeals");
const games = require("./games");
const { unsign, parseCookies } = require("./session");
const { currentAnonId } = require("./auth");

const MAX_BODY = 16 * 1024;

function json(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  // Requiring JSON also blocks cross-site form posts (browsers can't send
  // this content type cross-site without a CORS preflight we never allow).
  if (!String(req.headers["content-type"] || "").startsWith("application/json")) {
    throw new profiles.ValidationError("Expected JSON.");
  }
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > MAX_BODY) throw new profiles.ValidationError("Request too large.");
  }
  try {
    return body ? JSON.parse(body) : {};
  } catch {
    throw new profiles.ValidationError("Invalid JSON.");
  }
}

// The banned student's appeal page. It uses the short-lived appeal cookie
// from sign-in, never a session, so a banned student can do nothing else.
async function handleAppeal(config, req, res) {
  const data = config.authEnabled && unsign(config.sessionSecret, parseCookies(req.headers.cookie)[appeals.APPEAL_COOKIE]);
  if (!data || !data.appealAnonId) {
    json(res, 401, { error: "Sign in again to see your ban or appeal it." });
    return true;
  }
  try {
    if (req.method === "GET") {
      json(res, 200, appeals.status(data.appealAnonId));
    } else if (req.method === "POST") {
      appeals.submit(data.appealAnonId, await readJson(req));
      json(res, 201, appeals.status(data.appealAnonId));
    } else {
      json(res, 405, { error: "Method not allowed." });
    }
  } catch (err) {
    if (err instanceof profiles.ValidationError) json(res, 400, { error: err.message });
    else throw err;
  }
  return true;
}

// Returns true if it handled the request.
async function handle(config, req, res, url) {
  const p = url.pathname;
  if (!p.startsWith("/api/") || p === "/api/me" || p === "/api/health") return false;
  if (p === "/api/appeal") return handleAppeal(config, req, res);

  const anonId = currentAnonId(config, req);
  if (!anonId) {
    json(res, 401, { error: "Not signed in." });
    return true;
  }

  try {
    // Every change must be sent as JSON (see readJson) so other sites can't
    // trigger it with a plain form.
    const body = req.method === "GET" ? null : await readJson(req);
    const endorseMatch = p.match(/^\/api\/lobbies\/(\d+)\/endorsements$/);
    const blockMatch = p.match(/^\/api\/blocks\/([^/]+)$/);
    const reportMatch = p.match(/^\/api\/moderation\/reports\/(\d+)$/);
    const appealMatch = p.match(/^\/api\/moderation\/appeals\/(\d+)$/);
    const scheduledMatch = p.match(/^\/api\/scheduled\/(\d+)$/);
    const reserveMatch = p.match(/^\/api\/scheduled\/(\d+)\/reserve$/);
    const lobbyMatch = p.match(/^\/api\/lobbies\/(\d+)(?:\/(join|leave|close|messages))?$/);

    if (req.method === "GET" && p === "/api/catalog") {
      json(res, 200, {
        games: GAMES, dorms: DORMS, departments: DEPARTMENTS, majorExtras: MAJOR_EXTRAS, maxMajors: MAX_MAJORS, vibes: lobbies.VIBES,
        avatarColors: AVATAR_COLORS, avatarItems: AVATAR_ITEMS, reportReasons: moderation.REASONS,
      });
    } else if (req.method === "GET" && p === "/api/profile") {
      const own = profiles.getOwn(anonId);
      json(res, 200, { profile: own && { ...own, otherGames: games.own(anonId) } });
    } else if (req.method === "PUT" && p === "/api/profile") {
      const otherGames = games.clean(body && body.otherGames);
      const saved = profiles.save(anonId, body, { k: config.reidK, acknowledged: Boolean(body && body.acknowledgeRisk === true) });
      games.setOwn(anonId, otherGames);
      json(res, 200, { profile: { ...saved, otherGames: games.own(anonId) } });
    } else if (req.method === "GET" && p.startsWith("/api/profiles/")) {
      const profile = profiles.getPublic(decodeURIComponent(p.slice("/api/profiles/".length)));
      if (profile) {
        // Someone you have a block with (either way) always looks offline.
        const otherId = profiles.anonIdOf(profile.username);
        const blocked = blocks.between(anonId, otherId);
        // A block (either way) also hides the opt-in real name, dorm, and
        // major, so someone you blocked, or who blocked you, can't use them to
        // find you.
        json(res, 200, { profile: {
          ...profile,
          realName: blocked ? null : profile.realName,
          dorm: blocked ? null : profile.dorm,
          majors: blocked ? [] : profile.majors,
          online: profile.online && !blocked,
          badges: endorsements.counts(profile.username),
          blockedByMe: blocks.list(anonId).includes(profile.username),
          friend: friends.relation(anonId, otherId),
        } });
      }
      else json(res, 404, { error: "No such user." });
    } else if (req.method === "GET" && p === "/api/lobbies") {
      const q = url.searchParams;
      if (lobbies.startDue()) events.publish("lobbies", "changed");
      json(res, 200, {
        upcoming: lobbies.upcoming(anonId),
        holds: lobbies.holdsFor(anonId),
        lobbies: lobbies.list({
          game: q.get("game"), vibe: q.get("vibe"), voice: q.get("voice"), rank: q.get("rank"), open: q.get("open"),
        }, anonId),
        myLobbyId: lobbies.activeLobbyId(anonId),
      });
    } else if (req.method === "POST" && p === "/api/lobbies") {
      const created = lobbies.create(anonId, body);
      events.publish("lobbies", "changed");
      json(res, 201, created);
    } else if ((req.method === "POST" || req.method === "DELETE") && reserveMatch) {
      const id = Number(reserveMatch[1]);
      if (req.method === "POST") lobbies.reserve(anonId, id);
      else lobbies.unreserve(anonId, id);
      events.publish("lobbies", "changed");
      json(res, 200, { reserved: req.method === "POST" });
    } else if (req.method === "DELETE" && scheduledMatch) {
      lobbies.cancelScheduled(anonId, Number(scheduledMatch[1]));
      events.publish("lobbies", "changed");
      json(res, 200, { cancelled: true });
    } else if (req.method === "GET" && lobbyMatch && !lobbyMatch[2]) {
      json(res, 200, { lobby: lobbies.detail(anonId, Number(lobbyMatch[1])) });
    } else if (req.method === "POST" && lobbyMatch && lobbyMatch[2] === "messages") {
      const id = Number(lobbyMatch[1]);
      const message = lobbies.postMessage(anonId, id, body && body.body);
      // People who blocked the sender don't get it.
      events.publish(`lobby:${id}`, "message", message, blocks.blockers(anonId));
      json(res, 201, { message });
    } else if (req.method === "POST" && lobbyMatch && lobbyMatch[2]) {
      const id = Number(lobbyMatch[1]);
      lobbies[lobbyMatch[2]](anonId, id);
      if (lobbyMatch[2] === "leave") events.kick(`lobby:${id}`, anonId);
      events.publish("lobbies", "changed");
      events.publish(`lobby:${id}`, "changed");
      json(res, 200, { lobby: lobbies.detail(anonId, id) });
    } else if (req.method === "GET" && p === "/api/friends") {
      json(res, 200, friends.list(anonId));
    } else if (req.method === "GET" && p === "/api/friends/search") {
      json(res, 200, { results: friends.search(anonId, url.searchParams.get("q")) });
    } else if (req.method === "POST" && /^\/api\/friends(\/accept|\/remove)?$/.test(p)) {
      const action = p.endsWith("/accept") ? "accept" : p.endsWith("/remove") ? "remove" : "request";
      const { otherId, relation } = friends[action](anonId, body.username);
      // Both lists change; the other student's page refreshes live.
      if (otherId) events.publish(`user:${otherId}`, "friends");
      events.publish(`user:${anonId}`, "friends");
      json(res, 200, { relation });
    } else if (req.method === "PUT" && p === "/api/status") {
      if (!profiles.getOwn(anonId)) throw new profiles.ValidationError("Create your profile first.");
      if (typeof body.invisible !== "boolean") throw new profiles.ValidationError("invisible must be true or false.");
      presence.setInvisible(anonId, body.invisible);
      if (body.invisible) heatmap.forget(anonId);
      json(res, 200, { invisible: body.invisible });
    } else if (req.method === "GET" && p === "/api/heatmap") {
      json(res, 200, { ...heatmap.grid(url.searchParams.get("game") || heatmap.ALL), optedIn: heatmap.isOptedIn(anonId) });
    } else if (req.method === "PUT" && p === "/api/heatmap/opt-in") {
      if (typeof body.optIn !== "boolean") throw new profiles.ValidationError("optIn must be true or false.");
      if (!heatmap.setOptIn(anonId, body.optIn)) throw new profiles.ValidationError("Create your profile first.");
      json(res, 200, { optedIn: body.optIn });
    } else if (req.method === "POST" && p === "/api/account/delete") {
      // You must type your username to confirm (or "delete" if you have no profile).
      const own = profiles.getOwn(anonId);
      const expected = own ? own.username.toLowerCase() : "delete";
      if (String(body.confirm || "").trim().toLowerCase() !== expected) {
        throw new profiles.ValidationError(own ? "Type your username to confirm." : 'Type "delete" to confirm.');
      }
      const wasOnline = presence.isOnline(anonId);
      deleteAccount(anonId);
      heatmap.forget(anonId);
      events.kickEverywhere(anonId);
      presence.forget(anonId);
      if (wasOnline && own) events.publish("lobbies", "presence", { username: own && own.username, online: false });
      events.publish("lobbies", "changed");
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Set-Cookie": cookie("bp_session", "", { maxAgeSeconds: 0, secure: config.secureCookies }),
      });
      res.end(JSON.stringify({ deleted: true }));
    } else if (req.method === "GET" && p === "/api/endorsements") {
      json(res, 200, { badges: endorsements.BADGES, tiers: endorsements.TIERS, lobbies: endorsements.pending(anonId) });
    } else if (req.method === "PUT" && endorseMatch) {
      const badges = endorsements.set(anonId, Number(endorseMatch[1]), body.username, body.badges);
      json(res, 200, { badges });
    } else if (req.method === "GET" && p === "/api/blocks") {
      json(res, 200, { blocked: blocks.list(anonId) });
    } else if ((req.method === "PUT" || req.method === "DELETE") && blockMatch) {
      const username = decodeURIComponent(blockMatch[1]);
      if (req.method === "PUT") {
        blocks.block(anonId, username);
        const otherId = profiles.anonIdOf(username);
        friends.endBetween(anonId, otherId); // blocking ends a friendship or request
        events.publish(`user:${otherId}`, "friends");
        events.publish(`user:${anonId}`, "friends");
      } else blocks.unblock(anonId, username);
      events.publish("lobbies", "changed");
      json(res, 200, { blocked: blocks.list(anonId) });
    } else if (req.method === "POST" && p === "/api/reports") {
      moderation.report(anonId, body);
      json(res, 201, { reported: true });
    } else if (req.method === "POST" && p === "/api/reports/reviewed/seen") {
      moderation.ackReviewed(anonId);
      json(res, 200, { ok: true });
    } else if (req.method === "POST" && p === "/api/warnings/seen") {
      moderation.ackWarnings(anonId);
      json(res, 200, { ok: true });
    } else if (req.method === "GET" && p === "/api/moderation") {
      json(res, 200, {
        reports: moderation.queue(anonId),
        banned: moderation.bannedList(anonId),
        history: [...moderation.history(anonId), ...appeals.history()]
          .sort((x, y) => String(y.resolvedAt).localeCompare(String(x.resolvedAt))).slice(0, 30),
        appeals: appeals.queue(anonId),
        gameSuggestions: games.suggestions(anonId),
      });
    } else if (req.method === "POST" && reportMatch) {
      const banned = moderation.resolve(anonId, Number(reportMatch[1]), body.action);
      if (banned) {
        events.kickEverywhere(banned);
        events.publish("lobbies", "changed");
      }
      json(res, 200, { ok: true });
    } else if (req.method === "POST" && p === "/api/moderation/games/add") {
      games.add(anonId, body.key, body.name);
      events.publish("lobbies", "changed");
      json(res, 200, { ok: true });
    } else if (req.method === "POST" && p === "/api/moderation/games/dismiss") {
      games.dismiss(anonId, body.key);
      json(res, 200, { ok: true });
    } else if (req.method === "POST" && appealMatch) {
      appeals.decide(anonId, Number(appealMatch[1]), body.action);
      json(res, 200, { ok: true });
    } else if (req.method === "POST" && p === "/api/moderation/unban") {
      appeals.settleOnUnban(anonId, moderation.unban(anonId, body.username));
      json(res, 200, { banned: moderation.bannedList(anonId) });
    } else if (req.method === "GET" && p === "/api/events") {
      const channels = ["lobbies", `user:${anonId}`];
      const lobbyId = Number(url.searchParams.get("lobby"));
      if (lobbyId && !lobbies.isMember(anonId, lobbyId)) {
        json(res, 403, { error: "Not a member." });
      } else {
        if (lobbyId) channels.push(`lobby:${lobbyId}`);
        events.subscribe(res, anonId, channels);
        presence.connected(anonId);
        res.on("close", () => presence.disconnected(anonId));
      }
    } else {
      json(res, 404, { error: "Not found." });
    }
  } catch (err) {
    if (err instanceof profiles.RiskWarning) json(res, 409, { error: err.message, warning: err.warning });
    else if (err instanceof profiles.ValidationError) json(res, 400, { error: err.message });
    else if (err instanceof lobbies.NotFoundError) json(res, 404, { error: err.message });
    else if (err instanceof lobbies.ForbiddenError) json(res, 403, { error: err.message });
    else throw err;
  }
  return true;
}

module.exports = { handle };

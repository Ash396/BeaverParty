// Pixel icons for endorsement badges, drawn like the beaver avatars
// (avatar.js): a 12x12 grid where X is filled.
// badgeChip({ badge, count, tier }) returns a chip for a profile;
// badgeIcon(badge, size) returns just the icon, e.g. for the endorse form.
const BADGE_ICONS = {
  // A thumbs-up
  "Good teammate": [
    "............",
    ".....XX.....",
    ".....XX.....",
    "....XXX.....",
    "....XX......",
    "XX.XXXXXXX..",
    "XX.XXXXXXXX.",
    "XX.XXXXXXX..",
    "XX.XXXXXXXX.",
    "XX.XXXXXXX..",
    "XX..XXXXX...",
    "............",
  ],
  // A headset with a mic
  "Good comms": [
    "...XXXXXX...",
    "..XX....XX..",
    ".XX......XX.",
    ".X........X.",
    "XXX......XXX",
    "XXX......XXX",
    "XXX......XXX",
    "XXX......XXX",
    ".........X..",
    "........X...",
    "......XX....",
    "............",
  ],
  // A leaf
  "Chill vibes": [
    "..........XX",
    ".......XXXXX",
    ".....XXXXXXX",
    "....XXXXXX.X",
    "...XXXXX.XXX",
    "...XXXX.XXXX",
    "..XXX.XXXXX.",
    "..XX.XXXXX..",
    "..X.XXXX....",
    ".X.XXX......",
    "X...........",
    "............",
  ],
};
const TIER_LABELS = { bronze: "Bronze", silver: "Silver", gold: "Gold" };

function badgeIcon(badge, size = 16) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.classList.add("badge-icon");
  (BADGE_ICONS[badge] || []).forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c !== "X") return;
      const r = document.createElementNS(ns, "rect");
      r.setAttribute("x", x); r.setAttribute("y", y); r.setAttribute("width", 1); r.setAttribute("height", 1);
      r.setAttribute("fill", "currentColor");
      svg.append(r);
    });
  });
  return svg;
}

function badgeChip({ badge, count, tier }) {
  const chip = document.createElement("span");
  chip.className = `badge-chip ${tier || "plain"}`;
  const who = `${count} different player${count === 1 ? "" : "s"}`;
  chip.title = tier ? `${TIER_LABELS[tier]} ${badge}: given by ${who}` : `${badge}: given by ${who}`;
  const label = document.createElement("span");
  label.textContent = badge;
  const n = document.createElement("span");
  n.className = "badge-count";
  n.textContent = tier ? `${TIER_LABELS[tier]} · ${count}` : `${count}`;
  chip.append(badgeIcon(badge, 16), label, n);
  return chip;
}

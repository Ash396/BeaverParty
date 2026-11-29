// The "Account banned" page: shows the ban and lets the student appeal once.
// It works only right after signing in (the appeal cookie lasts an hour).
const show = (id, on) => { document.getElementById(id).hidden = !on; };

function render(s) {
  if (!s.banned) {
    const st = document.getElementById("appeal-status");
    st.textContent = "This account isn't banned anymore. Sign in again to use BeaverParty.";
    show("appeal-status", true);
    show("appeal", false);
    return;
  }
  if (s.reasons && s.reasons.length) {
    document.getElementById("ban-reasons").textContent = `Reason: ${s.reasons.join(", ")}.`;
    show("ban-reasons", true);
  }
  show("appeal", s.canAppeal);
  const st = document.getElementById("appeal-status");
  if (s.appeal) {
    st.textContent = s.appeal.status === "open"
      ? "Your appeal was sent. A moderator will review it; sign in again later to see the decision."
      : s.appeal.status === "upheld"
        ? "A moderator reviewed your appeal and decided to keep the ban."
        : "Your appeal was accepted and the ban was lifted. Sign in again to use BeaverParty.";
    show("appeal-status", true);
  } else show("appeal-status", false);
}

fetch("/api/appeal").then(async (res) => {
  if (res.ok) render(await res.json());
}).catch(() => {});

document.getElementById("appeal-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const err = document.getElementById("appeal-error");
  const res = await fetch("/api/appeal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: event.target.elements.text.value }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    err.textContent = data.error || "Something went wrong. Try again.";
    err.hidden = false;
    return;
  }
  err.hidden = true;
  render(data);
});

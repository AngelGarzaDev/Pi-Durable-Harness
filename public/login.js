// Sends the access token once; the server answers with an HttpOnly session cookie.
const msg = document.getElementById("msg");
let signingIn = false; // one attempt at a time: a double-submit must not race two sign-ins

document.getElementById("f").onsubmit = async (e) => {
	e.preventDefault();
	if (signingIn) return;
	signingIn = true;
	const token = /** @type {HTMLInputElement} */ (document.getElementById("token")); // PR7-6 checkJs cast
	const button = /** @type {HTMLButtonElement | null} */ (document.querySelector("#f button"));
	msg.className = "";
	msg.textContent = "Signing in…";
	token.disabled = true; // typed mid-flight would be wiped by token.value = "" below
	if (button) button.disabled = true;
	try {
		const res = await fetch("/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: token.value }) });
		token.value = "";
		if (res.ok) {
			location.href = "/";
		} else {
			msg.className = "error";
			msg.textContent = res.status === 401 ? "Wrong token." : res.status === 429 ? "Too many wrong attempts. Wait 15 minutes and try again." : "Sign-in failed.";
		}
	} catch {
		// A rejected fetch (offline, server down) must not leave the form stuck on "Signing in…".
		token.value = "";
		msg.className = "error";
		msg.textContent = "Sign-in failed. Could not reach the server — check the connection and try again.";
	} finally {
		signingIn = false;
		token.disabled = false;
		if (button) button.disabled = false;
	}
};

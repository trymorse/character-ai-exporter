(() => {
	const ID = "morse-chat-exporter-note";
	document.getElementById(ID)?.remove();
	const host = document.createElement("div");
	host.id = ID;
	const root = host.attachShadow({ mode: "open" });
	const style = document.createElement("style");
	style.textContent = `
		:host { all: initial; }
		.note {
			position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
			width: 340px; max-width: calc(100vw - 32px); box-sizing: border-box; padding: 16px 18px;
			background: #fff; color: #111; border-radius: 14px; box-shadow: 0 10px 40px rgba(0, 0, 0, 0.35);
			font: 14px/1.45 system-ui, -apple-system, sans-serif;
		}
		.title { font-weight: 600; font-size: 15px; margin-bottom: 6px; }
		.buttons { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; margin-top: 12px; }
		a, button {
			all: unset; box-sizing: border-box; cursor: pointer; border-radius: 8px; padding: 7px 12px;
			background: #111; color: #fff;
		}
		button { background: #eee; color: #111; }
		a:focus-visible, button:focus-visible { outline: 2px solid #527bc3; outline-offset: 1px; }
	`;
	const note = document.createElement("div");
	note.className = "note";
	note.setAttribute("role", "dialog");
	note.setAttribute("aria-label", "Morse Chat Exporter");
	note.tabIndex = -1;
	const title = document.createElement("div");
	title.className = "title";
	title.textContent = "Morse Chat Exporter";
	const text = document.createElement("div");
	text.textContent =
		"Open ChatGPT or Claude in this tab and sign in, then click the Morse star again to save your chats.";
	const buttons = document.createElement("div");
	buttons.className = "buttons";
	/** @param {string} label @param {string} href */
	const link = (label, href) => {
		const a = document.createElement("a");
		a.textContent = label;
		a.href = href;
		a.rel = "noopener";
		return a;
	};
	const close = document.createElement("button");
	close.type = "button";
	close.textContent = "Close";
	close.addEventListener("click", () => host.remove());
	buttons.append(
		close,
		link("Open ChatGPT", "https://chatgpt.com/"),
		link("Open Claude", "https://claude.ai/"),
	);
	note.append(title, text, buttons);
	root.append(style, note);
	document.documentElement.append(host);
	note.focus();
})();

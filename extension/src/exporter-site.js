(() => {
	// why: the files stay in this tab's own extension world, and in no extension storage, until
	// Morse's page asks; executeScript's ISOLATED world keeps the page's scripts from reaching them.
	/** @type {Map<string, Blob>} */
	const saved = new Map();
	let id = crypto.randomUUID();

	globalThis.__morseExtension = {
		/** @param {{ name: unknown, file: unknown }} exported */
		hand(exported) {
			if (
				!(exported?.file instanceof Blob) ||
				typeof exported.name !== "string"
			)
				return;
			const name = exported.name.slice(0, 200);
			saved.delete(name);
			saved.set(name, exported.file);
			id = crypto.randomUUID();
		},
		open() {
			if (saved.size) void chrome.runtime.sendMessage({ type: "open" });
		},
	};

	chrome.runtime.onConnect.addListener((port) => {
		if (port.name !== "give") return;
		const files = [...saved].map(([name, file]) => ({
			file,
			about: { id, name },
		}));
		relay.sendAll(port, files).catch(() => port.disconnect());
	});
})();

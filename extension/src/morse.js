(() => {
	/** How long a page has to ask, and to take the file. */
	const WAIT_MS = 30 * 60 * 1000;
	// A build for a local server matches its host on any port, as Firefox's patterns can't name
	// one: Morse is only the build's own origin.
	if (location.origin !== relay.morseOf(chrome.runtime.getManifest())) return;

	/** What hands the page the file waiting, asked of the background the first time the page asks:
	 * nothing when no file waits, or it couldn't be had.
	 * @type {Promise<{ type: string, id: string, files: File[] } | undefined> | undefined} */
	let handing;

	/** The message that hands the page the file the background has waiting, if one does. */
	function take() {
		const port = chrome.runtime.connect({ name: "take" });
		return relay.receiveAll(port).then(
			(waiting) => {
				port.disconnect();
				return handed(waiting);
			},
			() => {
				port.disconnect();
				return undefined;
			},
		);
	}

	/** @param {{ about: Record<string, unknown>, file: Blob }[]} waiting */
	function handed(waiting) {
		const id = waiting[0]?.about.id;
		if (typeof id !== "string" || !id) return undefined;
		const files = [];
		for (const { about, file } of waiting) {
			if (about.id !== id || typeof about.name !== "string") return undefined;
			files.push(new File([file], about.name, { type: "application/json" }));
		}
		return { type: "morse-import-file", id, files };
	}

	/** @param {MessageEvent} event */
	const heard = (event) => {
		if (relay.posted(event, window, "morse-import-ready")) {
			handing ??= take();
			void handing.then((message) => {
				if (message) window.postMessage(message, location.origin);
			});
			return;
		}
		const received = relay.posted(event, window, "morse-import-received");
		if (!received || !handing) return;
		void handing.then((message) => {
			if (!message || received.id !== message.id) return;
			stop();
			chrome.runtime.sendMessage({ type: "taken", id: message.id });
		});
	};
	const stop = () => {
		window.removeEventListener("message", heard);
		clearTimeout(timer);
	};
	const timer = setTimeout(stop, WAIT_MS);
	window.addEventListener("message", heard);
})();

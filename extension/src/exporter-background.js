(() => {
	const MORSE = relay.morseOf(chrome.runtime.getManifest());
	const SITES = [
		{ origin: "https://chatgpt.com", exporter: "chatgpt-exporter.js" },
		{ origin: "https://claude.ai", exporter: "claude-exporter.js" },
	];
	const WAIT_MS = 60 * 60 * 1000;
	const IMPORT = (() => {
		const url = new URL("/chat?import=extension", MORSE);
		const source = new URL(
			String(chrome.runtime.getManifest().homepage_url),
		).searchParams.get("src");
		if (source) url.searchParams.set("src", source);
		return url.href;
	})();

	// why: Chrome may stop the service worker, and Firefox the background page, between messages,
	// so which tab of Morse was opened for which tab lives in IndexedDB. Only those ids and a time do.
	/** @typedef {{ morse: number, source: number, at: number }} Opened */

	/** @returns {Promise<IDBDatabase>} */
	const database = () =>
		new Promise((done, fail) => {
			const opening = indexedDB.open("morse-exporter", 1);
			opening.onupgradeneeded = () =>
				opening.result.createObjectStore("opened", { keyPath: "morse" });
			opening.onsuccess = () => done(opening.result);
			opening.onerror = () => fail(opening.error);
		});

	/**
	 * @param {IDBTransactionMode} mode
	 * @param {(opened: IDBObjectStore) => IDBRequest} use
	 */
	async function stored(mode, use) {
		const db = await database();
		try {
			return await new Promise((done, fail) => {
				const tx = db.transaction("opened", mode);
				const request = use(tx.objectStore("opened"));
				tx.oncomplete = () => done(request.result);
				tx.onerror = () => fail(tx.error);
				tx.onabort = () => fail(tx.error);
			});
		} finally {
			db.close();
		}
	}

	/** @param {Opened} opened */
	const stale = (opened) => Date.now() - opened.at > WAIT_MS;

	const forgetStale = () =>
		stored("readwrite", (opened) => {
			const all = opened.getAll();
			all.onsuccess = () => {
				for (const one of /** @type {Opened[]} */ (all.result))
					if (stale(one)) opened.delete(one.morse);
			};
			return all;
		});
	void forgetStale().catch(() => {});

	/** @param {chrome.tabs.Tab} tab */
	async function clicked(tab) {
		const tabId = tab.id;
		if (tabId === undefined) return;
		const target = { tabId };
		try {
			// why: `activeTab` lends the clicked tab, so the page itself says which site it is.
			const [probe] = await chrome.scripting.executeScript({
				target,
				world: "ISOLATED",
				func: () => ({
					origin: location.origin,
					ready: typeof globalThis.__morseExtension === "object",
				}),
			});
			const page =
				/** @type {{ origin?: unknown, ready?: unknown } | undefined} */ (
					probe?.result
				);
			const site = SITES.find(({ origin }) => origin === page?.origin);
			if (!site) {
				await chrome.scripting.executeScript({
					target,
					world: "ISOLATED",
					files: ["exporter-elsewhere.js"],
				});
				return;
			}
			if (page?.ready !== true)
				await chrome.scripting.executeScript({
					target,
					world: "ISOLATED",
					files: ["relay.js", "exporter-site.js"],
				});
			await chrome.scripting.executeScript({
				target,
				world: "ISOLATED",
				files: [site.exporter],
			});
		} catch {
			await chrome.tabs.create({
				url: new URL("/import", MORSE).href,
				index: tab.index + 1,
			});
		}
	}

	/** @param {chrome.tabs.Tab} tab */
	async function open(tab) {
		const source = tab.id;
		if (source === undefined) return;
		const morse = await chrome.tabs.create({
			url: IMPORT,
			index: tab.index + 1,
		});
		if (morse.id === undefined) return;
		/** @type {Opened} */
		const opened = { morse: morse.id, source, at: Date.now() };
		await stored("readwrite", (all) => all.put(opened));
	}

	/** @param {chrome.runtime.Port} port */
	async function giveTo(port) {
		const morse = port.sender?.tab?.id;
		/** @type {Opened | undefined} */
		const opened =
			morse === undefined
				? undefined
				: await stored("readonly", (all) => all.get(morse)).catch(
						() => undefined,
					);
		if (!opened || stale(opened)) {
			port.postMessage({ type: "none" });
			return;
		}
		try {
			pipe(
				port,
				chrome.tabs.connect(opened.source, { name: "give", frameId: 0 }),
			);
		} catch {
			port.disconnect();
		}
	}

	/**
	 * @param {chrome.runtime.Port} one
	 * @param {chrome.runtime.Port} other
	 */
	function pipe(one, other) {
		/** @param {chrome.runtime.Port} to */
		const onTo = (to) => (/** @type {unknown} */ message) => {
			try {
				to.postMessage(message);
			} catch {
				end();
			}
		};
		const [toOther, toOne] = [onTo(other), onTo(one)];
		const end = () => {
			one.onMessage.removeListener(toOther);
			other.onMessage.removeListener(toOne);
			one.onDisconnect.removeListener(end);
			other.onDisconnect.removeListener(end);
			one.disconnect();
			other.disconnect();
		};
		one.onMessage.addListener(toOther);
		other.onMessage.addListener(toOne);
		one.onDisconnect.addListener(end);
		other.onDisconnect.addListener(end);
	}

	chrome.action.onClicked.addListener((tab) => void clicked(tab));

	chrome.runtime.onMessage.addListener((message, sender) => {
		const site = SITES.find(({ origin }) => relay.from(sender, origin));
		if (message?.type === "open" && site && sender.tab)
			void open(sender.tab).catch(() => {});
		const morse = sender.tab?.id;
		if (
			message?.type === "taken" &&
			morse !== undefined &&
			relay.from(sender, MORSE)
		)
			void stored("readwrite", (all) => all.delete(morse)).catch(() => {});
	});

	chrome.runtime.onConnect.addListener((port) => {
		if (port.name === "take" && relay.from(port.sender, MORSE))
			void giveTo(port);
		else port.disconnect();
	});
})();

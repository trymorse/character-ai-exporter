// Morse's extension, behind its pages: it runs Morse's exporter (cai-exporter.js) in a character.ai
// page when Save for Morse asks, keeps the file the exporter saved once Open in Morse sends it, opens
// Morse's Characters beside the page, asking for the Import dialog, and gives the file to Morse's
// page there when it asks, until the page has it. Chrome runs this as a service worker (worker.js) and Firefox as a background script,
// and either may stop it between messages, so the file is kept in the extension's own IndexedDB,
// never only in memory. The file never leaves the browser.
// why: the copy on disk is sealed under a key in chrome.storage.session, which the browser keeps in
// memory alone and drops when it closes, so the file can't be read from disk after that.
(() => {
	const CHARACTER_AI = "https://character.ai";
	const MORSE = relay.morseOf(chrome.runtime.getManifest());
	/** How long a file waits for Morse to take it: after that the download is the way. */
	const WAIT_MS = 60 * 60 * 1000;
	/** The largest file kept: as much as Morse's import reads from one. */
	const LARGEST = 1024 ** 3;
	// why: sealing a piece at a time keeps a 1 GiB file from being held twice over in memory.
	const SEALED_PIECE = 4 * 1024 * 1024;

	/** The file waiting for Morse, as it's kept. Only one waits: a newer one takes its place.
	 * @typedef {{ id: string, at: number, about: Blob, pieces: Blob[] }} Waiting */

	/** @returns {Promise<IDBDatabase>} */
	const database = () =>
		new Promise((done, fail) => {
			const opening = indexedDB.open("morse", 1);
			opening.onupgradeneeded = () => opening.result.createObjectStore("files");
			opening.onsuccess = () => done(opening.result);
			opening.onerror = () => fail(opening.error);
		});

	/**
	 * Runs `use` on the store of files in a transaction of `mode`, and gives what its request came
	 * to once the transaction is done.
	 * @param {IDBTransactionMode} mode
	 * @param {(files: IDBObjectStore) => IDBRequest} use
	 */
	async function stored(mode, use) {
		const db = await database();
		try {
			return await new Promise((done, fail) => {
				const tx = db.transaction("files", mode);
				const request = use(tx.objectStore("files"));
				tx.oncomplete = () => done(request.result);
				tx.onerror = () => fail(tx.error);
				tx.onabort = () => fail(tx.error);
			});
		} finally {
			db.close();
		}
	}

	const SESSION_KEY = "waiting";

	/** @param {Uint8Array} bytes */
	const base64 = (bytes) => btoa(String.fromCharCode(...bytes));
	/** @param {string} text */
	const unbase64 = (text) =>
		Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

	/** @param {Uint8Array<ArrayBuffer>} raw */
	const aesKey = (raw) =>
		crypto.subtle.importKey("raw", raw, "AES-GCM", false, [
			"encrypt",
			"decrypt",
		]);

	// why: binding each piece to its file, index and count keeps pieces from being swapped, moved
	// or dropped unseen.
	/** @param {string} id @param {number} index @param {number} count */
	const boundTo = (id, index, count) =>
		new TextEncoder().encode(
			`morse-extension-file-v1\0${id}\0${index}\0${count}`,
		);

	/** @param {CryptoKey} key @param {Uint8Array<ArrayBuffer>} additionalData @param {BufferSource} bytes */
	async function seal(key, additionalData, bytes) {
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const sealed = await crypto.subtle.encrypt(
			{ name: "AES-GCM", iv, additionalData },
			key,
			bytes,
		);
		return new Blob([iv, sealed]);
	}

	/** @param {CryptoKey} key @param {Uint8Array<ArrayBuffer>} additionalData @param {Blob} piece */
	async function unseal(key, additionalData, piece) {
		const bytes = new Uint8Array(await piece.arrayBuffer());
		return crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData },
			key,
			bytes.subarray(12),
		);
	}

	/** @param {{ id: string, name: string, partial: boolean, at: number, file: Blob }} file */
	async function put({ id, name, partial, at, file }) {
		const raw = crypto.getRandomValues(new Uint8Array(32));
		const key = await aesKey(raw);
		const count = Math.ceil(file.size / SEALED_PIECE);
		const pieces = [];
		for (let index = 0; index < count; index++) {
			const piece = file.slice(
				index * SEALED_PIECE,
				(index + 1) * SEALED_PIECE,
			);
			pieces.push(
				await seal(key, boundTo(id, index, count), await piece.arrayBuffer()),
			);
		}
		const about = await seal(
			key,
			boundTo(id, -1, count),
			new TextEncoder().encode(JSON.stringify({ name, partial })),
		);
		await chrome.storage.session.set({
			[SESSION_KEY]: { id, key: base64(raw) },
		});
		raw.fill(0);
		/** @type {Waiting} */
		const waiting = { id, at, about, pieces };
		await stored("readwrite", (files) => files.put(waiting, "waiting"));
	}

	/** @returns {Promise<{ id: string, name: string, partial: boolean, at: number, file: Blob } | undefined>} */
	async function get() {
		/** @type {Waiting | undefined} */
		const waiting = await stored("readonly", (files) => files.get("waiting"));
		if (!waiting) return undefined;
		const kept = /** @type {{ id?: unknown, key?: unknown } | undefined} */ (
			(await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY]
		);
		if (
			kept?.id !== waiting.id ||
			typeof kept.key !== "string" ||
			!Array.isArray(waiting.pieces)
		) {
			await removeIf((other) => other.id === waiting.id);
			return undefined;
		}
		const key = await aesKey(unbase64(kept.key));
		const count = waiting.pieces.length;
		const about = JSON.parse(
			new TextDecoder().decode(
				await unseal(key, boundTo(waiting.id, -1, count), waiting.about),
			),
		);
		const opened = [];
		for (const [index, piece] of waiting.pieces.entries())
			opened.push(await unseal(key, boundTo(waiting.id, index, count), piece));
		return {
			id: waiting.id,
			name: String(about.name),
			partial: about.partial === true,
			at: waiting.at,
			file: new Blob(opened),
		};
	}

	/** Lets the file waiting go where `which` says, read and let go in one transaction, so a file
	 * kept meanwhile never goes in its place.
	 * @param {(waiting: Waiting) => boolean} which */
	const removeIf = (which) =>
		stored("readwrite", (files) => {
			const asked = files.get("waiting");
			asked.onsuccess = () => {
				if (asked.result && which(asked.result)) files.delete("waiting");
			};
			return asked;
		});
	/** @param {{ at: number }} waiting */
	const stale = (waiting) => Date.now() - waiting.at > WAIT_MS;

	// why: versions before sealing kept the file unsealed, and that copy must not outlive the update.
	/** @param {Waiting} waiting */
	const overdue = (waiting) => stale(waiting) || !Array.isArray(waiting.pieces);

	// A file Morse didn't take in time goes whenever the background starts: on the next message, and
	// as the browser starts, if not sooner.
	void removeIf(overdue);
	chrome.runtime.onStartup.addListener(() => void removeIf(overdue));

	/**
	 * Keeps the file Open in Morse sends on `port`, then opens Morse's Characters, asking for the
	 * Import dialog, beside the page it came from.
	 * @param {chrome.runtime.Port} port
	 */
	async function keepFrom(port) {
		try {
			const sent = await relay.receive(port, LARGEST);
			const name = sent?.about.name;
			if (!sent || typeof name !== "string") return;
			await put({
				id: crypto.randomUUID(),
				name: name.slice(0, 200),
				partial: sent.about.partial === true,
				at: Date.now(),
				file: sent.file,
			});
			// Beside the page: Firefox for Android takes no opener for a tab.
			const tab = port.sender?.tab;
			chrome.tabs.create({
				url: new URL("/characters?tab=custom&import=extension", MORSE).href,
				...(tab && { index: tab.index + 1 }),
			});
		} catch {
			// The page went, or sent something else: nothing is kept, and Open in Morse can be chosen
			// again.
		} finally {
			port.disconnect();
		}
	}

	/**
	 * Gives the file waiting, if one is and it's not too old, to Morse's page on `port`.
	 * @param {chrome.runtime.Port} port
	 */
	async function giveTo(port) {
		try {
			const waiting = await get();
			if (!waiting || stale(waiting)) {
				port.postMessage({ type: "none" });
				return;
			}
			await relay.sendAll(port, [
				{
					file: waiting.file,
					about: {
						id: waiting.id,
						name: waiting.name,
						partial: waiting.partial,
					},
				},
			]);
		} catch {
			// The page went before it had it: the file waits for the next.
		}
	}

	chrome.runtime.onMessage.addListener((message, sender) => {
		// Save for Morse: the exporter, beside the page in this extension's own world (the one its
		// script on character.ai runs in), where it finds the session the page carries and asks
		// Character.AI's API as the page does, out of the reach of the page's own scripts.
		const tabId = sender.tab?.id;
		if (
			message?.type === "run" &&
			tabId !== undefined &&
			relay.from(sender, CHARACTER_AI)
		)
			chrome.scripting.executeScript({
				target: { tabId },
				files: ["cai-exporter.js"],
				world: "ISOLATED",
			});
		// Morse's page has the file.
		const { id } = message ?? {};
		if (
			message?.type === "taken" &&
			typeof id === "string" &&
			relay.from(sender, MORSE)
		)
			void removeIf((waiting) => waiting.id === id);
	});

	chrome.runtime.onConnect.addListener((port) => {
		// From character.ai: keep this file for Morse. From Morse: the file waiting, if there is one.
		if (port.name === "keep" && relay.from(port.sender, CHARACTER_AI))
			void keepFrom(port);
		else if (port.name === "take" && relay.from(port.sender, MORSE))
			void giveTo(port);
		else port.disconnect();
	});
})();

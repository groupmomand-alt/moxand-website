import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { handleQuote } from "../functions/api/quote.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const types = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".woff2": "font/woff2",
	".ico": "image/x-icon",
	".svg": "image/svg+xml",
	".xml": "application/xml",
	".txt": "text/plain",
};

test("real quote pages succeed through FormSubmit when the quote endpoint fails", { timeout: 60_000 }, async () => {
	const state = {
		apiMode: "function",
		quotes: [],
		outbound: 0,
	};
	const server = createServer(async (req, res) => {
		try {
			const url = new URL(req.url, "http://127.0.0.1");
			if (req.method === "POST" && url.pathname === "/api/quote") {
				const chunks = [];
				for await (const chunk of req) chunks.push(chunk);
				const raw = Buffer.concat(chunks).toString("utf8");
				state.quotes.push(JSON.parse(raw));
				if (state.apiMode === "fail") {
					res.writeHead(500, { "content-type": "application/json", "cache-control": "no-store" });
					res.end(JSON.stringify({ ok: false }));
					return;
				}
				const request = new Request("https://moxand.com/api/quote", {
					method: "POST",
					headers: { "content-type": req.headers["content-type"] || "application/json" },
					body: raw,
				});
				const response = await handleQuote(request, {}, {
					fetch() {
						state.outbound += 1;
						throw new Error("outbound fetch is not allowed in this test");
					},
					log() {},
				});
				const body = Buffer.from(await response.arrayBuffer());
				res.writeHead(response.status, { "content-type": "application/json", "cache-control": "no-store" });
				res.end(body);
				return;
			}
			if (req.method !== "GET" && req.method !== "HEAD") {
				res.writeHead(405);
				res.end();
				return;
			}
			const rel = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, "");
			if (!rel || rel.startsWith("..") || rel.includes(`..${rel.includes("\\") ? "\\" : "/"}`)) {
				res.writeHead(403);
				res.end();
				return;
			}
			const path = join(root, rel || "index.html");
			const file = await readFile(path);
			res.writeHead(200, { "content-type": types[extname(path)] || "application/octet-stream" });
			res.end(req.method === "HEAD" ? undefined : file);
		} catch {
			res.writeHead(404);
			res.end("not found");
		}
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	const origin = `http://127.0.0.1:${port}`;
	const debugPort = port + 1;
	const chrome = spawn("/usr/local/bin/google-chrome", [
		"--headless=new",
		"--disable-gpu",
		"--no-sandbox",
		"--disable-dev-shm-usage",
		"--no-first-run",
		"--disable-background-networking",
		`--host-resolver-rules=MAP formsubmit.co 127.0.0.1, MAP www.formsubmit.co 127.0.0.1, MAP crm.zoho.com 127.0.0.1, MAP owner-cockpit.groupmomand.workers.dev 127.0.0.1`,
		`--remote-debugging-port=${debugPort}`,
		`--user-data-dir=/tmp/moxand-quote-chrome-${port}`,
		"about:blank",
	], { stdio: "ignore" });

	let browser;
	try {
		const version = await waitForJson(debugPort);
		browser = new Cdp(version.webSocketDebuggerUrl);
		await browser.open();
		const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
		const { webSocketDebuggerUrl } = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json())
			.find((page) => page.id === targetId);
		const page = new Cdp(webSocketDebuggerUrl);
		await page.open();
		const mail = [];
		page.on("Fetch.requestPaused", async (params) => {
			const url = params.request.url;
			if (url.includes("formsubmit.co")) {
				if (params.request.method === "OPTIONS") {
					await fulfill(page, params.requestId, 204, "");
					return;
				}
				mail.push({ url, method: params.request.method, body: params.request.postData || "" });
				const status = state.apiMode === "mail-fail" ? 500 : 200;
				await fulfill(page, params.requestId, status, JSON.stringify({ success: status === 200 ? "true" : "false" }));
				return;
			}
			await page.send("Fetch.failRequest", { requestId: params.requestId, errorReason: "BlockedByClient" });
		});
		await page.send("Page.enable");
		await page.send("Runtime.enable");
		await page.send("Fetch.enable", {
			patterns: [
				{ urlPattern: "*formsubmit.co*", requestStage: "Request" },
				{ urlPattern: "*googletagmanager.com*", requestStage: "Request" },
				{ urlPattern: "*google-analytics.com*", requestStage: "Request" },
				{ urlPattern: "*crm.zoho.com*", requestStage: "Request" },
				{ urlPattern: "*owner-cockpit.groupmomand.workers.dev*", requestStage: "Request" },
			],
		});

		await checkPage(page, {
			origin,
			path: "/quote.html",
			mail,
			state,
			fill: `document.querySelector('#name').value='Ada Lovelace';
				document.querySelector('#phone').value='571-555-0100';
				document.querySelector('#zip').value='22182';
				document.querySelector('#email').value='ada@example.com';
				document.querySelector('#service').value='Security guards';
				document.querySelector('#details').value='Front gate, weekday nights.';
				document.querySelector('form.quote').requestSubmit();`,
			expect: "success",
			assertQuote(body) {
				assert.equal(body.name, "Ada Lovelace");
				assert.equal(body.email, "ada@example.com");
				assert.equal(body.phone, "571-555-0100");
				assert.equal(body.zip, "22182");
				assert.equal(body.service, "Security guards");
				assert.equal(body.message, "Front gate, weekday nights.");
				assert.equal(body._subject, "New guard quote - MOXAND");
				assert.equal(body.page, "/quote.html");
				assert.equal(body._template, "table");
			},
		});

		state.apiMode = "fail";
		await checkPage(page, {
			origin,
			path: "/quote.html",
			mail,
			state,
			fill: `document.querySelector('#name').value='Grace Hopper';
				document.querySelector('#phone').value='571-555-0199';
				document.querySelector('#zip').value='22182';
				document.querySelector('form.quote').requestSubmit();`,
			expect: "success",
			assertQuote(body) {
				assert.equal(body.name, "Grace Hopper");
				assert.equal(body._subject, "New guard quote - MOXAND");
			},
		});

		state.apiMode = "mail-fail";
		await checkPage(page, {
			origin,
			path: "/monitoring.html",
			mail,
			state,
			fill: `document.querySelector('#mon-name').value='Katherine Johnson';
				document.querySelector('#mon-phone').value='571-555-0142';
				document.querySelector('#mon-zip').value='23451';
				document.querySelector('#mon-msg').value='Cameras on the lot.';
				document.querySelector('form.quote').requestSubmit();`,
			expect: "error",
			assertQuote(body) {
				assert.equal(body.name, "Katherine Johnson");
				assert.equal(body.message, "Cameras on the lot.");
				assert.equal(body._subject, "New remote surveillance request - MOXAND");
				assert.equal(body.page, "/monitoring.html");
			},
		});

		state.apiMode = "function";
		await checkPage(page, {
			origin,
			path: "/monitoring-quote.html",
			mail,
			state,
			fill: `document.querySelector('#name').value='Mary Jackson';
				document.querySelector('#phone').value='571-555-0177';
				document.querySelector('#zip').value='22301';
				document.querySelector('#company').value='Yard Cameras LLC';
				document.querySelector('#cams').value='Yes';
				document.querySelectorAll('input[name=needs]').forEach(function (el) {
					el.checked = el.value === 'Camera monitoring' || el.value === 'Virtual guard';
				});
				document.querySelector('form.quote').requestSubmit();`,
			expect: "success",
			assertQuote(body) {
				assert.equal(body.business, "Yard Cameras LLC");
				assert.equal(body.has_cameras, "Yes");
				assert.equal(body.needs, "Camera monitoring, Virtual guard");
				assert.equal(body._subject, "New remote surveillance request - MOXAND");
				assert.equal(body.page, "/monitoring-quote.html");
			},
		});

		await checkPage(page, {
			origin,
			path: "/careers.html",
			mail,
			state,
			fill: `document.querySelector('#name').value='Dorothy Vaughan';
				document.querySelector('#phone').value='571-555-0160';
				document.querySelector('#zip').value='22182';
				document.querySelector('#email').value='dorothy@example.com';
				document.querySelector('#position').value='Unarmed Security Officer';
				document.querySelector('#start').value='2026-12-15';
				document.querySelector('#details').value='Available nights.';
				document.querySelector('form.quote').requestSubmit();`,
			expect: "success",
			assertQuote(body) {
				assert.equal(body.position, "Unarmed Security Officer");
				assert.equal(body.start_date, "2026-12-15");
				assert.equal(body._subject, "New job application - MOXAND");
				assert.equal(body.page, "/careers.html");
			},
		});

		const before = state.quotes.length;
		const mailBefore = mail.length;
		await page.send("Page.navigate", { url: `${origin}/quote.html` });
		await waitFor(page, "document.querySelector('form.quote') && document.readyState === 'complete'");
		await page.send("Runtime.evaluate", {
			expression: "document.querySelector('form.quote').requestSubmit()",
		});
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.equal(state.quotes.length, before);
		assert.equal(mail.length, mailBefore);
		assert.equal(state.outbound, 0);
		assert.equal(mail.every((call) => call.url.startsWith("https://formsubmit.co/ajax/info@moxand.com")), true);
	} finally {
		browser?.close();
		chrome.kill("SIGKILL");
		await new Promise((resolve) => server.close(resolve));
	}
});

async function checkPage(page, options) {
	const quotesBefore = options.state.quotes.length;
	const mailBefore = options.mail.length;
	await page.send("Page.navigate", { url: `${options.origin}${options.path}` });
	await waitFor(page, "document.querySelector('form.quote button[type=submit]') && document.readyState === 'complete'");
	await page.send("Runtime.evaluate", { expression: options.fill });
	const shown = options.expect === "success"
		? ".form-msg:not(.error).show"
		: ".form-msg.error.show";
	await waitFor(page, `Boolean(document.querySelector(${JSON.stringify(shown)}))`);
	const hidden = options.expect === "success" ? ".form-msg.error.show" : ".form-msg:not(.error).show";
	const opposite = await evalValue(page, `Boolean(document.querySelector(${JSON.stringify(hidden)}))`);
	assert.equal(opposite, false);
	const label = await evalValue(page, "document.querySelector('form.quote button[type=submit]').textContent");
	assert.notEqual(label, "Sending...");
	assert.equal(options.state.quotes.length, quotesBefore + 1);
	assert.equal(options.mail.length, mailBefore + 1);
	options.assertQuote(options.state.quotes.at(-1));
	const mailed = JSON.parse(options.mail.at(-1).body);
	assert.equal(mailed.page, undefined);
	assert.equal(mailed._subject, options.state.quotes.at(-1)._subject);
	assert.equal(mailed.name, options.state.quotes.at(-1).name);
}

async function waitFor(page, expression) {
	const start = Date.now();
	while (Date.now() - start < 8000) {
		const value = await evalValue(page, expression);
		if (value) return value;
		await new Promise((resolve) => setTimeout(resolve, 40));
	}
	throw new Error(`timed out waiting for ${expression}`);
}

async function evalValue(page, expression) {
	const result = await page.send("Runtime.evaluate", { expression, returnByValue: true });
	if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "page exception");
	return result.result?.value;
}

async function fulfill(page, requestId, responseCode, body) {
	await page.send("Fetch.fulfillRequest", {
		requestId,
		responseCode,
		responseHeaders: [
			{ name: "Content-Type", value: "application/json" },
			{ name: "Access-Control-Allow-Origin", value: "*" },
			{ name: "Access-Control-Allow-Headers", value: "Content-Type, Accept" },
			{ name: "Access-Control-Allow-Methods", value: "POST, OPTIONS" },
		],
		body: Buffer.from(body).toString("base64"),
	});
}

async function waitForJson(port) {
	for (let attempt = 0; attempt < 50; attempt++) {
		try {
			const response = await fetch(`http://127.0.0.1:${port}/json/version`);
			if (response.ok) return response.json();
		} catch {
			// Chrome is still starting.
		}
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("Chrome did not open a debugging port");
}

class Cdp {
	constructor(url) {
		this.url = url;
		this.pending = new Map();
		this.listeners = new Map();
		this.nextId = 0;
	}

	on(method, listener) {
		this.listeners.set(method, listener);
	}

	open() {
		this.ws = new WebSocket(this.url);
		this.ws.addEventListener("message", (event) => {
			const message = JSON.parse(event.data);
			if (message.id && this.pending.has(message.id)) {
				const { resolve, reject } = this.pending.get(message.id);
				this.pending.delete(message.id);
				if (message.error) reject(new Error(JSON.stringify(message.error)));
				else resolve(message.result || {});
				return;
			}
			const listener = this.listeners.get(message.method);
			if (listener) listener(message.params || {});
		});
		return new Promise((resolve, reject) => {
			this.ws.addEventListener("open", resolve, { once: true });
			this.ws.addEventListener("error", reject, { once: true });
		});
	}

	send(method, params = {}) {
		const id = ++this.nextId;
		return new Promise((resolve, reject) => {
			this.pending.set(id, { resolve, reject });
			this.ws.send(JSON.stringify({ id, method, params }));
		});
	}

	close() {
		this.ws?.close();
	}
}

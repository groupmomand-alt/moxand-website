import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";
import { handleQuote, onRequestGet, onRequestPost } from "../functions/api/quote.js";

const ZOHO_URL = "https://crm.zoho.com/crm/WebToLeadForm";
const COCKPIT_URL = "https://owner-cockpit.groupmomand.workers.dev/api/data";

const SECRETS = {
	ZOHO_W2L_XNQSJSDP: "xn-test-value",
	ZOHO_W2L_XMIWTLD: "xm-test-value",
	ZOHO_W2L_ACTIONTYPE: "TGVhZHM=",
	COCKPIT_PUSH_KEY: "cockpit-test-key",
};

function post(body, headers = {}) {
	return new Request("https://moxand.com/api/quote", {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
}

function mockFetch(handler) {
	const calls = [];
	const fetchImpl = async (url, init) => {
		const call = { url, init };
		calls.push(call);
		if (handler) return handler(url, init, call);
		return new Response("ok", { status: 200 });
	};
	return { calls, fetchImpl };
}

async function submit(body, env, fetchImpl, extra) {
	const logs = [];
	const response = await handleQuote(post(body), env, {
		fetch: fetchImpl,
		log: (entry) => logs.push(entry),
		...extra,
	});
	const payload = await response.json();
	return { response, payload, logs };
}

function lead(overrides = {}) {
	return {
		name: "Ada Lovelace",
		email: "ada@example.com",
		phone: "(571) 555-0100",
		company: "Analytical Engines",
		service: "Security guards",
		zip: "22182",
		date_needed: "2026-12-01",
		message: "Need a guard at the front gate.",
		_subject: "New guard quote - MOXAND",
		page: "/quote.html",
		...overrides,
	};
}

test("missing secrets skip Zoho and Cockpit and still accept the lead", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { response, payload } = await submit(lead(), {}, fetchImpl);
	assert.equal(response.status, 200);
	assert.deepEqual(payload, { ok: true, zoho: "skipped", cockpit: "skipped" });
	assert.equal(calls.length, 0);
});

test("blank secret strings are treated as missing", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { payload } = await submit(lead(), {
		ZOHO_W2L_XNQSJSDP: "  ",
		ZOHO_W2L_XMIWTLD: "xm",
		ZOHO_W2L_ACTIONTYPE: "act",
		COCKPIT_PUSH_KEY: "",
	}, fetchImpl);
	assert.deepEqual(payload, { ok: true, zoho: "skipped", cockpit: "skipped" });
	assert.equal(calls.length, 0);
});

test("partial Zoho secrets skip Zoho and still post to Cockpit", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { payload } = await submit(lead(), { COCKPIT_PUSH_KEY: "cockpit-test-key", ZOHO_W2L_XNQSJSDP: "only-one" }, fetchImpl);
	assert.equal(payload.zoho, "skipped");
	assert.equal(payload.cockpit, "sent");
	assert.deepEqual(calls.map((call) => call.url), [COCKPIT_URL]);
});

test("configured secrets post a Zoho lead and a Cockpit message", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { response, payload } = await submit(lead(), SECRETS, fetchImpl);
	assert.equal(response.status, 200);
	assert.deepEqual(payload, { ok: true, zoho: "sent", cockpit: "sent" });
	assert.deepEqual(calls.map((call) => call.url).sort(), [COCKPIT_URL, ZOHO_URL].sort());

	const zoho = calls.find((call) => call.url === ZOHO_URL);
	assert.equal(zoho.init.method, "POST");
	assert.match(zoho.init.headers["Content-Type"], /application\/x-www-form-urlencoded/);
	assert.equal(zoho.init.redirect, "manual");
	const fields = new URLSearchParams(zoho.init.body);
	assert.equal(fields.get("xnQsjsdp"), SECRETS.ZOHO_W2L_XNQSJSDP);
	assert.equal(fields.get("xmIwtLD"), SECRETS.ZOHO_W2L_XMIWTLD);
	assert.equal(fields.get("actionType"), SECRETS.ZOHO_W2L_ACTIONTYPE);
	assert.equal(fields.get("Last Name"), "Ada Lovelace");
	assert.equal(fields.get("Company"), "Analytical Engines");
	assert.equal(fields.get("Email"), "ada@example.com");
	assert.equal(fields.get("Phone"), "(571) 555-0100");
	assert.equal(fields.get("Lead Source"), "Website");
	const description = fields.get("Description");
	assert.match(description, /Service: Security guards/);
	assert.match(description, /ZIP: 22182/);
	assert.match(description, /Date needed: 2026-12-01/);
	assert.match(description, /Need a guard at the front gate/);
	assert.match(description, /Page: \/quote\.html/);
	assert.equal(fields.get("leads"), null);
	assert.equal(fields.get("decisions"), null);

	const cockpit = calls.find((call) => call.url === COCKPIT_URL);
	assert.equal(cockpit.init.method, "POST");
	assert.equal(cockpit.init.headers["Content-Type"], "application/json");
	assert.equal(cockpit.init.headers.Authorization, "Bearer cockpit-test-key");
	const body = JSON.parse(cockpit.init.body);
	assert.deepEqual(Object.keys(body), ["messages"]);
	assert.equal(body.leads, undefined);
	assert.equal(body.decisions, undefined);
	assert.equal(body.replaceDecisions, undefined);
	const message = body.messages[0];
	assert.deepEqual(Object.keys(message).sort(), ["id", "role", "text"]);
	assert.equal(message.role, "assistant");
	assert.match(message.id, /^moxand-web-/);
	assert.match(message.text, /^MOXAND website lead: Ada Lovelace ada@example.com \(571\) 555-0100\. Company: Analytical Engines\. Service: Security guards\./);
	assert.match(message.text, /ZIP 22182/);
	assert.match(message.text, /Need a guard at the front gate/);
	assert.ok(message.text.length <= 2000);
	assert.equal(JSON.stringify(body).includes("cockpit-test-key"), false);
	assert.equal(JSON.stringify(body).includes("xn-test-value"), false);
});

test("business, cameras, and needs map into the lead", async () => {
	const { calls, fetchImpl } = mockFetch();
	await submit(lead({
		company: undefined,
		business: "Yard Cameras LLC",
		service: undefined,
		has_cameras: "Yes",
		needs: "Camera monitoring, Virtual guard",
		_subject: "New remote surveillance request - MOXAND",
		page: "/monitoring-quote.html",
	}), SECRETS, fetchImpl);
	const fields = new URLSearchParams(calls.find((call) => call.url === ZOHO_URL).init.body);
	assert.equal(fields.get("Company"), "Yard Cameras LLC");
	assert.match(fields.get("Description"), /Has cameras: Yes/);
	assert.match(fields.get("Description"), /Needs: Camera monitoring, Virtual guard/);
	const text = JSON.parse(calls.find((call) => call.url === COCKPIT_URL).init.body).messages[0].text;
	assert.match(text, /Company: Yard Cameras LLC/);
	assert.match(text, /Service: Remote surveillance/);
	assert.match(text, /Cameras: Yes/);
});

test("a job application is labeled and still delivered", async () => {
	const { calls, fetchImpl } = mockFetch();
	await submit({
		name: "Grace Hopper",
		email: "grace@example.com",
		phone: "571-555-0199",
		position: "Unarmed Security Officer",
		message: "Nights and weekends.",
		_subject: "New job application - MOXAND",
		page: "/careers.html",
	}, SECRETS, fetchImpl);
	const text = JSON.parse(calls.find((call) => call.url === COCKPIT_URL).init.body).messages[0].text;
	assert.match(text, /Service: Unarmed Security Officer/);
	const description = new URLSearchParams(calls.find((call) => call.url === ZOHO_URL).init.body).get("Description");
	assert.match(description, /Position: Unarmed Security Officer/);
	assert.match(description, /Subject: New job application - MOXAND/);
});

test("phone alone is enough, and a blank company becomes Not provided", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { payload } = await submit({ name: "Alan", phone: "5715550101", _subject: "New guard quote - MOXAND" }, SECRETS, fetchImpl);
	assert.equal(payload.ok, true);
	const fields = new URLSearchParams(calls.find((call) => call.url === ZOHO_URL).init.body);
	assert.equal(fields.get("Email"), null);
	assert.equal(fields.get("Phone"), "5715550101");
	assert.equal(fields.get("Company"), "Not provided");
	assert.equal(fields.get("Last Name"), "Alan");
	const text = JSON.parse(calls.find((call) => call.url === COCKPIT_URL).init.body).messages[0].text;
	assert.match(text, /Service: Not provided/);
});

test("email alone is enough when the phone is not usable", async () => {
	const { calls, fetchImpl } = mockFetch();
	await submit({ email: "ada@example.com", phone: "call me", name: "" }, SECRETS, fetchImpl);
	const fields = new URLSearchParams(calls.find((call) => call.url === ZOHO_URL).init.body);
	assert.equal(fields.get("Email"), "ada@example.com");
	assert.equal(fields.get("Phone"), null);
	assert.equal(fields.get("Last Name"), "ada@example.com");
});

test("email and phone are both required to be absent before a rejection", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { response, payload } = await submit({ name: "Ada", message: "hello" }, SECRETS, fetchImpl);
	assert.equal(response.status, 400);
	assert.equal(payload.ok, false);
	assert.match(payload.error, /email or phone/);
	assert.equal(calls.length, 0);
});

test("a filled honeypot is dropped without outbound calls", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { response, payload } = await submit(lead({ _honey: "https://spam.example" }), SECRETS, fetchImpl);
	assert.equal(response.status, 200);
	assert.equal(payload.zoho, "skipped");
	assert.equal(payload.cockpit, "skipped");
	assert.equal(calls.length, 0);
});

test("link stuffing is dropped without outbound calls", async () => {
	const { calls, fetchImpl } = mockFetch();
	const message = Array.from({ length: 6 }, (_, i) => `https://spam${i}.example`).join(" ");
	const { payload } = await submit(lead({ message }), SECRETS, fetchImpl);
	assert.equal(payload.zoho, "skipped");
	assert.equal(calls.length, 0);
});

test("oversized fields and bodies are rejected", async () => {
	const { calls, fetchImpl } = mockFetch();
	const longMessage = await submit(lead({ message: "a".repeat(4001) }), SECRETS, fetchImpl);
	assert.equal(longMessage.response.status, 400);
	assert.match(longMessage.payload.error, /message is too long/);
	const huge = await handleQuote(post("x".repeat(20_001)), SECRETS, { fetch: fetchImpl, log() {} });
	assert.equal(huge.status, 413);
	assert.equal(calls.length, 0);
});

test("malicious extra keys are not forwarded", async () => {
	const { calls, fetchImpl } = mockFetch();
	await submit(lead({
		leads: "overwrite",
		decisions: "overwrite",
		replaceDecisions: "overwrite",
		snake_case_note: "nope",
	}), SECRETS, fetchImpl);
	const cockpit = JSON.parse(calls.find((call) => call.url === COCKPIT_URL).init.body);
	assert.deepEqual(Object.keys(cockpit), ["messages"]);
	assert.equal(JSON.stringify(cockpit).includes("overwrite"), false);
	assert.equal(JSON.stringify(cockpit).includes("snake_case"), false);
	const zoho = new URLSearchParams(calls.find((call) => call.url === ZOHO_URL).init.body);
	assert.equal(zoho.get("leads"), null);
	assert.equal(zoho.get("replaceDecisions"), null);
});

test("nested extra fields are rejected", async () => {
	const { calls, fetchImpl } = mockFetch();
	const { response } = await submit(lead({ leads: { id: "x" } }), SECRETS, fetchImpl);
	assert.equal(response.status, 400);
	assert.equal(calls.length, 0);
});

test("a downstream failure does not fail the request, and the other step still runs", async () => {
	const { calls, fetchImpl } = mockFetch(async (url) => {
		if (url === ZOHO_URL) return new Response("no", { status: 500 });
		if (url === COCKPIT_URL) throw new Error("network down");
		throw new Error(`unexpected ${url}`);
	});
	const zohoDown = await submit(lead(), { ...SECRETS, COCKPIT_PUSH_KEY: "" }, fetchImpl);
	assert.equal(zohoDown.response.status, 200);
	assert.equal(zohoDown.payload.zoho, "failed");
	assert.equal(zohoDown.payload.cockpit, "skipped");

	const { calls: calls2, fetchImpl: fetch2 } = mockFetch(async (url) => {
		if (url === ZOHO_URL) return new Response("", { status: 302, headers: { Location: "https://crm.zoho.com/thanks" } });
		if (url === COCKPIT_URL) return new Response("denied", { status: 401 });
		throw new Error(`unexpected ${url}`);
	});
	const cockpitDown = await submit(lead(), SECRETS, fetch2);
	assert.equal(cockpitDown.response.status, 200);
	assert.equal(cockpitDown.payload.zoho, "sent");
	assert.equal(cockpitDown.payload.cockpit, "failed");
	assert.equal(calls.length + calls2.length, 3);
});

test("cockpit text stays within 2000 characters", async () => {
	const { calls, fetchImpl } = mockFetch();
	await submit(lead({ message: "word ".repeat(700) }), SECRETS, fetchImpl);
	const text = JSON.parse(calls.find((call) => call.url === COCKPIT_URL).init.body).messages[0].text;
	assert.ok(text.length <= 2000);
	assert.ok(text.endsWith("..."));
	assert.match(text, /^MOXAND website lead:/);
});

test("logs do not contain secrets or the visitor message", async () => {
	const { fetchImpl } = mockFetch();
	const { logs } = await submit(lead(), SECRETS, fetchImpl);
	const encoded = JSON.stringify(logs);
	assert.equal(encoded.includes("cockpit-test-key"), false);
	assert.equal(encoded.includes("xn-test-value"), false);
	assert.equal(encoded.includes("xm-test-value"), false);
	assert.equal(encoded.includes("TGVhZHM="), false);
	assert.equal(encoded.includes("front gate"), false);
	assert.equal(encoded.includes("ada@example.com"), false);
});

test("unsupported content types and invalid json are rejected", async () => {
	const { calls, fetchImpl } = mockFetch();
	const form = await handleQuote(post("name=Ada", { "content-type": "application/x-www-form-urlencoded" }), SECRETS, { fetch: fetchImpl, log() {} });
	assert.equal(form.status, 415);
	const bad = await handleQuote(post("{"), SECRETS, { fetch: fetchImpl, log() {} });
	assert.equal(bad.status, 400);
	const list = await handleQuote(post([lead()]), SECRETS, { fetch: fetchImpl, log() {} });
	assert.equal(list.status, 400);
	assert.equal(calls.length, 0);
});

test("GET is rejected and onRequestPost reads env from context", async () => {
	const get = await onRequestGet();
	assert.equal(get.status, 405);
	const { calls, fetchImpl } = mockFetch();
	const response = await onRequestPost({
		request: post(lead()),
		env: {},
		fetch: fetchImpl,
	});
	// onRequestPost uses the global fetch binding only when secrets exist.
	assert.equal(response.status, 200);
	const payload = await response.json();
	assert.equal(payload.zoho, "skipped");
	assert.equal(payload.cockpit, "skipped");
	assert.equal(calls.length, 0);
});

test("each cockpit message gets its own id", async () => {
	const { calls, fetchImpl } = mockFetch();
	await submit(lead(), SECRETS, fetchImpl);
	await submit(lead({ email: "ada2@example.com" }), SECRETS, fetchImpl);
	const ids = calls
		.filter((call) => call.url === COCKPIT_URL)
		.map((call) => JSON.parse(call.init.body).messages[0].id);
	assert.equal(ids.length, 2);
	assert.notEqual(ids[0], ids[1]);
});

test("every quote page inlines the same submit script", () => {
	const source = readFileSync(new URL("../quote-form.js", import.meta.url), "utf8").trim();
	const pages = readdirSync(new URL("..", import.meta.url))
		.filter((name) => name.endsWith(".html"))
		.filter((name) => readFileSync(new URL(`../${name}`, import.meta.url), "utf8").includes('class="quote form-card"'));
	assert.ok(pages.length >= 13);
	for (const name of pages) {
		const html = readFileSync(new URL(`../${name}`, import.meta.url), "utf8");
		assert.equal(html.includes(source), true, name);
		assert.equal(html.includes("formsubmit.co/ajax/info@moxand.com"), true, name);
		assert.equal(html.includes('"/api/quote"'), true, name);
	}
});

test("the browser script keeps FormSubmit in charge of the visitor message", async () => {
	const source = readFileSync(new URL("../quote-form.js", import.meta.url), "utf8");
	const result = await runFormScript(source, {
		fields: [
			{ name: "name", value: "Ada Lovelace" },
			{ name: "phone", value: "571-555-0100" },
			{ name: "email", value: "" },
			{ name: "needs", value: "Camera monitoring" },
			{ name: "needs", value: "Virtual guard" },
			{ name: "_honey", value: "" },
		],
		subject: "New guard quote - MOXAND",
		pathname: "/quote.html",
		api: () => new Promise(() => {}),
		mail: async () => ({ ok: true, json: async () => ({ success: "true" }) }),
	});
	assert.equal(result.ok.classList.contains("show"), true);
	assert.equal(result.err.classList.contains("show"), false);
	assert.equal(result.button.disabled, false);
	assert.equal(result.button.textContent, "Get My Quote");
	assert.equal(result.calls.length, 2);
	const api = result.calls.find((call) => call.url === "/api/quote");
	const mail = result.calls.find((call) => call.url.startsWith("https://formsubmit.co/"));
	assert.equal(api.init.keepalive, true);
	const apiBody = JSON.parse(api.init.body);
	const mailBody = JSON.parse(mail.init.body);
	assert.equal(apiBody.page, "/quote.html");
	assert.equal(mailBody.page, undefined);
	assert.equal(mailBody._subject, "New guard quote - MOXAND");
	assert.equal(mailBody._template, "table");
	assert.equal(mailBody.needs, "Camera monitoring, Virtual guard");
	assert.equal(mailBody.email, undefined);
	assert.equal(result.gtagEvents[0].form, "New guard quote - MOXAND");
	assert.equal(result.form.resetCalled, true);
	assert.equal(result.gtagEvents[0].command, "event");
	assert.equal(result.gtagEvents[0].eventName, "generate_lead");
	assert.equal(result.gtagEvents[0].form, "New guard quote - MOXAND");
});

test("a failed quote endpoint still shows success when FormSubmit accepts", async () => {
	const source = readFileSync(new URL("../quote-form.js", import.meta.url), "utf8");
	const result = await runFormScript(source, {
		fields: [{ name: "name", value: "Ada" }, { name: "phone", value: "571-555-0100" }],
		subject: "New guard quote - MOXAND",
		api: async () => { throw new Error("down"); },
		mail: async () => ({ ok: true, json: async () => ({}) }),
	});
	assert.equal(result.ok.classList.contains("show"), true);
	assert.equal(result.err.classList.contains("show"), false);
});

test("a failed FormSubmit still shows the error and still calls the quote endpoint", async () => {
	const source = readFileSync(new URL("../quote-form.js", import.meta.url), "utf8");
	let apiCalled = false;
	const result = await runFormScript(source, {
		fields: [{ name: "name", value: "Ada" }, { name: "phone", value: "571-555-0100" }],
		subject: "New remote surveillance request - MOXAND",
		api: async () => {
			apiCalled = true;
			return { ok: true, json: async () => ({ ok: true }) };
		},
		mail: async () => ({ ok: false, json: async () => ({}) }),
	});
	assert.equal(apiCalled, true);
	assert.equal(result.ok.classList.contains("show"), false);
	assert.equal(result.err.classList.contains("show"), true);
	assert.equal(result.form.resetCalled, false);
});

test("an invalid form does not send either request", async () => {
	const source = readFileSync(new URL("../quote-form.js", import.meta.url), "utf8");
	const result = await runFormScript(source, {
		fields: [],
		valid: false,
		subject: "New guard quote - MOXAND",
		api: async () => ({ ok: true, json: async () => ({}) }),
		mail: async () => ({ ok: true, json: async () => ({}) }),
	});
	assert.equal(result.calls.length, 0);
	assert.equal(result.form.reported, true);
	assert.equal(result.button.disabled, false);
});

function runFormScript(source, options) {
	class ClassList {
		constructor() { this.values = new Set(); }
		add(name) { this.values.add(name); }
		remove(name) { this.values.delete(name); }
		contains(name) { return this.values.has(name); }
	}
	const button = { disabled: false, textContent: "Get My Quote" };
	const ok = { classList: new ClassList() };
	const err = { classList: new ClassList() };
	const form = {
		getAttribute(name) { return name === "data-subject" ? options.subject : null; },
		checkValidity() { return options.valid !== false; },
		reportValidity() { form.reported = true; },
		reset() { form.resetCalled = true; },
		querySelector(selector) {
			if (selector === "button[type=submit]") return button;
			if (selector === ".form-msg:not(.error)") return ok;
			if (selector === ".form-msg.error") return err;
			return null;
		},
		addEventListener(type, fn) { form.listeners[type] = fn; },
		entries: options.fields,
		listeners: {},
		reported: false,
		resetCalled: false,
	};
	const calls = [];
	const gtagEvents = [];
	function FormData(target) { this.target = target; }
	FormData.prototype.forEach = function forEach(callback) {
		for (const field of this.target.entries) callback(field.value, field.name);
	};
	const context = {
		document: { querySelector() { return form; } },
		FormData,
		location: { pathname: options.pathname || "/quote.html" },
	window: { gtag(command, eventName, params) { gtagEvents.push({ command, eventName, ...(params || {}) }); } },
	gtag(command, eventName, params) { gtagEvents.push({ command, eventName, ...(params || {}) }); },
		fetch(url, init) {
			calls.push({ url, init });
			if (String(url).includes("formsubmit.co")) return Promise.resolve(options.mail());
			return Promise.resolve(options.api());
		},
	};
	vm.runInNewContext(source, context, { filename: "quote-form.js" });
	form.listeners.submit({ preventDefault() {} });
	return (async () => {
		for (let i = 0; i < 20; i++) await Promise.resolve();
		return { form, button, ok, err, calls, gtagEvents };
	})();
}

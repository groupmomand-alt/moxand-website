// Quote intake for the marketing site.
// The browser still emails FormSubmit. This function adds Zoho CRM and Owner Cockpit.
// Missing secrets skip that step. They never fail the request.

const ZOHO_URL = "https://crm.zoho.com/crm/WebToLeadForm";
const COCKPIT_URL = "https://owner-cockpit.groupmomand.workers.dev/api/data";
const MAX_BODY_BYTES = 20_000;
const MAX_COCKPIT_TEXT = 2000;
const COCKPIT_FORBIDDEN = ["leads", "decisions", "replaceDecisions"];

const FIELD_LIMITS = {
	name: 120,
	email: 100,
	phone: 40,
	company: 100,
	business: 100,
	service: 80,
	message: 4000,
	zip: 12,
	date_needed: 20,
	has_cameras: 40,
	needs: 300,
	position: 120,
	dcjs_licensed: 40,
	dcjs_expiry: 20,
	start_date: 20,
	_subject: 120,
	page: 200,
	_template: 20,
	_honey: 200,
};

export function onRequestPost(context) {
	return handleQuote(context.request, context.env, { fetch });
}

export function onRequestGet() {
	return json({ ok: false, error: "method not allowed" }, 405);
}

export async function handleQuote(request, env, deps = {}) {
	const fetchImpl = deps.fetch || fetch;
	const log = deps.log || ((entry) => console.log(JSON.stringify(entry)));
	const secrets = readSecrets(env);

	let raw;
	try {
		raw = await readLimited(request, MAX_BODY_BYTES);
	} catch (error) {
		log({ event: "quote", result: "rejected", reason: "read_failed" });
		return json({ ok: false, error: "invalid request" }, 400);
	}
	if (raw.error === "too_large") {
		log({ event: "quote", result: "rejected", reason: "too_large" });
		return json({ ok: false, error: "request is too large" }, 413);
	}

	const contentType = request.headers.get("content-type") || "";
	if (contentType.split(";")[0].trim().toLowerCase() !== "application/json") {
		log({ event: "quote", result: "rejected", reason: "content_type" });
		return json({ ok: false, error: "unsupported content type" }, 415);
	}

	let data;
	try {
		data = JSON.parse(raw.text || "");
	} catch {
		log({ event: "quote", result: "rejected", reason: "json" });
		return json({ ok: false, error: "invalid json" }, 400);
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) {
		log({ event: "quote", result: "rejected", reason: "shape" });
		return json({ ok: false, error: "invalid json" }, 400);
	}

	if (honeypotTripped(data) || linkStuffing(data)) {
		log({ event: "quote", result: "dropped" });
		return json({ ok: true, zoho: "skipped", cockpit: "skipped" }, 200);
	}

	const parsed = parseLead(data);
	if (!parsed.ok) {
		log({ event: "quote", result: "rejected", reason: parsed.reason });
		return json({ ok: false, error: parsed.error }, parsed.status);
	}

	const zohoPromise = secrets.zoho
		? sendZoho(secrets, parsed.lead, fetchImpl).then(
				() => "sent",
				(error) => {
					log({ event: "quote", step: "zoho", result: "failed", reason: errorName(error) });
					return "failed";
				},
			)
		: Promise.resolve("skipped");

	const cockpitPromise = secrets.cockpit
		? sendCockpit(secrets, parsed.lead, fetchImpl).then(
				() => "sent",
				(error) => {
					log({ event: "quote", step: "cockpit", result: "failed", reason: errorName(error) });
					return "failed";
				},
			)
		: Promise.resolve("skipped");

	const [zoho, cockpit] = await Promise.all([zohoPromise, cockpitPromise]);
	log({
		event: "quote",
		result: "accepted",
		zoho,
		cockpit,
		hasEmail: Boolean(parsed.lead.email),
		hasPhone: Boolean(parsed.lead.phone),
	});
	return json({ ok: true, zoho, cockpit }, 200);
}

function readSecrets(env) {
	const xnQsjsdp = secret(env, "ZOHO_W2L_XNQSJSDP");
	const xmIwtLD = secret(env, "ZOHO_W2L_XMIWTLD");
	const actionType = secret(env, "ZOHO_W2L_ACTIONTYPE");
	const cockpitKey = secret(env, "COCKPIT_PUSH_KEY");
	return {
		xnQsjsdp,
		xmIwtLD,
		actionType,
		cockpitKey,
		zoho: Boolean(xnQsjsdp && xmIwtLD && actionType),
		cockpit: Boolean(cockpitKey),
	};
}

function secret(env, name) {
	const value = env?.[name];
	if (typeof value !== "string") return "";
	return value.trim();
}

function honeypotTripped(data) {
	const honey = data._honey;
	if (typeof honey === "string") return honey.trim() !== "";
	return honey != null;
}

function linkStuffing(data) {
	const message = typeof data.message === "string" ? data.message : "";
	const name = typeof data.name === "string" ? data.name : "";
	const count = (message.match(/https?:\/\//gi) || []).length + (name.match(/https?:\/\//gi) || []).length;
	return count > 5;
}

function parseLead(data) {
	const keys = Object.keys(data);
	if (keys.length > 40) return fail(400, "too_many_fields", "invalid request");

	for (const key of keys) {
		const value = data[key];
		if (Object.prototype.hasOwnProperty.call(FIELD_LIMITS, key)) continue;
		if (value == null) continue;
		if (typeof value !== "string" || value.length > 500) {
			return fail(400, "unexpected_field", "invalid request");
		}
	}

	const fields = {};
	for (const [key, max] of Object.entries(FIELD_LIMITS)) {
		if (data[key] == null || data[key] === "") {
			fields[key] = "";
			continue;
		}
		const read = key === "message" ? readMessage(data[key], max) : readLine(data[key], max);
		if (read.error) return fail(400, `${key}_${read.error}`, fieldError(key, read.error));
		fields[key] = read.value;
	}

	let email = fields.email;
	let phone = fields.phone;
	if (email && !isEmail(email)) email = "";
	if (phone && !isPhone(phone)) phone = "";
	if (!email && !phone) {
		return fail(400, "contact_required", "email or phone is required");
	}

	const company = fields.company || fields.business;
	return {
		ok: true,
		lead: {
			name: fields.name,
			email,
			phone,
			company,
			service: fields.service,
			message: fields.message,
			zip: fields.zip,
			dateNeeded: fields.date_needed,
			hasCameras: fields.has_cameras,
			needs: fields.needs,
			position: fields.position,
			dcjsLicensed: fields.dcjs_licensed,
			dcjsExpiry: fields.dcjs_expiry,
			startDate: fields.start_date,
			subject: fields._subject,
			page: fields.page,
		},
	};
}

function fail(status, reason, error) {
	return { ok: false, status, reason, error };
}

function fieldError(key, code) {
	if (code === "too_long") return `${key.replace(/^_/, "")} is too long`;
	return "invalid request";
}

function readLine(value, max) {
	if (typeof value !== "string") return { error: "invalid" };
	const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
	if (cleaned.length > max) return { error: "too_long" };
	return { value: cleaned };
}

function readMessage(value, max) {
	if (typeof value !== "string") return { error: "invalid" };
	const cleaned = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
	if (cleaned.length > max) return { error: "too_long" };
	return { value: cleaned };
}

function isEmail(value) {
	return value.length <= 100 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isPhone(value) {
	const digits = (value.match(/\d/g) || []).length;
	return digits >= 7 && digits <= 20 && value.length <= 40;
}

async function sendZoho(secrets, lead, fetchImpl) {
	const params = new URLSearchParams();
	params.set("xnQsjsdp", secrets.xnQsjsdp);
	params.set("xmIwtLD", secrets.xmIwtLD);
	params.set("actionType", secrets.actionType);
	params.set("Last Name", (lead.name || lead.email || lead.phone || "Website visitor").slice(0, 80));
	params.set("Company", (lead.company || "Not provided").slice(0, 100));
	if (lead.email) params.set("Email", lead.email.slice(0, 100));
	if (lead.phone) params.set("Phone", lead.phone.slice(0, 30));
	params.set("Lead Source", "Website");
	params.set("Description", buildDescription(lead).slice(0, 30000));

	const timeout = withTimeout(10000);
	try {
		const response = await fetchImpl(ZOHO_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
				Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
				Referer: "https://moxand.com/quote.html",
			},
			body: params.toString(),
			redirect: "manual",
			signal: timeout.signal,
		});
		await response.body?.cancel();
		if (response.status < 200 || response.status >= 400) {
			throw new Error(`status_${response.status}`);
		}
	} finally {
		timeout.clear();
	}
}

async function sendCockpit(secrets, lead, fetchImpl) {
	const message = {
		id: messageId(),
		role: "assistant",
		text: buildCockpitText(lead),
	};
	const body = cockpitBody(message);
	const timeout = withTimeout(10000);
	try {
		const response = await fetchImpl(COCKPIT_URL, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${secrets.cockpitKey}`,
			},
			body: JSON.stringify(body),
			signal: timeout.signal,
		});
		await response.body?.cancel();
		if (response.status < 200 || response.status >= 300) {
			throw new Error(`status_${response.status}`);
		}
	} finally {
		timeout.clear();
	}
}

function cockpitBody(message) {
	const body = { messages: [message] };
	const keys = Object.keys(body);
	if (keys.length !== 1 || keys[0] !== "messages" || !Array.isArray(body.messages) || body.messages.length !== 1) {
		throw new Error("refusing cockpit payload");
	}
	for (const forbidden of COCKPIT_FORBIDDEN) {
		if (Object.prototype.hasOwnProperty.call(body, forbidden)) throw new Error("refusing cockpit payload");
	}
	const msgKeys = Object.keys(body.messages[0]);
	if (msgKeys.length !== 3 || msgKeys.some((key) => key !== "id" && key !== "role" && key !== "text")) {
		throw new Error("refusing cockpit payload");
	}
	if (msgKeys.some((key) => key.includes("_")) || keys.some((key) => key.includes("_"))) {
		throw new Error("refusing cockpit payload");
	}
	if (body.messages[0].role !== "assistant" || body.messages[0].text.length > MAX_COCKPIT_TEXT) {
		throw new Error("refusing cockpit payload");
	}
	if (!body.messages[0].id.startsWith("moxand-web-")) throw new Error("refusing cockpit payload");
	return body;
}

function buildDescription(lead) {
	const lines = [];
	if (lead.subject) lines.push(`Subject: ${lead.subject}`);
	if (lead.page) lines.push(`Page: ${lead.page}`);
	if (lead.service) lines.push(`Service: ${lead.service}`);
	if (lead.position) lines.push(`Position: ${lead.position}`);
	if (lead.zip) lines.push(`ZIP: ${lead.zip}`);
	if (lead.dateNeeded) lines.push(`Date needed: ${lead.dateNeeded}`);
	if (lead.startDate) lines.push(`Start date: ${lead.startDate}`);
	if (lead.hasCameras) lines.push(`Has cameras: ${lead.hasCameras}`);
	if (lead.needs) lines.push(`Needs: ${lead.needs}`);
	if (lead.dcjsLicensed) lines.push(`DCJS license: ${lead.dcjsLicensed}`);
	if (lead.dcjsExpiry) lines.push(`DCJS expiry: ${lead.dcjsExpiry}`);
	if (lead.message) {
		if (lines.length) lines.push("");
		lines.push(lead.message);
	}
	return lines.join("\n");
}

function buildCockpitText(lead) {
	const who = [lead.name, lead.email, lead.phone].filter(Boolean).join(" ") || "Unknown";
	const company = lead.company || "Not provided";
	const service = lead.service || lead.position || inferredService(lead.subject) || "Not provided";
	const extra = [];
	if (lead.zip) extra.push(`ZIP ${lead.zip}`);
	if (lead.dateNeeded) extra.push(`Date needed ${lead.dateNeeded}`);
	if (lead.startDate) extra.push(`Start date ${lead.startDate}`);
	if (lead.hasCameras) extra.push(`Cameras: ${lead.hasCameras}`);
	if (lead.needs) extra.push(`Needs: ${lead.needs}`);
	if (lead.dcjsLicensed) extra.push(`DCJS license: ${lead.dcjsLicensed}`);
	if (lead.page) extra.push(`Page: ${lead.page}`);
	if (lead.message) extra.push(lead.message.replace(/\s+/g, " ").trim());
	let text = `MOXAND website lead: ${who}. Company: ${company}. Service: ${service}.`;
	if (extra.length) text += ` ${extra.join(". ")}`;
	text = text.replace(/\s+/g, " ").trim();
	if (text.length > MAX_COCKPIT_TEXT) text = `${text.slice(0, MAX_COCKPIT_TEXT - 3)}...`;
	return text;
}

function inferredService(subject) {
	const value = subject || "";
	if (/remote surveillance/i.test(value)) return "Remote surveillance";
	if (/job application/i.test(value)) return "Job application";
	return "";
}

function messageId() {
	return `moxand-web-${Date.now().toString(36)}-${crypto.randomUUID()}`;
}

function withTimeout(ms) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), ms);
	return {
		signal: controller.signal,
		clear() {
			clearTimeout(timer);
		},
	};
}

async function readLimited(request, limit) {
	const declared = request.headers.get("content-length");
	if (declared && Number(declared) > limit) return { error: "too_large" };
	if (!request.body) return { text: "" };
	const reader = request.body.getReader();
	const chunks = [];
	let total = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		total += value.byteLength;
		if (total > limit) {
			await reader.cancel();
			return { error: "too_large" };
		}
		chunks.push(value);
	}
	const buf = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		buf.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return { text: new TextDecoder().decode(buf) };
}

function errorName(error) {
	if (error && typeof error.name === "string" && error.name) return error.name;
	return "Error";
}

function json(body, status) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json; charset=utf-8",
			"Cache-Control": "no-store",
		},
	});
}

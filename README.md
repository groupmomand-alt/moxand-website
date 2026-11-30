# MOXAND Security Services – website

Static site for moxand.com (no build step). Hosted on Cloudflare Pages.
- Project: `moxand-website`
- Production branch: `main`
- Domains: `moxand.com`, `www.moxand.com`
- Build command: none
- Output directory: / (root)

`wrangler.jsonc` is only there so the companion Workers build can run `npx wrangler preview`. The live site and `/api/quote` are the Pages project.

Quote forms (`form.quote`) still email [FormSubmit](https://formsubmit.co) at `info@moxand.com`. That request decides the success and error message the visitor sees. The same submission is also sent to the Pages Function at `/api/quote`, which creates a Zoho CRM lead and posts an alert to Owner Cockpit. If `/api/quote` is down, or its secrets are missing, the visitor still gets the FormSubmit result.

`quote-form.js` is the submit script. It is copied into each quote page, so the email still sends if that file is not requested. `node --test` checks the copies match.

The careers application uses the same form script, so it is delivered the same way. The cockpit line uses the job title as the service, and the Zoho description includes `New job application - MOXAND`.

## Secrets

Set these on the Pages project (`moxand-website` → Settings → Variables and Secrets → Add → Encrypt → Save). Add each one for **Production** and, if you want preview deployments to deliver leads, for **Preview** as well. Then redeploy. The function reads them from `env` at runtime. Do not put the values in git.

| Name | Purpose |
| --- | --- |
| `ZOHO_W2L_XNQSJSDP` | Zoho webform hidden field `xnQsjsdp` |
| `ZOHO_W2L_XMIWTLD` | Zoho webform hidden field `xmIwtLD` |
| `ZOHO_W2L_ACTIONTYPE` | Zoho webform hidden field `actionType` (often `TGVhZHM=`) |
| `COCKPIT_PUSH_KEY` | Raw Owner Cockpit token. The function sends it as `Authorization: Bearer <token>`. Do not include the word Bearer in the value. |

Copy the three Zoho values from the HTML of a Zoho CRM Web-to-Lead form (Setup → Webforms). The form should include Last Name, Company, Email, Phone, Lead Source, and Description. Lead Source must allow `Website`. If any of the three Zoho values is missing, the lead step is skipped. If `COCKPIT_PUSH_KEY` is missing, the dashboard step is skipped. Neither case returns an error to the visitor.

The function maps the quote like this:

- Name → Zoho Last Name (the full name; empty names fall back to the email, phone, or `Website visitor`)
- Company, or the remote-surveillance “Business name” field → Zoho Company (`Not provided` when the visitor leaves it blank, so a required Company field still submits)
- Email and phone, when they are present and usable
- Service, site details (ZIP, dates, cameras, needs), and the message → Zoho Description
- Lead Source → `Website`

Owner Cockpit receives only a `messages` array. The body never includes `leads`, `decisions`, or `replaceDecisions`.

## Try the preview without emailing anyone

Open the Cloudflare Pages preview deployment for this branch. Its host looks like `https://<hash>.moxand-website.pages.dev` (Workers & Pages → `moxand-website` → Deployments).

Post straight to the function. This does not go through FormSubmit, so it does not email `info@moxand.com`.

```bash
curl -sS -X POST "https://<preview-host>/api/quote" \
  -H "content-type: application/json" \
  -d '{"name":"Preview Test","phone":"571-555-0100","zip":"22182","service":"Security guards","message":"Preview endpoint test. Please ignore."}'
```

With the secrets unset, the response is:

```json
{"ok":true,"zoho":"skipped","cockpit":"skipped"}
```

After the four secrets are saved on the Preview environment and the preview is redeployed, the same curl creates a real Zoho lead and a real Owner Cockpit message. Use an obvious test name. A normal submit on the preview website also emails `info@moxand.com` through FormSubmit; use the curl above when you do not want that email.

Local checks (no network calls to Zoho, Cockpit, or FormSubmit):

```bash
node --test test/quote.test.mjs
```

`zoho` and `cockpit` in the JSON are each `sent`, `skipped`, or `failed`. A `failed` step is logged and does not change the visitor’s success message.

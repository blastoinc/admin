# Blasto signup API v1

Set ADMIN_API_URL or BLASTO_ADMIN_URL in the calling service to the Admin origin (default https://admin.blasto.dev). Append the paths below. All listed signup routes also accept /api/ in place of /api/v1/. Send application/json. Optional fields have a trailing ? in the shape notation below. Dates are ISO UTC strings.

GET /api/capabilities includes invite_codes, waitlist and invite_only_signup as true and lists all three names in capabilities.

Success is HTTP 200 with {"ok":true,"api_version":"1","data":{...}}. The following responses show only data. Errors use {"ok":false,"api_version":"1","error":"INVITE_INVALID","message":"Invalid invite code.","locale":"en"}. Branch on error, never on localized message.

## Caller requirements

* Call `invites/redeem` only from a trusted backend. Set `wrangler secret put BLASTO_INVITE_SERVICE_SECRET` on Admin and provision the same value in each calling backend. Send `X-Blasto-Service-Secret: <secret>` or `Authorization: Bearer <secret>`. Never expose the secret to client code or forward browser Origin or Sec-Fetch-Mode headers. Redemption has no CORS, including OPTIONS. Missing configuration gives 503 INVITE_SERVICE_UNAVAILABLE. Missing or invalid credentials and browser requests give 401 INVITE_SERVICE_UNAUTHORIZED. Require successful redemption before granting access.
* Only `waitlist` and ordinary `invites/validate` support signup CORS. POST and OPTIONS echo an exact Origin from https://blasto.dev, https://www.blasto.dev or comma-separated ALLOWED_ORIGINS with Vary: Origin. Other or absent origins get no Access-Control-Allow-Origin. OPTIONS returns 204. Website and Pulse server proxies can omit Origin.
* Fixed windows in AdminDO allow 10 waitlist attempts per IP and 5 per normalized email per hour. Validation allows 30 per IP per 10 minutes and authenticated redemption allows 60 per IP per 10 minutes. IP comes from CF-Connecting-IP or a shared unknown bucket. On 429 RATE_LIMITED, wait the Retry-After seconds before trying again.
* Custom invite codes must contain 6 to 64 characters after trimming and uppercasing and match `^[A-Z0-9][A-Z0-9_-]*$` or creation returns 400. Generated codes retain the BLASTO-XXXX-XXXX format.
* Waitlist submissions trim and lowercase email, update pending requests and return `{request:{id,status}}` in data. Only the first submission per email triggers an operator alert, even after approval or archival. Deleting an entry clears the alert marker for that email.

## Blasto Cloud

[Managed workspaces](CLOUD.md) use the same invitation controls. The website checks the invitation and reserves the approved price and label before taking payment. The website redeems a trial before queuing setup or redeems a paid signup at verified payment. A private trial conversion changes the existing workspace in place. No second signup or invite is issued. Closing the pilot stops new reservations. Keep receipt, payment, existing sign-in and provisioning service secrets in place.

The website sends `X-Blasto-Cloud-Owner` with its opaque owner reference to the same Admin for both validation and redemption. Both requests require the invite service secret and reject browser headers. Redemption also supplies the exact reserved `tenant_id` and normalized owner email. Admin records the invite ID on that workspace in the transaction that consumes the use. After a lost reply, retry the same order. Its recorded redemption succeeds even at the use limit. A different order cannot reuse the claim. Expired reservations and expired or revoked codes remain ineligible.

## Signup endpoints

* POST /api/v1/invites/validate {code} returns {valid:true,invite:Summary}. Validation reserves nothing.
* POST /api/v1/invites/redeem {code,email?,username?,product?,tenant_id?} returns {redeemed:true,invite:Summary} after consuming one use. Require successful redemption before granting signup. Each successful ordinary call counts, including retries. The managed exception above requires a recorded claim.
* Summary = {id,code,max_uses,uses_count,remaining_uses,expires_at}. Counts are integers. Expiry may be null. Codes are trimmed and uppercased.
* Missing or blank code gives 400 INVITE_REQUIRED. Unknown code gives 404 INVITE_INVALID. Unusable codes give 410 INVITE_REVOKED, INVITE_EXPIRED or INVITE_EXHAUSTED.
* POST /api/v1/waitlist {name,email,company?,use_case?,language?,source?} returns {request:{id,status:"pending"}}. Use nonempty name and valid email. Pending submissions update by lowercase email. Language normalizes to en or es.

The [signup interface](../spec/signup.blastospec) is the BlastoSpec v5 contract for clients. The [full Admin specification](../spec/service.blastospec) includes the operator routes and deployment settings. To check the signup interface from a directory containing the sibling repositories, run the following command.

```sh
node blasto/spec/contracts.mjs check admin/spec/signup.blastospec core/spec/service.blastospec vibe/spec/service.blastospec --strict-all
```

## Owner session

Use same-origin blasto_session. Missing session gives 401 Sign in required. Malformed fields give 400 with the v1 validation error string. Conflicting codes give 409 INVITE_EXISTS. Unknown request IDs give 404 Not found.

* GET /api/v1/admin/invites with optional ?page=&page_size=&limit= returns {invites:Invite[],pagination:{page,page_size,total,total_pages,has_prev,has_next}}. Page is 1-indexed and defaults to 1. page_size defaults to 25 and accepts 1 to 100. limit is an alias for page_size. Invalid values return 400. Invites stay newest first.
* POST /api/v1/admin/invites {code?,max_uses?,expires_at?,expires_in_days?,note?,waitlist_id?,email?} returns {invite:Invite,email_sent:boolean,email_error?}. Defaults are generated code, one use and no expiry. Choose one expiry field. Days are integers 1 to 36500, maximum uses 1 to 10000000. When email is present, Admin sends the invite code to that address. Delivery failure does not undo creation.
* PATCH /api/v1/admin/invites/:id {max_uses?,expires_at?,expires_in_days?,note?} returns {invite:Invite}. Null expires_at clears expiry. Maximum uses cannot fall below existing usage.
* POST /api/v1/admin/invites/:id/revoke {} and DELETE /api/v1/admin/invites/:id both revoke and return {invite:Invite}.
* Invite = {id,code,max_uses,uses_count,expires_at,revoked_at?,note,email?,waitlist_id?,created_at,redemptions:[{redeemed_at,email?,username?,product?,tenant_id?}]}.
* GET /api/v1/admin/waitlist with optional ?status=pending returns {requests:Entry[]} newest first.
* POST /api/v1/admin/waitlist/:id/approve {max_uses?,expires_in_days?} returns {request:Entry,invite:Invite,email_sent:boolean,email_error?}. Repeated approval reuses the linked invite and sends the code again. The email uses request.language. Delivery failure does not undo approval.
* PATCH /api/v1/admin/waitlist/:id {status?,note?} returns {request:Entry}. Status is pending, approved, declined or archived. Only the approve action generates an invite. A second pending entry for an email gives 409 Invalid input.
* DELETE /api/v1/admin/waitlist/:id returns {deleted:true}. Revoke any issued invite separately.
* Entry = {id,name,email,company,use_case,language,source,status,created_at,updated_at,note?,invite_id?,invite_code?}.

Admin uses WAITLIST_ALERT_EMAIL (default hello@blasto.dev), EMAIL binding and verified EMAIL_FROM. ADMIN_PUBLIC_URL sets the email footer. Missing delivery configuration or send failure leaves an owner outbox entry. Waitlist alerts stay asynchronous. Invite emails wait for delivery and report email_sent.

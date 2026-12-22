# Blasto signup API v1

Set ADMIN_API_URL or BLASTO_ADMIN_URL in the calling service to the Admin origin (default https://admin.blasto.dev). Append the paths below. All listed signup routes also accept /api/ in place of /api/v1/. Send application/json. Optional fields have a trailing ? in the shape notation below. Dates are ISO UTC strings.

GET /api/capabilities includes invite_codes, waitlist and invite_only_signup as true and lists all three names in capabilities.

Success is HTTP 200 with {"ok":true,"api_version":"1","data":{...}}. The following responses show only data. Errors use {"ok":false,"api_version":"1","error":"INVITE_INVALID","message":"Invalid invite code.","locale":"en"}. Branch on error, never on localized message.

## Public

POST and OPTIONS allow origin * and Content-Type without credentials. OPTIONS returns 204.

* POST /api/v1/invites/validate {code} returns {valid:true,invite:Summary}. Validation reserves nothing.
* POST /api/v1/invites/redeem {code,email?,username?,product?,tenant_id?} returns {redeemed:true,invite:Summary} after consuming one use. Require successful redemption before granting signup. Each successful call counts, including retries.
* Summary = {id,code,max_uses,uses_count,remaining_uses,expires_at}. Counts are integers. Expiry may be null. Codes are trimmed and uppercased.
* Missing or blank code gives 400 INVITE_REQUIRED. Unknown code gives 404 INVITE_INVALID. Unusable codes give 410 INVITE_REVOKED, INVITE_EXPIRED or INVITE_EXHAUSTED.
* POST /api/v1/waitlist {name,email,company?,use_case?,language?,source?} returns {request:{id,status:"pending"}}. Use nonempty name and valid email. Pending submissions update by lowercase email. Language normalizes to en or es. Each submission triggers an operator alert.

## Owner session

Use same-origin blasto_session. Missing session gives 401 Sign in required. Malformed fields give 400 with the v1 validation error string. Conflicting codes give 409 INVITE_EXISTS. Unknown request IDs give 404 Not found.

* GET /api/v1/admin/invites returns {invites:Invite[]}.
* POST /api/v1/admin/invites {code?,max_uses?,expires_at?,expires_in_days?,note?,waitlist_id?} returns {invite:Invite}. Defaults are generated code, one use and no expiry. Choose one expiry field. Days are integers 1 to 36500, maximum uses 1 to 10000000.
* PATCH /api/v1/admin/invites/:id {max_uses?,expires_at?,expires_in_days?,note?} returns {invite:Invite}. Null expires_at clears expiry. Maximum uses cannot fall below existing usage.
* POST /api/v1/admin/invites/:id/revoke {} and DELETE /api/v1/admin/invites/:id both revoke and return {invite:Invite}.
* Invite = {id,code,max_uses,uses_count,expires_at,revoked_at?,note,waitlist_id?,created_at,redemptions:[{redeemed_at,email?,username?,product?,tenant_id?}]}.
* GET /api/v1/admin/waitlist with optional ?status=pending returns {requests:Entry[]} newest first.
* POST /api/v1/admin/waitlist/:id/approve {max_uses?,expires_in_days?} returns {request:Entry,invite:Invite}. Repeated approval reuses the linked invite. Share the code manually.
* PATCH /api/v1/admin/waitlist/:id {status?,note?} returns {request:Entry}. Status is pending, approved, declined or archived. Only the approve action generates an invite. A second pending entry for an email gives 409 Invalid input.
* DELETE /api/v1/admin/waitlist/:id returns {deleted:true}. Revoke any issued invite separately.
* Entry = {id,name,email,company,use_case,language,source,status,created_at,updated_at,note?,invite_id?,invite_code?}.

Admin uses WAITLIST_ALERT_EMAIL (default hello@blasto.dev), EMAIL binding and verified EMAIL_FROM. ADMIN_PUBLIC_URL sets the email footer. Missing delivery configuration or send failure leaves an owner outbox entry. Delivery is asynchronous.

---
title: Errors and limits
nav: Errors and limits
description: One shape for every error, a code your program can read, a message a person can, and the limits that apply to each kind of call.
group: Build
order: 7
---

## The shape of an error

Every error is JSON in one shape:

```json title="Response · 400"
{
  "error": {
    "code": "idempotency_key_required",
    "message": "Send an Idempotency-Key header so a retried request returns the same ticket.",
    "details": null
  }
}
```

Decide on `code`; show `message`. `details` is there for some codes, such as a list of `{ "path", "message" }` for each field that is not valid.

## Status codes

| Status | Meaning |
|---|---|
| `400` | The request is not valid. `details` lists each field and why. |
| `401` | The key, token or session is missing, wrong or revoked. |
| `402` | `plan_required`: the workspace has no plan. Everything can be read; nothing can be changed. |
| `403` | Not allowed: the role does not permit it (`permission_required`), the workspace is suspended (`workspace_suspended`), or a request came from another site (`forbidden_origin`). |
| `404` | It does not exist, **or you may not see it**. The two are deliberately the same answer. |
| `409` | A conflict, such as a request already closed, or an `Idempotency-Key` whose first call has not finished. Try again shortly. |
| `422` | Understood but refused: an undeclared context field, a wrong value type, or a reused `Idempotency-Key` with a different body. |
| `429` | `rate_limited`: too many requests. Wait and try again. |

The agent API's codes are listed in full in [Errors](/docs/reference/agent-api/errors).

## Rate limits

Limits are counted per minute, for each address calls come from.

| What | Limit |
|---|---|
| Creating requests (`POST /v1/tickets`) | 120 a minute |
| Alerts and events (`POST /v1/app-events`) | 300 a minute |
| Signing in | 10 attempts a minute |
| File uploads | 30 a minute |
| AI drafts and summaries | 30 a minute |
| Everything else | 600 a minute |

A `429` is safe to retry after a short wait. With an `Idempotency-Key`, retrying a request that did go through returns the same request, never a second one.

## Size limits

| What | Limit |
|---|---|
| Subject | 300 characters |
| Body | 20,000 characters, plain text |
| A verified context value | 2,000 characters |
| A custom field value | 500 characters |
| An attachment | 10 MB; images, PDFs and plain text |
| A help center logo | 512 KB; PNG, JPEG or WebP |
| Invite a list | 2,000 people at a time |
| Employee import | 5,000 people at a time |
| Webhook addresses | 10 per workspace |

## Retrying well

- **Use an `Idempotency-Key`** on every `POST /v1/tickets`, made from something stable on your side (the order and the attempt), so a retry after a timeout never creates a second request.
- **Back off** on `429` and `5xx`: wait a second, then two, then four.
- **Do not retry** `400`, `401`, `403`, `404` or `422`. The same call will get the same answer; fix the call instead.

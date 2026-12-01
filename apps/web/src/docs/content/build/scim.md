---
title: Directory sync (SCIM)
nav: Directory sync (SCIM)
description: The SCIM 2.0 endpoints your identity provider calls to keep your team in step with your directory.
group: Build
order: 6
readme: Directory sync (SCIM)
---

Most companies never call these themselves: Okta and Microsoft Entra ID do, once an administrator has turned on directory sync. Setting it up is in [Inviting your team](/docs/run/inviting-your-team#directory-sync).

## Base address and token

```text title="Base address"
{{origin}}/v1/scim/v2
```

Send the token from **Settings → Directory sync** as `Authorization: Bearer <token>`. The token alone says which workspace a call is for; only its hash is stored. Making a new token stops the old one at once.

## Users

| Call | What it does |
|---|---|
| `POST /Users` | Adds someone as an agent, with the role single sign-on gives newcomers, if one is set. |
| `GET /Users?filter=userName eq "ada@acme.com"` | Finds someone by email. `externalId eq "…"` also works. |
| `GET /Users/:id` | Reads one person. |
| `PATCH /Users/:id` | Renames, or with `active: false` removes them: they are signed out at once and taken off their queues. `active: true` restores them. Both Okta's and Microsoft Entra's ways of writing a patch are read. |
| `PUT /Users/:id` | The same, by replacing the record. |
| `DELETE /Users/:id` | Removes them. What they wrote is kept. |

```json title="POST /Users"
{
  "schemas": ["urn:ietf:params:scim:schemas:core:2.0:User"],
  "userName": "ada@acme.com",
  "externalId": "00u1abcd",
  "name": { "givenName": "Ada", "familyName": "Brooks" },
  "active": true
}
```

## What it cannot do

Make an administrator, remove the workspace's last administrator, change an email address, or see anything of another workspace. Roles, desks and queues are still set in {{brand}}; there are no SCIM groups. Every change appears in the audit log as made by "directory sync".

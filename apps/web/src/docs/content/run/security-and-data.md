---
title: Security and data
nav: Security and data
description: Single sign-on, roles, an audit log nobody can edit, how long requests are kept, and getting all of your data out.
group: Run your workspace
order: 4
readme: Single sign-on | Roles and permissions | Audit log | Retention | Antivirus scanning | Site admin
---

## Single sign-on

Under **Settings → Single sign-on**, an administrator connects the workspace to its own identity provider, by **OpenID Connect** (Google Workspace, Microsoft Entra ID, Okta and others) or **SAML 2.0**.

### OpenID Connect

Give the issuer address, a client ID and secret, and the email domains whose people may sign in. Saving asks the provider to answer first, so a typo is caught straight away. The client secret is stored encrypted and never shown again.

### SAML 2.0

Give your provider this workspace's reply address and name:

| | |
|---|---|
| Reply address (ACS) | `{{origin}}/v1/staff/sso/saml/{{workspace}}/acs` |
| Name (entity ID) and metadata | `{{origin}}/v1/staff/sso/saml/{{workspace}}` |

Then paste back the provider's sign-in address, its own name and its signing certificate. The settings page shows when the certificate runs out, in red in its last thirty days.

### Signing in

People choose **Use single sign-on** on the sign-in page, or go to `{{origin}}/v1/staff/sso/start?workspace={{workspace}}`.

- Someone your provider vouches for who is not on the team yet is added as an agent when they first sign in, with the role the connection names, or turned away if you switch that off. Someone you removed stays removed.
- **Requiring it** stops agents using a password or an emailed link. Administrators still can, so a problem at the provider cannot lock you out of your own settings.

## Roles and permissions

What a person may do is a list of named permissions.

- **Administrator** holds all of them.
- **Agent** holds the everyday ones: work on requests, write articles, manage incidents and organizations, see reports.
- Under **Settings → Roles**, add **custom roles** and give them to people under **People**. A custom role holds exactly what is ticked: less than an agent (read-only), or more (an agent who also manages integrations, billing, data, or reads the audit log).

Everyone can read the requests, articles, incidents and organizations of the desks they work, whatever their role. Managing people and roles is for administrators only, so nobody can give themselves more than they were given. A changed role applies at once, and the desk hides what a role does not allow.

## Audit log

Under **Settings → Audit log**, an administrator reads who changed what, and when: sign-ins, people and roles, credentials, data exports and erasures, and every setting.

- Narrow it by period, kind of change and person, and **download it as CSV**. Downloading it is itself recorded.
- Nobody can edit it, not even {{brand}}'s own application: it can only add entries.

## Retention

Under **Settings → Retention**, choose how long **closed** requests are kept: always (the default), or from six months to seven years.

- Once a request has been closed and untouched for longer than that, its content is removed for good: messages, files, verified details, the original email and the subject. Its record and history stay, so reports stay correct.
- A customer whose every request has been removed is forgotten too.
- Open requests are never touched, however old.
- Before saving, the page says how many requests the period would remove. A new period **waits 24 hours** before removing anything, so a mistake can be put right.

## Exporting everything

**Settings → Your data** builds one zip of everything your workspace holds, as JSON files plus attached files (up to 200 MB of them; beyond that they are listed). It is kept for seven days, each download is recorded, and API keys, secrets and passwords are never in it.

## Files are scanned

Every uploaded file is scanned for viruses before anyone can download it. A file is released only when the scanner has said it is clean; while it waits, nothing can open it. An infected file is quarantined and its bytes deleted.

## Support access

If you ever need our help looking at something, an administrator turns on **Settings → Support access** for between one hour and three days, and can withdraw it at any moment. Our support staff then give a reason and get a **read-only** look of up to two hours, never past what you allowed. They cannot see private channels or confidential employee requests, and cannot change anything. Every look, with who and why, is shown on that page and in your audit log.

Without your permission, the people who run {{brand}} see your plan, your counts and your team's names, never a request, a customer or a note.

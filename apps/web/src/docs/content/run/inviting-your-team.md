---
title: Inviting your team
nav: Inviting your team
description: Invite one person, paste a list of hundreds straight from a spreadsheet, or let your identity provider keep the team in step for you.
group: Run your workspace
order: 1
readme: Built so far | Directory sync (SCIM)
---

Everything here is under **Settings → People**, for administrators.

## One person at a time

Invite a teammate by email as an **agent** or an **administrator**. They get a branded email with a button; it opens a page where they choose their name and, if they have no account yet, a password. You can **send the invitation again**, **withdraw** it, change a teammate's role later, and **remove** someone (they are signed out at once) or restore them.

## Invite a list

**Invite a list** brings in a whole team at once, up to 2,000 people at a time. Give it the list however you have it:

- paste cells from **Excel** or **Google Sheets**;
- choose a **CSV**, **TSV** or text file;
- type one person per line;
- paste addresses copied from an email's To line, such as `Ada Brooks <ada@company.com>; sam@company.com`.

```csv title="A list with every column"
email,name,role,queue
ada@company.com,Ada Brooks,agent,Billing
sam@company.com,Sam Okafor,admin,
kemi@company.com,Kemi Adeyemi,agent,Billing; Support
```

Columns are **email**, **name**, **role** and **queue**, in any order. Headings are recognised, and several queues go in one cell, separated by semicolons.

### Checked before anything is sent

As the list changes, every line is checked and the page says who will be invited, who is already on the team or already invited, and what needs fixing. Nothing is sent until you confirm.

### What each person gets

Each invitation can carry the person's **name**, filled in for them when they join, and their **queues**, which they are in the moment they accept.

Emails go out steadily, two a second, so a list of 500 takes about four minutes and is not mistaken for a flood. **Send again to everyone** gives everyone still waiting a fresh link.

## Directory sync

If your company uses **Okta** or **Microsoft Entra ID**, let your identity provider keep the team in step instead.

1. Under **Settings → Directory sync**, turn it on. A token is shown once.
2. In your identity provider, add a SCIM app with that token and the address `{{origin}}/v1/scim/v2`.
3. Assign people to it there.

From then on:

| In your directory | In {{brand}} |
|---|---|
| Someone is assigned | They are added as an agent, with the role single sign-on gives newcomers, if one is set. |
| Someone is deactivated or removed | They are signed out at once and taken off their queues. What they wrote is kept. |
| Someone is reactivated | They are restored. |
| Someone is renamed | Their name changes. |

Directory sync cannot make an administrator, remove the last administrator, change anyone's email address, or see anything of another workspace. Roles, desks and queues are still set in {{brand}}; there are no SCIM groups.

Making a new token stops the old one at once. Turning sync off leaves everyone on the team. Every change appears in the audit log as made by "directory sync". The endpoints are described in [Directory sync (SCIM)](/docs/build/scim).

> [!TIP]
> Directory sync pairs well with [single sign-on](/docs/run/security-and-data#single-sign-on): people are added by the directory and sign in with their company account.

---
title: Automation rules
nav: Automation
description: "When this happens, if these are true, do that." Rules you can test before they touch anything, explain after they have, and roll back.
group: Use the desk
order: 8
readme: Automation rules | Search, views, reminders and explainable automation
---

Under **Settings → Automation**, an administrator writes rules for the desk they are working in.

## Writing a rule

| Part | Choices |
|---|---|
| **When** | A request arrives · the customer replies · the team has waited a number of hours for the customer |
| **Only if** | The topic, the application, the organization, the queue, or words in the subject or the customer's latest message. Everything filled in must hold. |
| **Then** | Up to five steps, in order: move to a queue, assign to a person, add a team-only note, send a reply, resolve. |

## Try it first

While you write a rule, it is held against the desk's last 300 requests. It says how many it would have acted on, shows some of them with the reason, and shows the nearest misses with what they lacked. Nothing is changed.

## Test mode

A new rule starts in **testing**: it records each request it would have acted on and changes nothing. Its page lists them. Turn it on when you are happy.

## Versions

Every save keeps the earlier rule. Going back makes an earlier version the newest; nothing is lost. Each run records which version ran, so **Why is this here?** on a request can say exactly which rule did what, and why.

## Loop protection, always on

- A rule acts on the same request at most **once an hour**.
- Rules act on one request at most **ten times a day**.

A run stopped for either reason is recorded and counted on the rule. So an automatic reply answered by a customer's out-of-office stops after one exchange.

## What a rule's work looks like

What a rule does is signed **Automation**, never a person, and each run is written to the request's history. An automatic reply does not count as the team's reply: the request still waits on the team, and its reply clock keeps running.

A step that can no longer be done (a deleted queue, a person who left) is skipped and the reason recorded; the other steps still happen.

> [!WARNING]
> Rules act on requests. Rules triggered by alerts or incidents are not built yet, and the dry run judges requests as they stand now, not as they stood when they arrived.

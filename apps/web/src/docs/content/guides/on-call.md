---
title: On call
nav: On call
description: Rotas say whose turn it is, follow-the-sun hours keep nobody up at 3 a.m., and chains page the next person when the first does not answer.
group: Use the desk
order: 5
readme: On call, paging and more ways to reach people | Time zones for a spread-out team
---

Everything here is under **Settings → On call**. Anyone on the team can see who is on call; keeping the rotas is for people whose role allows it.

## Rotas

A **rota** is people in an order, each on for a number of days. Who is on call follows from that, so there is no table of shifts to go stale.

- **Cover**: someone can stand in for a while ("Kemi is away"). Afterwards the rota carries on as before.
- **Who is on call** shows on the home screen, in the calendar's on-call lane, and in the mobile app: "You're on call for Production until Monday 09:00".

## Follow the sun

A rota can cover only certain hours of each day, on a clock of its own. For a team spread across continents:

| Rota | Hours | Clock |
|---|---|---|
| Lagos | 08:00–20:00 | Africa/Lagos |
| US | 08:00–20:00 | America/Chicago |

Outside its hours, nobody on a rota is paged. Hours can run past midnight (20:00–08:00). Cover still counts whenever it is set. The rota list says when a rota is off hours and when it is back, and the calendar shows each day's hours.

## Chains

A **chain** says what happens when an alert fires:

1. Page whoever is on call, at once.
2. If nobody has acknowledged in ten minutes, page the next person.
3. Then the next.

A step can page "whoever is on call now" across **several rotas**, trying them in order. So one chain reaches Lagos in Lagos's day and the US in the US's. The alert says which rota answered: "Paged Tunde, on call for Lagos".

- Each step pages once per firing. **Acknowledging the alert stops the chain**.
- An alert that comes back starts the chain again.
- A step with nobody on call says so in the alert, instead of failing quietly.
- Steps are taken once a minute, so "at once" means within a minute.

Give a chain to a connected app under **Settings → Apps and alerts**, in place of its single "escalate to" person. See [Alerts and incidents](/docs/guides/alerts-and-incidents).

## How pages reach people

A page is a notification of the most urgent kind. It reaches people by every route they have set up: push to the browser and the mobile app, email, and text messages. See [Notifications](/docs/guides/notifications) for texts by SMS or WhatsApp, and Microsoft Teams.

> [!WARNING]
> A chain does not repeat once its last step has paged, and there is no voice call. Only alerts from connected apps follow a chain; requests about to miss their target are escalated the usual way.

---
title: Alerts and incidents
nav: Alerts and incidents
description: Your monitoring and your own systems raise alerts inside the desk. When one fault reaches many customers, an incident tells all of them at once.
group: Use the desk
order: 6
readme: Connected apps, alerts and incident work | Incidents
---

## Apps that post

Under **Settings → Apps and alerts**, an administrator connects an application: Grafana, Alertmanager, a warehouse system, or your own backend. Name it, choose its picture and the channels it may post to, and copy its secret, which is shown once.

Wherever the app speaks it carries its own name and an **App** badge. It can post to no channel it was not given. How to send to it is in [Alerts from your systems](/docs/build/app-events).

## Alert cards

A monitoring alert is one conversation in its channel: a card with **Firing** or **Resolved**, its title, severity, service, environment and time. The technical labels are behind **Show details**, with a link to the source. From the card, teammates can:

- **acknowledge** it, which stops any paging chain;
- **discuss** it in its thread;
- **take** it, which puts a line in their Activity;
- **make an incident** of it.

When trouble comes back, it is the same alert, reopened, in the same conversation.

**Team → Alerts** lists them all: Firing, Nobody on it, Mine, Resolved and Silenced. Each alert shows what triggered it and its whole history.

## Turning events into alerts

Your own application can send its events, such as `shipment.sync_failed`, and **rules** turn them into alerts: how many of which event, within how many minutes, counted separately for which fields, how serious, and what says it is over (another event, or a quiet time). Ready-made examples for Grafana, retail fulfilment, software releases and internal IT are there as templates.

Only what you asked for is kept: an app can be limited to named events, and only the listed fields of an event are stored.

## Escalation and planned work

- An alert nobody acknowledges in the set time is **escalated** once, to a named person, to the queue's escalation contact, or to an [on-call chain](/docs/guides/on-call#chains).
- During **planned work**, alerts are kept but nobody is told. One still firing when the work ends is announced then.

## Delivery history

Every request an app sends is recorded with what became of it: accepted, already had, arrived late, ignored, silenced or rejected. What was sent is kept for thirty days, can be looked at and can be sent again; sending again never repeats what was done. The app's secret can be rotated, with the old one working for a day, or ended at once.

## Incidents

When one fault reaches many people, open an incident (**Incidents** in the sidebar), link each request about it from the request's **Incident** panel, and write an update once.

- An update **to customers** is posted to every linked request that is still open, as an ordinary reply with its usual email. It happens all at once: everyone is told, or nobody is.
- A **team only** update stays on the incident.
- An update can change the incident's status: **investigating**, **cause found**, **fix in place**, **resolved**. Resolving can also resolve the linked requests still open, with the reason "Incident resolved" and the incident's title.
- In the help center, a linked request shows **Part of a known issue** with the incident's title and where it stands. The team's own summary is never shown.

A request is linked to one incident at a time, and each link and unlink is written to its history. A resolved incident takes no new requests.

### Incidents worked together

An alert can become an incident with a named **lead**, a **channel** of its own, and a **timeline** of updates, decisions and what happened. Where an incident has a lead, only the lead (or an administrator) publishes to customers, and that is always its own deliberate action.

## Slack, if you use it

Everything above works inside {{brand}}. Slack is an optional extra destination (**Settings → Slack**): your company makes its own Slack app and gives its bot token and signing secret, which are stored encrypted.

- Routes say which alerts and incidents go to which Slack channel. An alert is sent once, with later changes as replies under it.
- **Acknowledge** and replies in the Slack thread come back as that person (matched by email address) and stay internal.
- Nothing that came from Slack is sent back, bots are not read, and requests, customers and notes are never sent to Slack.

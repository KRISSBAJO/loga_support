---
title: Plans and billing
nav: Plans and billing
description: Every workspace starts on a free trial. Paying is per seat, and nothing is ever deleted because a payment did not go through.
group: Run your workspace
order: 5
readme: Built so far
---

## Choosing a plan

Under **Settings → Billing**, an administrator says where the company is based and chooses a plan. Companies in Nigeria pay through **Paystack** in naira; everywhere else pays through **Stripe** in US dollars.

- The plan is **per seat, per month**, and the seats follow the size of your team.
- Card details are typed on the payment provider's own page and never reach {{brand}}.
- A payment counts only once the provider has confirmed it.

## When a card is declined

Everything keeps working while a payment is being retried: a declined card is no reason to stop a team answering its customers. A declined card is tried again once a day, and the plan ends after three declines.

## When there is no plan

Once a trial is over with no plan, or a plan has ended, the desk is **paused**:

- the team can still sign in and read everything;
- an administrator can still choose a plan, export the data and change the team;
- customers' requests are still accepted and kept.

What stops is the team's own work: replying, notes, assigning, resolving, AI and settings. Those are refused with `402 plan_required` until a plan is chosen. Nothing is ever deleted for non-payment.

> [!NOTE]
> Invoices and tax handling are with the payment provider for now.

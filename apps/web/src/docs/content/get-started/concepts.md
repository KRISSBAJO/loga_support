---
title: Core ideas
description: The handful of words the rest of the docs use, and how the pieces fit together.
group: Get started
order: 2
readme: Try the employee desk | Roles and permissions
---

## Workspace

A **workspace** is one company's {{brand}}: its team, its requests, its settings and its help center. Everything in it is kept apart from every other workspace by the database itself, not by each screen remembering to filter. A person can belong to several workspaces and picks one when they sign in.

Each workspace has an **address**, such as `acme`. Customers reach its help center at `acme.help.…`, and employees reach its employee portal at `acme.team.…`.

## Desks

A workspace has a **customer desk** and, if you switch it on, an **employee desk**. Each desk has its own requests, queues, articles and reports, and its own portal for the people asking. Someone working the customer desk never sees an employee's request, by inbox, search, link, notification or AI. See [Employee desk](/docs/run/employee-desk).

## Requests

A **request** (a ticket) is one conversation with one customer. It has:

| | |
|---|---|
| Reference | A short code like `OMO-4F7K2` that customers can quote. |
| Status | `open`, `resolved` or `closed`. A customer reply reopens a resolved request; it closes for good once its reopen window has passed. |
| Waiting on | Whether it is the **team's** turn or the **customer's**. |
| Priority | `low`, `normal`, `high` or `urgent`. It decides which reply target applies. |
| Owner and queue | Who has it, and which team's list it sits in. |
| Topic | The `category` your application sent, which decides the queue. |

Messages on a request are either **replies**, which the customer sees, or **team-only notes**, which they never do. The two are always visibly apart.

## Queues and topics

A **queue** is a team's list of requests. Each queue lists the **topics** it takes, and one queue catches everything else. See [Queues and colours](/docs/guides/queues).

## Verified facts

A **verified context** field is a fact your backend vouches for, such as an order number or payment status. It is shown to agents as verified only when it came from your server, through the API or inside a token your server signed. Nothing a browser sends on its own is ever marked verified. See [Connect an application](/docs/build/connect#verified-context).

## Applications and environments

An **application** is one of your products that sends requests. Each has a **sandbox** and a **production** environment, with separate keys, separate facts and separate volume figures, so testing never mixes with real customers.

## People and roles

Everyone on the team is an **administrator**, an **agent**, or has a **custom role** an administrator made. Which desks a person works is separate from their role. See [Security and data](/docs/run/security-and-data#roles-and-permissions).

## The three places people meet {{brand}}

| | Who | Where |
|---|---|---|
| The desk | Your team | The product's own address, on the web and in the mobile app |
| The help center | Your customers | `{{help}}`, or your own domain |
| The employee portal | Your staff, when they need help from IT, HR or finance | `{{workspace}}.team.…` |

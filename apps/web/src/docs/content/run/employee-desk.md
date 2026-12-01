---
title: Employee desk
nav: Employee desk
description: A second desk for your own staff's requests to IT, HR or finance, with approvals by their manager, a portal of their own, and a list import.
group: Run your workspace
order: 2
readme: Try the employee desk
---

One workspace can hold two desks: **Customer Support** and **Employee Support**. Each has its own portal, queues, articles and requests, and the two never see each other's.

## Turning it on

1. Under **Settings → Services**, turn the employee desk on. It starts with three example services: one that needs approval, one problem report and one confidential.
2. Under **Settings → Employees**, add your staff, with their department and manager.
3. Under **Settings → People**, give the employee desk to the colleagues who will work it, and name them on the services they handle.

Employees use the **employee portal** at `{{workspace}}.team.…`, and sign in with a link sent to their work email.

## Importing your staff

**Import a list** under Settings → Employees takes everyone at once: paste rows from a spreadsheet or choose a CSV with **name**, **work email**, **department** and the **manager's email**.

- The page shows what it understood before anything is saved.
- The whole list is taken, or none of it, with each wrong line named.
- Someone already listed is brought up to date, matched by email.
- Up to 5,000 people at a time, in a couple of seconds. Nobody is emailed.

## Approvals

A service can need approval. When an employee asks for a laptop, their manager is asked to approve it first, and the team works it afterwards. The approver sees who is asking, for what, and the form's answers, but not the conversation.

- **Reminders.** An approval nobody answers is chased by email once a day, three times, each noted in the request's history.
- **Going away?** In the employee portal, a person can hand their approvals to a colleague until a day they choose. An administrator can set the same from the employee's details. What is already waiting moves too, the colleague is told whose decision it is, and nobody approves their own request through a stand-in.

## Who sees what

Every employee request belongs to its desk, and the database itself hides it from everyone else.

- An employee request is seen by the staff named on its service and by administrators who have the employee desk.
- A **confidential** request is seen only by the named staff, administrators included.
- A customer-desk agent cannot reach an employee request by inbox, search, link, attachment, notification or AI.

Webhooks and the server API are for the customer desk only, and a workspace export leaves confidential cases out.

> [!WARNING]
> Importing from a directory, single sign-on for employees, and separate knowledge and reports for each desk are not built yet.

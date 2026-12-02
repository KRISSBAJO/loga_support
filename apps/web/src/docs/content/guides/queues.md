---
title: Queues and colours
nav: Queues and colours
description: Queues give each team its own list. Topics send requests to the right one, and colours let a mixed list be read at a glance.
group: Use the desk
order: 2
readme: Built so far
---

## Setting up queues

Under **Settings → Queues**, an administrator can:

- create, rename and remove queues;
- choose who works each one;
- list the **topics** that route to it;
- choose the one queue that **catches everything else**;
- name an **escalation contact**: who to go to when the queue's work is stuck. An alert in a channel nobody acknowledges can be escalated to them.

Removing a queue moves its requests to the catch-all queue. Nothing is lost.

## Topics route requests

When your application creates a request it can send a `category`, such as `payment` or `refund`. That is the request's **topic**, and the queue that lists the topic receives it. A topic no queue lists goes to the catch-all queue.

### Topics shown by a connected application

In **Settings → Queues**, edit a queue and use **Topics that go here** to pick an existing topic or add one. Save the queue to apply the change. Use **Settings → Applications → Manage support topics** to rename, reorder, or hide an application's topics. GatherPlux starts with its existing five topics. Hiding a topic removes it from the application's dropdown. Changing its queue affects new requests.

A request arriving in a queue is available to the team that works it. Someone can take it in the inbox, or an administrator can use [Automation rules](/docs/guides/automation) to assign incoming requests to a specific person.

> [!NOTE]
> Topics match by their exact key. Requests written in the LogaRelay help center or its widget without a topic go to the catch-all queue, where automation can move them on.

## Colours

Every queue has one of eight colours, so a list of requests from several teams can be told apart at a glance: plum, blue, teal, green, amber, orange, rose and slate.

A new queue takes the colour your workspace has used least; the catch-all queue is slate. An administrator can change a queue's colour at any time. The colour is always drawn with the queue's name, never on its own, so nobody has to tell colours apart to read the list.

The exact values, for anyone drawing them in their own app, are in [Queue colours](/docs/reference/agent-api/queue-colours) in the API reference.

## Mentioning a queue

In a note or a channel, `@Payments` mentions everyone who works the Payments queue, as long as it has fifty members or fewer.

## Who works what

**Directory** (Team → **Directory**) shows who is on the team, what each person looks after, who works each queue, and each queue's escalation contact. It shows names and responsibilities, never email addresses.

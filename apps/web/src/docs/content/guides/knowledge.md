---
title: Knowledge and AI drafts
nav: Knowledge and AI drafts
description: Write articles once, let customers find them while they type, and let AI drafts answer from them, with their sources shown.
group: Use the desk
order: 9
readme: Knowledge base | AI drafts grounded in articles
---

## Articles

**Knowledge** in the sidebar is where the team writes, previews and publishes articles. Each desk has its own, so customers never see what was written for employees.

- An article is a **draft**, seen only by the team, until it is published. Anyone on the desk can write, publish and unpublish; only an administrator can delete.
- Its address is set when it is created and survives a rename, so links keep working.
- Every article keeps what it said before each change.

### Formatting

Articles are plain text with a little structure:

```text title="An article"
## Changing a booking

You can change the date up to 24 hours before departure.

1. Open **My bookings**.
2. Choose the booking and press **Change date**.

- Changes are free once per booking.
- See [our fares](https://example.com/fares) for later changes.
```

## Where customers find them

In the help center and the employee portal, a signed-in reader gets **Find an answer**, to browse and search. In the help center, matching articles are also suggested while a customer types what their request is about, which often answers it before it is sent.

An article ends with **Did this help?**. Reads and answers show beside each article for the team.

To display short answers on a connected application's own site, write them in the customer desk and publish them in the application's FAQ section. Use the application identifier followed by ` FAQs`. For GatherPlux that is `gatherplux FAQs`. Everything published in that section can be displayed to visitors of the connected site. Moving an article out of the section or unpublishing it removes it from the feed.

In a reply, **Link an article** adds a published article's title and address.

## AI drafts grounded in your articles

When an agent asks for a draft, the three published articles of that desk closest to the customer's question go to the model with it. The model is told to answer from an article when one covers the question, not to contradict one, and not to stretch one over a question it does not address.

Under the draft, **Based on** links the articles it used. Unpublished drafts, the other desk's articles and other workspaces' articles never go in.

## Questions without an article

When no article answers a question, it is saved as a **Question without an article** and listed at the top of Knowledge, with the request it came from, **Write it** and **Dismiss**. It is the team's to-do list for the knowledge base, written by its own customers.

## Articles from discussions

**Draft an article** on a channel thread or a request turns the team's words (never the customer's) into a draft. The draft records where it came from, and cannot be published until someone other than its drafter has reviewed it. Changing the words after a review means it is read again.

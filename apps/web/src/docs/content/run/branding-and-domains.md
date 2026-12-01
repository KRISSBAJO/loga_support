---
title: Branding and domains
nav: Branding and domains
description: Make the help center and the emails your customers receive look and sound like your company, on your own addresses.
group: Run your workspace
order: 3
readme: Built so far | Custom domains | Company sending domains
---

## Branding

Under **Settings → Branding**, an administrator sets an **accent colour**, an **opening line** and a **logo** for the help center and the widget.

- Text on your colour is made dark or white automatically, so it is always readable.
- A logo is a PNG, JPEG or WebP of up to 512 KB. SVG is refused, because it can carry script.
- The desk itself keeps the product's own look.

## Custom fields

Under **Settings → Fields**, add **text**, **choice**, **number**, **yes/no** and **date** fields that appear on every request in the desk. Agents fill them in, your application can set them when it creates a request (`fields`), and [webhooks](/docs/build/webhooks) carry them.

A field's API name and kind are fixed once created. Archiving hides a field without losing recorded values. Custom fields are not verified context, and erasing a customer clears them.

## Widget sites

Under **Settings → Widget**, list up to twenty sites that may show your help center inside their pages. With no list, any site may. Anywhere not listed, the help center refuses to draw itself or use a sign-in token. List each address the widget is on, such as `https://www.example.com`, including the one you test from.

## Your own help center address

Under **Settings → Custom domain**, serve the help center on a name of your own, such as `help.acme.com`, beside the address you were given.

1. Save the name. You are given a value to publish as a TXT record at `_logasupport.help.acme.com`.
2. Publish it with your DNS provider, and press **Check now**.
3. Once the exact value is found, the name is proven, and links to your help center use it: sign-in and notification emails, article links in AI drafts, and links in the desk.

A name is only a claim until it is proven. If two workspaces claim the same name, only the first to prove it holds it. The record is read again every day; if it goes missing, you are warned on the settings page, and after three days the name stops serving.

> [!WARNING]
> Proving the name is one half. Your traffic also has to reach us over https on that name, which needs a CNAME and a certificate. Talk to us when you are ready to switch a domain on.

## Email from your own address

Under **Settings → Email sending**, customers' and employees' emails can come from an address at your own domain, such as `support@acme.com`, instead of the shared address.

1. Save the address. A signing key is made for your workspace, and the page shows one TXT record to publish at `<selector>._domainkey.acme.com`.
2. Publish it and press **Check now**.
3. Once found, replies to requests, sign-in links and approval requests go out from your address, signed with your key, so receiving servers accept them as your domain's own.

The address needs no mailbox: Reply-To is still each request's own reply address, so replying by email works as before. Emails to your team (invitations, staff sign-in links) keep the shared address.

The record is checked again every day. If the key has gone, mail drops back to the shared address rather than go out with a signature that fails, and the settings page says why.

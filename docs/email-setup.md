# Turning on email (Amazon SES)

The website already queues these emails in `email_outbox`:
- an instant thank-you to everyone who sends an inquiry,
- a notice to SRCA staff (or the contact's owner) about each new inquiry,
- update emails ("newsletters") that admins send from **Admin → Email** to people who ticked
  "send me updates".

`lib/mailer.js` sends them through Amazon SES once `MAIL_FROM` is set. Until then they wait
safely and go out as soon as sending is on. Time needed: about 30 minutes, plus waiting for
AWS to approve production access (usually within a day).

## 1. Verify a sending domain in SES

1. AWS console (us-east-1) → **Amazon SES → Configuration → Identities → Create identity**.
2. Choose **Domain** and enter the website's domain (for example `4-09.is404.net`).
   Keep **Easy DKIM** (RSA 2048) on.
3. SES shows **3 CNAME records**. Add them in the domain's DNS (for the class domain, at
   dns.is404.net). SES shows *Verified* within about an hour.

Use a domain, not a Gmail address: mail "from" @gmail.com sent through SES fails Gmail's own
checks and lands in spam.

## 2. Ask for production access

SES starts in a *sandbox* that only sends to addresses you verified. Go to **SES → Account
dashboard → Request production access**. Say: transactional replies to people who contact a
charity through its website, plus a monthly update to people who opted in; every update has
a one-click unsubscribe link and the postal address.

## 3. Let the website's servers send

IAM → Roles → **aws-elasticbeanstalk-ec2-role** (the Beanstalk servers' role) → Add
permissions → Create inline policy (JSON):

```json
{
  "Version": "2012-10-17",
  "Statement": [{ "Effect": "Allow", "Action": ["ses:SendEmail", "ses:SendRawEmail"], "Resource": "*" }]
}
```

## 4. Turn it on

Elastic Beanstalk → team409-env → **Configuration → Updates, monitoring and logging →
Environment properties**, add:

| Name | Value |
|---|---|
| `MAIL_FROM` | `Solomon Rise & Care <hello@4-09.is404.net>` (any address at the verified domain) |
| `MAIL_REPLY_TO` | `solomonriseandcare@gmail.com` (replies go to SRCA's inbox) |
| `SITE_URL` | `https://app.4-09.is404.net` (used in links inside emails and link previews) |

Apply. Then **Admin → Email → Send me a test**. Waiting emails go out within a minute.

## Good to know

- Failed emails show the reason in Admin → Email. Temporary problems are retried up to 5
  times; "Try failed emails again" requeues the rest.
- `MAIL_SEND=off` pauses sending without losing anything.
- Unsubscribes are instant and permanent until the person signs up again.

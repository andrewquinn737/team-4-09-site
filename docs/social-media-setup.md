# Connecting SRCA's Facebook and Instagram to the admin site

The admin site's **Social media** page (Admin → Social media) shows SRCA's followers,
reach, engagement and posts, plus how many website visits and contact-form inquiries
came from Facebook and Instagram. It only **reads** statistics: it never posts.

Time needed: about 20 minutes, once. Do it signed in as an **SRCA staff member**, so SRCA
owns everything. Add student/volunteer helpers as admins, never as owners.

---

## 1. Create the Facebook Page

1. On facebook.com (signed in with the SRCA staff member's personal account; Facebook
   requires one), open **Menu → Pages → Create new Page**.
2. Name: **Solomon Rise & Care Association**. Category: **Nonprofit organization**.
3. Add the logo, a cover photo, the website link (see step 6), the email and phone.
4. **Settings → Page access → Add new**: add other staff (and your team) with
   *Facebook access* so the Page never depends on one person.

## 2. Create the Instagram account and link it

1. In the Instagram app, create the account (for example **@solomonriseandcare**).
2. **Settings → Account type and tools → Switch to professional account → Business**,
   category *Nonprofit organization*.
3. Link it to the Page: on Facebook, **Page → Settings → Linked accounts → Instagram →
   Connect account**.

A personal Instagram account cannot share statistics; it must be Business (or Creator)
and linked to the Page.

## 3. Create a Meta developer app (free)

1. Go to **developers.facebook.com**, sign in with the same staff account, and
   **register as a developer** if asked.
2. **My Apps → Create App**. Use case: *Other*, type: **Business**.
   Name it "SRCA website".
3. **App settings → Basic**: copy the **App ID** and click *Show* to copy the
   **App secret**. Treat the secret like a password.
4. Leave the app in **Development** mode. Because SRCA's own staff manage the Page, no
   Meta App Review is needed for statistics.

## 4. Get an access token

1. Open **Tools → Graph API Explorer**. In *Meta App*, choose "SRCA website".
2. *User or Page*: **Get User Access Token**. Tick these permissions:
   - `pages_show_list`
   - `pages_read_engagement`
   - `read_insights`
   - `instagram_basic`
   - `instagram_manage_insights`
   - `business_management`
3. Click **Generate Access Token**. In the Facebook window, choose the **SRCA Page and
   Instagram account** and allow everything.
4. Copy the token (a long string starting with `EAA…`). It expires in about an hour,
   so do step 5 right away.

## 5. Connect it in the admin site

1. Log in to the admin site as an **admin** → **Social media**.
2. Paste the **App ID**, **App secret** and **token**, and click **Connect**.
3. If you manage several Pages, pick SRCA's.

The site swaps the token for a Page token that does not expire, stores it encrypted, and
fetches the first 28 days of numbers. After that it refreshes by itself every 6 hours
(or click **Refresh now**).

If a refresh ever fails (for example after a password change on the Facebook account),
the page shows the reason; repeat steps 4–5 to reconnect. Saved history is kept.

## 6. Links that count visits and inquiries

The admin page credits visits and inquiries to Facebook or Instagram. Instagram's app
often hides where visitors came from, so use these links everywhere:

| Where | Link |
|---|---|
| Facebook Page "Website" field and Facebook posts | `https://app.4-09.is404.net/?utm_source=facebook` |
| Instagram bio and story links | `https://app.4-09.is404.net/?utm_source=instagram` |
| A specific page | add the same ending, e.g. `https://app.4-09.is404.net/get-involved?utm_source=instagram` |

Once connected, the public site's footer shows Facebook and Instagram links automatically
(change them in Admin → Pages & stories → page text `facebook_url` / `instagram_url`).

## What data is stored

- Daily totals per platform (followers, reach, views, engagement) and the latest
  25 posts with their like/comment/share counts.
- Website visits from social media are counted per day only (no personal data).
  An inquiry records only *which* platform the visitor came from.
- The Meta token and app secret are encrypted (AES-256-GCM) in `app_secrets`, which is
  hidden from Admin → Database and the read-only SQL box. **Disconnect** deletes them.

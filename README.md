# F8Manage

This is the **F8 Church app**. Everyone sees Home, Mission, Watch, Visit, Give and Events without signing in. The **Devotional** button opens the daily devotional with its community, groups, journal and prayer; members sign in there with a personal link. The **F8Manage** button is for the church team, described below, and only shows once they are signed in. They sign in at `/login`, or through **Church team sign-in** under Devotional.

Admins change the public pages under **Church app**: flyer, colour, sermons, address, weekly meetings and YouTube. Events show there when "Show in the church app" is ticked. Service times and the bank account come from **Settings**. The pages are in `src/site-pages.js`.

Church management and follow-up.

People check in with their phone number. The app records attendance, welcomes first-timers, notices who has been missing, sends announcements and shares events.

## Try it with made-up people

Needs Node 22.13 or newer.

    npm ci
    npm run demo

Open http://localhost:3000 and sign in with `admin@example.com` / `demo-password`. Nothing is saved or sent.

## How it is hosted

F8Manage runs on Netlify:

- `netlify/server/` runs the app in Frankfurt.
- Netlify Database (Postgres) holds the data. Each deploy applies the files in `netlify/database/migrations/`. Never edit a migration that has been deployed; add a new one.
- `netlify/functions/tick.mjs` checks every 10 minutes whether a scheduled message or a finished service needs handling, so scheduled messages can go out up to 10 minutes late.

Set these in Netlify under **Project configuration > Environment variables**, then redeploy:

| Name | Needed for |
|---|---|
| `BASE_URL` | The site's address. QR codes and links use it, so change it if you add your own domain. |
| `SMS_PROVIDER` | `twilio` (use this in Belgium) or `africastalking` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_SMS_FROM` | SMS through Twilio |
| `TWILIO_WHATSAPP_FROM`, `TWILIO_WHATSAPP_CONTENT_SID` | WhatsApp |
| `AT_USERNAME`, `AT_API_KEY`, `AT_SENDER_ID` | SMS through Africa's Talking |
| `SMTP_URL`, `EMAIL_FROM` | Email, e.g. `smtps://user:password@smtp.example.com` |

First time: open `/setup` on your site and create the admin account. Do this before you make the site public: the first person to open that page becomes the admin. Then check the time zone, add your weekly services, import your people and print the QR poster.

Deploy previews can contain a copy of the real data. Keep them private.

## How attendance works

- Check-in opens an hour before each service and closes 2 hours 15 minutes after it ends (17:00 for the Sunday service), so people can also scan afterwards. Scanning twice counts once.
- **Send by WhatsApp:** on a service’s page, until check-in closes. It lists everyone who hasn’t checked in, with a button that opens the admin’s own WhatsApp with a personal message and the check-in link. Nothing is sent automatically.
- **Fill in attendance:** under **Services**, open any service, also a past one, and tick who was there, or enter only the total. An admin can also remove someone. A past service that isn’t listed can be added there first.
- Every Sunday is open from 7:00 to 22:00 from the start. Change this under **Settings > Weekly services**. For an event, tick **Open check-in at this event**. For anything else, use **Services**.
- **Reports:** attendance, absentees, first-time visitors, people, groups, follow-up, events, messages and giving. Choose dates, a group or a status, then download Excel or CSV, or print to PDF. **Download everything** puts them all in one Excel file. Treasurers see only the giving reports.
- **One QR code for everything:** people scan it and enter their phone number. Next time they only confirm it. The number finds their record, and attendance goes to the service or group meeting that is on. If both are on, they choose.
- **Tablet:** open `/checkin?kiosk=1` at the door.
- **Text or WhatsApp:** people send `HERE` (or `HERE Ama Mensah` the first time). Point your provider's incoming-message webhook at the address in Settings.
- **Door counter or camera:** it can post its total to the address in Settings. This gives a headcount, not names.

The QR code can be opened anywhere, so someone could check in from home. Comparing with a door count helps show this.

Someone is flagged after missing the chosen number of weeks in a row. Services where nobody checked in are ignored. People who have never checked in are not flagged.

## Importing people

**People > Import** reads Excel (all versions from 95 on), OpenDocument, CSV and phone contacts (vCard). Dutch, French and English headings are recognised, and you check the columns before saving. A name alone is enough: a later file with the same name fills in the phone number and email. Importing twice is safe: people already saved are skipped, not changed.

## Groups, roles and teachings

- **Groups:** a person can be in several. Each has a head, chosen from your people, and optionally a sign-in account that manages it. That account sees the members' names and phone numbers, records meetings and notes, and gets their follow-ups.
- **Teachings:** admins write them; every group manager can read and print them, and link them to a meeting.
- **Roles and responsibilities** (in Settings) describe what people do in the church. They don't change what an account can open.

## Community

A private feed with posts, photos, videos, comments and emoji reactions, for the whole church or one group. Members join with a personal link: create it on their page, or send everyone theirs with `{community_link}` in an announcement. A phone number alone never signs anyone in. Admins can pin, delete and handle reports. Setting a person to Inactive closes their access.

- **Groups and communities:** members can start their own. Anyone in the church can join a community; for a group, people ask and the owner decides. The owner can edit it, remove people, and pin or delete its posts. They are ordinary groups, so admins see them all under **Groups**. Groups made by admins stay closed unless you change **How members join**.
- **Photos and videos** are kept in Netlify Blobs in Frankfurt (`src/media.js`), up to 6 per post, 30 seconds and 100 MB per video, and are only served to people who can see the post. Videos are not converted, so MP4 is the safest format. Deleting a post deletes its files.
- **Prayer:** a request goes to the admins only, unless the person shares it with everyone. They can hide their name from other members. Requests can be marked as answered.
- **Devotional:** the whole church follows one topic a week. An admin opens **Plan the weeks**, picks a ready topic (`src/topics.js`) or types their own, and can add an intro video. Each day has a passage, text, question and prayer, and a place to talk about it. Days can be prepared ahead; members see each one on its date. Videos are links: YouTube and Vimeo play in the page. An optional daily reminder goes to people who agreed to messages.
- **My journal:** private notes, under a devotional or on their own (`src/journal.js`). Each person chooses a journal password. Entries are encrypted with a key that only that password opens, so admins, people with a copied sign-in link and whoever manages the database can't read them. It opens once per device. Nobody can reset the password: someone who forgets it can only delete their entries and start again. The server holds the text for a moment while the owner saves or reads it.

## Birthdays

Add them on a person's page or with an import. Home shows the next two weeks. In **Settings** you can switch on a birthday message, sent at 9:00 to people who agreed to messages. Members don't see each other's birthdays.

## Giving

Admins and treasurers can open **Giving**. Leaders cannot.

1. In **Settings**, add the church's IBAN.
2. Give each person their own reference (on their Giving page), or send it to everyone with an announcement that contains `{iban}` and `{giving_reference}`.
3. Export transactions from your bank as CSV or Excel and use **Import bank file**. Repeating dates is safe.

**Giving > Pledges** holds pledge drives, such as a building fund. Members pledge under **Community > My pledges** and see only their own. A bank transfer counts when its message contains the drive's name; for other gifts, choose the drive on the gift.

A transfer is linked by its reference, then by a bank account linked before. Anything else waits under **Transfers to link**. Matching names are only suggested, never linked without a person checking.

Deleting a person removes their name, account and message from past gifts and keeps only the amounts.

## Sending messages

Until a provider is set, messages are recorded as "Test only, not sent".

- **SMS:** Twilio (use this in Belgium) or Africa's Talking (for African countries).
- **WhatsApp:** Twilio, with an approved template that contains `{{1}}` where the message goes.
- **Email:** any SMTP server.

Only people who agreed to messages receive them. Emails include a stop link. For SMS and WhatsApp, replying `STOP` works once the incoming webhook is connected; otherwise untick the person's consent by hand.

"Handed to provider" means the provider accepted the message, not that it reached the phone.

## Tests

    npm test

## Privacy (GDPR)

Attending a church can reveal someone's religion, which GDPR treats as sensitive data. Before going live, write a privacy notice, decide how long you keep records, and check your legal basis with someone qualified. The app helps by asking new people for consent to messages and by letting admins view, correct and delete a person. Event replies are stored separately, so delete the event as well to remove those. SMS, email and hosting providers also process this data, so have a data processing agreement with each.

## Church website

`website/` is the public church website: plain files, published as its own Netlify project (`f8nation`). It reads the flyer, weekly meetings and listed events from the app at `/site.json`, so those are changed in F8Manage under **Church app** and **Events**.

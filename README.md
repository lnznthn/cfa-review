# CFA® Review

CFA Review runs pre-written lesson packs for the CFA® Program Level I exam on a phone or a computer, with no signal needed. Each lesson is a pretest question, a teach card, five questions and a cheat sheet; reviews come back on a spaced schedule. Every answer, right or wrong, shows the stored explanation and a one-line reason for each of the three options.

The packs, progress and answer log live in a Google Sheet the owner keeps. The app holds a full copy on the device and syncs when it has signal. A scheduled pack builder reads the sheet each night and writes new packs; the app picks them up at its next sync.

## What it does

- **Today** starts a session: due reviews (up to three), then the next pack in the main lane. Lane B is a side lane reached by Switch lane. A banner appears when a module's quiz is ready in the CFA Institute Practice tool.
- **Session**: answer with a tap (or A, B, C on a keyboard). After each answer the app shows the verdict, the explanation, and why each option is right or wrong. Stop for now saves at once; Start picks up at the same question. Flag this question sends a note to the builder.
- **Cheat sheets**: every pack's cheat-sheet rows, searchable.
- **Exam practice**: questions drawn at random from packs already done, at exam pace (90 seconds a question), with nothing explained until Finish. Results stay on the device and do not change reviews. A reviews-only run is held back the same way, then logged when the section is finished.
- **On a computer**, a session runs on a screen laid out like the computer-based exam: question and section, a section clock (click it for time elapsed) with alerts at 30, 15 and 5 minutes, progress, Finish Test, a numbered navigator, a flag button, Section Review with filters, colour schemes, strike-out by right-click, and highlighting by dragging over the question text. Only the exam's own keys are used: Ctrl and + or - to zoom, and the arrow keys to move a selection. Settings can turn this screen off.
- **Pause** (beside the clock on both layouts) stops the clock and hides the question until Resume. The real exam has no pause; it is there for study breaks.
- **On a phone**, the same tools sit in a slim bar (question count, clock, flag), a strike button beside each option, and the question list as a bottom sheet.
- **Progress**: module quizzes cleared and bank questions cleared first, then lesson figures. Enter a Practice tool score here; 70% or higher clears the module.

## Set up

1. Open the study sheet, then **Extensions > Apps Script**. Replace the editor's contents with `apps-script/Code.gs` and save. In **Project Settings**, set the time zone to the one the sheet uses.
2. Reload the sheet and choose **CFA Review > Set up or repair**. Approve the permissions it asks for (this spreadsheet only).
3. Choose **Deploy > New deployment > Web app**, with **Execute as: Me** and **Who has access: Anyone**. The key is what protects the data.
4. Choose **CFA Review > Show connection code** and follow it: the Web app URL, then `#`, then the key.
5. Open the app, go to **Settings**, paste the code and choose **Save**. The first sync downloads every pack. Repeat on each device.

On an iPhone, open the app in Safari and choose **Share > Add to Home Screen**. A home-screen app keeps its offline copy; a Safari tab may lose it after a week unused.

To host a copy, fork this repository and turn on GitHub Pages for the `main` branch. `?demo` opens it with invented sample data.

## The sheet

| Tab | Who writes | What the app uses |
| --- | --- | --- |
| `Lesson Packs` | The pack builder | A:M: ID, Seq, Use, Text, A, B, C, Answer, Why, Source, Why A, Why B, Why C. Seq 0 teach card, 1 pretest, 2 to 6 lesson, 7 to 9 review, 10 cheat sheet. |
| `Lesson Progress` | The app, chat lessons, the builder (Notes only) | One row per pack. The newer `Updated` time wins a merge. Flags are appended to Notes as `FIX:`. |
| `Lesson Log` | The app and chat lessons | One row per answer, kept once by `Event ID`. |
| `Lesson Quizzes` | The owner lists modules; the app records scores | The newer `Updated` time wins. |
| `Lesson State` | The app and chat lessons | B2:B8 lane pointers, written together; the newer B28 wins. B20 gets the measured minutes per lesson. B29 shows the last sync. Formula cells are never written. |
| `Lesson Cheat Sheet` | The pack builder | Browsed in the app. |
| `Pace Settings` | The owner | A:C: Setting, Value, Note. Read by label. Every number of the pace ledger is set here. |
| `Pace Days` | The sheet script | One row per day from the start date to today. Rewritten when it changes. Never sent to the app. |
| `Pace Marks` | The sheet script | The decisions already made, each with the figures it used. Only ever appended to. |
| `Pace Now` | The sheet script | Today's figures as key and value, and the day decided through. |

## Pace

The pace ledger turns two finish-by dates into a number for today. It keeps two plan lines, a minimum line toward the later date and a target line toward the earlier one. Each line spreads the packs left over the days of its window, with a weight per day type, so a day with weight 0 asks for nothing. The daily numbers are rounded so that every week, and the whole line, add up to exactly the packs left.

A day that ends short of the minimum puts the shortfall on a pile. A later day with more than its number pays the pile off, oldest first. A shortfall still on the pile after the set number of days is folded into the plan: both lines start again from the packs actually left, from the next day. The lines also start again on a set weekday. The target line always does; the minimum line only when the owner is ahead of it and the pile is empty, so it is never raised. After a decide-by date the target line is dropped unless the earlier window is booked. A streak counts the days with a finished pack, an answer in the log, or a quiz day. Review-only sittings keep the streak but are not sessions.

Every number is a setting in the `Pace Settings` tab (the dates, the weights, the number of cure days, the re-base weekday, which statuses count as done). None live in the code, and the Note column says what each one means. As an invented illustration, weights of 3, 1 and 0 for weekdays, Saturday and Sunday with 2 cure days are what the tests use. Pace stays off until `Pace on` says yes. The packs left come from a named range, `CurrPacksLeft`; without it the status is `needs curriculum`.

The script writes `Pace Days`, `Pace Marks` and `Pace Now`. It runs every time a device pushes its answers, and from **CFA Review > Update pace**. A problem in the ledger never stops a sync; it is written to the Status row of `Pace Now`. The ledger is replayed from the full log each run, and only `Pace Marks` and the `Decided through` day are kept between runs, so running it twice gives the same rows. The `pace` action returns the `Pace Now` block to a device that holds the key. The script sets up no timer. The app shows these figures; see the next section.

## Pace and curriculum in the app

After every successful sync the app makes one more call, the `board` action, with the same key. A sync that only pulled asks the sheet to run the ledger first, the way a push does; otherwise the call writes nothing. A failure in it never touches the sync: the app keeps its last figures and says how old they are.

The action returns the `Pace Now` block plus the number of sessions already on today's row of `Pace Days`, the dates from `Pace Settings` (the later and earlier windows open the day after their finish-by dates), the statuses that count as done, up to 60 of the `Pace Marks` decisions, and the curriculum figures. Each part is read on its own, so one that cannot be read comes back empty with a short reason and the rest still arrives. It never sends the outcome statements, the rows of `Pace Days`, the weights or the cure days.

The curriculum figures come from two places. The totals are the labelled cells in columns Q and R of the `Curriculum` tab; only the labels the app knows are read, and columns A to O are never opened. The topics and modules come from a tab named `Curriculum Rollup` that the owner builds. Its columns are found by header name in row 1, in any order, and extra columns are ignored: Level, ID, Volume, Topic, Name, 2027 status, 2027 class, Outcomes, Packs built, Packs expected, Packs done, Packs left, Done % and Estimated share. Level, ID, Packs expected, Packs done and one of Name or Topic must be there. Only rows with a Level of Topic or Module and an ID are used, up to 300.

In the app, Today gets a card with the number still owed, the arrears pile, the streak and one line on how far behind or ahead the minimum line is. Progress gets a Pace section with a row for each window and a timeline, and a Curriculum section with the totals and each topic opening to its modules. Sessions made on the device and not yet sent are counted at once, so the number drops the moment a lesson closes. Lesson and exam screens show none of it. If the figures are from an earlier day the number is hidden and the screen says so.

The number also appears on the app icon where the platform allows it: an iPhone or iPad (iOS 16.4 or later) app added to the Home Screen with notifications allowed, a Safari Dock app on macOS 14, and installed Chromium apps. Elsewhere only the in-app number shows. The icon number only updates while the app runs, so after midnight it can show yesterday's number until the app is next opened.

## Updating

The app updates itself the next time it opens with signal. When `apps-script/Code.gs` changes, paste the new file over the old one, run **CFA Review > Set up or repair**, then **Deploy > Manage deployments > Edit > Version: New version** so the web address stays the same. Version 1.2.0 of the script adds the four pace tabs: **Set up or repair** creates them, empty, and never overwrites a value. Version 1.3.0 adds an action, `board`, and no new tab: paste the file, run **Set up or repair**, then deploy a new version. Until then the app says the script needs updating, and nothing else changes.

## Notifications

Version 1.6.0 adds the first part of notifications. The app can ask for notification permission on a device, and the sheet's own script can send one test notification to every device that turned notifications on. Nothing else sends notifications yet.

Messages go by standard Web Push. The script signs each message (VAPID, ES256) and encrypts the text for the receiving device (aes128gcm). The code for both is in `Code.gs`, and the tests check it against Node's built-in cryptography. No other service is involved.

- **Where things live.** The script makes its signing key pair the first time it needs it and keeps it in its script properties. The private key never leaves the script. Devices that turned notifications on are rows in the `Notification Devices` tab. None of this is in the repository. Anyone who holds the device rows and the key could notify those devices, so keep the sheet private.
- **Random numbers.** Apps Script has no documented secure random source. The script builds per-message values from `Utilities.getUuid()` values mixed with HMAC-SHA256 under a per-script salt. Signatures use RFC 6979, so they need no random numbers.
- **Who it sends to.** Only known push services (Apple, Google, Mozilla and Windows hosts). A device is removed when its push service says it is gone (404 or 410). The sheet keeps at most 20 devices, and a test goes to at most 10.

The sheet script is updated the same way as under Updating: paste the file, run **Set up or repair**, deploy a new version. The script now makes outside web requests for the first time, so Google asks the owner to authorise that once.

To turn notifications on, open **Settings** in the app and tap **Turn on** on each device that should receive them:

- **iPhone or iPad.** Needs iOS or iPadOS 16.4 or later and the app added to the Home Screen. Open it from the Home Screen icon, go to Settings in the app, tap Turn on and allow the prompt.
- **Mac, Safari web app.** Needs macOS 14 or later. In Safari choose File > Add to Dock, open the app from the Dock, tap Turn on there and allow the prompt. The Dock app has its own entry under System Settings > Notifications.
- **Brave and other Chromium browsers.** In Brave, first turn on "Use Google services for push messaging" under Settings > Privacy and security. Then tap Turn on in the app. The browser has to be running to show a notification.
- **After an update**, close the app completely and open it again with signal before turning notifications on. The app says so if it is still updating.

**Send test notification** then lists each device with the push service's answer. "Accepted" means the push service took the message.

## Privacy

The repository holds code and invented sample data only. Lesson content, progress, the sheet's address and the connection key exist only in the owner's sheet, its script properties and the owner's devices.

## Development

```
node test/backend.test.js                    # the sheet script against in-memory stand-ins for Google's services
cd test && node server.js &                  # the app and that script on port 8099
cd test && python3 e2e.py                    # the app in Chrome against that script (needs Playwright and Chrome)
cd test && python3 e2e_exam.py               # the computer and phone exam screens on the sample data
```

The two Python scripts are run from `test/` with the server running.

Fonts: Geist and Bebas Neue, SIL Open Font License 1.1 (see `fonts/README.md`).

## Look

One typeface (Geist), neutral greys and a single teal accent, in light and dark. Settings > Appearance picks Match device, Light or Dark, saved on each device. The exam-style screen on computers keeps the exam's own look (Arial, grey and green); every step shown inside it, including teach cards, scores and the next-step choice, takes the same exam type and colours.

## Trademark notice

CFA® and Chartered Financial Analyst® are registered trademarks owned by CFA Institute. CFA Review is an independent personal study tool; CFA Institute does not endorse it or check its content. The app uses the marks in plain text only and carries no CFA Institute logo.

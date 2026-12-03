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

## Updating

The app updates itself the next time it opens with signal. When `apps-script/Code.gs` changes, paste the new file over the old one, run **CFA Review > Set up or repair**, then **Deploy > Manage deployments > Edit > Version: New version** so the web address stays the same.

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

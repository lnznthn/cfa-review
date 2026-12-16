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
- **On a tablet**, the same exam screen opens by touch, upright or sideways (from 600 by 460 pixels, so a phone held sideways keeps its own layout). A finger taps to pick, holds an option to strike it out, scrolls, and selects text to highlight with the button. A pen taps to pick, holds to strike out, and highlights whole words in one drag; tapping a highlight offers to remove it. A session left open reopens in the layout that fits the device.
- **On a phone**, the same tools sit in a slim bar (question count, clock, flag), a strike button beside each option, and the question list as a bottom sheet.
- **Progress**: module quizzes cleared and bank questions cleared first, then lesson figures. Enter a Practice tool score here; 70% or higher clears the module.

## Set up

1. Open the study sheet, then **Extensions > Apps Script**. Replace the editor's contents with `apps-script/Code.gs` and save. In **Project Settings**, set the time zone to the one the sheet uses.
2. Reload the sheet and choose **CFA Review > Set up or repair**. Approve the permissions it asks for (this spreadsheet only).
3. Choose **Deploy > New deployment > Web app**, with **Execute as: Me** and **Who has access: Anyone**. The key is what protects the data.
4. Choose **CFA Review > Show connection code** and follow it: the Web app URL, then `#`, then the key.
5. Open the app, go to **Settings**, paste the code and choose **Save**. The first sync downloads every pack. Repeat on each device.

On an Android tablet or phone, open the app in Chrome and choose **⋮ > Add to Home screen > Install**. On an iPhone, open the app in Safari and choose **Share > Add to Home Screen**. A home-screen app keeps its offline copy; a Safari tab may lose it after a week unused.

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
| `Reminder Settings` | The owner (rows 2 onward); the script (the two status rows only) | A:C: Setting, Value, Note. Read by label. When reminders send, which times, the calendar hold, the Docket settings. The `Status` row and the `Docket link` row are written by the script; the link row never holds the address or the key. |
| `Reminder Wording` | The owner | Slot, State, Title, Body, Note. The title and body of each reminder, by slot and by whether the day is kept. |
| `Reminder Plan` | A planning run | Date, Slot, Time, then a title and body for each state, then who wrote the row and when. One row per date and slot. The script only reads it and never writes or clears it. |
| `Reminder Log` | The sheet script | One row per reminder per day: the planned and due times, the status, what was sent, how many devices accepted it, and the reason for any change. Rows are never deleted. |
| `Docket Log` | The sheet script | One row per day and Docket item once a tick is due: the status, the tries and a note. It names the item only as morning or later, never by its name. |

## Pace

The pace ledger turns two finish-by dates into a number for today. It keeps two plan lines, a minimum line toward the later date and a target line toward the earlier one. Each line spreads the packs left over the days of its window, with a weight per day type, so a day with weight 0 asks for nothing. The daily numbers are rounded so that every week, and the whole line, add up to exactly the packs left.

A day that ends short of the minimum puts the shortfall on a pile. A later day with more than its number pays the pile off, oldest first. A shortfall still on the pile after the set number of days is folded into the plan: both lines start again from the packs actually left, from the next day. The lines also start again on a set weekday. The target line always does; the minimum line only when the owner is ahead of it and the pile is empty, so it is never raised. After a decide-by date the target line is dropped unless the earlier window is booked. A streak counts the days with a finished pack, an answer in the log, or a quiz day. Review-only sittings keep the streak but are not sessions.

Every number is a setting in the `Pace Settings` tab (the dates, the weights, the number of cure days, the re-base weekday, which statuses count as done). None live in the code, and the Note column says what each one means. As an invented illustration, weights of 3, 1 and 0 for weekdays, Saturday and Sunday with 2 cure days are what the tests use. Pace stays off until `Pace on` says yes. The packs left come from a named range, `CurrPacksLeft`; without it the status is `needs curriculum`.

The script writes `Pace Days`, `Pace Marks` and `Pace Now`. It runs every time a device pushes its answers, and from **CFA Review > Update pace**. A problem in the ledger never stops a sync; it is written to the Status row of `Pace Now`. The ledger is replayed from the full log each run, and only `Pace Marks` and the `Decided through` day are kept between runs, so running it twice gives the same rows. The `pace` action returns the `Pace Now` block to a device that holds the key. The reminder timer, described under Reminders, runs the ledger before it sends. The app shows these figures; see the next section.

## Pace and curriculum in the app

After every successful sync the app makes one more call, the `board` action, with the same key. A sync that only pulled asks the sheet to run the ledger first, the way a push does; otherwise the call writes nothing. A failure in it never touches the sync: the app keeps its last figures and says how old they are.

The action returns the `Pace Now` block plus the number of sessions already on today's row of `Pace Days`, the dates from `Pace Settings` (the later and earlier windows open the day after their finish-by dates), the statuses that count as done, up to 60 of the `Pace Marks` decisions, and the curriculum figures. Each part is read on its own, so one that cannot be read comes back empty with a short reason and the rest still arrives. It never sends the outcome statements, the rows of `Pace Days`, the weights or the cure days.

The curriculum figures come from two places. The totals are the labelled cells in columns Q and R of the `Curriculum` tab; only the labels the app knows are read, and columns A to O are never opened. The topics and modules come from a tab named `Curriculum Rollup` that the owner builds. Its columns are found by header name in row 1, in any order, and extra columns are ignored: Level, ID, Volume, Topic, Name, 2027 status, 2027 class, Outcomes, Packs built, Packs expected, Packs done, Packs left, Done % and Estimated share. Level, ID, Packs expected, Packs done and one of Name or Topic must be there. Only rows with a Level of Topic or Module and an ID are used, up to 300.

In the app, Today gets a card with the number still owed, the arrears pile, the streak and one line on how far behind or ahead the minimum line is. Progress gets a Pace section with a row for each window and a timeline, and a Curriculum section with the totals and each topic opening to its modules. Sessions made on the device and not yet sent are counted at once, so the number drops the moment a lesson closes. Lesson and exam screens show none of it. If the figures are from an earlier day the number is hidden and the screen says so.

The number also appears on the app icon where the platform allows it: an iPhone or iPad (iOS 16.4 or later) app added to the Home Screen with notifications allowed, a Safari Dock app on macOS 14, and installed Chromium apps. Elsewhere only the in-app number shows. The icon number only updates while the app runs, so after midnight it can show yesterday's number until the app is next opened. The icon number also changes when a reminder arrives: each reminder carries the number of sessions still owed at the moment it is sent, and the app puts its own figure back whenever it comes to the front. The limits are set out under Reminders.

## Updating

The app updates itself the next time it opens with signal. When `apps-script/Code.gs` changes, paste the new file over the old one, run **CFA Review > Set up or repair**, then **Deploy > Manage deployments > Edit > Version: New version** so the web address stays the same. Version 1.2.0 of the script adds the four pace tabs: **Set up or repair** creates them, empty, and never overwrites a value. Version 1.3.0 adds an action, `board`, and no new tab: paste the file, run **Set up or repair**, then deploy a new version. Until then the app says the script needs updating, and nothing else changes.

Version 1.4.0 of the script (app 1.9.0) adds the reminders and five tabs. The steps, in order:

1. Open the study sheet, then **Extensions > Apps Script**. Replace the editor's contents with the new `apps-script/Code.gs` and save.
2. Optional, and recommended, so that Google grants read-only access to the calendar and nothing wider: in **Project Settings**, turn on **Show "appsscript.json" manifest file in editor**. In that file add the `oauthScopes` entry below, keeping every other line, and save. Add it inside the outer braces, with a comma after the line before it. If Set up or repair, the app's sync or the dry run reports an authorization error, delete the `oauthScopes` entry and run Set up or repair again.
3. Reload the sheet and choose **CFA Review > Set up or repair**. It creates the five new tabs, empty, and never overwrites a value. It asks for the permissions new in this version: reading the calendar, and running on a timer. Starting the timer in step 7 may ask again.
4. Choose **Deploy > Manage deployments > Edit > Version: New version > Deploy**. The web address stays the same.
5. Fill in `Reminder Settings` and `Reminder Wording`.
6. Optional: in Docket's sheet choose **Show connection code** from Docket's own menu and copy the code. In the study sheet choose **CFA Review > Reminders: link Docket**, paste it, then **Save** and **Test**.
7. Choose **CFA Review > Reminders: what would go out now** and check the plan and the text. Then choose **CFA Review > Reminders: start timer**.
8. Open the app once on each device with signal. It updates to the newest version.

Version 1.4.1 of the script (app 1.9.2) changes the reminder timer from every five minutes to every fifteen, so a day of timer runs stays far inside the platform's daily allowance for timer-driven scripts. Paste the new `apps-script/Code.gs`, deploy a new version, then choose **CFA Review > Reminders: start timer** again so the timer is re-created at the new interval. Starting it twice leaves one timer. `Last call minutes before end` must now be at least 15, and the plan's times must be at least 15 minutes before `Window end`.

```json
"oauthScopes": [
  "https://www.googleapis.com/auth/spreadsheets.currentonly",
  "https://www.googleapis.com/auth/script.external_request",
  "https://www.googleapis.com/auth/script.container.ui",
  "https://www.googleapis.com/auth/script.scriptapp",
  "https://www.googleapis.com/auth/calendar.readonly"
]
```

In order, these allow this spreadsheet only, outside requests, showing dialogs and menus in the sheet, managing triggers, and reading the calendar without changing it.

## Notifications

Version 1.6.0 added the first part of notifications. The app can ask for notification permission on a device, and the sheet's own script can send one test notification to every device that turned notifications on. The reminders described in the next section use the same sending code and the same device list.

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

## Reminders

Version 1.4.0 of the script adds reminders: notifications that the sheet's timer sends to the devices that turned notifications on. Reminders send nothing until the owner fills in `Reminder Settings`, sets `Reminders on`, and starts the timer from the menu. Setting up the sheet never starts a timer.

### How a day goes

- **The timer.** One timer calls the script every fifteen minutes, so a reminder can go out up to one interval after its planned time. A run outside the sending window does almost nothing and writes nothing. The times and the wording are read in the time zone of the spreadsheet, the same zone the pace ledger uses for today.
- **The slots.** At the first run on or after `Window start`, the script makes the day's rows in `Reminder Log`, one per slot. Slot 1 is the first ask. Slots between are middle reminders. The last slot is the last call, a set number of minutes before `Window end`. A day has at least two and at most eight slots. The times come from `Reminder Plan` when it holds a valid set for the date, and otherwise from `Reminder Settings`.
- **A send.** When a slot comes due, the script runs the pace ledger first, so the text and the number reflect any session already logged, including one written to the sheet without a sync. It then decides what to send, sends once to each device (at most ten) and records the result. A reminder is claimed in the log before it is sent and is never sent twice. A send that no device accepts is tried again on the next run, up to three tries, and then marked missed.
- **Before and after the first session.** Until the day is kept, reminders use the Not kept wording. Once the day is kept, the rest use the Kept wording. The ledger decides what keeps a day: a finished pack, any answer in the log, or a quiz day. A reviews-only sitting therefore also switches the wording, while the icon number still counts only sessions.
- **What stops everything.** When the minimum for the day is met, the open slots are cancelled with the reason `minimum met`, and nothing more is sent that day. When no packs are left, they are cancelled with `no packs left`. At `Window end`, every open slot is marked missed. The first run of a new date marks any open slot of an earlier date missed with `day ended`.
- **Docket and the first ask.** With the Docket link and `Docket starts first ask` set, when Docket shows the Core item just before the morning study item ticked, a first ask planned later is brought forward to that moment, never earlier than `Window start`. Docket has two lists, the Core and "Any time today"; either study item may sit in either list. The script reads Docket for this only while the first ask is still waiting. When no Core item sits before the morning study item (it is first in the Core, or it is in the Any time today list), the script stops reading Docket for this after one read.
- **Calendar holds.** With `Calendar hold` on, a reminder that comes due while a timed event of the default calendar is under way is held until the event ends. All-day events and events the owner declined are ignored, and event titles are never read or logged. The last call is never held. If the calendar cannot be read, the reminder goes out on time and the log says so.
- **Missed times merge into the latest.** If the timer did not run while one or more slots came due, only the latest of them is sent, late, and the others are marked merged into it. A reminder that comes due when the next slot is planned within `Minimum gap minutes` is folded into the next. A held reminder whose event ends after the next slot is due is merged into that slot, so a hold never stacks two reminders. The last call has no later slot and is never merged forward.
- **Pace figures not usable.** If the ledger is off or has no figures for today, the reminder uses the plain wording with no icon number, or is skipped when the log already shows an answer today.
- **Nothing outside the window.** Nothing is sent before `Window start` or after `Window end`, whatever the plan says.

### The Reminder Plan contract

A planning run, for instance a scheduled chat task, may write the day's times and wording into `Reminder Plan`. The script only reads the last 300 rows.

- One row per date and slot. The date is `yyyy-mm-dd`, the slot is a whole number and the time is `HH:MM`.
- The rows of one date are taken as a set. The set is valid when the slots run from 1 upward with none missing or repeated, there are at least two and at most eight, the times strictly increase with the slot, and every time lies within the window and is at least the timer interval of fifteen minutes before `Window end`, otherwise the date's set is rejected. Slot 1 is the first ask and the highest slot is the last call, which is never held.
- If any row of a date fails, the whole date is rejected. The script then uses the times from `Reminder Settings` and writes `plan rejected:` and the reason in each log row of that day.
- The title and body cells, one pair for Not kept and one for Kept, may be blank, and may use the placeholders below. A blank cell falls through to `Reminder Wording`, then to the built-in fallback.
- The slot count and times are fixed when the day's log rows are made, at the first run on or after `Window start`, so the plan must be written before that. A plan written later is not used that day. The wording cells are read again at each send, so wording may be refined later in the day.

### Reminder settings

The labels in column A of `Reminder Settings` are read exactly as written; the Note column repeats each meaning. The values are the owner's own.

| Setting | Meaning |
| --- | --- |
| Reminders on | Yes lets the timer send. Blank or no sends nothing. |
| Window start | Time of day, in sheet time, before which nothing is sent. |
| Window end | Time of day after which nothing is sent. Later than the start, on the same day. |
| First ask time | Planned time of the first reminder. Not earlier than the start. |
| Middle times | Times of the reminders between the first ask and the last call, earliest first, separated by commas. Blank means none. |
| Last call minutes before end | How many minutes before the end the last reminder goes out. The last call is never held for a calendar event. |
| Minimum gap minutes | A reminder that comes due when the next is planned within this many minutes is folded into the next. Blank means no folding. |
| Calendar hold | Yes holds a reminder while a timed calendar event is under way. Blank means yes. |
| Notification title | The title used when the wording leaves the title blank. Blank means the app name. |
| Docket starts first ask | Yes brings the first ask forward once the Core item before the morning study item is ticked in Docket. Blank means yes. |
| Docket morning study item | The morning study item, named as Docket names it. A kept day ticks it. |
| Docket later study item | The later study item, named as Docket names it. A day with the minimum met ticks it. Blank means none. |
| Docket ticks | Yes sets the study ticks in Docket when sessions are logged. Blank means yes. |
| Status | Written by the script: whether the settings are usable, or which labels are missing or wrong. It is rewritten only when its text changes. |
| Docket link | Written by the script: linked, not linked, or the last problem. Never the address or the key. |

The settings are usable when the times parse, the start is before the end, the last call falls after the start, the first ask falls from the start to before the last call, and the middle times increase strictly between the first ask and the last call, and there are at most six middle times. `Last call minutes before end` must be at least the timer interval of fifteen minutes; a smaller value is reported as a settings problem. Otherwise the Status row reads `needs settings:` and the labels, and nothing is planned or sent.

### Reminder wording

`Reminder Wording` has one row for each slot and state: Slot is 1, 2, 3, 4, Last or Any, and State is Not kept or Kept. Setup makes the rows with the Title and Body blank and never overwrites them. The owner may add rows for slots five to seven. For the title and the body separately, the script takes the first of these that is not blank:

1. The cell of the plan row for today and this slot, when the day uses the plan.
2. The wording row for this slot and state; the Last row is used for the last call, and the number for the others.
3. The wording row Any, for the same state.
4. The built-in fallback. The title is the `Notification title` setting, or the app name when that is blank. The body for Not kept is `No session logged today.`, then `Owed today: {owed} of {min}.`, then `Streak: {streak} days.`, one on each line. The body for Kept is `Today is kept.`, then `Still owed: {owed} of {min}.`, then `Pile: {pile}.` The plain body is `No session logged today.`

A placeholder is a name in braces. An unknown name renders blank. Text is split into lines, and a line that held a placeholder that rendered blank is dropped, so a line about a window that is off disappears with it. The title is cut at 100 characters and the body at 300. Lines about losing the streak belong in the Not kept rows only.

| Placeholder | Value |
| --- | --- |
| `{owed}` | Sessions still owed today. |
| `{min}` | The minimum for today. |
| `{target}` | The target for today; blank when the target line is off. |
| `{targetLeft}` | The target less the sessions made, never below zero; blank when the target line is off. |
| `{sessions}` | Sessions made today. |
| `{streak}` | The streak, which is the number of days at stake while the day is not kept. |
| `{longest}` | The longest streak; blank when not known. |
| `{keptMonth}` | Days kept this month; blank when not known. |
| `{pile}` | The packs on the arrears pile. |
| `{pileNext}` | The earliest due date on the pile, as `yyyy-mm-dd`; blank when the pile is empty. |
| `{pileNextDays}` | Whole days from today to that date; blank when the pile is empty. |
| `{pileNextN}` | Packs on the pile with that due date. |
| `{behindLater}`, `{behindEarlier}` | How far behind the later or earlier line, as a rounded whole number that is negative when ahead; earlier is blank when that line is off. |
| `{gapLater}`, `{gapEarlier}` | The same as words: N behind, N ahead or on the line; earlier is blank when that line is off. |
| `{laterDays}`, `{earlierDays}` | Days left in the later or earlier window; earlier is blank when that line is off. |
| `{minRate}`, `{targetRate}` | The daily rates of the minimum and target lines as `Pace Now` gives them; target is blank when that line is off. |
| `{nextPack}` | The ID of the next pack in the main lane; blank when that lane is done. |
| `{reviews}` | Packs learned or parked whose next review is today or earlier. |
| `{left}` | Minutes from now to `Window end`. |
| `{end}` | `Window end` as `HH:MM`. |
| `{slot}`, `{slots}` | This slot's number, and the number of slots today. |

### The Docket link

The link is optional. It lets the script read Docket's state for the first ask and set the study ticks in Docket. It uses the one data action Docket's web app already has, `sync`, and needs no change to Docket.

- **Linking.** **CFA Review > Reminders: link Docket** opens a dialog with one hidden field, where the owner pastes the connection code that Docket's **Show connection code** gives. **Save** checks its shape and stores it, **Test** does one read and reports the Docket version and whether the study items were found, and **Remove** clears it. The field is never pre-filled.
- **Where it is held.** The address and the key are held only in the script's private properties. They are not written to any cell or tab, not returned by any action of the web app, and not shown in the dry run or in the dialog's replies. The `Docket link` row shows only the state.
- **What it reads.** Docket's reply carries the Core list, the Any time today list and today's ticks. The script finds the morning item, the item before it and the later item by name in either list, ignoring case, and notes which Core item sits just before the morning item. When today's ticks include that item, the script records the time it first saw the tick. It reads only while the first ask is still waiting, and at most once per run.
- **What it ticks.** The morning study item is ticked when the day is kept. The later study item is ticked when the day is kept and the minimum is met, and both tick together on a day when the minimum is so small that it is met by the first session. The item positions learned from Docket are trusted for a quarter of an hour. After that, a tick first re-reads Docket's lists and follows on the next timer run, so a tick can arrive one run later, and reordering Docket's lists cannot send a tick to the wrong item. The script looks at today and the two days before, so a session made offline and synced later ticks the right day. It sends the ticks with an empty stamp, which Docket treats as an addition, so the owner's other ticks survive. For today, a tick counts as set only when Docket's reply holds it. The script never unticks, and a tick marked set is never sent again, so an untick by the owner stands.
- **Limits.** One Docket request at most per run, never while the sheet is locked and always after the send pass, so a slow or failing Docket never delays a reminder. At most 60 requests and 20 minutes of waiting a day; three failures in a row pause the link for 30 minutes. Each request makes Docket run its usual sync.
- **Without the link.** With no link stored, the script never calls Docket. The first ask goes at its planned time, `Docket Log` stays empty and the `Docket link` row reads `not linked`. A link that fails changes only `Docket Log` and that row.

### The icon number

Every reminder carries the number of sessions still owed, and the service worker sets the icon number from it where the platform allows it. A reminder with the plain wording carries no number. A reminder is always a visible notification, because iPhone and Chromium browsers require one for every push, so there is no silent update.

| Case | What the icon shows |
| --- | --- |
| The device where the session was made | It drops at once, because the app counts local sessions. |
| Another device | It changes at its next reminder, which carries the fresh count, or when the app is opened there. |
| After the minimum is met | Nothing more is sent, so another device keeps its last number until the app is opened there or the next day's first reminder arrives. |
| After midnight | The same: yesterday's number stays until the first reminder of the day or an open. |

Tapping a reminder opens the app, and a tap takes the owner to the next pack or the due reviews: it starts a session, unless a session is already open there, which carries on. When no next pack is left and reviews are due, the tap opens the reviews. In Settings, a line under the notification switch says the same of the number.

### Permissions this version adds

**Set up or repair** asks for the permissions new in this version: reading the calendar, and running on a timer. Starting the timer may ask again. Outside requests were approved with version 1.6.0, and calling Docket needs nothing new. With the `oauthScopes` list under Updating, the calendar is read-only; without it Google asks for broader calendar access.

### Menu items

All four are under **CFA Review**, after Update pace.

- **Reminders: start timer** makes the five tabs if needed, removes any earlier reminder timer, makes one, and shows the Status. Running it twice leaves one timer.
- **Reminders: stop timer** removes the timer.
- **Reminders: what would go out now** shows the plan, the decision, the title, the body and the icon number for this moment. It refreshes the pace ledger, as Update pace does, and reads the calendar, but sends nothing, writes no log row, calls no Docket and changes no property.
- **Reminders: link Docket** opens the dialog described above.

## Privacy

The repository holds code and invented sample data only. Lesson content, progress, the sheet's address and the connection key exist only in the owner's sheet, its script properties and the owner's devices.

## Development

```
node test/backend.test.js                    # the sheet script against in-memory stand-ins for Google's services
cd test && node server.js &                  # the app and that script on port 8099
cd test && python3 e2e.py                    # the app in Chrome against that script (needs Playwright and Chrome)
cd test && python3 e2e_exam.py               # the computer, tablet and phone exam screens on the sample data
```

The two Python scripts are run from `test/` with the server running.

Fonts: Geist and Bebas Neue, SIL Open Font License 1.1 (see `fonts/README.md`).

## Look

One typeface (Geist), neutral greys and a single teal accent, in light and dark. Settings > Appearance picks Match device, Light or Dark, saved on each device. The exam-style screen on computers and tablets keeps the exam's own look (Arial, grey and green); every step shown inside it, including teach cards, scores and the next-step choice, takes the same exam type and colours.

## Trademark notice

CFA® and Chartered Financial Analyst® are registered trademarks owned by CFA Institute. CFA Review is an independent personal study tool; CFA Institute does not endorse it or check its content. The app uses the marks in plain text only and carries no CFA Institute logo.

# Phone web app plan

Target state agreed with the owner on 2026-12-29. Nothing here is implemented
yet unless "Current state" says so. Work starts after the New Year holidays;
until then only the New Year greeting is touched.

## Owner's decisions

| Question | Answer |
| --- | --- |
| What is VoiceRoom on a phone for? | Messaging first, calls occasionally. Calls get equal weight only if demand shows up or requests become constant |
| The Android app from RuStore (`VoiceRoomMobile`) | Frozen completely: no publication, no updates. The code stays. Nobody but the owner uses it, so there is nobody to migrate |
| What goes into the next releases? | Reliability on phones, a clear installation, better notifications. Reply from a notification was offered and not picked |
| Which goes first? | Reliability was proposed as the first step; the owner did not object |
| When do we offer installation? | Left to the implementer. The owner had to sign in again in the iPhone home screen app and suggested offering installation at sign-in, registration or after a call |
| A friend without an avatar in a notification | A circle with the initial, as in VoiceRoom itself |
| Devices for testing | The owner has an Android phone, an iPhone and a Mac, and wants agents to run the checks |

## Current state

Read from the code on 2026-12-29, not checked on devices:

- The web app has a manifest and Web Push. The service worker always shows
  `/voiceroom-icon-192.png`, and the push payload carries no avatar.
- Avatar files are served by `GET /api/avatars/:key` without a session, so a
  notification can load them.
- iPhones already get installation steps: before signing in from the start
  screen, and in the lobby as soon as it loads. Closing them hides them for a
  week, not for good (`apps/web/src/features/home/model/push-prompt.ts`).
- Android gets no installation offer.

## Platform limits

- **iPhone notifications:** iOS ignores the `icon` option
  ([WebKit bug 280162](https://bugs.webkit.org/show_bug.cgi?id=280162)) and adds
  the "from VoiceRoom" line itself
  ([Progressier](https://intercom.help/progressier/en/articles/13421891-can-i-remove-the-from-app-name-line-from-pwa-push-notifications),
  a vendor, not Apple). Both need a native app with
  [communication notifications](https://developer.apple.com/documentation/usernotifications/implementing-communication-notifications.md).
- **iPhone calls:** reports say a home screen app loses the microphone when the
  screen locks.
- **iPhone session:** the home screen app does not share the Safari session, so
  the user signs in again. The owner saw this on a real iPhone.
- **Android notifications:** an installed web app can show an avatar and
  [its own name](https://web.dev/articles/push-notifications-display-a-notification)
  instead of the browser's. Chrome delivers pushes through Google services, so
  phones without them get none.
- **Android calls:** with the screen off Android silences the microphone after
  one minute; see "Android check" for the measurement.

## Android check, 2027-01-02

One phone (Xiaomi POCO X3 NFC, Android 12, Chrome 159) against the dev stand.
The iPhone is not checked yet.

| Check | Result |
| --- | --- |
| Push with Chrome in the background, screen off, Chrome unloaded | 1.2 s, 1.0 s, 2.2 s |
| Tap on a notification | Opens the right chat |
| Installation from the Chrome menu | 6 s; session and notification permission carry over |
| Installed app, screen off (simulated battery power) | The microphone is silenced after 60 s (seen twice), audio stops by 85 s, and the phone leaves the call by 2 min 30 s |
| Screen on again after 9 min | The call and the microphone come back by themselves in a few seconds |

Not checked: a call in an ordinary Chrome tab with the screen off, whether the
phone keeps hearing others during the first minute, and other phones.

Problems found:

1. The first push subscription disappeared from the server while the switch
   stayed on, and five messages were not delivered. The likely cause is a 404 or
   410 from the push service; the server did not log it. Not reproduced since.
   An open app does not register again when it returns to the foreground.
2. The notification permission request hides behind Chrome's password offer after
   sign-in. Dismissing it shows a red error.
3. Granting the microphone after our timeout leaves the person in the call
   without it until they press the microphone button.
4. Call controls appear only on a tap on a tile, not on the empty space.
5. A phone in landscape gets the desktop layout.
6. «Создать коды» and «Позже» on the «Вы» screen almost touch.
7. To confirm: closing the keyboard after a reply may scroll the chat back to
   «Новые сообщения».

## Release 1: reliability

1. Check sign-in, messaging, pushes and calls on the owner's Android phone and
   iPhone, and fix what is found.
2. Fix the problems listed in "Android check".

Android is driven over adb. The iPhone is driven from the Mac, probably through
iPhone Mirroring; its requirements and the macOS and iOS versions are still to
be checked. Microphone and screen lock checks on the iPhone are likely to need
the owner's hands.

## Release 2: installation

| Where the person is | What we show |
| --- | --- |
| iPhone, sign-in or registration screen | A line offering to install first, to sign in once and get notifications, with step-by-step instructions. Signing in from the browser stays possible |
| iPhone, already signed in to Safari | The offer after the first message or call, with a warning that they will sign in once more |
| Android | An install button after the first message or call. Check on the phone that the session carries over |
| Opened a room link | Nothing before the call |

A refusal is final: the offer does not come back, and the entry stays in
settings. The first launch after installation offers to turn notifications on.

The session is not passed to the iPhone app through a link: a sign-in token in
a URL puts the account at risk.

## Release 3: notifications

1. The API adds the sender's avatar to the push payload (`packages/shared`
   first).
2. The service worker shows it on Android and in Chrome on a computer.
3. A sender without an avatar gets a circle with the initial in their colour,
   drawn as an image.
4. The iPhone notification keeps its current look.

Proposed, not confirmed by the owner: keep the avatar when the notification text
is private, because the sender's name is visible there already.

## Not now

- A native iPhone app. It needs a paid Apple Developer account.
- Reply from a notification.
- Avatars in the notifications of VoiceRoom R and the Electron app.

## To start

1. The owner connects the Android phone over USB with USB debugging on.
2. The owner tells the macOS and iOS versions and whether iPhone Mirroring
   opens; then the Mac is connected to T3 Code.

# Store listing

Character limits are the stores' own; the counts here were checked.

## Name

**AuthDeck** (8 characters; both stores allow 30)

## Subtitle (App Store, 30 max)

Keys and 2FA for your computer

(30 characters)

## Short description (Google Play, 80 max)

Keys for your computer, 2FA codes it types, .env secrets your phone approves.

(77 characters)

## Full description (both stores, 4000 max)

AuthDeck turns a spare phone or tablet into a deck of keys for the computer you work on. Tap a key and your computer opens an app, presses a shortcut, types a snippet, runs a command or opens a link.

AuthDeck works together with AuthDeck Agent, a free app for macOS, Windows and Linux. The agent runs on your computer and carries out what the keys ask. You pair the two once by scanning a QR code or typing a six-digit PIN, and after that they talk directly over your own Wi-Fi. There is no account, no sign-up and no server in between.

What a key can do:
- Open an app, picked from the apps installed on your computer.
- Press a keyboard shortcut, optionally bringing a particular app to the front first.
- Type a snippet of text.
- Run a command in a new terminal window, or in the background and show you its output and exit code.
- Open a link, a file or a folder.
- Do several of these in a row.

You start with four pages of keys (Code, Git, Run and Apps) set up for VS Code on your system, and one for 2FA codes. Tap Edit to move keys around, change what they do or add your own. AuthDeck can also switch pages for you when you change apps on your computer.

A small dot on each key shows how its last action went. There are three colour schemes: Paper, Ink and Tide.

A built-in authenticator:
- 2FA codes are made on your phone or tablet, and work with no network.
- Tap a code's key and AuthDeck types it on your computer, digits only.
- Add accounts by scanning a site's QR code, typing the key, or moving them over from Google Authenticator. Steam Guard codes work too.
- Your accounts live in an encrypted vault on your phone or tablet. Your computer keeps an encrypted backup of it, but it can't read your codes.
- Every change to the vault is signed, so nothing can be added or changed behind your back.
- A 12-word recovery phrase restores the vault on a new phone or tablet, and shuts out the old one.
- Lock codes behind Face ID, your fingerprint or your passcode.

Send files, both ways:
- Send photos, videos and any other file from your phone or tablet to your computer, and from your computer back. On Android, AuthDeck is also in the Share menu of other apps.
- Files go straight over your own Wi-Fi, encrypted, with no cloud in between. If the Wi-Fi drops, the transfer carries on where it stopped.
- Your phone asks before it saves a file, unless you tell it not to for that computer. Nothing is ever overwritten.

Env sets, for a project's .env secrets:
- A set is one file in your project's git repo. Variable names are readable; values are encrypted so that only member phones and tablets can open them.
- Your phone approves every use. Run a command with the authdeck command on your computer, tap Allow, and the values go into that one process. Allow for 15 minutes to skip the tap for the next runs on that computer.
- Every change is signed by the device that made it, and the app shows who changed what from the git history.
- Add your own devices with a six-digit check code, and teammates after comparing six key words.
- Removing someone makes a new key and lists the variables to change at their providers.

Works with Groundwork, the work tracker:
- Allow your Groundwork in AuthDeck Agent, and its Deck page shows your keys and presses them, with a PIN you type once. It never sees what is behind a key, and never a code.
- Put keys such as New item or My work on your phone.

Privacy: we collect nothing, and there is no account and no server of ours. Your keys, settings, codes and env values stay on your devices, and what you send from the app goes only to the computer you paired, over an encrypted connection. Env set files stay in your own project, or in a Groundwork project you connect; you decide where they go. A website sees keys of yours only after you allow it. The camera is used only to scan QR codes.

AuthDeck needs AuthDeck Agent running on a computer on the same network. Download it free from https://authdeck.in/authdeck.

## What's new (App Store 4000 max, Google Play 500 max)

A new look: cool paper and evergreen, clear type, and a dark scheme called Ink.
Send photos, videos and files between your phone and your computer, straight over your Wi-Fi.
Your deck in Groundwork: allow it once in AuthDeck Agent, and press your keys in the browser.
AuthDeck Agent can show the deck on the computer itself, with no phone.
Your keys, settings and codes stay as they are. Update AuthDeck Agent on your computer too.

On Google Play only, add this line at the end (App Review doesn't want other phone systems in these texts):

QR codes are now read without Google's reader.

## Keywords (App Store, 100 max, comma separated, no spaces)

2fa,authenticator,totp,macro,keypad,shortcut,hotkey,dotenv,secrets,developer,terminal,command

(93 characters)

## Category

| Store | Primary | Secondary |
| --- | --- | --- |
| App Store | Developer Tools | Productivity |
| Google Play | Productivity | (Play has one category) |

## Version

0.6.0 (iOS build 11, Android versionCode 11).

## Support URL / website, privacy policy and contact

| Field | Value |
| --- | --- |
| Website and support URL | https://authdeck.in/authdeck (also where AuthDeck Agent is downloaded) |
| Privacy policy URL | https://authdeck.in/privacy/ |
| Contact email | hello@authdeck.in |

The App Store requires a support URL; Play asks for an email and takes a website.

## Graphics (Google Play)

| Asset | File |
| --- | --- |
| App icon | `play-icon.png` (512 × 512) |
| Feature graphic | `play/feature-graphic.png` (1024 × 500) |
| Phone screenshots | `play/screenshots/phone-01.png` to `phone-06.png` (1080 × 1920) |
| 10" tablet screenshots | `play/screenshots/tablet-01.png` to `tablet-03.png` (1600 × 2560, 2560 × 1600) |

`README.md` lists what each screenshot shows.

## Age rating

### App Store (age rating questionnaire)

Answer **None** or **No** to every item:

| Question | Answer |
| --- | --- |
| Cartoon or fantasy violence, realistic violence, prolonged graphic or sadistic violence | None |
| Profanity or crude humour | None |
| Mature or suggestive themes | None |
| Horror or fear themes | None |
| Medical or treatment information | None |
| Alcohol, tobacco or drug use or references | None |
| Simulated gambling, gambling, contests | None / No |
| Sexual content or nudity, graphic sexual content | None |
| Unrestricted web access (an in-app browser) | No (links open on the paired computer, not in the app) |
| User-generated content shared with other users, messaging or chat | No (env sets are shared through the user's own git repository, not through the app; the app has no way to send anything to another person) |
| Advertising | No |
| Parental controls, age assurance | No |
| Made for kids | No |

Result: **4+**.

### Google Play (IARC questionnaire)

- Category: **Utility, Productivity, Communication, or Other**.
- Violence, fear, sexuality, language, controlled substances, crude humour, gambling: **No** to all.
- Does the app let users interact or exchange content with other users? **No.** Env set files reach teammates only through the user's own git repository; the app itself sends nothing to another person.
- Does the app share the user's current physical location with other users? **No.**
- Does the app allow users to purchase digital goods? **No.**
- Does the app contain or promote unrestricted internet access (such as a browser)? **No.**

Result: **Everyone / PEGI 3 / USK 0**.

## Pricing

Free, no in-app purchases, no ads.

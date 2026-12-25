# AuthDeck privacy policy

Effective 24 December 2026. Applies to the AuthDeck app for iPhone, iPad and Android, and to AuthDeck Agent for macOS, Windows and Linux.

## The short version

We collect nothing. There's no account, no analytics of ours, no advertising, and no server of ours between your devices. Everything the app and agent do happens between your phone or tablet and the computers you pair it with, or, if you use the computer deck, inside your computer. Files you send between your phone and your computer go directly between the two over your local network, never through any server, and AuthDeck never sees them. Env sets add an encrypted file to your own project, which you share through your own git repository, or through a Groundwork project you connect, if you choose to. A website sees keys of yours only once you put its address on a list in AuthDeck Agent. The app sends nothing to anybody else, on iPhone and on Android.

## What stays on your phone or tablet

The app keeps these on your device:
- your keys, pages and settings
- the computers you've paired, with each one's public key
- the icons of the apps on your computers, saved so keys can show them without asking the computer again
- this device's own keys: the key it uses to connect to your computers, the keys that sign and open your 2FA vault, and the keys that sign and open your env sets. These are stored in the iOS Keychain or the Android Keystore, can only be read while the device is unlocked, and are kept out of device backups.
- an encrypted copy of your 2FA vault, so codes work without a network
- a copy of each env set this device is a member of (or was removed from, until you delete it), with its values encrypted, and the set's key, which opens with the vault and locks with it

Your 2FA secrets and codes are decrypted only in the app's memory while the vault is unlocked, and are wiped from memory when it locks. Env set values are decrypted only to show one you tap, to sign a change, or to release them to a computer you allowed.

None of this is sent to us or to anyone else. Deleting the app removes what it stored. If you export a deck backup, the file goes wherever you choose to save or send it.

## What stays on your computer

AuthDeck Agent keeps on your computer:
- its own settings and connection key
- the list of devices you've paired
- the icons of your installed apps, saved so it doesn't have to draw them again
- your 2FA vault folder
- the env set files in your projects (`.authdeck/<set>.env`), which it writes when your phone or tablet makes a change, and the list of project folders it has seen them in
- files your devices send it, in the folder you chose for them; while a transfer runs, its record and the half-received file; and short records of files that arrived and of files that wait for your phone or tablet (see "Files you send")

While it runs, the agent window lists the recent actions your devices sent, without 2FA codes or other secrets. The list is kept in memory only and is gone when the agent quits.

The vault folder is an encrypted, signed backup of the vault on your phone or tablet. The agent can't read your 2FA secrets; only your device, or your recovery phrase, can open them.

## The computer deck

The computer deck is the AuthDeck app in a window of AuthDeck Agent, for using AuthDeck without a phone or tablet. If you use it, it keeps on your computer what the app keeps on a phone or tablet:
- your keys, pages and settings, in the deck window's own storage inside AuthDeck Agent's folder
- the pairing with the agent on the same computer
- the deck's own keys: the key it uses to connect to the agent, the keys that sign and open your 2FA vault, and the keys that sign and open your env sets. These are sealed in one file with your computer's key store: the Keychain on a Mac, Windows' data protection, or your Linux keyring.
- an encrypted copy of your 2FA vault, and a copy of each env set it is a member of, with values encrypted
- if you set an app lock passcode, a salted hash of it (never the passcode itself) and a count of wrong tries, sealed the same way

All of this stays on your computer, in your AuthDeck folder and AuthDeck Agent's own folder. None of it is sent to us or to anyone else; the deck talks only to the agent on the same computer. Anyone who can sign in as you on the computer, and on Windows and Linux any program running as you, may be able to read the deck's keys. The deck's app lock stops someone using the deck window, not someone with full use of your unlocked account. A phone or tablet keeps the keys apart from the computer.

## Env sets

An env set keeps a project's `.env` secrets in a file inside that project. Its values are encrypted with a key that only the phones, tablets and computer decks you made members can open, and every line is signed by the device that wrote it. The agent never holds that key, though a computer deck on the same computer does.

The file also holds, readable by anyone who can read your project: the variable names, each member's label: the person's name, which the app asks for once, and the device's name, such as "Maya Rao · Pixel 8", each member device's public keys, and when each line was changed and by which device. A teammate asking to join adds a request file with their label and public keys. Sets owned by the same person also show the same recovery key id, so someone who can read several of your repositories can tell those sets have one owner.

AuthDeck never commits, pushes or uploads these files, and never contacts a git host. You commit and push them with your own git, to a repository you chose, like any other file in your project, and teammates read them from their copy. Who can see the file is decided by who can read that repository. Nothing goes through us.

If you connect a folder to a Groundwork project with `authdeck env connect`, that project keeps the set files in place of the repository. AuthDeck Agent then sends the locked file, and the requests of teammates who ask to join, to the Groundwork address you connected, and fetches them from there. The file holds the same as in a repository: values stay encrypted, and what is listed above as readable can be read by whoever may read the project's secrets page there. Nothing is sent to Groundwork until you connect a folder.

When a computer asks for a set's values and you allow it, your phone sends them to that computer only, encrypted for the one command you allowed (or, with "Allow for 15 minutes", for AuthDeck Agent's memory, where they stay until the 15 minutes end, the set file changes, the computer locks or sleeps, or the agent stops). The computer then has them in plain text, in that command, or in a `.env` file if you asked for one. When you send changes from your computer, the new values travel to your phone over the encrypted connection, and the phone encrypts and signs them.

## Files you send

You can send files from your phone or tablet to your computer, and from your computer to your phone or tablet. Files go directly between your phone and your computer over your local network and never through any server; AuthDeck doesn't see them, and nobody else gets a copy. The connection is encrypted, and your phone checks that it reaches the computer it paired with before any file moves. Only the device you paired can send to or fetch from your computer, and it can fetch only the files you chose to send it.

- **On the phone or tablet,** AuthDeck reads only the photos, videos and files you pick, or share to it from another app, and only to send them. Received files are saved in Downloads/AuthDeck on Android, and on iPhone and iPad in the AuthDeck folder of the Files app (On My iPhone or On My iPad → AuthDeck), where you can open, move or delete them. While a transfer runs, AuthDeck keeps a small record of it (the file's name, size, which parts are done, and which computer it's for), deleted when you clear the transfer. Files that wait to start, or couldn't be moved, are listed on the device too (name, size, where the file is, which computer, and why it didn't move) until they are moved or you remove them; if they have waited more than a day, AuthDeck asks before it goes on. Of photos and videos you choose, AuthDeck first makes a copy in its own cache, and deletes it when your computer has the file or you cancel it. On iPhone and iPad, a file shared into AuthDeck is copied into the app until its transfer ends, then deleted.
- **On the computer,** received files are saved in `Downloads/AuthDeck` in your home folder, or the folder you choose. They are marked as downloaded from the internet (macOS quarantine, or Windows' Mark of the Web), so your system checks apps and scripts from your phone before they run, as it would a download from a website. While a transfer runs, AuthDeck Agent keeps a record of it and the half-received file; an unfinished transfer is deleted after a week. So that a dropped connection or a restart loses nothing, it also keeps a short record of each of the newest 100 files that arrived (name, size, checksums, folder and which device sent it) for a day, and of each file you put up for your phone or tablet that it has not taken yet (where the file is, its name and size, and which device it is for) until the phone takes it or says no, or it expires, at most a day after the phone last took a file. If AuthDeck Agent isn't running then, they are deleted the next time it runs. The agent's log names each file received and the device it came from.
- **Android permissions for transfers:**
  - Notifications (Android 13 and later asks): to show a transfer's progress, with Pause and Stop, while it runs. If you say no, transfers still run.
  - Running user-initiated jobs (`RUN_USER_INITIATED_JOBS`, granted at install): so a transfer you started can keep going when you switch apps or turn off the screen. On Android 13 and older, a foreground service and a wake lock do the same job.

  Saving into Downloads/AuthDeck goes through Android's own file store, which needs no storage permission.
- **Photos on iPhone and iPad:** if iOS asks whether AuthDeck may access your photos, AuthDeck uses that only to read the photos and videos you pick to send.

## Websites you allow

AuthDeck Agent has a list of websites that may show your deck. It is empty until you add an address, and a browser on your computer is let in only with a PIN the agent shows for that website. While a website is on the list, your phone, tablet or computer deck gives the computer its keys, except those with two-factor codes or secret text. The website gets the name of your computer, the names of your pages, the name of the device each page is from, each key's name, sign and colour, when it was last pressed and how that ended, and the names of the project folders you added. When it presses a key that runs a command in the background, it also gets the end of what the command printed. When it starts or wraps up work in a folder, it gets the branch, the commits made on it and how much changed. It never gets what a key does, where a folder is, a two-factor code or anything from your vault.

A website on the list can offer keys of its own to your phone. When you press one, the agent tells that website which key it was. Take a website off the list, and its browsers are cut off and the keys kept for websites are deleted once none is left.

What a website does with what it gets is up to that website, so read its own privacy policy.

## What travels over your network

When you press a key, the app sends the action to your paired computer, for example "open this app", "run this command" or "type this code". The computer carries it out and sends back the result. So that you can put apps on keys, the agent sends the app the list of apps installed on your computer, with their icons.

Every connection between the app and your computer is encrypted, and both ends prove who they are before anything else is sent. This traffic goes only to the computers you pair with, never through any server of ours.

When another of your devices joins an env set, the two devices' names and the set's name pass through your computer in plain text, so both screens can show them.

When a 2FA key is tapped, only the code's digits are sent, to be typed on your computer. The agent never logs, shows or keeps them.

When you send a file, its name, size and contents go to the other device, over a second encrypted connection to your computer (described under "Files you send").

To find your computer, the app looks for the agent on your local network.

## Camera

The app uses the camera only to scan QR codes:
- the pairing code that AuthDeck Agent shows
- the 2FA setup codes that websites show
- the export codes from Google Authenticator

Images are read on your device and are not saved or sent anywhere. On Android the app reads the codes itself, with the open source library ZXing. The 2FA secret read from a QR code is stored encrypted in your vault. You can pair by PIN and type 2FA keys by hand, and never grant camera access. The computer deck doesn't use the camera.

## Face ID, fingerprint and passcode

If you turn on app lock, AuthDeck asks for Face ID, your fingerprint or your device passcode before it shows codes. The operating system does that check, and the app only learns whether it passed. AuthDeck never sees or stores your face, fingerprint or passcode.

On the computer deck, app lock uses Touch ID on a Mac that has it; macOS does the check and AuthDeck only learns whether it passed. Elsewhere, you set a passcode for the deck, and AuthDeck keeps only a salted hash of it on your computer, as described under "The computer deck".

## Screenshots and clipboard

AuthDeck blocks screenshots and screen recording while your recovery phrase is on screen, and while a sheet shows or takes an env set value. It reads the clipboard only when you tap a paste button: "Paste all 12" while restoring a vault, or the paste key when typing a pairing PIN. It writes to the clipboard only when you copy a command's output, and, on the computer deck under Linux with Wayland, when you press a 2FA key: the code is copied for you to paste, because the deck can't type it there. The computer deck hides its window from screenshots and screen sharing while your recovery phrase or an env set value is on screen, on macOS and Windows; on macOS this may not stop every capture tool, and on Linux the deck can't do it at all. On Linux, a 2FA code the deck copies can also be kept by clipboard history or sync tools you run (such as Klipper, GSConnect or KDE Connect); AuthDeck's 30-second clear can't remove those copies, and AuthDeck never sends them anywhere.

## Local network (iOS)

iOS asks whether AuthDeck may find and connect to devices on your local network. That's how it reaches the agent on your computer; without it, the app can't connect.

## Children

AuthDeck is not directed at children, and we collect no personal information from anyone, of any age.

## Third parties

We put no analytics, advertising, crash reporting or tracking into the app or AuthDeck Agent, and neither of them checks for updates. No library in them reports to its maker. The Android app contains no part of Google's ML Kit, Play services or Firebase.

Older versions were different. Up to version 0.5, the Android app read QR codes with Google's ML Kit, which sends Google technical data about itself ([what it sends](https://developers.google.com/ml-kit/android-data-disclosure)). It also asked the Play services on the phone for Google's newest emoji font. And up to version 0.5, the browser engine inside AuthDeck Agent fetched a spelling dictionary from a server of Google the first time it started on Linux, and by its maker's description on Windows. The pictures from the camera, your keys and your codes were never part of any of this.

## This website

AuthDeck is downloaded from https://authdeck.in/authdeck. The same website is Groundwork's, and what it keeps and does is in the privacy policy published there, at https://authdeck.in/privacy/.

## Changes

If this policy changes, the new version will be posted at https://authdeck.in/privacy/ with a new effective date. If we ever start collecting any data, the policy will say so before the version that does it is released.

## Contact

Questions about this policy: [hello@authdeck.in](mailto:hello@authdeck.in)

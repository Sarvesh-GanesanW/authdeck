# Changes

What is new in each version of AuthDeck and AuthDeck Agent. AuthDeck Agent is on
[GitHub](https://github.com/Sarvesh-GanesanW/authdeck/releases).

## AuthDeck Agent 0.7.1

This one is for your computer and closes two security holes. Please install it over the version you have.
Your keys, settings and paired devices stay, and the app on your phone or tablet stays as it is.

- Somebody in the same network could bring the agent's connection to your phone to a stop from outside.
- On Windows, a program named git that lay inside a project folder could be started instead of the real
  one. Now only the git on your PATH is used.

## 0.7.0

This one is for your phone or tablet. Install it over the version you have; your keys, settings, codes
and paired devices stay. AuthDeck Agent for Windows, Mac and Linux carries the same number now and works
as 0.6.1 did, so there is no hurry to install it again.

**Sheets and pages follow your finger.** You can pull a sheet down from anywhere on it, catch it while it
still moves, and change your mind. The pages of the deck stay closer to your finger, and a slow swipe
turns the page as surely as a quick one. The vault and the pairing page slide in over the deck and slide
out again. Menus, messages and new keys come and go softly.

**Quicker on older and cheaper phones.** On Android the start picture stays until your deck is drawn, so
you no longer look at an empty page in between. The app also listens to you much sooner after that.
Before, it could stand still for some seconds while it checked a vault with many accounts. Swiping
between pages, unlocking the vault and going through long lists take much less work now. Your keys
answer quickly while the vault is open too. Before, the app went through the whole vault again every
time you pressed one.

**Codes run evenly.** The ring beside a code empties without jumps, and a code makes room softly for the
next one.

**Files on their way.** The line of a file runs on evenly, and its numbers change once a second, so you
can read them.

**Also better.** You can press two keys at the same time. If you touch the deck right after a swipe, it
stays on the new page. The key of an account you just added no longer looks pale, and a key that failed
once no longer flashes again whenever you come back to its page. On Android 15 and later the last word
of a text no longer goes missing. If you change the text size of your phone while AuthDeck is open, the
app stays connected to your computer. App lock now holds from the very first moment after the app
starts. If you turned animations off on your device, everything is in its place at once.

## 0.6.2

This one is for your phone or tablet. Install it over the version you have; your keys, settings, codes
and paired devices stay. AuthDeck Agent on your computer stays at 0.6.1.

**Pairing says what to do.** The first step is now to open AuthDeck Agent on your computer, and the app
says where to get it if it isn't there yet. If the computer shows your paired devices and no code, the
app names the button to press. Before, it showed a command that only works for developers.

**When your computer can't be reached,** the app tells you what it noticed:

- The computer seems to be on, but AuthDeck Agent isn't open. Open it, then try again.
- Nothing came back. Check that AuthDeck Agent is open and that both devices are on the same Wi-Fi.
  Some routers keep devices apart even then, so the app now names the way round it: connect the
  computer to your phone's hotspot, then scan the QR code.
- The connection broke off halfway. Try again.
- Something is at the address you typed, but AuthDeck Agent didn't answer. Try again.

**Also better**

- The Windows firewall is only mentioned when your computer runs Windows, or when the app can't know.
- On an iPhone or iPad, the app names the setting that can keep it off your network.
- When you forget a computer, the app says where to unpair this device on it: with the Unpair button in
  the AuthDeck Agent window.
- With animations turned off on your device, the pairing page no longer comes up blank now and then.

## 0.6.1

Install it over the version you have, on your computer and on your phone or tablet. Your keys,
settings, codes and paired devices stay.

**Every file arrives.** When you sent many files at once, some were turned away and never came. Now
each one waits its turn. If the phone sleeps, the Wi-Fi drops, your computer restarts or you close
AuthDeck in between, the rest go on once both are open and connected again. From your computer you can
send up to 1,000 files at a time; before, it was 64.

**You see what waits.** Transfers says how many files are waiting, and for what. A file that can't be
moved stays in the list with the reason, and one button tries all of them again.

**Many small files go faster.** On Android each file used to wait a moment for nothing before it set
off, opened a connection of its own, and made the app read its whole list again. All of that is gone.

**Photos and videos.** Your phone first makes a copy of the ones you choose, which can take a while.
AuthDeck now says so at once and lets you cancel, and it deletes the copies when your computer has the
files.

**Also better**

- A file that changes on your phone while it is being sent no longer arrives half old and half new.
  AuthDeck tells you, and Try again sends it the way it is then.
- When the connection broke in the very last moment, a file that had arrived could show as failed. It
  now shows as what it is.
- When a file stands still, Transfers no longer keeps showing the speed and the time left from before.
- A phone without any free space no longer holds up the files that wait.
- On an iPhone or iPad, stopping a file on its way to the computer could close the app. It no longer
  does.
- Many files that arrive together are two notifications on your computer, no longer one for each file.

**Good to know**

- It works with an older app or an older agent too. For everything above, update both.
- Files from your computer wait 10 minutes for a phone that has taken none of them.

## 0.6.0

Install it over the version you have, on your computer and on your phone or tablet. Your keys,
settings, codes and paired devices stay.

**A new look.** Cool paper and evergreen, clear type and signs, and a new logo, in the app and in
AuthDeck Agent. There are three colour schemes: Paper, Ink for the dark, and Tide. The keys you made
keep their place, sign and colour.

**No phone needed.** Click "Open a deck here" in AuthDeck Agent and the deck opens in a window on your
computer, with your keys, your 2FA codes and your env sets. A key acts on the app you were in before.
A phone is still the safer place for codes; [the guide](docs/computer-deck.md) says why.

**Send files.** Photos, videos and any other file, from your phone or tablet to your computer and back,
straight over your own network. If the Wi-Fi drops, the transfer carries on where it stopped. In a
terminal it is `authdeck send photo.jpg`.

**Your deck in Groundwork.** Click Websites in AuthDeck Agent, add the address of your Groundwork and
type the PIN there. Its Deck page then shows your keys and presses them. It never sees what is behind a
key, and never a code. You can have it ask on your computer before a key runs a command, start work on
an item from the browser, and put keys of Groundwork on your phone.

**Env sets without a repo.** A Groundwork project can carry a project's env sets in place of the git
repo. The values stay locked, and your phone still says yes to every use.

**Better on Windows**

- `authdeck env run` hands npm, npx and other batch files their arguments exactly as you typed them. If
  Windows would change one, it says so and starts nothing.
- Starting at sign-in works for every user name, also with letters such as é or 工.
- What a command prints keeps its letters in every language.
- The pictures of your programs show up on computers where they were missing.

**QR codes without Google.** The Android app reads QR codes by itself now, without Google's reader.
Until now that reader sent Google technical data about itself; the pictures always stayed on the phone.
The app also no longer asks Play services for a newer emoji font at every start. No part of ML Kit, Play
services or Firebase is left in it, and it is about a sixth smaller. If the camera can't be opened, the
scanner now says so, and the pairing code stays out of screenshots and the recent apps.

**Nothing fetched from outside.** Up to now the browser engine inside AuthDeck Agent fetched a spelling
dictionary from a server of Google when it first started, on Linux and, by its own description, on
Windows too. That is switched off, and the windows of AuthDeck Agent can look up no other computer.

**Good to know**

- Files need version 0.5.0 or newer on both sides, and the deck in Groundwork needs 0.6.0 on both.
  Everything else goes on working with an older app or an older agent.
- On Windows, a program in the folder you are in needs `.\` in front:
  `authdeck env run -- .\build.cmd`.
- On Windows and Linux the computer deck is new. If something isn't right there, please
  [tell us](https://github.com/Sarvesh-GanesanW/authdeck/issues).

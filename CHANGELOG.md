# Changes

What is new in each version of AuthDeck and AuthDeck Agent. Downloads are on
[authdeck.in/authdeck](https://authdeck.in/authdeck#download).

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

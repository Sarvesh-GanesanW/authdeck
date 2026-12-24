# AuthDeck agent

The agent runs on your computer (macOS, Windows or Linux) and does what the keys on your tablet or
phone ask for: it opens apps, presses shortcuts, types text, runs commands, and opens links, files
and folders. It also tells the AuthDeck app which apps you have installed.

There are two ways to run it. Most people should install the **AuthDeck Agent** desktop app. It
sits in the menu bar or system tray, shows the pairing code in a window, and lists your devices
and what they ran. If you'd rather run it from a terminal, or on a machine without a desktop app
build, use the command-line agent. Both are the same agent underneath, with the same settings
file, so use one or the other, not both at once: the second one to start finds the port taken.

## The desktop app

Download the installer for your system from
[authdeck.in/authdeck](https://authdeck.in/authdeck#download):

| System | File |
|---|---|
| macOS, Apple silicon | `AuthDeck-Agent-<version>-mac-arm64.dmg` |
| macOS, Intel | `AuthDeck-Agent-<version>-mac-x64.dmg` |
| Windows | `AuthDeck-Agent-<version>-win-x64.exe` |
| Linux | `AuthDeck-Agent-<version>-linux-x86_64.AppImage` or `AuthDeck-Agent-<version>-linux-amd64.deb` |

The builds aren't signed by Apple or Microsoft, so the first launch takes an extra step. On macOS,
if it says the app can't be opened, go to System Settings → Privacy & Security and click Open
Anyway. On Windows, SmartScreen may say it protected your PC; click More info, then Run anyway.

Open the app and it shows a QR code, the computer's address and a 6-digit PIN. In the AuthDeck app,
scan the code, or pick the computer from the list and type the PIN. The tablet and the computer
have to be on the same network.

The code and the PIN work only while that pairing view is on screen, for up to 10 minutes: the
window counts down ("Pairing open for 9:41"). Hiding or minimizing the window closes pairing, and
so does running out of time; press Open pairing (or New PIN) for a fresh code. A pairing closes it
too: one device per window. Each time pairing opens or closes makes a new code and PIN, so one you
saw earlier never works again. To pair another device later, use Pair another device in the window or Pair a device in the
menu bar or tray menu.

Closing the window doesn't stop the agent. It keeps running in the menu bar (macOS) or the tray
(Windows and Linux), and you quit it from there. Many Linux desktops, GNOME among them, show no tray:
there, open AuthDeck again to bring the window back, and quit with **Quit AuthDeck Agent** under the
gear in the window. The switch at the bottom of the window starts it
when you sign in. Once a device is paired, the window lists your devices, lets you unpair any of
them, and shows what each key press did. The right mouse button on a device or a file opens a menu
with what you can do with it. On macOS and Windows you can also pick where command keys run: Terminal
or iTerm, or Command Prompt, Windows PowerShell or PowerShell 7.

No phone? Choose “Open Deck” in the menu bar or tray menu, or “Open a deck here” in the
window. That opens the computer deck, a window with your keys that pairs with the agent when you
open it. When you unpair it (or reset it, or remove it from a phone), the deck window closes and
this window shows your devices, where you choose "Open a deck here" or "Pair another device". The
deck never pairs by itself: asked any other way, it pairs only after you confirm "Pair this deck
with AuthDeck Agent?".
Keys you click there act on the app you were in before. It can also hold your 2FA codes and answer
env set requests. [The computer deck](computer-deck.md) explains how, and what it costs in safety.

## The command-line agent

The command-line agent is a single file, `authdeck-agent.cjs`, and needs Node.js 18 or newer.

1. Install Node.js from https://nodejs.org or your package manager.
2. Build the file once from this repo: `cd agent && npm install && npm run build`. Copy
   `agent/dist/authdeck-agent.cjs` to wherever you want to keep it.
3. Start it with `node authdeck-agent.cjs`.
4. It prints the computer's name, its network addresses and the key words. To pair a device, run
   `node authdeck-agent.cjs pair` in a second terminal while the agent runs. That terminal shows a
   PIN and a QR code for 10 minutes; pair the same way as with the desktop app. It closes pairing
   as soon as a device pairs, when the 10 minutes are up, or when you press Ctrl+C, close that
   terminal or stop the command. The agent's own
   output and its log never show the PIN or the code.

Leave it running while you use AuthDeck, and press Ctrl+C to stop it.

### Starting it when you sign in

```
node authdeck-agent.cjs autostart enable    # or: autostart disable
```

On macOS this adds a LaunchAgent at `~/Library/LaunchAgents/dev.authdeck.agent.cli.plist` and writes
its output to `~/.authdeck/agent.log`. On Windows it puts `AuthDeck Agent.vbs` in your Startup
folder, which starts the agent without a window. On Linux it adds
`~/.config/autostart/authdeck-agent.desktop`, which starts inside your desktop session so xdotool
can reach the display.

Run the command from where you'll keep the file. Autostart remembers the file's current location
and the Node.js you ran it with, and it takes effect the next time you sign in.

### Other commands

```
node authdeck-agent.cjs --port 50000      # use another port (default 47474)
node authdeck-agent.cjs --dry-run         # log what each key would do, do nothing
node authdeck-agent.cjs pair              # open pairing for 10 minutes: PIN and QR code
node authdeck-agent.cjs devices           # list paired devices
node authdeck-agent.cjs devices --revoke-all
node authdeck-agent.cjs --help
```

## Settings

Settings and paired devices live in `~/.authdeck/agent.json`, or `%USERPROFILE%\.authdeck\agent.json`
on Windows. The desktop app and the command-line agent share this file. In it you can set
`"terminal": "iTerm"` on macOS, or `"shell": "powershell"` or `"pwsh"` on Windows; the desktop app
changes the same values from its window. Set `AUTHDECK_HOME` to keep everything in another folder.

Two settings are for [file transfer](file-transfer.md): `"transferPort"` (47475 unless set) is
the port file bytes use, and `"receiveDir"` is where files from your devices are saved,
`~/Downloads/AuthDeck` unless set. The desktop app's "Save received files to" changes `receiveDir`.

AuthDeck used to be called DevDeck and kept its settings in `~/.devdeck`. If `~/.authdeck` doesn't
exist yet but `~/.devdeck` does, the agent copies it over the first time it starts, so your paired
devices stay paired. It leaves `~/.devdeck` alone; delete it yourself once you've removed the old
DevDeck Agent. Turning start at sign-in on or off also removes the old DevDeck sign-in entry, so
only one agent starts when you sign in.

## First run on each system

### macOS

The first time a key presses a shortcut or types text, macOS blocks it until you allow it. Open
System Settings → Privacy & Security → Accessibility and turn on the app the agent runs in:

- for the desktop app, that's **AuthDeck Agent**. The window shows a banner with a button that
  takes you straight there;
- for the command-line agent, it's the terminal you started it from (Terminal, iTerm, Ghostty and
  so on), or `node` when it runs through autostart.

Keys that run a command in a terminal window also ask once for permission to control Terminal or
iTerm. If you said no, turn it back on under Privacy & Security → Automation for the same app.

### Windows

The first start may bring up a Windows Defender Firewall prompt, for AuthDeck Agent or for Node.js.
Allow it on private networks, or the tablet won't be able to connect. That also covers the file
transfer port, 47475. If keys work but sending files doesn't, the network may be set as Public:
under Windows Security → Firewall & network protection → Allow an app through firewall, tick
Private for AuthDeck Agent (or Node.js). If SmartScreen or your
antivirus asks about the app, `node.exe` or the autostart script, allow it.

Windows only lets a program send keys to apps running at the same or a lower privilege level. So
shortcuts can't reach an app you started as administrator, unless the agent runs as administrator
too.

### Linux

The AppImage needs FUSE 2: the package `libfuse2`, on Ubuntu 24.04 `libfuse2t64`.

Shortcuts and typing need a keyboard tool for your session.

On X11, which most setups use, install xdotool: `sudo apt install xdotool` (`dnf` on Fedora,
`pacman -S xdotool` on Arch). The agent also uses `xprop` (in the `x11-utils` package) to see which
app is in front.

On Wayland, install wtype with `sudo apt install wtype`. GNOME's compositor doesn't support wtype,
so on GNOME install ydotool 1.x instead and start its service with
`sudo systemctl enable --now ydotool`.

Links and files open with `xdg-open` (in `xdg-utils`). If `gtk-launch` (part of GTK) is installed,
the agent uses it to start apps.

## Websites that show your deck

From version 0.6.0 a website you allow, such as your own Groundwork, can show your keys in a browser
on this computer and press them. No website can do that until you allow it: the list starts empty.

To allow one, open AuthDeck Agent and click Websites:

1. Type the address of the website, exactly as it is in the browser, and click Add. It has to start
   with `https://`. A website that tried and was refused in the last 10 minutes is offered there too.
   The agent asks you once more before it adds the address.
2. A PIN appears beside the website. Type it on the website, in the browser you want to use. The PIN
   works for that website only, once, for up to 10 minutes, and only while the Websites view is on
   screen.
3. Open the AuthDeck app on your phone or tablet while it is connected to this computer. It hands
   its keys over, and the website shows them.

The list can only be changed in this window. There is no command for it, and no request from a
website or a phone changes it. Each website can have up to 8 browsers; pairing one more puts out the
one that wasn't used for the longest time. One browser can be taken away on its own. Taking a website
off the list cuts all its browsers off at once, and `devices --revoke-all` unpairs them with
everything else.

The browser and the agent have to be on the same computer. Chrome and Edge ask you once whether the
website may reach apps on this computer; the website needs that. Safari may refuse to connect a
website to the agent at all. The browser also has to know X25519 keys in its Web Crypto: where it
doesn't, pairing stops with a message instead of falling back to a weaker key.

### The promise

**A website on the list that has been taken over by an attacker can press the keys that are there,
start and wrap up work in the folders you listed, and put names of its own keys in the phone's list
of apps. It can do nothing more than that.**

What such a website gets:

- the label, the icon and the colour of each key, the name of its page and of the phone or tablet it
  comes from, and whether it asks first;
- when a key was last pressed on a website, whether it worked and its exit code, and for a key it
  pressed itself the end of what a background command printed;
- the names and numbers of your project folders, not where they are, and for a branch it started,
  the commits on it and how much they changed;
- the name of this computer, its system, the version of the agent, and the number and key by which a
  browser knows the agent again.

What it never gets:

- what is behind a key: no command, folder, address or text. Error messages say only that something
  didn't work; the reason is in the activity list of the agent;
- any way to make or change a key, to send its own command, or to change what a key runs. A press
  names a key, and everything else in the request is ignored;
- your two-factor codes, your vaults, your env sets, the list of your apps or your files. It can
  neither send a file nor take one. Keys that show a code or type a secret aren't handed over by the
  phone or the computer deck at all;
- keys that type, paste or press Enter or Space in whatever is in front, since that would be the
  website itself or a question of the browser. They are left out of its deck, unless they bring their
  own app to the front first and that app is no browser. Pressed on a website, such a key types only
  once its app really is in front. On Linux with Wayland the agent can't see that, so there it types
  nothing for a website.

A page can press every key you see there, as often as the agent allows, so think about what your keys
do before you allow a website. If a key deletes something, let it ask first.

Every other request is refused, whatever a website sends. A website that sends far too many requests,
or one longer than any it could need, is disconnected.

### Keys of the website on your phone

A website can offer keys of its own to your phone. Groundwork does it when you switch it on there: New
item, My work, Start or stop the clock and so on. They stand first in the list under Open app, each
with the name the website gives itself and its real address, so you can put them on any page of your
deck. The phone needs no account on the website.

When you press one, the agent sends the name of the key to the website that offered it, with a token
that website made for this and nothing else. The website may answer with a sentence for the phone, and
with one of its own pages, which the agent then opens in your browser. The agent never sends the
token to another address, follows no redirect, and opens no page of another website. A website cannot
name an app, a file or a command in such a key.

The Websites view says how many keys a website has on the phone. Taking the website off the list takes
them away and deletes the token. Each press is in the activity list like any other.

### Ask here first

Under Ask here first you can mark any key that runs a command. When a website presses it, the agent
shows the website, the key and the real command on this computer, and runs it only if you click Run
it. No answer within a minute is a no. After a no, that website can't ask again for 15 seconds. The
command-line agent has no window to ask in, so there a marked key is refused. Your phone and tablet
aren't asked.

While the question is open, no website can press a key or start work, so no key can answer it. A
click on Run it in the first second was probably meant for the page, so the agent asks again. If you
take the website off the list meanwhile, the question goes away and nothing runs. The mark stays with
a key that you move to another page.

### Start work and Wrap up

Under Project folders you choose git repos in which a website may start work. The website sends the
number of a folder and the name of a branch. The agent has two fixed recipes for them:

- **Start work** makes the branch from your main branch, or goes to it if it is there already, here or
  on `origin`, then opens the folder in your editor. It downloads nothing, so it begins from the newest
  state of the main branch that this computer has. If git can't change branches because of work you
  haven't committed, or because a file that git ignores, such as an `.env`, would be written over, it
  stops and leaves your files as they are. The editor is one the agent knows by name; choose it beside
  the folder.
- **Wrap up** shows the commits on that branch and how many files and lines changed. A website can
  only wrap up a branch that Start work was used for.

A branch name has letters, numbers, `-` and `/`, and starts with a letter or a number. The agent
gives it to git as one argument, never through a shell, and with all hooks turned off, those of the
repo and those in git's settings. A new branch can't take a name that already stands for something
else, such as a tag or `origin/main`. Folders that are not on your list can't be named.

So a website can bring any branch into the folder that this computer has already downloaded, also one
of a colleague. A program that watches the folder, such as a development server, then runs what is on
that branch. List only folders where that is all right.

### The key of the browser

Each browser gets its own key when it pairs, made by the browser's Web Crypto and kept in its
IndexedDB. It can't be exported: no script on the page can read it, not even the website's own. So
someone who takes the website over can use the key in your browser, mostly while a page of the website
is open and for moments also without one, but can't take it away and use it somewhere else. The agent also accepts these browsers only from this
computer and only with the address of their website. Clearing the site's data in the browser deletes
the key; pair again with a new PIN.

### What is kept on this computer

The list, its browsers, the project folders and the marks on keys are in `agent.json`. The keys your
phone handed over are in `deck.json`, the branches that were started in `started-work.json`, and the
keys websites put on your phone, with their tokens, in `site-keys.json`, all readable only by you. The phone hands its keys over only while a website is on the list, and the
agent deletes them when the last website is taken off.

An older AuthDeck app keeps working with this agent, but doesn't hand over its keys, so websites see
an empty deck until you update the app. This version of the app works with older agents as before.

## Security

Everything between the AuthDeck app and the agent is encrypted, and both ends prove who they are
before anything is sent. [The authenticator's design](authenticator.md#between-the-phone-and-the-computer)
has the details.

Pairing proves the computer to the device and the device to the computer:

- Pairing is closed unless you open it: the desktop app opens it while its pairing view is on
  screen, and `pair` on the command line opens it for 10 minutes. Outside that window neither
  the QR code nor the PIN works. A pairing closes it. Both are replaced every time the agent
  starts and every time pairing opens or closes.
- The QR code carries the computer's key and a one-time secret.
- The 6-digit PIN pairs a computer found on the network or typed in. Each attempt is at most one
  guess, and one attempt runs at a time. Only an attempt that actually tests a PIN counts: someone
  who starts attempts and hangs up can't use up your guesses. An attempt must send its guess
  within 3 seconds, and an address that leaves 3 attempts without a guess within a minute can't
  start PIN attempts for a minute; the PIN itself is untouched. After 3 wrong PINs the agent makes a
  new PIN and pauses PIN pairing for 30 seconds, then longer after each new PIN, up to an hour. The
  count and the pause are kept in `agent.json`, so restarting the agent doesn't reset them.
- The pairing screen shows the computer's key words. After pairing, the app shows the same six
  words in its Computers sheet.

Each paired device has its own key; the agent stores only the public half, and its own key in
`link-key` next to `agent.json`, readable only by you. You can unpair one device from the desktop
app, or every device with `devices --revoke-all`. Either cuts the device off at once, even while
the agent is running and the device is connected: the agent watches `agent.json` and also checks
that a device is still paired before every request and every event it is sent, and again every
15 seconds. Everything that writes `agent.json` (the agent, the desktop app and the commands above)
takes a lock file, `agent.json.lock`, so no change is lost to another one made at the same moment.
The lock names the process holding it. A lock left by a process that has exited is taken over at
once, and any lock older than 20 seconds is taken over too (a write takes milliseconds). A command
waits up to 30 seconds for the lock. The running agent waits at most 0.4 seconds for it, so a stuck lock never freezes the agent; the change
fails instead, and the desktop app says so if it was an unpair.

A device counts as connected, and its "last seen" time moves, only once it sends its first
encrypted message, so a recorded connection attempt replayed by someone else does neither. The
agent drops a connection that hasn't got that far within 10 seconds, or that hasn't finished its
HTTP request within 8, and turns away new ones while 8 such connections from one address, or 64
in all, are waiting. The last 16 of those are kept for addresses a device signed in from in the
past day, so strangers can't fill them all. A new connection from an address at its limit
replaces that address's oldest one that hasn't proved a paired key, and a connection that has
proved one no longer counts, so someone else on your own network address can't keep your phone
out.

Devices paired with AuthDeck 0.2 or earlier must pair once more: the agent refuses their old,
unencrypted connection and says so. Their keys and pages stay on the device.

Anyone on your network can see that an agent is there. `GET /authdeck/hello` returns the computer's
name, platform and a fingerprint of its key, never the PIN or the QR secret. Everything else needs
the encrypted connection. It answers only when it is asked for by an address, `localhost` or a name
that ends in `.local`, so a website can't point a name of its own at your computer and read it.

The AuthDeck app sends no `Origin`. A web page does, and the agent refuses the WebSocket unless
that page is on [the list of websites](#websites-that-show-your-deck) and open on this computer, on
`localhost` (the browser build of the app while developing, on any port), or the computer deck
(`authdeck-deck://app`, see below). The address has to match exactly: `http://`, another port, a
subdomain or a page without an address (`null`) is refused. The discovery URL sends CORS headers only
to the same pages, so a web page from any other site, open in a browser on your network, can't read
the computer's name or key or start pairing. A website on the list can't use what a paired device can;
see [the promise](#the-promise).

A paired device can run commands as you. Only pair devices you own, and unpair one if you lose it.

The log has one line per action. It never contains keys, PINs, QR codes or the text a key types.

### File transfer

Files between your devices and the computer use a second port, **47475** by default (`transferPort`
in `agent.json`), with its own rules. The protocol and the full threat model are in
[file-transfer.md](file-transfer.md).

- **TLS 1.3 only, pinned.** The port serves HTTPS with a self-signed ECDSA P-256 certificate, made
  once and kept next to `agent.json` as `transfer-tls-key.pem` and `transfer-tls-cert.pem`. Both
  must be mode 0600 and match each other; otherwise the agent runs without file transfer and logs
  why. Devices don't trust the certificate by name, date or CA: they pin the SHA-256 of its public
  key (lowercase hex), which they get inside the encrypted pairing link with every reply. A wrong
  key is refused during the handshake, before any request.
- **One token per transfer.** Every request needs a token the agent issued over the encrypted
  link, for one device and one transfer. It ends after 15 minutes unused, 24 hours in all, when the
  transfer finishes or is cancelled, and when the device is unpaired. The agent keeps only a hash
  of it and never logs it.
- **Refusals close the connection.** A 401 (token), 403 (`device_mismatch`: the device is no longer
  paired, or the transfer is another device's) or 503 (`too_many_connections`) ends the connection
  after the reply. A 503 means "wait": the phone waits for one of its own connections to close and
  tries again, without counting it as a failed attempt.
- **Limits.** 256 connections in all and 16 per device (the phone runs at most 3 transfers at once,
  uploads and downloads together, with 4 connections each: 12); connections that haven't shown a token are
  capped at 8 per address. A full port closes the oldest unproven connection of the address that
  holds the most, so a neighbour only closes its own; one with about 256 addresses can still crowd
  a phone out. The TLS handshake must finish within 10 seconds and request headers within 5. A
  device may have 16 transfers open, 64 requests whose files have not arrived, and 1,000 files
  offered to it and waiting. Past a limit it hears how long to wait (`retryAfterMs`).
- **Half-received files can't be redirected.** `.authdeck-partial` is made 0700; one that is a
  link is refused, and on volumes that keep permissions so is one owned by another account or
  writable by others. Each `.part` is created with `O_NOFOLLOW` and written only through the
  handle opened then; size and chmod use that handle, a reopen after a restart must find the same
  file, and after the rename the placed entry must be that file, or it is unlinked and the transfer
  ends (`part_replaced`).
- **Half-received files are re-checked where the folder can't be shown private.** On FAT and exFAT
  (any account may write any file) and on Windows, finish reads the whole `.part` back through its
  handle and compares every chunk with the hash taken when it arrived; changed chunks are reset and
  the phone resends them (`chunk_mismatch`). In a folder that passed the owner and 0700 check only
  your own account can write the `.part`, so finish skips that extra read.
- **Finish, cancel and chunks don't overlap.** Once a finish starts, new chunks are refused
  (`chunk_busy`) and the ones already arriving are waited for before any check. Finish and cancel
  of one transfer run one after the other, so a placed file always gets its downloaded-file mark
  and a cancelled one is never placed. A download's finish is refused (`chunks_missing`) until
  every chunk was sent at least once.
- **Downloads read the file that was offered.** The agent records the file's real path (links
  resolved), device and inode when it is offered and opens it once when the device pulls it; every
  chunk is read through that handle, so a file or link put at the path later is never sent. After
  an agent restart the file is reopened without following a link and must be the same file, size
  and modification time (`source_changed` otherwise).
- **The agent's own folder is never sent.** A file whose real path is inside the agent home (its
  keys, `agent.json`, transfer records) is refused as a source, from the window, the tray and
  `authdeck send`; the desktop app refuses such paths too.
- **Transfer records are checked when loaded.** The `.part` path is derived from the receive folder
  and the transfer id, never read back from the record; a record whose path differs, whose receive
  folder or source is not an absolute path, or whose download lacks the source's identity is
  dropped.
- **Files stay in the receive folder.** Names from a device are cleaned into one plain name (no
  paths, no Windows device names even as `CON .txt`, no control characters including C1 and line
  separators, no invisible format characters), and a file never replaces
  another: the new one becomes "name (1).ext". A device can download only a file the computer
  offered it. An offer must fit in free space, less what open uploads still owe, plus 256 MiB.
- **Received files are marked as downloaded:** `com.apple.quarantine` on macOS, a `Zone.Identifier`
  stream (Mark of the Web) on Windows, so the system checks apps and scripts before they run. Linux
  has no such mark.
- **Unpairing** a device revokes its tokens, closes its transfer connections, withdraws files
  offered to it, and cancels its transfers, deleting their half-received files. An offer or pull
  that was waiting on the disk when the unpair landed is refused afterwards and leaves nothing.
  Forgetting a computer on the phone cancels that computer's transfers there too.
- **Log lines** about transfers go through `logSafe`, like the link server's: no control or format
  characters from a device's name or a file name. A file-system error in a `file.*` request is
  logged by its code (`EACCES`, `ENOSPC`, …) and the first 8 characters of the transfer id, never
  its message, which names paths.
- **The phones** limit downloads running at once and count space promised to open downloads, so a
  hostile computer can't fill their storage; both phone engines refuse HTTP redirects and read at
  most 64 KB of an error body; the Android share target refuses `file://`, AuthDeck's own content
  URIs, and URIs naming another user (`0@…`). A phone saves a download under the name and size the
  computer offered and refuses a `file.pull` reply that differs, and strips format characters from
  names. The desktop app escapes notification text on Linux.
- **Clean-up.** An upload never started ends after 10 minutes, and an offer the device doesn't take
  is withdrawn after 10 minutes, or 24 hours after the last file it took when it is working through
  several (each is a file `<offer id>.offer` beside the transfer records, so it outlasts a restart of
  the agent).
  A transfer idle for a week ends, and
  half-received files idle for a week are deleted, at start-up and daily. Clean-up only looks in a
  `.authdeck-partial` that is a real folder (not a link) owned by the agent's own account, and only
  deletes files named `<transfer id>.part`.

If the port is taken, usually by a second agent, the agent keeps running without file transfer and
logs "Port 47475 is already in use, so file transfer is off".

## The computer deck

The computer deck is the app's web build running in a window of AuthDeck Agent
([computer-deck.md](computer-deck.md)). For developers, two things in the agent are new:

- **The origin.** The deck's page is served from the `authdeck-deck` scheme, so it sends
  `Origin: authdeck-deck://app` (`COMPUTER_DECK_ORIGIN` in `protocol.ts`). The agent accepts that
  origin as it accepts a `localhost` page (`isAllowedPageOrigin` in `server.ts`), for the WebSocket
  and for the discovery URL's CORS headers. No web page can send that origin. A native program
  could send any `Origin`, or none, so accepting it opens nothing new: the deck still has to pair
  like any other device, and an unpaired deck gets nothing.
- **The `computer` device form.** A device says what kind of screen it has when it pairs
  (`DeviceForm`: `phone`, `tablet` or, new in 0.5, `computer`), and the agent keeps it with the
  device. Agents before 0.5 drop a form they don't know, so the deck just shows without an icon
  there. The form is the device's own claim, and it changes only two things: the icon in the agent
  window, and focus return. Before the first shortcut or text step of a run from a `computer`
  device, the agent brings back the app that was in front before the deck (`focusReturn.ts`; how
  it works on each system is in [computer-deck.md](computer-deck.md#keys-act-on-the-app-you-were-in)).
  It never changes what a device may do. A phone that claims `computer` gets nothing more than that
  check before its keys.
- **Loopback only for the deck.** A device saved as `computer`, or a pairing that claims that
  form, is refused unless the connection's own remote address is loopback: "The computer deck can
  only connect from the computer it runs on." The deck's link key sits on this computer, so a copy
  of it works only from this computer, never from the network. Unpairing the deck and pairing it
  again gives it a new key.

## What each action does

| Action | macOS | Windows | Linux |
|---|---|---|---|
| Open app | `open -a <app>` (brings it forward if running) | Start Menu shortcut or Store app via `explorer.exe` | `gtk-launch <id>`, else the app's `Exec` line |
| Shortcut | System Events `key code` (every key by position) | `SendInput` from a background PowerShell helper | X11 `xdotool key`; Wayland `wtype` or `ydotool` |
| Shortcut "in app" | activates the app if it's running (checked with `lsappinfo`) | raises its window | X11: `xdotool windowactivate` by window class. Wayland: not possible, keys go to the app in front |
| Type text | `keystroke` (long text in chunks) | Unicode `SendInput` | `xdotool type` / `wtype` / `ydotool type` |
| Command in terminal | new Terminal (or iTerm) window | Windows Terminal, else a `cmd` window (`powershell`/`pwsh` if configured) | `$TERMINAL`, then x-terminal-emulator, gnome-terminal, konsole, kitty, alacritty, wezterm, xfce4-terminal, xterm |
| Command in background | your login shell (`$SHELL -lc`) | `cmd.exe` (or PowerShell if configured) | your login shell (`$SHELL -lc`) |
| Link | `open <url>` | `url.dll` file protocol handler | `xdg-open` |
| File or folder | `open` / `open -a <app>` | default app, or the app's exe | `xdg-open`, or the app's `Exec` line |
| Macro | runs the steps in order, waiting after each; stops at the first failing step |||

A shortcut aimed at an app never starts that app. If the app isn't open, no keys are sent and the key
shows "<app> isn't open." In a macro, a shortcut that comes after a step that can start apps (open
app, file or folder, link, command) waits up to 10 seconds for its app to open first.

A background command runs in the key's folder, or the page's project folder, or else your home
folder. It returns the exit code and the last 8000 characters of output. If it's still going when
its timeout runs out (120 seconds unless the key sets another), it's stopped along with everything
it started. A nonzero exit code is shown to you, not treated as an error.

A terminal command opens a window in the folder, runs, and leaves the window open.

## Known limits

On Wayland the agent can't tell which app is in front, so focus tracking is off, and it can't
bring a window forward before sending a shortcut. wtype doesn't work on GNOME; use ydotool there.
For the same reason, shortcut and text keys pressed in the computer deck can't reach the app you
were in on Wayland, and the deck copies 2FA codes instead of typing them.

Letter and punctuation shortcuts go out as US-layout key positions on macOS, Windows and with
ydotool, and as characters on X11 and with wtype. On a non-US layout, a few punctuation shortcuts
may land on a different key there.

On Windows, "open with" works for apps whose Start Menu shortcut points at an `.exe`. Store apps
and some Office installs open the file in its default app instead, and the agent logs that it did.
Shortcuts can't reach apps running as administrator, as described above. Terminal commands run from
a small batch file, so `%` behaves as it does in a `.cmd` script: write `%%` for a literal percent
sign. Some Store apps show no icon, when Windows has no logo for them.

On macOS, background commands use a login shell, which reads `~/.zprofile` but not `~/.zshrc`. If a
command can't find a tool, move your PATH changes (nvm, pyenv and the like) into `~/.zprofile`.

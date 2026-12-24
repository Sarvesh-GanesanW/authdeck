# File transfer between phone and computer

Send files from your phone or tablet to your computer, and from your computer to your phone, over
your own network. Files go straight between the two devices. They never pass through a server, and
AuthDeck never sees them.

Both sides need AuthDeck 0.5 or newer. The parts are the agent's transfer port, the Android and iOS
native modules, the phone screens, the AuthDeck Agent window and tray, and `authdeck send`. The
design was proven first in a spike (`spikes/file-transfer/`); its measurements and fault tests are
kept below.

## Using it

Both devices need to be paired and on the same network, with AuthDeck open on the phone so it is
connected to the computer.

### From the phone to the computer

- **Send files.** In AuthDeck, open your computer's sheet. Under "Send files to <computer>", tap
  **Photos and videos** or **Files**, and pick one or more. **Transfers** lists what is moving and
  what has arrived. The phone copies photos and videos before AuthDeck gets them: until they are
  ready a line says so, with **Cancel**.
- **Share, on Android.** In any app, tap Share and pick **AuthDeck**, then choose the computer.
  Sharing starts nothing until you choose.
- On iPhone and iPad AuthDeck has no entry in the share sheet; use **Send files**.

### From the computer to the phone

- **Drop files** on the AuthDeck Agent window. With more than one phone or tablet connected, it asks
  which one.
- **Send files…** in the agent window opens a file picker. Clicking a phone or tablet in its device
  list with the right mouse button offers the same for that device.
- **The tray** (the menu bar on macOS) has "Send Files to <device>…" for each phone or tablet that
  can receive.
- **The terminal:** `authdeck send photo.jpg notes.pdf`, or `authdeck send <file>... --device
  <name>` to pick the device. It shows progress until each file has arrived, and exits 0 when all
  did, 77 when the phone declined one, and 75 when one wasn't taken or was cancelled.

On Linux, sending and receiving have been tried with the AppImage on GNOME, with a test program in
the phone's place, not a real phone: the files arrived unchanged both ways, a notification appeared,
and **Show in Files** opened the folder with the file marked. The tray entry has not been tried
there, as GNOME shows no tray.

Files inside the agent's own folder (`~/.authdeck`, or wherever `AUTHDECK_HOME` points: its keys,
settings and transfer records) are never sent; the agent refuses them, whichever way they were
picked, and says so.

The phone asks before it saves a file: **Save** or **Decline**. To skip the question for one
computer, turn on "Save files from <computer> without asking" in its sheet. A file the phone
doesn't take within 10 minutes is withdrawn, unless the phone is taking other files one after the
other: then it waits its turn.

### Many files at once

Pick, share or drop as many as you like; up to 1,000 can wait for one phone. Three move at a time,
and the others wait in **Transfers** under "Waiting to start". They go on by themselves after the
computer had enough for a moment, the Wi-Fi dropped or the phone slept, and they are still there
when AuthDeck was closed in between. What can't be sent or saved stays in the list with the reason,
and **Try all again** tries all of it once more.

### Where files land

- **On the computer:** `~/Downloads/AuthDeck` (`Downloads\AuthDeck` in your user folder on
  Windows). Change it with "Save received files to" in the agent window, or `receiveDir` in
  `agent.json`.
- **On Android:** Downloads/AuthDeck, where the Files app and other apps see it. On Android 9 and
  older, the app's own folder (Android/data/dev.authdeck.app/files/Download/AuthDeck).
- **On iPhone and iPad:** the Files app, under On My iPhone (or On My iPad) → AuthDeck.

A file never replaces another one with the same name: the new one is saved as "name (1).ext",
then "name (2).ext", and so on.

On the computer, received files are marked as downloaded from the internet (macOS quarantine, or
Windows' Mark of the Web), the way a browser marks a download. So the system checks an app or
script from your phone before it runs, as it would one from a website.

### When the phone or the Wi-Fi goes away

Every file moves in 16 MiB pieces, and both sides remember which pieces are done, so nothing
starts over.

- **Wi-Fi drops, or you walk out of range.** The transfer pauses and carries on from the last
  finished piece when the phone is back on the network. On Android it does this by itself, in the
  background. On iPhone it resumes when the network returns while AuthDeck runs.
- **You switch away from AuthDeck.** On Android, the transfer keeps running with a notification
  that shows progress and has Pause and Stop. Files that haven't started wait until AuthDeck is in
  front again, because Android starts no new transfer behind another app. On iPhone with iOS 26 or later it keeps going for as
  long as iOS allows, with its progress in a Live Activity. On older iOS it gets a short time to
  finish, then pauses. Either way it carries on when you open AuthDeck again.
- **The phone restarts, or the app is closed.** The transfer waits on the phone, and carries on
  once AuthDeck is open and connected to the computer. On iPhone, a file you picked in the Files
  app stays readable after a restart. On Android, a file you picked or shared that hadn't started
  yet may have to be picked again; the list says so.
- **The computer restarts, or the agent is restarted.** The agent keeps its half-received files
  and their progress. The phone asks it for a fresh permission and carries on.
- **Something never comes back.** A transfer nobody touches for a week is ended on the computer,
  and its half-received file is deleted. A file sent from the computer to a phone that is off is
  offered to it when it reconnects, for 10 minutes, or for a day once the phone has taken others.
  What still waits when the computer restarts is offered again for another 10 minutes.

### Windows firewall

Files use a second port on the computer, TCP **47475** (keys use 47474). When Windows Defender
Firewall asks about AuthDeck Agent (or Node.js, for the command-line agent), allow it on
**private networks**: that covers both ports. If keys work but files don't, your network may be
set as Public, or the earlier prompt was dismissed. Open Windows Security → Firewall & network
protection → Allow an app through firewall, and tick Private for AuthDeck Agent. If you changed
`transferPort` in `agent.json`, that port is the one to allow.

## How it works

**Transport.** Files go straight over the local network to the agent: there is no cloud and no
relay. The agent opens a second port, **47475** by default (`transferPort` in `agent.json`), just
for file bytes. The encrypted Noise link on 47474 carries only small control messages: offers,
tokens and the pin.

**TLS.**

- The transfer port serves HTTPS with **TLS 1.3 only**. Its certificate is a self-signed ECDSA
  P-256 certificate, made once and kept in the agent home as `transfer-tls-key.pem` and
  `transfer-tls-cert.pem`, both mode 0600. The agent refuses both files if their mode is anything
  else, and refuses a certificate that doesn't match the key; file transfer is then off.
- Node can make the key and the signature, but it can't build an X.509 certificate.
  `agent/src/transfer/der.ts` is about 70 lines of DER encoders for one fixed certificate shape
  (v3, `CN=AuthDeck Agent file transfer`, `basicConstraints CA:FALSE`, `extKeyUsage serverAuth`,
  valid until 9999-12-31). The certificate is signed with `crypto.sign`, and Node's own
  `X509Certificate.verify` and `checkPrivateKey` check it at every load.
- The certificate expires in 9999 on purpose: devices trust the **pin**, not a CA or a date. The
  pin is the **lowercase hex** SHA-256 of the key's SubjectPublicKeyInfo (DER). It reaches a paired
  device inside the encrypted Noise link with every reply, so it is never trust-on-first-use. A new
  certificate for the same key keeps the pin.
- Every transfer is authorised by a **token** issued over the Noise link, bound to one device and
  one transfer. It ends after **15 minutes** without use, after **24 hours** in all, when the
  transfer finishes or is cancelled, and when the device is unpaired.

**Speed.**

- On the phone, bytes move only in native code: Kotlin OkHttp on Android, Swift URLSession on iOS.
  They go from file to socket and from socket to file, never across the JS bridge. JS sees only
  progress and the result.
- A file is cut into **16 MiB chunks** (a device may ask for 1–64 MiB), sent over **4
  connections** in parallel. There is no compression.
- The agent writes each chunk at its offset into a preallocated
  `<receive folder>/.authdeck-partial/<id>.part`. Preallocation is `ftruncate`, which makes a
  sparse file, so it reserves no space; the free-space check is what protects the disk.
- The agent creates the `.part` itself (exclusive create, `O_NOFOLLOW`, mode 0600) and keeps that
  one file handle open for the transfer's life: every chunk, the size check and the final chmod go
  through the handle, never the path. See [The partial folder](#the-partial-folder).
- For a download, the agent opens the offered file once, when the device pulls it, and reads
  every chunk through that handle at the chunk's offset.

**Reliability.**

- **Per-chunk SHA-256.** The sender hashes each chunk as it reads it, and the receiver hashes it as
  it writes it: one pass each, no second read. For an upload, the agent returns its hash in the
  PUT reply and the phone compares it at once; finish then carries the phone's full manifest, the
  final gate. For a download, the agent hashes each chunk as it reads it for sending and serves
  the hashes in the status reply; the phone compares them with its own before finishing.
- **Resume.** The receiver persists which chunks are done. On an upload that is the agent, in
  `<agent home>/transfers/<id>.json`, written after each chunk's `fdatasync`. On a download it is
  the phone's transfer record. The sender asks for status and sends only what is missing. Tokens
  live in memory only, on both sides: after a restart the phone gets a 401, or finds its transfer
  waiting, and asks for a new token over the link.
- **The source file.** An upload's record keeps where its file is. On Android, a file picked with
  the system picker keeps a lasting read grant (`takePersistableUriPermission`) while its transfer
  may still read it; it is released when the transfer is done, cancelled or forgotten. On iOS, the
  record keeps a security-scoped bookmark made when the file was picked, and each resume reopens
  the file through it. Files shared into AuthDeck on iOS are AuthDeck's own copies and are deleted
  when their upload ends. So are the copies the photo library's picker makes in AuthDeck's cache, on
  both: each goes once its file has arrived, or the person cancels or removes it.
- **A file that changes on the phone while it is sent.** Half of the old file and half of the new
  one is neither, so it never arrives. When the modification time is another one than at the first
  chunk, before a resume goes on or before the finish, the phone hashes again what it has sent. The
  same bytes go on: some apps hand out a new copy each time. Others end the transfer
  (`source_changed`), and **Try again** sends the file as it is then. A file whose size is another
  one by the time its turn comes is offered with the size it has.
- **A download's source.** When the computer offers a file, the agent resolves links (`realpath`)
  and keeps the real path, its device and inode, size and modification time. A source inside the
  agent home is refused. `file.pull` opens the file and checks all four; the handle stays open
  until the transfer ends, so a file or link moved in at the path later is never read. After an
  agent restart the source is reopened with `O_NOFOLLOW` and checked the same way; a mismatch is
  `409 source_changed`. Each chunk also re-checks the size and modification time through the
  handle, which catches an edit in place.
- **A download is saved first.** Once every hash agrees, the phone puts the file in its place, and
  only then tells the agent. The file counts as received also when that last word gets lost.
- **Finish.** Before placing an upload, the agent calls `fsync` and checks the size. Where the
  partial folder could not be shown private (FAT, exFAT, Windows), it then re-hashes every chunk
  through the open handle (see [The partial folder](#the-partial-folder)). It never
  overwrites a file: it claims the final name with an exclusive create (`open(…, 'wx')`, which fails
  if the name exists and never follows a planted link), then renames the `.part` over that
  placeholder. A taken name becomes "name (1).ext" and so on, up to 9999. This works on FAT, exFAT
  and Windows, where hard links don't. The placed file gets mode 0644 and the downloaded-file mark.
- **Free space** is checked when the offer arrives, before any byte is written: free space, less
  the bytes every open upload has still to write, must hold the file plus a 256 MiB reserve.
  Otherwise the offer is refused (`insufficient_space`, below). `ENOSPC` during a write still maps
  to 507 `disk_full`. The phone checks its own room before a download, with a reserve of 256 MiB.

## Protocol

The types are in `agent/src/protocol.ts` (`FileMethods`, `FileEvents`, `FileEndpoint`,
`FileTicket`), and the phone's native contract in `app/modules/authdeck-transfer/index.ts`.

### On the Noise link (port 47474)

File transfer is an extension of protocol 2, like env sets. An agent that serves it lists
`FILE_TRANSFER_FEATURE` (`'file-transfer'`) in `AgentInfo.features`, and its messages stay out of
`Methods` and `Events`: they are `FileMethods` and `FileEvents`. An agent without the feature
answers `file.*` as an unknown method.

| Request | From | Params | Reply |
|---|---|---|---|
| `file.offer` | phone | `{ name, size, chunkSize?, requestId? }` | `{ transferId, token, port, spkiSha256, name, size, chunkSize }`, where `name` is the sanitized name. Or, when the computer has no room, `{ refused: 'insufficient_space', needed, free, port, spkiSha256 }`: a result, not an error, and nothing was created |
| `file.pull` | phone, after `file.offered` | `{ offerId, chunkSize? }` | `{ transferId, token, port, spkiSha256, name, size, chunkSize }`. `not_found` when the offer is gone, or the file changed or moved on the computer |
| `file.token` | phone | `{ transferId }` | `{ transferId, token, port, spkiSha256 }`. Another device's transfer is answered as `not_found`, like none at all |
| `file.cancel` | phone | `{ transferId }` or `{ offerId }` | `{ port, spkiSha256 }`. Ends a transfer (its tokens, `.part` and record) or declines an offer. Idempotent: an unknown id, or another device's, is left alone and answered the same way |
| event `file.offered` | agent | `{ offerId, name, size }` | the computer put a file up for this device |

- `chunkSize` is optional everywhere; the default is 16 MiB (`DEFAULT_TRANSFER_CHUNK_SIZE`), and a
  device may ask for 1–64 MiB. A file may be up to 1 TiB.
- `port` and `spkiSha256` come with every reply, so the phone always has the current values. It
  dials the same address it uses for the Noise link.
- An offer to a phone that is offline is held for **10 minutes**: it is sent when
  the phone is connected, and again each time it signs in, until it is pulled, declined, or the
  10 minutes pass. It is kept in `<agent home>/transfers/<offer id>.offer`: after an agent restart one
  that is less than a day old is put up again for 10 minutes, and the file must still be the one that
  was offered, unchanged. Once the phone has taken a file after this one was
  put up, the offer is in the phone's line, and waits **24 hours** after the last file it took.
- **An upload that arrived, asked about again.** For 24 hours (at most 1,000 of them) the agent
  answers a repeated finish the way it did the first time. The records of the newest 100 stay in
  `<agent home>/transfers/<id>.finished` as long, so for them this holds over a restart of the agent
  too: it then looks whether the very file (device, inode, size) is still where it was put. If the
  person moved it, the phone hears `not_found`. Unpairing the phone deletes these records.
- An upload that `file.offer` created but no request on the transfer port ever started ends after
  10 minutes, because it holds room for its bytes. A pulled download waits 24 hours: the phone said
  yes to it and starts it when it can.
- A `file.pull` that is repeated for an offer the phone pulled already, and hasn't begun, gets the
  same transfer with a new token: its first reply got lost.
- **Limits per device.** Past the first three, a request gets `rate_limited` with `retryAfterMs`,
  how long to wait before asking again:
  - **16 open transfers.**
  - **64 requests whose files have not arrived**, then 4 more a second. A request gets its place
    back when its file has arrived, so a phone that sends what it announced never runs out, while
    one that only announces is held back. `file.cancel` doesn't count here.
  - **1,000 requests in all**, then 250 a second, a ceiling for every `file.*` request. No phone
    gets there by moving files (see [Measured with many files](#measured-with-many-files-060-and-061)).
  - **1,000 offers** from the computer wait for one device. The window and `authdeck send` refuse
    more before any is sent.

  A device that isn't paired never gets this far: the Noise link answers only paired ones.

### On the transfer port (47475, HTTPS)

Every request carries `Authorization: Bearer <token>`. Transfer ids are 32 lowercase hex
characters.

| Method and path | Purpose | Request | Success |
|---|---|---|---|
| `GET /ft/v1/transfers/:id` | status, the chunk manifest | — | `200 { id, direction, name, size, chunkSize, chunkCount, chunks: [{ index, sha256 }] }`. For an upload: the chunks written. For a download: the chunks the agent has read for sending, with its hash of each |
| `PUT /ft/v1/transfers/:id/chunks/:index` | upload one chunk | body = the chunk; `Content-Length` must be exactly `min(chunkSize, size − index·chunkSize)`. The offset is `index·chunkSize` | `200 { index, sha256 }`, the agent's hash of what it wrote, after `fdatasync` |
| `GET /ft/v1/transfers/:id/data` | download one chunk | `Range: bytes=<start>-<end>`, exactly one chunk | `206` with `Content-Range` and `X-Chunk-Index` |
| `POST /ft/v1/transfers/:id/finish` | upload: check and place the file. Download: close the transfer | upload: `{ sha256: [hex per chunk] }`; download: `{}` | upload: `200 { savedAs, size }`; download: `200 { size }`. Either way the transfer's tokens end |

**Token format.** `ft1_` + base64url of 32 random bytes. The agent keeps only SHA-256(token) →
`{ transferId, deviceId, idle deadline, hard deadline, revoked }`. Lookup is by hash, so no
comparison leaks timing about the token.

**Connections.** Both ends send small packets at once (`TCP_NODELAY`): Node's HTTPS server and the
`URLSession` of an iPhone do so by themselves (the latter was seen in the simulator), on Android the
module sets it in `Pinning.kt`. Without it, a phone holds its first request back until the computer
has confirmed the end of the handshake, which a computer with nothing to say puts off for 40 ms, for
every new connection.

The port allows **256 connections** in all and **16 per device**. The phone runs at most **3
transfers at once** (uploads and downloads together, the rest wait in its queue) with **4
connections** each, so 12 at most, with room left for a transfer's connections that are still
closing while the next one opens. A connection belongs to a device once a request on it shows that
device's valid token; one over the device's limit gets `503 too_many_connections`, whose message
says the device is over its connection limit. The phone treats that 503 as **wait**: it waits for
one of its own connections to free up and tries again, without counting it as a failed attempt. Connections that haven't shown a token ("unproven") are
capped at 8 per address: a ninth from the same address closes that address's oldest. When the
port is full, a newcomer closes the oldest unproven connection of **the address holding the most
unproven connections** (on a tie, the one holding the oldest). A neighbour opening sockets from a
few addresses therefore only ever closes its own, and a phone mid-handshake (one unproven socket
from its address) is closed only when no address holds more than it does.

On Android a connection outlives its file: it stays open for 3 seconds after its last reply, less
than the 5 after which the agent closes one that nobody uses, and the next file goes over it
(`Connections.kt`). It serves only the address, the pinned key and the network it was opened for.
When one of them is another, the idle ones are closed and the new one checks the key again; when one
breaks, the idle ones go too, so the next try never meets another dead one. Every request still
carries the token of its own transfer. On an iPhone every transfer has a `URLSession` of its own, so
every file still opens its connections itself.

The limit that remains: a neighbour that controls about as many addresses as there are slots
(256 addresses, one unproven socket from each, opened faster than the phone's handshake) can
still crowd a phone out. Filling the port needs at least 256 ÷ 8 = 32 addresses; below that it
never fills, and between 32 and 256 addresses the phone's address holds fewer than the busiest
one, so it is never chosen. On a home network that many addresses mean someone already controls
the LAN. The TLS handshake must finish within 10 seconds and request headers arrive within 5; a
connection that moves no bytes for 60 seconds is closed.

**Errors.** Every error is JSON, `{ error, message, ...details }`. A **401, 403 or 503 reply
closes the connection** (`Connection: close`; the rest of the request body is thrown away unread),
so a refused peer can't keep using it.

| Status | `error` | Meaning; what the client does |
|---|---|---|
| 400 | `wrong_length`, `chunk_out_of_range`, `chunk_too_long`, `bad_manifest`, `bad_json` | client bug; stop |
| 401 | `token_missing`, `token_unknown`, `token_expired`, `token_used`, `token_wrong_transfer` | ask for `file.token` once, then retry |
| 403 | `device_mismatch` | the device is no longer paired, or the transfer belongs to another device; stop |
| 404 | `transfer_unknown` | the transfer is gone (cancelled, expired, or finished); start again |
| 404 | `not_found` | no such route; client bug |
| 405 | `wrong_direction`, `method_not_allowed` | client bug; stop |
| 409 | `chunk_busy` | the same chunk is already arriving on another connection, or the transfer is finishing and takes no more chunks; back off and retry, or wait for the finish reply |
| 409 | `chunks_missing` `{ chunks }` | finish came too early: an upload is missing those chunks (send them), or a download has not been sent them yet (fetch them) |
| 409 | `chunk_mismatch` `{ chunks }` | the manifest disagrees with the agent; those chunks are reset, so resend them |
| 409 | `source_changed` | the computer's file changed or moved during a download; start again |
| 409 | `part_replaced` | another program replaced the upload's unfinished file on the computer; the transfer has ended, so start again |
| 411 | `length_required` | send `Content-Length` |
| 413 | `body_too_large` | a JSON body over 1 MB; client bug |
| 416 | `range_required`, `range_not_chunk` | ask for exactly one chunk |
| 500 | `size_mismatch`, `internal` | the agent's fault; its log has the error code |
| 503 | `too_many_connections` | the device is over its limit of 16 connections; wait for one of its connections to close, then retry (not a failed attempt) |
| 507 | `disk_full` | the disk filled during a write; tell the user how much room is needed |
| 5xx, network error | — | retry with backoff, 250 ms doubling to 4 s, 10 attempts |

Not enough room for an upload is not an HTTP error any more: `file.offer` answers
`insufficient_space` before a transfer exists.

**Finish, cancel and chunks.** Finish and cancel of one transfer (from the phone, the computer, an
unpair, or a timer) run one after the other, never interleaved, so a file finish placed always gets
its downloaded-file mark, and a cancelled transfer is never placed. Once an upload's finish starts:

1. new chunk PUTs get `409 chunk_busy` ("the transfer is finishing");
2. the agent waits for chunk writes already arriving to be stored or fail;
3. then come the checks, in order: every chunk done (`chunks_missing`), the manifest
   (`chunk_mismatch`), `fsync` and the size, the re-hash where the folder isn't private
   (`chunk_mismatch`), then the rename into place and the mark.

A failed finish lets chunks in again. A download's finish is refused with `409 chunks_missing
{ chunks }` until every chunk has been sent in full at least once.

**Resume, step by step.**

1. The phone keeps a record per transfer, with the chunks it knows are done and their hashes. It
   never stores the token.
2. When it comes back (or the app restarts), the transfer waits for a token; the app calls
   `file.token { transferId }`, then the native side calls `GET` status.
3. It sends or fetches only the chunks status doesn't list as done (upload), or that its own record
   doesn't (download).
4. Upload: for done chunks this run never saw, it hashes them locally to build the finish manifest.
   That is the only re-read, and it happens only on resume.
5. Download: before finish, it compares every chunk's hash with the status reply and fetches again
   any that differ.

**Waiting and trying again.** The phone runs 3 transfers at a time and keeps the others in a queue
(`app/src/transfer/controller.ts`). A file leaves the queue only when its transfer has really
started, or when the person cancels it.

- What only needs time holds the queue: `rate_limited` (as long as `retryAfterMs` says; an agent
  before 0.6.1 doesn't say, and is asked again after 1, 2, 5, 10 and 30 seconds), a request nobody
  answered, a computer that is out of reach, and Android, which starts no new transfer while the
  app is off screen. The list says what the files wait for, not that something failed.
- A transfer whose way broke goes on when the computer is connected again. If the link never
  noticed, it is tried again after 5, 30 and 120 seconds, and anew each time something moved.
- What can't be sent or saved (no room on either side, the file is gone) moves to "Not sent or
  saved" with its reason. **Try all again** puts all of it back in the queue.
- The queue and that list are on the phone's disk for a day (about 4,000 files; more wait in memory
  only), so they outlast a restart of the app. Files from the computer are found again by their
  `offerId` when the agent sends its offers anew.
- An agent before 0.6.1 never gives a request its place back, so 1,000 files to one take about four
  minutes (4 a second), but all of them arrive. An app before 0.6.1 with a newer agent isn't held
  back while its files arrive; what it is refused, it still drops.

**A lost first word.** A phone that never heard the reply to its `file.offer` or `file.pull` asks again,
with the same `requestId` or `offerId`, and gets the same transfer as long as it has not begun it. So
a Wi-Fi that keeps dropping neither opens a file twice nor uses up the device's 16 transfers. The
transfer's record names what it was opened for, so this holds over a restart of the agent too.

**A lost last word.** When the connection breaks between the agent's last step and its reply, the
file is there but the phone doesn't know. For a day the agent keeps the last 1,000 finished
transfers (`transfer/finished.ts`; an upload also over a restart): a repeated `POST …/finish` with the token the transfer
ended with, or a new one, gets the same reply, and `GET` status still answers. So an upload isn't
sent twice, and a download isn't thrown away.

### The agent without the transfer port

If the transfer port can't be opened, the agent keeps running without file transfer: it doesn't
list `FILE_TRANSFER_FEATURE`, the phone doesn't offer it, and the log says why. A busy port (often a
second agent) logs "Port 47475 is already in use, so file transfer is off. Another AuthDeck agent
may be running; stop it, or set "transferPort" in agent.json." A TLS key or certificate with the
wrong mode, or that don't match, turns it off the same way.

### The partial folder

Uploads fill `<receive folder>/.authdeck-partial/<id>.part`. The receive folder can be on a shared
or external volume, so the agent doesn't trust the path between writes:

- **The folder.** The agent makes `.authdeck-partial` with mode 0700. One that is a symlink, or not
  a folder, is refused. On macOS and Linux, one owned by another account, or writable by group or
  others, is refused too ("Delete that folder (the agent makes a private one), or pick another
  folder"), but only where the volume keeps permissions: the agent creates the `.part` with mode
  0600 and reads the mode back. FAT and exFAT report a made-up mode, so there the folder check is
  skipped and the identity checks below are what protect the upload; external drives keep working.
- **The `.part`.** Created with an exclusive create and `O_NOFOLLOW`, then held open. The agent
  records its device and inode number in the transfer record. After an agent restart it reopens
  the `.part` with `O_NOFOLLOW` and checks that it is still that file; a link (`ELOOP`) or another
  file ends the transfer with `409 part_replaced`.
- **Finish.** The size check and the chmod to 0644 go through the open handle. After the rename
  into place, the agent `lstat`s the placed entry and compares its device and inode with the
  handle's. On a mismatch (a link or another file was renamed into place) it unlinks the placed
  entry, which never follows a link, ends the transfer with `409 part_replaced`, and logs the file
  name without a path.
- **Windows** has no `O_NOFOLLOW`. Creating a symlink there needs administrator rights or
  Developer Mode by default, so another account can't plant one in the usual set-up, and the
  identity checks still apply: Node reports the NTFS file id as the inode number.
- **Re-hash where the folder isn't private.** The identity checks stop a swap or a link, not a
  write into the same file. On FAT and exFAT any account may open any file read-write, and on
  Windows the owner check doesn't run, so there finish reads the whole `.part` back through its
  handle and compares every chunk with the hash taken as it arrived. Changed chunks are reset and
  the phone gets `409 chunk_mismatch { chunks }` and resends them. Whether the folder was shown
  private is kept in the transfer record (`partPrivate`). In a POSIX folder that passed the owner
  and 0700 check only the agent's own account can write the `.part`, and that account could change
  the finished file anyway, so finish skips the extra read there to stay fast.
- **Clean-up** (at start-up and daily) `lstat`s `.authdeck-partial` and skips it unless it is a
  real folder, not a link, and, on macOS and Linux, owned by the agent's own account. It deletes
  only week-old files named `<32 hex characters>.part`, so another program's `movie.mkv.part` is
  never touched, and stops if the folder is swapped while it runs.
- **Transfer records** (`<agent home>/transfers/<id>.json`) are checked on load: the receive folder
  and a download's source must be absolute paths, the `.part` path must be exactly
  `<receive folder>/.authdeck-partial/<id>.part` (the agent never deletes a path read back from a
  record), and a download must carry its source's device and inode. A record that fails is dropped
  and the log says so.
- **Errors from the file system** in a `file.*` request reach the device as a plain error; the log
  gets only the error code and the first 8 characters of the transfer id, never the message, which
  names paths.

### Names

A name from a device is data. `sanitizeName` (`agent/src/transfer/names.ts`) turns it into one plain
file name: it is NFC-normalised; control characters (C0, DEL and C1 such as U+0085), the line and
paragraph separators U+2028 and U+2029, path separators and the characters Windows forbids become
`_`; **Unicode format characters** (bidi overrides, zero-width joiners, which can make "exe.txt"
read as "txt.exe") become `_` too; leading dots and spaces, and trailing dots and spaces, are
dropped; Windows device names like `CON` (and the console names `CONIN$` and `CONOUT$`) get a `_` prefix, judged on the part before the first dot
with trailing spaces and dots removed, so `CON .txt` and `NUL .tar.gz` are caught; and it is cut to
240 bytes. A name with nothing left is refused. The agent sanitizes the names it offers to a phone
the same way, and the phones also refuse any name that isn't one plain name (no `/`).

**Checks on the phones and the desktop app:**

- The Android share target refuses content URIs that name another user (`0@…`), as well as
  `file://` and AuthDeck's own URIs.
- A phone saves a download under the name and size the computer offered (`file.offered`), and
  refuses a `file.pull` reply whose name or size differs.
- The phones strip Unicode format characters from names before showing or saving them.
- The desktop app refuses paths inside the agent home before asking the agent to send them, and
  escapes notification text on Linux, where notifications read markup.

Every transfer line in the agent's log goes through the same `logSafe` as the link server's lines,
so a device's name or a file name can't carry control or format characters into the log.

## Measured in the spike (loopback, MacBook, 2 GiB random file)

Setup: Apple M5 Pro (15 cores), macOS 27.2, Node 22.23, OpenJDK 21.0.13 with OkHttp 4.12, and
Swift 6.4 with URLSession in an ephemeral session. Everything runs over 127.0.0.1. The file is 2 GiB
of random bytes, and every byte is hashed on both sides. Each run includes the offer, the status
call, the finish and its `fsync`. Raw rows are in `spikes/file-transfer/results/bench.json`.

Each cell is **MB/s** (MiB per second) followed by **(client CPU / agent CPU)**. CPU is the
process's user plus system time as a percentage of one core over the run, so 250 means 2.5 cores.
↑ is phone to computer; ↓ is computer to phone.

| Chunk | Conns | Kotlin ↑ | Kotlin ↓ | Swift ↑ | Swift ↓ |
|---:|---:|---:|---:|---:|---:|
| 4 MiB | 1 | 408 (74 / 47) | 360 (88 / 30) | 486 (44 / 48) | 968 (86 / 76) |
| 4 MiB | 2 | 613 (103 / 67) | 485 (126 / 40) | 650 (57 / 62) | 1533 (135 / 113) |
| 4 MiB | 4 | 650 (115 / 74) | 569 (187 / 52) | 722 (64 / 75) | 1523 (136 / 140) |
| 4 MiB | 8 | 709 (130 / 81) | 564 (294 / 53) | 675 (64 / 72) | 1446 (138 / 140) |
| 16 MiB | 1 | 590 (102 / 63) | 497 (115 / 35) | 794 (61 / 72) | 1387 (106 / 95) |
| 16 MiB | 2 | 617 (103 / 65) | 608 (160 / 43) | 717 (57 / 67) | 1624 (127 / 116) |
| 16 MiB | 4 | 690 (115 / 74) | 778 (257 / 57) | 781 (64 / 73) | 1398 (118 / 108) |
| 16 MiB | 8 | 725 (133 / 81) | 823 (368 / 67) | 781 (65 / 80) | 1511 (125 / 109) |
| 32 MiB | 1 | 683 (117 / 69) | 579 (128 / 38) | 927 (70 / 82) | 1546 (114 / 101) |
| 32 MiB | 2 | 668 (109 / 68) | 652 (160 / 44) | 760 (58 / 68) | 1323 (103 / 90) |
| 32 MiB | 4 | 689 (109 / 72) | 792 (261 / 58) | 760 (61 / 72) | 1443 (115 / 101) |
| 32 MiB | 8 | 711 (122 / 80) | 816 (296 / 62) | 825 (65 / 86) | 1419 (113 / 99) |

What the numbers say:

- **Every configuration is far faster than Wi-Fi.** Wi-Fi 6 delivers roughly 50–150 MB/s in
  practice. The slowest cell here is 360 MB/s, and the defaults (16 MiB, 4 connections) run at
  690–1 400 MB/s. On a phone the radio will be the limit, not this code: loopback only proves the
  server and clients are not the bottleneck, which was the point.
- **Uploads top out at the agent, around 700–930 MB/s.** Node's one JS thread decrypts TLS,
  hashes and issues the writes, and `fdatasync` after each chunk costs about a quarter of that.
  A one-off run without it reached 1 085 MB/s (Swift) and 907 MB/s (Kotlin) at 16 MiB × 4, with
  the agent at 100 % of a core. More connections do not raise this ceiling.
- **Downloads:** with 2 or more connections, Swift reaches 1.4–1.6 GB/s using about 1.2 cores. Kotlin reaches about 800 MB/s,
  and it is the JVM's own TLS that costs the CPU (2.5–3.7 cores at 4–8 connections). Android uses
  Conscrypt (BoringSSL) instead, so this column says nothing about Android CPU. Measure that on a
  device.
- **Chunk size:** 4 MiB is clearly slower with one connection. 16 and 32 MiB are within about
  10 % of each other.
- **CPU per side at the defaults:** Swift used 0.6 of a core up and 1.2 down. The agent used
  0.7–1.1 cores. At Wi-Fi speeds, a tenth of the throughput, expect about a tenth of the CPU.

Not measured here: real Wi-Fi, phone CPU and battery, and Android's Conscrypt.

## Measured with many files (0.6.0 and 0.6.1)

Setup: a Linux laptop with the agent in Electron's Node and, in the phone's place, the app's own
queue (TypeScript) and the Kotlin of the Android module on a JVM. Between them a relay holds the
bytes to the given speed and makes every round trip 5 ms longer. Both versions ran in turn on
24 and 25 December 2026, while the laptop had other work on three to four of its cores. It is not a
phone and not a Wi-Fi: what counts is the difference between the two versions.

Seconds until the last file had arrived. ↑ is phone to computer; ↓ is computer to phone.

| Files | Speed | 0.6.0 ↑ | 0.6.0 ↓ | 0.6.1 ↑ | 0.6.1 ↓ |
|---|---:|---:|---:|---:|---:|
| 100 photos of 4 MB | 600 Mbit/s | 7.5, 93 of 100 arrived | 7.5, 93 of 100 arrived | 5.5 | 5.5 |
| 100 photos of 4 MB | 200 Mbit/s | 17.0 | 18.7 | 16.4 | 16.2 |
| 100 photos of 4 MB | 50 Mbit/s | 64.6 | 64.7 | 64.4 | 64.3 |
| 1,000 files of 50 KB | 600 Mbit/s | 93 of 1,000 arrived | 76 of 1,000 arrived | 10.7 | 11.3 |
| the same, without 0.6.0's limit | 600 Mbit/s | 51.6 | 48.2 | | |
| 1,000 files of 50 KB | 200 Mbit/s | 91 of 1,000 arrived | 75 of 1,000 arrived | 12.3 | 12.9 |
| 1,000 files of 50 KB | 50 Mbit/s | 96 of 1,000 arrived | 77 of 1,000 arrived | 13.1 | 15.2 |
| 60 files of 50 KB | 600 Mbit/s | 2.8 | 2.2 | 0.7 | 0.7 |
| one video of 1 GB | 600 Mbit/s | 13.5 | 13.5 | 13.5 | 13.4 |

- **0.6.1 loses none.** Every file arrived with the bytes it left with, and the agent refused not
  one of the 1,000 requests.
- **What the time went into.** A connection of its own for every file, each with its handshakes and
  40 ms of waiting for nothing, and the phone reading all of its records from the disk again for
  every file. One large file meets each of them once, and is as fast as before.
- **With only one side updated** all 1,000 small files arrive too, at 600 Mbit/s: in 58 s ↑ and
  54 s ↓ with 0.6.0's app and 0.6.1's agent, and in 234 s each way with 0.6.1's app and 0.6.0's
  agent, which takes 64 and then four a second.
- **The most in one second** was 103 small files over the relay, and 307 without it.

## Reliability tests

The spike's `scripts/reliability.mjs` ran each check against both of its clients on a 512 MiB
file, in 16 MiB chunks over 4 connections. All 24 passed. The same checks now run against the
real agent in `agent/test/transfer/reliability.test.ts`, with unpairing mid-upload added.

| Check | How it is caused | Result, both clients, both directions |
|---|---|---|
| Connection drops mid-chunk | The agent closes the socket halfway through chunk 3 (`FT_FAULT_DROP_CHUNK`) | One retry in place; the file is byte-identical |
| Client killed, then resumed | `SIGKILL` once 4 chunks are done; then a new run (upload: `--transfer <id>`; download: finds `.part.json`) | The new run moves only the 28 missing chunks; the file is identical |
| Agent restarted mid-transfer | `SIGKILL` the agent, wait 1.5 s, start it again on the same home | The client retries with backoff, gets 401 (tokens are in memory only), renews the token once over the control link and carries on; the file is identical |
| Corrupted chunk | The agent flips a byte in chunk 2, in its write path (upload) or its send path (download) | Upload: caught at once from the PUT reply's hash and resent. Download: caught by the status-hash comparison and fetched again. The file is identical |
| Wrong pin | The client is given a random pin | Refused during the TLS handshake, before any request; the agent records no chunk. Kotlin: `CertificateException` from the trust manager. Swift: the challenge is cancelled |
| Expired token | Idle timeout 500 ms, wait 700 ms | `401 token_expired` |
| Reused token, or another transfer's token | Finish, then PUT again; PUT with transfer B's token to transfer A | `401 token_used`; `401 token_wrong_transfer` |
| Name collision | The same file uploaded twice | `source.bin`, then `source (1).bin`; the first file is untouched |
| Not enough space | Offer 1 TiB with about 570 GiB free | Refused with `needed` and `free`, and no `.part` is created. The spike answered 507; the agent answers `file.offer` with `refused: 'insufficient_space'` |
| Bad chunk | A short body; an index past the end | `400 wrong_length`; `400 chunk_out_of_range` |

The phone modules run the same kinds of checks against a copy of the spike server on the host:
see [Tests](#tests).

## Running in the background

Checked against the current docs on 2026-11-19. Links are at the end of this section.

### Android: a user-initiated data transfer job (UIDT), one per transfer

- Use `JobInfo.Builder.setUserInitiated(true)` (API 34+) with `RUN_USER_INITIATED_JOBS`, and
  `ACCESS_NETWORK_STATE` for a network job. Google's options table recommends it for transfers "triggered by the user [where] you
  need to keep the user informed about the transfer's progress", with the examples "Uploading a
  photo, downloading a file". `dataSync` is no longer listed there.
- Rules:
  - The job can only be scheduled while the app is visible, or from a share activity on screen. That
    fits, because every transfer starts with a tap.
  - It must set a required network.
  - It must call `setNotification` within 10 s of `onStartJob`, or it gets an ANR.
  - It has no fixed time limit: it "may be able to run for an extended period of time as system
    conditions allow". The system still stops it if the network constraint is lost, under heat or
    low memory, or when the user presses Stop in Task Manager. Stop kills the process with no
    `onStopJob` call, so the chunk state must already be on disk. It is: it is saved after every
    chunk.
- Bind OkHttp to `JobParameters.getNetwork()`. Request the network without
  `NET_CAPABILITY_INTERNET`, so a Wi-Fi network that has no internet still counts.
  Google's docs don't show this case.
- Report progress with `setEstimatedNetworkBytes` and `updateTransferredNetworkBytes`. Set
  `setMinimumNetworkChunkBytes(16 MiB)`.
- **Not WorkManager:** "There is currently no Jetpack library that supports UIDT jobs." Below API 34
  (Android 13 and older), fall back to WorkManager's foreground-service worker.
- **Not a `dataSync` foreground service:** from Android 15, all of an app's `dataSync` services share 6 hours per
  24 hours. When the time runs out, `onTimeout` gives a few seconds; then the system throws. Android 16 also
  charges jobs that run next to a foreground service against the job quota, and says "consider
  using user initiated data transfer jobs instead".
- **Android 17:** apps that target API 37 need the runtime permission `ACCESS_LOCAL_NETWORK`, in the
  Nearby devices group, for any LAN connection, OkHttp included. A missing permission shows up as a TCP
  timeout. The app targets 36.

### iOS: an in-process URLSession, inside `BGContinuedProcessingTask` on iOS 26

- The transfer runs in a normal (not background) `URLSession` in the app's process. That is what the
  spike measured: delegate pinning, parallel connections, and streaming with one-pass hashing.
- **iOS 26 and later:** when the user starts a transfer, also submit a `BGContinuedProcessingTask`.
  - It must start in the foreground "in response to someone's action".
  - In the background it "can also use the network". It shows a system Live Activity with progress
    and a cancel button, fed from `task.progress`.
  - Tasks that show little progress are the first to be ended.
  - Field reports show unpredictable expiry. Treat it as best effort and rely on resume.
- **iOS 17–25:** use `beginBackgroundTask` to finish the chunks in flight and save state. Resume
  when the app comes back.
- **Not a background URLSession.** The spike says no, for three reasons:
  1. "Only upload tasks from a file are supported." Each 16 MiB chunk would have to be copied to a
     temporary file first: an extra read and write of every byte. Hashing could no longer happen
     in the stream, because `nsurlsessiond` does the I/O.
  2. Server-trust challenges *can* be handled in a background session, but Apple DTS says each one
     costs an app resume against the resume rate limiter, whose cost doubles each time, so
     many chunk tasks would add up to long waits. That is Quinn's 2017 forum answer; no current doc
     restates it.
  3. A 2026 forum thread shows energy and data budget stalls on large background uploads even
     while the app was in front.

  A background session stays an option only for "finish while suspended" on old iOS: few large
  tasks, file-based chunks, and the delays that come with them.
- **ATS and Local Network.**
  - iOS 17 stopped allowing IP-address connections by default. The app already sets
    `NSAllowsLocalNetworking`, which covers this; `NSAllowsArbitraryLoads` is not needed.
  - The Local Network prompt must have been answered in the foreground: in the background, an
    undetermined privilege is denied without a prompt. Pairing already triggers it.
  - Pin by device identity, never by IP.

### Saving received files

- **Android:**
  - Insert into `MediaStore.Downloads` with `RELATIVE_PATH = "Download/AuthDeck"` and
    `IS_PENDING = 1`. No storage permission is needed on API 29+ for the app's own files.
  - Write chunks straight into the pending item: open it in `"rw"` mode, then use `FileChannel`
    positional writes. Clear `IS_PENDING` when the file is finished.
  - A pending item expires after about 7 days, so a resume after that starts over.
  - Android 9 and older would need a storage permission the app blocks, so there files go to the
    app's own `Android/data/…/files/Download/AuthDeck`.
- **iOS:** save into the app's `Documents` folder. Set `UIFileSharingEnabled` and
  `LSSupportsOpeningDocumentsInPlace` to YES, so the folder shows under On My iPhone → AuthDeck in
  Files. Apple's key pages describe each key, but not that exact result.

### Share target

- **Android:**
  - Add a `SEND` / `SEND_MULTIPLE` intent filter on a small activity.
  - Read-URI grants last only as long as that activity. Pass the URIs to the UIDT job with
    `setClipData(clip, FLAG_GRANT_READ_URI_PERMISSION)` so the job holds the grant. This works
    only on non-persisted jobs, which is fine: resume restarts from a new tap or app launch.
  - A file picked with the system picker can keep a lasting grant instead
    (`takePersistableUriPermission`), which survives a restart. The module takes it when the
    provider offers one and releases it when the transfer ends (`SourceGrants.kt`).
- **iOS:** a Share Extension. The `expo-sharing` plugin the app already uses can now *receive*
  shares, but that is marked experimental, and its extension opens the main app, which Apple
  does not officially support. A large file goes from the extension to the app through an App
  Group; it is never sent from the extension.
  - AuthDeck ships no Share Extension. The app's side of one is `SharedInbox.swift`, which takes
    finished batches from the App Group, moves them into `AuthDeckShared/`, and deletes each file
    once its upload is done, cancelled or forgotten.

### Can Expo config plugins do all this?

Yes.

- **Android:** the local Expo module's own `AndroidManifest.xml` is merged by Gradle. It carries
  the permissions, the `JobService` (with `BIND_JOB_SERVICE`) and the share activity's intent
  filter, so no plugin is needed.
- **iOS:** `withInfoPlist` adds the keys (`UIFileSharingEnabled`,
  `LSSupportsOpeningDocumentsInPlace`, `BGTaskSchedulerPermittedIdentifiers`), or they go straight
  into `ios.infoPlist` in `app.json`.
- **iOS share extension:** a share extension target needs `withXcodeProject`; community plugins
  (`expo-share-intent`, `expo-share-extension`) do this already.
- **Background session relaunch:** `ExpoAppDelegateSubscriber` forwards
  `handleEventsForBackgroundURLSession`, if a background session is ever added.

Sources:
[UIDT](https://developer.android.com/develop/background-work/background-tasks/uidt) ·
[data transfer options](https://developer.android.com/develop/background-work/background-tasks/data-transfer-options) ·
[JobInfo.Builder](https://developer.android.com/reference/android/app/job/JobInfo.Builder) ·
[FGS timeout](https://developer.android.com/develop/background-work/services/fgs/timeout) ·
[FGS types](https://developer.android.com/develop/background-work/services/fgs/service-types) ·
[Android 16 changes](https://developer.android.com/about/versions/16/behavior-changes-all) ·
[local network permission](https://developer.android.com/privacy-and-security/local-network-permission) ·
[background activity starts](https://developer.android.com/guide/components/activities/background-starts) ·
[MediaStore](https://developer.android.com/training/data-storage/shared/media) ·
[receiving shares](https://developer.android.com/training/sharing/receive) ·
[merged manifests](https://developer.android.com/build/manage-manifests) ·
[background downloads (Apple)](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background) ·
[BGContinuedProcessingTask](https://developer.apple.com/documentation/backgroundtasks/bgcontinuedprocessingtask) ·
[long-running tasks](https://developer.apple.com/documentation/backgroundtasks/performing-long-running-tasks-on-ios-and-ipados) ·
[TN3179 local network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy) ·
[NSAllowsLocalNetworking](https://developer.apple.com/documentation/bundleresources/information-property-list/nsapptransportsecurity/nsallowslocalnetworking) ·
[UIFileSharingEnabled](https://developer.apple.com/documentation/bundleresources/information-property-list/uifilesharingenabled) ·
[DTS: server trust in background sessions](https://developer.apple.com/forums/thread/28713) ·
[DTS: background upload budgets](https://developer.apple.com/forums/thread/849761) ·
[DTS: TLS for accessories](https://developer.apple.com/forums/thread/703234) ·
[Expo mods](https://docs.expo.dev/config-plugins/mods/) ·
[expo-sharing](https://docs.expo.dev/versions/latest/sdk/sharing/)

Not confirmed by any doc: UIDT's real maximum runtime; how server trust behaves in a background
session today; `BGContinuedProcessingTask`'s Info.plist requirements and runtime limits; whether a UIDT job can
require a LAN-only network; and how much memory a share extension may use.

## Threat model

| Threat | What they can do | What stops it | Left open |
|---|---|---|---|
| **LAN attacker** (sees and changes traffic, can connect to 47475) | Read or change file bytes in flight; impersonate the agent; use a transfer | TLS 1.3, and the phone checks the agent's key against the pin it got over Noise, not a CA. A wrong pin is refused before any request is sent. Every request needs a token that only a paired device can get, over Noise. A changed chunk would fail TLS first, and the hash check second. Connection limits (256 in all, 16 per device, 8 unproven per address; a full port evicts from the address holding the most unproven connections), a 10-second handshake and 5-second header deadline, and a closed connection after every 401, 403 or 503 | They can see that 47475 is open and read the certificate, which shows only what `GET /authdeck/hello` already shows: an AuthDeck agent is here. A flood of handshakes still costs the agent CPU. A neighbour with about 256 addresses can still crowd a phone off a full port (see Connections). |
| **Stolen token** (a bug that leaks it, or someone with access to the phone's memory) | Act on **one** transfer, until it finishes, 15 idle minutes pass, or 24 hours are up. Upload: write chunks into that `.part`. Download: read that one file. | A token covers one transfer and one device; the agent stores only its hash; it is never logged or written to disk on either side; it travels only inside Noise and inside TLS to the pinned key; it ends at finish, cancel and unpair. An upload is checked against the *phone's* manifest at finish, so a chunk the thief changed shows up as `chunk_mismatch` and is resent. | Binding the token to the TLS session (RFC 9266 exporter) would make a stolen token useless, but URLSession has no way to read the exporter. Not planned. |
| **Malicious paired device** | It can already run commands as you, so file transfer gives it nothing new in power. In bytes: send files into the receive folder; download files the computer offered. | Names are sanitized, files land only in the receive folder and never overwrite, and downloads need an `offerId` the *computer* created: there is no way to ask for an arbitrary path. At most 16 open transfers per device, 64 requests whose files have not arrived, and offers must fit in free space less what open uploads still owe. Unpairing revokes its tokens, closes its transfer connections, cancels its transfers and deletes their `.part` files; an offer or pull still waiting on the disk when the unpair lands checks again afterwards, deletes its `.part` and is refused with the not-paired error, so nothing is left behind. Received files carry the downloaded-file mark. | It can fill the disk up to the 256 MiB reserve, one transfer after another. The agent's log names every file it saves and the device it came from. |
| **Path traversal in names** | `../../.ssh/authorized_keys`, `C:\Windows\…`, `CON`, `CON .txt`, control characters (C0 and C1), line separators, bidi tricks, a 4 KB name | `sanitizeName` keeps one plain name (see [Names](#names)). `.part` files are named by a random id. The final name is claimed with an exclusive create, which never follows a planted link. | Tested in `agent/test/transfer/`. |
| **Local process or account that can write in the receive folder** (a shared or external volume, or a pre-made `.authdeck-partial`) | Swap a `.part` for a symlink so the phone's bytes go into a file it chose, a chmod turns a 0600 file into 0644, or the "received file" is the link | The `.part` is created exclusive with `O_NOFOLLOW` and written only through the handle opened then; size and chmod use the handle; after a restart it is reopened with `O_NOFOLLOW` and must be the same device and inode; after the rename the placed entry must be that inode, or it is unlinked and the transfer ends. `.authdeck-partial` that is a link is refused; one owned by another account or writable by others is refused where the volume keeps permissions (see [The partial folder](#the-partial-folder)). | On a volume without permissions (FAT, exFAT) anyone with access can delete or replace a `.part`: the transfer then fails with `part_replaced` instead of writing elsewhere. A write into the `.part` itself is caught by finish's re-hash (FAT, exFAT, Windows) and the changed chunks are resent; after placing, the file sits in a folder they can write anyway. Clean-up skips a linked or foreign `.authdeck-partial`. Tested in `agent/test/ftattacks/partSymlink.test.ts` and `agent/test/ftattacks2/`. |
| **Hostile computer (a paired agent turned bad, or one the phone wrongly trusts)** | Offer many or huge downloads to fill the phone; answer with redirects or endless error bodies | The phone limits downloads running at once and counts space promised to open downloads before taking another. Both phone engines refuse HTTP redirects and read at most 64 KB of an error body. Forgetting a computer on the phone cancels its transfers. The Android share target refuses `file://` URIs and AuthDeck's own content URIs, so a share can't send the app's private files. | — |
| **Disk filling** | Offer a huge file, or many at once | The offer is refused unless free space, less what every open upload still owes, holds the file plus 256 MiB (tested with a 1 TiB offer). Offers are checked one at a time, so two can't pass on the same bytes. `ENOSPC` maps to 507. Uploads never started end after 10 minutes, transfers idle for a week end, and `.part` files idle for a week are deleted at start-up and daily. | — |

## Decisions the spike made

1. **iOS does not use a background URLSession.** It runs in the app's own URLSession, inside
   `BGContinuedProcessingTask` on iOS 26. Before 26 it pauses in the background and resumes when
   the app comes back. The reasons are in [Running in the background](#running-in-the-background).
2. **Download hashes are compared after the chunks, not per response.** A per-response hash would
   have to travel as an HTTP trailer, and URLSession cannot read trailers. Instead, the agent
   hashes each chunk as it reads it for sending, and the phone fetches all those hashes in one
   status call before finishing. It still costs one read per side.
3. **Use a placeholder instead of `link()` to place the file.** Hard links fail on exFAT and FAT,
   for example on an external drive used as the receive folder. The product should create the
   final name with an exclusive create (`open(…, 'wx')`, which fails if the name exists) and then
   rename the `.part` over that placeholder. It still never overwrites, and it works on every file
   system and on Windows.
4. **Count space reserved by open transfers** in the free-space check (the threat model above).
5. **Parallelism is 4, a fixed number.** On loopback, 1 to 8 connections are within about 15 % of
   each other, because the agent is the limit for uploads and one stream already fills it. Parallel
   streams matter on Wi-Fi, where one TCP stream rarely fills the link. 16 MiB chunks: 32 MiB was
   at most about 10 % faster, and it doubles the work lost on a failed chunk and the memory in
   flight.
6. **Keep `fdatasync` before each chunk is marked done.** It costs about 25 % on loopback, an
   upload ceiling of ~800 instead of ~1 090 MB/s, but that is still far above what Wi-Fi
   delivers. Without it, a power cut could leave a chunk marked done that never reached the disk.
7. **On Android, extend `X509ExtendedTrustManager`,** not plain `X509TrustManager`. Otherwise
   Conscrypt wraps the manager and adds its own hostname check, which an IP address fails.

## Where the code is

| Part | Files | Tests |
|---|---|---|
| Agent: link methods, offers, limits, timers | `agent/src/transfer/service.ts`, the `file.*` dispatch in `agent/src/server.ts`, `startFileTransfers` in `agent/src/agent.ts` | `agent/test/transfer/agent.test.ts` |
| Agent: transfer port | `transfer/httpsServer.ts`, `routes.ts`, `connections.ts`, `tokens.ts`, `cert.ts`, `der.ts` | `agent/test/transfer/reliability.test.ts` (real agent, both spike clients) |
| Agent: how much a device may ask, and transfers that are through | `transfer/allowance.ts`, `env/throttle.ts`, `transfer/finished.ts` | `agent/test/transfer/manyFiles.test.ts` |
| Agent: files on disk | `transfer/records.ts`, `names.ts`, `space.ts`, `cleanup.ts`, `quarantine.ts`; `receiveDir` and `transferPort` in `config.ts` | the same |
| Phone: native contract | `app/modules/authdeck-transfer/index.ts` | — |
| Android module | `app/modules/authdeck-transfer/android/` | JVM unit tests; `src/androidTest/host/run-instrumented.sh` on an emulator |
| iOS module | `app/modules/authdeck-transfer/ios/` (`Engine/` is plain Swift, also built by `Package.swift`) | `ios/Tests/run-tests.sh` on a simulator |
| Phone: queue, waiting and trying again | `app/src/transfer/controller.ts`, `holds.ts` (how long a computer is left alone), `waiting.ts` (the queue on disk) | `app/test/transfer/nothingLost.test.ts`, `waiting.test.ts` |
| Phone screens | `app/src/transfer/` (`picking.ts`: choosing files), `app/src/screens/transfer/` | `app/test/transfer/` |
| Desktop and CLI | `desktop/src/main/fileSending.ts`, `transferIpc.ts`, `trayTransfers.ts`; `agent/src/envcli/commands/send.ts`, `agent/src/transfer/sendCommand.ts` | desktop and agent tests |

## Wiring

| UI entry | Bridge or route | Handler |
|---|---|---|
| Phone: computer sheet → **Photos and videos** / **Files** | JS link `file.offer` → `AuthdeckTransfer.startUpload` | agent `FileTransfers.offerUpload`, then native upload → `PUT /ft/v1/transfers/:id/chunks/:i` → `TransferRoutes.putChunk` → `POST …/finish` → `finishUpload` |
| Phone: Android share sheet → **AuthDeck** | `ShareReceiverActivity` → `onShared` / `takeSharedItems` → JS chooses the computer → same as above | same as above; the URIs go to the job with `setClipData` |
| Phone: incoming file → **Save** (or saved without asking) | link event `file.offered` → JS → link `file.pull` → `AuthdeckTransfer.startDownload` | agent `FileTransfers.pull`, then `GET /ft/v1/transfers/:id/data` (Range) → `getChunk` → `GET …/:id` status → `POST …/finish` → `finishDownload` |
| Phone: incoming file → **Decline** | link `file.cancel { offerId }` | agent `FileTransfers.cancel` → `endOffer('declined')` |
| Phone: transfers list, progress | native `onProgress`, `onDone`, `onFailed`, `onPaused`, `onCancelled` → JS | the native chunk loop |
| Phone: **Pause** / **Cancel** (list, or the Android notification) | `AuthdeckTransfer.pause` / `cancel`, and link `file.cancel { transferId }` | native job stop; agent revokes the tokens and deletes the `.part` |
| Phone: app start with unfinished transfers | `listTransfers` → `onNeedsToken` → link `file.token` → `provideToken` | agent `FileTransfers.newToken`, then `GET …/:id` status |
| Computer: drop, **Send files…**, tray and right-click menu "Send Files to <device>…" | desktop main → `RunningAgent.offerToDevice` | agent `FileTransfers.offerToDevice` → link event `file.offered` |
| Computer: `authdeck send <file>... [--device <name>]` | envcli → the local socket (`envSocketContract.ts`, `send`) | `transfer/sendCommand.ts` → `offerToDevice`, progress from `FileTransfers.subscribe` |
| Computer: progress and results | agent events `transfer.progress`, `transfer.ended` | `ProgressReporter`, `TransferRoutes` |
| Computer: **Save received files to** | desktop → `agent.json` `receiveDir` | `receiveDirFor` in `config.ts`, read on each offer |

## Tests

- **Agent:** `cd agent && npm test`. The reliability suite moves 512 MiB files, so it runs only
  with `AUTHDECK_FT_RELIABILITY=1`, and needs the spike's Kotlin and Swift clients built (see
  below).
- **Android module:** after `npx expo prebuild -p android` in `app/`,
  `cd app/android && ./gradlew :authdeck-transfer:testDebugUnitTest` runs the JVM tests. For the
  instrumented tests, build `:authdeck-transfer:assembleDebugAndroidTest`, start an emulator
  headless (`-no-window -no-audio`), and run
  `app/modules/authdeck-transfer/android/src/androidTest/host/run-instrumented.sh <emulator-serial> <scratch dir>`.
  It refuses a serial that isn't an emulator. They cover 300 MiB each way, a name collision, a
  wrong pin, pause and resume, the share target, a file with no lasting read grant, and a process
  killed mid-upload and resumed. `HARNESS_PORT` and `HARNESS_CONTROL_PORT` move the host harness
  off 47700/47701.
- **iOS module:** `app/modules/authdeck-transfer/ios/Tests/run-tests.sh` creates its own simulator,
  boots it headless, runs the unit tests and then the integration tests against the spike server
  (300 MiB both ways, a wrong pin, a refused token, pause, background time running out, a shared
  file deleted after its upload, and an app killed mid-transfer and resumed in both directions,
  with the upload's file moved in between so the bookmark has to find it), and deletes the
  simulator. `FT_PORT` and `FT_CONTROL_PORT` move the server off 47710/47711.

### Running the spike

```
cd agent && npm install            # only for the TypeScript checker
cd ../spikes/file-transfer
node --test 'server/test/*.test.ts'                      # names, tokens, certificate
(cd kotlin-client && JAVA_HOME=/opt/homebrew/opt/openjdk@21 gradle -q installDist)
(cd swift-client && swiftc -O -o ftclient *.swift)
node scripts/reliability.mjs                             # fault tests, both clients
node scripts/bench.mjs                                   # the table above (needs ~5 GB free)
```

Both scripts start their own server on 127.0.0.1 (ports 47682–47685) and work under `.t/` at the
repo root.

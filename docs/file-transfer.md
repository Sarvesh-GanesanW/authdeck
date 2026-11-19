# File transfer between phone and computer

Status: **spike done, not product code yet.** The spike lives in `spikes/file-transfer/` on the
`file-transfer` branch. It has a Node TLS server, a Kotlin/OkHttp client and a Swift/URLSession
client, and it measured and fault-tested the design below on loopback. This page records the
design as the spike proved it, the wire protocol, the numbers, the background-transfer rules per OS,
the threat model, and the build plan.

## The design, as proven

**Transport.** Files go straight over the local network to the agent: there is no cloud and no
relay. The agent opens a second port, **47475**, just for file bytes. The Noise link on 47474 carries
only small control messages: offers, tokens and the pin.

**TLS.**

- 47475 serves HTTPS with **TLS 1.3 only**. Its certificate is a self-signed ECDSA P-256
  certificate, made once and kept in the agent home as `transfer-tls-key.pem` and
  `transfer-tls-cert.pem`, both mode 0600. The agent refuses to start the port if the key is
  readable by others.
- Node can make the key and the signature, but it **cannot build an X.509 certificate**: there is
  no API for it, and `X509Certificate` only parses. The spike does not shell out to openssl and
  adds no library. `server/der.ts` is about 70 lines of DER encoders for one fixed certificate
  shape (v3, `CN=AuthDeck Agent file transfer`, `basicConstraints CA:FALSE`, `extKeyUsage
  serverAuth`, valid until 9999-12-31). The certificate is signed with `crypto.sign`, and Node's
  own `X509Certificate.verify` and `checkPrivateKey` check it at every load. openssl, the JDK and
  Apple's Security framework all accepted it.
  The fallback, if we would rather not own the encoder, is `@peculiar/x509` (MIT; pure TS on
  WebCrypto). It is not small, though: it brings `tsyringe`, `reflect-metadata` and four
  `@peculiar/asn1-*` packages.
- The certificate expires in 9999 on purpose: devices trust the **pin**, not a CA or a date.
  The pin is `base64(SHA-256(SubjectPublicKeyInfo DER))` of the agent's key. It reaches a paired
  device inside the encrypted Noise link with every offer, so it is never trust-on-first-use.
  A new certificate for the same key keeps the pin.
- Every transfer is authorised by a **one-time token** issued over the Noise link. The token is
  bound to one device and one transfer. It dies after 2 minutes without use, after 1 hour in all,
  and as soon as the transfer finishes.

**Speed.**

- On the phone, bytes move only in native code: Kotlin OkHttp on Android, Swift URLSession on iOS.
  They go from file to socket and from socket to file, never across the JS bridge. JS sees only
  progress and the result.
- A file is cut into **16 MiB chunks**, sent over up to **4 connections** in parallel. On
  loopback, more connections barely helped, so the right number has to come from Wi-Fi. There is
  no compression.
- The agent writes each chunk at its offset into a preallocated `.part` file. Preallocation is
  `ftruncate`, which makes a sparse file on APFS, ext4 and NTFS, so it reserves no space. The
  free-space check up front is what protects the disk.

**Reliability.**

- **Per-chunk SHA-256.** The sender hashes each chunk as it reads it, and the receiver hashes it
  as it writes it: one pass each, no second read. For an upload, the agent returns its hash in the
  PUT reply and the phone compares it at once. Finish then carries the phone's full manifest, which
  is the final gate. For a download, the agent hashes each chunk as it reads it for sending and
  serves the hashes in the status reply; the phone compares them with its own before finishing.
- **Resume.** The receiver persists which chunks are done. On an upload that is the agent, in
  `<agent home>/transfers/<id>.json`, written after each chunk's `fdatasync`. On a download it is
  the phone, in `<file>.part.json`. The sender asks for status and sends only what is missing. A
  restarted agent keeps its transfers but not its tokens: the phone gets a 401 and asks for a new
  token over the link.
- **Finish.** Before the final rename, the agent calls `fsync` and checks the size. It never
  overwrites a file: placing the file uses `link()`, which fails with `EEXIST` instead of
  replacing, so the new file becomes "name (1).ext", "name (2).ext" and so on. The same holds for
  a file another program creates in the meantime.
- **Free space** is checked when the offer arrives (file size plus a 256 MiB reserve), before any
  byte is written. `ENOSPC` during a write still maps to 507 `disk_full`.

## Protocol

### On the Noise link (port 47474)

These are new encrypted link requests, next to `apps.list`, `fs.list` and the rest in
`agent/src/server.ts`. The spike stands them in with a plain-HTTP control port on 127.0.0.1
(`server/control.ts`). Product names:

| Request | From | Body | Reply |
|---|---|---|---|
| `file.offer` | phone | `{ name, size, chunkSize }` | `{ transferId, token, port, spkiSha256, name }`, where `name` is the sanitized name; or `insufficient_space` with `{ needed, free }` |
| `file.pull` | phone (after the computer offered a file, below) | `{ offerId, chunkSize }` | `{ transferId, token, port, spkiSha256, name, size }` |
| `file.token` | phone | `{ transferId }` | `{ transferId, token, port, spkiSha256 }`; refused if the transfer belongs to another device |
| `file.cancel` | phone | `{ transferId }` | `{}`: ends the tokens, deletes the `.part` and the record |
| event `file.offered` | agent | `{ offerId, name, size }` | the desktop or CLI "send to phone" put a file up for this device |

`port` and `spkiSha256` come with every reply, so the phone always has the current values. It
dials the same address it uses for the Noise link.

### On the transfer port (47475, HTTPS)

Every request carries `Authorization: Bearer <token>`. Transfer ids are 32 lowercase hex
characters.

| Method and path | Purpose | Request | Success |
|---|---|---|---|
| `GET /ft/v1/transfers/:id` | status, the chunk manifest | — | `200 { id, direction, name, size, chunkSize, chunkCount, chunks: [{ index, sha256 }] }`. For an upload: the chunks written. For a download: the chunks the agent has read for sending, with its hash of each |
| `PUT /ft/v1/transfers/:id/chunks/:index` | upload one chunk | body = the chunk; `Content-Length` must be exactly `min(chunkSize, size − index·chunkSize)`. The offset is `index·chunkSize` | `200 { index, sha256 }`, the agent's hash of what it wrote, after `fdatasync` |
| `GET /ft/v1/transfers/:id/data` | download one chunk | `Range: bytes=<start>-<end>`, exactly one chunk | `206` with `Content-Range` and `X-Chunk-Index` |
| `POST /ft/v1/transfers/:id/finish` | upload: check and place the file. Download: close the transfer | upload: `{ sha256: [hex per chunk] }`; download: `{}` | upload: `200 { savedAs, size }`; download: `200 { size }`. Either way the transfer's tokens die |

**Token format.** `ft1_` + base64url of 32 random bytes. The agent keeps only SHA-256(token) →
`{ transferId, deviceId, idle deadline, hard deadline, revoked }`. Lookup is by hash, so no
comparison leaks timing about the token.

**Errors.** Every error is JSON, `{ error, message, ...details }`:

| Status | `error` | Meaning; what the client does |
|---|---|---|
| 400 | `wrong_length`, `chunk_out_of_range`, `chunk_too_long`, `bad_manifest`, `bad_json` | client bug; stop |
| 401 | `token_missing`, `token_unknown`, `token_expired`, `token_used`, `token_wrong_transfer` | ask for `file.token` once, then retry |
| 403 | `device_mismatch` | stop |
| 404 | `transfer_unknown` | the transfer is gone (cancelled, or finished elsewhere); start again |
| 405 | `wrong_direction`, `method_not_allowed` | client bug; stop |
| 409 | `chunk_busy` | the same chunk is already arriving on another connection; back off and retry |
| 409 | `chunks_missing` `{ chunks }` | finish came too early; send those chunks |
| 409 | `chunk_mismatch` `{ chunks }` | the manifest disagrees with the agent; those chunks are reset, so resend them |
| 409 | `source_changed` | the computer's file changed or moved during a download; start again |
| 411 | `length_required` | send `Content-Length` |
| 416 | `range_required`, `range_not_chunk` | ask for exactly one chunk |
| 507 | `insufficient_space` (offer), `disk_full` (write) | tell the user how much room is needed |
| 5xx, network error | — | retry with backoff, 250 ms doubling to 4 s, 10 attempts |

**Resume, step by step.**

1. The phone keeps `{ transferId }` for an upload, and the `.part` plus `.part.json` for a
   download.
2. When it comes back, it calls `file.token { transferId }`, then `GET` status.
3. It sends or fetches only the chunks status doesn't list as done (upload), or that its own state
   doesn't (download).
4. Upload: for done chunks this run never saw, it hashes them locally to build the finish manifest.
   That is the only re-read, and it happens only on resume.
5. Download: before finish, it compares every chunk's hash with the status reply and fetches again
   any that differ.

## Measured (loopback, MacBook, 2 GiB random file)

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

Not measured here: real Wi-Fi, phone CPU and battery, and Android's Conscrypt. Those come next,
on the user's phone.

## Reliability tests

`scripts/reliability.mjs` ran each check against both clients on a 512 MiB file, in 16 MiB chunks
over 4 connections. All 24 passed.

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
| Not enough space | Offer 1 TiB with about 570 GiB free | `507 insufficient_space` with `needed` and `free`; no `.part` is created |
| Bad chunk | A short body; an index past the end | `400 wrong_length`; `400 chunk_out_of_range` |

`server/test/` adds unit tests for names (path traversal, device names, length, collisions),
tokens (scope, idle and hard expiry, revocation) and the certificate (self-signed, P-256, mode
0600, refuses a readable key, the pin is stable across loads).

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
  `NET_CAPABILITY_INTERNET`, so a Wi-Fi network that has no internet still counts. Docs don't show
  this case; test it on a device.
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
  timeout. The app targets 36 today, so this waits until we move to 37.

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
  - A pending item expires after about 7 days, so a resume after that starts over. Positional
    writes through a MediaStore descriptor still need a device test.
- **iOS:** save into the app's `Documents` folder. Set `UIFileSharingEnabled` and
  `LSSupportsOpeningDocumentsInPlace` to YES, so the folder shows under On My iPhone → AuthDeck in
  Files. Apple's key pages describe each key, but not that exact result: confirm it on a device.

### Share target

- **Android:**
  - Add a `SEND` / `SEND_MULTIPLE` intent filter on a small activity.
  - Read-URI grants last only as long as that activity. Pass the URIs to the UIDT job with
    `setClipData(clip, FLAG_GRANT_READ_URI_PERMISSION)` so the job holds the grant. This works
    only on non-persisted jobs, which is fine: resume restarts from a new tap or app launch.
- **iOS:** a Share Extension. The `expo-sharing` plugin the app already uses can now *receive*
  shares, but that is marked experimental, and its extension opens the main app, which Apple
  does not officially support. A large file goes from the extension to the app through an App
  Group; it is never sent from the extension.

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

| Threat | What they can do | What stops it | Left for the build |
|---|---|---|---|
| **LAN attacker** (sees and changes traffic, can connect to 47475) | Read or change file bytes in flight; impersonate the agent; use a transfer | TLS 1.3, and the phone checks the agent's key against the pin it got over Noise, not a CA. The spike shows a wrong pin is refused before any request is sent. Every request needs a token that only a paired device can get, over Noise. A changed chunk would fail TLS first, and the hash check second. | They can see that 47475 is open and read the certificate. That shows only what `GET /authdeck/hello` already shows: an AuthDeck agent is here. They can flood the port: copy 47474's per-address connection limits and header timeouts to 47475, and close the connection on any 401 instead of reading the body. |
| **Stolen token** (a bug that leaks it, or someone with access to the phone's memory) | Act on **one** transfer, until it finishes, 2 idle minutes pass, or an hour is up. Upload: write chunks into that `.part`. Download: read that one file. | A token covers one transfer and one device; it is stored only as a hash; it is never logged; it travels only inside Noise and inside TLS to the pinned key; it dies at finish (the spike tests reuse and cross-transfer use). An upload is checked against the *phone's* manifest at finish, so a chunk the thief changed shows up as `chunk_mismatch` and is resent. | Binding the token to the TLS session (RFC 9266 exporter) would make a stolen token useless, but URLSession has no way to read the exporter. Not planned. |
| **Malicious paired device** | It can already run commands as you, so file transfer gives it nothing new in power. In bytes: send files into the receive folder; download files the computer offered. | Names are sanitized, files land only in the receive folder and never overwrite, and downloads need an `offerId` the *computer* created: there is no way to ask for an arbitrary path. Unpairing ends its transfers, because tokens are checked against the device on every request. | Unpairing must also cancel the device's open transfers and delete their `.part` files. Show incoming files in the agent window. |
| **Path traversal in names** | `../../.ssh/authorized_keys`, `C:\Windows\…`, `CON`, control characters, a 4 KB name | `sanitizeName` keeps one plain name: separators and Windows-forbidden characters become `_`; leading dots and trailing dots or spaces are dropped; device names like `CON` get a `_` prefix; the name is NFC-normalised and cut to 240 bytes. `.part` files are named by a random id. `link()` does not follow a symlink at the target, so a planted link name collides instead of redirecting. | Tested in `server/test/names.test.ts`. Keep the same tests in the agent. |
| **Disk filling** | Offer a huge file, or many at once | The offer is refused (507) unless free space ≥ size + 256 MiB, before any write (tested with a 1 TiB offer). `ENOSPC` maps to 507. | The spike checks each offer against free space alone. The `.part` is sparse, so two big offers can both pass. The agent must subtract the bytes still to come for every open upload. Limit open uploads per device (say 4). Delete stale `.part` files after 7 days. |

## Decisions the spike changes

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
5. **Parallelism stays at 4 for now, but the decision moves to the Wi-Fi test.** On loopback,
   1 to 8 connections are within about 15 % of each other, because the agent is the limit for
   uploads and one stream already fills it. Parallel streams matter on Wi-Fi, where one TCP
   stream rarely fills the link. Make the count a setting and tune it on the phone. 16 MiB
   chunks stay: 32 MiB was at most about 10 % faster, and it doubles the work lost on a failed
   chunk and the memory in flight.
6. **Keep `fdatasync` before each chunk is marked done.** It costs about 25 % on loopback, an
   upload ceiling of ~800 instead of ~1 090 MB/s, but that is still far above what Wi-Fi
   delivers. Without it, a power cut could leave a chunk marked done that never reached the disk.
7. **On Android, extend `X509ExtendedTrustManager`,** not plain `X509TrustManager`. Otherwise
   Conscrypt wraps the manager and adds its own hostname check, which an IP address fails.

## Build plan

Each slice owns its own files, so the slices can be built in parallel. The protocol tables above
are the contract between them.

| # | Slice | Owns | Contents | Done when |
|---|---|---|---|---|
| 1 | **Agent server** | `agent/src/transfer/*`, its tests, the `file.*` cases in `agent/src/server.ts`, the `receiveDir` setting in `agent/src/config.ts` | Port 47475: the certificate (`der.ts`, `cert.ts`), tokens, records, the routes, and the placeholder placement. The `file.offer` / `pull` / `token` / `cancel` link requests and the `file.offered` event. Free space counting open transfers. Connection limits on 47475, and closing on 401. Unpair cancels the device's transfers. `.part` clean-up. A `transfer.progress` event for the desktop. | Unit tests, plus the spike's reliability script ported to node:test against the real agent on a temp home |
| 2 | **Android module** | `app/modules/authdeck-transfer/android/**` | OkHttp client with an `X509ExtendedTrustManager` pin. UIDT `JobService` with its notification and Pause/Stop. Chunk state saved to disk. Writes into a MediaStore pending item. The share activity (intent filters in the module manifest). Expo module API: `startUpload`, `startDownload`, `pause`, `cancel`, `listPending`, and the events `progress`, `done`, `failed`. | Instrumented test on an emulator against a spike server on the host |
| 3 | **iOS module** | `app/modules/authdeck-transfer/ios/**`, the `ios.infoPlist` keys in `app/app.json` | URLSession pinning; the chunk streams (`ChunkPump`, `RangeSink`, both from the spike); `BGContinuedProcessingTask` on 26+, `beginBackgroundTask` before; saving to Documents; the same JS API as Android | XCTest against a spike server, on the simulator, run headless |
| 4 | **Phone UI** | `app/src/**` transfer screens, `app/modules/authdeck-transfer/index.ts` | "Send file" on a computer's page, the incoming-file sheet, the transfers list, the share-target flow, link calls through the existing link client | Jest, and a browser render of the screens |
| 5 | **Desktop UI and CLI** | `desktop/src/**` transfer parts, `agent/src/envcli/commands/send*` | "Send to phone…" for each device, the transfers panel, the "Save received files to" setting, Show in Finder or Explorer, and `authdeck send <path> [--device <name>]` | Desktop tests, and a hidden Electron render |
| 6 | **Docs** | `docs/file-transfer.md` (a user section), `docs/agent.md` (port 47475 and security), `README.md` | How to send and receive, where files land, the firewall note for 47475 on Windows | Review |

Slices 2 and 3 share only the JS API (`index.ts` types), which slice 4 owns. Agree on it first.

## Wiring

Every entry point below is planned for the build. The routes and handlers named for the agent
already exist in the spike as `routes.ts` and `control.ts`.

| UI entry | Bridge or route | Handler |
|---|---|---|
| Phone: computer page → **Send file** (file picker) | JS `AuthdeckTransfer.startUpload` ← link `file.offer` | agent `transfer/link.ts` `offerUpload` (spike: `control.ts` `offerUpload`), then native upload → `PUT /ft/v1/transfers/:id/chunks/:i` → `routes.ts` `putChunk` → `POST …/finish` → `finishUpload` |
| Phone: Android share sheet → **AuthDeck** | `ShareReceiverActivity` → JS chooses the computer → same as above | same as above; the URIs go to the UIDT job with `setClipData` |
| Phone: iOS share sheet → **AuthDeck** | Share extension → App Group → app opens on the send sheet | same as above |
| Phone: incoming-file sheet → **Save** | link event `file.offered` → JS → link `file.pull` → `AuthdeckTransfer.startDownload` | agent `pullDownload` (spike: `offerDownload`), then `GET /ft/v1/transfers/:id/data` (Range) → `getChunk` → `GET …/:id` → status → `POST …/finish` → `finishDownload` |
| Phone: transfers list, progress | native event `progress` → JS store | the native module's chunk loop |
| Phone: transfers list → **Pause** / **Cancel** | `AuthdeckTransfer.pause` / `cancel`, and link `file.cancel` | native job stop; agent `cancelTransfer` revokes the tokens and deletes the `.part` |
| Phone: app launch with unfinished transfers | `AuthdeckTransfer.listPending` → link `file.token` → native resume | agent `newToken` (spike: `control.ts` `newToken`), then `GET …/:id` status |
| Desktop: device row → **Send to phone…** | renderer → preload → IPC `transfer:offer` → `agentHost` | agent `offerToDevice(deviceId, path)` → link event `file.offered` |
| Desktop: transfers panel | agent event `transfer.progress` → IPC → renderer | the agent's routes, which report each chunk |
| Desktop: setting **Save received files to** | IPC `settings:set` → `agent.json` `receiveDir` | `config.ts`, read on each offer |
| Desktop: finished row → **Show in Finder** | IPC → `shell.showItemInFolder` | Electron |
| CLI: `authdeck send <path> [--device <name>]` | envcli → the local socket (`envSocketContract.ts`) | agent `offerToDevice` |

## Running the spike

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

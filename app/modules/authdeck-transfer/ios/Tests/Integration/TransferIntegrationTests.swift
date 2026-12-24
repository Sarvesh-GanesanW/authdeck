import CryptoKit
import XCTest
@testable import AuthdeckTransferEngine

/// End-to-end runs against the spike server on the host (Tests/run-tests.sh starts it and passes
/// the settings below through `TEST_RUNNER_*`). The tests play the JS side: they make offers and
/// fetch tokens over the spike's control port (the stand-in for the Noise link), then drive the
/// engine exactly as the module does.
///
/// The kill/resume tests run in two xcodebuild invocations: the `kill` phase SIGKILLs the test
/// process mid-transfer; the `resume` phase starts a fresh engine on the same folders.
final class TransferIntegrationTests: XCTestCase {
  private static let mib = 1024 * 1024
  private static let chunkSize = 16 * mib
  private static let connections = 4
  private static let chunksBeforeKill = 4
  private static let transferTimeout: TimeInterval = 600

  private var settings: Settings!

  override func setUpWithError() throws {
    settings = try Settings.fromEnvironment()
  }

  // 300 MiB both ways ------------------------------------------------------------------------------

  func testUploadThenDownloadOf300MiB() throws {
    try settings.requirePhase("main")
    let phone = try Phone(settings: settings, name: "main")

    let offer = try settings.control("/control/upload-offer", ["name": "source.bin", "size": settings.sourceSize, "chunkSize": Self.chunkSize])
    let upStarted = Date()
    try phone.manager.startUpload(settings.request(offer, name: "source.bin", size: settings.sourceSize, source: settings.sourceFile))
    let upDone = try phone.events.wait(for: .onDone, offer.transferId, timeout: Self.transferTimeout)
    let upSeconds = Date().timeIntervalSince(upStarted)
    let savedOnAgent = settings.receiveDir.appendingPathComponent(try XCTUnwrap(upDone["savedName"] as? String))
    XCTAssertEqual(try sha256(of: savedOnAgent), settings.sourceSha256, "the computer's copy differs from the phone's file")

    let downStarted = Date()
    let saved = try download(phone)
    let downSeconds = Date().timeIntervalSince(downStarted)
    XCTAssertEqual(try sha256(of: saved), settings.sourceSha256, "the phone's copy differs from the computer's file")
    XCTAssertEqual(saved.lastPathComponent, "source.bin")

    // The name is taken now: a second download of the same file must not replace the first.
    let second = try download(phone)
    XCTAssertEqual(second.lastPathComponent, "source (1).bin")
    XCTAssertEqual(try sha256(of: saved), settings.sourceSha256)

    let megabytes = Double(settings.sourceSize) / Double(Self.mib)
    print(String(format: "THROUGHPUT upload %.0f MB/s (%.2f s), download %.0f MB/s (%.2f s), %d MiB, chunk 16 MiB x%d",
                 megabytes / upSeconds, upSeconds, megabytes / downSeconds, downSeconds, Int(megabytes), Self.connections))
    XCTAssertEqual(phone.events.count(.onFailed), 0)
  }

  private func download(_ phone: Phone) throws -> URL {
    let offer = try settings.control("/control/download-offer", ["path": settings.sourceFile.path, "chunkSize": Self.chunkSize])
    try phone.manager.startDownload(settings.request(offer, name: "source.bin", size: settings.sourceSize))
    let done = try phone.events.wait(for: .onDone, offer.transferId, timeout: Self.transferTimeout)
    let uri = try XCTUnwrap(done["savedUri"] as? String)
    let saved = try XCTUnwrap(URL(string: uri))
    XCTAssertEqual(saved.deletingLastPathComponent().standardizedFileURL.path, phone.documents.standardizedFileURL.path)
    return saved
  }

  // Shared files ---------------------------------------------------------------------------------------

  func testASharedFileIsDeletedOnceItsUploadIsDone() throws {
    try settings.requirePhase("main")
    let phone = try Phone(settings: settings, name: "shared")
    let batch = phone.sharedFolder.appendingPathComponent("batch-1", isDirectory: true)
    try FileManager.default.createDirectory(at: batch, withIntermediateDirectories: true)
    let shared = batch.appendingPathComponent("shared.bin")
    let bytes = Data((0..<(3 * Self.mib)).map { UInt8(truncatingIfNeeded: $0) })
    try bytes.write(to: shared)
    let offer = try settings.control("/control/upload-offer", ["name": "shared.bin", "size": bytes.count, "chunkSize": Self.chunkSize])

    try phone.manager.startUpload(settings.request(offer, name: "shared.bin", size: Int64(bytes.count), source: shared))
    let done = try phone.events.wait(for: .onDone, offer.transferId, timeout: 60)

    XCTAssertEqual(try Data(contentsOf: settings.receiveDir.appendingPathComponent(try XCTUnwrap(done["savedName"] as? String))), bytes)
    XCTAssertFalse(FileManager.default.fileExists(atPath: shared.path), "the shared copy outlived its upload")
    XCTAssertFalse(FileManager.default.fileExists(atPath: batch.path), "the empty batch folder was left behind")
  }

  // Files that change ------------------------------------------------------------------------------------

  func testAFileThatIsWrittenToWhileItIsSentIsNotKept() throws {
    try settings.requirePhase("main")
    let phone = try Phone(settings: settings, name: "changing")
    let changing = settings.workDir.appendingPathComponent("changing.bin")
    try FileManager.default.copyItem(at: settings.sourceFile, to: changing)
    let offer = try settings.control("/control/upload-offer", ["name": "changing.bin", "size": settings.sourceSize, "chunkSize": Self.chunkSize])
    try phone.manager.startUpload(settings.request(offer, name: "changing.bin", size: settings.sourceSize, source: changing))
    _ = try phone.events.wait(for: .onProgress, offer.transferId, timeout: 30)

    // The beginning of every chunk, because it is not known which of them were read by now.
    let file = try FileHandle(forUpdating: changing)
    for start in stride(from: 0, to: Int(settings.sourceSize), by: Self.chunkSize) {
      try file.seek(toOffset: UInt64(start))
      try file.write(contentsOf: Data("another file".utf8))
    }
    try file.close()

    let failed = try phone.events.wait(for: .onFailed, offer.transferId, timeout: Self.transferTimeout)
    XCTAssertEqual(failed["code"] as? String, "source_changed")
    XCTAssertFalse(FileManager.default.fileExists(atPath: settings.receiveDir.appendingPathComponent("changing.bin").path),
                   "half of the old file and half of the new one was saved")
  }

  // Wrong pin --------------------------------------------------------------------------------------

  func testAWrongPinFailsAtOnceAndSendsNothing() throws {
    try settings.requirePhase("main")
    let phone = try Phone(settings: settings, name: "pin")
    let offer = try settings.control("/control/upload-offer", ["name": "pin.bin", "size": settings.sourceSize, "chunkSize": Self.chunkSize])
    var request = settings.request(offer, name: "pin.bin", size: settings.sourceSize, source: settings.sourceFile)
    request.spkiSha256 = lowercaseHex(SHA256.hash(data: Data("not the agent".utf8)))
    let started = Date()

    try phone.manager.startUpload(request)
    let failed = try phone.events.wait(for: .onFailed, offer.transferId, timeout: 30)

    XCTAssertEqual(failed["code"] as? String, "pin_mismatch")
    XCTAssertLessThan(Date().timeIntervalSince(started), 5, "a pin mismatch must not be retried")
    XCTAssertEqual(try settings.agentChunksDone(offer.transferId), 0, "the agent received a chunk despite the wrong pin")
    XCTAssertEqual(phone.events.count(.onProgress), 0)
  }

  // Misbehaving replies ---------------------------------------------------------------------------------

  /// A session to the spike for `offer`, as a job makes one.
  private func session(for offer: Settings.Offer) throws -> AgentSession {
    let endpoint = AgentEndpoint(host: "127.0.0.1", port: offer.port, pin: try XCTUnwrap(SpkiPin(hex: offer.pinHex)),
                                 transferId: offer.transferId, connections: 1)
    return AgentSession(endpoint: endpoint, control: JobControl(token: offer.token) {}, policy: RetryPolicy(), isNetworkAvailable: { true })
  }

  private func refusal(_ call: () throws -> Data) -> AgentRefusal? {
    do {
      _ = try call()
      return nil
    } catch {
      return error as? AgentRefusal
    }
  }

  func testARedirectIsNotFollowed() throws {
    try settings.requirePhase("main")
    let offer = try settings.control("/control/upload-offer", ["name": "redirect.bin", "size": 1, "chunkSize": Self.chunkSize])
    let agent = try session(for: offer)
    defer { agent.close() }
    // Followed, it would reach the status route with the token and succeed.
    let refused = refusal { try agent.perform(try agent.request("/redirect-probe", method: "GET", token: offer.token)) }
    XCTAssertEqual(refused?.status, 302)
    XCTAssertEqual(refused.map(action(for:)), .fail(.internal))
  }

  func testAnErrorBodyPast64KiBFailsTheRequest() throws {
    try settings.requirePhase("main")
    let offer = try settings.control("/control/upload-offer", ["name": "big-error.bin", "size": 1, "chunkSize": Self.chunkSize])
    let agent = try session(for: offer)
    defer { agent.close() }
    let refused = refusal { try agent.perform(try agent.request("/big-error-probe", method: "GET", token: offer.token)) }
    XCTAssertEqual(refused?.status, 400)
    XCTAssertEqual(refused?.code, replyTooLarge)
    XCTAssertTrue(refused?.body.isEmpty ?? false, "the oversized body was kept")
  }

  // Tokens, pauses and background time ------------------------------------------------------------------

  func testARefusedTokenAsksForANewOneAndCarriesOn() throws {
    try settings.requirePhase("main")
    let phone = try Phone(settings: settings, name: "token")
    let offer = try settings.control("/control/upload-offer", ["name": "token.bin", "size": settings.sourceSize, "chunkSize": Self.chunkSize])
    var request = settings.request(offer, name: "token.bin", size: settings.sourceSize, source: settings.sourceFile)
    request.token = "ft1_not-a-token-the-agent-issued"

    try phone.manager.startUpload(request)
    _ = try phone.events.wait(for: .onNeedsToken, offer.transferId, timeout: 30)
    XCTAssertEqual(phone.state(of: offer.transferId), "waiting-token")
    try phone.manager.provideToken(offer.transferId, token: try settings.control("/control/token", ["transferId": offer.transferId]).token)
    let done = try phone.events.wait(for: .onDone, offer.transferId, timeout: Self.transferTimeout)

    XCTAssertEqual(try sha256(of: settings.receiveDir.appendingPathComponent(try XCTUnwrap(done["savedName"] as? String))), settings.sourceSha256)
  }

  func testAPausedDownloadResumesWhereItStopped() throws {
    try settings.requirePhase("main")
    let phone = try Phone(settings: settings, name: "pause")
    let offer = try settings.control("/control/download-offer", ["path": settings.sourceFile.path, "chunkSize": Self.chunkSize])
    try phone.manager.startDownload(settings.request(offer, name: "paused.bin", size: settings.sourceSize))
    _ = try phone.events.wait(for: .onProgress, offer.transferId, timeout: 30)

    try phone.manager.pause(offer.transferId)
    let paused = try phone.events.wait(for: .onPaused, offer.transferId, timeout: 30)
    XCTAssertEqual(paused["reason"] as? String, "person")
    XCTAssertEqual(phone.state(of: offer.transferId), "paused")
    try phone.manager.resume(offer.transferId, token: nil)
    let done = try phone.events.wait(for: .onDone, offer.transferId, timeout: Self.transferTimeout)

    XCTAssertEqual(try sha256(of: try XCTUnwrap(URL(string: try XCTUnwrap(done["savedUri"] as? String)))), settings.sourceSha256)
  }

  func testWhenBackgroundTimeEndsTheTransferPausesAndCarriesOnInFront() throws {
    try settings.requirePhase("main")
    let background = ExpiringBackgroundTime()
    let phone = try Phone(settings: settings, name: "background", background: background)
    let offer = try settings.control("/control/upload-offer", ["name": "background.bin", "size": settings.sourceSize, "chunkSize": Self.chunkSize])
    try phone.manager.startUpload(settings.request(offer, name: "background.bin", size: settings.sourceSize, source: settings.sourceFile))
    _ = try phone.events.wait(for: .onProgress, offer.transferId, timeout: 30)

    background.expire(offer.transferId)
    let paused = try phone.events.wait(for: .onPaused, offer.transferId, timeout: 30)
    XCTAssertEqual(paused["reason"] as? String, "background-limit")
    XCTAssertEqual(background.endedIds, [offer.transferId], "the background time was not handed back")
    phone.manager.resumeAfterInterruption([.backgroundLimit])
    let done = try phone.events.wait(for: .onDone, offer.transferId, timeout: Self.transferTimeout)

    XCTAssertEqual(try sha256(of: settings.receiveDir.appendingPathComponent(try XCTUnwrap(done["savedName"] as? String))), settings.sourceSha256)
  }

  // Killed mid-transfer, then resumed ----------------------------------------------------------------

  func testUploadKilledMidway() throws {
    try settings.requirePhase("kill-upload")
    let phone = try Phone(settings: settings, name: "kill-upload")
    let offer = try settings.control("/control/upload-offer", ["name": "killed.bin", "size": settings.sourceSize, "chunkSize": Self.chunkSize])
    try offer.transferId.write(to: settings.workDir.appendingPathComponent("kill-upload.id"), atomically: true, encoding: .utf8)
    // Its own copy, so the resume phase can move it: the record's bookmark has to find it.
    try FileManager.default.copyItem(at: settings.sourceFile, to: settings.killedUploadSource)
    try phone.manager.startUpload(settings.request(offer, name: "killed.bin", size: settings.sourceSize, source: settings.killedUploadSource))
    try killOnceChunksAreDone(phone, offer.transferId)
  }

  func testUploadResumesAfterTheAppWasKilled() throws {
    try settings.requirePhase("resume-upload")
    let transferId = try String(contentsOf: settings.workDir.appendingPathComponent("kill-upload.id"), encoding: .utf8)
    let moved = settings.workDir.appendingPathComponent("kill-upload-moved.bin")
    try FileManager.default.moveItem(at: settings.killedUploadSource, to: moved)
    let phone = try Phone(settings: settings, name: "kill-upload")
    let restored = try resumeAfterKill(phone, transferId)

    let done = try phone.events.wait(for: .onDone, transferId, timeout: Self.transferTimeout)

    let saved = settings.receiveDir.appendingPathComponent(try XCTUnwrap(done["savedName"] as? String))
    XCTAssertEqual(try sha256(of: saved), settings.sourceSha256)
    let record = try XCTUnwrap(phone.store.loadAll().first { $0.transferId == transferId })
    XCTAssertEqual(record.sourcePath.map { URL(fileURLWithPath: $0).lastPathComponent }, moved.lastPathComponent,
                   "the resume did not follow the bookmark to the moved file")
    print("RESUME upload: \(restored / Int64(Self.chunkSize)) chunks were already done before the kill")
  }

  func testDownloadKilledMidway() throws {
    try settings.requirePhase("kill-download")
    let phone = try Phone(settings: settings, name: "kill-download")
    let offer = try settings.control("/control/download-offer", ["path": settings.sourceFile.path, "chunkSize": Self.chunkSize])
    try offer.transferId.write(to: settings.workDir.appendingPathComponent("kill-download.id"), atomically: true, encoding: .utf8)
    try phone.manager.startDownload(settings.request(offer, name: "killed.bin", size: settings.sourceSize))
    try killOnceChunksAreDone(phone, offer.transferId)
  }

  func testDownloadResumesAfterTheAppWasKilled() throws {
    try settings.requirePhase("resume-download")
    let transferId = try String(contentsOf: settings.workDir.appendingPathComponent("kill-download.id"), encoding: .utf8)
    let phone = try Phone(settings: settings, name: "kill-download")
    let restored = try resumeAfterKill(phone, transferId)

    let done = try phone.events.wait(for: .onDone, transferId, timeout: Self.transferTimeout)

    let saved = try XCTUnwrap(URL(string: try XCTUnwrap(done["savedUri"] as? String)))
    XCTAssertEqual(try sha256(of: saved), settings.sourceSha256)
    XCTAssertFalse(FileManager.default.fileExists(atPath: phone.store.partFile(transferId).path), "the partial file was left behind")
    print("RESUME download: \(restored / Int64(Self.chunkSize)) chunks were already done before the kill")
  }

  /// Waits until the phone's saved record shows a few chunks done, then dies like a killed app.
  private func killOnceChunksAreDone(_ phone: Phone, _ transferId: String) throws -> Never {
    let deadline = Date(timeIntervalSinceNow: Self.transferTimeout)
    while Date() < deadline {
      let saved = phone.store.loadAll().first { $0.transferId == transferId }
      if let saved, saved.chunkSha256.count >= Self.chunksBeforeKill {
        print("KILL after \(saved.chunkSha256.count) chunks")
        fflush(stdout)
        kill(getpid(), SIGKILL)
      }
      if phone.events.count(.onDone) > 0 { break }
      Thread.sleep(forTimeInterval: 0.005)
    }
    XCTFail("the transfer ended before \(Self.chunksBeforeKill) chunks could be seen; use a bigger file")
    exit(1)
  }

  /// A fresh engine finds the transfer waiting for a token, gets one over the "link" and goes on.
  /// Returns the bytes it already had.
  private func resumeAfterKill(_ phone: Phone, _ transferId: String) throws -> Int64 {
    let record = try XCTUnwrap(phone.manager.list().first { $0["transferId"] as? String == transferId })
    XCTAssertEqual(record["state"] as? String, "waiting-token")
    let restoredBytes = try XCTUnwrap(record["bytesDone"] as? Int64)
    XCTAssertGreaterThanOrEqual(restoredBytes, Int64(Self.chunksBeforeKill * Self.chunkSize))

    phone.manager.announceWaiting()
    _ = try phone.events.wait(for: .onNeedsToken, transferId, timeout: 5)
    let fresh = try settings.control("/control/token", ["transferId": transferId])
    try phone.manager.provideToken(transferId, token: fresh.token)

    let firstProgress = try phone.events.wait(for: .onProgress, transferId, timeout: 30)
    XCTAssertGreaterThanOrEqual(firstProgress["bytesDone"] as? Int64 ?? 0, restoredBytes, "the resume started over")
    return restoredBytes
  }
}

// Helpers ---------------------------------------------------------------------------------------------

/// What run-tests.sh hands over through `TEST_RUNNER_FT_*`.
struct Settings {
  let phase: String
  let controlURL: URL
  let workDir: URL
  let receiveDir: URL
  let agentHome: URL
  let sourceFile: URL
  let sourceSize: Int64
  let sourceSha256: String

  static func fromEnvironment() throws -> Settings {
    let env = ProcessInfo.processInfo.environment
    guard let control = env["FT_CONTROL_URL"], let work = env["FT_WORK_DIR"] else {
      throw XCTSkip("Integration settings missing: run Tests/run-tests.sh")
    }
    let workDir = URL(fileURLWithPath: work, isDirectory: true)
    let source = workDir.appendingPathComponent("source.bin")
    let size = (try FileManager.default.attributesOfItem(atPath: source.path)[.size] as? NSNumber)?.int64Value ?? 0
    return Settings(phase: env["FT_PHASE"] ?? "main", controlURL: URL(string: control)!, workDir: workDir,
                    receiveDir: workDir.appendingPathComponent("agent-receive"), agentHome: workDir.appendingPathComponent("agent-home"),
                    sourceFile: source, sourceSize: size, sourceSha256: env["FT_SOURCE_SHA256"] ?? "")
  }

  /// The killed upload's file; the resume phase moves it.
  var killedUploadSource: URL { workDir.appendingPathComponent("kill-upload-source.bin") }

  func requirePhase(_ wanted: String) throws {
    guard phase == wanted else { throw XCTSkip("runs in the \(wanted) phase") }
  }

  struct Offer {
    let transferId: String
    let token: String
    let port: Int
    let pinHex: String
  }

  /// One control request (the spike's stand-in for the Noise link).
  func control(_ route: String, _ fields: [String: Any]) throws -> Offer {
    var request = URLRequest(url: controlURL.appendingPathComponent(route))
    request.httpMethod = "POST"
    request.httpBody = try JSONSerialization.data(withJSONObject: fields.merging(["deviceId": "ios-simulator-test"]) { a, _ in a })
    let finished = DispatchSemaphore(value: 0)
    var reply: (Data?, URLResponse?, Error?) = (nil, nil, nil)
    URLSession.shared.dataTask(with: request) { reply = ($0, $1, $2); finished.signal() }.resume()
    finished.wait()
    if let error = reply.2 { throw error }
    let body = jsonObject(reply.0 ?? Data())
    guard (reply.1 as? HTTPURLResponse)?.statusCode == 200 else { throw NSError(domain: "control", code: 1, userInfo: ["body": body]) }
    // The spike sends the pin as base64; the product link sends lowercase hex (index.ts).
    let pinHex = lowercaseHex(Data(base64Encoded: body["spkiSha256"] as? String ?? "") ?? Data())
    return Offer(transferId: body["transferId"] as! String, token: body["token"] as! String, port: (body["port"] as! NSNumber).intValue, pinHex: pinHex)
  }

  func request(_ offer: Offer, name: String, size: Int64, source: URL? = nil) -> TransferRequest {
    TransferRequest(transferId: offer.transferId, token: offer.token, host: "127.0.0.1", port: Double(offer.port), spkiSha256: offer.pinHex,
                    chunkSize: Double(16 * 1024 * 1024), connections: 4, name: name, size: Double(size), sourceUri: source?.absoluteString)
  }

  /// Chunks the agent has recorded for an upload, read from its record on the host.
  func agentChunksDone(_ transferId: String) throws -> Int {
    let record = jsonObject(try Data(contentsOf: agentHome.appendingPathComponent("transfers/\(transferId).json")))
    return (record["chunkSha256"] as? [Any] ?? []).filter { $0 is String }.count
  }
}

/// One "app run": an engine on folders that persist across phases.
final class Phone {
  let store: TransferStore
  let documents: URL
  let sharedFolder: URL
  let manager: TransferManager
  let events = EventLog()

  init(settings: Settings, name: String, background: BackgroundKeeping = NoBackgroundTime()) throws {
    store = try TransferStore(folder: settings.workDir.appendingPathComponent("phone-\(name)/store"))
    documents = settings.workDir.appendingPathComponent("phone-\(name)/Documents", isDirectory: true)
    sharedFolder = settings.workDir.appendingPathComponent("phone-\(name)/AuthDeckShared", isDirectory: true)
    try FileManager.default.createDirectory(at: documents, withIntermediateDirectories: true)
    let events = events
    manager = TransferManager(store: store, documentsFolder: documents, background: background, sharedFolder: sharedFolder) {
      events.append($0, $1)
    }
  }

  func state(of transferId: String) -> String? {
    manager.list().first { $0["transferId"] as? String == transferId }?["state"] as? String
  }
}

/// Background time the test ends on demand, as iOS would.
final class ExpiringBackgroundTime: BackgroundKeeping {
  var onExpired: ((String) -> Void)?
  private let lock = NSLock()
  private var ended: [String] = []

  var endedIds: [String] { lock.withLock { ended } }

  func expire(_ transferId: String) { onExpired?(transferId) }
  func began(_ transferId: String, name: String, direction: TransferDirection, size: Int64) {}
  func progressed(_ transferId: String, bytesDone: Int64) {}
  func ended(_ transferId: String) { lock.withLock { ended.append(transferId) } }
}

/// Events as JS would receive them, with a wait for the first matching one.
final class EventLog {
  private let condition = NSCondition()
  private var events: [(TransferEvent, [String: Any])] = []

  func append(_ event: TransferEvent, _ body: [String: Any]) {
    condition.withLock {
      events.append((event, body))
      condition.broadcast()
    }
  }

  func count(_ event: TransferEvent) -> Int { condition.withLock { events.filter { $0.0 == event }.count } }

  /// The first `event` for `transferId`. A terminal event of another kind fails the wait at once.
  func wait(for event: TransferEvent, _ transferId: String, timeout: TimeInterval) throws -> [String: Any] {
    let deadline = Date(timeIntervalSinceNow: timeout)
    return try condition.withLock {
      while true {
        let mine = events.filter { $0.1["transferId"] as? String == transferId }
        if let found = mine.first(where: { $0.0 == event }) { return found.1 }
        if let ended = mine.first(where: { [.onFailed, .onCancelled, .onDone].contains($0.0) && $0.0 != event }) {
          throw NSError(domain: "transfer", code: 2, userInfo: [NSLocalizedDescriptionKey: "wanted \(event), got \(ended.0): \(ended.1)"])
        }
        guard condition.wait(until: deadline) else {
          throw NSError(domain: "transfer", code: 3, userInfo: [NSLocalizedDescriptionKey: "no \(event) within \(timeout) s"])
        }
      }
    }
  }
}

func sha256(of file: URL) throws -> String {
  let handle = try FileHandle(forReadingFrom: file)
  defer { try? handle.close() }
  var hasher = SHA256()
  while let piece = try handle.read(upToCount: 4 * 1024 * 1024), !piece.isEmpty { hasher.update(data: piece) }
  return lowercaseHex(hasher.finalize())
}

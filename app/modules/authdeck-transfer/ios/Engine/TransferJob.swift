import Foundation

private let maxFinishRounds = 3

/// One transfer's record, shared by its job and the manager. Every change goes through `update`,
/// which saves it, so the file on disk is never older than what either side has seen.
final class TransferEntry {
  private let lock = NSLock()
  private var stored: StoredTransfer
  private let store: TransferStore
  private var isRemoved = false

  init(_ stored: StoredTransfer, store: TransferStore) {
    self.stored = stored
    self.store = store
  }

  var transferId: String { lock.withLock { stored.transferId } }
  var snapshot: StoredTransfer { lock.withLock { stored } }

  /// Applies `change`, stamps the time and saves. A save failure is returned so the job can stop:
  /// progress it can't persist would be lost by a kill.
  @discardableResult
  func update(_ change: (inout StoredTransfer) -> Void) throws -> StoredTransfer {
    try lock.withLock {
      change(&stored)
      stored.updatedAt = nowMillis()
      if !isRemoved { try store.save(stored) }
      return stored
    }
  }

  /// Deletes the record and partial file; later updates stay in memory only.
  func removeFromDisk() {
    lock.withLock {
      isRemoved = true
      store.remove(stored.transferId)
    }
  }
}

/// Counts bytes done: whole chunks plus what is in flight, reset when a chunk is retried.
final class ProgressTally {
  private let lock = NSLock()
  private var doneBytes: Int64
  private var inFlight: [Int: Int64] = [:]
  private let onChange: (Int64) -> Void

  init(doneBytes: Int64, onChange: @escaping (Int64) -> Void) {
    self.doneBytes = doneBytes
    self.onChange = onChange
  }

  func add(_ bytes: Int, to index: Int) {
    let total = lock.withLock { () -> Int64 in
      inFlight[index, default: 0] += Int64(bytes)
      return doneBytes + inFlight.values.reduce(0, +)
    }
    onChange(total)
  }

  func restart(_ index: Int) { lock.withLock { inFlight[index] = nil } }

  func finish(_ index: Int, length: Int) {
    lock.withLock {
      inFlight[index] = nil
      doneBytes += Int64(length)
    }
  }

  func forget(_ length: Int64) { lock.withLock { doneBytes = max(0, doneBytes - length) } }
}

/// What a job needs from the world, passed in so tests can control it.
struct JobEnvironment {
  var policy = RetryPolicy()
  var documentsFolder: URL
  var isNetworkAvailable: () -> Bool = { true }
  /// Bytes done so far, including chunks in flight; called often, from worker threads.
  var onProgress: (Int64) -> Void = { _ in }
}

func freeBytesForImportantUsage(at folder: URL) -> Int64? {
  (try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
}

enum JobOutcome {
  case done(size: Int64, savedURL: URL?, savedName: String?)
  case failed(TransferFailure)
  case stopped(StopReason)
}

/// Runs one transfer's chunk loop to an outcome, on the calling thread, with `connections` workers.
final class TransferJob {
  let entry: TransferEntry
  let control: JobControl
  private let environment: JobEnvironment
  private let partFile: URL
  private var session: AgentSession?
  private let sessionLock = NSLock()

  init(entry: TransferEntry, control: JobControl, partFile: URL, environment: JobEnvironment) {
    self.entry = entry
    self.control = control
    self.partFile = partFile
    self.environment = environment
  }

  /// Pauses or cancels: requests in flight end at once, and `run` returns `.stopped`.
  func stop(_ reason: StopReason) {
    control.stop(reason)
    sessionLock.withLock { session }?.cancelAll()
  }

  func run() -> JobOutcome {
    let record = entry.snapshot
    guard let pin = SpkiPin(hex: record.spkiSha256) else { return .failed(TransferFailure(.badInput, "The computer's key pin is malformed.")) }
    let endpoint = AgentEndpoint(host: record.host, port: record.port, pin: pin, transferId: record.transferId, connections: record.connections)
    let agent = AgentSession(endpoint: endpoint, control: control, policy: environment.policy, isNetworkAvailable: environment.isNetworkAvailable)
    sessionLock.withLock { session = agent }
    defer { agent.close() }
    do {
      try control.check()
      switch record.direction {
      case .upload: return try upload(agent)
      case .download: return try download(agent)
      }
    } catch let stopped as JobStopped {
      return .stopped(control.stopReason ?? stopped.reason)
    } catch let failure as TransferFailure {
      // A pause that raced a failure is still a pause: the failure came from the cancelled requests.
      if let reason = control.stopReason { return .stopped(reason) }
      return .failed(failure)
    } catch {
      if let reason = control.stopReason { return .stopped(reason) }
      return .failed(TransferFailure(.internal, "The transfer stopped unexpectedly (\(type(of: error))). Try again."))
    }
  }

  // Upload ----------------------------------------------------------------------------------------

  private func upload(_ agent: AgentSession) throws -> JobOutcome {
    let record = entry.snapshot
    let source = try openSource(record)
    defer { source.close() }
    let fd = source.fd
    let openedAt = entry.snapshot.sourceModifiedAt
    let status = try agent.status()
    try checkStatusMatches(status, record)
    let layout = record.layout
    let agentDone = doneChunks(inStatus: status).filter { layout.contains($0.key) }
    // Our hashes stand only for chunks the agent still has; the rest are sent again.
    try entry.update { $0.chunkSha256 = $0.chunkSha256.filter { agentDone[$0.key] != nil } }
    let tally = ProgressTally(doneBytes: layout.bytes(in: agentDone.keys), onChange: environment.onProgress)
    var pending = layout.pending(excluding: Set(agentDone.keys))
    for _ in 0..<maxFinishRounds {
      try runWorkers(pending, count: record.connections) { index in
        try self.sendChunk(index, fd: fd, layout: layout, agent: agent, tally: tally)
      }
      let ours = entry.snapshot.chunkSha256
      let manifest = try (0..<layout.count).map { index in
        try ours[index] ?? hashFileRange(fd: fd, offset: layout.offset(of: index), length: layout.length(of: index))
      }
      if modificationTime(of: fd) != openedAt {
        try checkStillSame(fd: fd, layout: layout, sent: Dictionary(uniqueKeysWithValues: manifest.enumerated().map { ($0, $1) }))
      }
      do {
        let reply = try agent.finish(["sha256": manifest])
        return .done(size: record.size, savedURL: nil, savedName: reply["savedAs"] as? String)
      } catch let resend as ResendChunks {
        var seen = Set<Int>()
        pending = resend.indices.filter { layout.contains($0) && seen.insert($0).inserted }
        guard !pending.isEmpty else {
          throw TransferFailure(.chunkMismatch, "The computer asked to resend invalid chunks. Try again.")
        }
        try entry.update { stored in pending.forEach { stored.chunkSha256[$0] = nil } }
        tally.forget(layout.bytes(in: pending))
      }
    }
    throw TransferFailure(.chunkMismatch, "The computer kept receiving different bytes than were sent. Try again on a steadier connection.")
  }

  /// Opens the file and checks it is the one the transfer started with. A file the bookmark found
  /// somewhere new is remembered there, so later resumes look there first.
  private func openSource(_ record: StoredTransfer) throws -> OpenedSource {
    let source = try openUploadSource(record)
    var info = stat()
    guard fstat(source.fd, &info) == 0, Int64(info.st_size) == record.size else {
      source.close()
      throw TransferFailure(.sourceChanged, "The file changed since the transfer started. Send it again.")
    }
    let path = source.url.path
    let modifiedAt = modificationTime(info)
    guard path != record.sourcePath || modifiedAt != record.sourceModifiedAt || source.renewedBookmark != nil else { return source }
    do {
      if modifiedAt != record.sourceModifiedAt { try checkStillSame(fd: source.fd, layout: record.layout, sent: record.chunkSha256) }
      try entry.update {
        $0.sourcePath = path
        $0.sourceModifiedAt = modifiedAt
        if let renewed = source.renewedBookmark { $0.sourceBookmark = renewed }
      }
    } catch {
      source.close()
      throw error
    }
    return source
  }

  private func checkStatusMatches(_ status: [String: Any], _ record: StoredTransfer) throws {
    let size = (status["size"] as? NSNumber)?.int64Value
    let chunkSize = (status["chunkSize"] as? NSNumber)?.intValue
    guard size == record.size, chunkSize == record.chunkSize else {
      throw TransferFailure(.internal, "The computer describes this transfer differently (size or chunk size). Start it again.")
    }
  }

  /// Sends one chunk until the agent's hash of what it wrote equals ours of what we read.
  private func sendChunk(_ index: Int, fd: Int32, layout: ChunkLayout, agent: AgentSession, tally: ProgressTally) throws {
    let length = layout.length(of: index)
    let sha256 = try agent.withRetries(onRetry: { tally.restart(index) }) { token -> String in
      tally.restart(index)
      var request = try agent.request("/chunks/\(index)", method: "PUT", token: token)
      request.setValue(String(length), forHTTPHeaderField: "Content-Length")
      request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
      let pump = ChunkPump(fd: fd, offset: layout.offset(of: index), length: length) { tally.add($0, to: index) }
      // Stop and join the pump thread on every exit before retrying or closing `fd`.
      defer { pump.stop() }
      request.httpBodyStream = pump.input
      let reply = try agent.perform(request)
      let ours = try pump.sha256()
      guard jsonObject(reply)["sha256"] as? String == ours else {
        throw NetworkFailure("Chunk \(index) arrived different from what was sent; sending it again.")
      }
      return ours
    }
    try entry.update { $0.chunkSha256[index] = sha256 }
    tally.finish(index, length: length)
  }

  // Download --------------------------------------------------------------------------------------

  private func download(_ agent: AgentSession) throws -> JobOutcome {
    let record = entry.snapshot
    // Placed, but the app stopped before telling the agent: just close it.
    if let saved = record.savedPath { return try closeDownload(agent, record: record, saved: URL(fileURLWithPath: saved)) }
    let layout = record.layout
    // The manager checked the free space, counting every other open download, before starting this job.
    let fd = open(partFile.path, O_RDWR | O_CREAT, 0o600)
    guard fd >= 0 else { throw writeFailure(errno) }
    defer { close(fd) }
    if ftruncate(fd, off_t(record.size)) != 0 { throw writeFailure(errno) }
    let tally = ProgressTally(doneBytes: record.bytesDone, onChange: environment.onProgress)
    var pending = layout.pending(excluding: Set(record.chunkSha256.keys))
    for _ in 0..<maxFinishRounds {
      try runWorkers(pending, count: record.connections) { index in
        try self.receiveChunk(index, fd: fd, layout: layout, agent: agent, tally: tally)
      }
      let theirs = doneChunks(inStatus: try agent.status())
      let ours = entry.snapshot.chunkSha256
      pending = (0..<layout.count).filter { theirs[$0] == nil || theirs[$0] != ours[$0] }
      if pending.isEmpty {
        try flushAndCheckSize(fd, expected: record.size)
        let saved = try placeWithoutOverwrite(part: partFile, folder: environment.documentsFolder, name: record.name)
        try entry.update { $0.savedPath = saved.path }
        return try closeDownload(agent, record: record, saved: saved)
      }
      try entry.update { stored in pending.forEach { stored.chunkSha256[$0] = nil } }
      tally.forget(layout.bytes(in: pending))
    }
    throw TransferFailure(.chunkMismatch, "The received bytes kept differing from the computer's file. Try again on a steadier connection.")
  }

  /// Tells the agent the download is complete. The file is already saved and verified, so if the
  /// agent can't be told (it forgot the transfer, or the token ended), the download still counts.
  private func closeDownload(_ agent: AgentSession, record: StoredTransfer, saved: URL) throws -> JobOutcome {
    do {
      _ = try agent.finish([:])
    } catch is TransferFailure {
      // The agent drops a download it never hears "finish" for once its tokens expire.
    }
    return .done(size: record.size, savedURL: saved, savedName: saved.lastPathComponent)
  }

  private func flushAndCheckSize(_ fd: Int32, expected: Int64) throws {
    // F_FULLFSYNC: on Apple systems fsync alone does not flush the drive's cache.
    if fcntl(fd, F_FULLFSYNC) != 0, fsync(fd) != 0 { throw writeFailure(errno) }
    var info = stat()
    guard fstat(fd, &info) == 0, Int64(info.st_size) == expected else {
      throw TransferFailure(.internal, "The received file has the wrong size. Try the transfer again.")
    }
  }

  private func receiveChunk(_ index: Int, fd: Int32, layout: ChunkLayout, agent: AgentSession, tally: ProgressTally) throws {
    let length = layout.length(of: index)
    let sha256 = try agent.withRetries(onRetry: { tally.restart(index) }) { token -> String in
      tally.restart(index)
      let sink = RangeSink(fd: fd, offset: layout.offset(of: index), expected: length) { tally.add($0, to: index) }
      var request = try agent.request("/data", method: "GET", token: token)
      request.setValue(layout.rangeHeader(for: index), forHTTPHeaderField: "Range")
      _ = try agent.perform(request, sink: sink)
      guard sink.received == length else { throw NetworkFailure("Chunk \(index) ended after \(sink.received) of \(length) bytes.") }
      return sink.sha256()
    }
    // The chunk reaches the disk before it is marked done, so a crash can't leave a hole marked done.
    if fsync(fd) != 0 { throw writeFailure(errno) }
    try entry.update { $0.chunkSha256[index] = sha256 }
    tally.finish(index, length: length)
  }

  // Workers ---------------------------------------------------------------------------------------

  /// Runs `body` for every index on `count` threads. The first failure stops the others: they take
  /// no more indices and their requests in flight are cancelled.
  private func runWorkers(_ indices: [Int], count: Int, _ body: @escaping (Int) throws -> Void) throws {
    guard !indices.isEmpty else { return }
    let lock = NSLock()
    var queue = indices[...]
    var failure: Error?
    let group = DispatchGroup()
    for worker in 0..<min(count, indices.count) {
      group.enter()
      let thread = Thread {
        defer { group.leave() }
        while let index = lock.withLock({ failure == nil ? queue.popFirst() : nil }) {
          do { try body(index) } catch {
            let isFirst = lock.withLock { () -> Bool in
              guard failure == nil, !(error is WorkerAborted) else { return false }
              failure = error
              return true
            }
            if isFirst {
              if let stopped = error as? JobStopped {
                self.control.stop(stopped.reason)
              } else {
                self.control.abort()
              }
              self.sessionLock.withLock { self.session }?.cancelAll()
            }
          }
        }
      }
      thread.name = "authdeck-transfer.worker.\(worker)"
      thread.qualityOfService = .userInitiated
      thread.start()
    }
    group.wait()
    if let failure { throw failure }
  }
}

func modificationTime(_ info: stat) -> Double {
  Double(info.st_mtimespec.tv_sec) + Double(info.st_mtimespec.tv_nsec) / 1_000_000_000
}

/// When the open file was last changed; nil when the system doesn't say.
private func modificationTime(of fd: Int32) -> Double? {
  var info = stat()
  return fstat(fd, &info) == 0 ? modificationTime(info) : nil
}

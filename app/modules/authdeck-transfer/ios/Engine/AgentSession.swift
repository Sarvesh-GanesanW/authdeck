import CryptoKit
import Foundation

let ioBufferBytes = 1024 * 1024
private let requestTimeout: TimeInterval = 30
private let streamPairBufferBytes = 1024 * 1024
/// How long the pump rests while its buffer is full: a moment at first, longer on a slow network.
private let fullBufferRest: (first: TimeInterval, longest: TimeInterval) = (0.001, 0.008)
private let httpPartialContent = 206
private let httpSuccess = 200..<300
/// An error or chunk-upload reply is a small JSON object; past this it is read no further and the request fails.
let maxErrorBodyBytes = 64 * 1024
/// Status and finish replies carry chunk hash lists; cap them so a hostile agent cannot OOM the app.
let maxManifestBodyBytes = 2 * 1024 * 1024
/// The `code` of an `AgentRefusal` whose body went past its cap.
let replyTooLarge = "reply_too_large"

/// Where and how to reach the agent's transfer port for one transfer.
struct AgentEndpoint {
  let host: String
  let port: Int
  let pin: SpkiPin
  let transferId: String
  let connections: Int

  /// `https://host:port/ft/v1/transfers/<id>`; IPv6 literals get RFC 6874 zone encoding and brackets.
  var transferURL: String {
    "https://\(formatHostForURL(host)):\(port)/ft/v1/transfers/\(transferId)"
  }

  func url(suffix: String = "") throws -> URL {
    guard let url = buildTransferURL(host: host, port: port, transferId: transferId, suffix: suffix) else {
      throw TransferFailure(.badInput, "Invalid transfer request: host and port do not form a valid transfer URL.")
    }
    return url
  }
}

/// Thrown by finish when the agent wants chunks sent again (`chunks_missing`, `chunk_mismatch`).
struct ResendChunks: Error {
  let indices: [Int]
}

func jsonObject(_ data: Data) -> [String: Any] {
  (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
}

/// The chunks a status reply lists as done, with the agent's hash of each.
func doneChunks(inStatus status: [String: Any]) -> [Int: String] {
  let chunks = status["chunks"] as? [[String: Any]] ?? []
  var done: [Int: String] = [:]
  for chunk in chunks {
    if let index = jsonExactInt(chunk["index"]), let sha256 = chunk["sha256"] as? String { done[index] = sha256 }
  }
  return done
}

private func preadRetry(_ fd: Int32, _ buffer: UnsafeMutableRawPointer, _ count: Int, _ offset: off_t) -> Int {
  while true {
    let n = pread(fd, buffer, count, offset)
    if n < 0 && errno == EINTR { continue }
    return n
  }
}

private func pwriteRetry(_ fd: Int32, _ buffer: UnsafeRawPointer, _ count: Int, _ offset: off_t) -> Int {
  while true {
    let n = pwrite(fd, buffer, count, offset)
    if n < 0 && errno == EINTR { continue }
    return n
  }
}

/// Receives one download chunk straight into the `.part` at its offset, hashing as it goes.
final class RangeSink {
  private let fd: Int32
  private let offset: Int64
  let expected: Int
  private let onBytes: (Int) -> Void
  private(set) var received = 0
  private var hasher = SHA256()

  init(fd: Int32, offset: Int64, expected: Int, onBytes: @escaping (Int) -> Void) {
    self.fd = fd
    self.offset = offset
    self.expected = expected
    self.onBytes = onBytes
  }

  func write(_ data: Data) throws {
    guard received + data.count <= expected else { throw NetworkFailure("The computer sent more than one chunk.") }
    try data.withUnsafeBytes { raw in
      hasher.update(bufferPointer: raw)
      var done = 0
      while done < raw.count {
        let wrote = pwriteRetry(fd, raw.baseAddress! + done, raw.count - done, off_t(offset) + off_t(received + done))
        if wrote < 0 { throw writeFailure(errno) }
        if wrote == 0 { throw writeFailure(EIO) }
        done += wrote
      }
    }
    received += data.count
    onBytes(data.count)
  }

  func sha256() -> String { lowercaseHex(hasher.finalize()) }
}

func writeFailure(_ code: Int32) -> TransferFailure {
  if code == ENOSPC || code == EDQUOT {
    return TransferFailure(.diskFull, "The phone ran out of space while saving the file. Free some space and try again.")
  }
  return TransferFailure(.internal, "Writing the received file failed (\(String(cString: strerror(code)))).")
}

/// Feeds one chunk of a file into a bound stream pair on its own thread, hashing what it reads.
/// URLSession reads the other end as the request body: file to socket in one pass.
/// Call `stop()` before closing `fd` or retrying so the pump thread is always joined.
final class ChunkPump {
  let input: InputStream
  private let output: OutputStream
  private let finished = DispatchGroup()
  private let stopLock = NSLock()
  private var isStopped = false
  private let onBytes: (Int) -> Void
  private var digest: String?
  private var failure: Error?

  init(fd: Int32, offset: Int64, length: Int, onBytes: @escaping (Int) -> Void) {
    var input: InputStream?
    var output: OutputStream?
    Stream.getBoundStreams(withBufferSize: streamPairBufferBytes, inputStream: &input, outputStream: &output)
    // getBoundStreams always fills both.
    self.input = input!
    self.output = output!
    self.onBytes = onBytes
    finished.enter()
    let thread = Thread { [self] in pump(fd: fd, offset: offset, length: length) }
    thread.name = "authdeck-transfer.pump"
    thread.qualityOfService = .userInitiated
    thread.start()
  }

  private func pump(fd: Int32, offset: Int64, length: Int) {
    defer {
      output.close()
      finished.leave()
    }
    guard !stopLock.withLock({ isStopped }) else { return }
    output.open()
    var hasher = SHA256()
    let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: ioBufferBytes, alignment: 16)
    defer { buffer.deallocate() }
    var sent = 0
    while sent < length {
      guard !stopLock.withLock({ isStopped }) else { return }
      let read = preadRetry(fd, buffer.baseAddress!, min(ioBufferBytes, length - sent), off_t(offset) + off_t(sent))
      if read < 0 {
        failure = TransferFailure(.sourceUnreadable, "Reading the file to send failed (\(String(cString: strerror(errno)))).")
        return
      }
      if read == 0 {
        failure = TransferFailure(.sourceChanged, "The file got shorter while it was being sent. Pick it again and resend it.")
        return
      }
      hasher.update(bufferPointer: UnsafeRawBufferPointer(rebasing: buffer[0..<read]))
      var written = 0
      while written < read {
        guard waitForSpace() else { return }
        let wrote = output.write(buffer.baseAddress!.assumingMemoryBound(to: UInt8.self) + written, maxLength: read - written)
        // The reader went away (the request failed or was cancelled); the caller retries with a new pump.
        guard wrote > 0 else {
          failure = NetworkFailure("The upload stopped reading.")
          return
        }
        written += wrote
        if !stopLock.withLock({ isStopped }) { onBytes(wrote) }
      }
      sent += read
    }
    digest = lowercaseHex(hasher.finalize())
  }

  /// Waits until the buffer takes more; false once the pump was stopped or its reader is gone. A
  /// write into a full buffer would wait too, but only the reader's end could wake it (see `stop`).
  private func waitForSpace() -> Bool {
    var rest = fullBufferRest.first
    while !stopLock.withLock({ isStopped }) {
      if output.hasSpaceAvailable { return true }
      guard [.opening, .open, .writing].contains(output.streamStatus) else { return false }
      Thread.sleep(forTimeInterval: rest)
      rest = min(rest * 2, fullBufferRest.longest)
    }
    return false
  }

  /// Stops the pump and joins its thread, so `fd` and progress callbacks are never touched after this
  /// returns. The reader's end is left alone: it is URLSession's, which gets to it on a queue of its
  /// own, even after the request was cancelled, and ends the whole app when it finds it opened or
  /// closed by somebody else. Safe to call repeatedly or after `sha256()`.
  func stop() {
    stopLock.withLock { isStopped = true }
    finished.wait()
  }

  /// Our hash of what was read, once the pump is done.
  func sha256() throws -> String {
    finished.wait()
    if let failure { throw failure }
    guard let digest else { throw NetworkFailure("The upload stopped reading.") }
    return digest
  }
}

/// Hashes one chunk of a local file: only for chunks an earlier run sent and did not record.
func hashFileRange(fd: Int32, offset: Int64, length: Int) throws -> String {
  var hasher = SHA256()
  let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: ioBufferBytes, alignment: 16)
  defer { buffer.deallocate() }
  var done = 0
  while done < length {
    let read = preadRetry(fd, buffer.baseAddress!, min(ioBufferBytes, length - done), off_t(offset) + off_t(done))
    if read < 0 { throw TransferFailure(.sourceUnreadable, "Reading the file to send failed (\(String(cString: strerror(errno)))).") }
    if read == 0 { throw TransferFailure(.sourceChanged, "The file got shorter while it was being sent. Pick it again and resend it.") }
    hasher.update(bufferPointer: UnsafeRawBufferPointer(rebasing: buffer[0..<read]))
    done += read
  }
  return lowercaseHex(hasher.finalize())
}

/// What one request collects while its task runs.
private final class TaskRecord {
  var response: HTTPURLResponse?
  var body = Data()
  var sink: RangeSink?
  /// Every non-sink reply is capped to prevent an oversized agent response from exhausting memory.
  var maxBodyBytes: Int
  var error: Error?
  let done = DispatchSemaphore(value: 0)

  init(sink: RangeSink?, maxBodyBytes: Int) {
    self.sink = sink
    self.maxBodyBytes = maxBodyBytes
  }
}

/// One URLSession to the pinned agent for one transfer. Requests run synchronously on the calling
/// worker thread, so `connections` workers give exactly that many connections.
final class AgentSession: NSObject, URLSessionDataDelegate {
  let endpoint: AgentEndpoint
  private let control: JobControl
  private let policy: RetryPolicy
  private let isNetworkAvailable: () -> Bool
  private var session: URLSession!
  private let lock = NSLock()
  private var records: [Int: TaskRecord] = [:]
  private var activeTasks: [Int: URLSessionTask] = [:]
  private var cancelled = false
  private var pinRejected = false

  init(endpoint: AgentEndpoint, control: JobControl, policy: RetryPolicy, isNetworkAvailable: @escaping () -> Bool) {
    self.endpoint = endpoint
    self.control = control
    self.policy = policy
    self.isNetworkAvailable = isNetworkAvailable
    super.init()
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpMaximumConnectionsPerHost = endpoint.connections
    configuration.timeoutIntervalForRequest = requestTimeout
    configuration.tlsMinimumSupportedProtocolVersion = .TLSv13
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.waitsForConnectivity = false
    let delegateQueue = OperationQueue()
    delegateQueue.maxConcurrentOperationCount = 1
    delegateQueue.qualityOfService = .userInitiated
    delegateQueue.name = "authdeck-transfer.session"
    session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
  }

  /// Ends every request in flight and prevents new tasks from starting; workers see the failure
  /// and then the job's halt.
  func cancelAll() {
    let tasks = lock.withLock { () -> [URLSessionTask] in
      cancelled = true
      return Array(activeTasks.values)
    }
    tasks.forEach { $0.cancel() }
    session.getAllTasks { $0.forEach { $0.cancel() } }
  }

  /// Ends the session for good; the job is over.
  func close() {
    lock.withLock { cancelled = true }
    session.invalidateAndCancel()
  }

  func request(_ suffix: String, method: String, token: String) throws -> URLRequest {
    var request = URLRequest(url: try endpoint.url(suffix: suffix))
    request.httpMethod = method
    request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    return request
  }

  /// Runs one request to completion. A non-2xx reply (a 3xx too: redirects are never followed)
  /// throws `AgentRefusal`; so does any non-sink reply whose body goes past `maxBodyBytes`.
  func perform(_ request: URLRequest, sink: RangeSink? = nil, maxBodyBytes: Int = maxErrorBodyBytes) throws -> Data {
    try control.check()
    let record = TaskRecord(sink: sink, maxBodyBytes: maxBodyBytes)
    let task: URLSessionDataTask = try lock.withLock {
      if cancelled {
        try control.check()
        throw NetworkFailure("The transfer was stopped.")
      }
      try control.check()
      let task = session.dataTask(with: request)
      records[task.taskIdentifier] = record
      activeTasks[task.taskIdentifier] = task
      task.resume()
      return task
    }
    record.done.wait()
    lock.withLock {
      records[task.taskIdentifier] = nil
      activeTasks[task.taskIdentifier] = nil
    }
    if lock.withLock({ pinRejected }) {
      throw TransferFailure(.pinMismatch, "The computer's key does not match the paired one, so nothing was sent. Check that you are on the right network, or pair the computer again.")
    }
    if let error = record.error { throw error }
    guard let response = record.response else { throw NetworkFailure("The computer sent no response.") }
    guard (200..<300).contains(response.statusCode) else {
      let body = jsonObject(record.body)
      throw AgentRefusal(status: response.statusCode, code: body["error"] as? String ?? "http_\(response.statusCode)", body: body)
    }
    return record.body
  }

  func status() throws -> [String: Any] {
    try withRetries { token in
      jsonObject(try perform(try request("", method: "GET", token: token), maxBodyBytes: maxManifestBodyBytes))
    }
  }

  func finish(_ body: [String: Any]) throws -> [String: Any] {
    let payload = try JSONSerialization.data(withJSONObject: body)
    return try withRetries { token in
      var request = try request("/finish", method: "POST", token: token)
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = payload
      return jsonObject(try perform(request, maxBodyBytes: maxManifestBodyBytes))
    }
  }

  /// Runs `attempt` with the current token until it succeeds, per the protocol's error table:
  /// backoff on network failures, 5xx and `chunk_busy`; a fresh token after a 401; a
  /// `TransferFailure` for anything a retry can't fix. A 503 `too_many_connections` backs off
  /// too but spends no attempt. `onRetry` runs before each backoff.
  func withRetries<T>(onRetry: () -> Void = {}, _ attempt: (String) throws -> T) throws -> T {
    var failedAttempts = 0
    var connectionWaits = 0
    var lastFailure: Error?
    while true {
      let token = try control.currentToken()
      do {
        return try attempt(token)
      } catch let refusal as AgentRefusal {
        try control.check()
        switch action(for: refusal) {
        case .renewToken:
          control.tokenRefused(token)
          lastFailure = refusal
          failedAttempts += 1
          if failedAttempts >= policy.maxAttempts { throw exhausted(lastFailure) }
          continue
        case .waitForConnection:
          connectionWaits += 1
          onRetry()
          try waitForConnection(connectionWaits)
          continue
        case .retry: lastFailure = refusal
        case .resend(let indices): throw ResendChunks(indices: indices)
        case .fail(let code): throw TransferFailure(code, failureMessage(for: refusal, code: code))
        }
      } catch let network as NetworkFailure {
        try control.check()
        lastFailure = network
      }
      failedAttempts += 1
      onRetry()
      if failedAttempts >= policy.maxAttempts { throw exhausted(lastFailure) }
      try control.sleep(policy.delay(after: failedAttempts))
    }
  }

  /// The backoff before asking again for a connection the agent had no room for. It has no
  /// attempt limit, so it ends here for a lost network as well as in `sleep` for a pause or cancel.
  private func waitForConnection(_ waitNumber: Int) throws {
    if !isNetworkAvailable() {
      control.stopIfRunning(.network)
      throw JobStopped(reason: .network)
    }
    try control.sleep(policy.delay(after: waitNumber))
  }

  private func exhausted(_ lastFailure: Error?) -> Error {
    if !isNetworkAvailable() {
      control.stopIfRunning(.network)
      return JobStopped(reason: .network)
    }
    if let network = lastFailure as? NetworkFailure, network.isConnectivity {
      return TransferFailure(.unreachable, "Can't reach the computer. Check that it is awake, on the same network, and that AuthDeck Agent is running.")
    }
    return TransferFailure(.tooManyRetries, "The transfer kept failing after \(policy.maxAttempts) tries. Try again; it picks up where it stopped.")
  }

  // URLSessionDataDelegate --------------------------------------------------------------------

  func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                  completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
    switch verdict(for: challenge, pin: endpoint.pin) {
    case .notServerTrust: completionHandler(.performDefaultHandling, nil)
    case .trusted: completionHandler(.useCredential, URLCredential(trust: challenge.protectionSpace.serverTrust!))
    case .mismatch:
      lock.withLock { pinRejected = true }
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }

  private func record(for task: URLSessionTask) -> TaskRecord? {
    lock.withLock { records[task.taskIdentifier] }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    guard let record = record(for: dataTask) else { return completionHandler(.allow) }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    record.response = response as? HTTPURLResponse
    // Only a 206 body is file data; any other reply goes to `body` under its byte cap.
    if status != httpPartialContent { record.sink = nil }
    if !httpSuccess.contains(status) {
      record.maxBodyBytes = min(record.maxBodyBytes, maxErrorBodyBytes)
    }
    if record.sink == nil, response.expectedContentLength > Int64(record.maxBodyBytes) {
      record.error = AgentRefusal(status: status, code: replyTooLarge, body: [:])
      return completionHandler(.cancel)
    }
    completionHandler(.allow)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let record = record(for: dataTask), record.error == nil else { return }
    guard let sink = record.sink else { return appendBody(data, to: record, of: dataTask) }
    do { try sink.write(data) } catch {
      record.error = error
      dataTask.cancel()
    }
  }

  /// Keeps a reply's body up to `record.maxBodyBytes`; anything past it ends the request.
  private func appendBody(_ data: Data, to record: TaskRecord, of task: URLSessionDataTask) {
    guard data.count <= record.maxBodyBytes - record.body.count else {
      let status = record.response?.statusCode ?? 0
      record.body = Data()
      record.error = AgentRefusal(status: status, code: replyTooLarge, body: [:])
      task.cancel()
      return
    }
    record.body.append(data)
  }

  /// The agent never redirects, and the pin covers its address only: a redirect could carry the
  /// token elsewhere. Refusing it hands the 3xx back as the reply, which fails the request.
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let record = record(for: task) else { return }
    if let error, record.error == nil { record.error = networkFailure(error) }
    record.done.signal()
  }
}

private let connectivityErrors: Set<URLError.Code> = [
  .cannotConnectToHost, .cannotFindHost, .notConnectedToInternet, .timedOut, .dnsLookupFailed, .dataNotAllowed,
]

/// URLSession's error as a `NetworkFailure`, without the URL (it holds the transfer id only, but
/// messages stay free of anything request-specific).
func networkFailure(_ error: Error) -> NetworkFailure {
  guard let urlError = error as? URLError else { return NetworkFailure("The connection failed.") }
  return NetworkFailure("The connection failed (URLError \(urlError.code.rawValue)).", isConnectivity: connectivityErrors.contains(urlError.code))
}

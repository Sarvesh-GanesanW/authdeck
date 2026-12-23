import CryptoKit
import Foundation

let ioBufferBytes = 1024 * 1024
private let maxAttempts = 10
private let firstBackoff: TimeInterval = 0.25
private let maxBackoff: TimeInterval = 4

struct AgentRefusal: Error, CustomStringConvertible {
    let status: Int
    let code: String
    let body: [String: Any]
    var description: String { "The agent refused (\(status) \(code)): \(body["message"] as? String ?? "")" }
}

struct FatalTransferError: Error, CustomStringConvertible {
    let description: String
    /// The agent's refusal behind it, when there was one.
    var refusal: AgentRefusal? = nil
}

struct NetworkError: Error, CustomStringConvertible {
    let description: String
}

func chunkCount(size: Int64, chunkSize: Int) -> Int { Int((size + Int64(chunkSize) - 1) / Int64(chunkSize)) }
func chunkLength(size: Int64, chunkSize: Int, index: Int) -> Int { Int(min(Int64(chunkSize), size - Int64(index) * Int64(chunkSize))) }
func hex(_ digest: SHA256.Digest) -> String { digest.map { String(format: "%02x", $0) }.joined() }

func jsonObject(_ data: Data) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
}

/// SPIKE STAND-IN for the Noise link: offers, tokens and the pin come from the control port.
final class ControlLink {
    private let baseURL: URL
    private let deviceId: String

    init(baseURL: URL, deviceId: String) {
        self.baseURL = baseURL
        self.deviceId = deviceId
    }

    func offerUpload(name: String, size: Int64, chunkSize: Int) throws -> [String: Any] {
        try post("/control/upload-offer", ["name": name, "size": size, "chunkSize": chunkSize])
    }

    func offerDownload(path: String, chunkSize: Int) throws -> [String: Any] {
        try post("/control/download-offer", ["path": path, "chunkSize": chunkSize])
    }

    func newToken(transferId: String) throws -> [String: Any] {
        try post("/control/token", ["transferId": transferId])
    }

    private func post(_ path: String, _ fields: [String: Any]) throws -> [String: Any] {
        var request = URLRequest(url: baseURL.appendingPathComponent(path))
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: fields.merging(["deviceId": deviceId]) { a, _ in a })
        let done = DispatchSemaphore(value: 0)
        var outcome: Result<(Data, HTTPURLResponse), Error> = .failure(NetworkError(description: "no reply"))
        URLSession.shared.dataTask(with: request) { data, response, error in
            if let error { outcome = .failure(NetworkError(description: error.localizedDescription)) }
            else if let response = response as? HTTPURLResponse { outcome = .success((data ?? Data(), response)) }
            done.signal()
        }.resume()
        done.wait()
        let (data, response) = try outcome.get()
        let reply = jsonObject(data)
        guard (200..<300).contains(response.statusCode) else {
            throw FatalTransferError(description: "The agent refused the offer: \(reply["error"] ?? "") — \(reply["message"] ?? "")")
        }
        return reply
    }
}

/// The current bearer token; a refused one is swapped for a fresh one once, however many workers saw it fail.
final class TokenHolder {
    private let control: ControlLink
    private let transferId: String
    private let lock = NSLock()
    private var current: String

    init(control: ControlLink, transferId: String, initial: String) {
        self.control = control
        self.transferId = transferId
        current = initial
    }

    var token: String { lock.withLock { current } }

    /// Returns true when this call fetched the new token.
    func renew(refused: String) throws -> Bool {
        try lock.withLock {
            guard current == refused else { return false }
            guard let fresh = try control.newToken(transferId: transferId)["token"] as? String else {
                throw FatalTransferError(description: "The agent sent no token.")
            }
            current = fresh
            return true
        }
    }
}

final class RunStats {
    private let lock = NSLock()
    private(set) var retries = 0
    private(set) var corruptChunks = 0
    private(set) var tokenRenewals = 0
    private(set) var chunksMoved = 0
    func addChunkMoved() { lock.withLock { chunksMoved += 1 } }
    func addRetry() { lock.withLock { retries += 1 } }
    func addCorrupt(_ count: Int = 1) { lock.withLock { corruptChunks += count } }
    func addRenewal() { lock.withLock { tokenRenewals += 1 } }
}

/// Receives one download chunk straight into the `.part` at its offset, hashing as it goes.
final class RangeSink {
    let fd: Int32
    let offset: Int64
    let expected: Int
    private(set) var received = 0
    private var hasher = SHA256()

    init(fd: Int32, offset: Int64, expected: Int) {
        self.fd = fd
        self.offset = offset
        self.expected = expected
    }

    func write(_ data: Data) throws {
        guard received + data.count <= expected else { throw NetworkError(description: "The agent sent more than the chunk.") }
        try data.withUnsafeBytes { raw in
            hasher.update(bufferPointer: raw)
            var done = 0
            while done < raw.count {
                let wrote = pwrite(fd, raw.baseAddress! + done, raw.count - done, off_t(offset) + off_t(received + done))
                if wrote < 0 { throw FatalTransferError(description: "Writing the file failed: \(String(cString: strerror(errno))).") }
                done += wrote
            }
        }
        received += data.count
    }

    func finish() -> String { hex(hasher.finalize()) }
}

/// What one request collects while its task runs.
private final class TaskRecord {
    var response: HTTPURLResponse?
    var body = Data()
    var sink: RangeSink?
    var error: Error?
    let done = DispatchSemaphore(value: 0)
}

/// One URLSession to the pinned agent. Requests run synchronously on the caller's thread, so a
/// fixed set of worker threads gives exactly N connections.
final class AgentSession: NSObject, URLSessionDataDelegate {
    let baseURL: URL
    let transferId: String
    let tokens: TokenHolder
    let stats: RunStats
    private let pin: String
    private var session: URLSession!
    private let lock = NSLock()
    private var records: [Int: TaskRecord] = [:]

    init(baseURL: URL, transferId: String, pin: String, tokens: TokenHolder, stats: RunStats, parallel: Int) {
        self.baseURL = baseURL
        self.transferId = transferId
        self.pin = pin
        self.tokens = tokens
        self.stats = stats
        super.init()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpMaximumConnectionsPerHost = parallel
        configuration.timeoutIntervalForRequest = 30
        configuration.tlsMinimumSupportedProtocolVersion = .TLSv13
        configuration.urlCache = nil
        let delegateQueue = OperationQueue()
        delegateQueue.maxConcurrentOperationCount = 1
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: delegateQueue)
    }

    func request(_ suffix: String = "", method: String = "GET") -> URLRequest {
        var request = URLRequest(url: URL(string: "\(baseURL.absoluteString)/ft/v1/transfers/\(transferId)\(suffix)")!)
        request.httpMethod = method
        request.setValue("Bearer \(tokens.token)", forHTTPHeaderField: "Authorization")
        return request
    }

    /// Runs one request to completion. A non-2xx reply throws [AgentRefusal].
    func perform(_ request: URLRequest, sink: RangeSink? = nil) throws -> Data {
        let record = TaskRecord()
        record.sink = sink
        let task = session.dataTask(with: request)
        lock.withLock { records[task.taskIdentifier] = record }
        task.resume()
        record.done.wait()
        lock.withLock { records[task.taskIdentifier] = nil }
        if let error = record.error {
            if PinFailures.any { throw FatalTransferError(description: "The agent's key does not match the paired one; refusing the connection.") }
            throw error
        }
        guard let response = record.response else { throw NetworkError(description: "No response.") }
        guard (200..<300).contains(response.statusCode) else {
            let body = jsonObject(record.body)
            throw AgentRefusal(status: response.statusCode, code: body["error"] as? String ?? "http_\(response.statusCode)", body: body)
        }
        return record.body
    }

    func status() throws -> [String: Any] {
        try withRetries("status") { jsonObject(try perform(request())) }
    }

    func finish(_ body: [String: Any]) throws -> [String: Any] {
        try withRetries("finish") {
            var request = request("/finish", method: "POST")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            return jsonObject(try perform(request))
        }
    }

    /// Retries network failures and refusals a retry can fix, with exponential backoff; renews a refused token first.
    func withRetries<T>(_ what: String, _ attempt: () throws -> T) throws -> T {
        var backoff = firstBackoff
        var lastFailure: Error?
        for _ in 0..<maxAttempts {
            let tokenUsed = tokens.token
            do {
                return try attempt()
            } catch let refusal as AgentRefusal {
                if refusal.status == 401 {
                    if (try? tokens.renew(refused: tokenUsed)) == true { stats.addRenewal() }
                } else if refusal.code != "chunk_busy" && refusal.status < 500 {
                    throw FatalTransferError(description: "\(what): \(refusal)", refusal: refusal)
                }
                lastFailure = refusal
            } catch let fatal as FatalTransferError {
                throw fatal
            } catch {
                lastFailure = error
            }
            stats.addRetry()
            Thread.sleep(forTimeInterval: backoff)
            backoff = min(backoff * 2, maxBackoff)
        }
        throw FatalTransferError(description: "\(what) failed \(maxAttempts) times; last: \(lastFailure.map { "\($0)" } ?? "?")")
    }

    // URLSessionDataDelegate ------------------------------------------------------------------

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        answerPinned(challenge, pin: pin, completion: completionHandler)
    }

    private func record(for task: URLSessionTask) -> TaskRecord? {
        lock.withLock { records[task.taskIdentifier] }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        let record = record(for: dataTask)
        record?.response = response as? HTTPURLResponse
        // Only a 206 body is file data; an error reply is JSON and goes to `body`.
        if record?.response?.statusCode != 206 { record?.sink = nil }
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let record = record(for: dataTask) else { return }
        guard let sink = record.sink else { return record.body.append(data) }
        do { try sink.write(data) } catch {
            record.error = error
            dataTask.cancel()
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let record = record(for: task) else { return }
        if let error, record.error == nil { record.error = NetworkError(description: error.localizedDescription) }
        record.done.signal()
    }
}

/// Runs `body` for every index on `parallel` threads; the first failure stops the others taking more.
func forEachInParallel(_ indices: [Int], parallel: Int, _ body: @escaping (Int) throws -> Void) throws {
    let lock = NSLock()
    var queue = indices[...]
    var failure: Error?
    DispatchQueue.concurrentPerform(iterations: parallel) { _ in
        while true {
            let next: Int? = lock.withLock { failure == nil ? queue.popFirst() : nil }
            guard let index = next else { return }
            do { try body(index) } catch { lock.withLock { failure = failure ?? error } }
        }
    }
    if let failure { throw failure }
}

import CryptoKit
import Foundation

private let maxFinishRounds = 3
private let streamPairBufferBytes = 1024 * 1024
private let maxCollisionSuffix = 9999

/// Feeds one chunk of a file into a bound stream pair on its own thread, hashing what it reads.
/// URLSession reads the other end as the request body: file to socket in one pass.
final class ChunkPump {
    private let output: OutputStream
    let input: InputStream
    private let finished = DispatchSemaphore(value: 0)
    private var digest: String?
    private var failure: Error?

    init(fd: Int32, offset: Int64, length: Int) {
        var input: InputStream?
        var output: OutputStream?
        Stream.getBoundStreams(withBufferSize: streamPairBufferBytes, inputStream: &input, outputStream: &output)
        self.input = input!
        self.output = output!
        Thread.detachNewThread { [self] in pump(fd: fd, offset: offset, length: length) }
    }

    private func pump(fd: Int32, offset: Int64, length: Int) {
        defer { output.close(); finished.signal() }
        output.open()
        var hasher = SHA256()
        let buffer = UnsafeMutableRawBufferPointer.allocate(byteCount: ioBufferBytes, alignment: 16)
        defer { buffer.deallocate() }
        var sent = 0
        while sent < length {
            let read = pread(fd, buffer.baseAddress, min(ioBufferBytes, length - sent), off_t(offset) + off_t(sent))
            guard read > 0 else { failure = FatalTransferError(description: "The file got shorter while it was being sent."); return }
            hasher.update(bufferPointer: UnsafeRawBufferPointer(rebasing: buffer[0..<read]))
            var written = 0
            while written < read {
                let wrote = output.write(buffer.baseAddress!.assumingMemoryBound(to: UInt8.self) + written, maxLength: read - written)
                // The reader went away (the request failed); the caller retries with a new pump.
                guard wrote > 0 else { failure = NetworkError(description: "The upload stopped reading."); return }
                written += wrote
            }
            sent += read
        }
        digest = hex(hasher.finalize())
    }

    /// Our hash of what was read, once the pump is done; nil if it stopped early.
    func sha256() throws -> String {
        finished.wait()
        if let failure { throw failure }
        return digest!
    }
}

/// Hashes one chunk from the local file: only for chunks a previous run sent, whose hash this run never saw.
func hashFileRange(fd: Int32, offset: Int64, length: Int) throws -> String {
    var hasher = SHA256()
    var buffer = [UInt8](repeating: 0, count: ioBufferBytes)
    var done = 0
    while done < length {
        let read = buffer.withUnsafeMutableBytes { pread(fd, $0.baseAddress, min(ioBufferBytes, length - done), off_t(offset) + off_t(done)) }
        guard read > 0 else { throw FatalTransferError(description: "The file got shorter while it was being hashed.") }
        buffer.withUnsafeBytes { hasher.update(bufferPointer: UnsafeRawBufferPointer(rebasing: $0[0..<read])) }
        done += read
    }
    return hex(hasher.finalize())
}

func doneChunks(_ status: [String: Any]) -> [Int: String] {
    let chunks = status["chunks"] as? [[String: Any]] ?? []
    return Dictionary(uniqueKeysWithValues: chunks.compactMap { chunk in
        (chunk["index"] as? Int).flatMap { index in (chunk["sha256"] as? String).map { (index, $0) } }
    })
}

final class Uploader {
    private let agent: AgentSession
    private let fd: Int32
    private let parallel: Int
    private let lock = NSLock()
    private var sentSha256: [Int: String] = [:]

    init(agent: AgentSession, fd: Int32, parallel: Int) {
        self.agent = agent
        self.fd = fd
        self.parallel = parallel
    }

    func run() throws -> [String: Any] {
        let status = try agent.status()
        let size = (status["size"] as! NSNumber).int64Value
        let chunkSize = status["chunkSize"] as! Int
        let count = chunkCount(size: size, chunkSize: chunkSize)
        let done = doneChunks(status)
        var pending = (0..<count).filter { done[$0] == nil }
        for _ in 0..<maxFinishRounds {
            try forEachInParallel(pending, parallel: parallel) { [self] in try sendChunk($0, size: size, chunkSize: chunkSize) }
            let manifest = try (0..<count).map { index in
                try lock.withLock { sentSha256[index] } ?? hashFileRange(fd: fd, offset: Int64(index) * Int64(chunkSize), length: chunkLength(size: size, chunkSize: chunkSize, index: index))
            }
            do {
                return try agent.finish(["sha256": manifest])
            } catch let error as FatalTransferError {
                guard let refusal = error.refusal, refusal.status == 409 else { throw error }
                pending = refusal.body["chunks"] as? [Int] ?? []
                lock.withLock { pending.forEach { sentSha256[$0] = nil } }
            }
        }
        throw FatalTransferError(description: "The agent still disagrees about chunks after \(maxFinishRounds) rounds.")
    }

    /// Sends one chunk until the agent's hash of what it wrote equals ours of what we read.
    private func sendChunk(_ index: Int, size: Int64, chunkSize: Int) throws {
        let length = chunkLength(size: size, chunkSize: chunkSize, index: index)
        try agent.withRetries("chunk \(index)") {
            let pump = ChunkPump(fd: fd, offset: Int64(index) * Int64(chunkSize), length: length)
            // Closing our end on any outcome makes a pump that is still writing stop instead of blocking.
            defer { pump.input.close() }
            var request = agent.request("/chunks/\(index)", method: "PUT")
            request.setValue(String(length), forHTTPHeaderField: "Content-Length")
            request.httpBodyStream = pump.input
            let reply = try agent.perform(request)
            let ours = try pump.sha256()
            guard jsonObject(reply)["sha256"] as? String == ours else {
                agent.stats.addCorrupt()
                throw NetworkError(description: "Chunk \(index) arrived different from what was sent; sending it again.")
            }
            lock.withLock { sentSha256[index] = ours }
            agent.stats.addChunkMoved()
        }
    }
}

// Download ----------------------------------------------------------------------------------------

/// What the receiver keeps between runs: which chunks are on disk, with our hash of each.
final class DownloadState {
    let file: URL
    let transferId: String
    let size: Int64
    let chunkSize: Int
    private let lock = NSLock()
    private(set) var chunkSha256: [Int: String]

    init(file: URL, transferId: String, size: Int64, chunkSize: Int, chunkSha256: [Int: String] = [:]) {
        self.file = file
        self.transferId = transferId
        self.size = size
        self.chunkSize = chunkSize
        self.chunkSha256 = chunkSha256
    }

    static func load(_ file: URL) -> DownloadState? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        let json = jsonObject(data)
        let chunks = (json["chunks"] as? [String: String] ?? [:]).reduce(into: [Int: String]()) { $0[Int($1.key)!] = $1.value }
        return DownloadState(file: file, transferId: json["transferId"] as! String, size: (json["size"] as! NSNumber).int64Value,
                             chunkSize: json["chunkSize"] as! Int, chunkSha256: chunks)
    }

    var done: [Int: String] { lock.withLock { chunkSha256 } }

    func markDone(_ index: Int, _ sha256: String) throws { try lock.withLock { chunkSha256[index] = sha256; try save() } }
    func forget(_ indices: [Int]) throws { try lock.withLock { indices.forEach { chunkSha256[$0] = nil }; try save() } }
    func saveNow() throws { try lock.withLock { try save() } }

    private func save() throws {
        let chunks = Dictionary(uniqueKeysWithValues: chunkSha256.map { (String($0.key), $0.value) })
        let data = try JSONSerialization.data(withJSONObject: ["transferId": transferId, "size": size, "chunkSize": chunkSize, "chunks": chunks])
        try data.write(to: file, options: .atomic)
    }
}

func candidateName(_ name: String, attempt: Int) -> String {
    guard attempt > 0 else { return name }
    let ext = (name as NSString).pathExtension
    let stem = ext.isEmpty ? name : String(name.dropLast(ext.count + 1))
    return ext.isEmpty ? "\(stem) (\(attempt))" : "\(stem) (\(attempt)).\(ext)"
}

/// Links the finished `.part` to the first free name: never replaces a file.
func placeWithoutOverwrite(part: URL, folder: URL, name: String) throws -> URL {
    for attempt in 0...maxCollisionSuffix {
        let target = folder.appendingPathComponent(candidateName(name, attempt: attempt))
        if link(part.path, target.path) == 0 {
            unlink(part.path)
            return target
        }
        guard errno == EEXIST else { throw FatalTransferError(description: "Saving the file failed: \(String(cString: strerror(errno))).") }
    }
    throw FatalTransferError(description: "Every name from \"\(name)\" on is taken in \(folder.path).")
}

final class Downloader {
    private let agent: AgentSession
    private let state: DownloadState
    private let parallel: Int

    init(agent: AgentSession, state: DownloadState, parallel: Int) {
        self.agent = agent
        self.state = state
        self.parallel = parallel
    }

    func run(part: URL, folder: URL, name: String) throws -> URL {
        let fd = open(part.path, O_RDWR | O_CREAT, 0o600)
        guard fd >= 0 else { throw FatalTransferError(description: "Cannot open \(part.path): \(String(cString: strerror(errno))).") }
        defer { close(fd) }
        if ftruncate(fd, off_t(state.size)) != 0 { throw FatalTransferError(description: "Cannot size the file: \(String(cString: strerror(errno))).") }
        let count = chunkCount(size: state.size, chunkSize: state.chunkSize)
        var pending = (0..<count).filter { state.done[$0] == nil }
        for _ in 0..<maxFinishRounds {
            try forEachInParallel(pending, parallel: parallel) { [self] in try receiveChunk($0, fd: fd) }
            let theirs = doneChunks(try agent.status())
            let ours = state.done
            pending = (0..<count).filter { theirs[$0] == nil || theirs[$0] != ours[$0] }
            if pending.isEmpty {
                // F_FULLFSYNC: on Apple systems fsync alone does not flush the drive's cache.
                if fcntl(fd, F_FULLFSYNC) != 0 && fsync(fd) != 0 { throw FatalTransferError(description: "Flushing the file failed.") }
                var stats = stat()
                fstat(fd, &stats)
                guard stats.st_size == state.size else { throw FatalTransferError(description: "The received file is \(stats.st_size) bytes, not \(state.size).") }
                _ = try agent.finish([:])
                return try placeWithoutOverwrite(part: part, folder: folder, name: name)
            }
            agent.stats.addCorrupt(pending.count)
            try state.forget(pending)
        }
        throw FatalTransferError(description: "Chunks still differ from the agent's after \(maxFinishRounds) rounds.")
    }

    private func receiveChunk(_ index: Int, fd: Int32) throws {
        let offset = Int64(index) * Int64(state.chunkSize)
        let length = chunkLength(size: state.size, chunkSize: state.chunkSize, index: index)
        try agent.withRetries("chunk \(index)") {
            let sink = RangeSink(fd: fd, offset: offset, expected: length)
            var request = agent.request("/data")
            request.setValue("bytes=\(offset)-\(offset + Int64(length) - 1)", forHTTPHeaderField: "Range")
            _ = try agent.perform(request, sink: sink)
            guard sink.received == length else { throw NetworkError(description: "Chunk \(index) ended after \(sink.received) of \(length) bytes.") }
            fsync(fd)
            try state.markDone(index, sink.finish())
            agent.stats.addChunkMoved()
        }
    }
}

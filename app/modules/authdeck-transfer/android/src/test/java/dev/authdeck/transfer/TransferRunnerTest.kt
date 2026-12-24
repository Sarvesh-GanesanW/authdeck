package dev.authdeck.transfer

import java.net.InetAddress
import java.net.Socket
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import javax.net.SocketFactory
import kotlin.random.Random
import okhttp3.Request
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

private const val CHUNK = 64 * 1024
private const val SIZE = CHUNK * 10L + 123

/** Fast backoff so retry tests finish quickly; the counts are the real ones. */
private val FAST_RETRIES = RetryPolicy(firstDelayMs = 1, maxDelayMs = 4)

private class RecordingHooks : RunHooks {
  val done = ConcurrentHashMap<Int, String>()
  val resets = mutableListOf<Int>()
  @Volatile var lastProgress = 0L

  override fun onProgress(bytesDone: Long) {
    lastProgress = bytesDone
  }

  @Volatile var sourceModifiedAt: Long? = null

  override fun onSourceChecked(modifiedAt: Long) {
    sourceModifiedAt = modifiedAt
  }

  override fun onChunkDone(index: Int, sha256: String) {
    done[index] = sha256
  }

  @Synchronized override fun onChunksReset(indices: List<Int>) {
    resets += indices
  }
}

class TransferRunnerTest {
  private val content = Random(7).nextBytes(SIZE.toInt())
  private val plan = ChunkPlan(SIZE, CHUNK)
  private val agents = mutableListOf<FakeAgent>()

  @After fun closeAgents() = agents.forEach(FakeAgent::close)

  private fun agent(download: ByteArray? = null) = FakeAgent(SIZE, CHUNK, download).also(agents::add)

  private fun transfer(agent: FakeAgent, direction: Direction, chunks: Map<Int, String> = emptyMap(), pin: String = agent.pin) = StoredTransfer(
    transferId = agent.transferId, direction = direction, name = "source.bin", size = SIZE, chunkSize = CHUNK,
    connections = 4, host = "127.0.0.1", port = agent.address.port, spkiSha256 = pin, state = TransferState.RUNNING,
    chunkSha256 = chunks,
  )

  private fun runner(
    transfer: StoredTransfer,
    hooks: RunHooks = RecordingHooks(),
    tokens: TokenGate = TokenGate(FakeAgent.FIRST_TOKEN) {},
    stop: StopSignal = StopSignal(),
  ): TransferRunner {
    val api = AgentApi(pinnedClient(transfer.address, transfer.connections), transfer.address, transfer.transferId)
    return TransferRunner(transfer, api, tokens, stop, hooks, FAST_RETRIES, tokenWaitMs = 5_000)
  }

  private fun failureOf(block: () -> Unit): TransferFailure =
    try {
      block()
      fail("expected a TransferFailure")
      error("unreachable")
    } catch (failure: TransferFailure) {
      failure
    }

  @Test fun `an upload over parallel connections arrives byte for byte`() {
    val agent = agent()
    val hooks = RecordingHooks()
    val savedAs = runner(transfer(agent, Direction.UPLOAD), hooks).upload(ByteArraySource(content))
    assertEquals("source.bin", savedAs)
    assertArrayEquals(content, agent.bytes)
    assertEquals(11, hooks.done.size)
    assertEquals(SIZE, hooks.lastProgress)
  }

  @Test fun `a download arrives byte for byte and is checked against the agent's hashes`() {
    val agent = agent(download = content)
    val target = ByteArrayTarget(SIZE.toInt())
    runner(transfer(agent, Direction.DOWNLOAD)).download(target)
    assertArrayEquals(content, target.bytes)
  }

  @Test fun `a resumed upload sends only what the agent lacks`() {
    val agent = agent()
    runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content))
    val before = agent.requests.get()
    // The agent already has every chunk; the run builds the manifest by hashing locally and finishes.
    runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content))
    assertEquals("only status and finish", 2, agent.requests.get() - before)
  }

  @Test fun `a resumed download fetches only the chunks it does not have`() {
    val agent = agent(download = content)
    val target = ByteArrayTarget(SIZE.toInt())
    val first = RecordingHooks()
    runner(transfer(agent, Direction.DOWNLOAD), first).download(target)
    val kept = first.done.filterKeys { it < 6 }
    val before = agent.requests.get()
    runner(transfer(agent, Direction.DOWNLOAD, chunks = kept)).download(target)
    // 5 missing chunks, one status, one finish.
    assertEquals(7, agent.requests.get() - before)
    assertArrayEquals(content, target.bytes)
  }

  @Test fun `a 401 asks for a token once and carries on with the new one`() {
    val agent = agent()
    agent.revokeTokenAfterRequests = 3
    var asked = 0
    lateinit var tokens: TokenGate
    tokens = TokenGate(FakeAgent.FIRST_TOKEN) {
      asked++
      agent.allow("ft1_second")
      Thread { tokens.provide("ft1_second") }.start()
    }
    runner(transfer(agent, Direction.UPLOAD), tokens = tokens).upload(ByteArraySource(content))
    assertEquals(1, asked)
    assertArrayEquals(content, agent.bytes)
  }

  @Test fun `chunk_busy backs off and retries`() {
    val agent = agent()
    agent.busyOnce += listOf(0, 5)
    runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content))
    assertArrayEquals(content, agent.bytes)
  }

  @Test fun `chunks_missing at finish resends those chunks`() {
    val agent = agent()
    agent.missingAtFirstFinish += listOf(2, 7)
    val hooks = RecordingHooks()
    runner(transfer(agent, Direction.UPLOAD), hooks).upload(ByteArraySource(content))
    assertEquals(listOf(2, 7), hooks.resets)
    assertArrayEquals(content, agent.bytes)
  }

  @Test fun `chunk_mismatch at finish resends the chunks the manifest disagrees on`() {
    val agent = agent()
    // A chunk an earlier run "confirmed" with a hash the agent never had: the manifest is the final gate.
    runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content))
    val lying = mapOf(3 to "00".repeat(32))
    val hooks = RecordingHooks()
    runner(transfer(agent, Direction.UPLOAD, chunks = lying), hooks).upload(ByteArraySource(content))
    assertEquals(listOf(3), hooks.resets)
  }

  @Test fun `a chunk corrupted in flight is caught by the hash check and fetched again`() {
    val agent = agent(download = content)
    agent.corruptOnceOnSend += 4
    val target = ByteArrayTarget(SIZE.toInt())
    val hooks = RecordingHooks()
    runner(transfer(agent, Direction.DOWNLOAD), hooks).download(target)
    assertEquals(listOf(4), hooks.resets)
    assertArrayEquals(content, target.bytes)
  }

  @Test fun `source_changed ends the download`() {
    val agent = agent(download = content)
    agent.sourceChanged = true
    val failure = failureOf { runner(transfer(agent, Direction.DOWNLOAD)).download(ByteArrayTarget(SIZE.toInt())) }
    assertEquals(TransferErrorCode.SOURCE_CHANGED, failure.code)
  }

  @Test fun `a file that is changed while it is sent is not kept by the agent`() {
    val agent = agent()
    val changing = content.copyOf()
    val source = ByteArraySource(changing)
    val hooks = object : RunHooks by RecordingHooks() {
      override fun onChunkDone(index: Int, sha256: String) {
        // Another app writes into the part that was sent already.
        changing[plan.offset(index).toInt()]++
        source.modifiedAt = 2
      }
    }
    val failure = failureOf { runner(transfer(agent, Direction.UPLOAD), hooks).upload(source) }
    assertEquals(TransferErrorCode.SOURCE_CHANGED, failure.code)
    assertEquals("half of the old file and half of the new one was finished", 0, agent.finishes)
  }

  @Test fun `a file that was only touched while it was sent arrives`() {
    val agent = agent()
    val source = ByteArraySource(content)
    val hooks = object : RunHooks by RecordingHooks() {
      override fun onChunkDone(index: Int, sha256: String) {
        source.modifiedAt = 2L + index
      }
    }
    runner(transfer(agent, Direction.UPLOAD), hooks).upload(source)
    assertArrayEquals(content, agent.bytes)
  }

  @Test fun `an upload goes on only with the file it began with`() {
    val sent = RecordingHooks()
    val first = agent()
    runner(transfer(first, Direction.UPLOAD), sent).upload(ByteArraySource(content))
    assertEquals(1L, sent.sourceModifiedAt)
    val begun = transfer(first, Direction.UPLOAD, chunks = sent.done).copy(sourceModifiedAt = 1)

    val other = content.copyOf().also { it[5]++ }
    val failure = failureOf { runner(begun).upload(ByteArraySource(other).apply { modifiedAt = 2 }) }
    assertEquals(TransferErrorCode.SOURCE_CHANGED, failure.code)
    assertEquals(1, first.finishes)

    // Some apps hand out a new copy each time: another time, the same bytes.
    val hooks = RecordingHooks()
    runner(begun, hooks).upload(ByteArraySource(content).apply { modifiedAt = 3 })
    assertEquals(2, first.finishes)
    assertEquals(3L, hooks.sourceModifiedAt)
  }

  @Test fun `a file that got shorter has changed`() {
    val agent = agent()
    val failure = failureOf { runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content.copyOf(CHUNK * 3))) }
    assertEquals(TransferErrorCode.SOURCE_CHANGED, failure.code)
  }

  @Test fun `a download that is here counts when the agent's last word gets lost`() {
    for (after in listOf(401 to "token_used", 404 to "transfer_unknown", 503 to "busy")) {
      val agent = agent(download = content)
      agent.losesFinishReply = after
      val target = ByteArrayTarget(SIZE.toInt())
      val tokens = TokenGate(FakeAgent.FIRST_TOKEN) { fail("asked for a new token for a file that is here") }
      runner(transfer(agent, Direction.DOWNLOAD), tokens = tokens).download(target)
      assertArrayEquals(content, target.bytes)
      assertEquals(1, agent.finishes)
    }
  }

  @Test fun `a download is saved before the agent hears that it is through`() {
    val agent = agent(download = content)
    val order = mutableListOf<String>()
    agent.onFinish = { order += "told" }
    runner(transfer(agent, Direction.DOWNLOAD)).download(ByteArrayTarget(SIZE.toInt())) { order += "saved" }
    assertEquals(listOf("saved", "told"), order)
  }

  @Test fun `a download that is saved counts, however the run is stopped before the agent is told`() {
    for (why in listOf(StopReason.Paused(PauseReason.NETWORK), StopReason.Cancelled)) {
      val agent = agent(download = content)
      val stop = StopSignal()
      runner(transfer(agent, Direction.DOWNLOAD), stop = stop).download(ByteArrayTarget(SIZE.toInt())) { stop.stop(why) }
      assertEquals(0, agent.finishes)
    }
  }

  @Test fun `a download that is cancelled before it is saved is not saved`() {
    val agent = agent(download = content)
    val stop = StopSignal()
    val target = object : ByteTarget by ByteArrayTarget(SIZE.toInt()) {
      // The last look before it is saved.
      override fun size(): Long = SIZE.also { stop.stop(StopReason.Cancelled) }
    }
    var saves = 0
    val stopped = runCatching { runner(transfer(agent, Direction.DOWNLOAD), stop = stop).download(target) { saves++ } }.exceptionOrNull()
    assertEquals(StopReason.Cancelled, (stopped as RunStopped).reason)
    assertEquals(0, saves)
  }

  @Test fun `ten failed attempts end the transfer`() {
    val agent = agent()
    agent.alwaysUnavailable = true
    val failure = failureOf { runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content)) }
    assertEquals(TransferErrorCode.TOO_MANY_RETRIES, failure.code)
    assertEquals(10, agent.requests.get())
  }

  @Test fun `503 too_many_connections waits without spending attempts`() {
    val agent = agent()
    agent.tooManyConnectionsReplies.set(20)
    runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content))
    assertArrayEquals(content, agent.bytes)
    assertEquals("all 20 refusals were answered with a wait", 0, agent.tooManyConnectionsReplies.get())
  }

  @Test fun `pausing stops a wait for a free connection`() {
    val agent = agent()
    agent.tooManyConnectionsReplies.set(Int.MAX_VALUE)
    val stop = StopSignal()
    val runner = TransferRunner(
      transfer(agent, Direction.UPLOAD),
      AgentApi(pinnedClient(agent.address, 4), agent.address, agent.transferId),
      TokenGate(FakeAgent.FIRST_TOKEN) {}, stop, RecordingHooks(), RetryPolicy(firstDelayMs = 60_000, maxDelayMs = 60_000),
    )
    Thread {
      Thread.sleep(200)
      stop.stop(StopReason.Paused(PauseReason.NETWORK))
    }.start()
    val started = System.nanoTime()
    val stopped = runCatching { runner.upload(ByteArraySource(content)) }.exceptionOrNull()
    assertEquals(StopReason.Paused(PauseReason.NETWORK), (stopped as RunStopped).reason)
    assertTrue("stopped within 5 s", System.nanoTime() - started < 5_000_000_000L)
  }

  @Test fun `an unreachable agent fails as unreachable`() {
    val agent = agent()
    val port = agent.address.port
    agent.close()
    val gone = transfer(agent, Direction.UPLOAD).copy(port = port)
    val failure = failureOf { runner(gone).upload(ByteArraySource(content)) }
    assertEquals(TransferErrorCode.UNREACHABLE, failure.code)
  }

  @Test fun `a wrong pin fails at the handshake and sends nothing`() {
    val agent = agent()
    val failure = failureOf { runner(transfer(agent, Direction.UPLOAD, pin = "b".repeat(64))).upload(ByteArraySource(content)) }
    assertEquals(TransferErrorCode.PIN_MISMATCH, failure.code)
    assertEquals(0, agent.requests.get())
  }

  @Test fun `pausing stops the run promptly`() {
    val agent = agent()
    agent.alwaysUnavailable = true
    val stop = StopSignal()
    val slow = TransferRunner(
      transfer(agent, Direction.UPLOAD),
      AgentApi(pinnedClient(agent.address, 4), agent.address, agent.transferId),
      TokenGate(FakeAgent.FIRST_TOKEN) {}, stop, RecordingHooks(), RetryPolicy(firstDelayMs = 60_000, maxDelayMs = 60_000),
    )
    Thread {
      Thread.sleep(200)
      stop.stop(StopReason.Paused(PauseReason.PERSON))
    }.start()
    val started = System.nanoTime()
    val stopped = runCatching { slow.upload(ByteArraySource(content)) }.exceptionOrNull()
    assertTrue(stopped is RunStopped)
    assertTrue("stopped within 5 s", System.nanoTime() - started < 5_000_000_000L)
  }

  @Test fun `a redirect is not followed and ends the transfer`() {
    val agent = agent()
    agent.redirectEverything = true
    val failure = failureOf { runner(transfer(agent, Direction.UPLOAD)).upload(ByteArraySource(content)) }
    assertEquals(TransferErrorCode.INTERNAL, failure.code)
    assertEquals("the redirect target was never requested", 1, agent.requests.get())
    assertEquals(302, (failure.cause as AgentRefusal).status)
  }

  @Test fun `the client never follows redirects, plain or TLS`() {
    val client = pinnedClient(AgentAddress("127.0.0.1", 1, "a".repeat(64)), 1)
    assertFalse(client.followRedirects)
    assertFalse(client.followSslRedirects)
  }

  @Test fun `an error body past 64 KiB is not read and fails the request`() {
    val agent = agent()
    agent.errorBodyBytes = 1024 * 1024
    val api = AgentApi(pinnedClient(agent.address, 1), agent.address, agent.transferId)
    val refusal = runCatching { api.status(FakeAgent.FIRST_TOKEN) }.exceptionOrNull() as AgentRefusal
    assertEquals(400, refusal.status)
    assertEquals(REPLY_TOO_LARGE, refusal.code)
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.INTERNAL), verdictFor(refusal))
  }

  @Test fun `an error body at the 64 KiB limit is still read`() {
    val agent = agent()
    agent.errorBodyBytes = MAX_ERROR_BODY_BYTES.toInt()
    val api = AgentApi(pinnedClient(agent.address, 1), agent.address, agent.transferId)
    val refusal = runCatching { api.status(FakeAgent.FIRST_TOKEN) }.exceptionOrNull() as AgentRefusal
    assertEquals("not JSON, so the status stands in for the code", "http_400", refusal.code)
  }

  @Test fun `an empty file uploads with an empty manifest`() {
    val agent = FakeAgent(0, CHUNK).also(agents::add)
    val empty = transfer(agent, Direction.UPLOAD).copy(size = 0)
    assertEquals("source.bin", runner(empty).upload(ByteArraySource(ByteArray(0))))
  }
}

class PinningTest {
  /** Made with openssl; its pin is `openssl x509 -pubkey | openssl pkey -pubin -outform der | openssl dgst -sha256`. */
  private val pem = """
    -----BEGIN CERTIFICATE-----
    MIIBgzCCASqgAwIBAgIUf175ca0bnydek07QYIkhxltaIYcwCgYIKoZIzj0EAwIw
    JzElMCMGA1UEAwwcQXV0aERlY2sgQWdlbnQgZmlsZSB0cmFuc2ZlcjAgFw0yNjEx
    MTkxNjA1NTJaGA8yMTI2MTAyNjE2MDU1MlowJzElMCMGA1UEAwwcQXV0aERlY2sg
    QWdlbnQgZmlsZSB0cmFuc2ZlcjBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABE0W
    3SduJCjYfaeyGbVY69Mvrw6bAE0ut8ym7frtGambYZKPDg+KkbNviJ5BqoakAGtu
    ipHjZcb5TNRGO6Zfz6ejMjAwMB0GA1UdDgQWBBTjmsbA5XqFePkIT+r8NcmhGxUg
    2TAPBgNVHRMBAf8EBTADAQH/MAoGCCqGSM49BAMCA0cAMEQCIC3LmvEG4bJOSzjQ
    wgVKFUfLKf4vdPPzEknb4UlEhksWAiBISfl1Pc2aoklen5W2W5togOkgUxnqTKlg
    xZ/0TiE8sw==
    -----END CERTIFICATE-----
  """.trimIndent()
  private val opensslPin = "28199aaa5e4f3eb5d1643ed0a27b7cce76b13b533e2af57bbe5815cca6efad9f"
  private val certificate = java.security.cert.CertificateFactory.getInstance("X.509")
    .generateCertificate(pem.byteInputStream()) as X509Certificate

  @Test fun `the pin is lowercase hex SHA-256 of the SubjectPublicKeyInfo, as openssl computes it`() {
    assertEquals(opensslPin, spkiSha256Hex(certificate))
  }

  @Test fun `the pinned key is trusted on every overload`() {
    val manager = SpkiPinTrustManager(opensslPin)
    manager.checkServerTrusted(arrayOf(certificate), "ECDHE_ECDSA")
    manager.checkServerTrusted(arrayOf(certificate), "ECDHE_ECDSA", null as java.net.Socket?)
    manager.checkServerTrusted(arrayOf(certificate), "ECDHE_ECDSA", null as javax.net.ssl.SSLEngine?)
  }

  @Test(expected = CertificateException::class)
  fun `any other key is refused`() {
    SpkiPinTrustManager("0".repeat(64)).checkServerTrusted(arrayOf(certificate), "ECDHE_ECDSA")
  }

  @Test(expected = CertificateException::class)
  fun `an empty chain is refused`() {
    SpkiPinTrustManager(opensslPin).checkServerTrusted(emptyArray(), "ECDHE_ECDSA")
  }

  @Test(expected = CertificateException::class)
  fun `client certificates are never trusted`() {
    SpkiPinTrustManager(opensslPin).checkClientTrusted(arrayOf(certificate), "ECDHE_ECDSA")
  }

  @Test fun `a pinned client reaches an agent dialled by IP address whose certificate names no host`() {
    FakeAgent(1, CHUNK).use { agent ->
      val client = pinnedClient(agent.address, 1)
      val request = Request.Builder().url("${agent.address.baseUrl}/ft/v1/transfers/${agent.transferId}")
        .header("Authorization", "Bearer ${FakeAgent.FIRST_TOKEN}").build()
      client.newCall(request).execute().use { assertEquals(200, it.code) }
      assertEquals("TLSv1.3", client.newCall(request).execute().use { it.handshake!!.tlsVersion.javaName })
    }
  }

  @Test fun `a small packet goes out at once, on the job's network too`() {
    val made = mutableListOf<Socket>()
    val network = object : SocketFactory() {
      override fun createSocket() = Socket().also(made::add)

      override fun createSocket(host: String?, port: Int) = throw UnsupportedOperationException()

      override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int) = throw UnsupportedOperationException()

      override fun createSocket(host: InetAddress?, port: Int) = throw UnsupportedOperationException()

      override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int) = throw UnsupportedOperationException()
    }
    for (given in listOf(null, network)) FakeAgent(1, CHUNK).use { agent ->
      val seen = mutableListOf<Boolean>()
      val client = pinnedClient(agent.address, 1, given).newBuilder()
        .addNetworkInterceptor { chain -> seen += chain.connection()!!.socket().tcpNoDelay; chain.proceed(chain.request()) }.build()
      AgentApi(client, agent.address, agent.transferId).status(FakeAgent.FIRST_TOKEN)
      assertEquals(listOf(true), seen)
    }
    assertEquals("the job's network was not used", 1, made.size)
  }
}

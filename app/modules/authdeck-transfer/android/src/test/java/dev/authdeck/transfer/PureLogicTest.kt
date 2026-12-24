package dev.authdeck.transfer

import java.io.File
import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ChunkPlanTest {
  private val mib = TransferLimits.MIB

  @Test fun `a file splits into full chunks and a short last one`() {
    val plan = ChunkPlan(size = 40L * mib + 5, chunkSize = 16 * mib)
    assertEquals(3, plan.chunkCount)
    assertEquals(16 * mib, plan.length(0))
    assertEquals(8 * mib + 5, plan.length(2))
    assertEquals(32L * mib, plan.offset(2))
  }

  @Test fun `an exact multiple has no empty trailing chunk`() {
    val plan = ChunkPlan(size = 32L * mib, chunkSize = 16 * mib)
    assertEquals(2, plan.chunkCount)
    assertEquals(16 * mib, plan.length(1))
  }

  @Test fun `an empty file has no chunks`() {
    assertEquals(0, ChunkPlan(0, 16 * mib).chunkCount)
    assertEquals(emptyList<Int>(), ChunkPlan(0, 16 * mib).missing(emptySet()))
  }

  @Test fun `the range header asks for exactly one chunk`() {
    val plan = ChunkPlan(size = 20, chunkSize = 8)
    assertEquals("bytes=0-7", plan.rangeHeader(0))
    assertEquals("bytes=16-19", plan.rangeHeader(2))
  }

  @Test fun `missing chunks and bytes done follow the done set`() {
    val plan = ChunkPlan(size = 20, chunkSize = 8)
    assertEquals(listOf(0, 2), plan.missing(setOf(1)))
    assertEquals(12L, plan.bytesIn(setOf(1, 2)))
  }

  @Test(expected = IllegalArgumentException::class)
  fun `an index past the end is refused`() {
    ChunkPlan(size = 20, chunkSize = 8).length(3)
  }

  @Test fun `input shapes are checked`() {
    assertTrue(TransferLimits.isTransferId("0123456789abcdef0123456789abcdef"))
    assertFalse(TransferLimits.isTransferId("0123456789ABCDEF0123456789abcdef"))
    assertFalse(TransferLimits.isTransferId("../../etc"))
    assertTrue(TransferLimits.isPin("a".repeat(64)))
    assertFalse(TransferLimits.isPin("KBmaql5PPrXRZD7Qontzznaxt1M+KvV7vlgVzKbvrZ8="))
    assertTrue(TransferLimits.isToken("ft1_" + "A".repeat(43)))
    assertFalse(TransferLimits.isToken("Bearer x"))
  }
}

class RetryPolicyTest {
  @Test fun `backoff starts at 250 ms and doubles to a 4 s cap`() {
    val policy = RetryPolicy()
    assertEquals(listOf(250L, 500L, 1000L, 2000L, 4000L, 4000L, 4000L, 4000L, 4000L), (1..9).map(policy::delayAfter))
  }

  @Test fun `ten attempts in all`() {
    val policy = RetryPolicy()
    assertTrue(policy.hasAttemptsLeft(9))
    assertFalse(policy.hasAttemptsLeft(10))
  }

  @Test fun `refusals map to the doc's error table`() {
    fun verdict(status: Int, code: String, chunks: List<Int> = emptyList()) = verdictFor(AgentRefusal(status, code, chunks))
    assertEquals(FailureVerdict.NeedsToken, verdict(401, "token_expired"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.NOT_ALLOWED), verdict(403, "device_mismatch"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.TRANSFER_UNKNOWN), verdict(404, "transfer_unknown"))
    assertEquals(FailureVerdict.Retry, verdict(409, "chunk_busy"))
    assertEquals(FailureVerdict.Resend(listOf(3, 4)), verdict(409, "chunks_missing", listOf(3, 4)))
    assertEquals(FailureVerdict.Resend(listOf(2)), verdict(409, "chunk_mismatch", listOf(2)))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.SOURCE_CHANGED), verdict(409, "source_changed"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.TRANSFER_UNKNOWN), verdict(409, "part_replaced"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.INTERNAL), verdict(400, "wrong_length"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.INTERNAL), verdict(416, "range_not_chunk"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.INSUFFICIENT_SPACE), verdict(507, "insufficient_space"))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.DISK_FULL), verdict(507, "disk_full"))
    assertEquals(FailureVerdict.Retry, verdict(503, "http_503"))
    assertEquals(FailureVerdict.Busy, verdict(503, "too_many_connections"))
    assertEquals(FailureVerdict.Retry, verdict(500, "too_many_connections"))
  }

  @Test fun `a redirect is an unexpected status and ends the transfer`() {
    for (status in listOf(301, 302, 303, 307, 308)) {
      assertEquals(FailureVerdict.Fatal(TransferErrorCode.INTERNAL), verdictFor(AgentRefusal(status, "http_$status")))
    }
  }

  @Test fun `network errors retry but a pin failure and an unreadable source do not`() {
    assertEquals(FailureVerdict.Retry, verdictFor(java.net.SocketException("reset")))
    val pinFailure = javax.net.ssl.SSLHandshakeException("handshake").apply { initCause(java.security.cert.CertificateException("pin")) }
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.PIN_MISMATCH), verdictFor(pinFailure))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.SOURCE_UNREADABLE), verdictFor(SourceUnreadableException("gone")))
    assertEquals(FailureVerdict.Fatal(TransferErrorCode.DISK_FULL), verdictFor(TargetWriteException(true, java.io.IOException("ENOSPC"))))
  }
}

class FileNamesTest {
  @Test fun `collisions add a number before the extension`() {
    assertEquals("photo.jpg", candidateName("photo.jpg", 0))
    assertEquals("photo (1).jpg", candidateName("photo.jpg", 1))
    assertEquals("archive.tar (2).gz", candidateName("archive.tar.gz", 2))
    assertEquals("README (1)", candidateName("README", 1))
    assertEquals(".bashrc (1)", candidateName(".bashrc", 1))
  }

  @Test fun `the first free name wins`() {
    val taken = setOf("a.txt", "a (1).txt")
    assertEquals("a (2).txt", firstFreeName("a.txt") { it in taken })
    assertEquals("b.txt", firstFreeName("b.txt") { it in taken })
  }

  @Test fun `running out of names fails loudly`() {
    val failure = runCatching { firstFreeName("a.txt") { true } }.exceptionOrNull()
    assertTrue(failure is TransferFailure)
  }
}

class TransferStoreTest {
  private val directory: File = Files.createTempDirectory("transfer-store").toFile()
  private var now = 1_000L
  private val store = TransferStore(directory) { now }
  private val id = "0123456789abcdef0123456789abcdef"

  private fun sample() = StoredTransfer(
    transferId = id, direction = Direction.DOWNLOAD, name = "a.bin", size = 40, chunkSize = 16, connections = 4,
    host = "192.168.1.5", port = 47475, spkiSha256 = "a".repeat(64), state = TransferState.RUNNING,
    targetUri = "content://media/external/downloads/7", chunkSha256 = mapOf(0 to "aa", 2 to "cc"),
  )

  @Test fun `a transfer survives a round trip, nulls and chunks included`() {
    store.put(sample())
    val read = store.get(id)
    assertEquals(sample().copy(updatedAt = 1_000L), read)
    assertNull(read?.savedUri)
  }

  @Test fun `a new store on the same folder sees the saved state, as after the process is killed`() {
    store.put(sample())
    val reopened = TransferStore(directory)
    assertEquals(mapOf(0 to "aa", 2 to "cc"), reopened.get(id)?.chunkSha256)
  }

  @Test fun `update stamps the time and saves the change`() {
    store.put(sample())
    now = 2_000L
    store.update(id) { it.copy(state = TransferState.PAUSED) }
    assertEquals(TransferState.PAUSED, store.get(id)?.state)
    assertEquals(2_000L, store.get(id)?.updatedAt)
  }

  @Test fun `all lists by update time and skips unreadable files`() {
    store.put(sample())
    now = 500L
    store.put(sample().copy(transferId = "f".repeat(32)))
    File(directory, "${"e".repeat(32)}.json").writeText("{ not json")
    assertEquals(listOf("f".repeat(32), id), store.all().map { it.transferId })
  }

  @Test fun `delete forgets the transfer`() {
    store.put(sample())
    assertTrue(store.delete(id))
    assertNull(store.get(id))
  }

  @Test fun `hundreds of records are read from the disk once, not for every file that starts or ends`() {
    val ids = List(3) { "$it".repeat(32) }
    ids.forEach { id -> store.put(sample().copy(transferId = id)); now++ }
    val reopened = TransferStore(directory)
    assertEquals(ids, reopened.all().map { it.transferId })
    ids.forEach { File(directory, "$it.json").writeText("not looked at again") }
    assertEquals(ids, reopened.all().map { it.transferId })
    assertEquals("a.bin", reopened.get(ids[1])?.name)
  }

  @Test fun `on a phone too full to save it a change still holds, and is on disk with the next that can be saved`() {
    store.put(sample())
    directory.deleteRecursively()
    directory.writeText("a file in the folder's place")
    assertEquals(TransferState.DONE, store.update(id) { it.copy(state = TransferState.DONE) }?.state)
    assertEquals("a file that arrived does not run for ever", TransferState.DONE, store.get(id)?.state)
    directory.delete()
    store.update(id) { it.copy(savedName = "b.bin") }
    val reopened = TransferStore(directory).get(id)
    assertEquals(TransferState.DONE, reopened?.state)
    assertEquals("b.bin", reopened?.savedName)
  }

  @Test fun `a new transfer that could not be saved is refused, and nothing of it is kept`() {
    directory.deleteRecursively()
    directory.writeText("a file in the folder's place")
    assertTrue(runCatching { store.put(sample()) }.isFailure)
    assertNull(store.get(id))
  }

  @Test fun `the saved file holds no token field and no staging file is left`() {
    store.put(sample())
    val text = File(directory, "$id.json").readText()
    assertFalse(text.contains("token"))
    assertEquals(listOf("$id.json"), directory.list()!!.toList())
  }
}

class ProgressMeterTest {
  @Test fun `reports at most every 250 ms`() {
    val meter = ProgressMeter()
    assertTrue(meter.record(0, 0))
    assertFalse(meter.record(100, 10))
    assertTrue(meter.record(260, 20))
  }

  @Test fun `speed is measured over the window`() {
    val meter = ProgressMeter(windowMs = 1_000)
    meter.record(0, 0)
    meter.record(500, 5_000)
    meter.record(1_000, 10_000)
    assertEquals(10_000L, meter.bytesPerSecond())
    meter.record(2_000, 30_000)
    assertEquals(20_000L, meter.bytesPerSecond())
  }
}

class TokenGateTest {
  @Test fun `a refused token asks JavaScript once and waits for a new one`() {
    var asked = 0
    val gate = TokenGate("ft1_old") { asked++ }
    val stop = StopSignal()
    val waiter = Thread { assertEquals("ft1_new", gate.replace("ft1_old", stop, 5_000)) }
    val second = Thread { assertEquals("ft1_new", gate.replace("ft1_old", stop, 5_000)) }
    waiter.start()
    second.start()
    Thread.sleep(100)
    gate.provide("ft1_new")
    waiter.join()
    second.join()
    assertEquals(1, asked)
  }

  @Test fun `no token within the wait parks the run`() {
    val gate = TokenGate(null) {}
    val stopped = runCatching { gate.current(StopSignal(), 50) }.exceptionOrNull() as RunStopped
    assertEquals(StopReason.TokenTimedOut, stopped.reason)
  }

  @Test fun `a stop wakes a waiting run`() {
    val gate = TokenGate(null) {}
    val stop = StopSignal { gate.wake() }
    Thread {
      Thread.sleep(50)
      stop.stop(StopReason.Paused(PauseReason.PERSON))
    }.start()
    val stopped = runCatching { gate.current(stop, 10_000) }.exceptionOrNull() as RunStopped
    assertEquals(StopReason.Paused(PauseReason.PERSON), stopped.reason)
  }
}

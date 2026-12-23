package dev.authdeck.transfer

import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

private const val MIB = 1024L * 1024

class DownloadSpaceTest {
  private fun download(id: String, size: Long, state: TransferState = TransferState.RUNNING, bytesDone: Long = 0, direction: Direction = Direction.DOWNLOAD) =
    StoredTransfer(
      transferId = id.padEnd(32, '0'), direction = direction, name = "$id.bin", size = size, chunkSize = MIB.toInt(), connections = 1,
      host = "127.0.0.1", port = 47780, spkiSha256 = "a".repeat(64), state = state, bytesDone = bytesDone,
    )

  private fun refusal(block: () -> Unit): TransferFailure =
    try {
      block()
      fail("expected insufficient_space")
      error("unreachable")
    } catch (failure: TransferFailure) {
      failure
    }

  @Test fun `the reserve is 256 MiB`() {
    assertEquals(256 * MIB, DOWNLOAD_SPACE_RESERVE_BYTES)
  }

  @Test fun `a download that fits alone is refused when another open download needs the same bytes`() {
    val free = 1_000 * MIB
    val space = DownloadSpace { free }
    val running = download("a", size = 600 * MIB)
    val candidate = download("b", size = 600 * MIB)
    assertEquals("fits alone", true, space.admit(candidate, { emptyList() }) { true })

    var registered = false
    val failure = refusal { space.admit(candidate, { listOf(running) }) { registered = true } }

    assertEquals(TransferErrorCode.INSUFFICIENT_SPACE, failure.code)
    assertFalse("a refused download is not registered", registered)
  }

  @Test fun `paused and waiting downloads count, finished ones and uploads do not`() {
    val others = listOf(
      download("p", 100 * MIB, TransferState.PAUSED),
      download("w", 100 * MIB, TransferState.WAITING_TOKEN),
      download("d", 900 * MIB, TransferState.DONE),
      download("f", 900 * MIB, TransferState.FAILED),
      download("c", 900 * MIB, TransferState.CANCELLED),
      download("u", 900 * MIB, TransferState.RUNNING, direction = Direction.UPLOAD),
    )
    val candidate = download("b", 100 * MIB)
    val exact = 100 * MIB + 200 * MIB + DOWNLOAD_SPACE_RESERVE_BYTES

    assertTrue(DownloadSpace { exact }.admit(candidate, { others }) { true })
    refusal { DownloadSpace { exact - 1 }.admit(candidate, { others }) { true } }
  }

  @Test fun `only the bytes still to write are counted, and the candidate itself once`() {
    val halfDone = download("p", 400 * MIB, TransferState.PAUSED, bytesDone = 300 * MIB)
    val resumed = download("b", 100 * MIB, TransferState.PAUSED, bytesDone = 60 * MIB)
    val exact = 100 * MIB + 40 * MIB + DOWNLOAD_SPACE_RESERVE_BYTES

    assertTrue(DownloadSpace { exact }.admit(resumed, { listOf(halfDone, resumed) }) { true })
    refusal { DownloadSpace { exact - 1 }.admit(resumed, { listOf(halfDone, resumed) }) { true } }
  }

  @Test fun `two starts at once cannot both pass on the same free bytes`() {
    val open = Collections.synchronizedList(mutableListOf<StoredTransfer>())
    val space = DownloadSpace { 900 * MIB }
    val ready = CountDownLatch(2)
    val outcomes = Collections.synchronizedList(mutableListOf<String>())
    val threads = listOf("a", "b").map { id ->
      Thread {
        val candidate = download(id, 500 * MIB)
        ready.countDown()
        ready.await(5, TimeUnit.SECONDS)
        try {
          space.admit(candidate, { open.toList() }) {
            // Widen the window between the check and the registration.
            Thread.sleep(100)
            open += candidate
          }
          outcomes += "admitted"
        } catch (failure: TransferFailure) {
          outcomes += failure.code.wire
        }
      }.apply { start() }
    }
    threads.forEach { it.join(10_000) }

    assertEquals(listOf("admitted", "insufficient_space"), outcomes.sorted())
    assertEquals(1, open.size)
  }
}

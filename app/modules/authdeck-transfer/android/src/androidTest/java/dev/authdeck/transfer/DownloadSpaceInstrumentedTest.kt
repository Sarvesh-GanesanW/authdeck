package dev.authdeck.transfer

import android.content.Context
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/** Queues nothing: records what the manager asked for. */
private class RecordingBackground : BackgroundRunner {
  val scheduled: MutableList<String> = Collections.synchronizedList(mutableListOf())

  override fun schedule(transfer: StoredTransfer) {
    scheduled += transfer.transferId
  }

  override fun cancel(transferId: String) = Unit

  override fun isScheduled(transferId: String): Boolean = transferId in scheduled
}

/**
 * The manager's free-space admission on a real device: every start and resume of a download counts
 * the other open downloads, under one lock with the registration.
 */
@RunWith(AndroidJUnit4::class)
class DownloadSpaceInstrumentedTest {
  private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
  private val folder = File(context.cacheDir, "download-space-test-${System.nanoTime()}")
  private val store = TransferStore(folder)
  private val background = RecordingBackground()

  @After fun removeStore() {
    folder.deleteRecursively()
  }

  private fun manager(freeMib: Long) = TransferManager(context, store, background, freeBytes = { freeMib * MIB })

  private fun id(letter: Char) = letter.toString().repeat(32)

  private fun paused(letter: Char, sizeMib: Long) = store.put(
    StoredTransfer(
      transferId = id(letter), direction = Direction.DOWNLOAD, name = "$letter.bin", size = sizeMib * MIB, chunkSize = CHUNK_SIZE,
      connections = 1, host = "10.0.2.2", port = 47780, spkiSha256 = "a".repeat(64), state = TransferState.PAUSED,
    ),
  )

  private fun download(letter: Char, sizeMib: Long) = TransferStart(
    direction = Direction.DOWNLOAD, transferId = id(letter), address = AgentAddress("10.0.2.2", 47780, "a".repeat(64)),
    token = "ft1_test", chunkSize = CHUNK_SIZE, connections = 1, name = "$letter.bin", size = sizeMib * MIB,
  )

  private fun refusalCode(block: () -> Unit): TransferErrorCode? =
    try {
      block()
      null
    } catch (failure: TransferFailure) {
      failure.code
    }

  @Test fun aStartThatFitsAloneIsRefusedWhileAPausedDownloadNeedsTheSpace() {
    paused('a', 600)
    val manager = manager(freeMib = 1000)

    assertEquals(TransferErrorCode.INSUFFICIENT_SPACE, refusalCode { manager.start(download('b', 600)) })
    assertNull("a refused start leaves no record", store.get(id('b')))
    assertEquals(emptyList<String>(), background.scheduled.toList())
  }

  @Test fun aResumeChecksAgainAndARefusedOneStaysPaused() {
    paused('a', 600)
    val manager = manager(freeMib = 1000)
    manager.resume(id('a'), "ft1_test")
    assertEquals(listOf(id('a')), background.scheduled.toList())

    paused('c', 600)
    assertEquals(TransferErrorCode.INSUFFICIENT_SPACE, refusalCode { manager.resume(id('c'), "ft1_test") })
    assertEquals(TransferState.PAUSED, store.get(id('c'))?.state)
    assertEquals(listOf(id('a')), background.scheduled.toList())
  }

  @Test fun twoStartsAtOnceCannotBothPassOnTheSameBytes() {
    val manager = manager(freeMib = 900)
    val ready = CountDownLatch(2)
    val outcomes = Collections.synchronizedList(mutableListOf<String>())
    listOf('d', 'e').map { letter ->
      Thread {
        ready.countDown()
        ready.await(5, TimeUnit.SECONDS)
        outcomes += refusalCode { manager.start(download(letter, 500)) }?.wire ?: "admitted"
      }.apply { start() }
    }.forEach { it.join(10_000) }

    assertEquals(listOf("admitted", "insufficient_space"), outcomes.sorted())
    assertEquals(1, background.scheduled.size)
    if (store.all().size != 1) fail("the refused start left a record")
  }
}

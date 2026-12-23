package dev.authdeck.transfer

import android.content.Context
import android.net.Uri
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * MB/s for each direction at 1, 2 and 4 connections, through the whole path (job, pinned TLS,
 * hashing, MediaStore). Skipped unless run with `-e bench 1`: it takes several minutes.
 */
@RunWith(AndroidJUnit4::class)
class ThroughputBench {
  private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
  private val size = (InstrumentationRegistry.getArguments().getString("benchMiB")?.toLong() ?: 300L) * MIB

  @Test fun measure() {
    assumeTrue(InstrumentationRegistry.getArguments().getString("bench") == "1")
    val screen = ActivityScenario.launch(OnScreenActivity::class.java)
    val manager = TransferManager.get(context)
    val events = RecordingEvents()
    manager.events = events
    val file = createPhoneFile(context, size, seed = 5)
    val source = Harness.makeSource(size)
    try {
      for (connections in listOf(1, 2, 4)) {
        val up = Harness.uploadOffer(file.name, file.size)
        val upStart = startFrom(up, Direction.UPLOAD, file.name, size, sourceUri = file.uri.toString(), connections = connections)
        val upSpeed = timed { manager.start(upStart); assertEquals("done", events.awaitEnd(upStart.transferId).kind) }
        manager.forget(upStart.transferId)

        val down = Harness.downloadOffer(source.getString("path"))
        val downStart = startFrom(down, Direction.DOWNLOAD, down.getString("name"), size, connections = connections)
        var saved: String? = null
        val downSpeed = timed { manager.start(downStart); saved = events.awaitEnd(downStart.transferId).savedUri }
        context.contentResolver.delete(Uri.parse(saved), null, null)
        manager.forget(downStart.transferId)
        report("bench ${size / MIB} MiB, $connections conn: up %.1f MB/s, down %.1f MB/s".format(upSpeed, downSpeed))
      }
    } finally {
      context.contentResolver.delete(file.uri, null, null)
      manager.events = null
      screen.close()
    }
  }

  private fun timed(transfer: () -> Unit): Double {
    val begun = System.nanoTime()
    transfer()
    return megabytesPerSecond(size, System.nanoTime() - begun)
  }
}

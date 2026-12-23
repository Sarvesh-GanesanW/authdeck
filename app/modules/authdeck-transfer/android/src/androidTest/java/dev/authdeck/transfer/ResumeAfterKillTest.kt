package dev.authdeck.transfer

import android.content.Context
import android.net.Uri
import android.os.Process
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

private const val FILE_SIZE = 300L * MIB
private const val CHUNKS_BEFORE_KILL = 3

/**
 * Resume after the app's process is killed mid-upload. Two instrumentation runs, in order, driven
 * by src/androidTest/host/run-instrumented.sh with `-e resumeStep 1` then `-e resumeStep 2`; the
 * normal suite skips both.
 */
@RunWith(AndroidJUnit4::class)
class ResumeAfterKillTest {
  private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
  private val step = InstrumentationRegistry.getArguments().getString("resumeStep")
  private val handoff = File(context.filesDir, "resume-test.json")

  /** Starts a 300 MiB upload, and SIGKILLs its own process once a few chunks are saved. */
  @Test fun step1StartsAnUploadAndKillsTheProcess() {
    assumeTrue(step == "1")
    ActivityScenario.launch(OnScreenActivity::class.java)
    val manager = TransferManager.get(context)
    val file = createPhoneFile(context, FILE_SIZE, seed = 9)
    val offer = Harness.uploadOffer(file.name, file.size)
    val start = startFrom(offer, Direction.UPLOAD, file.name, file.size, sourceUri = file.uri.toString(), connections = 1)
    handoff.writeText(
      JSONObject().put("transferId", start.transferId).put("uri", file.uri.toString()).put("sha256", file.sha256).toString(),
    )
    manager.start(start)
    waitFor("$CHUNKS_BEFORE_KILL chunks to be saved") {
      (manager.storedTransfer(start.transferId)?.chunkSha256?.size ?: 0) >= CHUNKS_BEFORE_KILL
    }
    report("killing the process with ${manager.storedTransfer(start.transferId)?.chunkSha256?.size} chunks saved")
    Process.killProcess(Process.myPid())
  }

  /** In a new process: the transfer is listed, gets a new token, and sends only what is missing. */
  @Test fun step2ResumesWhatTheKilledProcessLeft() {
    assumeTrue(step == "2")
    val saved = JSONObject(handoff.readText())
    val transferId = saved.getString("transferId")
    val screen = ActivityScenario.launch(OnScreenActivity::class.java)
    val manager = TransferManager.get(context)
    val events = RecordingEvents()
    manager.events = events
    try {
      val listed = manager.list().first { it.transferId == transferId }
      report("after the kill: state ${listed.state.wire}, ${listed.chunkSha256.size} chunks saved")
      assertTrue(listed.state in setOf(TransferState.PAUSED, TransferState.WAITING_TOKEN, TransferState.RUNNING))
      assertTrue(listed.chunkSha256.size >= CHUNKS_BEFORE_KILL)
      val putsBefore = Harness.puts(transferId)

      manager.resume(transferId, Harness.token(transferId))
      val end = events.awaitEnd(transferId)

      assertEquals("done", end.kind)
      assertEquals(saved.getString("sha256"), Harness.received(end.savedName!!).getString("sha256"))
      val chunkCount = ChunkPlan(FILE_SIZE, CHUNK_SIZE).chunkCount
      val putsAfterResume = Harness.puts(transferId) - putsBefore
      report("resume sent $putsAfterResume of $chunkCount chunks; ${putsBefore} were sent before the kill; first progress ${events.firstProgress[transferId]} bytes")
      assertTrue("the resumed run skipped the saved chunks", putsAfterResume <= chunkCount - CHUNKS_BEFORE_KILL)
      assertTrue("progress starts where the kill left it", (events.firstProgress[transferId] ?: 0) >= CHUNKS_BEFORE_KILL.toLong() * CHUNK_SIZE)
    } finally {
      runCatching { manager.forget(transferId) }
      runCatching { context.contentResolver.delete(Uri.parse(saved.getString("uri")), null, null) }
      handoff.delete()
      manager.events = null
      screen.close()
    }
  }
}

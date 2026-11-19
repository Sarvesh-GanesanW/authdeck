package dev.authdeck.transfer

import android.app.job.JobScheduler
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.StrictMode
import android.provider.MediaStore
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The module against the spike agent on the host, through the real path: the manager schedules a
 * user-initiated job, the job runs the chunk loop over pinned TLS 1.3, and downloads land in
 * MediaStore `Downloads/AuthDeck`.
 */
@RunWith(AndroidJUnit4::class)
class TransferInstrumentedTest {
  private val context: Context = InstrumentationRegistry.getInstrumentation().targetContext
  private val manager = TransferManager.get(context)
  private val events = RecordingEvents()
  private val cleanup = mutableListOf<Uri>()
  private val started = mutableListOf<String>()
  private lateinit var screen: ActivityScenario<OnScreenActivity>

  @Before fun showTheApp() {
    screen = ActivityScenario.launch(OnScreenActivity::class.java)
    manager.events = events
  }

  @After fun cleanUp() {
    started.forEach { id -> runCatching { manager.cancel(id) }; runCatching { manager.forget(id) } }
    cleanup.forEach { runCatching { context.contentResolver.delete(it, null, null) } }
    manager.events = null
    screen.close()
  }

  @Test fun uploads300MiB() {
    val file = createPhoneFile(context, 300L * MIB, seed = 1).also { cleanup += it.uri }
    val offer = Harness.uploadOffer(file.name, file.size)
    val start = startFrom(offer, Direction.UPLOAD, file.name, file.size, sourceUri = file.uri.toString())
    val begun = System.nanoTime()
    manager.start(start).also { started += start.transferId }
    assertTrue("runs as a user-initiated job", isUserInitiatedJobQueuedOrRunning(start.transferId))
    val end = events.awaitEnd(start.transferId)
    val elapsed = System.nanoTime() - begun

    assertEquals("done", end.kind)
    val received = Harness.received(end.savedName!!)
    assertEquals(file.sha256, received.getString("sha256"))
    assertEquals(file.size, received.getLong("size"))
    assertEquals(TransferState.DONE, manager.storedTransfer(start.transferId)?.state)
    report("upload 300 MiB: %.1f MB/s".format(megabytesPerSecond(file.size, elapsed)))
  }

  @Test fun downloads300MiBIntoDownloadsAuthDeck() {
    val source = Harness.makeSource(300L * MIB)
    val offer = Harness.downloadOffer(source.getString("path"))
    val size = offer.getLong("size")
    val start = startFrom(offer, Direction.DOWNLOAD, offer.getString("name"), size)
    val begun = System.nanoTime()
    manager.start(start).also { started += start.transferId }
    val end = events.awaitEnd(start.transferId)
    val elapsed = System.nanoTime() - begun

    assertEquals("done", end.kind)
    val saved = Uri.parse(end.savedUri).also { cleanup += it }
    assertEquals(source.getString("sha256"), sha256Of(context, saved))
    assertEquals(offer.getString("name"), end.savedName)
    assertSavedInDownloadsAuthDeck(saved)
    report("download 300 MiB: %.1f MB/s".format(megabytesPerSecond(size, elapsed)))
  }

  @Test fun aSecondDownloadOfTheSameNameBecomesNameOne() {
    val source = Harness.makeSource(3L * MIB)
    val names = (1..2).map {
      val offer = Harness.downloadOffer(source.getString("path"))
      val start = startFrom(offer, Direction.DOWNLOAD, offer.getString("name"), offer.getLong("size"))
      manager.start(start).also { started += start.transferId }
      val end = events.awaitEnd(start.transferId)
      cleanup += Uri.parse(end.savedUri)
      assertEquals(source.getString("sha256"), sha256Of(context, Uri.parse(end.savedUri)))
      end.savedName
    }
    val base = source.getString("name").removeSuffix(".bin")
    assertEquals(listOf("$base.bin", "$base (1).bin"), names)
  }

  @Test fun aWrongPinFailsAndSendsNothing() {
    val file = createPhoneFile(context, 2L * MIB, seed = 2).also { cleanup += it.uri }
    val offer = Harness.uploadOffer(file.name, file.size)
    val start = startFrom(offer, Direction.UPLOAD, file.name, file.size, sourceUri = file.uri.toString(), pin = "0".repeat(64))
    manager.start(start).also { started += start.transferId }
    val end = events.awaitEnd(start.transferId, minutes = 2)

    assertEquals(RecordingEvents.End("failed", TransferErrorCode.PIN_MISMATCH), end)
    assertEquals(0, Harness.puts(start.transferId))
    assertEquals(TransferErrorCode.PIN_MISMATCH, manager.storedTransfer(start.transferId)?.error)
  }

  @Test fun pauseStopsTheJobAndResumeFinishesIt() {
    val file = createPhoneFile(context, 160L * MIB, seed = 3).also { cleanup += it.uri }
    val offer = Harness.uploadOffer(file.name, file.size)
    val start = startFrom(offer, Direction.UPLOAD, file.name, file.size, sourceUri = file.uri.toString(), connections = 1)
    manager.start(start).also { started += start.transferId }
    waitFor("a chunk to be saved") { (manager.storedTransfer(start.transferId)?.chunkSha256?.size ?: 0) >= 1 }
    manager.pause(start.transferId)
    waitFor("the pause") { events.paused[start.transferId] == PauseReason.PERSON }
    assertEquals(TransferState.PAUSED, manager.storedTransfer(start.transferId)?.state)
    assertTrue("the job is gone", !isUserInitiatedJobQueuedOrRunning(start.transferId))

    manager.resume(start.transferId, null)
    val end = events.awaitEnd(start.transferId)
    assertEquals("done", end.kind)
    assertEquals(file.sha256, Harness.received(end.savedName!!).getString("sha256"))
  }

  @Test fun listTransfersReportsWhatTheContractNames() {
    val file = createPhoneFile(context, 1L * MIB, seed = 4).also { cleanup += it.uri }
    val offer = Harness.uploadOffer(file.name, file.size)
    val start = startFrom(offer, Direction.UPLOAD, file.name, file.size, sourceUri = file.uri.toString())
    manager.start(start).also { started += start.transferId }
    events.awaitEnd(start.transferId)
    val record = recordToJs(manager.list().first { it.transferId == start.transferId })
    assertEquals(setOf("transferId", "direction", "name", "size", "bytesDone", "state", "host", "port", "updatedAt"), record.keys)
    assertEquals("done", record["state"])
    assertEquals(file.size, record["bytesDone"])
  }

  @Test fun aFileWhoseProviderOffersNoLastingGrantIsSentAndHoldsNone() {
    val file = createPhoneFile(context, 1L * MIB, seed = 5).also { cleanup += it.uri }
    assertFalse("MediaStore offers no lasting grant to its own items' owner", ContentResolverGrants(context.contentResolver).take(file.uri.toString()))
    val offer = Harness.uploadOffer(file.name, file.size)
    val start = startFrom(offer, Direction.UPLOAD, file.name, file.size, sourceUri = file.uri.toString())
    manager.start(start).also { started += start.transferId }
    assertFalse(manager.storedTransfer(start.transferId)!!.holdsReadGrant)

    val end = events.awaitEnd(start.transferId)
    assertEquals("done", end.kind)
    assertEquals(file.sha256, Harness.received(end.savedName!!).getString("sha256"))
  }

  @Test fun sharedFilesWaitForJavaScriptAndStartNothing() {
    val files = (1..2).map { createPhoneFile(context, 1L * MIB + it, seed = 10 + it).also { file -> cleanup += file.uri } }
    manager.sharedInbox.take()
    val transfersBefore = manager.list().size
    val share = Intent(Intent.ACTION_SEND_MULTIPLE).setClass(context, ShareReceiverActivity::class.java)
      .setType("application/octet-stream")
      .putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(files.map { it.uri }))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(share)

    waitFor("onShared") { events.shared.size == 2 }
    val expected = files.map { SharedItem(it.uri.toString(), it.name, it.size, "application/octet-stream") }.toSet()
    assertEquals(expected, events.shared.toSet())
    assertEquals(expected, manager.sharedInbox.take().toSet())
    assertEquals("takeSharedItems empties the inbox", emptyList<SharedItem>(), manager.sharedInbox.take())
    assertEquals("a share starts no transfer", transfersBefore, manager.list().size)
  }

  @Test fun theShareScreenRefusesFileUrisAndAuthDecksOwnContentWithOrWithoutAUserId() {
    val secret = java.io.File(context.filesDir, "authdeck-private-${System.nanoTime()}.txt").apply { writeText("private") }
    val ownAuthority = OwnFilesProvider.authority(context.packageName)
    val own = Uri.parse("content://$ownAuthority/${secret.name}")
    // ContentResolver drops a `<userId>@` prefix before it opens the provider, so these reach ours too.
    val ownWithUserId = Uri.parse("content://0@$ownAuthority/${secret.name}")
    val ownWithEncodedUserId = Uri.parse("content://0%40$ownAuthority/${secret.name}")
    val foreign = createPhoneFile(context, 1L * MIB, seed = 20).also { cleanup += it.uri }
    manager.sharedInbox.take()
    val share = Intent(Intent.ACTION_SEND_MULTIPLE).setClass(context, ShareReceiverActivity::class.java)
      .setType("application/octet-stream")
      .putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(listOf(Uri.fromFile(secret), own, ownWithUserId, ownWithEncodedUserId, foreign.uri)))
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
    // Android refuses to send a file:// URI to an activity by default; an attacking app need not.
    val strictMode = StrictMode.getVmPolicy()
    try {
      StrictMode.setVmPolicy(StrictMode.VmPolicy.Builder().build())
      context.startActivity(share)
    } finally {
      StrictMode.setVmPolicy(strictMode)
      secret.deleteOnExit()
    }

    waitFor("onShared") { events.shared.isNotEmpty() }
    Thread.sleep(500)
    assertEquals(listOf(SharedItem(foreign.uri.toString(), foreign.name, foreign.size, "application/octet-stream")), events.shared.toList())
    assertEquals(listOf(foreign.uri.toString()), manager.sharedInbox.take().map { it.uri })
    secret.delete()
  }

  private fun isUserInitiatedJobQueuedOrRunning(transferId: String): Boolean {
    val job = context.getSystemService(JobScheduler::class.java).getPendingJob(jobIdFor(transferId)) ?: return false
    return job.isUserInitiated
  }

  private fun assertSavedInDownloadsAuthDeck(uri: Uri) {
    val columns = arrayOf(MediaStore.MediaColumns.RELATIVE_PATH, MediaStore.MediaColumns.IS_PENDING)
    context.contentResolver.query(uri, columns, null, null, null)!!.use { cursor ->
      assertTrue(cursor.moveToFirst())
      assertEquals("Download/AuthDeck/", cursor.getString(0))
      assertEquals(0, cursor.getInt(1))
    }
  }
}

fun waitFor(what: String, timeoutMs: Long = 120_000, condition: () -> Boolean) {
  val until = System.currentTimeMillis() + timeoutMs
  while (!condition()) {
    check(System.currentTimeMillis() < until) { "timed out waiting for $what" }
    Thread.sleep(20)
  }
}

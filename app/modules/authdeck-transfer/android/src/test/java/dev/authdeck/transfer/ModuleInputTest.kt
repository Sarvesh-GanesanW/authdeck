package dev.authdeck.transfer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The JS boundary: what `startUpload` / `startDownload` accept, and the shape `listTransfers` returns (index.ts). */
class ModuleInputTest {
  private val token = "ft1_" + "Q".repeat(43)

  private fun upload(vararg changes: Pair<String, Any?>): Map<String, Any?> = mapOf(
    "transferId" to "0123456789abcdef0123456789abcdef",
    "token" to token,
    "host" to "192.168.1.20",
    "port" to 47475.0,
    "spkiSha256" to "ab".repeat(32),
    "chunkSize" to 16.0 * 1024 * 1024,
    "connections" to 4.0,
    "sourceUri" to "content://media/external/downloads/12",
    "name" to "photo.jpg",
    "size" to 123456.0,
  ) + changes

  private fun rejection(start: Map<String, Any?>, direction: Direction = Direction.UPLOAD): TransferFailure? =
    runCatching { parseStart(start, direction) }.exceptionOrNull() as TransferFailure?

  @Test fun `a valid upload start is accepted as JS sends it, numbers as doubles`() {
    val start = parseStart(upload(), Direction.UPLOAD)
    assertEquals(AgentAddress("192.168.1.20", 47475, "ab".repeat(32)), start.address)
    assertEquals(16 * 1024 * 1024, start.chunkSize)
    assertEquals(123456L, start.size)
  }

  @Test fun `a download needs no source`() {
    assertEquals(null, parseStart(upload("sourceUri" to null), Direction.DOWNLOAD).sourceUri)
  }

  @Test fun `bad fields reject with bad_input`() {
    val bad = listOf(
      "transferId" to "XYZ",
      "token" to "not-a-token",
      "port" to 0.0,
      "port" to 47475.5,
      "spkiSha256" to "KBmaql5PPrXRZD7Qontzznaxt1M+KvV7vlgVzKbvrZ8=",
      "chunkSize" to 1024.0,
      "connections" to 9.0,
      "size" to -1.0,
      "sourceUri" to "https://example.com/file",
      "sourceUri" to null,
      "name" to "../evil",
      "host" to "",
    )
    for (change in bad) assertEquals("$change", TransferErrorCode.BAD_INPUT, rejection(upload(change))?.code)
  }

  @Test fun `a rejected token never appears in the message`() {
    val secret = "ft1_" + "s".repeat(10)
    assertFalse(rejection(upload("token" to secret))!!.message!!.contains(secret))
  }

  @Test fun `a record carries exactly the contract's fields, optional ones only when set`() {
    val transfer = StoredTransfer(
      transferId = "0123456789abcdef0123456789abcdef", direction = Direction.DOWNLOAD, name = "a.bin", size = 10, chunkSize = 16,
      connections = 4, host = "h", port = 1, spkiSha256 = "ab".repeat(32), state = TransferState.FAILED,
      error = TransferErrorCode.SOURCE_CHANGED, chunkSha256 = mapOf(0 to "x"), targetUri = "content://x",
    )
    val record = recordToJs(transfer)
    assertEquals(setOf("transferId", "direction", "name", "size", "bytesDone", "state", "host", "port", "updatedAt", "error"), record.keys)
    assertEquals("source_changed", record["error"])
    assertTrue(recordToJs(transfer.copy(state = TransferState.DONE, error = null, savedUri = "content://y", savedName = "a (1).bin"))
      .let { it["savedUri"] == "content://y" && it["name"] == "a (1).bin" })
  }
}

package dev.authdeck.transfer

import java.nio.file.Files
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Records what [SourceGrants] asks the system for; [offered] are the URIs whose provider allows a lasting grant. */
private class FakeGrants(private val offered: Set<String>) : PersistableGrants {
  val taken = mutableListOf<String>()
  val released = mutableListOf<String>()

  override fun take(uri: String): Boolean {
    if (uri !in offered) return false
    taken += uri
    return true
  }

  override fun release(uri: String) {
    released += uri
  }
}

class SourceGrantsTest {
  private val picked = "content://com.android.providers.downloads.documents/document/42"
  private val shared = "content://com.example.gallery/shared/7"
  private val system = FakeGrants(offered = setOf(picked))
  private val grants = SourceGrants(system)

  private fun upload(id: Char, uri: String, holds: Boolean) = StoredTransfer(
    transferId = id.toString().repeat(32), direction = Direction.UPLOAD, name = "a.bin", size = 40, chunkSize = 16, connections = 4,
    host = "192.168.1.5", port = 47475, spkiSha256 = "a".repeat(64), state = TransferState.RUNNING, sourceUri = uri, holdsReadGrant = holds,
  )

  @Test fun `a picked document keeps a lasting grant`() {
    assertTrue(grants.keep(picked))
    assertEquals(listOf(picked), system.taken)
  }

  @Test fun `a share whose provider offers no lasting grant is not held`() {
    assertFalse(grants.keep(shared))
  }

  @Test fun `files and missing sources are never asked about`() {
    assertFalse(grants.keep("file:///data/user/0/dev.authdeck.app/cache/a.bin"))
    assertFalse(grants.keep(null))
    assertEquals(emptyList<String>(), system.taken)
  }

  @Test fun `an ending transfer releases the grant it holds`() {
    val ending = upload('a', picked, holds = true)
    grants.release(ending, listOf(ending))
    assertEquals(listOf(picked), system.released)
  }

  @Test fun `a transfer that holds no grant releases nothing`() {
    val ending = upload('a', shared, holds = false)
    grants.release(ending, listOf(ending))
    assertEquals(emptyList<String>(), system.released)
  }

  @Test fun `a grant another transfer of the same file still holds is kept`() {
    val ending = upload('a', picked, holds = true)
    val other = upload('b', picked, holds = true)
    grants.release(ending, listOf(ending, other))
    assertEquals(emptyList<String>(), system.released)

    grants.release(other, listOf(other))
    assertEquals(listOf(picked), system.released)
  }

  @Test fun `whether the grant is held survives the store, so a restart can release it`() {
    val directory = Files.createTempDirectory("source-grants").toFile()
    TransferStore(directory).put(upload('a', picked, holds = true))

    assertTrue(TransferStore(directory).get("a".repeat(32))!!.holdsReadGrant)
  }
}

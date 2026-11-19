package dev.authdeck.transfer

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val OWN = "dev.authdeck.app"

class ShareSourceTest {
  private val providers = mapOf(
    "media" to "com.android.providers.media.module",
    "com.android.externalstorage.documents" to "com.android.externalstorage",
    "dev.authdeck.app.FileSystemFileProvider" to OWN,
  )

  private fun readable(scheme: String?, authority: String?, encodedAuthority: String? = authority) =
    isReadableShare(scheme, authority, encodedAuthority, OWN) { providers[it] }

  @Test fun `another app's content is readable`() {
    assertTrue(readable("content", "media"))
    assertTrue(readable("content", "com.android.externalstorage.documents"))
    assertTrue(readable("CONTENT", "media"))
  }

  @Test fun `a file URI is refused, AuthDeck's private files included`() {
    assertFalse(readable("file", null))
    assertFalse(readable("file", ""))
  }

  @Test fun `content served by AuthDeck itself is refused`() {
    assertFalse(readable("content", "dev.authdeck.app.FileSystemFileProvider"))
  }

  @Test fun `other schemes and a missing authority are refused`() {
    assertFalse(readable("android.resource", OWN))
    assertFalse(readable("https", "example.com"))
    assertFalse(readable(null, null))
    assertFalse(readable("content", null))
  }

  @Test fun `an authority nothing serves is not ours, so the open decides`() {
    assertTrue(readable("content", "gone.provider"))
  }

  @Test fun `a user id in front of AuthDeck's own authority is refused`() {
    // ContentResolver strips `<userId>@` before it opens the provider: these would reach AuthDeck's own files.
    assertFalse(readable("content", "0@dev.authdeck.app.FileSystemFileProvider"))
    assertFalse(readable("content", "10@dev.authdeck.app.FileSystemFileProvider"))
  }

  @Test fun `a percent-encoded user id in front of AuthDeck's own authority is refused`() {
    // Uri.getAuthority decodes `%40`, getEncodedAuthority keeps it; either alone must refuse.
    assertFalse(readable("content", "0@dev.authdeck.app.FileSystemFileProvider", "0%40dev.authdeck.app.FileSystemFileProvider"))
    assertFalse(readable("content", "0%40dev.authdeck.app.FileSystemFileProvider", "0%40dev.authdeck.app.FileSystemFileProvider"))
    assertFalse(readable("content", "0%40dev.authdeck.app.FileSystemFileProvider", null))
  }

  @Test fun `any user info is refused, even in front of another app's authority`() {
    assertFalse(readable("content", "0@media"))
  }
}

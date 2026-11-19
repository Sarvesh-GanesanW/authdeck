package dev.authdeck.transfer

import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.util.Log

private const val TAG = "AuthdeckTransfer"
private const val CONTENT_PREFIX = "content://"

/** The system's lasting read grants on `content://` URIs (`takePersistableUriPermission`). */
interface PersistableGrants {
  /** Takes a lasting read grant; false when the provider does not offer one for [uri]. */
  fun take(uri: String): Boolean

  fun release(uri: String)
}

/** [PersistableGrants] through the content resolver. */
class ContentResolverGrants(private val resolver: ContentResolver) : PersistableGrants {
  override fun take(uri: String): Boolean =
    try {
      resolver.takePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION)
      true
    } catch (notOffered: SecurityException) {
      // Shares and most non-document URIs come with a grant for this process only.
      false
    }

  override fun release(uri: String) {
    try {
      resolver.releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION)
    } catch (alreadyGone: SecurityException) {
      // The person revoked it in settings, or the provider was uninstalled: nothing left to release.
      Log.w(TAG, "a source's read grant was already gone")
    }
  }
}

/**
 * Keeps an upload's file readable across a restart: a file picked with the system picker can keep
 * a lasting read grant, which is held while its transfer may still read it (running, paused,
 * failed) and released once it is done, cancelled or forgotten. Android caps the grants an app
 * may hold, so none is kept longer than that.
 */
class SourceGrants(private val system: PersistableGrants) {
  /** Takes a lasting grant on a `content://` [sourceUri] when its provider offers one; true if held. */
  fun keep(sourceUri: String?): Boolean = sourceUri?.startsWith(CONTENT_PREFIX) == true && system.take(sourceUri)

  /**
   * Lets go of [ending]'s grant, unless another stored transfer in [stored] still holds one on the
   * same file: grants are per URI, not per transfer.
   */
  fun release(ending: StoredTransfer, stored: List<StoredTransfer>) {
    val uri = ending.sourceUri ?: return
    if (!ending.holdsReadGrant) return
    val isShared = stored.any { it.transferId != ending.transferId && it.holdsReadGrant && it.sourceUri == uri }
    if (!isShared) system.release(uri)
  }
}

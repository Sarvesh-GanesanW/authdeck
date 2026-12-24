package dev.authdeck.transfer

import javax.net.SocketFactory
import okhttp3.OkHttpClient

/** As many as the app ever uses at once: 3 transfers with 4 each. */
private const val MAX_CONNECTIONS = 12

/**
 * Keeps the connections to the computer open for the next file: opening one takes longer than sending
 * a small file does. A connection only serves the address, the key and the network it was opened for.
 * When one of them is another, those that are idle are closed, and the new one has to show the key
 * again ([pinnedClient]).
 */
class Connections {
  private data class Line(val address: AgentAddress, val network: Any?)

  private var line: Line? = null
  private var client: OkHttpClient? = null

  /** [network] is the one the system gave the job, and [sockets] are its own; both null when the phone chooses. */
  @Synchronized
  fun to(address: AgentAddress, network: Any?, sockets: SocketFactory?): OkHttpClient {
    val wanted = Line(address, network)
    client?.let { if (line == wanted) return it }
    client?.connectionPool?.evictAll()
    return pinnedClient(address, MAX_CONNECTIONS, sockets).also {
      line = wanted
      client = it
    }
  }
}

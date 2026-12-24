package dev.authdeck.transfer

import java.io.IOException
import java.net.InetAddress
import java.net.Socket
import java.util.Collections
import javax.net.SocketFactory
import kotlin.random.Random
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

private const val FILE_CHUNKS = 8
private const val SMALL_CHUNK = 64 * 1024

/** Makes the sockets of one network, and remembers them. */
private class CountedSockets : SocketFactory() {
  val made: MutableList<Socket> = Collections.synchronizedList(mutableListOf())

  override fun createSocket() = Socket().also(made::add)

  override fun createSocket(host: String?, port: Int) = throw UnsupportedOperationException()

  override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int) = throw UnsupportedOperationException()

  override fun createSocket(host: InetAddress?, port: Int) = throw UnsupportedOperationException()

  override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int) = throw UnsupportedOperationException()
}

class ConnectionsTest {
  private val content = Random(5).nextBytes(FILE_CHUNKS * SMALL_CHUNK)
  private val agent = FakeAgent(content.size.toLong(), SMALL_CHUNK)
  private val connections = Connections()

  @After fun close() = agent.close()

  /** One request of a file, as its own run makes it. */
  private fun ask(address: AgentAddress = agent.address, network: Any? = null, sockets: SocketFactory? = null) =
    AgentApi(connections.to(address, network, sockets), address, agent.transferId).status(FakeAgent.FIRST_TOKEN)

  @Test fun `the next file goes out on the connection the last one left open`() {
    repeat(5) { ask() }
    assertEquals(1, agent.connections.get())
  }

  @Test fun `an open connection never serves another pin`() {
    ask()
    val refused = runCatching { ask(agent.address.copy(spkiSha256Hex = "b".repeat(64))) }.exceptionOrNull()
    assertTrue("$refused", isPinFailure(refused as IOException))
    assertEquals("something was sent under the wrong pin", 1, agent.requests.get())
  }

  @Test fun `another network has connections of its own`() {
    val sockets = CountedSockets()
    ask()
    ask(network = "the other Wi-Fi", sockets = sockets)
    ask(network = "the other Wi-Fi", sockets = sockets)
    assertEquals(1, sockets.made.size)
    assertEquals(2, agent.connections.get())
  }

  @Test fun `one that broke takes the idle ones with it, so the next try has a new one`() {
    val sockets = CountedSockets()
    val transfer = StoredTransfer(
      transferId = agent.transferId, direction = Direction.UPLOAD, host = agent.address.host, port = agent.address.port, spkiSha256 = agent.pin,
      name = "a.bin", size = content.size.toLong(), chunkSize = SMALL_CHUNK, connections = 4, state = TransferState.RUNNING,
    )
    val hooks = object : RunHooks {
      override fun onSourceChecked(modifiedAt: Long) = Unit

      override fun onProgress(bytesDone: Long) = Unit

      override fun onChunkDone(index: Int, sha256: String) = Unit

      override fun onChunksReset(indices: List<Int>) = Unit
    }
    agent.holdUntil(4)
    TransferRunner(transfer, AgentApi(connections.to(agent.address, null, sockets), agent.address, agent.transferId), TokenGate(FakeAgent.FIRST_TOKEN) {}, StopSignal(), hooks)
      .upload(ByteArraySource(content))
    val left = agent.connections.get()
    assertEquals(4, left)

    // The Wi-Fi was gone for a moment: nothing comes in on any of them any more.
    sockets.made.forEach(Socket::shutdownInput)
    assertTrue(runCatching { ask(sockets = sockets) }.exceptionOrNull() is IOException)
    ask(sockets = sockets)
    assertEquals(left + 1, agent.connections.get())
  }

  @Test fun `one that nobody uses is closed before the agent closes it`() {
    ask()
    val pool = connections.to(agent.address, null, null).connectionPool
    assertEquals(1, pool.connectionCount())
    // The agent does it after 5 seconds, and a request must not meet that.
    val deadline = System.nanoTime() + 4_500_000_000
    while (pool.connectionCount() > 0 && System.nanoTime() < deadline) Thread.sleep(50)
    assertFalse("still open", pool.connectionCount() > 0)
  }
}

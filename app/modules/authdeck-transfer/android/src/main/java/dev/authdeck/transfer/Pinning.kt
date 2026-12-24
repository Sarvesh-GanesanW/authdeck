package dev.authdeck.transfer

import java.net.InetAddress
import java.net.Socket
import java.net.SocketException
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.X509ExtendedTrustManager
import okhttp3.ConnectionPool
import okhttp3.ConnectionSpec
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.TlsVersion

private const val CONNECT_TIMEOUT_SECONDS = 5L
private const val IO_TIMEOUT_SECONDS = 30L

/** The agent closes a connection nobody used for 5 seconds. Ours goes before that, so no request meets it. */
private const val IDLE_CONNECTION_SECONDS = 3L

/** Lowercase hex SHA-256 of the certificate's SubjectPublicKeyInfo DER: the form the contract's `spkiSha256` takes. */
fun spkiSha256Hex(certificate: X509Certificate): String =
  MessageDigest.getInstance("SHA-256").digest(certificate.publicKey.encoded).toHex()

fun ByteArray.toHex(): String = joinToString("") { "%02x".format(it) }

/**
 * Trusts exactly one key: the agent's, whose SPKI SHA-256 came over the Noise link. No CA, no
 * dates, no names: the self-signed certificate only wraps the pinned key.
 *
 * It extends [X509ExtendedTrustManager] on purpose. Conscrypt wraps a plain X509TrustManager and
 * adds its own hostname check, which an IP address fails (docs/file-transfer.md, decision 7).
 */
class SpkiPinTrustManager(private val pinnedSpkiSha256Hex: String) : X509ExtendedTrustManager() {
  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = checkPin(chain)

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
    checkPin(chain)

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
    checkPin(chain)

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = refuseClients()

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
    refuseClients()

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
    refuseClients()

  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

  private fun checkPin(chain: Array<out X509Certificate>?) {
    val leaf = chain?.firstOrNull() ?: throw CertificateException("The computer sent no certificate.")
    if (spkiSha256Hex(leaf) != pinnedSpkiSha256Hex) {
      throw CertificateException("The computer's key does not match the paired one; refusing the connection.")
    }
  }

  private fun refuseClients(): Nothing = throw CertificateException("This trust manager only checks the computer.")
}

/**
 * Normalizes a host string from the link or JS: strips outer IPv6 brackets (`[::1]` -> `::1`)
 * and RFC 6874 `%25`-encodes an IPv6 zone ID if present (`fe80::1%wlan0` -> `fe80::1%25wlan0`).
 */
internal fun normalizeHost(raw: String): String {
  val unwrapped = if (raw.startsWith('[') && raw.endsWith(']') && raw.indexOf(':', 1) in 1 until raw.length - 1) {
    raw.substring(1, raw.length - 1)
  } else {
    raw
  }
  if (!unwrapped.contains(':')) return unwrapped
  val zoneSep = unwrapped.indexOf('%')
  if (zoneSep < 0) return unwrapped
  val addr = unwrapped.substring(0, zoneSep)
  val zone = unwrapped.substring(zoneSep + 1)
  val alreadyEncoded = zone.startsWith("25") && zone.length > 2
  val encodedZone = if (alreadyEncoded) zone else "25$zone"
  return "$addr%$encodedZone"
}

private fun isInvalidHostChar(c: Char): Boolean =
  c <= '\u001f' || c == '\u007f' || c in " /\\?#@[]"

/** Where to dial and how to trust it. */
data class AgentAddress(val host: String, val port: Int, val spkiSha256Hex: String) {
  val baseUrl: String
    get() {
      val normalized = normalizeHost(host)
      return "https://${if (normalized.contains(':')) "[$normalized]" else normalized}:$port"
    }

  /**
   * OkHttp's canonical host for this address (lowercased hostname or compressed IPv6), or null
   * when [host] or [port] cannot form a clean `https://<host>:<port>` origin.
   */
  fun canonicalHost(): String? {
    val normalized = normalizeHost(host)
    if (normalized.isEmpty() || normalized.any(::isInvalidHostChar)) return null
    val url = baseUrl.toHttpUrlOrNull() ?: return null
    if (url.port != port || url.encodedPath != "/" || url.username.isNotEmpty() ||
      url.password.isNotEmpty() || url.query != null || url.fragment != null
    ) {
      return null
    }
    return url.host
  }
}

/**
 * [sockets], set to send a small packet at once. A socket as it comes keeps one back until the last
 * one is confirmed, and a computer takes 40 ms for that when it has nothing to say: every new
 * connection waited that long between the end of its handshake and its first request.
 */
private class PromptSockets(private val sockets: SocketFactory) : SocketFactory() {
  override fun createSocket(): Socket = prompt(sockets.createSocket())

  override fun createSocket(host: String?, port: Int): Socket = prompt(sockets.createSocket(host, port))

  override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket =
    prompt(sockets.createSocket(host, port, localHost, localPort))

  override fun createSocket(host: InetAddress?, port: Int): Socket = prompt(sockets.createSocket(host, port))

  override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket =
    prompt(sockets.createSocket(address, port, localAddress, localPort))

  private fun prompt(socket: Socket): Socket = socket.apply {
    try {
      tcpNoDelay = true
    } catch (refused: SocketException) {
      // It works without, only slower.
    }
  }
}

/**
 * An OkHttp client that speaks only TLS 1.3 over HTTP/1.1 to the pinned agent, with at most
 * [maxConnections] sockets. The agent is dialled by IP address or local hostname, which its
 * certificate does not name, so the host check is "the canonical address we were told to dial";
 * the pin proves who answers. Redirects are never followed.
 * [socketFactory] binds sockets to the job's network when the system gave one.
 */
fun pinnedClient(address: AgentAddress, maxConnections: Int, socketFactory: SocketFactory? = null): OkHttpClient {
  val expectedHost = address.canonicalHost()
    ?: throw TransferFailure(TransferErrorCode.BAD_INPUT, "host is not a valid network address")
  val trustManager = SpkiPinTrustManager(address.spkiSha256Hex)
  val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trustManager), null) }
  val tls13Only = ConnectionSpec.Builder(ConnectionSpec.RESTRICTED_TLS).tlsVersions(TlsVersion.TLS_1_3).build()
  return OkHttpClient.Builder()
    .socketFactory(PromptSockets(socketFactory ?: SocketFactory.getDefault()))
    .sslSocketFactory(tls.socketFactory, trustManager)
    .hostnameVerifier { host, _ -> host.equals(expectedHost, ignoreCase = true) }
    .connectionSpecs(listOf(tls13Only))
    .protocols(listOf(Protocol.HTTP_1_1))
    .connectionPool(ConnectionPool(maxConnections, IDLE_CONNECTION_SECONDS, TimeUnit.SECONDS))
    .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .readTimeout(IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .writeTimeout(IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    // Chunk bodies hash as they stream, so a silent replay would hash twice: retries are ours.
    .retryOnConnectionFailure(false)
    // The pin covers the agent's address only: a redirect could send the bearer token elsewhere.
    // A 3xx comes back as the reply and fails the request (see verdictFor).
    .followRedirects(false)
    .followSslRedirects(false)
    .build()
}

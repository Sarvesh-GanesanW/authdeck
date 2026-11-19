package dev.authdeck.transfer

import java.net.Socket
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
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.TlsVersion

private const val CONNECT_TIMEOUT_SECONDS = 5L
private const val IO_TIMEOUT_SECONDS = 30L
private const val POOL_KEEP_ALIVE_MINUTES = 5L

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

/** Where to dial and how to trust it. */
data class AgentAddress(val host: String, val port: Int, val spkiSha256Hex: String) {
  val baseUrl: String get() = "https://${if (host.contains(':')) "[$host]" else host}:$port"
}

/**
 * An OkHttp client that speaks only TLS 1.3 over HTTP/1.1 to the pinned agent, with at most
 * [maxConnections] sockets. The agent is dialled by IP address, which its certificate does not
 * name, so the host check is "the address we were told to dial"; the pin proves who answers.
 * Redirects are never followed.
 * [socketFactory] binds sockets to the job's network when the system gave one.
 */
fun pinnedClient(address: AgentAddress, maxConnections: Int, socketFactory: SocketFactory? = null): OkHttpClient {
  val trustManager = SpkiPinTrustManager(address.spkiSha256Hex)
  val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trustManager), null) }
  val tls13Only = ConnectionSpec.Builder(ConnectionSpec.RESTRICTED_TLS).tlsVersions(TlsVersion.TLS_1_3).build()
  val builder = OkHttpClient.Builder()
    .sslSocketFactory(tls.socketFactory, trustManager)
    .hostnameVerifier { host, _ -> host == address.host }
    .connectionSpecs(listOf(tls13Only))
    .protocols(listOf(Protocol.HTTP_1_1))
    .connectionPool(ConnectionPool(maxConnections, POOL_KEEP_ALIVE_MINUTES, TimeUnit.MINUTES))
    .connectTimeout(CONNECT_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .readTimeout(IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    .writeTimeout(IO_TIMEOUT_SECONDS, TimeUnit.SECONDS)
    // Chunk bodies hash as they stream, so a silent replay would hash twice: retries are ours.
    .retryOnConnectionFailure(false)
    // The pin covers the agent's address only: a redirect could send the bearer token elsewhere.
    // A 3xx comes back as the reply and fails the request (see verdictFor).
    .followRedirects(false)
    .followSslRedirects(false)
  socketFactory?.let { builder.socketFactory(it) }
  return builder.build()
}

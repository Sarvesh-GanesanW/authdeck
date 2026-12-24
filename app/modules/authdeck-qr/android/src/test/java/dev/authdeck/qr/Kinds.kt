package dev.authdeck.qr

import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import com.google.zxing.qrcode.encoder.Encoder
import java.net.URLEncoder
import java.util.Base64
import java.util.Random

/** The pairing code as AuthDeck Agent draws it: `qrModules(pairUrl(…))` of agent/src/banner.ts, with made-up values. */
fun pairingCodes(): List<Code> =
  Code::class.java.getResourceAsStream("/pairing-codes.txt")!!.bufferedReader().readLines().filter { it.isNotBlank() }.map { line ->
    val (name, text, rows) = line.split('\t')
    Code(name, text, rows.split('/').map { row -> BooleanArray(row.length) { row[it] == '#' } }.toTypedArray())
  }

fun drawn(name: String, text: String, level: ErrorCorrectionLevel): Code {
  val matrix = Encoder.encode(text, level).matrix
  return Code(name, text, Array(matrix.height) { y -> BooleanArray(matrix.width) { x -> matrix.get(x, y).toInt() == 1 } })
}

/** What sites show when two-factor sign-in is set up, at every level of error correction in use. */
fun setupCodes(): List<Code> = listOf(
  drawn("GitHub", "otpauth://totp/GitHub:ada-example?secret=JBSWY3DPEHPK3PXP&issuer=GitHub", ErrorCorrectionLevel.M),
  drawn("Google", "otpauth://totp/Google%3Aada%40example.com?secret=ge3dcmbrgeydembqgezdgnbvgy3tqojq&issuer=Google", ErrorCorrectionLevel.L),
  drawn("Amazon", "otpauth://totp/Amazon%3Aada%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA&issuer=Amazon", ErrorCorrectionLevel.Q),
  drawn("Short", "otpauth://totp/a?secret=JBSWY3DPEHPK3PXP", ErrorCorrectionLevel.L),
  drawn("Long", "otpauth://totp/Example%20Company%20Single%20Sign-On:ada.lovelace%40engineering.example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Example%20Company%20Single%20Sign-On&algorithm=SHA256&digits=8&period=60", ErrorCorrectionLevel.H),
)

/** An export of Google Authenticator: `count` made-up accounts in its otpauth-migration format. */
fun exportText(count: Int, seed: Long): String {
  val random = Random(seed)
  val bytes = java.io.ByteArrayOutputStream()
  fun field(to: java.io.ByteArrayOutputStream, number: Int, value: ByteArray) { to.write(number * 8 + 2); to.write(value.size); to.write(value) }
  repeat(count) { i ->
    val account = java.io.ByteArrayOutputStream()
    field(account, 1, ByteArray(if (i % 3 == 0) 32 else 20).also(random::nextBytes))
    field(account, 2, "Example ${i + 1}:ada.lovelace${i + 1}@example.com".toByteArray())
    field(account, 3, "Example ${i + 1}".toByteArray())
    account.write(byteArrayOf(0x20, 1, 0x28, 1, 0x30, 2))
    field(bytes, 1, account.toByteArray())
  }
  bytes.write(byteArrayOf(0x10, 1, 0x18, 1, 0x20, 0, 0x28, 0x7b))
  return "otpauth-migration://offline?data=" + URLEncoder.encode(Base64.getEncoder().encodeToString(bytes.toByteArray()), "UTF-8")
}

fun exportCodes(): List<Code> = listOf(
  drawn("Ten accounts", exportText(10, 1), ErrorCorrectionLevel.L),
  drawn("Ten accounts, more correction", exportText(10, 2), ErrorCorrectionLevel.M),
)

/** One kind of picture; every run of it differs a little. */
class Kind(val name: String, val shot: (Random, Code) -> Shot)

private fun Random.between(a: Double, b: Double) = a + nextDouble() * (b - a)

/** As large as the frame in the app asks for, but never larger than the picture. */
private fun Random.held(code: Code): Double = between(0.45, 0.75) * 960 / code.dark.size
private fun Random.plain(code: Code) = Shot(square = held(code), turn = between(-8.0, 8.0), slant = between(0.0, 12.0), axis = between(0.0, 180.0), dx = between(-0.08, 0.08), dy = between(-0.08, 0.08))

/** Harder than a person would leave it; only for comparing readers. */
val HARD_KINDS = listOf(
  Kind("hard: tiny") { r, c -> r.plain(c).copy(square = r.between(1.3, 2.0), blur = 0.4) },
  Kind("hard: out of focus") { r, c -> r.plain(c).let { it.copy(blur = it.square * r.between(0.6, 0.9)) } },
  Kind("hard: slanted by 45 to 60") { r, c -> r.plain(c).copy(slant = r.between(45.0, 60.0)) },
  Kind("hard: noisy") { r, c -> r.plain(c).copy(noise = r.between(35.0, 60.0), ink = 60.0, paper = 170.0) },
  Kind("hard: screen, small") { r, c -> r.plain(c).copy(square = r.between(2.5, 4.0), screenPixels = 2 + r.nextInt(4), blur = 0.4) },
  Kind("hard: faint") { r, c -> r.plain(c).copy(ink = 110.0, paper = r.between(122.0, 134.0)) },
)

val KINDS = listOf(
  Kind("held well") { r, c -> r.plain(c) },
  Kind("light on dark") { r, c -> r.plain(c).copy(lightOnDark = true) },
  Kind("turned by 90") { r, c -> r.plain(c).let { it.copy(turn = it.turn + 90) } },
  Kind("turned by 180") { r, c -> r.plain(c).let { it.copy(turn = it.turn + 180) } },
  Kind("turned by any angle") { r, c -> r.plain(c).copy(square = r.between(0.42, 0.58) * 960 / c.dark.size, turn = r.between(0.0, 360.0)) },
  Kind("slanted by 25 to 45 degrees") { r, c -> r.plain(c).copy(slant = r.between(25.0, 45.0)) },
  Kind("small in the picture") { r, c -> r.plain(c).copy(square = r.between(2.0, 3.0), blur = 0.5) },
  Kind("slightly out of focus") { r, c -> r.plain(c).let { it.copy(blur = it.square * r.between(0.35, 0.6)) } },
  Kind("noisy") { r, c -> r.plain(c).copy(noise = r.between(15.0, 30.0)) },
  Kind("low contrast") { r, c -> r.plain(c).copy(ink = r.between(90.0, 110.0), paper = r.between(135.0, 150.0)) },
  Kind("screen with visible pixels") { r, c -> r.plain(c).copy(screenPixels = 3 + r.nextInt(4), blur = 0.4) },
  Kind("moved while taken") { r, c -> r.plain(c).let { it.copy(moved = it.square * r.between(0.4, 0.8)) } },
  Kind("small, light on dark") { r, c -> r.plain(c).copy(square = r.between(2.0, 3.0), blur = 0.5, lightOnDark = true) },
)

package dev.authdeck.transfer

/** "name.ext", "name (1).ext", "name (2).ext", …; never past this many. */
const val MAX_COLLISION_SUFFIX = 9999

/** Maximum UTF-8 byte length of a single filename on Linux/Android filesystems. */
const val MAX_FILENAME_BYTES = 255

/**
 * True for one plain file name: not empty or blank, not `.` or `..`, no `/`, `\`, or NUL,
 * and at most [MAX_FILENAME_BYTES] UTF-8 bytes.
 */
fun isPlainFileName(name: String): Boolean {
  if (name.isBlank() || name == "." || name == "..") return false
  if ('/' in name || '\\' in name || '\u0000' in name) return false
  return name.toByteArray(Charsets.UTF_8).size <= MAX_FILENAME_BYTES
}

/**
 * The [attempt]th name to try for [name]: the name itself first, then " (n)" before the
 * extension, truncating the stem as needed so the result never exceeds [MAX_FILENAME_BYTES]
 * UTF-8 bytes. A leading dot is not an extension (".bashrc" becomes ".bashrc (1)"), and only
 * the last dot counts ("a.tar.gz" becomes "a.tar (1).gz", as the agent does).
 */
fun candidateName(name: String, attempt: Int): String {
  require(attempt >= 0) { "attempt must not be negative" }
  if (attempt == 0) return truncateUtf8(name, MAX_FILENAME_BYTES)
  val suffix = " ($attempt)"
  val suffixBytes = suffix.toByteArray(Charsets.UTF_8).size
  val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
  val stem = name.substring(0, dot)
  val ext = name.substring(dot)
  val stemBudget = MAX_FILENAME_BYTES - suffixBytes - ext.toByteArray(Charsets.UTF_8).size
  if (stemBudget > 0) {
    val truncatedStem = truncateUtf8(stem, stemBudget)
    if (truncatedStem.isNotEmpty()) return "$truncatedStem$suffix$ext"
  }
  return "${truncateUtf8(name, MAX_FILENAME_BYTES - suffixBytes)}$suffix"
}

/** Truncates [text] to at most [maxBytes] UTF-8 bytes without splitting a Unicode code point. */
internal fun truncateUtf8(text: String, maxBytes: Int): String {
  if (maxBytes <= 0) return ""
  if (text.toByteArray(Charsets.UTF_8).size <= maxBytes) return text
  var bytes = 0
  var index = 0
  while (index < text.length) {
    val codePoint = text.codePointAt(index)
    val cpBytes = utf8ByteLength(codePoint)
    if (bytes + cpBytes > maxBytes) break
    bytes += cpBytes
    index += Character.charCount(codePoint)
  }
  return text.substring(0, index)
}

private fun utf8ByteLength(codePoint: Int): Int = when {
  codePoint <= 0x7F -> 1
  codePoint <= 0x7FF -> 2
  codePoint <= 0xFFFF -> 3
  else -> 4
}

/** The first candidate for [name] that [isTaken] says is free. */
fun firstFreeName(name: String, isTaken: (String) -> Boolean): String {
  for (attempt in 0..MAX_COLLISION_SUFFIX) {
    val candidate = candidateName(name, attempt)
    if (!isTaken(candidate)) return candidate
  }
  throw TransferFailure(
    TransferErrorCode.INTERNAL,
    "Every name from \"$name\" to \"${candidateName(name, MAX_COLLISION_SUFFIX)}\" is taken in Downloads/AuthDeck. Move some files out and try again.",
  )
}

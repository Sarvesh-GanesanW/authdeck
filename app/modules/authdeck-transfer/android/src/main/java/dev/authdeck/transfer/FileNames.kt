package dev.authdeck.transfer

/** "name.ext", "name (1).ext", "name (2).ext", …; never past this many. */
const val MAX_COLLISION_SUFFIX = 9999

/**
 * The [attempt]th name to try for [name]: the name itself first, then " (n)" before the
 * extension. A leading dot is not an extension (".bashrc" becomes ".bashrc (1)"), and only the
 * last dot counts ("a.tar.gz" becomes "a.tar (1).gz", as the agent does).
 */
fun candidateName(name: String, attempt: Int): String {
  require(attempt >= 0) { "attempt must not be negative" }
  if (attempt == 0) return name
  val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
  return "${name.substring(0, dot)} ($attempt)${name.substring(dot)}"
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

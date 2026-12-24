package dev.authdeck.qr

import com.google.zxing.common.BitMatrix
import com.google.zxing.qrcode.decoder.Version
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/** Marks looked at in one picture, the surest first. */
private const val MOST_MARKS = 12
/** Sets of three marks that are followed up in one picture. */
private const val MOST_SETS = 8
/** How well the row of alternating squares has to match, 1 is perfectly. */
private const val LEAST_TIMING = 0.35

/** Three marks that may be the corners of one code. */
internal class Corners(val topLeft: Spot, val topRight: Spot, val bottomLeft: Spot, val doubt: Double)

/** Finds the square marks in the corners of codes: along any line through its middle a mark is ink, paper, ink, paper, ink in the widths 1, 1, 3, 1, 1. */
private class Marks(private val picture: Grey, private val lightInk: Boolean) {
  private class Mark(var x: Double, var y: Double, var square: Double, var count: Int)
  private val ink = picture.ink(lightInk)
  private val found = ArrayList<Mark>()
  private val runs = IntArray(5)
  /** Rows from one to the next that is searched. */
  private val every = if (ink.height > 700) 3 else 2

  fun all(): List<Spot> {
    val width = ink.width
    var y = 1
    while (y < ink.height) {
      runs.fill(0)
      var state = 0 // 0, 2 and 4 are ink
      for (x in 0..width) {
        val here = x < width && ink.get(x, y)
        if (here == (state and 1 == 0) && x < width) { runs[state]++; continue }
        if (state == 0 && runs[0] == 0) continue
        if (state < 4) { state++; runs[state]++; continue }
        if (like(runs)) check(x, y)
        // The last ink may be the first of the next mark.
        runs[0] = runs[2]; runs[1] = runs[3]; runs[2] = runs[4]; runs[3] = 1; runs[4] = 0
        state = 3
      }
      y += every
    }
    return found.mapNotNull { spot(it.x, it.y, it.square) }.sortedByDescending { it.clear }
  }

  private fun like(runs: IntArray): Boolean {
    var total = 0
    for (run in runs) { if (run == 0) return false; total += run }
    if (total < 7) return false
    val one = total / 7.0
    // A blurred or bright picture makes ink wider or narrower on both sides, by up to two thirds of a square.
    val slack = maxOf(one * 0.7, 1.0)
    return abs(runs[0] - one) <= slack && abs(runs[1] - one) <= slack && abs(runs[3] - one) <= slack && abs(runs[4] - one) <= slack &&
      abs(runs[2] - 3 * one) <= maxOf(1.4 * one, 1.5)
  }

  private fun check(end: Int, row: Int) {
    val total = runs.sum()
    val x = end - runs[4] - runs[3] - runs[2] / 2.0
    val up = along(x, row + 0.5, 0, 1, total) ?: return
    val across = along(x, up.first, 1, 0, total) ?: return
    val y = up.first; val middle = across.first
    val square = (up.second + across.second) / 14.0
    for (mark in found) {
      if (abs(mark.x - middle) < 1.5 * square && abs(mark.y - y) < 1.5 * square && abs(mark.square - square) < maxOf(1.0, 0.5 * mark.square)) {
        val n = mark.count
        mark.x = (mark.x * n + middle) / (n + 1); mark.y = (mark.y * n + y) / (n + 1); mark.square = (mark.square * n + square) / (n + 1)
        mark.count = n + 1
        return
      }
    }
    if (found.size < MOST_FOUND && spot(middle, y, square) != null) found.add(Mark(middle, y, square, 1))
  }

  /** The mark with its true width, or null when it is none: a turned one is cut at a slant and looks up to 1.4 times as wide. */
  private fun spot(x: Double, y: Double, wide: Double): Spot? {
    var best: Spot? = null
    for (turned in WIDER) {
      val clear = clearness(x, y, wide / turned)
      if (clear > (best?.clear ?: 0.0)) best = Spot(x, y, wide / turned, clear)
    }
    return best ?: slanted(x, y, wide)
  }

  /**
   * The same for a mark seen from the side, which is no square any more: along every line from its middle the
   * edges still lie at one and a half, two and a half and three and a half squares.
   */
  private fun slanted(x: Double, y: Double, wide: Double): Spot? {
    val middle = picture.middle(x, y)
    if (middle < 0) return null
    val reach = DoubleArray(CIRCLE.size)
    for (i in reach.indices) {
      reach[i] = picture.edge(x, y, CIRCLE[i].first, CIRCLE[i].second, 6 * wide, middle, lightInk)
      // The middle square and the ring are wider than this in every direction, so most false marks end here.
      if (reach[i] < 1.7 * wide * 0.5) return null
    }
    val square = reach.average() / 3.5
    if (square !in 0.4 * wide..1.6 * wide) return null
    val clear = clearness(x, y) { reach[it] / 3.5 }
    return if (clear > 0) Spot(x, y, square, clear) else null
  }

  /**
   * How much a mark stands out, in grey steps; 0 or less is no mark. Whichever way it is turned, everything
   * within one square of its middle is ink, and a circle at a little more than two squares runs through paper.
   */
  private fun clearness(x: Double, y: Double, square: Double) = clearness(x, y) { square }

  private inline fun clearness(x: Double, y: Double, squareTowards: (Int) -> Double): Double {
    var inside = 0.0; var around = 0.0; var insideSquares = 0.0; var aroundSquares = 0.0
    for (i in CIRCLE.indices) {
      val (dx, dy) = CIRCLE[i]
      val square = squareTowards(i)
      val a = picture.at(x + dx * square * 0.9, y + dy * square * 0.9); val b = picture.at(x + dx * square * 2.15, y + dy * square * 2.15)
      inside += a; around += b; insideSquares += a * a; aroundSquares += b * b
    }
    val n = CIRCLE.size
    inside /= n; around /= n
    val uneven = sqrt((insideSquares / n - inside * inside).coerceAtLeast(0.0)) + sqrt((aroundSquares / n - around * around).coerceAtLeast(0.0))
    return (if (lightInk) inside - around else around - inside) - uneven
  }

  /** Measures the mark along a column or a row: its middle on that line and its width, or null when it is none. */
  private fun along(x: Double, y: Double, dx: Int, dy: Int, expected: Int): Pair<Double, Int>? {
    val x0 = x.toInt(); val y0 = y.toInt()
    if (!inside(x0, y0) || !ink.get(x0, y0)) return null
    val n = IntArray(5)
    var middle = 0
    for (side in intArrayOf(-1, 1)) {
      var i = if (side < 0) 0 else 1
      var state = 2
      while (true) {
        val px = x0 + side * i * dx; val py = y0 + side * i * dy
        if (!inside(px, py)) break
        val here = ink.get(px, py)
        if (here != (state and 1 == 0)) {
          state += side
          if (state < 0 || state > 4) break
        }
        n[state]++; i++
        if (n[state] > 1.3 * expected) return null
      }
      if (side < 0) middle = n[2]
    }
    if (!like(n)) return null
    val total = n.sum()
    // A code seen from the side is up to twice as long one way as the other.
    if (total > 2.4 * expected || expected > 2.4 * total) return null
    // The ink in the middle runs from `middle - 1` pixels before this one to the end of the run.
    val start = (if (dx == 1) x0 else y0) - middle + 1
    return start + n[2] / 2.0 to total
  }

  private fun inside(x: Int, y: Int) = x >= 0 && y >= 0 && x < ink.width && y < ink.height

  private companion object {
    const val MOST_FOUND = 300
    val WIDER = doubleArrayOf(1.0, 1.15, 1.35)
    val CIRCLE = List(16) { cos(it * PI / 8) to sin(it * PI / 8) }
  }
}

internal object CodeFinder {
  /** Sets of three marks that lie like the corners of a code, the likeliest first. */
  fun corners(picture: Grey, lightInk: Boolean): List<Corners> {
    val marks = Marks(picture, lightInk).all().take(MOST_MARKS)
    val sets = ArrayList<Corners>()
    for (i in marks.indices) for (j in i + 1 until marks.size) for (k in j + 1 until marks.size) {
      // Seen from the side, any of the three may be the one between the other two.
      corners(marks[i], marks[j], marks[k])?.let(sets::add)
      corners(marks[j], marks[i], marks[k])?.let(sets::add)
      corners(marks[k], marks[i], marks[j])?.let(sets::add)
    }
    sets.sortBy { it.doubt }
    return sets.take(MOST_SETS)
  }

  /** The set with `first` as the mark at the top left, or null when no code lies like that. */
  private fun corners(first: Spot, one: Spot, two: Spot): Corners? {
    val small = minOf(first.square, one.square, two.square); val large = maxOf(first.square, one.square, two.square)
    if (large > 1.9 * small) return null
    val x1 = one.x - first.x; val y1 = one.y - first.y; val x2 = two.x - first.x; val y2 = two.y - first.y
    val l1 = hypot(x1, y1); val l2 = hypot(x2, y2)
    val square = (first.square + one.square + two.square) / 3
    if (minOf(l1, l2) < 10 * small || maxOf(l1, l2) > 190 * large || maxOf(l1, l2) > 2.2 * minOf(l1, l2)) return null
    val slope = abs(x1 * x2 + y1 * y2) / (l1 * l2)
    if (slope > 0.75) return null
    val doubt = (large - small) / square + abs(l1 - l2) / maxOf(l1, l2) + slope + 1 - minOf(first.clear, one.clear, two.clear) / maxOf(first.clear, one.clear, two.clear)
    return if (x1 * y2 - y1 * x2 > 0) Corners(first, one, two, doubt) else Corners(first, two, one, doubt)
  }

  /** How many squares the code has on a side, and where they lie; null when the marks belong to no code. */
  fun grid(picture: Grey, corners: Corners, lightInk: Boolean): Pair<Int, Grid>? {
    val a = corners.topLeft; val b = corners.topRight; val c = corners.bottomLeft
    val lx = hypot(b.x - a.x, b.y - a.y); val ly = hypot(c.x - a.x, c.y - a.y)
    val ux = (b.x - a.x) / lx; val uy = (b.y - a.y) / lx; val vx = (c.x - a.x) / ly; val vy = (c.y - a.y) / ly
    // The width of a square, along each side and at each of the marks.
    val ax = square(picture, a, ux, uy, lightInk); val bx = square(picture, b, ux, uy, lightInk)
    val ay = square(picture, a, vx, vy, lightInk); val cy = square(picture, c, vx, vy, lightInk)
    val by = square(picture, b, vx, vy, lightInk); val cx = square(picture, c, ux, uy, lightInk)
    val guess = (lx / sqrt(ax * bx) + ly / sqrt(ay * cy)) / 2 + 7
    val nearest = ((guess - 17) / 4).roundToInt()
    val spread = maxOf(1, (guess * 0.12 / 4).roundToInt())
    // The row and the column of alternating squares run three squares beside the middles of the marks.
    val top = Timing(picture, a.x + 3 * ay * vx, a.y + 3 * ay * vy, b.x + 3 * by * vx, b.y + 3 * by * vy, minOf(ax, bx), lightInk)
    val left = Timing(picture, a.x + 3 * ax * ux, a.y + 3 * ax * uy, c.x + 3 * cx * ux, c.y + 3 * cx * uy, minOf(ay, cy), lightInk)
    var best = LEAST_TIMING; var size = 0; var shrinkX = 0.0; var shrinkY = 0.0
    for (version in maxOf(1, nearest - spread)..minOf(40, nearest + spread)) {
      val n = 17 + 4 * version
      val h = top.match(n); val v = left.match(n)
      if ((h.first + v.first) / 2 > best) { best = (h.first + v.first) / 2; size = n; shrinkX = h.second; shrinkY = v.second }
    }
    if (size == 0) return null
    return size to Grid.fromCorners(size, a, b, c, shrinkX, shrinkY)
  }

  /** The width of a square of a mark along a direction: its edges lie three and a half squares from the middle. */
  private fun square(picture: Grey, mark: Spot, dx: Double, dy: Double, lightInk: Boolean): Double {
    val there = edge(picture, mark, dx, dy, lightInk); val back = edge(picture, mark, -dx, -dy, lightInk)
    val measured = (there + back) / 7
    return if (there > 0 && back > 0 && measured in mark.square * 0.5..mark.square * 1.6) measured else mark.square
  }

  private fun edge(picture: Grey, mark: Spot, dx: Double, dy: Double, lightInk: Boolean): Double {
    val middle = picture.middle(mark.x, mark.y)
    return if (middle < 0) -1.0 else picture.edge(mark.x, mark.y, dx, dy, mark.square * 6, middle, lightInk)
  }

  /** Squares with a middle mark of their own, in larger codes: the places of the middles. */
  fun smallMarks(size: Int): List<Pair<Int, Int>> {
    val at = Version.getProvisionalVersionForDimension(size).alignmentPatternCenters
    val last = at.size - 1
    val all = ArrayList<Pair<Int, Int>>()
    for (i in at.indices) for (j in at.indices) {
      if ((i == 0 && j == 0) || (i == 0 && j == last) || (i == last && j == 0)) continue
      all.add(at[i] to at[j])
    }
    return all
  }
}

/** The line of alternating squares between two marks, and how well it fits a code of a given size. */
private class Timing(picture: Grey, x0: Double, y0: Double, x1: Double, y1: Double, square: Double, lightInk: Boolean) {
  private val length = hypot(x1 - x0, y1 - y0)
  private val steps = (length / square * 5).toInt().coerceIn(40, 1200)
  /** 1 where the line is ink, -1 where it is paper, 0 between, along the way from mark to mark. */
  private val line = DoubleArray(steps + 1)

  init {
    val nx = -(y1 - y0) / length * square * 0.22; val ny = (x1 - x0) / length * square * 0.22
    val raw = DoubleArray(steps + 1) { i ->
      val t = i.toDouble() / steps
      val x = x0 + (x1 - x0) * t; val y = y0 + (y1 - y0) * t
      picture.at(x - nx, y - ny) + picture.at(x, y) + picture.at(x + nx, y + ny)
    }
    // Compared with the light around it: two squares to each side.
    val reach = 10
    val sums = DoubleArray(steps + 2)
    for (i in 0..steps) sums[i + 1] = sums[i] + raw[i]
    var power = 0.0
    for (i in 0..steps) {
      val from = maxOf(0, i - reach); val to = minOf(steps, i + reach)
      line[i] = (raw[i] - (sums[to + 1] - sums[from]) / (to - from + 1)) * (if (lightInk) 1 else -1)
      power += abs(line[i])
    }
    val mean = (power / (steps + 1)).coerceAtLeast(1.0)
    for (i in 0..steps) line[i] = (line[i] / mean).coerceIn(-1.0, 1.0)
  }

  /** How well a code with `size` squares on a side fits (1 is perfectly), and how much its squares shrink on the way. */
  fun match(size: Int): Pair<Double, Double> {
    val span = size - 7
    var best = -1.0; var shrink = 0.0
    val step = 2.0 / span
    var g = -0.5
    while (g <= 0.6) {
      val fit = fit(span, g, 0)
      if (fit > best) { best = fit; shrink = g }
      g += step
    }
    if (best < LEAST_TIMING / 2) return best to shrink
    best = fit(span, shrink, 1)
    for (fine in doubleArrayOf(0.5, 0.25, 0.12)) {
      val near = shrink
      for (side in intArrayOf(-1, 1)) {
        val fit = fit(span, near + side * fine * step, 1)
        if (fit > best) { best = fit; shrink = near + side * fine * step }
      }
    }
    return best to shrink
  }

  private fun fit(span: Int, g: Double, beside: Int): Double {
    // From the light square beside the first mark to the one beside the last. Ink where the number is odd,
    // counted from the middle of the mark: 4 is paper, 5 is ink.
    var sum = 0.0
    for (square in 4..span - 4) {
      val sign = if (square and 1 == 1) 1 else -1
      for (part in -beside..beside) {
        val w = (square + part * 0.25) / span
        val t = w * (1 + g) / (1 + g * w)
        sum += sign * line[(t * steps + 0.5).toInt().coerceIn(0, steps)]
      }
    }
    return sum / ((2 * beside + 1) * (span - 7))
  }
}

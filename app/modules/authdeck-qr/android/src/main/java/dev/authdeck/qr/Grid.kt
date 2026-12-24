package dev.authdeck.qr

import kotlin.math.abs

/**
 * Where the squares of a code lie in the picture: the map from places in the code (in squares, 0,0 is
 * its corner) to pixels. It bends the way a flat code does when the camera looks at it from the side.
 */
internal class Grid(private val m: DoubleArray) {
  fun x(u: Double, v: Double) = (m[0] * u + m[1] * v + m[2]) / (m[6] * u + m[7] * v + 1)
  fun y(u: Double, v: Double) = (m[3] * u + m[4] * v + m[5]) / (m[6] * u + m[7] * v + 1)

  companion object {
    /** From the middles of the three corner marks and how the squares shrink along both sides (0 is not at all). */
    fun fromCorners(size: Int, topLeft: Spot, topRight: Spot, bottomLeft: Spot, shrinkX: Double, shrinkY: Double): Grid {
      val span = size - 7.0
      val p = shrinkX / span; val q = shrinkY / span
      val ax = (topRight.x * (1 + shrinkX) - topLeft.x) / span; val ay = (topRight.y * (1 + shrinkX) - topLeft.y) / span
      val bx = (bottomLeft.x * (1 + shrinkY) - topLeft.x) / span; val by = (bottomLeft.y * (1 + shrinkY) - topLeft.y) / span
      // So far measured from the middle of the first mark; now from the corner of the code.
      val o = 1 - 3.5 * (p + q)
      return Grid(doubleArrayOf(ax / o, bx / o, (topLeft.x - 3.5 * (ax + bx)) / o, ay / o, by / o, (topLeft.y - 3.5 * (ay + by)) / o, p / o, q / o))
    }

    /** The map that fits these places best: `points` holds u, v, x, y and a weight for each. Null when they do not say enough. */
    fun fit(points: List<DoubleArray>, size: Int): Grid? {
      if (points.size < 4) return null
      // Numbers around 1 keep the sums exact enough.
      val s = 1.0 / size
      val mx = points.sumOf { it[2] } / points.size; val my = points.sumOf { it[3] } / points.size
      val reach = points.maxOf { maxOf(abs(it[2] - mx), abs(it[3] - my)) }.coerceAtLeast(1.0)
      val a = Array(8) { DoubleArray(9) }
      val row = DoubleArray(9)
      fun add(weight: Double) { for (i in 0 until 8) for (j in i until 9) a[i][j] += weight * row[i] * row[j] }
      for (p in points) {
        val u = p[0] * s; val v = p[1] * s; val x = (p[2] - mx) / reach; val y = (p[3] - my) / reach
        row[0] = u; row[1] = v; row[2] = 1.0; row[3] = 0.0; row[4] = 0.0; row[5] = 0.0; row[6] = -x * u; row[7] = -x * v; row[8] = x
        add(p[4])
        row[0] = 0.0; row[1] = 0.0; row[2] = 0.0; row[3] = u; row[4] = v; row[5] = 1.0; row[6] = -y * u; row[7] = -y * v; row[8] = y
        add(p[4])
      }
      for (i in 0 until 8) for (j in 0 until i) a[i][j] = a[j][i]
      for (c in 0 until 8) {
        var best = c
        for (r in c + 1 until 8) if (abs(a[r][c]) > abs(a[best][c])) best = r
        if (abs(a[best][c]) < 1e-12) return null
        val t = a[best]; a[best] = a[c]; a[c] = t
        for (r in 0 until 8) if (r != c) {
          val f = a[r][c] / a[c][c]
          for (k in c until 9) a[r][k] -= f * a[c][k]
        }
      }
      val h = DoubleArray(8) { a[it][8] / a[it][it] }
      val g = h[6] * s; val k = h[7] * s
      return Grid(doubleArrayOf(
        h[0] * s * reach + mx * g, h[1] * s * reach + mx * k, h[2] * reach + mx,
        h[3] * s * reach + my * g, h[4] * s * reach + my * k, h[5] * reach + my,
        g, k,
      ))
    }
  }
}

/** A corner mark found in the picture: its middle, the width of one square, and how much it stands out. */
internal class Spot(val x: Double, val y: Double, val square: Double, val clear: Double)

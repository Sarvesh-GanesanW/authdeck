package dev.authdeck.drawing

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.Choreographer
import android.view.View
import expo.modules.core.interfaces.DoNotStrip

/** While a code stands the ring goes on in steps of this length, each too small to be seen as one. */
private const val STEP_MS = 250L
/** Out of sight it only keeps up, so that it is right when its page comes in. */
private const val SECOND_MS = 1000L
/** When its turn comes later than this the phone is busy, and the rings go once a second for a while. */
private const val BUSY_MS = 60L
/** How long the ring takes to fill for the next code. */
private const val FILL_MS = 320L
/** Its radius, as a share of its size. */
private const val RADIUS = 7f / 16f

/**
 * A thin ring that is full at first and empties clockwise from the top. It goes by the phone's clock.
 * Expo looks its constructor up by name, so the shrinker of a release build has to leave it in.
 */
class RingView @DoNotStrip constructor(context: Context) : View(context) {
  /** How long a code is valid, in ms. */
  var period = 30_000L
    set(value) {
      field = value
      move(System.currentTimeMillis())
    }
  var line = 0f
    set(value) {
      field = value
      invalidate()
    }
  var color = 0
    set(value) {
      field = value
      invalidate()
    }
  var track = 0
    set(value) {
      field = value
      invalidate()
    }
  /** Less motion: a step a second, and full again at once. */
  var still = false

  private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
  private val around = RectF()
  private val seen = Rect()
  /** The share of its time the code has used, 0 to 1, as it is drawn. */
  private var used = 0f

  override fun onDraw(canvas: Canvas) {
    val radius = minOf(width, height) * RADIUS
    val x = width / 2f
    val y = height / 2f
    paint.strokeWidth = line
    paint.color = track
    canvas.drawCircle(x, y, radius, paint)
    around.set(x - radius, y - radius, x + radius, y + radius)
    paint.color = color
    canvas.drawArc(around, -90 + 360 * used, 360 * (1 - used), false, paint)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    move(System.currentTimeMillis())
    Clock.add(this)
  }

  override fun onDetachedFromWindow() {
    Clock.remove(this)
    super.onDetachedFromWindow()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    if (visibility == VISIBLE) Clock.wake()
  }

  /** Goes on to where it belongs at this moment. Answers in how many ms there is more to do; null while the app isn't in front. `busy`: the phone has better things to do. */
  internal fun move(now: Long, busy: Boolean = false): Long? {
    if (windowVisibility != VISIBLE) return null
    val into = now % period
    val glides = !still && isSeen()
    if (glides && into < FILL_MS) {
      val rest = 1 - into.toFloat() / FILL_MS
      show(maxOf(into.toFloat() / period, rest * rest * rest))
      return 0
    }
    val step = if (glides) STEP_MS else SECOND_MS
    show((into - into % step).toFloat() / period)
    val rest = if (busy) SECOND_MS else step
    return rest - into % rest
  }

  private fun show(share: Float) {
    if (share == used) return
    used = share
    invalidate()
  }

  /** In the window, and no page above it is faded out. */
  private fun isSeen(): Boolean {
    if (!getGlobalVisibleRect(seen)) return false
    var above = parent
    while (above is View) {
      if (above.alpha == 0f) return false
      above = above.parent
    }
    return true
  }
}

/** Moves all rings in the same picture. It rests while there are none, and while the app isn't in front. */
private object Clock {
  private val rings = ArrayList<RingView>()
  private val main = Handler(Looper.getMainLooper())
  private val later = Runnable { move(SystemClock.uptimeMillis() - due > BUSY_MS) }
  private val next = Choreographer.FrameCallback { move(false) }
  /** When `later` should run. */
  private var due = 0L

  fun add(ring: RingView) {
    rings.add(ring)
    wake()
  }

  fun remove(ring: RingView) {
    rings.remove(ring)
  }

  fun wake() = after(0)

  private fun move(busy: Boolean) {
    val now = System.currentTimeMillis()
    val wait = rings.mapNotNull { it.move(now, busy) }.minOrNull() ?: return
    Choreographer.getInstance().removeFrameCallback(next)
    if (wait > 0L) return after(wait)
    main.removeCallbacks(later)
    Choreographer.getInstance().postFrameCallback(next)
  }

  private fun after(ms: Long) {
    main.removeCallbacks(later)
    due = SystemClock.uptimeMillis() + ms
    main.postDelayed(later, ms)
  }
}

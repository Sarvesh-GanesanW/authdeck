package dev.authdeck.drawing

import android.view.View
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** Signs, the paper with dots and the ring of a code. The contract is in modules/authdeck-drawing/index.ts. */
class AuthdeckDrawingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AuthdeckDrawing")

    View(SignView::class) {
      Name("Sign")
      Prop("outline") { view: SignView, outline: String -> view.outline = outline }
      Prop("pen") { view: SignView, pen: Float -> view.pen = pen }
      Prop("color") { view: SignView, color: Int -> view.color = color }
    }

    View(DotsView::class) {
      Name("Dots")
      Prop("step") { view: DotsView, dp: Float -> view.step = view.pixels(dp) }
      Prop("radius") { view: DotsView, dp: Float -> view.radius = view.pixels(dp) }
      Prop("color") { view: DotsView, color: Int -> view.color = color }
    }

    View(RingView::class) {
      Name("Ring")
      Prop("period") { view: RingView, seconds: Int -> view.period = maxOf(1, seconds) * 1000L }
      Prop("line") { view: RingView, dp: Float -> view.line = view.pixels(dp) }
      Prop("color") { view: RingView, color: Int -> view.color = color }
      Prop("track") { view: RingView, color: Int -> view.track = color }
      Prop("still") { view: RingView, still: Boolean -> view.still = still }
    }
  }
}

private fun View.pixels(dp: Float) = dp * resources.displayMetrics.density

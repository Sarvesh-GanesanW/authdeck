package dev.authdeck.start

import android.content.Context
import android.os.Build
import android.view.View
import expo.modules.core.interfaces.DoNotStrip
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.splashscreen.SplashScreenManager

/** Offers the view that says when the start picture may go. The contract is in modules/authdeck-start/index.ts. */
class AuthdeckStartModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AuthdeckStart")

    View(FirstPageView::class) {
      Prop("fade") { view: FirstPageView, ms: Int -> view.fade = ms.toLong() }
    }
  }
}

/** Draws nothing. It comes into the window together with everything else on the first page. */
class FirstPageView @DoNotStrip constructor(context: Context) : View(context) {
  /** How long the picture takes to fade, in ms. */
  var fade = 0L

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) StartPicture.leave(fade) else SplashScreenManager.hide()
  }
}

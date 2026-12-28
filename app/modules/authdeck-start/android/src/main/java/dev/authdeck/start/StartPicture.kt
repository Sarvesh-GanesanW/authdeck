package dev.authdeck.start

import android.annotation.SuppressLint
import android.annotation.TargetApi
import android.app.Activity
import android.content.res.Configuration
import android.os.Build
import android.view.WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS
import android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
import android.view.animation.AccelerateInterpolator
import android.window.SplashScreenView
import expo.modules.splashscreen.SplashScreenManager

/**
 * The picture Android 12 and newer show while the app starts.
 *
 * The system takes it away as soon as the window of the app is drawn for the first time, and
 * expo-splash-screen puts that off until there is something to see. Then everything comes at once, which a
 * slow phone can't do in time: the page is seen, and a copy of the picture comes back over it for a moment.
 *
 * So the empty window is drawn right away here, and the picture moves over into it, in the same place. The
 * first page is drawn under it, and only then the picture goes. On older phones the package does it alone.
 */
@TargetApi(Build.VERSION_CODES.S)
internal object StartPicture {
  // The picture belongs to the window it lies in, and is let go of when it leaves.
  @SuppressLint("StaticFieldLeak")
  private var picture: SplashScreenView? = null
  /** How long it takes to fade, in ms. Below zero while the first page isn't there. */
  private var fade = -1L

  fun hold(activity: Activity) {
    // Android may close the window while the program goes on, and make another one later. That one begins anew.
    picture = null
    fade = -1L
    val window = activity.window
    // Should a phone be too slow even for that, the same colour lies below it, and no white.
    @SuppressLint("DiscouragedApi")
    val paper = activity.resources.getIdentifier("splashscreen_background", "color", activity.packageName)
    if (paper != 0) window.decorView.setBackgroundColor(activity.getColor(paper))
    // The clock and the battery at the top stay as they are until the page says how it wants them.
    val dark = activity.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val darkSigns = APPEARANCE_LIGHT_STATUS_BARS or APPEARANCE_LIGHT_NAVIGATION_BARS
    window.insetsController?.setSystemBarsAppearance(if (dark) 0 else darkSigns, darkSigns)
    activity.splashScreen.setOnExitAnimationListener { view ->
      picture = view
      if (fade >= 0) leave(fade)
    }
    SplashScreenManager.hide()
  }

  /**
   * The first page stands. Without fading the picture goes at once, and the next frame is the page. Otherwise the
   * page is drawn below the picture before that fades. What lies below something that covers everything is not
   * painted at all, and would all have to be in the first moment of the fading: one part in a hundred is enough
   * for both to be painted before.
   */
  fun leave(ms: Long) {
    fade = ms
    val view = picture ?: return
    picture = null
    if (ms == 0L) {
      view.remove()
      return
    }
    view.viewTreeObserver.registerFrameCommitCallback {
      view.animate().alpha(0f).setDuration(ms).setInterpolator(AccelerateInterpolator()).withEndAction { view.remove() }.start()
    }
    view.alpha = 0.99f
  }
}

package dev.authdeck.start

import android.app.Activity
import android.content.Context
import android.os.Build
import android.os.Bundle
import expo.modules.core.interfaces.Package
import expo.modules.core.interfaces.ReactActivityLifecycleListener
import expo.modules.splashscreen.SplashScreenManager

/** Hears when the window of the app is made. From then on the start picture stays until the first page is there. */
class AuthdeckStartPackage : Package {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(object : ReactActivityLifecycleListener {
      override fun onCreate(activity: Activity, savedInstanceState: Bundle?) {
        // It would go by itself with the first view, and that is still an empty page.
        SplashScreenManager.preventAutoHideCalled = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) StartPicture.hold(activity)
      }
    })
}

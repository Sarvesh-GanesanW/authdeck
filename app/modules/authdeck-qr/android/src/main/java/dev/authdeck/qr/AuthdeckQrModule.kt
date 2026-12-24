package dev.authdeck.qr

import android.Manifest
import expo.modules.interfaces.permissions.Permissions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/** The camera view that reads QR codes, and the permission it needs. The contract is in modules/authdeck-qr/index.ts. */
class AuthdeckQrModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("AuthdeckQr")

    AsyncFunction("getPermission") { promise: Promise ->
      Permissions.getPermissionsWithPermissionsManager(permissions, promise, Manifest.permission.CAMERA)
    }

    AsyncFunction("requestPermission") { promise: Promise ->
      Permissions.askForPermissionsWithPermissionsManager(permissions, promise, Manifest.permission.CAMERA)
    }

    View(AuthdeckQrView::class) {
      Events("onCode", "onCamera")

      Prop("reading") { view: AuthdeckQrView, reading: Boolean ->
        view.reading = reading
      }

      OnViewDestroys { view: AuthdeckQrView ->
        view.leave()
      }
    }
  }

  private val permissions: Permissions
    get() = appContext.permissions ?: throw Exceptions.PermissionsModuleNotFound()
}

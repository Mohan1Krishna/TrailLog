const fs = require("fs");
const path = require("path");
const { withDangerousMod, withMainApplication } = require("@expo/config-plugins");

const ROUTE_KT = `package com.traillog.app

import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.net.InetAddress
import okhttp3.Dns

object ToxiproxyRoute {
  const val RAILWAY_HOST = "traillog-server-production.up.railway.app"
  const val EMULATOR_HOST = "10.0.2.2"
  @Volatile var enabled: Boolean = false
}

object ToxiproxyDns : Dns {
  override fun lookup(hostname: String): List<InetAddress> {
    if (ToxiproxyRoute.enabled && hostname.equals(ToxiproxyRoute.RAILWAY_HOST, ignoreCase = true)) {
      return listOf(InetAddress.getByName(ToxiproxyRoute.EMULATOR_HOST))
    }
    return Dns.SYSTEM.lookup(hostname)
  }
}

class ToxiproxyRouteModule(reactContext: ReactApplicationContext) :
  ReactContextBaseJavaModule(reactContext) {
  override fun getName(): String = "ToxiproxyRoute"

  @ReactMethod
  fun setEnabled(enabled: Boolean) {
    ToxiproxyRoute.enabled = enabled
  }
}
`;

const PACKAGE_KT = `package com.traillog.app

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class ToxiproxyRoutePackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
    return listOf(ToxiproxyRouteModule(reactContext))
  }

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
    return emptyList()
  }
}
`;

function withToxiproxyRoute(config) {
  config = withDangerousMod(config, [
    "android",
    async (mod) => {
      const dir = path.join(
        mod.modRequest.platformProjectRoot,
        "app/src/main/java/com/traillog/app"
      );
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "ToxiproxyRoute.kt"), ROUTE_KT);
      fs.writeFileSync(path.join(dir, "ToxiproxyRoutePackage.kt"), PACKAGE_KT);
      return mod;
    },
  ]);

  config = withMainApplication(config, (mod) => {
    let contents = mod.modResults.contents;
    if (!contents.includes("OkHttpClientProvider.setOkHttpClientFactory")) {
      if (!contents.includes("import com.facebook.react.modules.network.OkHttpClientProvider")) {
        contents = contents.replace(
          "import com.facebook.react.ReactApplication",
          "import com.facebook.react.ReactApplication\nimport com.facebook.react.modules.network.OkHttpClientFactory\nimport com.facebook.react.modules.network.OkHttpClientProvider"
        );
      }
      contents = contents.replace(
        "PackageList(this).packages.apply {\n          // Packages that cannot be autolinked yet can be added manually here, for example:\n          // add(MyReactNativePackage())\n        }",
        "PackageList(this).packages.apply {\n          add(ToxiproxyRoutePackage())\n        }"
      );
      contents = contents.replace(
        "super.onCreate()\n",
        `super.onCreate()
    OkHttpClientProvider.setOkHttpClientFactory(object : OkHttpClientFactory {
      override fun createNewNetworkModuleClient() =
        OkHttpClientProvider.createClientBuilder(this@MainApplication)
          .dns(ToxiproxyDns)
          .build()
    })
`
      );
    }
    mod.modResults.contents = contents;
    return mod;
  });

  return config;
}

module.exports = withToxiproxyRoute;

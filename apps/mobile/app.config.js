const apiUrl =
  process.env.EXPO_PUBLIC_API_URL ||
  "https://traillog-server-production.up.railway.app";

export default {
  expo: {
    name: "TrailLog",
    slug: "traillog",
    version: "0.1.0",
    orientation: "portrait",
    icon: "./assets/icon.png",
    userInterfaceStyle: "light",
    scheme: "traillog",
    extra: {
      apiUrl,
    },
    ios: {
      supportsTablet: true,
    },
    android: {
      package: "com.traillog.app",
      usesCleartextTraffic: true,
      adaptiveIcon: {
        backgroundColor: "#1F4D3A",
        foregroundImage: "./assets/android-icon-foreground.png",
        backgroundImage: "./assets/android-icon-background.png",
        monochromeImage: "./assets/android-icon-monochrome.png",
      },
      permissions: [
        "CAMERA",
        "READ_MEDIA_IMAGES",
        "READ_EXTERNAL_STORAGE",
        "INTERNET",
        "ACCESS_NETWORK_STATE",
      ],
    },
    plugins: [
      "./plugins/withToxiproxyRoute",
      "expo-sqlite",
      [
        "expo-camera",
        {
          cameraPermission: "TrailLog needs the camera to photograph trail stops.",
        },
      ],
      [
        "expo-image-picker",
        {
          photosPermission: "TrailLog needs photo access so you can queue existing pictures.",
          cameraPermission: "TrailLog needs the camera to photograph trail stops.",
        },
      ],
      [
        "expo-build-properties",
        {
          android: {
            minSdkVersion: 26,
            compileSdkVersion: 37,
            targetSdkVersion: 36,
            buildToolsVersion: "37.0.0",
          },
        },
      ],
    ],
  },
};

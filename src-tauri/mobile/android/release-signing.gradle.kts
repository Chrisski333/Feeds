// Release signing for the Android app.
//
// The Android project under src-tauri/gen/android is generated in CI by
// `tauri android init`; the workflow appends this file to its
// app/build.gradle.kts. The keystore and its passwords come from environment
// variables set by the workflow (from repository secrets, or a throw-away key
// when none are configured), so no secret ever lives in the repository.
//
// Android only installs an update over an existing installation when both are
// signed with the same key – keep the release keystore safe.
android {
    signingConfigs {
        create("release") {
            storeFile = file(System.getenv("AMF_KEYSTORE") ?: error("AMF_KEYSTORE is not set"))
            storePassword = System.getenv("AMF_KEYSTORE_PASSWORD")
            keyAlias = System.getenv("AMF_KEY_ALIAS")
            keyPassword = System.getenv("AMF_KEY_PASSWORD")
        }
    }
    buildTypes.getByName("release").signingConfig = signingConfigs.getByName("release")
}

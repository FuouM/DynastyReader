import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
}

val repo = rootDir.resolve("../..")
val appVersion = (JsonSlurper().parse(repo.resolve("package.json")) as Map<*, *>)["version"] as String
val library = file("src/main/jniLibs/arm64-v8a/libdynasty_reader.so")
val icons = layout.buildDirectory.dir("icons")

android {
    namespace = "com.dynasty_scans_reader"
    compileSdk = 35
    defaultConfig {
        // The id, and the signing key below, have to match the Tauri build to update it in place.
        applicationId = "com.dynasty_scans_reader"
        // Blood builds for 64-bit ARM on Android 9 and later.
        minSdk = 28
        targetSdk = 35
        ndk { abiFilters += "arm64-v8a" }
        versionName = appVersion
        // Tauri's numbering, so a build of a newer version always counts as newer.
        versionCode = appVersion.split(".").take(3).map { it.toInt() }.let { (major, minor, patch) -> major * 1000000 + minor * 1000 + patch }
    }
    val key = System.getenv("TAURI_STORE_FILE").orEmpty()
    signingConfigs {
        if (key.isNotEmpty()) create("release") {
            storeFile = listOf(file(key), repo.resolve(key)).firstOrNull { it.exists() } ?: throw GradleException("No keystore at $key")
            storePassword = System.getenv("TAURI_STORE_PASSWORD")
            keyAlias = System.getenv("TAURI_KEY_ALIAS")
            keyPassword = System.getenv("TAURI_KEY_PASSWORD") ?: System.getenv("TAURI_STORE_PASSWORD")
        }
    }
    buildTypes {
        // Without a key the release APK is left unsigned, and Android will not install it.
        release { signingConfig = signingConfigs.findByName("release") }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    sourceSets["main"].res.srcDir(icons)
}

val copyIcons by tasks.registering(Sync::class) {
    from(repo.resolve("src-tauri/icons/android")) { include("mipmap-*/**", "values/ic_launcher_background.xml") }
    into(icons)
}

tasks.named("preBuild") {
    dependsOn(copyIcons)
    doFirst {
        if (!library.exists()) throw GradleException("Build the Blood library first: blood build app --emit cdylib --target android-arm64 -o $library")
    }
}

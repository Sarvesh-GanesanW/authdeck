plugins {
    kotlin("jvm") version "2.2.21"
    application
}

repositories { mavenCentral() }

dependencies {
    // The same OkHttp major the Android module will use.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Android ships org.json; the JVM needs it as a library.
    implementation("org.json:json:20240303")
}

kotlin { jvmToolchain(21) }

application { mainClass.set("dev.authdeck.ftspike.MainKt") }

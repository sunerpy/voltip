// Maven Central through Google's mirror of it, for every build on a CI runner: the settings, the
// builds they include (@react-native/gradle-plugin) and every project. prepare-gradle.sh copies
// this file into GRADLE_USER_HOME/init.d, where Gradle reads it by itself (step 4 there says why).
// Each hook carries its own copy of the two addresses: Gradle isolates a beforeProject action, and
// one that refers to anything of this script fails the build.
beforeSettings {
    val central = "https://repo.maven.apache.org/maven2"
    val mirror = "https://maven-central.storage-download.googleapis.com/maven2/"
    for (handler in listOf(pluginManagement.repositories, dependencyResolutionManagement.repositories)) {
        handler.withType(MavenArtifactRepository::class.java).configureEach {
            if (url.toString().trimEnd('/') == central) setUrl(mirror)
        }
    }
}

gradle.lifecycle.beforeProject {
    val central = "https://repo.maven.apache.org/maven2"
    val mirror = "https://maven-central.storage-download.googleapis.com/maven2/"
    for (handler in listOf(buildscript.repositories, repositories)) {
        handler.withType(MavenArtifactRepository::class.java).configureEach {
            if (url.toString().trimEnd('/') == central) setUrl(mirror)
        }
    }
}

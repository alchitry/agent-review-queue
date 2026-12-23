import org.jetbrains.intellij.platform.gradle.TestFrameworkType

plugins {
    id("java")
    id("org.jetbrains.kotlin.jvm") version "2.2.21"
    id("org.jetbrains.intellij.platform") version "2.20.1"
}

group = providers.gradleProperty("pluginGroup").get()
version = providers.gradleProperty("pluginVersion").get()

kotlin {
    jvmToolchain(21)
}

repositories {
    mavenCentral()
    intellijPlatform {
        defaultRepositories()
    }
}

dependencies {
    intellijPlatform {
        rustRover(providers.gradleProperty("platformVersion"))
        bundledPlugin("Git4Idea")
        testFramework(TestFrameworkType.Platform)
    }

    testImplementation("junit:junit:4.13.2")
}

intellijPlatform {
    pluginConfiguration {
        id = "com.alchitry.agentreview"
        name = providers.gradleProperty("pluginName")
        version = providers.gradleProperty("pluginVersion")
        description = """
            Review work from remote AI coding agents directly in RustRover (and other JetBrains IDEs)
            without cluttering GitHub with draft PRs, branch sprawl, or unnecessary CI runs.
            <br/><br/>
            Features:
            <ul>
              <li>Syncs custom Git review refs (<code>refs/review/ready/*</code>, <code>wip/*</code>, <code>rework/*</code>) automatically</li>
              <li>Native side-by-side diff preview before checking out any code</li>
              <li>Persistent Git worktree checkout so your primary workspace and Cargo build cache stay untouched</li>
              <li>Built-in command runner (e.g. <code>cargo test</code>) and build-script change warnings</li>
              <li>One-click promote to branch, request rework, push local fixes back, or discard</li>
            </ul>
        """.trimIndent()

        vendor {
            name = "Alchitry"
            url = "https://github.com/alchitry/agent-review-queue"
        }

        ideaVersion {
            sinceBuild = providers.gradleProperty("pluginSinceBuild")
            untilBuild = provider { null }
        }
    }

    buildSearchableOptions = false
}

tasks {
    test {
        useJUnit()
    }
}

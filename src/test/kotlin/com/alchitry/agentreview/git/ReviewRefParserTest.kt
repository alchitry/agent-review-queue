package com.alchitry.agentreview.git

import com.alchitry.agentreview.model.FileChangeStatus
import com.alchitry.agentreview.model.ReviewState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ReviewRefParserTest {

    @Test
    fun `normalizes prefix and computes tracking refspec`() {
        assertEquals("refs/review/", ReviewRefParser.normalizePrefix("refs/review"))
        assertEquals("refs/review/", ReviewRefParser.normalizePrefix("review/"))
        assertEquals("refs/review/", ReviewRefParser.normalizePrefix("  "))
        assertEquals("refs/remotes/review/", ReviewRefParser.localTrackingPrefix("refs/review/"))
        assertEquals("+refs/review/*:refs/remotes/review/*", ReviewRefParser.fetchRefspec("refs/review/"))
    }

    @Test
    fun `parses for-each-ref records across states and nested slugs`() {
        val f = ReviewRefParser.FIELD_SEP
        val r = ReviewRefParser.RECORD_SEP
        val body1 = """
            Replaced blocking reconnect loop with exponential backoff.

            Agent: worker-2
            Checks-Passed: cargo test --workspace
            Manual-Test: Unplug device mid-transfer and confirm recovery
        """.trimIndent()

        val output = buildString {
            append(
                listOf(
                    "refs/remotes/review/ready/usb/reconnect-fix",
                    "abcdef1234567890abcdef1234567890abcdef12",
                    "abcdef1",
                    "Agent Bot",
                    "1766490000",
                    "10 minutes ago",
                    "Fix USB reconnect hang",
                    body1,
                ).joinToString(f),
            )
            append(r)
            append('\n')
            append(
                listOf(
                    "refs/remotes/review/wip/parser-cleanup",
                    "1111111222222233333334444444555555566666",
                    "1111111",
                    "Agent Bot",
                    "1766480000",
                    "3 hours ago",
                    "WIP: simplify lexer",
                    "",
                ).joinToString(f),
            )
            append(r)
            append('\n')
            append(
                listOf(
                    "refs/remotes/review/rework/tab-drag",
                    "9999999888888877777776666666555555544444",
                    "9999999",
                    "Alice",
                    "1766470000",
                    "5 hours ago",
                    "Address drag threshold feedback",
                    "Just a plain body without trailers.",
                ).joinToString(f),
            )
            append(r)
        }

        val refs = ReviewRefParser.parseForEachRefOutput(output, "refs/review/")
        assertEquals(3, refs.size)

        val first = refs[0]
        assertEquals(ReviewState.READY, first.state)
        assertEquals("usb/reconnect-fix", first.slug)
        assertEquals("refs/review/ready/usb/reconnect-fix", first.remoteRefName)
        assertEquals("worker-2", first.agentName)
        assertEquals("cargo test --workspace", first.checksPassed)
        assertEquals("Unplug device mid-transfer and confirm recovery", first.manualTest)

        val second = refs[1]
        assertEquals(ReviewState.WIP, second.state)
        assertEquals("parser-cleanup", second.slug)
        assertNull(second.checksPassed)

        val third = refs[2]
        assertEquals(ReviewState.REWORK, third.state)
        assertEquals("tab-drag", third.slug)
        assertTrue(third.trailers.isEmpty())
    }

    @Test
    fun `parses continuation lines in git trailers`() {
        val body = """
            Summary paragraph.

            Checks-Passed: cargo clippy --all-targets
              && cargo test
            Manual-Test: Open settings dialog
        """.trimIndent()

        val trailers = ReviewRefParser.parseTrailers(body)
        assertEquals("cargo clippy --all-targets && cargo test", trailers["Checks-Passed"])
        assertEquals("Open settings dialog", trailers["Manual-Test"])
    }

    @Test
    fun `parses git diff name-status including renames and build warnings`() {
        val diffOutput = """
            M	src/main.rs
            A	crates/core/build.rs
            D	old_script.sh
            R095	src/old_name.rs	src/new_name.rs
            M	.cargo/config.toml
        """.trimIndent()

        val files = ReviewRefParser.parseNameStatusOutput(diffOutput)
        assertEquals(5, files.size)

        assertEquals(FileChangeStatus.MODIFIED, files[0].status)
        assertEquals("src/main.rs", files[0].path)
        assertFalse(files[0].isSensitiveBuildFile)

        assertEquals(FileChangeStatus.ADDED, files[1].status)
        assertTrue(files[1].isSensitiveBuildFile)

        assertEquals(FileChangeStatus.DELETED, files[2].status)
        assertTrue(files[2].isSensitiveBuildFile)

        assertEquals(FileChangeStatus.RENAMED, files[3].status)
        assertEquals("src/old_name.rs", files[3].oldPath)
        assertEquals("src/new_name.rs", files[3].path)
        assertEquals("src/old_name.rs → src/new_name.rs", files[3].displayPath)
        assertFalse(files[3].isSensitiveBuildFile)

        assertTrue(files[4].isSensitiveBuildFile)
    }

    @Test
    fun `builds remote ref paths and sanitizes branch names`() {
        assertEquals(
            "refs/review/rework/fix-timeout",
            ReviewRefParser.buildRemoteRefPath("refs/review/", ReviewState.REWORK, "fix-timeout"),
        )
        assertEquals(
            "refs/review/custom-item",
            ReviewRefParser.buildRemoteRefPath("refs/review", ReviewState.OTHER, "/custom-item/"),
        )
        assertEquals("feat/usb-reconnect", ReviewRefParser.suggestBranchName("feat/usb reconnect!!"))
        assertEquals("agent-review", ReviewRefParser.suggestBranchName("///---"))
    }

    @Test
    fun `parses real git for-each-ref output end to end`() {
        val tempDir = java.nio.file.Files.createTempDirectory("agent-review-git-test")
        try {
            fun runGit(vararg args: String): String {
                val proc = ProcessBuilder(listOf("git") + args)
                    .directory(tempDir.toFile())
                    .redirectErrorStream(true)
                    .start()
                val out = proc.inputStream.bufferedReader().readText()
                val exit = proc.waitFor()
                assertEquals("git ${args.joinToString(" ")} failed:\n$out", 0, exit)
                return out
            }

            runGit("init", "-b", "main")
            runGit("config", "user.name", "Test Agent")
            runGit("config", "user.email", "agent@example.com")
            java.nio.file.Files.writeString(tempDir.resolve("README.md"), "hello\n")
            runGit("add", "README.md")
            runGit(
                "commit",
                "-m",
                """
                Add feature X

                Detailed explanation.

                Agent: worker-1
                Checks-Passed: cargo test
                Manual-Test: Open panel and verify list
                """.trimIndent(),
            )
            runGit("update-ref", "refs/remotes/review/ready/feature-x", "HEAD")

            val output = runGit(
                "for-each-ref",
                "--sort=-committerdate",
                "--format=${ReviewRefParser.buildForEachRefFormat()}",
                "refs/remotes/review/",
            )

            val parsed = ReviewRefParser.parseForEachRefOutput(output, "refs/review/")
            assertEquals(1, parsed.size)
            val ref = parsed.single()
            assertEquals(ReviewState.READY, ref.state)
            assertEquals("feature-x", ref.slug)
            assertEquals("Add feature X", ref.subject)
            assertEquals("Test Agent", ref.authorName)
            assertEquals("worker-1", ref.agentName)
            assertEquals("cargo test", ref.checksPassed)
            assertEquals("Open panel and verify list", ref.manualTest)
        } finally {
            tempDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `creates rework commit with commit-tree and parses Rework-Reason trailer`() {
        val tempDir = java.nio.file.Files.createTempDirectory("agent-review-rework-test")
        try {
            fun runGit(vararg args: String): String {
                val proc = ProcessBuilder(listOf("git") + args)
                    .directory(tempDir.toFile())
                    .redirectErrorStream(true)
                    .start()
                val out = proc.inputStream.bufferedReader().readText()
                val exit = proc.waitFor()
                assertEquals("git ${args.joinToString(" ")} failed:\n$out", 0, exit)
                return out
            }

            runGit("init", "-b", "main")
            runGit("config", "user.name", "Reviewer")
            runGit("config", "user.email", "reviewer@example.com")
            java.nio.file.Files.writeString(tempDir.resolve("main.rs"), "fn main() {}\n")
            runGit("add", "main.rs")
            runGit("commit", "-m", "Initial commit")
            val headSha = runGit("rev-parse", "HEAD").trim()
            val treeSha = runGit("rev-parse", "$headSha^{tree}").trim()

            val msg = ReviewRefParser.buildReworkCommitMessage("fix-usb", "Still hangs on unplug.\nAdd a read timeout.")
            val reworkSha = runGit("commit-tree", treeSha, "-p", headSha, "-m", msg).trim()
            runGit("update-ref", "refs/remotes/review/rework/fix-usb", reworkSha)

            val output = runGit(
                "for-each-ref",
                "--format=${ReviewRefParser.buildForEachRefFormat()}",
                "refs/remotes/review/",
            )
            val parsed = ReviewRefParser.parseForEachRefOutput(output, "refs/review/")
            assertEquals(1, parsed.size)
            val ref = parsed.single()
            assertEquals(ReviewState.REWORK, ref.state)
            assertEquals("fix-usb", ref.slug)
            assertEquals("Still hangs on unplug. Add a read timeout.", ref.reworkReason)

            val prompt = ReviewRefParser.buildAgentReworkPrompt("origin", "refs/review/", "fix-usb", "Add a read timeout.")
            assertTrue(prompt.contains("refs/review/rework/fix-usb"))
            assertTrue(prompt.contains("refs/review/ready/fix-usb"))
            assertTrue(prompt.contains("Add a read timeout."))
        } finally {
            tempDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `parses approved refs and formats batch integrator prompt`() {
        val f = ReviewRefParser.FIELD_SEP
        val r = ReviewRefParser.RECORD_SEP
        val output = buildString {
            append(
                listOf(
                    "refs/remotes/review/approved/pin-planner",
                    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                    "aaaaaaa",
                    "Agent 1",
                    "1766500000",
                    "5 minutes ago",
                    "Add visual pin planner",
                    "",
                ).joinToString(f),
            )
            append(r)
            append('\n')
            append(
                listOf(
                    "refs/remotes/review/approved/serial-pro",
                    "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
                    "bbbbbbb",
                    "Agent 2",
                    "1766500100",
                    "2 minutes ago",
                    "Enhance serial terminal",
                    "",
                ).joinToString(f),
            )
            append(r)
        }

        val refs = ReviewRefParser.parseForEachRefOutput(output, "refs/review/")
        assertEquals(2, refs.size)
        assertEquals(ReviewState.APPROVED, refs[0].state)
        assertEquals("pin-planner", refs[0].slug)
        assertTrue(ReviewState.READY.sortOrder < ReviewState.APPROVED.sortOrder)
        assertTrue(ReviewState.APPROVED.sortOrder < ReviewState.REWORK.sortOrder)

        val prompt = ReviewRefParser.buildBatchIntegratorPrompt(
            remoteName = "origin",
            remotePrefix = "refs/review/",
            baseRef = "origin/rust-v2.1.0",
            batchSlug = "batch-1",
            refs = refs,
        )
        assertTrue(prompt.contains("origin/rust-v2.1.0"))
        assertTrue(prompt.contains("refs/review/approved/pin-planner"))
        assertTrue(prompt.contains("refs/review/approved/serial-pro"))
        assertTrue(prompt.contains("HEAD:refs/review/ready/batch-1"))
        assertTrue(prompt.contains("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:refs/review/merged/pin-planner :refs/review/approved/pin-planner"))
        assertTrue(prompt.contains("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:refs/review/merged/serial-pro :refs/review/approved/serial-pro"))
    }

    @Test
    fun `detects merged refs explicitly and via git for-each-ref --merged`() {
        val tempDir = java.nio.file.Files.createTempDirectory("agent-review-merged-test")
        try {
            fun runGit(vararg args: String): String {
                val proc = ProcessBuilder(listOf("git") + args)
                    .directory(tempDir.toFile())
                    .redirectErrorStream(true)
                    .start()
                val out = proc.inputStream.bufferedReader().readText()
                val exit = proc.waitFor()
                assertEquals("git ${args.joinToString(" ")} failed:\n$out", 0, exit)
                return out
            }

            runGit("init", "-b", "main")
            runGit("config", "user.name", "Test Agent")
            runGit("config", "user.email", "agent@example.com")
            java.nio.file.Files.writeString(tempDir.resolve("base.txt"), "base\n")
            runGit("add", "base.txt")
            runGit("commit", "-m", "Base commit")

            // Feature A: committed on a branch, stored as approved/*, then merged into main
            runGit("checkout", "-b", "feat-a")
            java.nio.file.Files.writeString(tempDir.resolve("a.txt"), "feature a\n")
            runGit("add", "a.txt")
            runGit("commit", "-m", "Add feature A")
            val featASha = runGit("rev-parse", "HEAD").trim()
            runGit("update-ref", "refs/remotes/review/approved/feature-a", featASha)

            // Feature B: unmerged ready/* ref
            runGit("checkout", "main")
            runGit("checkout", "-b", "feat-b")
            java.nio.file.Files.writeString(tempDir.resolve("b.txt"), "feature b\n")
            runGit("add", "b.txt")
            runGit("commit", "-m", "Add feature B")
            val featBSha = runGit("rev-parse", "HEAD").trim()
            runGit("update-ref", "refs/remotes/review/ready/feature-b", featBSha)

            // Feature C: explicitly moved to merged/* (e.g. squash-merged)
            runGit("checkout", "main")
            runGit("checkout", "-b", "feat-c")
            java.nio.file.Files.writeString(tempDir.resolve("c.txt"), "feature c\n")
            runGit("add", "c.txt")
            runGit("commit", "-m", "Add feature C")
            val featCSha = runGit("rev-parse", "HEAD").trim()
            runGit("update-ref", "refs/remotes/review/merged/feature-c", featCSha)

            // Merge feature A into main
            runGit("checkout", "main")
            runGit("merge", "--no-ff", "feat-a", "-m", "Merge feature A")

            val output = runGit(
                "for-each-ref",
                "--sort=-committerdate",
                "--format=${ReviewRefParser.buildForEachRefFormat()}",
                "refs/remotes/review/",
            )
            val parsed = ReviewRefParser.parseForEachRefOutput(output, "refs/review/")
            val mergedRefs = runGit(
                "for-each-ref",
                "--merged=main",
                "--format=%(refname)",
                "refs/remotes/review/",
            ).lineSequence().map { it.trim() }.filter { it.isNotEmpty() }.toSet()

            val resolved = ReviewRefParser.applyMergedRefs(
                refs = parsed,
                mergedRemoteBaseRefs = emptySet(),
                mergedLocalBranchRefs = mergedRefs,
            ).associateBy { it.slug }
            assertEquals(3, resolved.size)

            val refALocal = resolved.getValue("feature-a")
            assertEquals(ReviewState.MERGED, refALocal.state)
            assertTrue(refALocal.isMergedIntoBase)
            assertTrue(refALocal.isMergedLocallyOnly)
            assertEquals("refs/review/approved/feature-a", refALocal.remoteRefName)

            val resolvedRemote = ReviewRefParser.applyMergedRefs(parsed, mergedRefs).associateBy { it.slug }
            val refA = resolvedRemote.getValue("feature-a")
            assertEquals(ReviewState.MERGED, refA.state)
            assertTrue(refA.isMergedIntoBase)
            assertFalse(refA.isMergedLocallyOnly)
            assertEquals("refs/review/approved/feature-a", refA.remoteRefName)

            val refB = resolvedRemote.getValue("feature-b")
            assertEquals(ReviewState.READY, refB.state)
            assertFalse(refB.isMergedIntoBase)
            assertFalse(refB.isMergedLocallyOnly)

            val refC = resolvedRemote.getValue("feature-c")
            assertEquals(ReviewState.MERGED, refC.state)
            assertFalse(refC.isMergedIntoBase)
            assertFalse(refC.isMergedLocallyOnly)
            assertEquals("refs/review/merged/feature-c", refC.remoteRefName)
        } finally {
            tempDir.toFile().deleteRecursively()
        }
    }

    @Test
    fun `builds parallel rework prompt with shared target dir and isolated worktrees`() {
        val f = ReviewRefParser.FIELD_SEP
        val r = ReviewRefParser.RECORD_SEP
        val output = buildString {
            append(
                listOf(
                    "refs/remotes/review/rework/pin-planner",
                    "1111111111111111111111111111111111111111",
                    "1111111",
                    "Reviewer",
                    "1766500000",
                    "2 minutes ago",
                    "Rework requested: pin-planner",
                    "Match physical connector layout.\n\nRework-Reason: Match physical connector layout.",
                ).joinToString(f),
            )
            append(r)
            append('\n')
            append(
                listOf(
                    "refs/remotes/review/rework/serial/pro",
                    "2222222222222222222222222222222222222222",
                    "2222222",
                    "Reviewer",
                    "1766500100",
                    "1 minute ago",
                    "Rework requested: serial/pro",
                    "",
                ).joinToString(f),
            )
            append(r)
        }

        val refs = ReviewRefParser.parseForEachRefOutput(output, "refs/review/")
        val prompt = ReviewRefParser.buildParallelReworkPrompt(
            remoteName = "origin",
            remotePrefix = "refs/review/",
            baseRef = "origin/rust-v2.1.0",
            refs = refs,
        )

        assertTrue(prompt.contains("origin/rust-v2.1.0"))
        assertTrue(prompt.contains("1111111111111111111111111111111111111111:refs/review/wip/pin-planner :refs/review/rework/pin-planner"))
        assertTrue(prompt.contains("2222222222222222222222222222222222222222:refs/review/wip/serial/pro :refs/review/rework/serial/pro"))
        assertTrue(prompt.contains("SHARED_TARGET=\"\$(git rev-parse --show-toplevel)/target\""))
        assertTrue(prompt.contains("CARGO_TARGET_DIR=\"\$SHARED_TARGET\""))
        assertTrue(prompt.contains("/tmp/rework-worktrees/serial-pro"))
        assertTrue(prompt.contains("Match physical connector layout."))
    }
}




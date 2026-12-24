package com.alchitry.agentreview.git

import com.alchitry.agentreview.model.ChangedFile
import com.alchitry.agentreview.model.FileChangeStatus
import com.alchitry.agentreview.model.ReviewRef
import com.alchitry.agentreview.model.ReviewState

object ReviewRefParser {
    const val FIELD_SEP: String = "\u001f"
    const val RECORD_SEP: String = "\u001e"

    private val TRAILER_LINE_REGEX = Regex("^([A-Za-z][A-Za-z0-9-]*)\\s*:\\s*(.+)$")

    private val SENSITIVE_EXACT_NAMES = setOf(
        "cargo.toml",
        "build.rs",
        "build.gradle",
        "build.gradle.kts",
        "settings.gradle",
        "settings.gradle.kts",
        "package.json",
        "makefile",
        "gnumakefile",
        "cmakelists.txt",
        "justfile",
        "dockerfile",
        "flake.nix",
        "shell.nix",
        "default.nix",
        "pyproject.toml",
        "setup.py",
        "rakefile",
        "gemfile",
    )

    private val SENSITIVE_EXTENSIONS = setOf(
        ".sh",
        ".bash",
        ".zsh",
        ".fish",
        ".ps1",
        ".bat",
        ".cmd",
        ".mk",
    )

    fun normalizePrefix(raw: String): String {
        val trimmed = raw.trim().ifEmpty { "refs/review/" }
        val withRefs = if (trimmed.startsWith("refs/")) trimmed else "refs/${trimmed.trimStart('/')}"
        return if (withRefs.endsWith("/")) withRefs else "$withRefs/"
    }

    fun localTrackingPrefix(remotePrefix: String): String {
        val normalized = normalizePrefix(remotePrefix)
        val suffix = normalized.removePrefix("refs/").trim('/')
        return "refs/remotes/$suffix/"
    }

    fun fetchRefspec(remotePrefix: String): String {
        val normalized = normalizePrefix(remotePrefix)
        val local = localTrackingPrefix(normalized)
        return "+${normalized}*:${local}*"
    }

    fun buildForEachRefFormat(): String =
        listOf(
            "%(refname)",
            "%(objectname)",
            "%(objectname:short)",
            "%(authorname)",
            "%(committerdate:unix)",
            "%(committerdate:relative)",
            "%(subject)",
            "%(body)",
        ).joinToString("%1f") + "%1e"

    fun parseForEachRefOutput(
        output: String,
        remotePrefix: String,
        localTrackingPrefix: String = localTrackingPrefix(remotePrefix),
    ): List<ReviewRef> {
        val normalizedRemote = normalizePrefix(remotePrefix)
        val normalizedLocal = if (localTrackingPrefix.endsWith("/")) localTrackingPrefix else "$localTrackingPrefix/"

        return output.split(RECORD_SEP)
            .mapNotNull { rawRecord ->
                val record = rawRecord.trimStart('\r', '\n')
                if (record.isBlank()) return@mapNotNull null

                val parts = record.split(FIELD_SEP)
                if (parts.size < 8) return@mapNotNull null

                val localRefName = parts[0].trim()
                if (!localRefName.startsWith(normalizedLocal)) return@mapNotNull null

                val relativePath = localRefName.removePrefix(normalizedLocal).trim('/')
                if (relativePath.isEmpty()) return@mapNotNull null

                val (state, slug) = parseStateAndSlug(relativePath)
                val remoteRefName = "$normalizedRemote$relativePath"
                val commitHash = parts[1].trim()
                val shortHash = parts[2].trim().ifEmpty { commitHash.take(7) }
                val authorName = parts[3].trim()
                val epoch = parts[4].trim().toLongOrNull() ?: 0L
                val relativeDate = parts[5].trim()
                val subject = parts[6].trim()
                val body = parts[7].trim()
                val trailers = parseTrailers(body)

                ReviewRef(
                    localRefName = localRefName,
                    remoteRefName = remoteRefName,
                    relativePath = relativePath,
                    slug = slug,
                    state = state,
                    commitHash = commitHash,
                    shortHash = shortHash,
                    authorName = authorName,
                    committerEpochSeconds = epoch,
                    relativeDate = relativeDate,
                    subject = subject,
                    body = body,
                    trailers = trailers,
                )
            }
    }

    fun applyMergedRefs(refs: List<ReviewRef>, mergedLocalRefs: Set<String>): List<ReviewRef> {
        if (mergedLocalRefs.isEmpty()) return refs
        return refs.map { ref ->
            if (ref.localRefName in mergedLocalRefs) {
                ref.copy(state = ReviewState.MERGED, isMergedIntoBase = true)
            } else {
                ref
            }
        }
    }

    fun parseStateAndSlug(relativePath: String): Pair<ReviewState, String> {
        val clean = relativePath.trim('/')
        val slashIdx = clean.indexOf('/')
        if (slashIdx <= 0) {
            return ReviewState.OTHER to clean
        }
        val firstSegment = clean.substring(0, slashIdx)
        val remainder = clean.substring(slashIdx + 1)
        val state = ReviewState.fromSegment(firstSegment)
        return if (state != ReviewState.OTHER && remainder.isNotEmpty()) {
            state to remainder
        } else {
            ReviewState.OTHER to clean
        }
    }

    fun parseTrailers(body: String): Map<String, String> {
        if (body.isBlank()) return emptyMap()

        val lines = body.lines().dropLastWhile { it.isBlank() }
        if (lines.isEmpty()) return emptyMap()

        // Find the final paragraph of the commit body, where Git trailers live.
        val blockStart = lines.indexOfLast { it.isBlank() }.let { if (it == -1) 0 else it + 1 }
        val paragraph = lines.subList(blockStart, lines.size)

        val trailers = linkedMapOf<String, String>()
        var lastKey: String? = null

        for (line in paragraph) {
            if (lastKey != null && (line.startsWith(" ") || line.startsWith("\t"))) {
                trailers[lastKey] = "${trailers[lastKey]} ${line.trim()}"
                continue
            }
            val match = TRAILER_LINE_REGEX.matchEntire(line.trim())
            if (match != null) {
                val key = match.groupValues[1]
                val value = match.groupValues[2].trim()
                trailers[key] = value
                lastKey = key
            } else {
                // Not a valid trailer paragraph
                return emptyMap()
            }
        }

        return trailers
    }

    fun parseNameStatusOutput(output: String): List<ChangedFile> {
        if (output.isBlank()) return emptyList()

        return output.lineSequence()
            .map { it.trimEnd('\r') }
            .filter { it.isNotBlank() }
            .mapNotNull { line ->
                val parts = line.split('\t')
                if (parts.size < 2) return@mapNotNull null

                val status = FileChangeStatus.fromGitCode(parts[0])
                when (status) {
                    FileChangeStatus.RENAMED, FileChangeStatus.COPIED -> {
                        if (parts.size < 3) return@mapNotNull null
                        val oldPath = parts[1]
                        val newPath = parts[2]
                        ChangedFile(
                            status = status,
                            path = newPath,
                            oldPath = oldPath,
                            isSensitiveBuildFile = isSensitiveBuildFile(newPath) || isSensitiveBuildFile(oldPath),
                        )
                    }
                    else -> {
                        val path = parts[1]
                        ChangedFile(
                            status = status,
                            path = path,
                            oldPath = null,
                            isSensitiveBuildFile = isSensitiveBuildFile(path),
                        )
                    }
                }
            }
            .toList()
    }

    fun isSensitiveBuildFile(path: String): Boolean {
        val normalized = path.replace('\\', '/').lowercase()
        val fileName = normalized.substringAfterLast('/')

        if (fileName in SENSITIVE_EXACT_NAMES) return true
        if (SENSITIVE_EXTENSIONS.any { fileName.endsWith(it) }) return true
        if (normalized == ".cargo/config" || normalized == ".cargo/config.toml") return true
        if (normalized.endsWith("/.cargo/config") || normalized.endsWith("/.cargo/config.toml")) return true
        if (normalized.startsWith(".github/workflows/")) return true

        return false
    }

    fun buildRemoteRefPath(remotePrefix: String, state: ReviewState, slug: String): String {
        val normalized = normalizePrefix(remotePrefix)
        val cleanSlug = slug.trim('/')
        return if (state == ReviewState.OTHER) {
            "$normalized$cleanSlug"
        } else {
            "$normalized${state.segment}/$cleanSlug"
        }
    }

    fun suggestBranchName(slug: String): String {
        val cleaned = slug.trim('/')
            .replace(Regex("[^A-Za-z0-9._/-]+"), "-")
            .replace(Regex("-{2,}"), "-")
            .replace(Regex("/+"), "/")
            .trim('-', '/', '.')
        return cleaned.ifEmpty { "agent-review" }
    }

    fun buildReworkCommitMessage(slug: String, feedback: String): String {
        val trimmed = feedback.trim()
        val singleLineSummary = trimmed.lines()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .joinToString(" ")
            .take(240)
        return buildString {
            appendLine("Rework requested: $slug")
            appendLine()
            appendLine(trimmed)
            appendLine()
            append("Rework-Reason: $singleLineSummary")
        }
    }

    fun buildAgentReworkPrompt(
        remoteName: String,
        remotePrefix: String,
        slug: String,
        feedback: String?,
    ): String {
        val reworkRef = buildRemoteRefPath(remotePrefix, ReviewState.REWORK, slug)
        val readyRef = buildRemoteRefPath(remotePrefix, ReviewState.READY, slug)
        val cleanRemote = remoteName.trim().ifEmpty { "origin" }
        return buildString {
            appendLine("Please rework `$reworkRef`.")
            appendLine("Fetch it first with:")
            appendLine("`git fetch $cleanRemote $reworkRef && git checkout --detach FETCH_HEAD`")
            if (!feedback.isNullOrBlank()) {
                appendLine()
                appendLine("Feedback:")
                appendLine(feedback.trim())
            }
            appendLine()
            append("When updated and verified, push back with: `git push -f $cleanRemote HEAD:$readyRef :$reworkRef`")
        }
    }

    fun buildBatchIntegratorPrompt(
        remoteName: String,
        remotePrefix: String,
        baseRef: String,
        batchSlug: String,
        refs: List<ReviewRef>,
    ): String {
        val cleanRemote = remoteName.trim().ifEmpty { "origin" }
        val cleanSlug = suggestBranchName(batchSlug).ifEmpty { "batch" }
        val targetReadyRef = buildRemoteRefPath(remotePrefix, ReviewState.READY, cleanSlug)
        val cleanBase = baseRef.trim().ifEmpty { "$cleanRemote/main" }
        val fetchRefs = refs.joinToString(" ") { it.remoteRefName }

        return buildString {
            appendLine("Please integrate the following ${refs.size} approved review ref(s) onto `$cleanBase` into a single verified batch:")
            appendLine()
            for (ref in refs) {
                appendLine("- `${ref.remoteRefName}` (`${ref.shortHash}`) — ${ref.subject}")
            }
            appendLine()
            appendLine("Steps:")
            appendLine("1. Fetch base and all approved refs:")
            appendLine("   `git fetch $cleanRemote && git fetch $cleanRemote $fetchRefs`")
            appendLine("2. Create a clean integration checkout starting from `$cleanBase`:")
            appendLine("   `git checkout --detach $cleanBase`")
            appendLine("3. Merge (or cherry-pick) each approved commit in order, resolving any conflicts cleanly:")
            for (ref in refs) {
                appendLine("   - `git merge --no-ff ${ref.commitHash} -m \"Merge ${ref.slug}: ${ref.subject.replace("\"", "'")}\"`")
            }
            appendLine("4. Run all formatting, lint, and test checks for the repository.")
            appendLine("5. Push the integrated batch for final desktop smoke testing and move the integrated refs to `merged/` (clearing them from `Approved` for easy cleanup):")
            val moveSpecs = refs.mapNotNull { ref ->
                val mergedRef = buildRemoteRefPath(remotePrefix, ReviewState.MERGED, ref.slug)
                if (ref.remoteRefName == mergedRef) {
                    null
                } else {
                    "${ref.commitHash}:$mergedRef :${ref.remoteRefName}"
                }
            }
            if (moveSpecs.isEmpty()) {
                append("   `git push -f $cleanRemote HEAD:$targetReadyRef`")
            } else {
                appendLine("   ```bash")
                appendLine("   git push -f $cleanRemote \\")
                appendLine("     HEAD:$targetReadyRef \\")
                moveSpecs.forEachIndexed { idx, spec ->
                    val continuation = if (idx < moveSpecs.lastIndex) " \\" else ""
                    appendLine("     $spec$continuation")
                }
                append("   ```")
            }
        }
    }
}

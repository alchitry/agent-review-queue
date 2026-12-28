package com.alchitry.agentreview.model

import java.nio.file.Path

enum class ReviewState(val segment: String, val displayName: String, val sortOrder: Int) {
    READY("ready", "Ready", 0),
    APPROVED("approved", "Approved", 1),
    REWORK("rework", "Rework", 2),
    WIP("wip", "WIP", 3),
    MERGED("merged", "Merged", 4),
    OTHER("", "Other", 5);

    companion object {
        fun fromSegment(segment: String): ReviewState =
            entries.firstOrNull { it.segment.isNotEmpty() && it.segment.equals(segment, ignoreCase = true) } ?: OTHER
    }
}

data class ReviewRef(
    val localRefName: String,
    val remoteRefName: String,
    val relativePath: String,
    val slug: String,
    val state: ReviewState,
    val commitHash: String,
    val shortHash: String,
    val authorName: String,
    val committerEpochSeconds: Long,
    val relativeDate: String,
    val subject: String,
    val body: String,
    val trailers: Map<String, String> = emptyMap(),
    val isMergedIntoBase: Boolean = false,
    val isMergedLocallyOnly: Boolean = false,
) {
    fun trailer(name: String): String? =
        trailers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

    val checksPassed: String? get() = trailer("Checks-Passed")
    val manualTest: String? get() = trailer("Manual-Test")
    val agentName: String? get() = trailer("Agent")
    val reworkReason: String? get() = trailer("Rework-Reason")
}

enum class FileChangeStatus(val code: String, val label: String) {
    ADDED("A", "Added"),
    MODIFIED("M", "Modified"),
    DELETED("D", "Deleted"),
    RENAMED("R", "Renamed"),
    COPIED("C", "Copied"),
    TYPE_CHANGED("T", "Type Changed"),
    UNKNOWN("?", "Changed");

    companion object {
        fun fromGitCode(raw: String): FileChangeStatus {
            val first = raw.firstOrNull()?.uppercaseChar()?.toString() ?: return UNKNOWN
            return entries.firstOrNull { it.code == first } ?: UNKNOWN
        }
    }
}

data class ChangedFile(
    val status: FileChangeStatus,
    val path: String,
    val oldPath: String? = null,
    val isSensitiveBuildFile: Boolean = false,
) {
    val displayPath: String
        get() = if (oldPath != null && oldPath != path) "$oldPath → $path" else path
}

data class ReviewDetails(
    val ref: ReviewRef,
    val baseRef: String,
    val mergeBaseSha: String?,
    val shortStat: String,
    val files: List<ChangedFile>,
) {
    val sensitiveFiles: List<ChangedFile>
        get() = files.filter { it.isSensitiveBuildFile }
}

data class WorktreeStatus(
    val path: Path,
    val exists: Boolean,
    val currentSha: String?,
    val matchedRef: ReviewRef?,
    val isDirty: Boolean,
)

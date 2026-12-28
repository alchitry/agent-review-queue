package com.alchitry.agentreview.service

import com.alchitry.agentreview.git.ReviewRefParser
import com.alchitry.agentreview.model.ReviewDetails
import com.alchitry.agentreview.model.ReviewRef
import com.alchitry.agentreview.model.ReviewState
import com.alchitry.agentreview.settings.AgentReviewSettings
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.vfs.VfsUtil
import git4idea.commands.GitCommand
import git4idea.repo.GitRepository
import git4idea.repo.GitRepositoryManager
import java.nio.file.Path

@Service(Service.Level.PROJECT)
class ReviewRefService(private val project: Project) {

    private val settings get() = AgentReviewSettings.getInstance(project)

    fun repositories(): List<GitRepository> =
        GitRepositoryManager.getInstance(project).repositories

    fun primaryRepository(): GitRepository? {
        val repos = repositories()
        if (repos.isEmpty()) return null
        val basePath = project.basePath
        return repos.firstOrNull { it.root.path == basePath } ?: repos.first()
    }

    fun remoteUrls(repo: GitRepository, remoteName: String = settings.state.remoteName): List<String> =
        repo.remotes.firstOrNull { it.name == remoteName }?.urls ?: emptyList()

    fun ensureFetchRefspec(repo: GitRepository): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val expected = ReviewRefParser.fetchRefspec(settings.normalizedRefPrefix)
        val rootPath = repo.root.toNioPath()

        val existing = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf("config", "--get-all", "remote.$remote.fetch"),
        )
        if (existing.success && existing.stdout.lines().any { it.trim() == expected }) {
            return existing
        }

        return GitCliRunner.runLocal(
            project,
            rootPath,
            listOf("config", "--add", "remote.$remote.fetch", expected),
        )
    }

    fun fetchReviewRefs(repo: GitRepository): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val refspec = ReviewRefParser.fetchRefspec(settings.normalizedRefPrefix)
        val rootPath = repo.root.toNioPath()

        // Also refresh the resolved remote base branch (e.g. origin/rust-v2.1.0) in the same round-trip
        // so refs merged on GitHub automatically flip to Merged right after Fetch.
        val baseRefspec = remoteBaseFetchRefspec(repo, remote)
        if (baseRefspec != null) {
            val combined = GitCliRunner.runNetworkCommand(
                project = project,
                workingDir = rootPath,
                command = GitCommand.FETCH,
                remoteUrls = remoteUrls(repo, remote),
                args = listOf("--prune", remote, refspec, baseRefspec),
            )
            if (combined.success) return combined
        }

        // Fetch the custom ref namespace with --prune so deleted remote refs are removed locally.
        return GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = rootPath,
            command = GitCommand.FETCH,
            remoteUrls = remoteUrls(repo, remote),
            args = listOf("--prune", remote, refspec),
        )
    }

    private fun remoteBaseFetchRefspec(repo: GitRepository, remote: String): String? {
        val baseRef = resolveBaseRef(repo)
        val prefix = "$remote/"
        if (!baseRef.startsWith(prefix)) return null
        val branch = baseRef.removePrefix(prefix).trim('/')
        if (branch.isEmpty() || branch.equals("HEAD", ignoreCase = true)) return null
        return "+refs/heads/$branch:refs/remotes/$remote/$branch"
    }

    fun listReviewRefs(repo: GitRepository): List<ReviewRef> {
        val remotePrefix = settings.normalizedRefPrefix
        val localPrefix = ReviewRefParser.localTrackingPrefix(remotePrefix)
        val rootPath = repo.root.toNioPath()

        val result = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf(
                "for-each-ref",
                "--sort=-committerdate",
                "--format=${ReviewRefParser.buildForEachRefFormat()}",
                localPrefix,
            ),
        )
        if (!result.success) return emptyList()
        val parsed = ReviewRefParser.parseForEachRefOutput(result.stdout, remotePrefix, localPrefix)
        if (parsed.isEmpty()) return parsed

        val baseRef = resolveBaseRef(repo)
        val mergedRemoteBase = findMergedLocalRefs(rootPath, baseRef, localPrefix)
        val localBranchRef = resolveLocalBaseBranchRef(repo, baseRef)
        val mergedLocalBranch = if (localBranchRef != null) {
            findMergedLocalRefs(rootPath, localBranchRef, localPrefix)
        } else {
            emptySet()
        }
        return ReviewRefParser.applyMergedRefs(parsed, mergedRemoteBase, mergedLocalBranch)
    }

    private fun resolveLocalBaseBranchRef(repo: GitRepository, baseRef: String): String? {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val prefix = "$remote/"
        val localBranch = when {
            baseRef.startsWith(prefix) -> baseRef.removePrefix(prefix).trim('/')
            else -> repo.currentBranchName?.trim()?.takeIf { it.isNotEmpty() && baseRef == it }
        } ?: return null
        if (localBranch.isEmpty() || localBranch.equals("HEAD", ignoreCase = true)) return null
        val candidate = "refs/heads/$localBranch"
        val check = GitCliRunner.runLocal(
            project,
            repo.root.toNioPath(),
            listOf("rev-parse", "--verify", "--quiet", candidate),
        )
        return if (check.success) candidate else null
    }

    fun isMergeInProgress(repo: GitRepository): Boolean {
        val check = GitCliRunner.runLocal(
            project,
            repo.root.toNioPath(),
            listOf("rev-parse", "--verify", "--quiet", "MERGE_HEAD"),
        )
        return check.success
    }

    fun isCommitMergedInto(repo: GitRepository, commitHash: String, targetRef: String): Boolean {
        val check = GitCliRunner.runLocal(
            project,
            repo.root.toNioPath(),
            listOf("merge-base", "--is-ancestor", commitHash, targetRef),
        )
        return check.success
    }

    private fun findMergedLocalRefs(rootPath: Path, baseRef: String, localPrefix: String): Set<String> {
        val res = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf(
                "for-each-ref",
                "--merged=$baseRef",
                "--format=%(refname)",
                localPrefix,
            ),
        )
        if (!res.success || res.stdout.isBlank()) return emptySet()
        return res.stdout.lineSequence()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
            .toSet()
    }

    fun resolveBaseRef(repo: GitRepository): String {
        val rootPath = repo.root.toNioPath()
        val configured = settings.state.baseRef.trim()
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val candidates = buildList {
            if (configured.isNotEmpty()) add(configured)
            repo.currentBranchName?.let { branch ->
                add("$remote/$branch")
            }
            add("refs/remotes/$remote/HEAD")
            add("$remote/main")
            add("$remote/master")
            add("main")
            add("master")
            add("HEAD")
        }.distinct()

        for (candidate in candidates) {
            val check = GitCliRunner.runLocal(
                project,
                rootPath,
                listOf("rev-parse", "--verify", "--quiet", candidate),
            )
            if (check.success) return candidate
        }
        return "HEAD"
    }

    fun loadDetails(repo: GitRepository, ref: ReviewRef): ReviewDetails {
        val rootPath = repo.root.toNioPath()
        val baseRef = resolveBaseRef(repo)

        val mergeBaseRes = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf("merge-base", baseRef, ref.commitHash),
        )
        val mergeBase = mergeBaseRes.stdout.trim().takeIf { mergeBaseRes.success && it.isNotEmpty() }
        val diffRange = if (mergeBase != null) "$mergeBase..${ref.commitHash}" else "$baseRef...${ref.commitHash}"

        val statRes = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf("diff", "--shortstat", diffRange),
        )
        val filesRes = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf("diff", "--name-status", "-M", diffRange),
        )

        val files = if (filesRes.success) ReviewRefParser.parseNameStatusOutput(filesRes.stdout) else emptyList()
        return ReviewDetails(
            ref = ref,
            baseRef = baseRef,
            mergeBaseSha = mergeBase,
            shortStat = statRes.stdout.trim(),
            files = files,
        )
    }

    fun readFileAtRevision(repo: GitRepository, revision: String, filePath: String): String? {
        val rootPath = repo.root.toNioPath()
        val res = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf("show", "$revision:$filePath"),
        )
        return if (res.success) res.stdout else null
    }

    fun deleteRemoteRef(repo: GitRepository, ref: ReviewRef): GitExecResult =
        deleteRemoteRefs(repo, listOf(ref))

    fun deleteRemoteRefs(repo: GitRepository, refs: List<ReviewRef>): GitExecResult {
        if (refs.isEmpty()) return GitExecResult(0, "", "")
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val rootPath = repo.root.toNioPath()
        val pushArgs = buildList {
            add(remote)
            for (ref in refs) {
                add(":${ref.remoteRefName}")
            }
        }
        val pushRes = GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = rootPath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = pushArgs,
        )
        if (pushRes.success) {
            for (ref in refs) {
                GitCliRunner.runLocal(project, rootPath, listOf("update-ref", "-d", ref.localRefName))
            }
        }
        return pushRes
    }

    fun moveRefState(repo: GitRepository, ref: ReviewRef, newState: ReviewState): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val rootPath = repo.root.toNioPath()
        val targetRemoteRef = ReviewRefParser.buildRemoteRefPath(settings.normalizedRefPrefix, newState, ref.slug)
        if (ref.remoteRefName == targetRemoteRef) {
            return GitExecResult(0, "", "")
        }

        val pushRes = GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = rootPath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = listOf("--force", remote, "${ref.commitHash}:$targetRemoteRef", ":${ref.remoteRefName}"),
        )
        if (pushRes.success) {
            fetchReviewRefs(repo)
        }
        return pushRes
    }

    /**
     * Moves [ref] to `rework/<slug>` (or updates it in-place if already in rework).
     * When [feedback] is non-blank, creates a lightweight empty commit on top of
     * [ref.commitHash] using `git commit-tree` (without touching any working tree)
     * so remote agents immediately see the feedback in `git log -1`.
     */
    fun requestRework(repo: GitRepository, ref: ReviewRef, feedback: String?): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val rootPath = repo.root.toNioPath()
        val targetRemoteRef = ReviewRefParser.buildRemoteRefPath(
            settings.normalizedRefPrefix,
            ReviewState.REWORK,
            ref.slug,
        )

        val commitToPush = if (!feedback.isNullOrBlank()) {
            val treeRes = GitCliRunner.runLocal(
                project,
                rootPath,
                listOf("rev-parse", "${ref.commitHash}^{tree}"),
            )
            if (!treeRes.success) return treeRes
            val treeSha = treeRes.stdout.trim()
            val message = ReviewRefParser.buildReworkCommitMessage(ref.slug, feedback)

            val commitRes = GitCliRunner.runLocal(
                project,
                rootPath,
                listOf("commit-tree", treeSha, "-p", ref.commitHash, "-m", message),
            )
            if (!commitRes.success) return commitRes
            commitRes.stdout.trim()
        } else {
            ref.commitHash
        }

        val pushArgs = mutableListOf("--force", remote, "$commitToPush:$targetRemoteRef")
        if (ref.remoteRefName != targetRemoteRef) {
            pushArgs.add(":${ref.remoteRefName}")
        }

        val pushRes = GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = rootPath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = pushArgs,
        )
        if (pushRes.success) {
            if (ref.remoteRefName != targetRemoteRef) {
                GitCliRunner.runLocal(project, rootPath, listOf("update-ref", "-d", ref.localRefName))
            }
            fetchReviewRefs(repo)
        }
        return pushRes
    }

    fun promoteToBranch(
        repo: GitRepository,
        ref: ReviewRef,
        branchName: String,
        deleteReviewRef: Boolean = settings.state.deleteRefAfterPromote,
    ): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val rootPath = repo.root.toNioPath()
        val cleanBranch = branchName.trim().removePrefix("refs/heads/")
        val pushArgs = mutableListOf(remote, "${ref.commitHash}:refs/heads/$cleanBranch")
        if (deleteReviewRef) {
            pushArgs.add(":${ref.remoteRefName}")
        }

        val pushRes = GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = rootPath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = pushArgs,
        )
        if (pushRes.success && deleteReviewRef) {
            GitCliRunner.runLocal(project, rootPath, listOf("update-ref", "-d", ref.localRefName))
        }
        return pushRes
    }

    fun pushWorktreeHeadToRef(
        repo: GitRepository,
        worktreePath: Path,
        ref: ReviewRef,
    ): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val pushRes = GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = worktreePath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = listOf("--force", remote, "HEAD:${ref.remoteRefName}"),
        )
        if (pushRes.success) {
            fetchReviewRefs(repo)
        }
        return pushRes
    }

    fun pushWorktreeHeadToBranch(
        repo: GitRepository,
        worktreePath: Path,
        branchName: String,
    ): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val cleanBranch = branchName.trim().removePrefix("refs/heads/")
        return GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = worktreePath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = listOf(remote, "HEAD:refs/heads/$cleanBranch"),
        )
    }

    data class LocalMergeResult(
        val success: Boolean,
        val branchName: String,
        val hadUncommittedChanges: Boolean = false,
        val isDetachedHead: Boolean = false,
        val hasConflicts: Boolean = false,
        val output: String = "",
    )

    fun mergeRefIntoLocalBranch(repo: GitRepository, ref: ReviewRef): LocalMergeResult {
        val rootPath = repo.root.toNioPath()
        val branch = repo.currentBranchName?.trim()?.takeIf { it.isNotEmpty() }
            ?: return LocalMergeResult(
                success = false,
                branchName = "",
                isDetachedHead = true,
                output = "The main repository is currently in a detached HEAD state. Check out a local branch (e.g. rust-v2.1.0) first.",
            )

        val statusRes = GitCliRunner.runLocal(project, rootPath, listOf("status", "--porcelain"))
        if (statusRes.success && statusRes.stdout.isNotBlank()) {
            return LocalMergeResult(
                success = false,
                branchName = branch,
                hadUncommittedChanges = true,
                output = "Your main working tree on '$branch' has uncommitted changes. Commit, stash, or revert them before merging ${ref.relativePath}.",
            )
        }

        val mergeRes = GitCliRunner.runLocal(
            project,
            rootPath,
            listOf(
                "merge",
                "-m",
                "Merge review/${ref.slug}: ${ref.subject}",
                ref.commitHash,
            ),
            timeoutMs = 120_000,
        )

        VfsUtil.markDirtyAndRefresh(true, true, true, rootPath.toFile())
        repo.update()

        if (mergeRes.success) {
            return LocalMergeResult(
                success = true,
                branchName = branch,
                output = mergeRes.stdout.trim(),
            )
        }

        val err = mergeRes.errorMessage()
        val isConflict = err.contains("CONFLICT", ignoreCase = true) ||
            err.contains("Automatic merge failed", ignoreCase = true)
        return LocalMergeResult(
            success = false,
            branchName = branch,
            hasConflicts = isConflict,
            output = err,
        )
    }

    fun pushLocalBranchAndOptionallyDeleteRef(
        repo: GitRepository,
        branchName: String,
        refToDelete: ReviewRef?,
    ): GitExecResult {
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val rootPath = repo.root.toNioPath()
        val cleanBranch = branchName.trim().removePrefix("refs/heads/")
        val pushArgs = mutableListOf(remote, "HEAD:refs/heads/$cleanBranch")
        if (refToDelete != null) {
            pushArgs.add(":${refToDelete.remoteRefName}")
        }

        val pushRes = GitCliRunner.runNetworkCommand(
            project = project,
            workingDir = rootPath,
            command = GitCommand.PUSH,
            remoteUrls = remoteUrls(repo, remote),
            args = pushArgs,
        )
        if (pushRes.success) {
            if (refToDelete != null) {
                GitCliRunner.runLocal(project, rootPath, listOf("update-ref", "-d", refToDelete.localRefName))
            }
            repo.update()
        }
        return pushRes
    }

    companion object {
        fun getInstance(project: Project): ReviewRefService = project.service()
    }
}

package com.alchitry.agentreview.service

import com.alchitry.agentreview.model.ReviewRef
import com.alchitry.agentreview.model.WorktreeStatus
import com.alchitry.agentreview.settings.AgentReviewSettings
import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.filters.TextConsoleBuilderFactory
import com.intellij.execution.process.KillableColoredProcessHandler
import com.intellij.execution.process.ProcessTerminatedListener
import com.intellij.execution.ui.RunContentDescriptor
import com.intellij.execution.ui.RunContentManager
import com.intellij.ide.impl.OpenProjectTask
import com.intellij.ide.impl.ProjectUtil
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import com.intellij.openapi.util.SystemInfo
import com.intellij.util.execution.ParametersListUtil
import git4idea.repo.GitRepository
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.Path

@Service(Service.Level.PROJECT)
class WorktreeService(
    private val project: Project,
    private val coroutineScope: CoroutineScope,
) {

    private val settings get() = AgentReviewSettings.getInstance(project)

    fun worktreePath(repo: GitRepository): Path =
        settings.resolvedWorktreePath(repo.root.toNioPath())

    fun inspectStatus(repo: GitRepository, knownRefs: List<ReviewRef> = emptyList()): WorktreeStatus {
        val wtPath = worktreePath(repo)
        val exists = Files.isDirectory(wtPath) && Files.exists(wtPath.resolve(".git"))
        if (!exists) {
            return WorktreeStatus(
                path = wtPath,
                exists = false,
                currentSha = null,
                matchedRef = null,
                isDirty = false,
            )
        }

        val headRes = GitCliRunner.runLocal(project, wtPath, listOf("rev-parse", "HEAD"))
        val currentSha = headRes.stdout.trim().takeIf { headRes.success && it.isNotEmpty() }

        val statusRes = GitCliRunner.runLocal(project, wtPath, listOf("status", "--porcelain"))
        val isDirty = statusRes.success && statusRes.stdout.isNotBlank()

        val matchedRef = currentSha?.let { sha ->
            knownRefs.firstOrNull { it.commitHash.equals(sha, ignoreCase = true) }
        }

        return WorktreeStatus(
            path = wtPath,
            exists = true,
            currentSha = currentSha,
            matchedRef = matchedRef,
            isDirty = isDirty,
        )
    }

    fun checkoutInWorktree(repo: GitRepository, ref: ReviewRef, force: Boolean = false): GitExecResult {
        val repoPath = repo.root.toNioPath()
        val wtPath = worktreePath(repo)

        val gitMarker = wtPath.resolve(".git")
        if (!Files.exists(gitMarker)) {
            if (Files.exists(wtPath)) {
                val isEmptyDir = Files.isDirectory(wtPath) && Files.list(wtPath).use { !it.findFirst().isPresent }
                if (!isEmptyDir) {
                    return GitExecResult(
                        exitCode = 1,
                        stdout = "",
                        stderr = "Target review worktree path already exists and is not a Git worktree: $wtPath",
                    )
                }
            }
            wtPath.parent?.let { Files.createDirectories(it) }
            return GitCliRunner.runLocal(
                project,
                repoPath,
                listOf("worktree", "add", "--detach", wtPath.toString(), ref.commitHash),
                timeoutMs = 120_000,
            )
        }

        val args = buildList {
            add("checkout")
            if (force) add("--force")
            add("--detach")
            add(ref.commitHash)
        }
        return GitCliRunner.runLocal(project, wtPath, args, timeoutMs = 60_000)
    }

    fun openWorktreeInIdeWindow(repo: GitRepository) {
        val wtPath = worktreePath(repo)
        val task = OpenProjectTask {
            forceOpenInNewFrame = true
        }
        coroutineScope.launch {
            ProjectUtil.openOrImportAsync(wtPath, task)
        }
    }

    fun runCommandInWorktree(repo: GitRepository, commandText: String, title: String) {
        val wtPath = worktreePath(repo)
        val trimmed = commandText.trim()
        if (trimmed.isEmpty()) return

        val cmdLine = buildShellCommandLine(trimmed, wtPath)

        ApplicationManager.getApplication().invokeLater {
            val console = TextConsoleBuilderFactory.getInstance().createBuilder(project).console
            val processHandler = KillableColoredProcessHandler(cmdLine)
            ProcessTerminatedListener.attach(processHandler)
            console.attachToProcess(processHandler)

            val descriptor = RunContentDescriptor(
                console,
                processHandler,
                console.component,
                title,
            )
            RunContentManager.getInstance(project).showRunContent(
                com.intellij.execution.executors.DefaultRunExecutor.getRunExecutorInstance(),
                descriptor,
            )
            processHandler.startNotify()
        }
    }

    private fun buildShellCommandLine(commandText: String, workingDir: Path): GeneralCommandLine {
        // Run through a shell when shell operators are present; otherwise parse directly.
        val needsShell = listOf("&&", "||", "|", ";", ">", "<", "$", "`").any { commandText.contains(it) }
        val cmd = if (needsShell) {
            if (SystemInfo.isWindows) {
                GeneralCommandLine("cmd.exe", "/c", commandText)
            } else {
                val shell = System.getenv("SHELL")?.takeIf { it.isNotBlank() } ?: "/bin/sh"
                GeneralCommandLine(shell, "-lc", commandText)
            }
        } else {
            val parts = ParametersListUtil.parse(commandText)
            GeneralCommandLine(parts)
        }
        return cmd
            .withWorkDirectory(workingDir.toFile())
            .withCharset(StandardCharsets.UTF_8)
            .withParentEnvironmentType(GeneralCommandLine.ParentEnvironmentType.CONSOLE)
    }

    companion object {
        fun getInstance(project: Project): WorktreeService = project.service()
    }
}

package com.alchitry.agentreview.service

import com.intellij.execution.configurations.GeneralCommandLine
import com.intellij.execution.process.CapturingProcessHandler
import com.intellij.openapi.project.Project
import git4idea.commands.Git
import git4idea.commands.GitCommand
import git4idea.commands.GitLineHandler
import git4idea.config.GitExecutableManager
import java.nio.charset.StandardCharsets
import java.nio.file.Path

data class GitExecResult(
    val exitCode: Int,
    val stdout: String,
    val stderr: String,
) {
    val success: Boolean get() = exitCode == 0

    fun errorMessage(): String =
        stderr.trim().ifEmpty { stdout.trim() }.ifEmpty { "git exited with code $exitCode" }
}

/**
 * Runs Git commands using the IDE's configured Git executable.
 * Network commands (fetch, push) go through Git4Idea's [GitLineHandler] so
 * RustRover's SSH askpass and credential helpers work automatically.
 */
object GitCliRunner {

    fun runNetworkCommand(
        project: Project,
        workingDir: Path,
        command: GitCommand,
        remoteUrl: String?,
        args: List<String>,
    ): GitExecResult {
        val handler = GitLineHandler(project, workingDir.toFile(), command)
        if (!remoteUrl.isNullOrBlank()) {
            handler.setUrl(remoteUrl)
        }
        handler.setSilent(false)
        handler.addParameters(args)
        val result = Git.getInstance().runCommand(handler)
        return GitExecResult(
            exitCode = result.exitCode,
            stdout = result.output.joinToString("\n"),
            stderr = result.errorOutput.joinToString("\n"),
        )
    }

    fun runLocal(
        project: Project,
        workingDir: Path,
        args: List<String>,
        timeoutMs: Int = 30_000,
    ): GitExecResult {
        val gitExecutable = GitExecutableManager.getInstance().getPathToGit(project)
        val cmd = GeneralCommandLine(gitExecutable)
            .withParameters(args)
            .withWorkDirectory(workingDir.toFile())
            .withCharset(StandardCharsets.UTF_8)
        cmd.environment["GIT_TERMINAL_PROMPT"] = "0"

        val handler = CapturingProcessHandler(cmd)
        val output = handler.runProcess(timeoutMs)
        return GitExecResult(
            exitCode = if (output.isTimeout) -1 else output.exitCode,
            stdout = output.stdout,
            stderr = if (output.isTimeout) "git command timed out after ${timeoutMs}ms" else output.stderr,
        )
    }
}

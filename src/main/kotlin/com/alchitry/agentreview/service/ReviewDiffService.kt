package com.alchitry.agentreview.service

import com.alchitry.agentreview.model.ChangedFile
import com.alchitry.agentreview.model.FileChangeStatus
import com.alchitry.agentreview.model.ReviewDetails
import com.intellij.diff.DiffContentFactory
import com.intellij.diff.DiffDialogHints
import com.intellij.diff.DiffManager
import com.intellij.diff.chains.SimpleDiffRequestChain
import com.intellij.diff.requests.SimpleDiffRequest
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.fileTypes.PlainTextFileType
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import git4idea.repo.GitRepository

@Service(Service.Level.PROJECT)
class ReviewDiffService(private val project: Project) {

    private val logger = Logger.getInstance(ReviewDiffService::class.java)

    private data class LoadedFileDiff(
        val file: ChangedFile,
        val leftText: String?,
        val rightText: String?,
        val leftTitle: String,
        val rightTitle: String,
    )

    fun showDiff(
        repo: GitRepository,
        details: ReviewDetails,
        initialFile: ChangedFile? = null,
    ) {
        if (details.files.isEmpty()) {
            Messages.showInfoMessage(
                project,
                "No file changes found between ${details.baseRef} and ${details.ref.relativePath}.",
                "Agent Review Diff",
            )
            return
        }

        val targetFiles = if (initialFile != null) {
            listOf(initialFile)
        } else {
            details.files
        }
        val taskTitle = if (initialFile != null) {
            "Loading diff for ${initialFile.displayPath}..."
        } else {
            "Loading diff for ${details.ref.relativePath}..."
        }

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            taskTitle,
            true,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val refService = ReviewRefService.getInstance(project)
                    val baseRev = details.mergeBaseSha ?: details.baseRef
                    val headRev = details.ref.commitHash

                    val loaded = targetFiles.mapIndexed { idx, file ->
                        indicator.checkCanceled()
                        indicator.fraction = idx.toDouble() / targetFiles.size.coerceAtLeast(1)
                        indicator.text2 = file.displayPath

                        val leftText = when (file.status) {
                            FileChangeStatus.ADDED -> null
                            else -> refService.readFileAtRevision(repo, baseRev, file.oldPath ?: file.path)
                        }
                        val rightText = when (file.status) {
                            FileChangeStatus.DELETED -> null
                            else -> refService.readFileAtRevision(repo, headRev, file.path)
                        }

                        LoadedFileDiff(
                            file = file,
                            leftText = leftText,
                            rightText = rightText,
                            leftTitle = "${details.baseRef} (${baseRev.take(7)}) — ${file.oldPath ?: file.path}",
                            rightTitle = "${details.ref.relativePath} (${details.ref.shortHash}) — ${file.path}",
                        )
                    }

                    // Create DiffContent / Document objects on the EDT to satisfy strict platform threading checks.
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        try {
                            val contentFactory = DiffContentFactory.getInstance()
                            val fileTypeManager = FileTypeManager.getInstance()

                            val requests = loaded.map { item ->
                                val fileName = item.file.path.substringAfterLast('/')
                                val detectedType = fileTypeManager.getFileTypeByFileName(fileName)
                                val safeType = if (detectedType.isBinary) PlainTextFileType.INSTANCE else detectedType

                                val leftContent = if (item.leftText != null) {
                                    if (detectedType.isBinary) {
                                        contentFactory.create(project, "[Binary file: ${item.file.oldPath ?: item.file.path}]", PlainTextFileType.INSTANCE)
                                    } else {
                                        contentFactory.create(project, item.leftText, safeType)
                                    }
                                } else {
                                    contentFactory.createEmpty()
                                }

                                val rightContent = if (item.rightText != null) {
                                    if (detectedType.isBinary) {
                                        contentFactory.create(project, "[Binary file: ${item.file.path}]", PlainTextFileType.INSTANCE)
                                    } else {
                                        contentFactory.create(project, item.rightText, safeType)
                                    }
                                } else {
                                    contentFactory.createEmpty()
                                }

                                SimpleDiffRequest(
                                    "Agent Review: ${item.file.displayPath}",
                                    leftContent,
                                    rightContent,
                                    item.leftTitle,
                                    item.rightTitle,
                                )
                            }

                            if (initialFile != null && requests.size == 1) {
                                DiffManager.getInstance().showDiff(project, requests.first(), DiffDialogHints.DEFAULT)
                            } else {
                                val chain = SimpleDiffRequestChain(requests)
                                DiffManager.getInstance().showDiff(project, chain, DiffDialogHints.DEFAULT)
                            }
                        } catch (t: Throwable) {
                            logger.warn("Error opening Agent Review diff viewer", t)
                            Messages.showErrorDialog(
                                project,
                                "${t.javaClass.simpleName}: ${t.message ?: "Failed to open diff viewer"}",
                                "Agent Review Diff Error",
                            )
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error loading diff contents for ${details.ref.relativePath}", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(
                                project,
                                "${t.javaClass.simpleName}: ${t.message ?: "Failed to load diff"}",
                                "Agent Review Diff Error",
                            )
                        }
                    }
                }
            }
        })
    }

    companion object {
        fun getInstance(project: Project): ReviewDiffService = project.service()
    }
}

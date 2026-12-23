package com.alchitry.agentreview.service

import com.alchitry.agentreview.model.ChangedFile
import com.alchitry.agentreview.model.FileChangeStatus
import com.alchitry.agentreview.model.ReviewDetails
import com.intellij.diff.DiffContentFactory
import com.intellij.diff.DiffManager
import com.intellij.diff.chains.SimpleDiffRequestChain
import com.intellij.diff.requests.SimpleDiffRequest
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.fileTypes.FileTypeManager
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.Messages
import git4idea.repo.GitRepository

@Service(Service.Level.PROJECT)
class ReviewDiffService(private val project: Project) {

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

        val initialIndex = if (initialFile != null) {
            details.files.indexOfFirst { it.path == initialFile.path }.coerceAtLeast(0)
        } else {
            0
        }

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Loading diff for ${details.ref.relativePath}...",
            true,
        ) {
            override fun run(indicator: ProgressIndicator) {
                val refService = ReviewRefService.getInstance(project)
                val contentFactory = DiffContentFactory.getInstance()
                val fileTypeManager = FileTypeManager.getInstance()
                val baseRev = details.mergeBaseSha ?: details.baseRef
                val headRev = details.ref.commitHash

                val requests = details.files.mapIndexed { idx, file ->
                    indicator.checkCanceled()
                    indicator.fraction = idx.toDouble() / details.files.size.coerceAtLeast(1)
                    indicator.text2 = file.displayPath

                    val fileName = file.path.substringAfterLast('/')
                    val fileType = fileTypeManager.getFileTypeByFileName(fileName)

                    val leftContent = when (file.status) {
                        FileChangeStatus.ADDED -> contentFactory.createEmpty()
                        else -> {
                            val leftPath = file.oldPath ?: file.path
                            val text = refService.readFileAtRevision(repo, baseRev, leftPath)
                            if (text != null) {
                                contentFactory.create(project, text, fileType)
                            } else {
                                contentFactory.createEmpty()
                            }
                        }
                    }

                    val rightContent = when (file.status) {
                        FileChangeStatus.DELETED -> contentFactory.createEmpty()
                        else -> {
                            val text = refService.readFileAtRevision(repo, headRev, file.path)
                            if (text != null) {
                                contentFactory.create(project, text, fileType)
                            } else {
                                contentFactory.createEmpty()
                            }
                        }
                    }

                    val leftTitle = "${details.baseRef} (${baseRev.take(7)}) — ${file.oldPath ?: file.path}"
                    val rightTitle = "${details.ref.relativePath} (${details.ref.shortHash}) — ${file.path}"

                    SimpleDiffRequest(
                        "Agent Review: ${file.displayPath}",
                        leftContent,
                        rightContent,
                        leftTitle,
                        rightTitle,
                    )
                }

                val chain = SimpleDiffRequestChain(requests)
                chain.index = initialIndex

                ApplicationManager.getApplication().invokeLater {
                    if (!project.isDisposed) {
                        DiffManager.getInstance().showDiff(project, chain, com.intellij.diff.DiffDialogHints.DEFAULT)
                    }
                }
            }
        })
    }

    companion object {
        fun getInstance(project: Project): ReviewDiffService = project.service()
    }
}

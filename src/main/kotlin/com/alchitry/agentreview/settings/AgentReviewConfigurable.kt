package com.alchitry.agentreview.settings

import com.alchitry.agentreview.service.AgentReviewPollingService
import com.intellij.openapi.fileChooser.FileChooserDescriptorFactory
import com.intellij.openapi.options.BoundConfigurable
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogPanel
import com.intellij.ui.dsl.builder.AlignX
import com.intellij.ui.dsl.builder.bindIntText
import com.intellij.ui.dsl.builder.bindSelected
import com.intellij.ui.dsl.builder.bindText
import com.intellij.ui.dsl.builder.panel

class AgentReviewConfigurable(private val project: Project) : BoundConfigurable("Agent Review Queue") {

    private val settings get() = AgentReviewSettings.getInstance(project)

    override fun createPanel(): DialogPanel {
        val state = settings.state
        return panel {
            group("Git Review Refs") {
                row("Remote name:") {
                    textField()
                        .bindText(state::remoteName)
                        .comment("Git remote hosting custom review refs (default: origin)")
                        .align(AlignX.FILL)
                }
                row("Ref prefix:") {
                    textField()
                        .bindText(state::refPrefix)
                        .comment("Custom ref namespace on the remote (default: refs/review/)")
                        .align(AlignX.FILL)
                }
                row("Diff base ref:") {
                    textField()
                        .bindText(state::baseRef)
                        .comment("Base branch/ref used for diff previews (e.g. origin/main)")
                        .align(AlignX.FILL)
                }
            }

            group("Persistent Review Worktree") {
                row("Worktree directory:") {
                    textFieldWithBrowseButton(
                        FileChooserDescriptorFactory.createSingleFolderDescriptor()
                            .withTitle("Select Review Worktree Directory"),
                        project,
                    )
                        .bindText(state::worktreePath)
                        .comment("Leave empty to use ../<repo-name>-review automatically")
                        .align(AlignX.FILL)
                }
                row("Quick run/test command:") {
                    textField()
                        .bindText(state::runCommand)
                        .comment("Executed immediately when clicking Run in the review worktree (e.g. cargo run, cargo test)")
                        .align(AlignX.FILL)
                }
            }

            group("Sync & Workflow") {
                row("Auto-fetch interval (seconds):") {
                    intTextField(0..86400)
                        .bindIntText(state::pollIntervalSeconds)
                        .comment("Set to 0 to disable automatic background polling")
                }
                row {
                    checkBox("Notify when new or updated ready/* review refs arrive")
                        .bindSelected(state::notifyOnReadyUpdates)
                }
                row {
                    checkBox("Delete remote review ref after promoting to a branch")
                        .bindSelected(state::deleteRefAfterPromote)
                }
            }
        }
    }

    override fun apply() {
        super.apply()
        AgentReviewPollingService.getInstance(project).reschedule()
    }
}

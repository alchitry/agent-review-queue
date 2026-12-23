package com.alchitry.agentreview.ui

import com.alchitry.agentreview.git.ReviewRefParser
import com.alchitry.agentreview.model.ReviewRef
import com.alchitry.agentreview.model.ReviewState
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBPanel
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import javax.swing.BoxLayout
import javax.swing.JComponent

class RequestReworkDialog(
    project: Project,
    private val ref: ReviewRef,
    remotePrefix: String,
) : DialogWrapper(project, true) {

    private val targetRemoteRef = ReviewRefParser.buildRemoteRefPath(remotePrefix, ReviewState.REWORK, ref.slug)

    private val feedbackArea = JBTextArea(6, 56).apply {
        lineWrap = true
        wrapStyleWord = true
        border = JBUI.Borders.empty(6)
    }

    private val copyPromptCheckbox = JBCheckBox("Copy rework instructions for agent to clipboard", true)

    val feedback: String
        get() = feedbackArea.text.trim()

    val copyPromptToClipboard: Boolean
        get() = copyPromptCheckbox.isSelected

    init {
        title = "Mark Ref as Needs Rework"
        setOKButtonText("Mark as Needs Rework")
        init()
    }

    override fun createCenterPanel(): JComponent {
        val header = JBPanel<JBPanel<*>>().apply {
            layout = BoxLayout(this, BoxLayout.Y_AXIS)
            border = JBUI.Borders.emptyBottom(8)
            add(JBLabel("Move ${ref.remoteRefName}  →  $targetRemoteRef"))
            add(JBLabel("Feedback (optional — stored as a lightweight review commit on the rework ref so the agent sees it in git log -1):").apply {
                border = JBUI.Borders.emptyTop(6)
            })
        }

        val bottom = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            border = JBUI.Borders.emptyTop(8)
            add(copyPromptCheckbox, BorderLayout.WEST)
        }

        return JBPanel<JBPanel<*>>(BorderLayout()).apply {
            add(header, BorderLayout.NORTH)
            add(JBScrollPane(feedbackArea), BorderLayout.CENTER)
            add(bottom, BorderLayout.SOUTH)
        }
    }

    override fun getPreferredFocusedComponent(): JComponent = feedbackArea
}

package com.alchitry.agentreview.ui

import com.alchitry.agentreview.model.ReviewRef
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.DialogWrapper
import com.intellij.ui.CheckBoxList
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBPanel
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextField
import com.intellij.util.ui.JBUI
import java.awt.BorderLayout
import java.awt.Dimension
import java.awt.FlowLayout
import java.awt.GridBagConstraints
import java.awt.GridBagLayout
import java.awt.event.ActionEvent
import javax.swing.AbstractAction
import javax.swing.Action
import javax.swing.JButton
import javax.swing.JComponent

enum class BatchIntegrateAction {
    COPY_INTEGRATOR_PROMPT,
    MERGE_LOCALLY,
    DELETE_APPROVED_REFS,
}

class BatchIntegrateDialog(
    project: Project,
    private val approvedRefs: List<ReviewRef>,
    defaultBaseRef: String,
    defaultBatchName: String,
) : DialogWrapper(project, true) {

    private val baseRefField = JBTextField(defaultBaseRef, 28)
    private val batchNameField = JBTextField(defaultBatchName, 28)
    private val checkBoxList = CheckBoxList<ReviewRef>()
    private val countLabel = JBLabel("")

    var chosenAction: BatchIntegrateAction? = null
        private set

    val baseRef: String
        get() = baseRefField.text.trim()

    val batchName: String
        get() = batchNameField.text.trim()

    fun selectedRefs(): List<ReviewRef> =
        approvedRefs.filter { checkBoxList.isItemSelected(it) }

    init {
        title = "Integrate Approved Review Refs (${approvedRefs.size})"
        for (ref in approvedRefs) {
            checkBoxList.addItem(ref, "${ref.slug} (${ref.shortHash}) — ${ref.subject}", true)
        }
        checkBoxList.setCheckBoxListListener { _, _ -> updateCount() }
        updateCount()
        init()
    }

    private fun updateCount() {
        val count = selectedRefs().size
        countLabel.text = "$count of ${approvedRefs.size} approved ref(s) selected"
    }

    override fun createCenterPanel(): JComponent {
        val formPanel = JBPanel<JBPanel<*>>(GridBagLayout()).apply {
            border = JBUI.Borders.emptyBottom(8)
            val gbc = GridBagConstraints().apply {
                fill = GridBagConstraints.HORIZONTAL
                insets = JBUI.insets(3, 0, 3, 6)
            }

            gbc.gridx = 0
            gbc.gridy = 0
            gbc.weightx = 0.0
            add(JBLabel("Base ref:"), gbc)

            gbc.gridx = 1
            gbc.weightx = 1.0
            add(baseRefField, gbc)

            gbc.gridx = 0
            gbc.gridy = 1
            gbc.weightx = 0.0
            add(JBLabel("Batch / branch name:"), gbc)

            gbc.gridx = 1
            gbc.weightx = 1.0
            add(batchNameField, gbc)
        }

        val listHeader = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            border = JBUI.Borders.emptyBottom(4)
            add(countLabel, BorderLayout.WEST)
            val buttons = JBPanel<JBPanel<*>>(FlowLayout(FlowLayout.RIGHT, 4, 0)).apply {
                add(JButton("Select All").apply {
                    addActionListener {
                        approvedRefs.forEach { checkBoxList.setItemSelected(it, true) }
                        checkBoxList.repaint()
                        updateCount()
                    }
                })
                add(JButton("Select None").apply {
                    addActionListener {
                        approvedRefs.forEach { checkBoxList.setItemSelected(it, false) }
                        checkBoxList.repaint()
                        updateCount()
                    }
                })
            }
            add(buttons, BorderLayout.EAST)
        }

        val listContainer = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            add(listHeader, BorderLayout.NORTH)
            add(JBScrollPane(checkBoxList).apply {
                preferredSize = Dimension(620, 260)
            }, BorderLayout.CENTER)
        }

        val hintLabel = JBLabel(
            "Tip: Copy Integrator Prompt to let a remote agent merge & verify the batch, " +
                "or Merge Locally in Worktree to resolve and test on desktop.",
        ).apply {
            border = JBUI.Borders.emptyTop(8)
        }

        return JBPanel<JBPanel<*>>(BorderLayout()).apply {
            add(formPanel, BorderLayout.NORTH)
            add(listContainer, BorderLayout.CENTER)
            add(hintLabel, BorderLayout.SOUTH)
        }
    }

    override fun createActions(): Array<Action> = arrayOf(
        makeAction("Copy Integrator Prompt", BatchIntegrateAction.COPY_INTEGRATOR_PROMPT, isDefault = true),
        makeAction("Merge Locally in Worktree", BatchIntegrateAction.MERGE_LOCALLY),
        makeAction("Delete Checked Refs", BatchIntegrateAction.DELETE_APPROVED_REFS),
        cancelAction,
    )

    private fun makeAction(
        label: String,
        actionType: BatchIntegrateAction,
        isDefault: Boolean = false,
    ): Action = object : AbstractAction(label) {
        init {
            if (isDefault) {
                putValue(DEFAULT_ACTION, true)
            }
        }

        override fun actionPerformed(e: ActionEvent?) {
            if (selectedRefs().isEmpty()) return
            chosenAction = actionType
            close(OK_EXIT_CODE)
        }
    }
}

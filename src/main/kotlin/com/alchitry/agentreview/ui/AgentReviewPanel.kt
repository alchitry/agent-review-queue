package com.alchitry.agentreview.ui

import com.alchitry.agentreview.git.ReviewRefParser
import com.alchitry.agentreview.model.ChangedFile
import com.alchitry.agentreview.model.FileChangeStatus
import com.alchitry.agentreview.model.ReviewDetails
import com.alchitry.agentreview.model.ReviewRef
import com.alchitry.agentreview.model.ReviewState
import com.alchitry.agentreview.model.WorktreeStatus
import com.alchitry.agentreview.service.AgentReviewPollingService
import com.alchitry.agentreview.service.ReviewDiffService
import com.alchitry.agentreview.service.ReviewRefService
import com.alchitry.agentreview.service.WorktreeService
import com.alchitry.agentreview.settings.AgentReviewConfigurable
import com.alchitry.agentreview.settings.AgentReviewSettings
import com.intellij.icons.AllIcons
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.actionSystem.ActionManager
import com.intellij.openapi.actionSystem.ActionUpdateThread
import com.intellij.openapi.actionSystem.AnAction
import com.intellij.openapi.actionSystem.AnActionEvent
import com.intellij.openapi.actionSystem.DefaultActionGroup
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.ide.CopyPasteManager
import com.intellij.openapi.options.ShowSettingsUtil
import com.intellij.openapi.progress.ProgressIndicator
import com.intellij.openapi.progress.ProgressManager
import com.intellij.openapi.progress.Task
import com.intellij.openapi.project.Project
import com.intellij.openapi.ui.ComboBox
import com.intellij.openapi.ui.Messages
import com.intellij.openapi.ui.SimpleToolWindowPanel
import com.intellij.ui.ColoredListCellRenderer
import com.intellij.ui.ColoredTableCellRenderer
import com.intellij.ui.DocumentAdapter
import com.intellij.ui.JBColor
import com.intellij.ui.JBSplitter
import com.intellij.ui.SimpleTextAttributes
import com.intellij.ui.components.JBCheckBox
import com.intellij.ui.components.JBLabel
import com.intellij.ui.components.JBList
import com.intellij.ui.components.JBPanel
import com.intellij.ui.components.JBScrollPane
import com.intellij.ui.components.JBTextArea
import com.intellij.ui.table.JBTable
import com.intellij.util.Alarm
import com.intellij.util.ui.JBUI
import git4idea.repo.GitRepository
import git4idea.repo.GitRepositoryChangeListener
import java.awt.BorderLayout
import java.awt.FlowLayout
import java.awt.Font
import java.awt.datatransfer.StringSelection
import java.awt.event.InputEvent
import java.awt.event.KeyAdapter
import java.awt.event.KeyEvent
import java.awt.event.MouseAdapter
import java.awt.event.MouseEvent
import javax.swing.BoxLayout
import javax.swing.DefaultListModel
import javax.swing.JButton
import javax.swing.JComponent
import javax.swing.JList
import javax.swing.JMenuItem
import javax.swing.JPanel
import javax.swing.JPopupMenu
import javax.swing.JTable
import javax.swing.KeyStroke
import javax.swing.ListSelectionModel
import javax.swing.RowSorter
import javax.swing.SortOrder
import javax.swing.event.DocumentEvent
import javax.swing.table.AbstractTableModel
import javax.swing.table.TableRowSorter
import javax.swing.text.DefaultEditorKit

private enum class QueueFilter(val label: String) {
    READY("Ready"),
    APPROVED("Approved"),
    MERGED("Merged"),
    REWORK("Rework"),
    WIP("WIP"),
    ALL("All States");

    override fun toString(): String = label

    fun matches(ref: ReviewRef): Boolean = when (this) {
        READY -> ref.state == ReviewState.READY
        APPROVED -> ref.state == ReviewState.APPROVED
        MERGED -> ref.state == ReviewState.MERGED
        ALL -> true
        WIP -> ref.state == ReviewState.WIP
        REWORK -> ref.state == ReviewState.REWORK
    }
}

class AgentReviewPanel(
    private val project: Project,
    parentDisposable: Disposable,
) : SimpleToolWindowPanel(true, true) {

    private val logger = Logger.getInstance(AgentReviewPanel::class.java)
    private val refService get() = ReviewRefService.getInstance(project)
    private val worktreeService get() = WorktreeService.getInstance(project)
    private val diffService get() = ReviewDiffService.getInstance(project)
    private val settings get() = AgentReviewSettings.getInstance(project)

    private var allRefs: List<ReviewRef> = emptyList()
    private var currentFilter: QueueFilter = QueueFilter.ALL
    private var currentDetails: ReviewDetails? = null
    private var currentWorktreeStatus: WorktreeStatus? = null
    private val reworkDrafts = mutableMapOf<String, String>()
    private data class PendingLocalMerge(
        val ref: ReviewRef,
        val branch: String,
    )

    private var activeDraftSlug: String? = null
    private var updatingNotesProgrammatically = false
    private var suppressingSelectionEvents = false
    @Volatile
    private var pendingConflictMerge: PendingLocalMerge? = null
    private val checkingPendingMerge = java.util.concurrent.atomic.AtomicBoolean(false)
    private val gitChangeAlarm = Alarm(Alarm.ThreadToUse.SWING_THREAD, parentDisposable)

    private val tableModel = ReviewTableModel()
    private val refsTable = JBTable(tableModel)

    private val headerTitleLabel = JBLabel("Select a review ref to inspect").apply {
        font = font.deriveFont(Font.BOLD, font.size2D + 1f)
    }
    private val headerMetaLabel = JBLabel("")
    private val approvedBanner = JBLabel("Approved — queued for batch integration").apply {
        isOpaque = true
        background = JBColor(0xD1E7DD, 0x103B2A)
        foreground = JBColor(0x0F5132, 0x86EFAC)
        border = JBUI.Borders.empty(6, 8)
        isVisible = false
    }
    private val mergedBanner = JBLabel("Merged — safe to delete").apply {
        isOpaque = true
        background = JBColor(0xEDE9FE, 0x2E1A47)
        foreground = JBColor(0x5B21B6, 0xD8B4FE)
        border = JBUI.Borders.empty(6, 8)
        isVisible = false
    }
    private val reworkBanner = JBLabel("").apply {
        isOpaque = true
        background = JBColor(0xFFE8CC, 0x4A2500)
        foreground = JBColor(0x9A3412, 0xFDBA74)
        border = JBUI.Borders.empty(6, 8)
        isVisible = false
    }
    private val warningBanner = JBLabel("").apply {
        isOpaque = true
        background = JBColor(0xFFF3CD, 0x4E3A00)
        foreground = JBColor(0x664D03, 0xFFE082)
        border = JBUI.Borders.empty(6, 8)
        isVisible = false
    }
    private val commitBodyArea = JBTextArea().apply {
        isEditable = false
        lineWrap = true
        wrapStyleWord = true
        border = JBUI.Borders.empty(6)
    }
    private val filesListModel = DefaultListModel<ChangedFile>()
    private val filesList = JBList(filesListModel)
    private val reworkNotesLabel = JBLabel("Rework notes (optional):").apply {
        border = JBUI.Borders.empty(4, 8, 2, 8)
    }
    private val reworkNotesArea = JBTextArea(3, 40).apply {
        lineWrap = true
        wrapStyleWord = true
        border = JBUI.Borders.empty(6)
        emptyText.text = "Jot down rework notes while inspecting code (saved per ref)..."
        isEnabled = false
    }
    private val copyReworkPromptCheckBox = JBCheckBox("Copy agent prompt", true)
    private val clearNotesButton = JButton("Clear").apply {
        isEnabled = false
        addActionListener { clearReworkNotesForActiveRef() }
    }
    private val statusBarLabel = JBLabel("Review worktree: checking...")

    private val diffButton = JButton("Diff", AllIcons.Actions.Diff).apply {
        addActionListener { openDiffForSelected(null) }
    }
    private val checkoutButton = JButton("Checkout in Worktree", AllIcons.Actions.CheckOut).apply {
        addActionListener { checkoutSelectedInWorktree() }
    }
    private val openWindowButton = JButton("Open Window", AllIcons.Nodes.Folder).apply {
        addActionListener { openWorktreeWindow() }
    }
    private val runCommandButton = JButton("Run Command", AllIcons.Actions.Execute).apply {
        addActionListener { runConfiguredCommand() }
    }
    private val approveButton = JButton("Approve", AllIcons.Actions.Checked).apply {
        addActionListener { moveSelectedToState(ReviewState.APPROVED) }
    }
    private val reworkButton = JButton("Needs Rework", AllIcons.Actions.Undo).apply {
        toolTipText = "Move selected ref to rework/ and attach any notes entered above"
        addActionListener { requestReworkForSelected() }
    }
    private val markReadyButton = JButton("Mark Ready", AllIcons.Actions.Forward).apply {
        addActionListener { moveSelectedToState(ReviewState.READY) }
    }
    private val promoteButton = JButton("Promote...", AllIcons.Vcs.Push).apply {
        addActionListener { promoteSelectedToBranch() }
    }
    private val mergeLocalButton = JButton("Merge Locally", AllIcons.Vcs.Merge).apply {
        toolTipText = "Merge selected review ref into your current local branch without creating a remote batch branch"
        addActionListener { mergeSelectedIntoLocalBranch() }
    }
    private val deleteRefButton = JButton("Delete Ref", AllIcons.Actions.GC).apply {
        toolTipText = "Delete this merged review ref from the remote"
        isVisible = false
        addActionListener { discardSelectedRef() }
    }
    private val integrateApprovedButton = JButton("Integrate Approved (0)...", AllIcons.Vcs.Merge).apply {
        toolTipText = "Copy an integrator prompt or merge all approved refs into a single batch branch"
        isEnabled = false
        addActionListener { openBatchIntegrateDialog() }
    }
    private val reworkAllButton = JButton("Copy Rework All (0)", AllIcons.Actions.Copy).apply {
        toolTipText = "Copy a ready-to-paste prompt to rework all pending rework/* refs in parallel on your local machine"
        isVisible = false
        isEnabled = false
        addActionListener { copyParallelReworkPrompt() }
    }
    private val cleanUpMergedButton = JButton("Clean Up Merged (0)...", AllIcons.Actions.GC).apply {
        toolTipText = "Delete all merged review refs from the remote in one push"
        isVisible = false
        isEnabled = false
        addActionListener { cleanUpMergedRefs() }
    }

    private val filterCombo = ComboBox(QueueFilter.entries.toTypedArray()).apply {
        selectedItem = currentFilter
        addActionListener {
            currentFilter = selectedItem as? QueueFilter ?: QueueFilter.ALL
            applyFilter()
        }
    }

    init {
        configureToolbar()
        configureTable()
        configureFilesList()
        configureReworkNotes()
        buildLayout()
        updateQuickButtons()

        AgentReviewPollingService.getInstance(project).addListener(parentDisposable) { refs ->
            ApplicationManager.getApplication().invokeLater {
                if (!project.isDisposed) {
                    updateRefsList(refs)
                }
            }
        }

        project.messageBus.connect(parentDisposable).subscribe(
            GitRepository.GIT_REPO_CHANGE,
            GitRepositoryChangeListener {
                gitChangeAlarm.cancelAllRequests()
                gitChangeAlarm.addRequest(
                    {
                        if (!project.isDisposed) {
                            handleGitRepositoryChanged()
                        }
                    },
                    400,
                )
            },
        )

        refreshFromLocalAndRemote(fetchRemote = false)
    }

    private fun configureReworkNotes() {
        // Ensure both Enter and Shift+Enter insert a newline and are consumed inside the text box
        // instead of bubbling up to IDE shortcuts or buttons.
        val notesInputMap = reworkNotesArea.getInputMap(JComponent.WHEN_FOCUSED)
        notesInputMap.put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0), DefaultEditorKit.insertBreakAction)
        notesInputMap.put(
            KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.SHIFT_DOWN_MASK),
            DefaultEditorKit.insertBreakAction,
        )

        // Only submit rework via explicit button click, never via Enter.
        reworkButton.isDefaultCapable = false
        val buttonInputMap = reworkButton.getInputMap(JComponent.WHEN_FOCUSED)
        buttonInputMap.put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, 0), "none")
        buttonInputMap.put(KeyStroke.getKeyStroke(KeyEvent.VK_ENTER, InputEvent.SHIFT_DOWN_MASK), "none")

        reworkNotesArea.document.addDocumentListener(object : DocumentAdapter() {
            override fun textChanged(e: DocumentEvent) {
                if (updatingNotesProgrammatically) return
                val slug = activeDraftSlug ?: return
                val text = reworkNotesArea.text
                if (text.isBlank()) {
                    reworkDrafts.remove(slug)
                } else {
                    reworkDrafts[slug] = text
                }
                updateReworkNotesHeader(selectedRef())
            }
        })
    }

    private fun configureToolbar() {
        val actions = DefaultActionGroup().apply {
            add(RefreshFetchAction())
            addSeparator()
            add(ShowDiffAction())
            add(CheckoutWorktreeAction())
            add(OpenWorktreeWindowAction())
            add(RunCommandAction())
            addSeparator()
            add(MoveStateAction(ReviewState.APPROVED, "Approve", AllIcons.Actions.Checked))
            add(RequestReworkAction())
            add(MoveStateAction(ReviewState.READY, "Mark Ready", AllIcons.Actions.Forward))
            add(MoveStateAction(ReviewState.MERGED, "Mark Merged", AllIcons.Vcs.Merge))
            add(MergeLocalBranchAction())
            add(PromoteBranchAction())
            add(PushWorktreeBackAction())
            add(DiscardRefAction())
            addSeparator()
            add(CopyRefAction())
            add(OpenSettingsAction())
        }

        val actionToolbar = ActionManager.getInstance()
            .createActionToolbar("AgentReviewQueueToolbar", actions, true)
        actionToolbar.targetComponent = this

        val toolbarWrapper = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            add(actionToolbar.component, BorderLayout.CENTER)
            val rightPanel = JBPanel<JBPanel<*>>(FlowLayout(FlowLayout.RIGHT, 6, 2)).apply {
                add(reworkAllButton)
                add(cleanUpMergedButton)
                add(integrateApprovedButton)
                add(JBLabel("Filter:"))
                add(filterCombo)
            }
            add(rightPanel, BorderLayout.EAST)
        }
        toolbar = toolbarWrapper
    }

    private fun configureTable() {
        refsTable.setSelectionMode(ListSelectionModel.SINGLE_SELECTION)
        refsTable.setShowGrid(false)
        refsTable.emptyText.text = "No review refs found. Click Fetch or switch Filter to 'All States'."
        refsTable.setDefaultRenderer(Any::class.java, ReviewTableCellRenderer())
        refsTable.columnModel.getColumn(0).preferredWidth = 80
        refsTable.columnModel.getColumn(0).maxWidth = 100
        refsTable.columnModel.getColumn(1).preferredWidth = 190
        refsTable.columnModel.getColumn(2).preferredWidth = 110
        refsTable.columnModel.getColumn(2).maxWidth = 140
        refsTable.columnModel.getColumn(3).preferredWidth = 340

        val sorter = TableRowSorter(tableModel).apply {
            setComparator(0, Comparator.comparingInt<ReviewState> { it.sortOrder })
            setComparator(1, String.CASE_INSENSITIVE_ORDER)
            setComparator(2, Comparator.comparingLong<TimestampCell> { it.epochSeconds })
            setComparator(3, String.CASE_INSENSITIVE_ORDER)
            sortKeys = listOf(RowSorter.SortKey(2, SortOrder.DESCENDING))
        }
        refsTable.rowSorter = sorter

        refsTable.selectionModel.addListSelectionListener { e ->
            if (!e.valueIsAdjusting && !suppressingSelectionEvents) {
                val ref = selectedRef()
                syncReworkNotesForSelection(ref)
                updateQuickButtons()
                if (ref != null) {
                    loadDetailsFor(ref)
                } else {
                    clearDetails()
                }
            }
        }

        refsTable.addMouseListener(object : MouseAdapter() {
            override fun mouseClicked(e: MouseEvent) {
                if (e.clickCount == 2 && !e.isPopupTrigger) {
                    openDiffForSelected(null)
                }
            }

            override fun mousePressed(e: MouseEvent) = maybeShowContextMenu(e)
            override fun mouseReleased(e: MouseEvent) = maybeShowContextMenu(e)
        })
    }

    private fun maybeShowContextMenu(e: MouseEvent) {
        if (!e.isPopupTrigger) return
        val row = refsTable.rowAtPoint(e.point)
        if (row >= 0 && row != refsTable.selectedRow) {
            refsTable.setRowSelectionInterval(row, row)
        }
        val ref = selectedRef() ?: return

        val popup = JPopupMenu().apply {
            add(JMenuItem("Show Diff", AllIcons.Actions.Diff).apply {
                isEnabled = currentDetails != null
                addActionListener { openDiffForSelected(null) }
            })
            add(JMenuItem("Checkout in Worktree", AllIcons.Actions.CheckOut).apply {
                addActionListener { checkoutSelectedInWorktree() }
            })
            add(JMenuItem("Checkout & Open Window", AllIcons.Nodes.Folder).apply {
                addActionListener { openWorktreeWindow() }
            })
            val configured = settings.state.runCommand.trim().ifEmpty { "cargo test" }
            add(JMenuItem("Run ($configured)", AllIcons.Actions.Execute).apply {
                addActionListener { runConfiguredCommand(promptForCommand = false) }
            })
            add(JMenuItem("Run Custom Command...", AllIcons.Actions.Execute).apply {
                addActionListener { runConfiguredCommand(promptForCommand = true) }
            })
            addSeparator()
            if (ref.state != ReviewState.APPROVED && ref.state != ReviewState.MERGED) {
                add(JMenuItem("Approve (Queue for Batch Merge)", AllIcons.Actions.Checked).apply {
                    addActionListener { moveSelectedToState(ReviewState.APPROVED) }
                })
            }
            if (ref.state != ReviewState.MERGED) {
                add(JMenuItem("Mark Merged", AllIcons.Vcs.Merge).apply {
                    addActionListener { moveSelectedToState(ReviewState.MERGED) }
                })
            }
            add(JMenuItem("Mark as Needs Rework", AllIcons.Actions.Undo).apply {
                addActionListener { requestReworkForSelected() }
            })
            if (ref.state != ReviewState.READY && !ref.isMergedIntoBase) {
                add(JMenuItem("Mark Ready", AllIcons.Actions.Forward).apply {
                    addActionListener { moveSelectedToState(ReviewState.READY) }
                })
            }
            val approvedCount = allRefs.count { it.state == ReviewState.APPROVED }
            if (approvedCount > 0) {
                add(JMenuItem("Integrate Approved ($approvedCount)...", AllIcons.Vcs.Merge).apply {
                    addActionListener { openBatchIntegrateDialog() }
                })
            }
            val reworkCount = allRefs.count { it.state == ReviewState.REWORK }
            if (reworkCount > 0) {
                add(JMenuItem("Copy Rework All ($reworkCount) Prompt", AllIcons.Actions.Copy).apply {
                    addActionListener { copyParallelReworkPrompt() }
                })
            }
            val mergedCount = allRefs.count { it.state == ReviewState.MERGED }
            if (mergedCount > 0) {
                add(JMenuItem("Clean Up Merged ($mergedCount)...", AllIcons.Actions.GC).apply {
                    addActionListener { cleanUpMergedRefs() }
                })
            }
            if (ref.state != ReviewState.MERGED) {
                val localBranch = refService.primaryRepository()?.currentBranchName?.takeIf { it.isNotBlank() }
                val mergeLabel = if (localBranch != null) "Merge into $localBranch..." else "Merge into Local Branch..."
                add(JMenuItem(mergeLabel, AllIcons.Vcs.Merge).apply {
                    addActionListener { mergeSelectedIntoLocalBranch() }
                })
            }
            add(JMenuItem("Promote to Branch...", AllIcons.Vcs.Push).apply {
                addActionListener { promoteSelectedToBranch() }
            })
            if (currentWorktreeStatus?.exists == true) {
                add(JMenuItem("Push Worktree Tweaks Back", AllIcons.Actions.Upload).apply {
                    addActionListener { pushWorktreeBackToSelectedRef() }
                })
            }
            addSeparator()
            add(JMenuItem("Copy Ref Name", AllIcons.Actions.Copy).apply {
                addActionListener { copyRefName(ref) }
            })
            add(JMenuItem("Copy Rework Prompt for Agent", AllIcons.Actions.Copy).apply {
                addActionListener { copyReworkPrompt(ref, ref.reworkReason) }
            })
            add(JMenuItem("Discard Ref", AllIcons.Actions.GC).apply {
                addActionListener { discardSelectedRef() }
            })
        }
        popup.show(e.component, e.x, e.y)
    }

    private fun configureFilesList() {
        filesList.emptyText.text = "No changed files"
        filesList.cellRenderer = object : ColoredListCellRenderer<ChangedFile>() {
            override fun customizeCellRenderer(
                list: JList<out ChangedFile>,
                value: ChangedFile?,
                index: Int,
                selected: Boolean,
                hasFocus: Boolean,
            ) {
                if (value == null) return
                val badgeColor = when (value.status) {
                    FileChangeStatus.ADDED -> JBColor(0x1E7E34, 0x6AAB73)
                    FileChangeStatus.MODIFIED -> JBColor(0x0B5ED7, 0x6CB6FF)
                    FileChangeStatus.DELETED -> JBColor(0xC82333, 0xF47067)
                    FileChangeStatus.RENAMED, FileChangeStatus.COPIED -> JBColor(0x8A4B08, 0xD29922)
                    else -> JBColor.GRAY
                }
                append("[${value.status.code}] ", SimpleTextAttributes(SimpleTextAttributes.STYLE_BOLD, badgeColor))
                append(value.displayPath, SimpleTextAttributes.REGULAR_ATTRIBUTES)
                if (value.isSensitiveBuildFile) {
                    append(
                        "  [build/script]",
                        SimpleTextAttributes(SimpleTextAttributes.STYLE_BOLD, JBColor(0xB45309, 0xF59E0B)),
                    )
                }
            }
        }

        filesList.addMouseListener(object : MouseAdapter() {
            override fun mouseClicked(e: MouseEvent) {
                if (e.clickCount == 2 && !e.isPopupTrigger) {
                    val file = fileAtPoint(e) ?: filesList.selectedValue ?: return
                    openDiffForSelected(file)
                }
            }

            override fun mousePressed(e: MouseEvent) = maybeShowFileContextMenu(e)
            override fun mouseReleased(e: MouseEvent) = maybeShowFileContextMenu(e)
        })
        filesList.addKeyListener(object : KeyAdapter() {
            override fun keyPressed(e: KeyEvent) {
                if (e.keyCode == KeyEvent.VK_ENTER) {
                    val file = filesList.selectedValue ?: return
                    openDiffForSelected(file)
                }
            }
        })
    }

    private fun fileAtPoint(e: MouseEvent): ChangedFile? {
        val idx = filesList.locationToIndex(e.point)
        if (idx < 0 || idx >= filesListModel.size()) return null
        val bounds = filesList.getCellBounds(idx, idx) ?: return null
        if (!bounds.contains(e.point)) return null
        filesList.selectedIndex = idx
        return filesListModel.getElementAt(idx)
    }

    private fun maybeShowFileContextMenu(e: MouseEvent) {
        if (!e.isPopupTrigger) return
        val file = fileAtPoint(e) ?: filesList.selectedValue ?: return
        val popup = JPopupMenu().apply {
            add(JMenuItem("Show File Diff (${file.path.substringAfterLast('/')})", AllIcons.Actions.Diff).apply {
                addActionListener { openDiffForSelected(file) }
            })
            add(JMenuItem("Show Full Branch Diff", AllIcons.Actions.Diff).apply {
                addActionListener { openDiffForSelected(null) }
            })
        }
        popup.show(e.component, e.x, e.y)
    }

    private fun buildLayout() {
        val bannersPanel = JBPanel<JBPanel<*>>().apply {
            layout = BoxLayout(this, BoxLayout.Y_AXIS)
            add(approvedBanner)
            add(mergedBanner)
            add(reworkBanner)
            add(warningBanner)
        }

        val headerPanel = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            border = JBUI.Borders.empty(6, 8)
            add(headerTitleLabel, BorderLayout.NORTH)
            add(headerMetaLabel, BorderLayout.CENTER)
            add(bannersPanel, BorderLayout.SOUTH)
        }

        val quickButtons = JBPanel<JBPanel<*>>(FlowLayout(FlowLayout.LEFT, 6, 4)).apply {
            add(diffButton)
            add(checkoutButton)
            add(openWindowButton)
            add(runCommandButton)
            add(approveButton)
            add(markReadyButton)
            add(mergeLocalButton)
            add(promoteButton)
            add(deleteRefButton)
        }

        val detailsBodySplitter = JBSplitter(true, 0.42f).apply {
            firstComponent = JBScrollPane(commitBodyArea)
            secondComponent = JBPanel<JBPanel<*>>(BorderLayout()).apply {
                add(JBLabel("Changed files (double-click to view diff):").apply {
                    border = JBUI.Borders.empty(4, 8)
                }, BorderLayout.NORTH)
                add(JBScrollPane(filesList), BorderLayout.CENTER)
            }
        }

        val reworkControlsRow = JBPanel<JBPanel<*>>(FlowLayout(FlowLayout.LEFT, 6, 4)).apply {
            add(reworkButton)
            add(clearNotesButton)
            add(copyReworkPromptCheckBox)
        }

        val reworkNotesPanel = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            add(reworkNotesLabel, BorderLayout.NORTH)
            add(JBScrollPane(reworkNotesArea), BorderLayout.CENTER)
            add(reworkControlsRow, BorderLayout.SOUTH)
        }

        val rightBodySplitter = JBSplitter(true, 0.70f).apply {
            firstComponent = detailsBodySplitter
            secondComponent = reworkNotesPanel
        }

        val rightPane = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            val top = JBPanel<JBPanel<*>>(BorderLayout()).apply {
                add(headerPanel, BorderLayout.NORTH)
                add(quickButtons, BorderLayout.SOUTH)
            }
            add(top, BorderLayout.NORTH)
            add(rightBodySplitter, BorderLayout.CENTER)
        }

        val mainSplitter = JBSplitter(false, 0.48f).apply {
            firstComponent = JBScrollPane(refsTable)
            secondComponent = rightPane
        }

        val statusBar = JBPanel<JBPanel<*>>(BorderLayout()).apply {
            border = JBUI.Borders.empty(4, 8)
            add(statusBarLabel, BorderLayout.WEST)
        }

        val contentRoot = JPanel(BorderLayout()).apply {
            add(mainSplitter, BorderLayout.CENTER)
            add(statusBar, BorderLayout.SOUTH)
        }
        setContent(contentRoot)
    }

    private fun syncReworkNotesForSelection(ref: ReviewRef?) {
        updatingNotesProgrammatically = true
        try {
            activeDraftSlug = ref?.slug
            if (ref == null) {
                if (reworkNotesArea.text.isNotEmpty()) {
                    reworkNotesArea.text = ""
                }
                reworkNotesArea.isEnabled = false
            } else {
                val desired = reworkDrafts[ref.slug].orEmpty()
                if (reworkNotesArea.text != desired) {
                    reworkNotesArea.text = desired
                }
                reworkNotesArea.isEnabled = true
            }
            updateReworkNotesHeader(ref)
        } finally {
            updatingNotesProgrammatically = false
        }
    }

    private fun updateReworkNotesHeader(ref: ReviewRef?) {
        if (ref == null) {
            reworkNotesLabel.text = "Rework notes (select a ref to take notes):"
            clearNotesButton.isEnabled = false
            return
        }
        val hasDraft = reworkNotesArea.text.isNotBlank()
        clearNotesButton.isEnabled = hasDraft
        val draftTag = if (hasDraft) " • unsent draft" else ""
        reworkNotesLabel.text = "Rework notes for ${ref.slug} (optional — non-blocking)$draftTag:"
    }

    private fun clearReworkNotesForActiveRef() {
        val slug = activeDraftSlug
        if (slug != null) {
            reworkDrafts.remove(slug)
        }
        updatingNotesProgrammatically = true
        try {
            reworkNotesArea.text = ""
        } finally {
            updatingNotesProgrammatically = false
        }
        updateReworkNotesHeader(selectedRef())
    }

    private fun updateQuickButtons() {
        val ref = selectedRef()
        val hasRef = ref != null
        val approvedCount = allRefs.count { it.state == ReviewState.APPROVED }
        val reworkCount = allRefs.count { it.state == ReviewState.REWORK }
        val mergedCount = allRefs.count { it.state == ReviewState.MERGED }
        val localBranch = refService.primaryRepository()?.currentBranchName?.takeIf { it.isNotBlank() }

        diffButton.isEnabled = currentDetails != null
        checkoutButton.isEnabled = hasRef
        openWindowButton.isEnabled = hasRef || currentWorktreeStatus?.exists == true
        openWindowButton.toolTipText = "Check out the selected ref (if needed) and open the review worktree in a separate window"
        runCommandButton.isEnabled = hasRef || currentWorktreeStatus?.exists == true
        val configuredCmd = settings.state.runCommand.trim().ifEmpty { "cargo test" }
        runCommandButton.toolTipText = "Check out the selected ref (if needed) and run '$configuredCmd' in review worktree (configure in Settings → Tools → Agent Review Queue)"
        approveButton.isVisible = ref == null || (ref.state != ReviewState.APPROVED && ref.state != ReviewState.MERGED)
        approveButton.isEnabled = ref != null && ref.state != ReviewState.APPROVED && ref.state != ReviewState.MERGED
        reworkButton.isEnabled = hasRef
        reworkButton.text = if (ref?.state == ReviewState.REWORK) "Add Rework Note" else "Needs Rework"
        markReadyButton.isVisible = ref != null && ref.state != ReviewState.READY && !ref.isMergedIntoBase
        markReadyButton.isEnabled = ref != null && ref.state != ReviewState.READY && !ref.isMergedIntoBase
        mergeLocalButton.text = if (localBranch != null) "Merge into $localBranch" else "Merge Locally"
        mergeLocalButton.toolTipText = if (localBranch != null) {
            "Merge selected review ref into your local '$localBranch' branch without creating a remote branch"
        } else {
            "Merge selected review ref into your current local branch (check out a branch first)"
        }
        mergeLocalButton.isVisible = ref == null || ref.state != ReviewState.MERGED
        mergeLocalButton.isEnabled = hasRef && ref?.state != ReviewState.MERGED
        promoteButton.isVisible = ref == null || ref.state != ReviewState.MERGED
        promoteButton.isEnabled = hasRef && ref?.state != ReviewState.MERGED
        deleteRefButton.isVisible = ref?.state == ReviewState.MERGED
        deleteRefButton.isEnabled = ref?.state == ReviewState.MERGED

        integrateApprovedButton.text = "Integrate Approved ($approvedCount)..."
        integrateApprovedButton.isEnabled = approvedCount > 0
        reworkAllButton.text = "Copy Rework All ($reworkCount)"
        reworkAllButton.isVisible = reworkCount > 0
        reworkAllButton.isEnabled = reworkCount > 0
        cleanUpMergedButton.text = "Clean Up Merged ($mergedCount)..."
        cleanUpMergedButton.isVisible = mergedCount > 0
        cleanUpMergedButton.isEnabled = mergedCount > 0
        updateReworkNotesHeader(ref)
    }

    private fun selectedRef(): ReviewRef? {
        val row = refsTable.selectedRow
        if (row < 0) return null
        val modelRow = refsTable.convertRowIndexToModel(row)
        return tableModel.refAt(modelRow)
    }

    private fun refreshFromLocalAndRemote(fetchRemote: Boolean) {
        val repo = refService.primaryRepository()
        if (repo == null) {
            statusBarLabel.text = "No Git repository detected in this project."
            if (fetchRemote) {
                notify("No Git Repository", "No Git repository was detected for this project.", NotificationType.WARNING)
            }
            return
        }

        if (fetchRemote) {
            statusBarLabel.text = "Fetching review refs from ${settings.state.remoteName}..."
        }

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            if (fetchRemote) "Fetching agent review refs..." else "Loading agent review refs...",
            true,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    var fetchError: String? = null
                    if (fetchRemote) {
                        refService.ensureFetchRefspec(repo)
                        val fetchRes = refService.fetchReviewRefs(repo)
                        if (!fetchRes.success) {
                            fetchError = fetchRes.errorMessage()
                        }
                    }
                    val refs = refService.listReviewRefs(repo)
                    val wtStatus = worktreeService.inspectStatus(repo, refs)

                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        currentWorktreeStatus = wtStatus
                        updateRefsList(refs)
                        updateWorktreeStatusBar(wtStatus)
                        updateQuickButtons()
                        if (fetchError != null) {
                            notify("Fetch failed", fetchError, NotificationType.WARNING)
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error refreshing agent review refs", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            notify("Refresh failed", t.message ?: t.javaClass.simpleName, NotificationType.ERROR)
                        }
                    }
                }
            }
        })
    }

    private fun updateRefsList(refs: List<ReviewRef>) {
        val previouslySelected = selectedRef()?.localRefName
        allRefs = refs
        applyFilter(previouslySelected)
        currentWorktreeStatus?.let { updateWorktreeStatusBar(it) }
    }

    private fun applyFilter(selectRefName: String? = selectedRef()?.localRefName) {
        val previousRef = selectedRef()
        val wasTypingInNotes = reworkNotesArea.isFocusOwner
        val filtered = allRefs.filter { currentFilter.matches(it) }

        suppressingSelectionEvents = true
        try {
            tableModel.setRefs(filtered, currentWorktreeStatus?.currentSha)
            if (filtered.isNotEmpty() && refsTable.rowCount > 0) {
                val viewIdx = if (selectRefName != null) {
                    val modelIdx = filtered.indexOfFirst { it.localRefName == selectRefName }
                    if (modelIdx >= 0) refsTable.convertRowIndexToView(modelIdx).takeIf { it >= 0 } ?: 0 else 0
                } else {
                    0
                }
                val clamped = viewIdx.coerceIn(0, refsTable.rowCount - 1)
                refsTable.setRowSelectionInterval(clamped, clamped)
            }
        } finally {
            suppressingSelectionEvents = false
        }

        val newSelected = selectedRef()
        if (newSelected == null) {
            clearDetails()
            updateQuickButtons()
            return
        }

        if (activeDraftSlug != newSelected.slug || !reworkNotesArea.isEnabled) {
            syncReworkNotesForSelection(newSelected)
        } else {
            updateReworkNotesHeader(newSelected)
        }

        val selectionChanged = previousRef == null ||
            previousRef.localRefName != newSelected.localRefName ||
            previousRef.commitHash != newSelected.commitHash ||
            previousRef.state != newSelected.state ||
            currentDetails?.ref?.localRefName != newSelected.localRefName

        if (selectionChanged) {
            loadDetailsFor(newSelected)
        }
        updateQuickButtons()

        if (wasTypingInNotes && activeDraftSlug == newSelected.slug && !reworkNotesArea.isFocusOwner) {
            reworkNotesArea.requestFocusInWindow()
        }
    }

    private fun loadDetailsFor(ref: ReviewRef) {
        val repo = refService.primaryRepository() ?: return
        headerTitleLabel.text = "${ref.relativePath}  (${ref.shortHash})"
        headerMetaLabel.text = "Loading diff details..."
        approvedBanner.isVisible = false
        mergedBanner.isVisible = false
        reworkBanner.isVisible = false
        warningBanner.isVisible = false

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Inspecting ${ref.relativePath}...",
            true,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val details = refService.loadDetails(repo, ref)
                    val wtStatus = worktreeService.inspectStatus(repo, allRefs)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        currentWorktreeStatus = wtStatus
                        updateWorktreeStatusBar(wtStatus)
                        if (selectedRef()?.localRefName == ref.localRefName) {
                            renderDetails(details)
                        }
                        updateQuickButtons()
                    }
                } catch (t: Throwable) {
                    logger.warn("Error loading details for ${ref.relativePath}", t)
                }
            }
        })
    }

    private fun renderDetails(details: ReviewDetails) {
        currentDetails = details
        val ref = details.ref
        headerTitleLabel.text = "${ref.relativePath}  (${ref.shortHash})"

        val statPart = details.shortStat.ifEmpty { "${details.files.size} file(s) changed" }
        headerMetaLabel.text = "Author: ${ref.authorName} • Updated ${ref.relativeDate} • vs ${details.baseRef} ($statPart)"

        approvedBanner.isVisible = ref.state == ReviewState.APPROVED

        if (ref.state == ReviewState.MERGED) {
            mergedBanner.text = when {
                ref.isMergedIntoBase && ref.isMergedLocallyOnly ->
                    "Merged into local branch (not yet pushed to ${settings.state.remoteName}) (${ref.remoteRefName}) — push when ready"
                ref.isMergedIntoBase ->
                    "Merged into ${details.baseRef} (${ref.remoteRefName}) — safe to delete"
                else ->
                    "Marked as Merged (${ref.remoteRefName}) — safe to delete"
            }
            mergedBanner.isVisible = true
        } else {
            mergedBanner.isVisible = false
        }

        if (ref.state == ReviewState.REWORK) {
            val reason = ref.reworkReason?.takeIf { it.isNotBlank() }
            reworkBanner.text = if (reason != null) "Needs Rework: $reason" else "Marked as Needs Rework"
            reworkBanner.isVisible = true
        } else {
            reworkBanner.isVisible = false
        }

        val sensitive = details.sensitiveFiles
        if (sensitive.isNotEmpty()) {
            warningBanner.text = "Build/script files modified (${sensitive.size}): " +
                sensitive.joinToString(", ") { it.path } + " — inspect diff before running locally."
            warningBanner.isVisible = true
        } else {
            warningBanner.isVisible = false
        }

        val bodyText = buildString {
            appendLine(ref.subject)
            if (ref.checksPassed != null || ref.manualTest != null || ref.agentName != null || ref.reworkReason != null) {
                appendLine()
                ref.reworkReason?.let { appendLine("Rework Reason: $it") }
                ref.agentName?.let { appendLine("Agent: $it") }
                ref.checksPassed?.let { appendLine("Checks Passed: $it") }
                ref.manualTest?.let { appendLine("Manual Test: $it") }
            }
            if (ref.body.isNotBlank()) {
                appendLine()
                append(ref.body)
            }
        }
        commitBodyArea.text = bodyText
        commitBodyArea.caretPosition = 0

        filesListModel.clear()
        for (file in details.files) {
            filesListModel.addElement(file)
        }
        updateQuickButtons()
    }

    private fun clearDetails() {
        currentDetails = null
        headerTitleLabel.text = "Select a review ref to inspect"
        headerMetaLabel.text = ""
        approvedBanner.isVisible = false
        mergedBanner.isVisible = false
        reworkBanner.isVisible = false
        warningBanner.isVisible = false
        commitBodyArea.text = ""
        filesListModel.clear()
        syncReworkNotesForSelection(null)
    }

    private fun updateWorktreeStatusBar(status: WorktreeStatus) {
        val stateText = when {
            !status.exists -> "not created yet (will be created on checkout)"
            status.matchedRef != null -> "checked out: ${status.matchedRef.relativePath} (${status.matchedRef.shortHash})"
            status.currentSha != null -> "checked out: ${status.currentSha.take(7)}"
            else -> "ready"
        }
        val dirtySuffix = if (status.isDirty) " [DIRTY — uncommitted changes]" else ""
        val readyCount = allRefs.count { it.state == ReviewState.READY }
        val approvedCount = allRefs.count { it.state == ReviewState.APPROVED }
        val mergedCount = allRefs.count { it.state == ReviewState.MERGED }
        val reworkCount = allRefs.count { it.state == ReviewState.REWORK }
        val wipCount = allRefs.count { it.state == ReviewState.WIP }
        val breakdown = buildList {
            add("$readyCount ready")
            if (approvedCount > 0) add("$approvedCount approved")
            if (mergedCount > 0) add("$mergedCount merged")
            if (reworkCount > 0) add("$reworkCount rework")
            if (wipCount > 0) add("$wipCount wip")
        }.joinToString(", ")
        statusBarLabel.text = "Refs: $breakdown (${allRefs.size} total) • Worktree: ${status.path} • $stateText$dirtySuffix"
    }

    private fun openDiffForSelected(initialFile: ChangedFile?) {
        val repo = refService.primaryRepository() ?: return
        val details = currentDetails ?: return
        diffService.showDiff(repo, details, initialFile)
    }

    private fun checkoutSelectedInWorktree(
        force: Boolean = false,
        onSuccess: ((WorktreeStatus) -> Unit)? = null,
    ) {
        val ref = selectedRef()
        if (ref == null) {
            Messages.showInfoMessage(project, "Select a review ref first.", "Checkout in Worktree")
            return
        }
        checkoutRefInWorktree(ref, force = force, showSuccessNotification = onSuccess == null, onSuccess = onSuccess)
    }

    private fun checkoutRefInWorktree(
        ref: ReviewRef,
        force: Boolean = false,
        showSuccessNotification: Boolean = true,
        onSuccess: ((WorktreeStatus) -> Unit)? = null,
    ) {
        val repo = refService.primaryRepository()
        if (repo == null) {
            Messages.showErrorDialog(project, "No Git repository detected in this project.", "Worktree Checkout Failed")
            return
        }

        val targetPath = worktreeService.worktreePath(repo)
        statusBarLabel.text = "Checking out ${ref.relativePath} (${ref.shortHash}) into $targetPath..."

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Checking out ${ref.relativePath} in review worktree...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val liveStatus = worktreeService.inspectStatus(repo, allRefs)
                    if (!force && liveStatus.exists && liveStatus.isDirty) {
                        ApplicationManager.getApplication().invokeLater {
                            if (project.isDisposed) return@invokeLater
                            currentWorktreeStatus = liveStatus
                            updateWorktreeStatusBar(liveStatus)
                            val choice = Messages.showYesNoDialog(
                                project,
                                "The review worktree at\n${liveStatus.path}\nhas uncommitted changes.\n\nDiscard uncommitted changes and check out ${ref.relativePath}?",
                                "Dirty Review Worktree",
                                "Force Checkout",
                                "Cancel",
                                Messages.getWarningIcon(),
                            )
                            if (choice == Messages.YES) {
                                checkoutRefInWorktree(
                                    ref = ref,
                                    force = true,
                                    showSuccessNotification = showSuccessNotification,
                                    onSuccess = onSuccess,
                                )
                            }
                        }
                        return
                    }

                    val res = worktreeService.checkoutInWorktree(repo, ref, force)
                    val updatedStatus = worktreeService.inspectStatus(repo, allRefs)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        currentWorktreeStatus = updatedStatus
                        updateWorktreeStatusBar(updatedStatus)
                        tableModel.setCheckedOutSha(updatedStatus.currentSha)
                        updateQuickButtons()

                        if (res.success) {
                            if (onSuccess != null) {
                                onSuccess(updatedStatus)
                            } else if (showSuccessNotification) {
                                val notification = NotificationGroupManager.getInstance()
                                    .getNotificationGroup("Agent Review Queue")
                                    .createNotification(
                                        "Checked out in review worktree",
                                        "${ref.relativePath} (${ref.shortHash}) is ready at ${updatedStatus.path}",
                                        NotificationType.INFORMATION,
                                    )
                                notification.addAction(
                                    NotificationAction.createSimpleExpiring("Open Worktree Window") {
                                        worktreeService.openWorktreeInIdeWindow(repo)
                                    },
                                )
                                notification.notify(project)
                            }
                        } else {
                            val err = res.errorMessage()
                            if (!force && (err.contains("overwritten by checkout", ignoreCase = true) ||
                                    err.contains("local changes", ignoreCase = true))
                            ) {
                                val retry = Messages.showYesNoDialog(
                                    project,
                                    "Checkout failed due to local changes in ${updatedStatus.path}:\n\n$err\n\nForce checkout and discard uncommitted changes?",
                                    "Worktree Checkout Failed",
                                    "Force Checkout",
                                    "Cancel",
                                    Messages.getWarningIcon(),
                                )
                                if (retry == Messages.YES) {
                                    checkoutRefInWorktree(
                                        ref = ref,
                                        force = true,
                                        showSuccessNotification = showSuccessNotification,
                                        onSuccess = onSuccess,
                                    )
                                }
                            } else {
                                Messages.showErrorDialog(project, err, "Worktree Checkout Failed")
                            }
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Unexpected error during worktree checkout", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(
                                project,
                                "${t.javaClass.simpleName}: ${t.message ?: "Unexpected error"}",
                                "Worktree Checkout Failed",
                            )
                        }
                    }
                }
            }
        })
    }

    private fun isRefCheckedOut(status: WorktreeStatus, ref: ReviewRef): Boolean =
        status.exists && status.currentSha.equals(ref.commitHash, ignoreCase = true)

    private fun openWorktreeWindow() {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef()

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Opening review worktree...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                val status = worktreeService.inspectStatus(repo, allRefs)
                ApplicationManager.getApplication().invokeLater {
                    if (project.isDisposed) return@invokeLater
                    currentWorktreeStatus = status
                    updateWorktreeStatusBar(status)
                    tableModel.setCheckedOutSha(status.currentSha)
                    updateQuickButtons()

                    when {
                        ref != null && !isRefCheckedOut(status, ref) -> {
                            checkoutRefInWorktree(ref, force = false, showSuccessNotification = false) {
                                worktreeService.openWorktreeInIdeWindow(repo)
                            }
                        }
                        status.exists -> {
                            worktreeService.openWorktreeInIdeWindow(repo)
                        }
                        else -> {
                            Messages.showInfoMessage(
                                project,
                                "Select a review ref first to create the review worktree.",
                                "Review Worktree Not Created",
                            )
                        }
                    }
                }
            }
        })
    }

    private fun runConfiguredCommand(promptForCommand: Boolean = false) {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef()
        val wtPath = worktreeService.worktreePath(repo)

        val configured = settings.state.runCommand.trim()
        val command = if (promptForCommand || configured.isEmpty()) {
            val defaultCmd = configured.ifEmpty { "cargo test" }
            val entered = Messages.showInputDialog(
                project,
                "Command to run in $wtPath:",
                "Run in Review Worktree",
                AllIcons.Actions.Execute,
                defaultCmd,
                null,
            ) ?: return
            if (entered.isBlank()) return
            settings.state.runCommand = entered.trim()
            updateQuickButtons()
            entered.trim()
        } else {
            configured
        }

        fun launchInWorktree(wtStatus: WorktreeStatus) {
            val label = ref?.slug ?: wtStatus.matchedRef?.slug ?: wtStatus.currentSha?.take(7) ?: "review"
            worktreeService.runCommandInWorktree(repo, command, "Review ($label): $command")
        }

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Preparing review worktree command...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                val status = worktreeService.inspectStatus(repo, allRefs)
                ApplicationManager.getApplication().invokeLater {
                    if (project.isDisposed) return@invokeLater
                    currentWorktreeStatus = status
                    updateWorktreeStatusBar(status)
                    tableModel.setCheckedOutSha(status.currentSha)
                    updateQuickButtons()

                    when {
                        ref != null && !isRefCheckedOut(status, ref) -> {
                            checkoutRefInWorktree(ref, force = false, showSuccessNotification = false) { updatedStatus ->
                                launchInWorktree(updatedStatus)
                            }
                        }
                        status.exists -> {
                            launchInWorktree(status)
                        }
                        else -> {
                            Messages.showInfoMessage(
                                project,
                                "Select a review ref first to check out into the review worktree before running commands.",
                                "Review Worktree Not Created",
                            )
                        }
                    }
                }
            }
        })
    }

    private fun requestReworkForSelected() {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef() ?: return

        val feedback = reworkNotesArea.text.trim().takeIf { it.isNotEmpty() }
        if (ref.state == ReviewState.REWORK && feedback == null) {
            reworkNotesArea.requestFocusInWindow()
            statusBarLabel.text = "Enter follow-up notes in the Rework Notes box before clicking Add Rework Note."
            return
        }

        val copyPrompt = copyReworkPromptCheckBox.isSelected
        statusBarLabel.text = "Marking ${ref.slug} as needs rework..."

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Marking ${ref.slug} as needs rework...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.requestRework(repo, ref, feedback)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            reworkDrafts.remove(ref.slug)
                            if (activeDraftSlug == ref.slug) {
                                updatingNotesProgrammatically = true
                                try {
                                    reworkNotesArea.text = ""
                                } finally {
                                    updatingNotesProgrammatically = false
                                }
                                updateReworkNotesHeader(selectedRef())
                            }
                            if (copyPrompt) {
                                copyReworkPrompt(ref, feedback, showNotification = false)
                            }
                            val msg = buildString {
                                if (ref.state == ReviewState.REWORK) {
                                    append("Added rework note to rework/${ref.slug}.")
                                } else {
                                    append("Moved ${ref.slug} to rework/${ref.slug}.")
                                }
                                if (copyPrompt) append(" Rework prompt copied to clipboard.")
                            }
                            notify("Marked as Needs Rework", msg, NotificationType.INFORMATION)
                            refreshFromLocalAndRemote(fetchRemote = false)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Request Rework Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error marking ref as needs rework", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(
                                project,
                                "${t.javaClass.simpleName}: ${t.message ?: "Unexpected error"}",
                                "Request Rework Failed",
                            )
                        }
                    }
                }
            }
        })
    }

    private fun promoteSelectedToBranch() {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef() ?: return
        val suggested = ReviewRefParser.suggestBranchName(ref.slug)

        val branchName = Messages.showInputDialog(
            project,
            "Push ${ref.relativePath} (${ref.shortHash}) to remote branch:",
            "Promote Review Ref to Branch",
            AllIcons.Vcs.Push,
            suggested,
            null,
        ) ?: return

        if (branchName.isBlank()) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Promoting ${ref.relativePath} to $branchName...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.promoteToBranch(repo, ref, branchName)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            notify(
                                "Promoted to branch",
                                "Pushed ${ref.shortHash} to ${settings.state.remoteName}/$branchName.",
                                NotificationType.INFORMATION,
                            )
                            refreshFromLocalAndRemote(fetchRemote = true)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Promote Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error promoting ref", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Promote Failed")
                        }
                    }
                }
            }
        })
    }

    private fun moveSelectedToState(targetState: ReviewState) {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef() ?: return
        if (ref.state == targetState) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Moving ${ref.relativePath} to ${targetState.segment}...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.moveRefState(repo, ref, targetState)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            notify(
                                "Review state updated",
                                "Moved ${ref.slug} to ${targetState.displayName}.",
                                NotificationType.INFORMATION,
                            )
                            refreshFromLocalAndRemote(fetchRemote = false)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Move State Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error moving ref state", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Move State Failed")
                        }
                    }
                }
            }
        })
    }

    private fun pushWorktreeBackToSelectedRef() {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef() ?: return
        val wtStatus = worktreeService.inspectStatus(repo, allRefs)
        if (!wtStatus.exists) {
            Messages.showErrorDialog(project, "Review worktree does not exist yet.", "Push Failed")
            return
        }

        val confirm = Messages.showYesNoDialog(
            project,
            "Force-push HEAD (${wtStatus.currentSha?.take(7) ?: "unknown"}) from\n${wtStatus.path}\nback to ${settings.state.remoteName} ${ref.remoteRefName}?",
            "Push Worktree Tweaks Back",
            "Push",
            "Cancel",
            Messages.getQuestionIcon(),
        )
        if (confirm != Messages.YES) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Pushing worktree HEAD to ${ref.remoteRefName}...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.pushWorktreeHeadToRef(repo, wtStatus.path, ref)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            notify(
                                "Pushed tweaks back",
                                "Updated ${ref.remoteRefName} from review worktree.",
                                NotificationType.INFORMATION,
                            )
                            refreshFromLocalAndRemote(fetchRemote = false)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Push Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error pushing worktree back", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Push Failed")
                        }
                    }
                }
            }
        })
    }

    private fun discardSelectedRef() {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef() ?: return

        val confirm = Messages.showYesNoDialog(
            project,
            "Delete remote review ref ${ref.remoteRefName} on ${settings.state.remoteName}?",
            "Discard Review Ref",
            "Delete",
            "Cancel",
            Messages.getWarningIcon(),
        )
        if (confirm != Messages.YES) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Deleting ${ref.remoteRefName}...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.deleteRemoteRef(repo, ref)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            notify("Review ref deleted", "Removed ${ref.remoteRefName}.", NotificationType.INFORMATION)
                            refreshFromLocalAndRemote(fetchRemote = false)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Delete Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error deleting remote ref", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Delete Failed")
                        }
                    }
                }
            }
        })
    }

    private fun openBatchIntegrateDialog() {
        val repo = refService.primaryRepository() ?: return
        val approvedRefs = allRefs.filter { it.state == ReviewState.APPROVED }
        if (approvedRefs.isEmpty()) {
            Messages.showInfoMessage(
                project,
                "No approved refs yet. Click Approve on refs you want to include in a batch.",
                "Integrate Approved",
            )
            return
        }

        val defaultBase = refService.resolveBaseRef(repo)
        val defaultBatch = "integrate/batch-${java.time.LocalDate.now()}"

        val dialog = BatchIntegrateDialog(project, approvedRefs, defaultBase, defaultBatch)
        if (!dialog.showAndGet()) return

        val action = dialog.chosenAction ?: return
        val chosenRefs = dialog.selectedRefs()
        if (chosenRefs.isEmpty()) return

        val baseRef = dialog.baseRef.ifEmpty { defaultBase }
        val batchName = dialog.batchName.ifEmpty { defaultBatch }

        when (action) {
            BatchIntegrateAction.COPY_INTEGRATOR_PROMPT -> {
                val slug = batchName.removePrefix("integrate/").trim('/')
                val prompt = ReviewRefParser.buildBatchIntegratorPrompt(
                    remoteName = settings.state.remoteName,
                    remotePrefix = settings.normalizedRefPrefix,
                    baseRef = baseRef,
                    batchSlug = slug,
                    refs = chosenRefs,
                )
                CopyPasteManager.getInstance().setContents(StringSelection(prompt))
                notify(
                    "Copied integrator prompt",
                    "Prompt for ${chosenRefs.size} approved ref(s) onto $baseRef copied to clipboard.",
                    NotificationType.INFORMATION,
                )
            }
            BatchIntegrateAction.MERGE_LOCALLY -> {
                runLocalBatchMerge(baseRef, batchName, chosenRefs, force = false)
            }
            BatchIntegrateAction.DELETE_APPROVED_REFS -> {
                deleteApprovedRefsInBulk(chosenRefs)
            }
        }
    }

    private fun runLocalBatchMerge(
        baseRef: String,
        branchName: String,
        refs: List<ReviewRef>,
        force: Boolean,
    ) {
        val repo = refService.primaryRepository() ?: return
        statusBarLabel.text = "Merging ${refs.size} approved ref(s) onto $baseRef in review worktree..."

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Merging ${refs.size} approved ref(s) into $branchName...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val liveStatus = worktreeService.inspectStatus(repo, allRefs)
                    if (!force && liveStatus.exists && liveStatus.isDirty) {
                        ApplicationManager.getApplication().invokeLater {
                            if (project.isDisposed) return@invokeLater
                            currentWorktreeStatus = liveStatus
                            updateWorktreeStatusBar(liveStatus)
                            val choice = Messages.showYesNoDialog(
                                project,
                                "The review worktree at\n${liveStatus.path}\nhas uncommitted changes.\n\nDiscard uncommitted changes and start batch merge on $branchName?",
                                "Dirty Review Worktree",
                                "Force & Merge",
                                "Cancel",
                                Messages.getWarningIcon(),
                            )
                            if (choice == Messages.YES) {
                                runLocalBatchMerge(baseRef, branchName, refs, force = true)
                            }
                        }
                        return
                    }

                    val mergeResult = worktreeService.mergeRefsIntoWorktreeBranch(
                        repo = repo,
                        baseRef = baseRef,
                        branchName = branchName,
                        refs = refs,
                        force = force,
                    )
                    val updatedStatus = worktreeService.inspectStatus(repo, allRefs)

                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        currentWorktreeStatus = updatedStatus
                        updateWorktreeStatusBar(updatedStatus)
                        tableModel.setCheckedOutSha(updatedStatus.currentSha)
                        updateQuickButtons()

                        if (mergeResult.allSucceeded) {
                            val notification = NotificationGroupManager.getInstance()
                                .getNotificationGroup("Agent Review Queue")
                                .createNotification(
                                    "Batch merge succeeded",
                                    "Merged ${mergeResult.mergedRefs.size} ref(s) onto ${mergeResult.branchName} at ${mergeResult.worktreePath}.",
                                    NotificationType.INFORMATION,
                                )
                            notification.addAction(
                                NotificationAction.createSimpleExpiring("Open Worktree Window") {
                                    worktreeService.openWorktreeInIdeWindow(repo)
                                },
                            )
                            notification.addAction(
                                NotificationAction.createSimpleExpiring("Push Branch to Remote") {
                                    pushWorktreeBatchBranch(mergeResult.worktreePath, mergeResult.branchName)
                                },
                            )
                            notification.notify(project)
                        } else {
                            val details = buildString {
                                if (mergeResult.mergedRefs.isNotEmpty()) {
                                    appendLine("Merged cleanly (${mergeResult.mergedRefs.size}):")
                                    mergeResult.mergedRefs.forEach { appendLine("  ✓ ${it.slug}") }
                                    appendLine()
                                }
                                mergeResult.failedRef?.let {
                                    appendLine("Stopped on conflict / error in: ${it.slug} (${it.shortHash})")
                                }
                                if (mergeResult.remainingRefs.isNotEmpty()) {
                                    appendLine("Remaining (${mergeResult.remainingRefs.size}): ${mergeResult.remainingRefs.joinToString(", ") { it.slug }}")
                                }
                                if (!mergeResult.errorOutput.isNullOrBlank()) {
                                    appendLine()
                                    append(mergeResult.errorOutput)
                                }
                            }
                            val choice = Messages.showYesNoDialog(
                                project,
                                "$details\n\nOpen the review worktree window to resolve conflicts?",
                                "Batch Merge Stopped on Conflict",
                                "Open Worktree Window",
                                "Close",
                                Messages.getWarningIcon(),
                            )
                            if (choice == Messages.YES) {
                                worktreeService.openWorktreeInIdeWindow(repo)
                            }
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error running local batch merge", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Batch Merge Failed")
                        }
                    }
                }
            }
        })
    }

    private fun pushWorktreeBatchBranch(worktreePath: java.nio.file.Path, branchName: String) {
        val repo = refService.primaryRepository() ?: return
        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Pushing $branchName to ${settings.state.remoteName}...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.pushWorktreeHeadToBranch(repo, worktreePath, branchName)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            notify(
                                "Pushed integration branch",
                                "Pushed $branchName to ${settings.state.remoteName}. Open a PR from $branchName when ready, then clean up approved refs.",
                                NotificationType.INFORMATION,
                            )
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Push Branch Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error pushing batch branch", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Push Branch Failed")
                        }
                    }
                }
            }
        })
    }

    private fun mergeSelectedIntoLocalBranch() {
        val repo = refService.primaryRepository() ?: return
        val ref = selectedRef() ?: return
        val branch = repo.currentBranchName?.trim()?.takeIf { it.isNotEmpty() }
        if (branch == null) {
            Messages.showErrorDialog(
                project,
                "The main repository is currently in a detached HEAD state.\nCheck out a local branch (e.g. rust-v2.1.0) first.",
                "Merge into Local Branch",
            )
            return
        }

        val confirm = Messages.showYesNoDialog(
            project,
            "Merge ${ref.relativePath} (${ref.shortHash}) into your local '$branch' branch and mark it as Merged?\n\n${ref.subject}\n\nNo remote branch will be created on ${settings.state.remoteName}.",
            "Merge into Local Branch '$branch'",
            "Merge into $branch",
            "Cancel",
            Messages.getQuestionIcon(),
        )
        if (confirm != Messages.YES) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Merging ${ref.relativePath} into local $branch...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val result = refService.mergeRefIntoLocalBranch(repo, ref)
                    val moveRes = if (result.success) {
                        refService.moveRefState(repo, ref, ReviewState.MERGED)
                    } else {
                        null
                    }
                    val refForCleanup = if (moveRes?.success == true) {
                        val remotePrefix = settings.normalizedRefPrefix
                        val mergedRemote = ReviewRefParser.buildRemoteRefPath(remotePrefix, ReviewState.MERGED, ref.slug)
                        val mergedLocal = "${ReviewRefParser.localTrackingPrefix(remotePrefix)}merged/${ref.slug}"
                        ref.copy(
                            localRefName = mergedLocal,
                            remoteRefName = mergedRemote,
                            relativePath = "merged/${ref.slug}",
                            state = ReviewState.MERGED,
                        )
                    } else {
                        ref
                    }

                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (result.success) {
                            val body = if (moveRes?.success == true) {
                                "Merged ${ref.relativePath} (${ref.shortHash}) into '$branch' and marked as Merged."
                            } else {
                                "Merged ${ref.relativePath} (${ref.shortHash}) into '$branch', but failed to move remote ref to merged/: ${moveRes?.errorMessage().orEmpty()}"
                            }
                            val notification = NotificationGroupManager.getInstance()
                                .getNotificationGroup("Agent Review Queue")
                                .createNotification(
                                    "Merged into local $branch",
                                    body,
                                    if (moveRes?.success == true) NotificationType.INFORMATION else NotificationType.WARNING,
                                )
                            notification.addAction(
                                NotificationAction.createSimpleExpiring("Push $branch & Delete Ref") {
                                    pushLocalBranchAfterMerge(branch, refForCleanup)
                                },
                            )
                            notification.addAction(
                                NotificationAction.createSimpleExpiring("Push $branch Only") {
                                    pushLocalBranchAfterMerge(branch, null)
                                },
                            )
                            notification.notify(project)
                            refreshFromLocalAndRemote(fetchRemote = false)
                        } else if (result.hasConflicts) {
                            pendingConflictMerge = PendingLocalMerge(ref, branch)
                            Messages.showWarningDialog(
                                project,
                                "Merging ${ref.relativePath} into '$branch' hit conflicts:\n\n${result.output}\n\nResolve them in RustRover's Git panel and commit the merge (or run `git merge --abort`).\nOnce committed, this ref will automatically be marked as Merged.",
                                "Merge Conflicts on $branch",
                            )
                        } else {
                            Messages.showErrorDialog(project, result.output, "Local Merge Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error merging review ref into local branch", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Local Merge Failed")
                        }
                    }
                }
            }
        })
    }

    private fun handleGitRepositoryChanged() {
        val repo = refService.primaryRepository() ?: return
        val pending = pendingConflictMerge
        if (pending == null) {
            refreshFromLocalAndRemote(fetchRemote = false)
            return
        }

        if (!checkingPendingMerge.compareAndSet(false, true)) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Checking merge completion for ${pending.ref.relativePath}...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val targetBranchRef = "refs/heads/${pending.branch}"
                    val isMergedNow = refService.isCommitMergedInto(repo, pending.ref.commitHash, targetBranchRef)
                    if (isMergedNow) {
                        pendingConflictMerge = null
                        val moveRes = refService.moveRefState(repo, pending.ref, ReviewState.MERGED)
                        val refForCleanup = if (moveRes.success) {
                            val remotePrefix = settings.normalizedRefPrefix
                            val mergedRemote = ReviewRefParser.buildRemoteRefPath(remotePrefix, ReviewState.MERGED, pending.ref.slug)
                            val mergedLocal = "${ReviewRefParser.localTrackingPrefix(remotePrefix)}merged/${pending.ref.slug}"
                            pending.ref.copy(
                                localRefName = mergedLocal,
                                remoteRefName = mergedRemote,
                                relativePath = "merged/${pending.ref.slug}",
                                state = ReviewState.MERGED,
                            )
                        } else {
                            pending.ref
                        }

                        ApplicationManager.getApplication().invokeLater {
                            if (project.isDisposed) return@invokeLater
                            val body = if (moveRes.success) {
                                "Detected completed merge of ${pending.ref.relativePath} (${pending.ref.shortHash}) into '${pending.branch}' and marked it as Merged."
                            } else {
                                "Detected completed merge of ${pending.ref.relativePath} into '${pending.branch}', but failed to move remote ref to merged/: ${moveRes.errorMessage()}"
                            }
                            val notification = NotificationGroupManager.getInstance()
                                .getNotificationGroup("Agent Review Queue")
                                .createNotification(
                                    "Merged into local ${pending.branch}",
                                    body,
                                    if (moveRes.success) NotificationType.INFORMATION else NotificationType.WARNING,
                                )
                            notification.addAction(
                                NotificationAction.createSimpleExpiring("Push ${pending.branch} & Delete Ref") {
                                    pushLocalBranchAfterMerge(pending.branch, refForCleanup)
                                },
                            )
                            notification.addAction(
                                NotificationAction.createSimpleExpiring("Push ${pending.branch} Only") {
                                    pushLocalBranchAfterMerge(pending.branch, null)
                                },
                            )
                            notification.notify(project)
                            refreshFromLocalAndRemote(fetchRemote = false)
                        }
                        return
                    }

                    if (!refService.isMergeInProgress(repo)) {
                        // User aborted the merge without committing.
                        pendingConflictMerge = null
                    }
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            refreshFromLocalAndRemote(fetchRemote = false)
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error checking pending conflict merge completion", t)
                } finally {
                    checkingPendingMerge.set(false)
                }
            }
        })
    }

    private fun pushLocalBranchAfterMerge(branchName: String, refToDelete: ReviewRef?) {
        val repo = refService.primaryRepository() ?: return
        val remote = settings.state.remoteName.trim().ifEmpty { "origin" }
        val taskTitle = if (refToDelete != null) {
            "Pushing $branchName to $remote and deleting ${refToDelete.relativePath}..."
        } else {
            "Pushing $branchName to $remote..."
        }
        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            taskTitle,
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.pushLocalBranchAndOptionallyDeleteRef(repo, branchName, refToDelete)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            val details = if (refToDelete != null) {
                                "Pushed '$branchName' to $remote and deleted ${refToDelete.remoteRefName}."
                            } else {
                                "Pushed '$branchName' to $remote."
                            }
                            notify("Pushed $branchName", details, NotificationType.INFORMATION)
                            refreshFromLocalAndRemote(fetchRemote = true)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Push $branchName Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error pushing local branch $branchName", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Push $branchName Failed")
                        }
                    }
                }
            }
        })
    }

    private fun copyParallelReworkPrompt() {
        val repo = refService.primaryRepository() ?: return
        val reworkRefs = allRefs.filter { it.state == ReviewState.REWORK }
        if (reworkRefs.isEmpty()) {
            Messages.showInfoMessage(project, "No refs are currently marked as Needs Rework.", "Copy Rework All Prompt")
            return
        }

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            "Building parallel rework prompt...",
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                val baseRef = refService.resolveBaseRef(repo)
                val prompt = ReviewRefParser.buildParallelReworkPrompt(
                    remoteName = settings.state.remoteName,
                    remotePrefix = settings.normalizedRefPrefix,
                    baseRef = baseRef,
                    refs = reworkRefs,
                )
                ApplicationManager.getApplication().invokeLater {
                    if (project.isDisposed) return@invokeLater
                    CopyPasteManager.getInstance().setContents(StringSelection(prompt))
                    notify(
                        "Copied parallel rework prompt",
                        "Prompt for ${reworkRefs.size} rework ref(s) (using shared local Cargo target) copied to clipboard.",
                        NotificationType.INFORMATION,
                    )
                }
            }
        })
    }

    private fun cleanUpMergedRefs() {
        val mergedRefs = allRefs.filter { it.state == ReviewState.MERGED }
        if (mergedRefs.isEmpty()) {
            Messages.showInfoMessage(project, "No merged review refs to clean up.", "Clean Up Merged")
            return
        }
        deleteRefsInBulk(
            refs = mergedRefs,
            dialogTitle = "Clean Up Merged Review Refs",
            taskTitle = "Deleting ${mergedRefs.size} merged ref(s)...",
            notificationTitle = "Merged refs cleaned up",
        )
    }

    private fun deleteApprovedRefsInBulk(refs: List<ReviewRef>) {
        deleteRefsInBulk(
            refs = refs,
            dialogTitle = "Delete Approved Review Refs",
            taskTitle = "Deleting ${refs.size} approved ref(s)...",
            notificationTitle = "Approved refs cleaned up",
        )
    }

    private fun deleteRefsInBulk(
        refs: List<ReviewRef>,
        dialogTitle: String,
        taskTitle: String,
        notificationTitle: String,
    ) {
        val repo = refService.primaryRepository() ?: return
        val listPreview = refs.joinToString("\n") { ref ->
            val note = when {
                ref.isMergedIntoBase && ref.isMergedLocallyOnly -> " (merged locally — not pushed yet)"
                ref.isMergedIntoBase -> " (merged into base)"
                else -> ""
            }
            "  • ${ref.remoteRefName}$note"
        }
        val confirm = Messages.showYesNoDialog(
            project,
            "Delete ${refs.size} remote review ref(s) from ${settings.state.remoteName}?\n\n$listPreview",
            dialogTitle,
            "Delete ${refs.size} Ref(s)",
            "Cancel",
            Messages.getWarningIcon(),
        )
        if (confirm != Messages.YES) return

        ProgressManager.getInstance().run(object : Task.Backgroundable(
            project,
            taskTitle,
            false,
        ) {
            override fun run(indicator: ProgressIndicator) {
                try {
                    val res = refService.deleteRemoteRefs(repo, refs)
                    ApplicationManager.getApplication().invokeLater {
                        if (project.isDisposed) return@invokeLater
                        if (res.success) {
                            notify(
                                notificationTitle,
                                "Deleted ${refs.size} remote review ref(s).",
                                NotificationType.INFORMATION,
                            )
                            refreshFromLocalAndRemote(fetchRemote = false)
                        } else {
                            Messages.showErrorDialog(project, res.errorMessage(), "Bulk Delete Failed")
                        }
                    }
                } catch (t: Throwable) {
                    logger.warn("Error deleting review refs in bulk", t)
                    ApplicationManager.getApplication().invokeLater {
                        if (!project.isDisposed) {
                            Messages.showErrorDialog(project, t.message ?: t.javaClass.simpleName, "Bulk Delete Failed")
                        }
                    }
                }
            }
        })
    }

    private fun copyRefName(ref: ReviewRef) {
        CopyPasteManager.getInstance().setContents(StringSelection(ref.remoteRefName))
        notify("Copied", ref.remoteRefName, NotificationType.INFORMATION)
    }

    private fun copyReworkPrompt(ref: ReviewRef, feedback: String?, showNotification: Boolean = true) {
        val prompt = ReviewRefParser.buildAgentReworkPrompt(
            remoteName = settings.state.remoteName,
            remotePrefix = settings.normalizedRefPrefix,
            slug = ref.slug,
            feedback = feedback,
        )
        CopyPasteManager.getInstance().setContents(StringSelection(prompt))
        if (showNotification) {
            notify("Copied rework prompt", "Ready to paste into your remote agent chat.", NotificationType.INFORMATION)
        }
    }

    private fun notify(title: String, content: String, type: NotificationType) {
        NotificationGroupManager.getInstance()
            .getNotificationGroup("Agent Review Queue")
            .createNotification(title, content, type)
            .notify(project)
    }

    // --- Toolbar Actions ---

    private inner class RefreshFetchAction :
        AnAction("Fetch Review Refs", "Fetch and prune custom review refs from remote", AllIcons.Actions.Refresh) {
        override fun actionPerformed(e: AnActionEvent) = refreshFromLocalAndRemote(fetchRemote = true)
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class ShowDiffAction :
        AnAction("Show Diff", "Open native side-by-side diff without checking out", AllIcons.Actions.Diff) {
        override fun actionPerformed(e: AnActionEvent) = openDiffForSelected(null)
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = currentDetails != null
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class CheckoutWorktreeAction :
        AnAction("Checkout in Review Worktree", "Check out selected ref in persistent review worktree", AllIcons.Actions.CheckOut) {
        override fun actionPerformed(e: AnActionEvent) = checkoutSelectedInWorktree()
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class OpenWorktreeWindowAction :
        AnAction("Open Review Worktree Window", "Check out selected ref (if needed) and open the review worktree in a separate IDE window", AllIcons.Nodes.Folder) {
        override fun actionPerformed(e: AnActionEvent) = openWorktreeWindow()
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null || currentWorktreeStatus?.exists == true
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class RunCommandAction :
        AnAction("Run Command in Worktree", "Check out selected ref (if needed) and run configured command inside the review worktree", AllIcons.Actions.Execute) {
        override fun actionPerformed(e: AnActionEvent) = runConfiguredCommand(promptForCommand = false)
        override fun update(e: AnActionEvent) {
            val cmd = settings.state.runCommand.trim().ifEmpty { "cargo test" }
            e.presentation.description = "Check out selected ref (if needed) and run '$cmd' inside the review worktree"
            e.presentation.isEnabled = selectedRef() != null || currentWorktreeStatus?.exists == true
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class MergeLocalBranchAction :
        AnAction("Merge into Local Branch", "Merge selected review ref into your current local branch", AllIcons.Vcs.Merge) {
        override fun actionPerformed(e: AnActionEvent) = mergeSelectedIntoLocalBranch()
        override fun update(e: AnActionEvent) {
            val ref = selectedRef()
            val localBranch = refService.primaryRepository()?.currentBranchName?.takeIf { it.isNotBlank() }
            e.presentation.text = if (localBranch != null) "Merge into $localBranch" else "Merge into Local Branch"
            e.presentation.isEnabled = ref != null && ref.state != ReviewState.MERGED
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class PromoteBranchAction :
        AnAction("Promote to Branch", "Push selected review ref to a normal remote branch", AllIcons.Vcs.Push) {
        override fun actionPerformed(e: AnActionEvent) = promoteSelectedToBranch()
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class RequestReworkAction :
        AnAction("Mark as Needs Rework", "Move selected ref to rework/ with optional feedback for the remote agent", AllIcons.Actions.Undo) {
        override fun actionPerformed(e: AnActionEvent) = requestReworkForSelected()
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class MoveStateAction(
        private val targetState: ReviewState,
        text: String,
        icon: javax.swing.Icon,
    ) : AnAction(text, "Move selected ref to ${targetState.segment}/", icon) {
        override fun actionPerformed(e: AnActionEvent) = moveSelectedToState(targetState)
        override fun update(e: AnActionEvent) {
            val ref = selectedRef()
            e.presentation.isEnabled = ref != null &&
                ref.state != targetState &&
                !(ref.isMergedIntoBase && targetState != ReviewState.MERGED)
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class PushWorktreeBackAction :
        AnAction("Push Worktree Back to Ref", "Push local review worktree HEAD back to the selected review ref", AllIcons.Actions.Upload) {
        override fun actionPerformed(e: AnActionEvent) = pushWorktreeBackToSelectedRef()
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null && currentWorktreeStatus?.exists == true
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class DiscardRefAction :
        AnAction("Discard Review Ref", "Delete selected review ref from remote", AllIcons.Actions.GC) {
        override fun actionPerformed(e: AnActionEvent) = discardSelectedRef()
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class CopyRefAction :
        AnAction("Copy Ref Name", "Copy remote review ref name to clipboard", AllIcons.Actions.Copy) {
        override fun actionPerformed(e: AnActionEvent) {
            val ref = selectedRef() ?: return
            copyRefName(ref)
        }
        override fun update(e: AnActionEvent) {
            e.presentation.isEnabled = selectedRef() != null
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    private inner class OpenSettingsAction :
        AnAction("Settings", "Configure Agent Review Queue settings", AllIcons.General.Settings) {
        override fun actionPerformed(e: AnActionEvent) {
            ShowSettingsUtil.getInstance().showSettingsDialog(project, AgentReviewConfigurable::class.java)
            updateQuickButtons()
        }
        override fun getActionUpdateThread() = ActionUpdateThread.EDT
    }

    // --- Table Model & Renderer ---

    private data class TimestampCell(
        val epochSeconds: Long,
        val display: String,
    ) : Comparable<TimestampCell> {
        override fun compareTo(other: TimestampCell): Int = epochSeconds.compareTo(other.epochSeconds)
        override fun toString(): String = display
    }

    private class ReviewTableModel : AbstractTableModel() {
        private val columns = arrayOf("State", "Ref", "Updated", "Subject")
        private var rows: List<ReviewRef> = emptyList()
        private var checkedOutSha: String? = null

        fun setRefs(newRefs: List<ReviewRef>, activeSha: String?) {
            rows = newRefs
            checkedOutSha = activeSha
            fireTableDataChanged()
        }

        fun setCheckedOutSha(activeSha: String?) {
            checkedOutSha = activeSha
            if (rows.isNotEmpty()) {
                // Update rows in-place so the table keeps its current selection.
                fireTableRowsUpdated(0, rows.lastIndex)
            }
        }

        fun refAt(row: Int): ReviewRef? = rows.getOrNull(row)

        fun isCheckedOut(row: Int): Boolean {
            val ref = rows.getOrNull(row) ?: return false
            val sha = checkedOutSha ?: return false
            return ref.commitHash.equals(sha, ignoreCase = true)
        }

        override fun getRowCount(): Int = rows.size
        override fun getColumnCount(): Int = columns.size
        override fun getColumnName(column: Int): String = columns[column]

        override fun getValueAt(rowIndex: Int, columnIndex: Int): Any {
            val ref = rows[rowIndex]
            return when (columnIndex) {
                0 -> ref.state
                1 -> ref.slug
                2 -> TimestampCell(ref.committerEpochSeconds, ref.relativeDate)
                3 -> ref.subject
                else -> ""
            }
        }
    }

    private inner class ReviewTableCellRenderer : ColoredTableCellRenderer() {
        override fun customizeCellRenderer(
            table: JTable,
            value: Any?,
            selected: Boolean,
            hasFocus: Boolean,
            row: Int,
            column: Int,
        ) {
            val modelRow = table.convertRowIndexToModel(row)
            val checkedOut = tableModel.isCheckedOut(modelRow)

            when (column) {
                0 -> {
                    val state = value as? ReviewState ?: ReviewState.OTHER
                    val color = when (state) {
                        ReviewState.READY -> JBColor(0x1E7E34, 0x6AAB73)
                        ReviewState.APPROVED -> JBColor(0x0D6EFD, 0x58A6FF)
                        ReviewState.MERGED -> JBColor(0x6F42C1, 0xA371F7)
                        ReviewState.WIP -> JBColor(0x6C757D, 0x9DA5B4)
                        ReviewState.REWORK -> JBColor(0xD97706, 0xF59E0B)
                        ReviewState.OTHER -> JBColor.GRAY
                    }
                    if (checkedOut) {
                        append("● ", SimpleTextAttributes(SimpleTextAttributes.STYLE_BOLD, JBColor(0x0B5ED7, 0x6CB6FF)))
                    }
                    append(state.displayName.uppercase(), SimpleTextAttributes(SimpleTextAttributes.STYLE_BOLD, color))
                }
                1 -> {
                    val attrs = if (checkedOut) SimpleTextAttributes.REGULAR_BOLD_ATTRIBUTES else SimpleTextAttributes.REGULAR_ATTRIBUTES
                    append(value?.toString() ?: "", attrs)
                }
                2 -> append(value?.toString() ?: "", SimpleTextAttributes.GRAYED_ATTRIBUTES)
                else -> append(value?.toString() ?: "", SimpleTextAttributes.REGULAR_ATTRIBUTES)
            }
        }
    }
}

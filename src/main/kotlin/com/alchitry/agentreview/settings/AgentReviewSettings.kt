package com.alchitry.agentreview.settings

import com.alchitry.agentreview.git.ReviewRefParser
import com.intellij.openapi.components.PersistentStateComponent
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.State
import com.intellij.openapi.components.Storage
import com.intellij.openapi.components.service
import com.intellij.openapi.project.Project
import java.nio.file.Path

@Service(Service.Level.PROJECT)
@State(
    name = "AgentReviewQueueSettings",
    storages = [Storage("agentReviewQueue.xml")],
)
class AgentReviewSettings : PersistentStateComponent<AgentReviewSettings.State> {

    data class State(
        var remoteName: String = "origin",
        var refPrefix: String = "refs/review/",
        var baseRef: String = "origin/main",
        var worktreePath: String = "",
        var runCommand: String = "cargo test",
        var pollIntervalSeconds: Int = 60,
        var notifyOnReadyUpdates: Boolean = true,
        var deleteRefAfterPromote: Boolean = true,
    )

    private var myState = State()

    override fun getState(): State = myState

    override fun loadState(state: State) {
        myState = state
    }

    val normalizedRefPrefix: String
        get() = ReviewRefParser.normalizePrefix(myState.refPrefix)

    fun resolvedWorktreePath(repoRoot: Path): Path {
        val configured = myState.worktreePath.trim()
        if (configured.isNotEmpty()) {
            val candidate = Path.of(configured)
            return if (candidate.isAbsolute) candidate else repoRoot.resolve(candidate).normalize()
        }
        val parent = repoRoot.parent ?: repoRoot
        return parent.resolve("${repoRoot.fileName}-review").normalize()
    }

    companion object {
        fun getInstance(project: Project): AgentReviewSettings = project.service()
    }
}

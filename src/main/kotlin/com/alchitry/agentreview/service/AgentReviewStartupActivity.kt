package com.alchitry.agentreview.service

import com.intellij.openapi.project.Project
import com.intellij.openapi.startup.ProjectActivity

class AgentReviewStartupActivity : ProjectActivity {
    override suspend fun execute(project: Project) {
        AgentReviewPollingService.getInstance(project).start()
    }
}

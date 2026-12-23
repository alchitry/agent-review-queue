package com.alchitry.agentreview.service

import com.alchitry.agentreview.model.ReviewRef
import com.alchitry.agentreview.model.ReviewState
import com.alchitry.agentreview.settings.AgentReviewSettings
import com.intellij.notification.NotificationAction
import com.intellij.notification.NotificationGroupManager
import com.intellij.notification.NotificationType
import com.intellij.openapi.Disposable
import com.intellij.openapi.application.ApplicationManager
import com.intellij.openapi.components.Service
import com.intellij.openapi.components.service
import com.intellij.openapi.diagnostic.Logger
import com.intellij.openapi.project.Project
import com.intellij.openapi.wm.ToolWindowManager
import com.intellij.util.concurrency.AppExecutorUtil
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

@Service(Service.Level.PROJECT)
class AgentReviewPollingService(private val project: Project) : Disposable {

    private val logger = Logger.getInstance(AgentReviewPollingService::class.java)
    private val listeners = CopyOnWriteArrayList<(List<ReviewRef>) -> Unit>()
    private val seenReadyShas = ConcurrentHashMap<String, String>()
    private val initializedBaseline = AtomicBoolean(false)
    private val pollInFlight = AtomicBoolean(false)

    @Volatile
    private var scheduledTask: ScheduledFuture<*>? = null

    fun addListener(disposable: Disposable? = null, listener: (List<ReviewRef>) -> Unit) {
        listeners.add(listener)
        if (disposable != null) {
            com.intellij.openapi.util.Disposer.register(disposable) {
                listeners.remove(listener)
            }
        }
    }

    fun start() {
        reschedule()
    }

    @Synchronized
    fun reschedule() {
        scheduledTask?.cancel(false)
        scheduledTask = null

        val intervalSec = AgentReviewSettings.getInstance(project).state.pollIntervalSeconds
        if (intervalSec <= 0) return

        scheduledTask = AppExecutorUtil.getAppScheduledExecutorService().scheduleWithFixedDelay(
            { pollOnce(notify = true) },
            5L,
            intervalSec.toLong(),
            TimeUnit.SECONDS,
        )
    }

    fun pollOnce(notify: Boolean = true) {
        if (project.isDisposed || !pollInFlight.compareAndSet(false, true)) return
        try {
            val refService = ReviewRefService.getInstance(project)
            val repo = refService.primaryRepository() ?: return
            val fetchResult = refService.fetchReviewRefs(repo)
            if (!fetchResult.success) {
                logger.debug("Agent review fetch failed: ${fetchResult.errorMessage()}")
            }
            val refs = refService.listReviewRefs(repo)
            processNotifications(refs, notify)
            notifyListeners(refs)
        } catch (t: Throwable) {
            logger.warn("Error polling agent review refs", t)
        } finally {
            pollInFlight.set(false)
        }
    }

    fun notifyListeners(refs: List<ReviewRef>) {
        for (listener in listeners) {
            try {
                listener(refs)
            } catch (t: Throwable) {
                logger.warn("Error in review refs listener", t)
            }
        }
    }

    private fun processNotifications(refs: List<ReviewRef>, allowNotify: Boolean) {
        val readyRefs = refs.filter { it.state == ReviewState.READY }
        val firstRun = initializedBaseline.compareAndSet(false, true)

        val newlyArrived = mutableListOf<ReviewRef>()
        val updated = mutableListOf<ReviewRef>()

        val currentKeys = readyRefs.map { it.relativePath }.toSet()
        seenReadyShas.keys.retainAll(currentKeys)

        for (ref in readyRefs) {
            val prev = seenReadyShas.put(ref.relativePath, ref.commitHash)
            if (!firstRun && allowNotify) {
                when {
                    prev == null -> newlyArrived.add(ref)
                    prev != ref.commitHash -> updated.add(ref)
                }
            }
        }

        if (firstRun || !allowNotify) return
        if (!AgentReviewSettings.getInstance(project).state.notifyOnReadyUpdates) return
        if (newlyArrived.isEmpty() && updated.isEmpty()) return

        val summary = buildString {
            if (newlyArrived.isNotEmpty()) {
                append("New ready: ")
                append(newlyArrived.joinToString(", ") { it.slug })
            }
            if (updated.isNotEmpty()) {
                if (isNotEmpty()) append("<br/>")
                append("Updated: ")
                append(updated.joinToString(", ") { it.slug })
            }
        }

        ApplicationManager.getApplication().invokeLater {
            if (project.isDisposed) return@invokeLater
            val notification = NotificationGroupManager.getInstance()
                .getNotificationGroup("Agent Review Queue")
                .createNotification(
                    "Agent Review Queue Updated",
                    summary,
                    NotificationType.INFORMATION,
                )
            notification.addAction(
                NotificationAction.createSimpleExpiring("Open Agent Review") {
                    ToolWindowManager.getInstance(project).getToolWindow("Agent Review")?.show()
                },
            )
            notification.notify(project)
        }
    }

    override fun dispose() {
        scheduledTask?.cancel(false)
        scheduledTask = null
        listeners.clear()
    }

    companion object {
        fun getInstance(project: Project): AgentReviewPollingService = project.service()
    }
}

package com.omarissa.macrosync.sync

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import com.omarissa.macrosync.data.SettingsStore

class HealthConnectSyncWorker(
    appContext: Context,
    params: WorkerParameters
) : CoroutineWorker(appContext, params) {

    override suspend fun doWork(): Result {
        val settings = SettingsStore(applicationContext)
        if (!settings.isConfigured() || !settings.backgroundSyncEnabled) {
            return Result.success()
        }

        val syncManager = SyncManager(applicationContext, settingsStore = settings)
        val outcome = syncManager.runSync(isBackground = true)
        return when {
            outcome.ok -> Result.success()
            outcome.retryable && runAttemptCount < 2 -> Result.retry()
            else -> Result.failure()
        }
    }
}
